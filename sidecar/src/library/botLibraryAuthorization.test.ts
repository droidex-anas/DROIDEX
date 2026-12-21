import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { BotService } from '../bot/BotService.js';
import {
  LibraryAuthorizationError,
  LibraryService,
  type BotArtifactDestination,
  type BotArtifactMutationAuth,
  type BotWriteReceipt,
} from './LibraryService.js';
import {
  createLibraryMcpServer,
  type BotLibraryMcpOptions,
  type BotLibrarySaveRequest,
} from './libraryMcpServer.js';

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeLibrary(t: TestContext): { dir: string; service: LibraryService } {
  const dir = makeTempDir(t, 'droidex-bot-library-');
  const service = new LibraryService(dir);
  t.after(() => {
    if (!service.closed) service.close();
  });
  return { dir, service };
}

async function rpcMcp(
  server: ReturnType<typeof createLibraryMcpServer>,
  method: string,
  params: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; rawResult?: unknown }> {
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
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const raw = await response.text();
    const jsonLine = raw
      .split('\n')
      .map((line) => line.replace(/^data:\s*/, '').trim())
      .find((line) => line.startsWith('{'));
    assert.ok(jsonLine, `Expected JSON-RPC payload, got: ${raw}`);
    const parsed = JSON.parse(jsonLine) as {
      error?: { message?: string };
      result?: { isError?: boolean; content?: Array<{ text?: string }>; tools?: unknown[] };
    };
    if (parsed.error) {
      return { isError: true, text: parsed.error.message ?? raw };
    }
    const text = parsed.result?.content?.map((c) => c.text ?? '').join('\n') ?? '';
    return { isError: parsed.result?.isError === true, text, rawResult: parsed.result };
  } finally {
    await server.close();
  }
}

function assertAuthError(fn: () => unknown, code: LibraryAuthorizationError['code']): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(
      error instanceof LibraryAuthorizationError,
      `Expected LibraryAuthorizationError, got ${String(error)}`,
    );
    assert.equal(error.code, code);
    return true;
  });
}

describe('Bot Library write authorization and crash-safe versions', () => {
  it('saves an authorized new Bot artifact and appends authorized versions with exact-version readback', (t) => {
    const { service } = makeLibrary(t);
    const destNew: BotArtifactDestination = {
      kind: 'new',
      artifactId: 'bot-art-review-1',
      writeKey: 'act_review_v1',
    };
    const created = service.saveArtifact({
      id: 'bot-art-review-1',
      title: 'PR 904 Review',
      kind: 'doc',
      content: '# Review v1\nInitial findings.',
      authorKind: 'agent',
      appSessionId: 'bot-child-1',
      botDestination: destNew,
    });
    assert.equal(created.id, 'bot-art-review-1');
    assert.equal(created.currentVersion, 1);
    assert.equal(created.versionCount, 1);

    const readV1 = service.readArtifact('bot-art-review-1', 1);
    assert.equal(readV1.version, 1);
    assert.equal(readV1.content, '# Review v1\nInitial findings.');
    assert.throws(() => service.readArtifact('bot-art-review-1', 2), /Version v2 not found/);
    assert.equal(service.resolveObjectFile('bot-art-review-1', 2), null);

    const destV2: BotArtifactDestination = {
      kind: 'version',
      artifactId: 'bot-art-review-1',
      expectedVersion: 1,
      writeKey: 'act_review_v2',
    };
    const updated = service.saveArtifact({
      id: 'bot-art-review-1',
      title: 'PR 904 Review',
      kind: 'doc',
      content: '# Review v2\nFollow-up findings.',
      authorKind: 'agent',
      appSessionId: 'bot-child-1',
      botDestination: destV2,
    });
    assert.equal(updated.currentVersion, 2);
    assert.equal(updated.versionCount, 2);
    assert.equal(
      service.readArtifact('bot-art-review-1', 1).content,
      '# Review v1\nInitial findings.',
    );
    assert.equal(
      service.readArtifact('bot-art-review-1', 2).content,
      '# Review v2\nFollow-up findings.',
    );
  });

  it('refuses foreign destinations after ID, folded-alias, design-link, and realpath source-path resolution', (t) => {
    const { dir, service } = makeLibrary(t);
    const workspace = join(dir, 'workspace');
    const outside = join(dir, 'outside');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const userFile = join(workspace, 'user-brief.md');
    const aliasInWorkspace = join(workspace, 'brief-link.md');
    const outsideFile = join(outside, 'secret.md');
    const escapeLink = join(workspace, 'escape-link.md');
    writeFileSync(userFile, '# User original brief', 'utf8');
    writeFileSync(outsideFile, '# Secret outside file', 'utf8');
    symlinkSync(userFile, aliasInWorkspace);
    symlinkSync(outsideFile, escapeLink);

    const userArtifact = service.saveArtifact({
      title: 'User Brief',
      kind: 'doc',
      sourcePath: userFile,
      authorKind: 'user',
    });

    const projectFile = join(workspace, 'project-deliverable.md');
    writeFileSync(projectFile, '# Project deliverable', 'utf8');
    const projectArtifact = service.saveArtifact({
      title: 'Project Deliverable',
      kind: 'doc',
      sourcePath: projectFile,
      projectId: 'proj-1',
      tags: ['project'],
      authorKind: 'agent',
    });

    const designArtifact = service.saveArtifact({
      title: 'Hero Frame',
      kind: 'design',
      designLink: { canvasId: 'c1', frameId: 'f1', frameName: 'Hero Frame', revision: 'r1' },
      authorKind: 'agent',
    });

    const archivedArtifact = service.saveArtifact({
      title: 'Archived User Doc',
      kind: 'doc',
      content: 'archived body',
      authorKind: 'user',
    });
    service.updateArtifact({ id: archivedArtifact.id, archived: true });

    // 1. New save whose sourcePath matches a user artifact (direct & via symlink inside workspace).
    assertAuthError(
      () =>
        service.saveArtifact({
          title: 'Bot hijack by path',
          kind: 'doc',
          content: 'overwritten by bot',
          sourcePath: userFile,
          botDestination: {
            kind: 'new',
            artifactId: 'bot-new-1',
            allowedSourceRoots: [workspace],
          },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          title: 'Bot hijack by symlink alias',
          kind: 'doc',
          content: 'overwritten via symlink',
          sourcePath: aliasInWorkspace,
          botDestination: {
            kind: 'new',
            artifactId: 'bot-new-2',
            allowedSourceRoots: [workspace],
          },
        }),
      'foreign-destination',
    );

    // 2. New save whose sourcePath matches a Project artifact.
    assertAuthError(
      () =>
        service.saveArtifact({
          title: 'Bot hijack project path',
          kind: 'doc',
          content: 'project hijack',
          sourcePath: projectFile,
          botDestination: {
            kind: 'new',
            artifactId: 'bot-new-3',
            allowedSourceRoots: [workspace],
          },
        }),
      'foreign-destination',
    );

    // 3. New save colliding with existing active or archived ID, or existing designLink.
    assertAuthError(
      () =>
        service.saveArtifact({
          id: userArtifact.id,
          title: 'Collide active id',
          kind: 'doc',
          content: 'bad',
          botDestination: { kind: 'new', artifactId: userArtifact.id },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: archivedArtifact.id,
          title: 'Collide archived id',
          kind: 'doc',
          content: 'bad',
          botDestination: { kind: 'new', artifactId: archivedArtifact.id },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          title: 'Collide design link',
          kind: 'design',
          designLink: { canvasId: 'c1', frameId: 'f1', frameName: 'Hero Frame', revision: 'r2' },
          botDestination: { kind: 'new', artifactId: 'bot-new-design' },
        }),
      'foreign-destination',
    );

    // 4. Version save on Bot's own artifact attempting to hijack a foreign sourcePath ("move"),
    //    or targeting mismatched ID / Project artifact / archived artifact / stale version.
    const botOwned = service.saveArtifact({
      id: 'bot-owned-1',
      title: 'Bot Draft',
      kind: 'doc',
      content: 'bot v1',
      authorKind: 'agent',
      botDestination: { kind: 'new', artifactId: 'bot-owned-1' },
    });

    assertAuthError(
      () =>
        service.saveArtifact({
          id: botOwned.id,
          title: 'Bot Draft',
          kind: 'doc',
          content: 'bot v2 with foreign path',
          sourcePath: userFile,
          botDestination: {
            kind: 'version',
            artifactId: botOwned.id,
            expectedVersion: 1,
            allowedSourceRoots: [workspace],
          },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: userArtifact.id,
          title: 'Mismatched id',
          kind: 'doc',
          content: 'mismatch',
          botDestination: { kind: 'version', artifactId: botOwned.id, expectedVersion: 1 },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: projectArtifact.id,
          title: 'Project id',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'version', artifactId: projectArtifact.id, expectedVersion: 1 },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: archivedArtifact.id,
          title: 'Archived id',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'version', artifactId: archivedArtifact.id, expectedVersion: 1 },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: botOwned.id,
          title: 'Wrong version',
          kind: 'doc',
          content: 'stale',
          botDestination: { kind: 'version', artifactId: botOwned.id, expectedVersion: 2 },
        }),
      'stale-version',
    );

    // 5. Source-path containment: outside root, symlink escape, relative path, URL scheme.
    for (const badPath of [outsideFile, escapeLink, 'relative/file.md', `file://${userFile}`]) {
      assertAuthError(
        () =>
          service.saveArtifact({
            title: 'Bad path',
            kind: 'doc',
            content: 'inline',
            sourcePath: badPath,
            botDestination: {
              kind: 'new',
              artifactId: 'bot-bad-path',
              allowedSourceRoots: [workspace],
            },
          }),
        'outside-root',
      );
    }

    // 6. Folded repeat alias refusal.
    service.setMetaKey('folded:artifact:old-folded-id', userArtifact.id);
    assertAuthError(
      () =>
        service.saveArtifact({
          id: 'old-folded-id',
          title: 'Folded alias',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'new', artifactId: 'old-folded-id' },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: 'old-folded-id',
          title: 'Folded alias version',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'version', artifactId: 'old-folded-id', expectedVersion: 1 },
        }),
      'foreign-destination',
    );

    // Verify none of the foreign artifacts were modified.
    assert.equal(service.readArtifact(userArtifact.id, 1).content, '# User original brief');
    assert.equal(service.readArtifact(userArtifact.id).artifact.versionCount, 1);
    assert.equal(service.readArtifact(projectArtifact.id).artifact.versionCount, 1);
    assert.equal(service.readArtifact(designArtifact.id).artifact.versionCount, 1);
    assert.equal(service.readArtifact(botOwned.id).artifact.versionCount, 1);
  });

  it('refuses foreign destinations on updateArtifact and deleteArtifact while permitting authorized Bot mutations', (t) => {
    const { service } = makeLibrary(t);
    const userArt = service.saveArtifact({
      title: 'User Notes',
      kind: 'doc',
      content: 'user v1',
      authorKind: 'user',
    });
    const projectArt = service.saveArtifact({
      title: 'Project Plan',
      kind: 'doc',
      content: 'project v1',
      projectId: 'proj-2',
      authorKind: 'agent',
    });
    const botArt = service.saveArtifact({
      id: 'bot-mutable-1',
      title: 'Bot Notes',
      kind: 'doc',
      content: 'bot v1',
      authorKind: 'agent',
      botDestination: { kind: 'new', artifactId: 'bot-mutable-1' },
    });
    service.setMetaKey('folded:artifact:folded-user', userArt.id);

    const botAuth: BotArtifactMutationAuth = { artifactId: botArt.id, expectedVersion: 1 };

    // Foreign update attempts (direct id, folded alias, project artifact, stale version).
    assertAuthError(
      () =>
        service.updateArtifact({ id: userArt.id, title: 'Hijacked', botAuthorization: botAuth }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.updateArtifact({
          id: userArt.id,
          content: 'hijacked body',
          botAuthorization: botAuth,
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.updateArtifact({
          id: 'folded-user',
          title: 'Folded hijack',
          botAuthorization: { artifactId: userArt.id },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.updateArtifact({
          id: projectArt.id,
          title: 'Project hijack',
          botAuthorization: { artifactId: projectArt.id },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.updateArtifact({
          id: botArt.id,
          title: 'Stale title',
          botAuthorization: { artifactId: botArt.id, expectedVersion: 2 },
        }),
      'stale-version',
    );

    // Foreign delete attempts.
    assertAuthError(() => service.deleteArtifact(userArt.id, botAuth), 'foreign-destination');
    assertAuthError(
      () => service.deleteArtifact('folded-user', { artifactId: userArt.id }),
      'foreign-destination',
    );
    assertAuthError(
      () => service.deleteArtifact(projectArt.id, { artifactId: projectArt.id }),
      'foreign-destination',
    );
    assertAuthError(
      () => service.deleteArtifact(botArt.id, { artifactId: botArt.id, expectedVersion: 2 }),
      'stale-version',
    );

    // Authorized Bot update with writeKey replays without creating duplicate versions.
    const updAuth: BotArtifactMutationAuth = {
      artifactId: botArt.id,
      expectedVersion: 1,
      writeKey: 'act_upd_1',
    };
    const v2 = service.updateArtifact({
      id: botArt.id,
      content: 'bot v2',
      botAuthorization: updAuth,
    });
    assert.equal(v2.currentVersion, 2);
    const v2Replay = service.updateArtifact({
      id: botArt.id,
      content: 'bot v2',
      botAuthorization: updAuth,
    });
    assert.equal(v2Replay.currentVersion, 2);
    assert.equal(service.readArtifact(botArt.id).artifact.versionCount, 2);

    // Authorized delete removes only Bot's artifact; foreign artifacts stay intact.
    assert.equal(
      service.deleteArtifact(botArt.id, { artifactId: botArt.id, expectedVersion: 2 }),
      true,
    );
    assert.throws(() => service.readArtifact(botArt.id), /Artifact not found/);
    assert.equal(service.readArtifact(userArt.id, 1).content, 'user v1');
    assert.equal(service.readArtifact(projectArt.id, 1).content, 'project v1');
  });

  it('settles one version after crash between Library commit and BotService receipt for both create and version', async (t) => {
    const userDataDir = makeTempDir(t, 'droidex-crash-library-');
    const historyDir = makeTempDir(t, 'droidex-crash-bot-');

    const createKey = { actionId: 'save:c_1:draft:1', fingerprint: 'fp_draft_v1' };
    const createDest: BotArtifactDestination = {
      kind: 'new',
      artifactId: 'bot-crash-art-1',
      writeKey: createKey.actionId,
    };

    // Run 1: reserve intent, commit Library v1, then crash before BotService.recordEffect.
    {
      const bot = await BotService.open(historyDir, () => {});
      const lib = new LibraryService(userDataDir);
      try {
        const reserved = await bot.reserveEffect(createKey, {
          kind: 'new',
          artifactId: createDest.artifactId,
        });
        assert.equal(reserved.created, true);

        const committed = lib.saveArtifact({
          id: createDest.artifactId,
          title: 'Release Notes',
          kind: 'doc',
          content: '# v1.8.0\nFirst draft.',
          authorKind: 'agent',
          botDestination: createDest,
        });
        assert.equal(committed.currentVersion, 1);
      } finally {
        lib.close();
      }
      // Simulated crash: BotService never received recordEffect('delivered').
    }

    // Run 2 (after restart): reconcile and retry both produce exactly one version.
    {
      const bot = await BotService.open(historyDir, () => {});
      const lib = new LibraryService(userDataDir);
      try {
        const pending = bot
          .readRecord()
          .intents.find((item) => item.actionId === createKey.actionId);
        assert.equal(pending?.state, 'queued');

        // Reconcile both by writeKey and by preallocated id without writeKey.
        const receipt: BotWriteReceipt | undefined = lib.reconcileBotWrite(createDest);
        assert.ok(receipt);
        assert.equal(receipt.artifact.id, 'bot-crash-art-1');
        assert.equal(receipt.version, 1);
        const receiptById = lib.reconcileBotWrite({ kind: 'new', artifactId: 'bot-crash-art-1' });
        assert.equal(receiptById?.version, 1);

        // Retrying saveArtifact with the same writeKey and payload replays v1 cleanly (no v2).
        const replayed = lib.saveArtifact({
          id: createDest.artifactId,
          title: 'Release Notes',
          kind: 'doc',
          content: '# v1.8.0\nFirst draft.',
          authorKind: 'agent',
          botDestination: createDest,
        });
        assert.equal(replayed.currentVersion, 1);
        assert.equal(replayed.versionCount, 1);

        // Retrying the same writeKey with altered content is refused as a conflict.
        assertAuthError(
          () =>
            lib.saveArtifact({
              id: createDest.artifactId,
              title: 'Release Notes',
              kind: 'doc',
              content: '# v1.8.0\nTampered draft.',
              authorKind: 'agent',
              botDestination: createDest,
            }),
          'conflict',
        );

        await bot.recordEffect(createKey, 'queued', 'delivered', {
          artifactId: receipt.artifact.id,
          version: receipt.version,
        });

        // Now append v2, commit to Library, and simulate a second crash before recordEffect.
        const versionKey = { actionId: 'save:c_1:draft:2', fingerprint: 'fp_draft_v2' };
        const versionDest: BotArtifactDestination = {
          kind: 'version',
          artifactId: 'bot-crash-art-1',
          expectedVersion: 1,
          writeKey: versionKey.actionId,
        };
        await bot.reserveEffect(versionKey, {
          kind: 'version',
          artifactId: versionDest.artifactId,
          expectedVersion: 1,
        });
        const v2 = lib.saveArtifact({
          id: versionDest.artifactId,
          title: 'Release Notes',
          kind: 'doc',
          content: '# v1.8.0\nFinal draft.',
          authorKind: 'agent',
          botDestination: versionDest,
        });
        assert.equal(v2.currentVersion, 2);
      } finally {
        lib.close();
      }
    }

    // Run 3 (after second restart): v2 reconciles and retries without ever creating v3.
    {
      const bot = await BotService.open(historyDir, () => {});
      const lib = new LibraryService(userDataDir);
      try {
        const versionKey = { actionId: 'save:c_1:draft:2', fingerprint: 'fp_draft_v2' };
        const versionDest: BotArtifactDestination = {
          kind: 'version',
          artifactId: 'bot-crash-art-1',
          expectedVersion: 1,
          writeKey: versionKey.actionId,
        };

        const receipt = lib.reconcileBotWrite(versionDest);
        assert.equal(receipt?.version, 2);
        const receiptByVersion = lib.reconcileBotWrite({
          kind: 'version',
          artifactId: 'bot-crash-art-1',
          expectedVersion: 1,
        });
        assert.equal(receiptByVersion?.version, 2);

        const replayedV2 = lib.saveArtifact({
          id: versionDest.artifactId,
          title: 'Release Notes',
          kind: 'doc',
          content: '# v1.8.0\nFinal draft.',
          authorKind: 'agent',
          botDestination: versionDest,
        });
        assert.equal(replayedV2.currentVersion, 2);
        assert.equal(replayedV2.versionCount, 2);

        // Blind retry without writeKey against expectedVersion 1 is refused as stale (no v3).
        assertAuthError(
          () =>
            lib.saveArtifact({
              id: versionDest.artifactId,
              title: 'Release Notes',
              kind: 'doc',
              content: '# v1.8.0\nFinal draft.',
              authorKind: 'agent',
              botDestination: {
                kind: 'version',
                artifactId: versionDest.artifactId,
                expectedVersion: 1,
              },
            }),
          'stale-version',
        );

        await bot.recordEffect(versionKey, 'queued', 'delivered', {
          artifactId: 'bot-crash-art-1',
          version: 2,
        });

        const readV1 = lib.readArtifact('bot-crash-art-1', 1);
        const readV2 = lib.readArtifact('bot-crash-art-1', 2);
        assert.equal(readV1.content, '# v1.8.0\nFirst draft.');
        assert.equal(readV2.content, '# v1.8.0\nFinal draft.');
        assert.equal(readV2.versions.length, 2);
        assert.throws(() => lib.readArtifact('bot-crash-art-1', 3), /Version v3 not found/);
      } finally {
        lib.close();
      }
    }
  });

  it('scopes libraryMcpServer in Bot mode: withholds memory write tools, refuses foreign destinations, and retries crash-safely', async (t) => {
    const root = makeTempDir(t, 'droidex-bot-mcp-');
    const userDataDir = join(root, 'userdata');
    const historyDir = join(root, 'history');
    const workspace = join(root, 'workspace');
    const outside = join(root, 'outside');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const userDocPath = join(workspace, 'user-doc.md');
    const botDocPath = join(workspace, 'bot-review.md');
    const outsidePath = join(outside, 'secret.md');
    writeFileSync(userDocPath, '# User owned doc', 'utf8');
    writeFileSync(botDocPath, '# Bot review body', 'utf8');
    writeFileSync(outsidePath, '# Outside secret', 'utf8');

    const service = new LibraryService(userDataDir);
    t.after(() => {
      if (!service.closed) service.close();
    });
    const userArt = service.saveArtifact({
      title: 'User Owned Doc',
      kind: 'doc',
      sourcePath: userDocPath,
      authorKind: 'user',
    });

    const ownedArtifacts = new Map<string, number>();
    let nextAllocatedId = 'bot-mcp-art-1';
    let crashOnSaved = false;
    const bot = await BotService.open(historyDir, () => {});
    const actionKey = { actionId: 'mcp-save:c_1:review', fingerprint: 'fp_mcp_review' };

    const botMode: BotLibraryMcpOptions = {
      allowedSourceRoots: () => [workspace],
      authorizeSave: async (req: BotLibrarySaveRequest): Promise<BotArtifactDestination> => {
        if (req.requestedArtifactId) {
          const currentVersion = ownedArtifacts.get(req.requestedArtifactId);
          if (currentVersion === undefined) {
            throw new LibraryAuthorizationError(
              'foreign-destination',
              `Refused Bot save: artifact "${req.requestedArtifactId}" is not owned by this commitment.`,
            );
          }
          return {
            kind: 'version',
            artifactId: req.requestedArtifactId,
            expectedVersion: currentVersion,
          };
        }
        const reserved = await bot.reserveEffect(actionKey, {
          kind: 'new',
          artifactId: nextAllocatedId,
        });
        const dest = reserved.intent.destination as { kind: 'new'; artifactId: string };
        return { kind: 'new', artifactId: dest.artifactId, writeKey: actionKey.actionId };
      },
      onSaved: async (artifact, destination) => {
        if (crashOnSaved) {
          throw new Error('Simulated crash before receipt commit');
        }
        ownedArtifacts.set(artifact.id, artifact.currentVersion);
        if (destination.kind === 'new' && destination.writeKey === actionKey.actionId) {
          await bot.recordEffect(actionKey, 'queued', 'delivered', {
            artifactId: artifact.id,
            version: artifact.currentVersion,
          });
        }
      },
    };

    const server = createLibraryMcpServer(
      service,
      () => 'bot-sess-1',
      () => ({ cwd: workspace, title: 'Bot Child', provider: 'codex' }),
      undefined,
      botMode,
    );

    // 1. Only artifact_save and artifact_read are registered; memory write tools are withheld.
    const listed = await rpcMcp(server, 'tools/list', {});
    assert.equal(listed.isError, false);
    const tools = ((listed.rawResult as { tools?: Array<{ name: string }> })?.tools ?? []).map(
      (tool) => tool.name,
    );
    assert.deepEqual(tools.sort(), ['artifact_read', 'artifact_save']);

    for (const withheld of ['memory_note', 'memory_remember', 'memory_update', 'memory_retire']) {
      const denied = await rpcMcp(server, 'tools/call', { name: withheld, arguments: {} });
      assert.equal(denied.isError, true);
    }

    // 2. Foreign destination by ID, by sourcePath matching a user artifact, and outside root are refused.
    const refusedById = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { artifactId: userArt.id, title: 'Overwrite User', content: 'bad' },
    });
    assert.equal(refusedById.isError, true);
    assert.match(refusedById.text, /Refused Bot save/i);

    const refusedByPath = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { title: 'Version User By Path', path: userDocPath },
    });
    assert.equal(refusedByPath.isError, true);
    assert.match(refusedByPath.text, /source path resolves to existing artifact/i);

    const refusedOutside = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { title: 'Outside Root', path: outsidePath },
    });
    assert.equal(refusedOutside.isError, true);
    assert.match(refusedOutside.text, /Access denied/i);

    assert.equal(service.readArtifact(userArt.id).artifact.versionCount, 1);
    assert.equal(service.readArtifact(userArt.id, 1).content, '# User owned doc');

    // 3. Simulated crash after saveArtifact commit (inside onSaved), then retry produces one version.
    crashOnSaved = true;
    const crashedAttempt = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { title: 'Bot Review', path: botDocPath },
    });
    assert.equal(crashedAttempt.isError, true);
    assert.equal(service.readArtifact('bot-mcp-art-1', 1).content, '# Bot review body');

    crashOnSaved = false;
    nextAllocatedId = 'should-not-be-used';
    const retriedAttempt = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { title: 'Bot Review', path: botDocPath },
    });
    assert.equal(retriedAttempt.isError, false);
    const savedPayload = JSON.parse(retriedAttempt.text) as {
      saved: boolean;
      id: string;
      version: number;
    };
    assert.deepEqual(
      { saved: savedPayload.saved, id: savedPayload.id, version: savedPayload.version },
      { saved: true, id: 'bot-mcp-art-1', version: 1 },
    );
    assert.equal(service.readArtifact('bot-mcp-art-1').artifact.versionCount, 1);

    // 4. Exact readback through artifact_read works for v1 and rejects v2.
    const readBack = await rpcMcp(server, 'tools/call', {
      name: 'artifact_read',
      arguments: { id: 'bot-mcp-art-1', version: 1 },
    });
    assert.equal(readBack.isError, false);
    const readPayload = JSON.parse(readBack.text) as {
      id: string;
      version: number;
      content: string;
    };
    assert.equal(readPayload.id, 'bot-mcp-art-1');
    assert.equal(readPayload.version, 1);
    assert.equal(readPayload.content, '# Bot review body');

    const readMissingVersion = await rpcMcp(server, 'tools/call', {
      name: 'artifact_read',
      arguments: { id: 'bot-mcp-art-1', version: 2 },
    });
    assert.equal(readMissingVersion.isError, true);
    assert.match(readMissingVersion.text, /Version v2 not found/i);

    // 5. Authorized version append through artifact_save increments cleanly to v2.
    const savedV2 = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: {
        artifactId: 'bot-mcp-art-1',
        title: 'Bot Review',
        content: '# Bot review body v2',
      },
    });
    assert.equal(savedV2.isError, false);
    assert.equal(JSON.parse(savedV2.text).version, 2);
    assert.equal(service.readArtifact('bot-mcp-art-1', 2).content, '# Bot review body v2');

    // 6. Ordinary non-Bot Library MCP server retains all 9 tools intact.
    const ordinaryServer = createLibraryMcpServer(
      service,
      () => 'ordinary-sess-1',
      () => ({ cwd: workspace, title: 'Ordinary Chat', provider: 'claude' }),
    );
    const ordinaryListed = await rpcMcp(ordinaryServer, 'tools/list', {});
    assert.equal(ordinaryListed.isError, false);
    const ordinaryTools = (
      (ordinaryListed.rawResult as { tools?: Array<{ name: string }> })?.tools ?? []
    ).map((tool) => tool.name);
    assert.equal(ordinaryTools.length, 9);
    assert.ok(ordinaryTools.includes('memory_remember'));
    assert.ok(ordinaryTools.includes('artifact_search'));
  });
});
