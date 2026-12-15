import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { LibraryService } from './LibraryService.js';
import { serveLibraryObjects } from './libraryObjectRoute.js';
import { captureTranscript } from './libraryHistory.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';

const tempDirs: string[] = [];

function createTempService(): { dir: string; service: LibraryService } {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  tempDirs.push(dir);
  return { dir, service: new LibraryService(dir) };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('LibraryService', () => {
  it('serves versioned workbook bytes to the desktop renderer without opening other objects to cross-origin reads', async () => {
    const { service } = createTempService();
    const token = crypto.randomUUID();
    const server = createServer((request, response) => {
      serveLibraryObjects(request, response, token, service);
    });
    try {
      const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff]);
      const book = service.saveArtifact({
        title: 'Costs',
        ext: '.xlsx',
        kind: 'table',
        content: bytes,
      });
      service.saveArtifact({
        id: book.id,
        title: 'Costs',
        ext: '.xlsx',
        kind: 'table',
        content: Buffer.from('revised'),
      });
      const doc = service.saveArtifact({ title: 'Notes', kind: 'doc', content: 'Notes' });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const read = (id: string, origin: string, query = '') =>
        fetch(
          `http://127.0.0.1:${String(address.port)}/library/objects/${id}?token=${token}&version=1${query}`,
          {
            headers: { origin },
          },
        );
      for (const origin of ['null', 'http://127.0.0.1:1420']) {
        const response = await read(book.id, origin);
        assert.equal(response.headers.get('access-control-allow-origin'), origin);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      }
      for (const response of [
        await read(doc.id, 'null'),
        await read(book.id, 'null', '&download=1'),
        await read(book.id, 'https://example.org'),
      ]) {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        await response.body?.cancel();
      }
    } finally {
      server.close();
      service.close();
    }
  });

  it('replays recent paired file changes across transcript pages and respects deletion after restart', async () => {
    const { dir, service } = createTempService();
    const cwd = join(dir, 'repo');
    const path = join(dir, 'session.jsonl');
    const summary = sessionSummary({ appSessionId: 'chat', cwd, provider: 'codex' });
    const now = Date.now();
    const message = (role: string, block: unknown, ts = now) =>
      JSON.stringify({
        type: 'message',
        id: crypto.randomUUID(),
        timestamp: new Date(ts).toISOString(),
        message: { role, content: [block] },
      });
    mkdirSync(cwd);
    for (const name of ['report.md', 'data.csv', 'old.pdf', 'ignored.md'])
      writeFileSync(join(cwd, name), 'contents');
    writeFileSync(join(cwd, 'report.md'), '# **Quarterly outlook**\n\nResults');
    const image = join(dir, 'provider-sessions', 'images', 'chat-result.png');
    mkdirSync(dirname(image), { recursive: true });
    writeFileSync(image, Buffer.from([137, 80, 78, 71]));
    writeFileSync(
      path,
      [
        message('assistant', {
          type: 'tool_use',
          id: 'edit',
          name: 'Edit',
          input: { changes: ['add report.md', 'update data.csv', 'delete ignored.md'] },
        }),
        ...Array.from({ length: 130 }, () =>
          message('assistant', { type: 'text', text: 'working' }),
        ),
        message(
          'assistant',
          { type: 'tool_use', id: 'old', name: 'Write', input: { file_path: 'old.pdf' } },
          now - 31 * 86400000,
        ),
        message(
          'user',
          { type: 'tool_result', tool_use_id: 'old', content: 'done' },
          now - 31 * 86400000,
        ),
        message('assistant', {
          type: 'tool_use',
          id: 'generate',
          name: 'image_generation',
          input: {},
        }),
        message('user', { type: 'tool_result', tool_use_id: 'generate', content: image }),
        message('user', { type: 'tool_result', tool_use_id: 'edit', content: 'done' }),
        message('assistant', {
          type: 'text',
          text: `[Revenue by region](data.csv) and ![Spring collection](${image})`,
        }),
        message('user', { type: 'text', text: '[Wrong title](data.csv)' }),
      ].join('\n') + '\n',
    );
    const replay = (library: LibraryService, current = true) =>
      captureTranscript(
        library,
        summary,
        'chat',
        path,
        undefined,
        now - 30 * 86400000,
        () => current,
      );
    try {
      assert.equal(await replay(service, false), 0);
      assert.equal(await replay(service), 3);
      const items = service.searchArtifacts({ provider: 'codex' });
      assert.deepEqual(items.map((a) => a.title).sort(), [
        'Quarterly outlook',
        'Revenue by region',
        'Spring collection',
      ]);
      for (const item of items) service.deleteArtifact(item.id);
    } finally {
      service.close();
    }
    const reopened = new LibraryService(dir);
    try {
      utimesSync(path, new Date(now + 1000), new Date(now + 1000));
      assert.equal(await replay(reopened), 0);
      await reopened.runBackfill();
      assert.deepEqual(reopened.searchArtifacts(), []);
    } finally {
      reopened.close();
    }
  });
  it('organizes recent profile files by source date, excludes drafts and preserves user edits and deletions', async () => {
    const { dir, service } = createTempService();
    const now = Date.now();
    const day = 86400000;
    const file = (path: string, age: number) => {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, 'original data');
      const time = new Date(now - age * day);
      utimesSync(target, time, time);
      return target;
    };
    try {
      const report = file('chats/reports/report.md', 5);
      file('chats/old.pdf', 31);
      file('chats/node_modules/pkg/guide.md', 1);
      file('chats/script.ts', 2);
      file('project-files/team/forecast.csv', 3);
      const sent = `${'a'.repeat(64)}.pdf`;
      const draft = `${'b'.repeat(64)}.pdf`;
      file(`chat-attachments/objects/${sent}`, 1);
      file(`chat-attachments/objects/${draft}`, 1);
      writeFileSync(
        join(dir, 'chat-attachments/attachments.json'),
        JSON.stringify({
          version: 1,
          objects: {
            [sent]: { state: 'sent', name: 'Proposal.pdf', lastReferencedAt: now - day },
            [draft]: { state: 'draft', name: 'Draft.pdf', lastReferencedAt: now },
          },
        }),
      );
      await service.runBackfill();
      const items = service.searchArtifacts();
      assert.deepEqual(
        items.map((a) => [a.kind, a.authorKind]),
        [
          ['file', 'user'],
          ['table', 'agent'],
          ['doc', 'agent'],
        ],
      );
      assert.equal(items[0]?.title, 'Proposal.pdf');
      assert.equal(items[1]?.title, 'Forecast');
      const doc = items.find((item) => item.sourcePath === report);
      assert.ok(doc);
      service.updateArtifact({ id: doc.id, title: 'My report', content: 'edited in Library' });
      service.deleteArtifact(items[0].id);
      assert.equal((await service.runBackfill()).artifactsAdded, 0);
      assert.equal(service.readArtifact(doc.id).content, 'edited in Library');
      writeFileSync(report, '# Revised report');
      await service.runBackfill();
      assert.equal(service.readArtifact(doc.id).content, '# Revised report');
      assert.equal(service.readArtifact(doc.id).artifact.title, 'My report');
      assert.equal(service.searchArtifacts().length, 2);
    } finally {
      service.close();
    }
  });

  it('links every saved visible Canvas frame, excluding empty reservations', async () => {
    const { dir, service } = createTempService();
    try {
      const board = join(dir, 'canvases', 'board');
      mkdirSync(board, { recursive: true });
      const designs = Array.from({ length: 8 }, (_, i) => ({
        designId: `frame-${i}`,
        name: `Design ${i}`,
        revisionId: `r${i}`,
      }));
      writeFileSync(
        join(board, 'manifest.json'),
        JSON.stringify({
          canvasId: 'board',
          designs: [
            ...designs,
            { designId: 'blank', revisionId: null },
            { designId: 'hidden', hidden: true, revisionId: 'r9' },
          ],
        }),
      );
      assert.equal((await service.runBackfill()).artifactsAdded, 8);
      assert.equal((await service.runBackfill()).artifactsAdded, 0);
      assert.equal(service.searchArtifacts({ kind: 'design' }).length, 8);
      const frame = {
        canvasId: 'board',
        frameId: 'frame-0',
        frameName: 'Account settings',
        revision: 'r0',
      };
      service.captureFrame(frame);
      const linked = service.searchArtifacts({ query: 'Account settings' })[0];
      assert.equal(linked.title, 'Account settings');
      assert.equal(linked.versionCount, 1);
      service.updateArtifact({ id: linked.id, title: 'My design' });
      service.captureFrame({ ...frame, revision: 'new', frameName: 'Settings' });
      assert.equal(service.readArtifact(linked.id).artifact.title, 'My design');
      assert.equal(service.readArtifact(linked.id).artifact.versionCount, 2);
      service.deleteArtifact(linked.id);
      await service.runBackfill();
      assert.equal(service.searchArtifacts({ kind: 'design' }).length, 7);
    } finally {
      service.close();
    }
  });

  it('versions artifacts, restores earlier versions non-destructively, searches via FTS5, and captures DROIDEX_OUTPUTS', () => {
    const { dir, service } = createTempService();
    try {
      const created = service.saveArtifact({
        title: 'Release Runbook',
        kind: 'doc',
        content: '# Release\n\nStep 1: verify sqlite migrations.',
        tags: ['release', 'ops'],
        authorKind: 'user',
      });
      assert.equal(created.currentVersion, 1);
      assert.equal(created.versionCount, 1);

      const updated = service.updateArtifact({
        id: created.id,
        content: '# Release\n\nStep 1: verify sqlite migrations.\nStep 2: cut tag.',
        note: 'Added tag step',
      });
      assert.equal(updated.currentVersion, 2);
      assert.equal(updated.versionCount, 2);

      const v1 = service.readArtifact(created.id, 1);
      assert.equal(typeof v1.content, 'string');
      assert.ok(v1.content?.includes('Step 1'));
      assert.ok(!v1.content?.includes('Step 2'));

      const restored = service.updateArtifact({ id: created.id, restoreVersion: 1 });
      assert.equal(restored.currentVersion, 3);
      assert.equal(restored.versionCount, 3);
      const v3 = service.readArtifact(created.id, 3);
      assert.equal(v3.content, v1.content);

      const hits = service.searchArtifacts({ query: 'migrations' });
      assert.equal(hits.length, 1);
      assert.equal(hits[0]?.id, created.id);

      // Capture files written into a session's DROIDEX_OUTPUTS directory
      const ctx = service.prepareSessionContext({
        appSessionId: 'sess-capture-1',
        workspaceKey: dir,
      });
      writeFileSync(join(ctx.outputsDir, 'benchmark.csv'), 'Metric,Value\nLatency,12ms\n', 'utf8');
      const capturedFirst = service.captureOutputsDir({
        appSessionId: 'sess-capture-1',
        provider: 'claude',
      });
      assert.equal(capturedFirst.length, 1);
      assert.equal(capturedFirst[0]?.kind, 'table');

      // Re-scanning the same unchanged file updates in place without duplicating or bumping version
      const capturedSecond = service.captureOutputsDir({
        appSessionId: 'sess-capture-1',
        provider: 'claude',
      });
      assert.equal(capturedSecond.length, 1);
      assert.equal(capturedSecond[0]?.id, capturedFirst[0]?.id);
      assert.equal(capturedSecond[0]?.versionCount, 1);
    } finally {
      service.close();
    }
  });

  it('enforces the 2,000-char memory header cap, orders team > workspace > preference, hides personal facts, and avoids echoing harness-native imports', () => {
    const { service } = createTempService();
    try {
      service.updateProfile({
        preferredName: 'Anas',
        howToAddress: 'First name, concise',
        timezone: 'America/New_York',
      });

      service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Use strict TypeScript without any assertions.',
        sourceKind: 'import',
        sourceHarness: 'claude',
      });
      service.memory.remember({
        scope: 'workspace',
        kind: 'rule',
        text: 'Run focused unit tests inside this checkout.',
        workspaceKey: '/repo/app',
        workspaceLabel: 'app',
        sourceKind: 'user',
      });
      service.memory.remember({
        scope: 'team',
        kind: 'rule',
        text: 'Coordinate API schema changes with the backend lead.',
        projectId: 'proj-1',
        projectTitle: 'Core Platform',
        sourceKind: 'user',
      });
      service.memory.remember({
        scope: 'profile',
        kind: 'profile',
        text: 'SECRET_HOME_ADDRESS_42_MAPLE',
        personal: true,
        sourceKind: 'user',
      });

      // Add many long preference rules to verify the 2,000-char hard cap
      for (let i = 0; i < 30; i++) {
        service.memory.remember({
          scope: 'preference',
          kind: 'rule',
          text: `Rule ${String(i)}: Always verify edge cases, check resource cleanup, keep diffs minimal, and avoid unnecessary abstractions when changing modules.`,
          topics: ['engineering'],
          sourceKind: 'user',
        });
      }

      const claudeHeader = service.previewHeader({
        projectId: 'proj-1',
        workspaceKey: '/repo/app',
        provider: 'claude',
      });
      assert.equal(claudeHeader.charLimit, 2000);
      assert.ok(claudeHeader.charCount <= claudeHeader.charLimit);
      assert.ok(claudeHeader.text.length <= claudeHeader.charLimit);
      assert.ok(claudeHeader.text.includes('Anas'));
      assert.ok(claudeHeader.text.includes('America/New_York'));
      assert.ok(!claudeHeader.text.includes('SECRET_HOME_ADDRESS_42_MAPLE'));
      // Claude-native imported preference should not be echoed back to Claude
      assert.ok(!claudeHeader.text.includes('Use strict TypeScript without any assertions.'));
      // Team rule appears before workspace rule
      const teamIdx = claudeHeader.text.indexOf('Coordinate API schema changes');
      const wsIdx = claudeHeader.text.indexOf('Run focused unit tests');
      assert.ok(teamIdx >= 0 && wsIdx > teamIdx);

      // Droid gets its tool hint while respecting the same cap
      const droidHeader = service.previewHeader({
        projectId: 'proj-1',
        workspaceKey: '/repo/app',
        provider: 'droid',
      });
      assert.ok(droidHeader.charCount <= droidHeader.charLimit);
      assert.ok(droidHeader.text.includes('memory_search'));
    } finally {
      service.close();
    }
  });

  it('gates personal memories behind explicit reasons and logs every personal read', () => {
    const { service } = createTempService();
    try {
      const { entry: secret } = service.memory.remember({
        scope: 'profile',
        kind: 'profile',
        text: 'Birthday is October 14 and prefers vegetarian restaurants.',
        topics: ['personal', 'food'],
        personal: true,
        sourceKind: 'user',
      });

      // Default search hides personal memories
      const hidden = service.memory.search({ query: 'vegetarian' });
      assert.equal(hidden.length, 0);

      // personal=true without a reason throws
      assert.throws(
        () => service.memory.search({ query: 'vegetarian', personal: true }),
        /reason/i,
      );

      // Direct getMemory without reason throws
      assert.throws(() => service.memory.get(secret.id), /personal memory/i);

      // Explicit reason unlocks personal memory and records an audit log entry
      const allowed = service.memory.search({
        query: 'vegetarian',
        personal: true,
        reason: 'Booking team dinner reservation',
        appSessionId: 'sess-dinner',
        sessionTitle: 'Team offsite planning',
        provider: 'codex',
      });
      assert.equal(allowed.length, 1);
      assert.equal(allowed[0]?.id, secret.id);

      const reads = service.memory.personalReads();
      assert.equal(reads.length, 1);
      assert.equal(reads[0]?.memoryId, secret.id);
      assert.equal(reads[0]?.reason, 'Booking team dinner reservation');
      assert.equal(reads[0]?.provider, 'codex');
    } finally {
      service.close();
    }
  });

  it('finds memories for a natural question, not only for every word of it', () => {
    const { service } = createTempService();
    try {
      const { entry: liked } = service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'I like short, plain commit messages.',
        sourceKind: 'user',
      });
      const { entry: concise } = service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Prefer concise replies.',
        sourceKind: 'user',
      });

      // A general question returns every preference, worded with "like" or not.
      const found = service.memory.search({ query: 'What do I like?' });
      assert.deepEqual(found.map((entry) => entry.id).sort(), [liked.id, concise.id].sort());
      assert.deepEqual(
        service.memory.search({ query: 'commit messages' }).map((entry) => entry.id),
        [liked.id],
      );
    } finally {
      service.close();
    }
  });

  it('lets agents save, correct, and retire memories, each reversible by the user', () => {
    const { service } = createTempService();
    const memory = service.memory;
    const agent = { sourceKind: 'agent', sourceLabel: 'Agent in "Testing"' } as const;
    try {
      const original = memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Always use npm test for running repository checks.',
        sourceKind: 'user',
      }).entry;
      const elsewhere = memory.remember({
        scope: 'workspace',
        kind: 'rule',
        text: 'Always use npm test for running repository checks here.',
        workspaceKey: '/repo/other',
        sourceKind: 'user',
      }).entry;

      // An opposing rule retires the one it contradicts, in its own scope only.
      const opposing = memory.remember({
        ...agent,
        scope: 'preference',
        kind: 'rule',
        text: 'Never use npm test directly; run vitest instead.',
        sourceQuote: 'never run npm test directly here, use vitest',
      });
      assert.equal(opposing.replaced?.id, original.id);
      assert.equal(memory.get(original.id)?.status, 'retired');
      assert.equal(memory.get(elsewhere.id)?.status, 'active');

      // Saying it again, spaced differently, writes nothing.
      const repeat = memory.remember({
        ...agent,
        scope: 'preference',
        kind: 'rule',
        text: '  never use npm test directly;  run vitest instead. ',
      });
      assert.equal(repeat.duplicate, true);
      assert.equal(repeat.entry.id, opposing.entry.id);

      // A correction supersedes the entry, found by the prefix the header shows.
      const corrected = memory.revise({
        id: opposing.entry.id.slice(0, 8),
        text: 'Run vitest for unit tests; never call npm test directly.',
        reason: 'The wording was unclear.',
        sourceLabel: agent.sourceLabel,
      }).entry;
      assert.equal(corrected.replacesId, opposing.entry.id);
      assert.equal(memory.get(opposing.entry.id)?.status, 'retired');

      // Undoing the correction removes it and brings back what it replaced.
      memory.undoAgentChange(corrected.id);
      assert.equal(memory.get(corrected.id), null);
      assert.equal(memory.get(opposing.entry.id)?.status, 'active');

      // An agent's retirement keeps its reason and can be undone too.
      const retired = memory.retire(elsewhere.id, {
        label: agent.sourceLabel,
        reason: 'The repository moved to vitest.',
      });
      assert.equal(retired.status, 'retired');
      assert.equal(retired.retiredReason, 'The repository moved to vitest.');
      memory.undoAgentChange(elsewhere.id);
      assert.equal(memory.get(elsewhere.id)?.status, 'active');
      assert.equal(memory.get(elsewhere.id)?.retiredBy, undefined);

      // What the user wrote is not an agent change.
      assert.throws(() => {
        memory.undoAgentChange(elsewhere.id);
      }, /not an agent change/);
    } finally {
      service.close();
    }
  });

  it('tidies only what agents wrote, on request or once enough piles up, without retriggering itself', async () => {
    const { service } = createTempService();
    const { memory, tidy } = service;
    const prompts: string[] = [];
    const start = (prompt: string) => {
      prompts.push(prompt);
      return Promise.resolve();
    };
    try {
      const mine = memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Write commit messages in plain English.',
        sourceKind: 'user',
      }).entry;
      const secret = memory.remember({
        scope: 'profile',
        kind: 'profile',
        text: 'The user lives in Bangalore.',
        sourceKind: 'agent',
      }).entry;
      const learned = memory.remember({
        scope: 'workspace',
        kind: 'fact',
        text: 'The sidecar tests run with tsx.',
        workspaceKey: '/repo/app',
        sourceKind: 'agent',
      }).entry;

      // One agent-written entry is nothing to merge, and nothing is recorded as run.
      await assert.rejects(tidy.run(start), /nothing to tidy/);
      assert.equal(tidy.state().lastRunAt, undefined);

      for (let index = 0; index < tidy.state().threshold; index += 1) {
        assert.equal(tidy.due(), false);
        memory.remember({
          scope: 'workspace',
          kind: 'fact',
          text: `Learning number ${String(index)} about the build.`,
          workspaceKey: '/repo/app',
          sourceKind: 'agent',
        });
      }
      // Enough has piled up, but scheduling is the user's choice.
      assert.equal(tidy.due(), false);
      tidy.configure({ enabled: true, provider: 'codex', modelId: 'small' });
      assert.equal(tidy.due(), true);

      const given = await tidy.run(start);
      assert.equal(given, tidy.state().threshold + 1);
      assert.ok(prompts[0]?.includes(learned.id));
      assert.ok(!prompts[0]?.includes(mine.id));
      assert.ok(!prompts[0]?.includes(secret.id));
      assert.equal(tidy.due(), false);
      assert.equal(tidy.state().pendingCount, 0);

      // The tidy-up may change an agent's entry, never the user's or a personal one.
      tidy.requireTidyable(learned.id);
      assert.throws(() => {
        tidy.requireTidyable(mine.id);
      }, /only change/);
      assert.throws(() => {
        tidy.requireTidyable(secret.id);
      }, /only change/);

      // What the tidy-up writes is not new work for the next one.
      memory.revise({
        id: learned.id,
        text: 'Sidecar tests run with tsx --test.',
        reason: 'Clearer.',
        sourceLabel: 'Agent in "Tidy memory"',
      });
      tidy.noteWrite();
      assert.equal(tidy.state().pendingCount, 0);

      // A chat that fails to start leaves the entries waiting.
      memory.remember({
        scope: 'workspace',
        kind: 'fact',
        text: 'A later learning about releases.',
        workspaceKey: '/repo/app',
        sourceKind: 'agent',
      });
      await assert.rejects(
        tidy.run(() => Promise.reject(new Error('no model'))),
        /no model/,
      );
      assert.equal(tidy.state().pendingCount, 1);
    } finally {
      service.close();
    }
  });
  it('shares workspace memory across every folder of a repository and keeps it out of other workspaces', () => {
    const { dir, service } = createTempService();
    try {
      const repo = join(dir, 'repo');
      const nested = join(repo, 'packages', 'app');
      const other = join(dir, 'other');
      mkdirSync(join(repo, '.git'), { recursive: true });
      mkdirSync(nested, { recursive: true });
      mkdirSync(join(other, '.git'), { recursive: true });

      service.memory.remember({
        scope: 'workspace',
        kind: 'rule',
        text: 'Run the focused sidecar suite with tsx before pushing.',
        workspaceKey: nested,
        sourceKind: 'agent',
      });

      assert.equal(service.memory.search({ query: 'sidecar', workspaceKey: repo }).length, 1);
      assert.equal(service.memory.search({ query: 'sidecar', workspaceKey: other }).length, 0);
      assert.ok(
        service.previewHeader({ workspaceKey: repo }).text.includes('focused sidecar suite'),
      );
      assert.ok(!service.previewHeader({ workspaceKey: other }).text.includes('focused sidecar'));
    } finally {
      service.close();
    }
  });
  it('imports discovered memory files idempotently and joins hard-wrapped rules', () => {
    const { dir, service } = createTempService();
    const prev = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
    process.env.HOME = dir;
    process.env.CODEX_HOME = join(dir, '.codex');
    try {
      const memoryDir = join(dir, 'project-files', 'memory');
      mkdirSync(memoryDir, { recursive: true });
      const notesPath = join(memoryDir, 'engineering-rules.md');
      writeFileSync(
        notesPath,
        [
          '# Coding rules',
          '- Prefer low-complexity code that is easy to read, debug, and modify.',
          '  Do not overengineer or add dependencies unless it clearly improves the outcome.',
          '- Never silence TypeScript errors with broad casts.',
        ].join('\n'),
        'utf8',
      );
      assert.ok(service.scanImportSources().sources.some((s) => s.path === notesPath));
      assert.deepEqual(service.runLocalImport([notesPath]), {
        importedCount: 2,
        skippedDuplicateCount: 0,
        replacedCount: 0,
      });
      const active = service.memory.list('active');
      assert.equal(active.length, 2);
      assert.ok(active.some((m) => m.text.includes('Do not overengineer')));
      assert.deepEqual(service.runLocalImport([notesPath]), {
        importedCount: 0,
        skippedDuplicateCount: 2,
        replacedCount: 0,
      });
    } finally {
      service.close();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('deduplicates Canvas design artifacts by (canvasId, frameId) across revisions', () => {
    const { service } = createTempService();
    try {
      const frame = { canvasId: 'canvas-1', frameId: 'frame-pricing', frameName: 'Pricing' };
      assert.equal(service.captureFrame({ ...frame, revision: 'rev-1' }), true);
      assert.equal(service.captureFrame({ ...frame, revision: 'rev-1' }), false);
      const [v1] = service.searchArtifacts({ kind: 'design' });
      assert.equal(v1?.versionCount, 1);
      assert.equal(service.captureFrame({ ...frame, revision: 'rev-2' }), true);
      const after = service.searchArtifacts({ kind: 'design' });
      assert.equal(after.length, 1);
      assert.equal(after[0]?.id, v1?.id);
      assert.equal(after[0]?.versionCount, 2);
    } finally {
      service.close();
    }
  });

  it('captures Droid GenerateImage outputs from ~/.factory/generated-images without duplicating inline previews', async () => {
    const { dir, service } = createTempService();
    const prevHome = process.env.HOME;
    const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
    process.env.HOME = dir;
    process.env.DROIDEX_USER_DATA_DIR = dir;
    const now = Date.now();
    const saved = join(dir, '.factory', 'generated-images', 'say-hi.png');
    const missingSaved = join(dir, '.factory', 'generated-images', 'missing.png');
    mkdirSync(join(dir, '.factory', 'generated-images'), { recursive: true });
    writeFileSync(saved, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpgBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
    const transcriptPath = join(dir, 'droid-image.jsonl');
    const summary = sessionSummary({
      appSessionId: 'droid-img-1',
      provider: 'droid',
      modelId: 'gpt-6-luna',
      title: 'generate a image saying HI',
      cwd: join(dir, 'chats'),
      createdAt: now,
      updatedAt: now,
    });
    const row = (role: string, block: unknown) =>
      JSON.stringify({
        type: 'message',
        timestamp: new Date(now).toISOString(),
        message: { role, content: [block] },
      });
    writeFileSync(
      transcriptPath,
      [
        row('assistant', {
          type: 'tool_use',
          id: 'gen-1',
          name: 'GenerateImage',
          input: { prompt: 'Say HI' },
        }),
        row('user', {
          type: 'tool_result',
          tool_use_id: 'gen-1',
          is_error: false,
          content: [
            { type: 'text', text: `Generated image for: "Say HI"\nSaved to: ${saved}` },
            {
              type: 'image',
              source: { type: 'base64', data: jpgBase64, media_type: 'image/jpeg' },
            },
          ],
        }),
        row('assistant', {
          type: 'tool_use',
          id: 'gen-2',
          name: 'GenerateImage',
          input: { prompt: 'Fallback image' },
        }),
        row('user', {
          type: 'tool_result',
          tool_use_id: 'gen-2',
          is_error: false,
          content: [
            { type: 'text', text: `Generated image for: "Fallback"\nSaved to: ${missingSaved}` },
            {
              type: 'image',
              source: { type: 'base64', data: jpgBase64, media_type: 'image/jpeg' },
            },
          ],
        }),
      ].join('\n') + '\n',
    );
    try {
      const added = await captureTranscript(
        service,
        summary,
        'droid-img-1',
        transcriptPath,
        undefined,
        now - 30 * 86400000,
        () => true,
      );
      assert.equal(added, 2);
      const items = service.searchArtifacts({ provider: 'droid', kind: 'image' });
      assert.equal(items.length, 2);
      const savedArtifact = items.find((item) => item.sourcePath === saved);
      assert.ok(savedArtifact);
      assert.equal(savedArtifact.title, 'generate a image saying HI · Image');
      assert.equal(savedArtifact.modelId, 'gpt-6-luna');
      assert.ok(items.some((item) => item.sourcePath?.includes('provider-sessions/images/tool-')));
      service.deleteArtifact(savedArtifact.id);
      utimesSync(transcriptPath, new Date(now + 1000), new Date(now + 1000));
      assert.equal(
        await captureTranscript(
          service,
          summary,
          'droid-img-1',
          transcriptPath,
          undefined,
          now - 30 * 86400000,
          () => true,
        ),
        0,
      );
      assert.equal(service.searchArtifacts({ provider: 'droid', kind: 'image' }).length, 1);
    } finally {
      service.close();
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
      else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    }
  });
});
