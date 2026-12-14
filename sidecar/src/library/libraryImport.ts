import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import type {
  LibraryHarnessKey,
  MemoryImportCategory,
  MemoryImportSource,
  MemoryKind,
  MemoryScope,
} from '@droidex/protocol';
import { FACT_CHARS, factStatement } from '../projects/factList.js';
import { repositoryHome } from '../repositoryHome.js';

export const MAX_AGENT_IMPORT_BYTES = 128 * 1024;
const MAX_FILE_READ_BYTES = 512 * 1024;
const MAX_ITEMS_PER_SOURCE = 25;
const MIN_ITEM_CHARS = 18;
const MAX_ITEM_CHARS = 280;

interface ExtractedImportItem {
  text: string;
  scope: MemoryScope;
  kind: MemoryKind;
  personal: boolean;
  topics: string[];
  sourceLabel: string;
  sourceQuote: string;
  sourceHarness?: LibraryHarnessKey;
  sourceHash: string;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
}

const PERSONAL_RE =
  /\b(my (wife|husband|partner|kids?|children|son|daughter|mom|dad|family|birthday|home address|phone|email|salary|doctor|health)|@gmail\.com|@icloud\.com|@outlook\.com|\+?\d[\d\s()-]{8,}\d)\b/i;

const RULE_VERB_RE =
  /^(always|never|prefer|use |avoid |do not |don't |keep |write |run |format |respond |reply |answer |default to |make sure |ensure |treat |skip |follow |require |only |must )/i;

const NOISE_LINE_RE =
  /^(https?:\/\/\S+|\/[\w./-]+|~\/[\w./-]+|\.{1,2}\/[\w./-]+|<!--|<\/?[a-z][\w-]*[\s>]|```|~~~|\||-{3,}|={3,}|\*{3,}|\[\d{4}-\d{2}-\d{2}\]|\d{4}-\d{2}-\d{2}\b|PR\s*#\d+|commit\s+[0-9a-f]{7,}|sha256:)/i;

const MARKDOWN_INDEX_LINK_RE = /^\[[^\]]+\.(?:md|markdown|txt)\]\([^)]+\)/i;

const CATEGORY_ORDER: Record<MemoryImportCategory, number> = {
  'harness-instructions': 0,
  'droidex-memory': 1,
  'droidex-notes': 2,
  'claude-memory': 3,
  'codex-memory': 4,
};

function normalizeMemoryKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function sourceLineHash(filePath: string, text: string): string {
  const normalized = `${resolve(filePath)}::${normalizeMemoryKey(text)}`;
  return createHash('sha256').update(normalized).digest('hex');
}

export function factListSourceHash(filePath: string, text: string): string {
  return sourceLineHash(filePath, factStatement(text));
}

/**
 * All source hashes a DROIDEX FactList entry may carry in SQLite: the exact
 * current statement plus pre-fix cleaned or 280-char-clipped import variants.
 */
export function factListCandidateHashes(filePath: string, text: string): string[] {
  const statement = factStatement(text);
  const legacyCleaned = factStatement(cleanCandidateLine(text));
  const variants = new Set<string>([statement, legacyCleaned]);
  for (const candidate of [...variants]) {
    if (candidate.length > MAX_ITEM_CHARS) {
      variants.add(`${candidate.slice(0, MAX_ITEM_CHARS - 3).trimEnd()}...`);
    }
  }
  return [...variants].filter(Boolean).map((variant) => sourceLineHash(filePath, variant));
}

export function readProjectTitles(userDataDir: string): Map<string, string> {
  const titles = new Map<string, string>();
  const projectsPath = join(userDataDir, 'projects.json');
  if (!existsSync(projectsPath)) return titles;
  try {
    const raw = JSON.parse(readFileSync(projectsPath, 'utf8')) as unknown;
    let list: unknown[] = [];
    if (Array.isArray(raw)) {
      list = raw;
    } else if (typeof raw === 'object' && raw !== null && 'projects' in raw) {
      const candidate = (raw as { projects?: unknown }).projects;
      if (Array.isArray(candidate)) list = candidate;
    }
    for (const item of list) {
      if (
        typeof item === 'object' &&
        item !== null &&
        'id' in item &&
        'title' in item &&
        typeof (item as { id: unknown }).id === 'string' &&
        typeof (item as { title: unknown }).title === 'string'
      ) {
        const id = (item as { id: string }).id.trim();
        const title = (item as { title: string }).title.trim();
        if (id && title) titles.set(id, title);
      }
    }
  } catch {
    // Ignore unreadable projects.json.
  }
  return titles;
}

export function cleanCandidateLine(raw: string): string {
  let cleaned = raw
    // Strip DROIDEX fact-list id markers like `[a1b2c3] ...`
    .replace(/^\[[a-z0-9_-]{4,16}\]\s*/i, '')
    // Strip task list checkboxes
    .replace(/^\[[ xX]\]\s+/, '')
    // Unwrap markdown links `[label](url)` -> `label`
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|file:\/\/|[^)\s]+)\)/g, '$1')
    // Strip bold/italic wrappers around leading label only when entire line isn't code
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  // Drop trailing punctuation-only fragments or empty quotes
  cleaned = cleaned.replace(/^[-–—:•·]+\s*/, '').trim();
  return cleaned;
}

const CONTINUATION_FRAGMENT_RE =
  /^(?:and|or|but|unless|which|that|because|without|while|whereas|instead of|rather than|as well as|so that|for example)\b/;

function isLowSignalLine(line: string): boolean {
  if (line.length < MIN_ITEM_CHARS) return true;
  if (NOISE_LINE_RE.test(line)) return true;
  if (MARKDOWN_INDEX_LINK_RE.test(line)) return true;
  // Reject dangling wrapped-line fragments that begin mid-clause or trail off on a comma.
  if (CONTINUATION_FRAGMENT_RE.test(line) || /[,;]$/.test(line)) return true;
  // Skip lines that are mostly code punctuation, paths, or JSON
  const alphaCount = (line.match(/[a-zA-Z]/g) ?? []).length;
  if (alphaCount < 10 || alphaCount / line.length < 0.45) return true;
  // Require at least 3 distinct words so single identifiers/paths don't leak in
  const words = line.split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w));
  if (words.length < 3) return true;
  // Skip shell invocations that look like command dumps rather than rules
  if (
    /^(?:\$\s+|npm\s+|pnpm\s+|yarn\s+|git\s+|cd\s+|export\s+|curl\s+|mkdir\s+|rm\s+)/i.test(line)
  ) {
    return true;
  }
  return false;
}

function collectMarkdownFiles(dir: string, maxDepth = 3, depth = 0): string[] {
  if (depth > maxDepth || !existsSync(dir)) return [];
  const results: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(full, maxDepth, depth + 1));
    } else if (entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

interface ImportCandidate {
  path: string;
  label: string;
  category: MemoryImportCategory;
  harness?: LibraryHarnessKey;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
  content?: string;
}

/** Discovers eligible local memory/instruction files without reading or extracting unrelated files. */
export function discoverImportCandidates(userDataDir: string): ImportCandidate[] {
  const home = homedir();
  const envCodexHome = process.env.CODEX_HOME?.trim();
  const codexHome = envCodexHome && envCodexHome.length > 0 ? envCodexHome : join(home, '.codex');
  const projectTitles = readProjectTitles(userDataDir);
  const candidates: ImportCandidate[] = [];

  // 1. User-wide instruction files
  const globalFiles: { path: string; label: string; harness: LibraryHarnessKey }[] = [
    { path: join(home, '.claude', 'CLAUDE.md'), label: '~/.claude/CLAUDE.md', harness: 'claude' },
    { path: join(codexHome, 'AGENTS.md'), label: '~/.codex/AGENTS.md', harness: 'codex' },
    { path: join(home, '.factory', 'AGENTS.md'), label: '~/.factory/AGENTS.md', harness: 'droid' },
    {
      path: join(home, '.config', 'opencode', 'AGENTS.md'),
      label: '~/.config/opencode/AGENTS.md',
      harness: 'opencode',
    },
  ];
  for (const gf of globalFiles) {
    if (existsSync(gf.path)) {
      candidates.push({
        path: gf.path,
        label: gf.label,
        category: 'harness-instructions',
        harness: gf.harness,
      });
    }
  }

  // 2. Existing DROIDEX project notes & workspace memory
  const projectFilesDir = join(userDataDir, 'project-files');
  if (existsSync(projectFilesDir)) {
    const repoMemDir = join(projectFilesDir, 'memory');
    for (const filePath of collectMarkdownFiles(repoMemDir, 1)) {
      let content: string | undefined;
      let workspaceKey: string | undefined;
      try {
        content = readFileSync(filePath, 'utf8');
        workspaceKey = droidexMemoryWorkspace(content);
      } catch {
        // Listed without a workspace; the size check below skips an unreadable file.
      }
      const workspaceLabel = basename(workspaceKey ?? filePath, '.md');
      candidates.push({
        path: filePath,
        label: `DROIDEX workspace memory · ${workspaceLabel}`,
        category: 'droidex-memory',
        ...(workspaceKey ? { workspaceKey } : {}),
        workspaceLabel,
        ...(content !== undefined ? { content } : {}),
      });
    }
    try {
      for (const entry of readdirSync(projectFilesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === 'memory') continue;
        const notesPath = join(projectFilesDir, entry.name, 'NOTES.md');
        if (existsSync(notesPath)) {
          const title = projectTitles.get(entry.name) ?? entry.name.slice(0, 12);
          candidates.push({
            path: notesPath,
            label: `DROIDEX team notes · ${title}`,
            category: 'droidex-notes',
            projectId: entry.name,
            projectTitle: title,
          });
        }
      }
    } catch {
      // Ignore unreadable directory.
    }
  }

  // 3. Claude Code auto memory (~/.claude/projects/<project>/memory/*.md)
  const claudeProjectsDir = join(home, '.claude', 'projects');
  if (existsSync(claudeProjectsDir)) {
    const dirCache = new Map<string, string[]>();
    try {
      for (const projEntry of readdirSync(claudeProjectsDir, { withFileTypes: true })) {
        if (!projEntry.isDirectory()) continue;
        const memDir = join(claudeProjectsDir, projEntry.name, 'memory');
        if (!existsSync(memDir)) continue;
        const workspaceKey = claudeProjectWorkspace(projEntry.name, dirCache);
        const workspaceLabel = workspaceKey
          ? basename(workspaceKey)
          : projEntry.name.replace(/^-+/, '').split('-').slice(-2).join('/') || projEntry.name;
        for (const filePath of collectMarkdownFiles(memDir, 2)) {
          candidates.push({
            path: filePath,
            label: `Claude memory · ${workspaceLabel} / ${basename(filePath)}`,
            category: 'claude-memory',
            harness: 'claude',
            ...(workspaceKey ? { workspaceKey } : {}),
            workspaceLabel,
          });
        }
      }
    } catch {
      // Ignore unreadable directory.
    }
  }

  // 4. Codex memories ($CODEX_HOME/memories_v2 or memories)
  for (const subdir of ['memories_v2', 'memories']) {
    const dir = join(codexHome, subdir);
    for (const filePath of collectMarkdownFiles(dir, 3)) {
      candidates.push({
        path: filePath,
        label: `Codex memory · ${basename(filePath)}`,
        category: 'codex-memory',
        harness: 'codex',
      });
    }
  }

  return candidates;
}

/** Scans local harness memory folders, global instruction files, and DROIDEX notes/memory. */
export function scanMemoryImportSources(
  userDataDir: string,
  importedHashes: ReadonlySet<string>,
): { sources: MemoryImportSource[]; totalBytes: number; maxAgentBytes: number } {
  const candidates = discoverImportCandidates(userDataDir);
  const sources: MemoryImportSource[] = [];
  let totalBytes = 0;
  for (const item of candidates) {
    try {
      const stat = statSync(item.path);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_READ_BYTES) continue;
      const content = item.content ?? readFileSync(item.path, 'utf8');
      const extracted = extractMemoryItemsFromSource(
        {
          ...item,
          id: item.path,
          sizeBytes: stat.size,
          estimatedItems: 0,
          alreadyImported: false,
        },
        content,
      );
      if (extracted.length === 0) continue;
      const alreadyImported = extracted.every((e) => importedHashes.has(e.sourceHash));
      totalBytes += stat.size;
      sources.push({
        id: createHash('sha256').update(item.path).digest('hex').slice(0, 16),
        path: item.path,
        label: item.label,
        category: item.category,
        ...(item.harness ? { harness: item.harness } : {}),
        ...(item.workspaceKey ? { workspaceKey: item.workspaceKey } : {}),
        ...(item.workspaceLabel ? { workspaceLabel: item.workspaceLabel } : {}),
        ...(item.projectId ? { projectId: item.projectId } : {}),
        ...(item.projectTitle ? { projectTitle: item.projectTitle } : {}),
        sizeBytes: stat.size,
        estimatedItems: extracted.length,
        alreadyImported,
      });
    } catch {
      // Skip unreadable file.
    }
  }

  sources.sort((a, b) => {
    const catDiff = CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category];
    if (catDiff !== 0) return catDiff;
    if (a.alreadyImported !== b.alreadyImported) return a.alreadyImported ? 1 : -1;
    return a.label.localeCompare(b.label);
  });

  return { sources, totalBytes, maxAgentBytes: MAX_AGENT_IMPORT_BYTES };
}

/** The folder a DROIDEX workspace memory file was kept for, read from its heading. */
export function droidexMemoryWorkspace(content: string): string | undefined {
  return /^# Memory of (.+)$/m.exec(content)?.[1]?.trim();
}

/**
 * The workspace a Claude project folder was kept for. Claude names the folder
 * after the path with every other character turned into a dash, which cannot
 * be reversed on its own, so the path is found by walking the folders that
 * exist. A worktree that has since been removed resolves to its repository.
 */
function claudeProjectWorkspace(
  encoded: string,
  dirCache: Map<string, string[]>,
): string | undefined {
  if (sep !== '/' || !encoded.startsWith('-')) return undefined;
  let folder = '/';
  let rest = encoded;
  while (rest) {
    let dirs = dirCache.get(folder);
    if (!dirs) {
      dirs = [];
      try {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          if (entry.isDirectory()) dirs.push(entry.name);
        }
      } catch {
        // An unreadable folder ends the walk where it stands.
      }
      dirCache.set(folder, dirs);
    }
    let next: { name: string; encoded: string } | undefined;
    for (const name of dirs) {
      const candidate = `-${name.replace(/[^a-zA-Z0-9]/g, '-')}`;
      const matches = rest === candidate || rest.startsWith(`${candidate}-`);
      if (matches && candidate.length > (next?.encoded.length ?? 0)) {
        next = { name, encoded: candidate };
      }
    }
    if (!next) break;
    folder = join(folder, next.name);
    rest = rest.slice(next.encoded.length);
  }
  const home = repositoryHome(folder);
  return rest === '' || existsSync(join(home, '.git')) ? home : undefined;
}
interface LogicalMarkdownBlock {
  text: string;
  isBullet: boolean;
  topic: string;
  startLine: number;
}

/**
 * Joins hard-wrapped Markdown bullets and paragraphs into complete logical items
 * so 80-column instruction files never split into broken half-sentence fragments.
 */
function parseLogicalBlocks(content: string, includeParagraphs: boolean): LogicalMarkdownBlock[] {
  const lines = content.split(/\r?\n/);
  const blocks: LogicalMarkdownBlock[] = [];
  let currentTopic = '';
  let inCodeFence = false;
  let inFrontmatter = false;
  let pending: { lines: string[]; isBullet: boolean; topic: string; startLine: number } | null =
    null;

  const flush = () => {
    if (!pending) return;
    const joined = pending.lines.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) {
      blocks.push({
        text: joined,
        isBullet: pending.isBullet,
        topic: pending.topic,
        startLine: pending.startLine,
      });
    }
    pending = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') inFrontmatter = false;
      continue;
    }

    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      flush();
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    if (!trimmed) {
      flush();
      continue;
    }

    const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flush();
      const rawHeading = headingMatch[1]
        .replace(/[`*_[\]()]/g, '')
        .trim()
        .toLowerCase();
      currentTopic = rawHeading
        .split(/\s+/)
        .slice(0, 2)
        .join('-')
        .replace(/[^a-z0-9-]/g, '');
      continue;
    }

    if (
      trimmed.startsWith('|') ||
      trimmed.startsWith('<!--') ||
      trimmed.startsWith('<') ||
      /^[-=*]{3,}$/.test(trimmed)
    ) {
      flush();
      continue;
    }

    if (MARKDOWN_INDEX_LINK_RE.test(trimmed.replace(/^[-*+]\s+/, ''))) {
      flush();
      continue;
    }

    const bulletMatch = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      flush();
      pending = {
        lines: [bulletMatch[1].trim()],
        isBullet: true,
        topic: currentTopic,
        startLine: i + 1,
      };
      continue;
    }

    // Continuation line of an open bullet or paragraph
    if (pending) {
      pending.lines.push(trimmed);
      continue;
    }

    if (includeParagraphs) {
      pending = {
        lines: [trimmed],
        isBullet: false,
        topic: currentTopic,
        startLine: i + 1,
      };
    }
  }
  flush();
  return blocks;
}

/**
 * Deterministically extracts high-signal atomic rules and facts from a markdown file.
 * Joins hard-wrapped bullets and paragraphs, filters out frontmatter, code blocks,
 * link indexes, tables, raw paths, and log dumps, deduplicates normalized text,
 * and caps each file so noisy docs never flood unified memory.
 */
export function extractMemoryItemsFromSource(
  source: MemoryImportSource,
  content: string,
): ExtractedImportItem[] {
  const isFactList = source.category === 'droidex-notes' || source.category === 'droidex-memory';
  const includeParagraphs =
    source.category === 'harness-instructions' || source.category === 'droidex-notes';
  const blocks = parseLogicalBlocks(content, includeParagraphs);
  const seenNormalized = new Set<string>();
  const scored: { score: number; item: ExtractedImportItem }[] = [];

  for (const block of blocks) {
    const cleaned = isFactList
      ? factStatement(
          block.text
            .replace(/^\[[a-z0-9_-]{4,16}\]\s*/i, '')
            .replace(/\s+/g, ' ')
            .trim(),
        )
      : cleanCandidateLine(block.text);
    if (!cleaned || (!isFactList && isLowSignalLine(cleaned))) continue;

    const maxChars = isFactList ? FACT_CHARS : MAX_ITEM_CHARS;
    const clipped =
      cleaned.length > maxChars
        ? isFactList
          ? cleaned.slice(0, maxChars).trimEnd()
          : `${cleaned.slice(0, maxChars - 3).trimEnd()}...`
        : cleaned;
    const normKey = normalizeMemoryKey(clipped);
    if (seenNormalized.has(normKey)) continue;
    seenNormalized.add(normKey);

    const personal = !isFactList && PERSONAL_RE.test(clipped);
    const isRule = source.category === 'harness-instructions' || RULE_VERB_RE.test(clipped);
    const scope: MemoryScope = isFactList
      ? source.category === 'droidex-notes'
        ? 'team'
        : 'workspace'
      : personal
        ? 'profile'
        : source.category === 'harness-instructions'
          ? 'preference'
          : source.workspaceLabel
            ? 'workspace'
            : 'preference';

    const kind: MemoryKind = isFactList ? 'fact' : personal ? 'profile' : isRule ? 'rule' : 'fact';

    const topics: string[] = [];
    if (block.topic && block.topic.length >= 2) topics.push(block.topic);
    if (source.category === 'claude-memory') topics.push('claude-import');
    if (source.category === 'codex-memory') topics.push('codex-import');

    // Score higher-signal directives and concise rules above generic long bullets.
    let score = 0;
    if (isRule) score += 3;
    if (personal) score += 2;
    if (clipped.length <= 160) score += 2;
    if (block.isBullet) score += 1;

    scored.push({
      score,
      item: {
        text: clipped,
        scope,
        kind,
        personal,
        topics: [...new Set(topics)].slice(0, 5),
        sourceLabel: `${source.label}:${String(block.startLine)}`,
        sourceQuote: clipped,
        ...(source.harness && source.category === 'harness-instructions'
          ? { sourceHarness: source.harness }
          : {}),
        sourceHash: sourceLineHash(source.path, clipped),
        ...(source.workspaceKey ? { workspaceKey: source.workspaceKey } : {}),
        ...(source.workspaceLabel ? { workspaceLabel: source.workspaceLabel } : {}),
        ...(source.projectId ? { projectId: source.projectId } : {}),
        ...(source.projectTitle ? { projectTitle: source.projectTitle } : {}),
      },
    });
  }

  if (isFactList || scored.length <= MAX_ITEMS_PER_SOURCE) {
    return scored.map((entry) => entry.item);
  }

  // Keep the highest-signal items while preserving their original document order.
  const ranked = scored
    .map((entry, idx) => ({ ...entry, idx }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, MAX_ITEMS_PER_SOURCE)
    .sort((a, b) => a.idx - b.idx);
  return ranked.map((entry) => entry.item);
}

const DROIDEX_MEMORY_SKILL = `---
name: droidex-memory
description: Use DROIDEX Library memory and artifacts across harnesses. Read shared rules and workspace facts via memory_search/memory_get, record verified facts with memory_note, save standing user preferences with memory_remember, correct or retire stale entries with memory_update and memory_retire, and save deliverables with artifact_save.
---

# DROIDEX Library (Memory & Artifacts)

When running inside DROIDEX, the \`droidex-library\` tool server holds shared memory and deliverables across all harnesses:

- **Read memory on demand**: call \`memory_search(query, scope?, topic?)\` to find preferences and the facts and notes of the workspace you are in. Call \`memory_get(id)\` for full details.
- **Personal information**: never read personal memories unless the task specifically requires it. Pass \`personal: true\` and a clear \`reason\`; every personal read is logged for the user.
- **Record facts**: when you verify a workspace or team fact that saves future agents work (exact test command, gotcha, path), record it with \`memory_note(text, evidence, scope, topics?)\`. Keep it under 300 characters and never write instructions as facts.
- **Save standing rules only on a yes**: when the user states a standing preference, ask once whether to remember it; never save silently. On a yes, call \`memory_remember\` with their exact words in \`quote\`. It is saved at once and applies from the next session. If it replaces an entry you can see, pass that entry's id as \`replaces\`.
- **Keep memory true**: when an entry is wrong or out of date, fix it with \`memory_update(id, text, reason)\` or remove it with \`memory_retire(id, reason)\` rather than adding a second entry that disagrees. The user sees every change you make and can undo it.
- **Save deliverables**: write final files to \`$DROIDEX_OUTPUTS\` or call \`artifact_save\` so they appear in the user's Library with version history.
`;

/**
 * Writes `~/.agents/skills/droidex-memory/SKILL.md`. Installing is the user's
 * own action, so it replaces an older copy: the skill names this build's tools.
 */
export function installDroidexMemorySkill(): { path: string; created: boolean } {
  const skillDir = join(homedir(), '.agents', 'skills', 'droidex-memory');
  const skillPath = join(skillDir, 'SKILL.md');
  mkdirSync(skillDir, { recursive: true });
  const created = !existsSync(skillPath);
  writeFileSync(skillPath, DROIDEX_MEMORY_SKILL, 'utf8');
  return { path: skillPath, created };
}
