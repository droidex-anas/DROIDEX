import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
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

  it('bounds LibraryService.snapshot() payload size for large Libraries', () => {
    const userDataDir = createTempDir('droidex-large-snapshot-');
    const service = new LibraryService(userDataDir);
    try {
      const longBody = `${'alpha beta gamma '.repeat(120)}`;
      for (let i = 0; i < 1020; i += 1) {
        service.saveArtifact({
          title: `Doc ${String(i)}`,
          kind: 'doc',
          content: `# Doc ${String(i)}\n\n${longBody}`,
          authorKind: 'agent',
        });
      }
      const snap = service.snapshot();
      assert.equal(snap.artifacts.length, 1000);
      assert.ok(snap.artifacts.every((a) => a.previewText.length <= 400));
      const payloadBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
      assert.ok(payloadBytes < 2_500_000, `Snapshot too large: ${String(payloadBytes)} bytes`);

      // Full content remains readable on demand.
      const full = service.readArtifact(snap.artifacts[0].id);
      assert.ok((full.content?.length ?? 0) > 1200);
    } finally {
      service.close();
    }
  });

  it('preserves version history when an artifact changes extension across versions', () => {
    const userDataDir = createTempDir('droidex-version-ext-');
    const service = new LibraryService(userDataDir);
    try {
      const v1 = service.saveArtifact({
        title: 'Spec',
        kind: 'doc',
        ext: '.md',
        content: '# Version 1 Markdown',
        authorKind: 'user',
      });
      assert.equal(v1.ext, '.md');

      const v2 = service.saveArtifact({
        id: v1.id,
        title: 'Spec',
        kind: 'doc',
        ext: '.txt',
        mimeType: 'text/plain',
        content: 'Version 2 plain text',
        authorKind: 'user',
      });
      assert.equal(v2.currentVersion, 2);
      assert.equal(v2.ext, '.txt');

      // Reading and downloading v1 still resolves the .md object.
      const readV1 = service.readArtifact(v1.id, 1);
      assert.equal(readV1.content, '# Version 1 Markdown');
      const objV1 = service.resolveObjectFile(v1.id, 1);
      assert.ok(objV1);
      assert.equal(objV1.mimeType, 'text/markdown');
      assert.ok(objV1.filename.endsWith('.md'));

      // Restoring v1 restores both its content and its .md extension.
      const v3 = service.updateArtifact({ id: v1.id, restoreVersion: 1 });
      assert.equal(v3.currentVersion, 3);
      assert.equal(v3.ext, '.md');
      assert.equal(service.readArtifact(v1.id, 3).content, '# Version 1 Markdown');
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
