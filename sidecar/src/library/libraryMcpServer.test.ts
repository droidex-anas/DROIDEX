import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { createLibraryCommandHandler } from './libraryBridge.js';
import { LibraryDatabase } from './libraryDatabase.js';
import { extractMemoryItemsFromSource } from './libraryImport.js';
import { LibraryService } from './LibraryService.js';
import { createLibraryMcpServer } from './libraryMcpServer.js';
import { ProjectFiles } from '../projects/projectFiles.js';
import { ProjectService } from '../projects/ProjectService.js';
import type { ProjectPort } from '../projects/sessions.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function callMcpTool(
  server: ReturnType<typeof createLibraryMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const config = await server.start();
  try {
    assert.ok('url' in config);
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...Object.fromEntries(config.headers?.map((h) => [h.name, h.value]) ?? []),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    const raw = await response.text();
    const jsonLine = raw
      .split('\n')
      .map((line) => line.replace(/^data:\s*/, '').trim())
      .find((line) => line.startsWith('{'));
    assert.ok(jsonLine, `Expected JSON-RPC payload, got: ${raw}`);
    const parsed = JSON.parse(jsonLine) as {
      error?: { message?: string };
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    if (parsed.error) {
      return { isError: true, text: parsed.error.message ?? raw };
    }
    const text = parsed.result?.content?.map((c) => c.text ?? '').join('\n') ?? '';
    return { isError: parsed.result?.isError === true, text };
  } finally {
    await server.close();
  }
}

describe('Library MCP boundaries and data integrity', () => {
  it('enforces session workspace and outputs roots on artifact_save and blocks symlink escapes', async () => {
    const root = createTempDir('droidex-mcp-boundary-');
    const userDataDir = join(root, 'userdata');
    const workspace = join(root, 'workspace');
    const outside = join(root, 'outside');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const secretFile = join(outside, 'secret.txt');
    const workspaceFile = join(workspace, 'notes.md');
    const escapeLink = join(workspace, 'escape.txt');
    writeFileSync(secretFile, 'TOP_SECRET_CREDENTIAL', 'utf8');
    writeFileSync(workspaceFile, '# Workspace Note\n', 'utf8');
    symlinkSync(secretFile, escapeLink);

    const service = new LibraryService(userDataDir);
    try {
      const ctx = service.prepareSessionContext({
        appSessionId: 'sess-1',
        provider: 'claude',
        workspaceKey: workspace,
      });
      const outputFile = join(ctx.outputsDir, 'report.md');
      writeFileSync(outputFile, '# Generated Report\n', 'utf8');

      let activeSession: string | undefined = 'sess-1';
      let sessionCwd: string | undefined = workspace;
      const server = createLibraryMcpServer(
        service,
        () => activeSession,
        () => ({ cwd: sessionCwd, title: 'Chat', provider: 'claude' }),
      );

      // Outside file is rejected.
      const deniedOutside = await callMcpTool(server, 'artifact_save', {
        title: 'Secret',
        path: secretFile,
      });
      assert.equal(deniedOutside.isError, true);
      assert.match(deniedOutside.text, /Access denied/i);

      // Symlink inside workspace pointing outside is rejected.
      const deniedSymlink = await callMcpTool(server, 'artifact_save', {
        title: 'Symlink Secret',
        path: escapeLink,
      });
      assert.equal(deniedSymlink.isError, true);
      assert.match(deniedSymlink.text, /Access denied/i);

      // Session without workspace or outputs dir cannot save by path.
      activeSession = 'sess-no-root';
      sessionCwd = undefined;
      const deniedNoRoot = await callMcpTool(server, 'artifact_save', {
        title: 'No root',
        path: workspaceFile,
      });
      assert.equal(deniedNoRoot.isError, true);
      assert.match(deniedNoRoot.text, /workspace or DROIDEX_OUTPUTS/i);

      // Valid workspace and outputs files succeed.
      activeSession = 'sess-1';
      sessionCwd = workspace;
      const okWorkspace = await callMcpTool(server, 'artifact_save', {
        title: 'Workspace Note',
        path: workspaceFile,
      });
      assert.equal(okWorkspace.isError, false);

      const okOutputs = await callMcpTool(server, 'artifact_save', {
        title: 'Generated Report',
        path: outputFile,
      });
      assert.equal(okOutputs.isError, false);
      assert.equal(service.searchArtifacts({}).length, 2);
    } finally {
      service.close();
    }
  });

  it('never auto-retires or discloses personal memories through memory_remember', async () => {
    const userDataDir = createTempDir('droidex-mcp-personal-');
    const service = new LibraryService(userDataDir);
    try {
      const secretRule = service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Always use vim keybindings for personal journal drafts.',
        personal: true,
        sourceKind: 'user',
      }).entry;

      const server = createLibraryMcpServer(
        service,
        () => 'sess-2',
        () => ({ cwd: '/repo', title: 'Chat', provider: 'claude' }),
      );

      // Opposing rule must not auto-retire or disclose the personal rule.
      const opposing = await callMcpTool(server, 'memory_remember', {
        scope: 'preference',
        kind: 'rule',
        text: 'Never use vim keybindings for personal journal drafts.',
        quote: 'user asked not to use vim keybindings',
      });
      assert.equal(opposing.isError, false);
      const opposingPayload = JSON.parse(opposing.text) as { replaced: unknown };
      assert.equal(opposingPayload.replaced, null);
      assert.equal(service.memory.get(secretRule.id, { reason: 'verify' })?.status, 'active');

      // Explicit replacement of a personal memory must redact its text in the MCP response.
      const explicit = await callMcpTool(server, 'memory_remember', {
        scope: 'preference',
        kind: 'rule',
        text: 'Use standard macOS keybindings for journal drafts.',
        personal: true,
        quote: 'user updated preference',
        replaces: secretRule.id,
      });
      assert.equal(explicit.isError, false);
      assert.ok(!explicit.text.includes('vim keybindings'));
      const explicitPayload = JSON.parse(explicit.text) as {
        replaced: { id: string; personal?: boolean; text?: string } | null;
      };
      assert.deepEqual(explicitPayload.replaced, { id: secretRule.id, personal: true });
    } finally {
      service.close();
    }
  });

  it('bounds LibraryService.snapshot() payload with 8,000 memories and replies only to requesting client', async () => {
    const userDataDir = createTempDir('droidex-large-memories-');
    const seedDb = new LibraryDatabase(join(userDataDir, 'library', 'library.db'));
    const now = Date.now();
    const longQuote = 'quote '.repeat(120);
    seedDb.transaction(() => {
      const stmt = seedDb.db.prepare(
        `INSERT INTO memories
          (id, scope, kind, text, topics_json, personal, status, workspace_key, workspace_label, source_kind, source_quote, created_at, updated_at)
         VALUES (?, 'workspace', 'fact', ?, '[]', 0, 'active', '/tmp/ws-large', 'ws-large', 'import', ?, ?, ?)`,
      );
      for (let i = 0; i < 8000; i += 1) {
        stmt.run(
          `mem-${String(i)}`,
          `Imported rule ${String(i)}: verify subsystem ${String(i)} before merging into main.`,
          longQuote,
          now + i,
          now + i,
        );
      }
    });
    seedDb.close();

    const service = new LibraryService(userDataDir);
    try {
      const snap = service.snapshot({ workspaceKey: '/tmp/ws-large' });
      const payloadBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
      assert.ok(
        payloadBytes < 3_500_000,
        `Snapshot with 8,000 memories exceeded 3.5 MiB: ${String(payloadBytes)} bytes`,
      );
      assert.ok(snap.memories.length > 0 && snap.memories.length <= 1500);
      assert.ok(snap.memories.every((m) => (m.sourceQuote?.length ?? 0) <= 400));

      // Verify libraryBridge sends library.snapshot only to the requesting client, never broadcast.
      const broadcastEvents: ServerEvent[] = [];
      const directReplies: ServerEvent[] = [];
      const handle = createLibraryCommandHandler({
        library: service,
        syncLibrary: () => Promise.resolve({ artifactsAdded: 0, memoriesAdded: 0 }),
        emit: (event) => {
          broadcastEvents.push(event);
        },
      });
      await handle(
        { type: 'library.snapshot', requestId: 'req-snap-1', workspaceKey: '/tmp/ws-large' },
        (event) => {
          directReplies.push(event);
        },
      );
      assert.equal(broadcastEvents.length, 0);
      assert.equal(directReplies.length, 1);
      assert.equal(directReplies[0]?.type, 'library.snapshot');
    } finally {
      service.close();
    }
  });

  it('keeps older artifacts beyond the snapshot cap searchable and openable by ID', () => {
    const userDataDir = createTempDir('droidex-large-snapshot-');
    const service = new LibraryService(userDataDir);
    try {
      const oldest = service.saveArtifact({
        title: 'Ancient Architecture Blueprint',
        kind: 'doc',
        content: '# Ancient Architecture Blueprint\n\nunique-token-beyond-cap',
        authorKind: 'user',
        capturedAt: 1_700_000_000_000,
      });
      const longBody = `${'alpha beta gamma '.repeat(120)}`;
      for (let i = 0; i < 1010; i += 1) {
        service.saveArtifact({
          title: `Doc ${String(i)}`,
          kind: 'doc',
          content: `# Doc ${String(i)}\n\n${longBody}`,
          authorKind: 'agent',
          capturedAt: 1_700_000_001_000 + i,
        });
      }
      const snap = service.snapshot();
      assert.ok(snap.artifacts.length <= 1000);
      assert.ok(snap.artifacts.every((a) => a.previewText.length <= 400));
      assert.equal(
        snap.artifacts.some((a) => a.id === oldest.id),
        false,
      );
      const payloadBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
      assert.ok(payloadBytes < 3_500_000, `Snapshot too large: ${String(payloadBytes)} bytes`);

      // Older artifact remains discoverable via searchArtifacts and readable via readArtifact.
      const found = service.searchArtifacts({ query: 'Ancient Architecture Blueprint' });
      assert.ok(found.some((a) => a.id === oldest.id));
      const full = service.readArtifact(oldest.id);
      assert.equal(full.artifact.id, oldest.id);
      assert.ok(full.content?.includes('unique-token-beyond-cap'));
    } finally {
      service.close();
    }
  });

  it('preserves version history across extension changes including extensionless revisions', () => {
    const userDataDir = createTempDir('droidex-version-ext-');
    const wsDir = createTempDir('droidex-version-ws-');
    const service = new LibraryService(userDataDir);
    try {
      const v1 = service.saveArtifact({
        title: 'Report.txt',
        kind: 'file',
        ext: '.txt',
        mimeType: 'text/plain',
        content: 'Version 1 plain text',
        authorKind: 'user',
      });
      assert.equal(v1.ext, '.txt');

      // Append an extensionless revision (e.g. from an extensionless file path).
      const extensionlessPath = join(wsDir, 'Makefile');
      writeFileSync(extensionlessPath, 'all:\n\techo built\n', 'utf8');
      const v2 = service.saveArtifact({
        id: v1.id,
        title: 'Report.txt',
        kind: 'file',
        sourcePath: extensionlessPath,
        mimeType: 'text/plain',
        ext: '',
        authorKind: 'user',
      });
      assert.equal(v2.currentVersion, 2);
      assert.equal(v2.ext, '');

      // Reading and downloading v2 resolves the extensionless blob (not .txt).
      const readV2 = service.readArtifact(v1.id, 2);
      assert.equal(readV2.content, 'all:\n\techo built\n');
      assert.ok(readV2.objectPath);
      const objV2 = service.resolveObjectFile(v1.id, 2);
      assert.ok(objV2);
      assert.equal(objV2.path, readV2.objectPath);

      // Reading and downloading v1 still resolves the .txt object.
      const readV1 = service.readArtifact(v1.id, 1);
      assert.equal(readV1.content, 'Version 1 plain text');
      const objV1 = service.resolveObjectFile(v1.id, 1);
      assert.ok(objV1);
      assert.ok(objV1.path.endsWith('.txt'));

      // Restoring v1 restores .txt, and restoring v2 restores extensionless.
      const v3 = service.updateArtifact({ id: v1.id, restoreVersion: 1 });
      assert.equal(v3.currentVersion, 3);
      assert.equal(v3.ext, '.txt');
      assert.equal(service.readArtifact(v1.id, 3).content, 'Version 1 plain text');

      const v4 = service.updateArtifact({ id: v1.id, restoreVersion: 2 });
      assert.equal(v4.currentVersion, 4);
      assert.equal(v4.ext, '');
      assert.equal(service.readArtifact(v1.id, 4).content, 'all:\n\techo built\n');
    } finally {
      service.close();
    }
  });

  it('retires mirrored Library facts when ProjectService removes a note or workspace memory', async () => {
    const root = createTempDir('droidex-project-retire-');
    const repoDir = join(root, 'repo');
    mkdirSync(join(repoDir, '.git'), { recursive: true });
    const library = new LibraryService(join(root, 'userdata'));
    const files = new ProjectFiles(join(root, 'project-files'));
    const leadSession = sessionSummary({
      appSessionId: 'lead-1',
      provider: 'claude',
      title: 'Lead chat',
      cwd: repoDir,
    });
    const sessions = new Map([[leadSession.appSessionId, leadSession]]);
    const port: ProjectPort = {
      transcriptTail: () => Promise.resolve([]),
      runtimeLoad: () => ({ live: 0, limit: 4 }),
      makeRoom: () => Promise.resolve(true),
      get: (id) => sessions.get(id),
      catalog: () => Promise.resolve([]),
      create: async (_selection, bind) => {
        await bind(leadSession);
        return leadSession;
      },
      deliver: () => Promise.resolve({ status: 'busy', retryOn: 'target' }),
      steer: () => Promise.resolve(false),
      isAsking: () => false,
      awaitingApproval: () => false,
      awaitingAnswer: () => false,
      pendingApproval: () => undefined,
      approveFor: () => Promise.resolve(false),
      isLive: () => true,
      answer: () => false,
      interrupt: () => Promise.resolve(),
      rename: () => Promise.resolve(),
      configure: () => Promise.resolve(),
    };
    const store = {
      load: () => Promise.resolve([]),
      save: () => Promise.resolve(),
    };
    const projects = await ProjectService.open(port, store, () => undefined, files, library);
    try {
      const created = await projects.create({
        title: 'Platform',
        prompt: 'Coordinate platform work',
        provider: 'claude',
        autonomy: 'low',
        cwd: repoDir,
      });
      const note = projects.addNote(
        leadSession.appSessionId,
        'Run database migrations (local) before seeding.',
      );
      const wsFact = projects.remember(
        leadSession.appSessionId,
        'Use pnpm filter web test for frontend checks.',
        'package.json (scripts)',
      );

      assert.equal(
        library.memory.search({ query: 'migrations', projectId: created.projectId }).length,
        1,
      );
      assert.equal(
        library.memory.search({ query: 'pnpm filter', workspaceKey: repoDir }).length,
        1,
      );

      projects.removeNote(leadSession.appSessionId, note.id);
      projects.forget(leadSession.appSessionId, wsFact.id);

      assert.equal(
        library.memory.search({ query: 'migrations', projectId: created.projectId }).length,
        0,
      );
      assert.equal(
        library.memory.search({ query: 'pnpm filter', workspaceKey: repoDir }).length,
        0,
      );
      // Backfilled project notes (including rule-like verbs & legacy attribution-suffixed entries) also retire on removal.
      const legacyNote = projects.addNote(
        leadSession.appSessionId,
        'Always freeze schema changes during release freeze.',
      );
      // Simulate a legacy pre-fix suffixed backfilled row with kind='rule'.
      library.memory.remember({
        scope: 'team',
        kind: 'rule',
        text: legacyNote.text,
        projectId: created.projectId,
        projectTitle: 'Platform',
        sourceKind: 'import',
        sourceLabel: 'Legacy backfill',
      });
      const extracted = extractMemoryItemsFromSource(
        {
          id: 'notes-test',
          path: '/tmp/NOTES.md',
          label: 'DROIDEX project notes · Platform',
          category: 'droidex-notes',
          projectId: created.projectId,
          projectTitle: 'Platform',
          sizeBytes: 100,
          estimatedItems: 1,
          alreadyImported: false,
        },
        `- ${legacyNote.text}\n`,
      );
      assert.equal(extracted.length, 1);
      assert.equal(extracted[0]?.kind, 'fact');
      assert.equal(extracted[0]?.text, 'Always freeze schema changes during release freeze.');

      projects.removeNote(leadSession.appSessionId, legacyNote.id);
      assert.equal(
        library.memory.search({ query: 'release freeze', projectId: created.projectId }).length,
        0,
      );
      const header = library.previewHeader({
        projectId: created.projectId,
        workspaceKey: repoDir,
      }).text;
      assert.ok(!header.includes('database migrations'));
      assert.ok(!header.includes('pnpm filter'));
    } finally {
      projects.close();
      library.close();
    }
  });
});
