import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { createLibraryCommandHandler } from './libraryBridge.js';
import { extractMemoryItemsFromSource } from './libraryImport.js';
import { LibraryService } from './LibraryService.js';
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

describe('LibraryMemory lifecycle', () => {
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

      // Independently saved user rules and agent rules with the same wording must survive note removal.
      const userRule = library.memory.remember({
        scope: 'team',
        kind: 'rule',
        text: 'Never deploy billing changes on Fridays without on-call signoff.',
        projectId: created.projectId,
        projectTitle: 'Platform',
        sourceKind: 'user',
      }).entry;
      const duplicateUserNote = projects.addNote(
        leadSession.appSessionId,
        'Never deploy billing changes on Fridays without on-call signoff.',
      );
      projects.removeNote(leadSession.appSessionId, duplicateUserNote.id);
      assert.equal(library.memory.find(userRule.id)?.status, 'active');

      const agentRule = library.memory.remember({
        scope: 'workspace',
        kind: 'rule',
        text: 'Always run strict typecheck before pushing sidecar changes.',
        workspaceKey: repoDir,
        sourceKind: 'agent',
        sourceLabel: 'Agent rule',
      }).entry;
      const duplicateWsFact = projects.remember(
        leadSession.appSessionId,
        'Always run strict typecheck before pushing sidecar changes.',
        'AGENTS.md',
      );
      projects.forget(leadSession.appSessionId, duplicateWsFact.id);
      assert.equal(library.memory.find(agentRule.id)?.status, 'active');

      // Long notes (281-300 chars) are preserved verbatim by backfill and retired on removeNote.
      const longStatement =
        'Coordinate blue-green cutover for payments-worker-v3 across us-east-1 and eu-west-1 only after verifying idempotency ledger checksums, dead-letter queue drain counters, webhook replay watermarks, and canary p99 latency under 120ms for fifteen consecutive minutes during peak traffic.';
      assert.ok(longStatement.length > 280 && longStatement.length <= 300);
      const longNote = projects.addNote(leadSession.appSessionId, longStatement);
      const extractedLong = extractMemoryItemsFromSource(
        {
          id: 'notes-long',
          path: '/tmp/NOTES.md',
          label: 'DROIDEX project notes · Platform',
          category: 'droidex-notes',
          projectId: created.projectId,
          projectTitle: 'Platform',
          sizeBytes: 400,
          estimatedItems: 1,
          alreadyImported: false,
        },
        `- ${longNote.text}\n`,
      );
      assert.equal(extractedLong.length, 1);
      assert.equal(extractedLong[0]?.text, longStatement);
      // Also verify an already-backfilled legacy 280-char "..." clipped row retires cleanly.
      library.memory.remember({
        scope: 'team',
        kind: 'fact',
        text: `${longStatement.slice(0, 277).trimEnd()}...`,
        projectId: created.projectId,
        projectTitle: 'Platform',
        sourceKind: 'import',
        sourceLabel: 'DROIDEX project notes · Platform',
      });
      projects.removeNote(leadSession.appSessionId, longNote.id);
      assert.equal(
        library.memory.search({ query: 'payments-worker-v3', projectId: created.projectId }).length,
        0,
      );

      // Imported project notes containing personal-looking tokens or markdown keep fact semantics and retire cleanly.
      const personalLookingStatement =
        'Alert **staging** on-call at ops@gmail.com using [runbook](https://example.com/rb).';
      const personalNote = projects.addNote(leadSession.appSessionId, personalLookingStatement);
      const extractedPersonal = extractMemoryItemsFromSource(
        {
          id: 'notes-personal',
          path: join(root, 'project-files', created.projectId, 'NOTES.md'),
          label: 'DROIDEX team notes · Platform',
          category: 'droidex-notes',
          projectId: created.projectId,
          projectTitle: 'Platform',
          sizeBytes: 180,
          estimatedItems: 1,
          alreadyImported: false,
        },
        `- ${personalNote.text}\n`,
      );
      assert.equal(extractedPersonal.length, 1);
      assert.equal(extractedPersonal[0]?.personal, false);
      assert.equal(extractedPersonal[0]?.scope, 'team');
      assert.equal(extractedPersonal[0]?.kind, 'fact');
      assert.equal(extractedPersonal[0]?.text, personalLookingStatement);
      projects.removeNote(leadSession.appSessionId, personalNote.id);
      assert.equal(
        library.memory.search({ query: 'ops@gmail.com', projectId: created.projectId }).length,
        0,
      );

      // Re-adding a previously removed note creates a new active memory instead of duplicating the retired hash.
      const readdedNote = projects.addNote(leadSession.appSessionId, personalLookingStatement);
      assert.equal(
        library.memory.search({ query: 'ops@gmail.com', projectId: created.projectId }).length,
        1,
      );
      projects.removeNote(leadSession.appSessionId, readdedNote.id);

      // Independent MCP agent facts and Claude imports with identical wording survive FactList removal.
      const sharedTeamWording = 'Staging postgres listens on port 5433.';
      const independentAgentFact = library.memory.remember({
        scope: 'team',
        kind: 'fact',
        text: sharedTeamWording,
        projectId: created.projectId,
        projectTitle: 'Platform',
        sourceKind: 'agent',
        sourceLabel: 'Agent in "Lead chat"',
        sourceQuote: 'docker-compose.yml',
      }).entry;
      const duplicateTeamNote = projects.addNote(leadSession.appSessionId, sharedTeamWording);
      projects.removeNote(leadSession.appSessionId, duplicateTeamNote.id);
      assert.equal(library.memory.find(independentAgentFact.id)?.status, 'active');

      const sharedWorkspaceWording = 'Smoke tests require REDIS_PORT=6380.';
      const independentClaudeFact = library.memory.remember({
        scope: 'workspace',
        kind: 'fact',
        text: sharedWorkspaceWording,
        workspaceKey: repoDir,
        sourceKind: 'import',
        sourceLabel: 'Claude memory · repo/testing.md:4',
        sourceHash: 'claude-import-hash-distinct',
      }).entry;
      const duplicateWorkspaceNote = projects.remember(
        leadSession.appSessionId,
        sharedWorkspaceWording,
        'ci.yml',
      );
      projects.forget(leadSession.appSessionId, duplicateWorkspaceNote.id);
      assert.equal(library.memory.find(independentClaudeFact.id)?.status, 'active');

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

  it('deletes all memories in a topic or area group beyond the snapshot cap', async () => {
    const userDataDir = createTempDir('droidex-delete-group-');
    const repoA = join(userDataDir, 'repo-a');
    const repoB = join(userDataDir, 'repo-b');
    mkdirSync(join(repoA, '.git'), { recursive: true });
    mkdirSync(join(repoB, '.git'), { recursive: true });
    const service = new LibraryService(userDataDir);
    try {
      const bulkItems = [];
      for (let i = 0; i < 1600; i += 1) {
        bulkItems.push({
          scope: 'workspace' as const,
          kind: 'fact' as const,
          text: `Repo A workspace fact #${String(i)}`,
          workspaceKey: repoA,
          workspaceLabel: 'repo-a',
          sourceKind: 'import' as const,
        });
      }
      service.memory.rememberMany(bulkItems);
      const retiredInRepoA = service.memory.remember({
        scope: 'workspace',
        kind: 'fact',
        text: 'Retired Repo A fact',
        workspaceKey: repoA,
        workspaceLabel: 'repo-a',
        sourceKind: 'user',
      }).entry;
      service.memory.update({ id: retiredInRepoA.id, status: 'retired' });

      const repoBEntry = service.memory.remember({
        scope: 'workspace',
        kind: 'fact',
        text: 'Keep Repo B fact intact',
        workspaceKey: repoB,
        workspaceLabel: 'repo-b',
        sourceKind: 'user',
      }).entry;

      const gitPrimary = service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Always rebase feature branches before opening a PR.',
        topics: ['git', 'workflow'],
        sourceKind: 'user',
      }).entry;
      const gitSecondary = service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Keep commit subjects under 72 characters.',
        topics: ['style', 'git'],
        sourceKind: 'user',
      }).entry;

      // Confirm Repo A exceeds the bounded snapshot window before deleting.
      const beforeSnap = service.snapshot();
      const loadedRepoA = beforeSnap.memories.filter((m) => m.workspaceKey === repoA).length;
      assert.ok(
        loadedRepoA < 1600,
        `Expected Repo A to be capped in snapshot, got ${String(loadedRepoA)}`,
      );

      const handler = createLibraryCommandHandler({
        library: service,
        syncLibrary: () => Promise.resolve({ artifactsAdded: 0, memoriesAdded: 0 }),
        emit: () => {},
      });
      const replies: ServerEvent[] = [];
      await handler(
        {
          type: 'library.memory.deleteGroup',
          requestId: 'del-area',
          target: {
            kind: 'area',
            scope: 'workspace',
            workspaceKey: repoA,
            workspaceLabel: 'repo-a',
          },
        },
        (event) => {
          replies.push(event);
        },
      );

      // Every Repo A entry (including entries beyond the snapshot cap and retired rows) is gone.
      const remainingAfterArea = service.memory.list();
      assert.equal(
        remainingAfterArea.some((m) => m.workspaceKey === repoA),
        false,
      );
      assert.equal(service.memory.find(repoBEntry.id)?.status, 'active');

      // Topic deletion targets only preference entries whose primary topic matches.
      await handler(
        {
          type: 'library.memory.deleteGroup',
          requestId: 'del-topic',
          target: { kind: 'topic', topicKey: 'git' },
        },
        (event) => {
          replies.push(event);
        },
      );
      assert.equal(service.memory.find(gitPrimary.id), undefined);
      assert.equal(service.memory.find(gitSecondary.id)?.status, 'active');
      assert.equal(replies.filter((e) => e.type === 'library.snapshot').length, 2);
    } finally {
      service.close();
    }
  });
});
