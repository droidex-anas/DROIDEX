import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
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

function assertAuthError(
  fn: () => unknown,
  code: LibraryAuthorizationError['code'],
  pattern?: RegExp,
): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(
      error instanceof LibraryAuthorizationError,
      `Expected LibraryAuthorizationError, got ${String(error)}`,
    );
    assert.equal(error.code, code);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

describe('Bot Library write authorization and crash-safe versions', () => {
  it('saves an authorized Bot artifact, appends versions, and reads exact versions without falling back on null hashes', (t) => {
    const { service } = makeLibrary(t);
    const created = service.saveArtifact({
      id: 'bot-art-review-1',
      title: 'PR 904 Review',
      kind: 'doc',
      content: '# Review v1\nInitial findings.',
      authorKind: 'agent',
      appSessionId: 'bot-child-1',
      botDestination: {
        kind: 'new',
        artifactId: 'bot-art-review-1',
        commitmentId: 'commit-1',
        writeKey: 'act_review_v1',
      },
    });
    assert.equal(created.id, 'bot-art-review-1');
    assert.equal(created.currentVersion, 1);

    const readV1 = service.readArtifact('bot-art-review-1', 1);
    assert.equal(readV1.version, 1);
    assert.equal(readV1.content, '# Review v1\nInitial findings.');
    assert.throws(() => service.readArtifact('bot-art-review-1', 2), /Version v2 not found/);
    assert.equal(service.resolveObjectFile('bot-art-review-1', 2), null);

    const updated = service.saveArtifact({
      id: 'bot-art-review-1',
      title: 'PR 904 Review',
      kind: 'doc',
      content: '# Review v2\nFollow-up findings.',
      authorKind: 'agent',
      appSessionId: 'bot-child-1',
      botDestination: {
        kind: 'version',
        artifactId: 'bot-art-review-1',
        expectedVersion: 1,
        commitmentId: 'commit-1',
        writeKey: 'act_review_v2',
      },
    });
    assert.equal(updated.currentVersion, 2);
    assert.equal(
      service.readArtifact('bot-art-review-1', 1).content,
      '# Review v1\nInitial findings.',
    );
    assert.equal(
      service.readArtifact('bot-art-review-1', 2).content,
      '# Review v2\nFollow-up findings.',
    );

    // A version without stored bytes (null content_hash) must never fall back to a later version's blob.
    const changeArt = service.saveArtifact({
      title: 'Branch Summary',
      kind: 'change',
      changeLink: { branch: 'feat/bot', summary: 'Initial change link' },
      authorKind: 'agent',
    });
    service.saveArtifact({
      id: changeArt.id,
      title: 'Branch Summary',
      kind: 'doc',
      content: 'Detailed patch notes in v2',
      authorKind: 'agent',
    });
    const exactNullV1 = service.readArtifact(changeArt.id, 1);
    assert.equal(exactNullV1.version, 1);
    assert.equal(exactNullV1.content, undefined);
    assert.equal(exactNullV1.objectPath, undefined);
    assert.equal(service.resolveObjectFile(changeArt.id, 1), null);
    assert.equal(service.readArtifact(changeArt.id, 2).content, 'Detailed patch notes in v2');
  });

  it('enforces Bot ownership on version saves, updates, and deletes and refuses user, ordinary, Project, cross-commitment, folded, and archived targets', (t) => {
    const { service } = makeLibrary(t);
    const userArt = service.saveArtifact({
      title: 'User Doc',
      kind: 'doc',
      content: 'user v1',
      authorKind: 'user',
    });
    const ordinaryAgentArt = service.saveArtifact({
      title: 'Ordinary Agent Doc',
      kind: 'doc',
      content: 'ordinary agent v1',
      authorKind: 'agent',
      appSessionId: 'ordinary-chat-1',
    });
    const projectArt = service.saveArtifact({
      title: 'Project Plan',
      kind: 'doc',
      content: 'project v1',
      projectId: 'proj-1',
      authorKind: 'agent',
    });
    const botArt = service.saveArtifact({
      id: 'bot-owned-1',
      title: 'Bot Deliverable',
      kind: 'doc',
      content: 'bot v1',
      authorKind: 'agent',
      botDestination: { kind: 'new', artifactId: 'bot-owned-1', commitmentId: 'c-1' },
    });
    const archivedBotArt = service.saveArtifact({
      id: 'bot-archived-1',
      title: 'Archived Bot Deliverable',
      kind: 'doc',
      content: 'archived bot v1',
      authorKind: 'agent',
      botDestination: { kind: 'new', artifactId: 'bot-archived-1', commitmentId: 'c-1' },
    });
    service.updateArtifact({ id: archivedBotArt.id, archived: true });
    service.setMetaKey('folded:artifact:folded-bot', botArt.id);

    // Bot cannot version, update, or delete a user's artifact, an ordinary agent artifact, or a Project artifact.
    for (const foreign of [userArt, ordinaryAgentArt, projectArt]) {
      assertAuthError(
        () =>
          service.saveArtifact({
            id: foreign.id,
            title: 'Hijack',
            kind: 'doc',
            content: 'overwritten',
            botDestination: { kind: 'version', artifactId: foreign.id, expectedVersion: 1 },
          }),
        'foreign-destination',
      );
      assertAuthError(
        () =>
          service.updateArtifact({
            id: foreign.id,
            content: 'hijacked',
            botAuthorization: { artifactId: foreign.id, expectedVersion: 1 },
          }),
        'foreign-destination',
      );
      assertAuthError(
        () => service.deleteArtifact(foreign.id, { artifactId: foreign.id, expectedVersion: 1 }),
        'foreign-destination',
      );
    }

    // Cross-commitment Bot mutations are refused.
    assertAuthError(
      () =>
        service.saveArtifact({
          id: botArt.id,
          title: 'Cross commitment',
          kind: 'doc',
          content: 'wrong owner',
          botDestination: {
            kind: 'version',
            artifactId: botArt.id,
            expectedVersion: 1,
            commitmentId: 'c-other',
          },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.deleteArtifact(botArt.id, {
          artifactId: botArt.id,
          expectedVersion: 1,
          commitmentId: 'c-other',
        }),
      'foreign-destination',
    );

    // Archived Bot artifacts are refused by version save, update, and delete.
    assertAuthError(
      () =>
        service.saveArtifact({
          id: archivedBotArt.id,
          title: 'Archived save',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'version', artifactId: archivedBotArt.id, expectedVersion: 1 },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.updateArtifact({
          id: archivedBotArt.id,
          title: 'Archived update',
          botAuthorization: { artifactId: archivedBotArt.id },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () => service.deleteArtifact(archivedBotArt.id, { artifactId: archivedBotArt.id }),
      'foreign-destination',
    );

    // Folded aliases and stale versions are refused.
    assertAuthError(
      () =>
        service.saveArtifact({
          id: 'folded-bot',
          title: 'Folded',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'version', artifactId: 'folded-bot', expectedVersion: 1 },
        }),
      'foreign-destination',
    );
    assertAuthError(
      () =>
        service.saveArtifact({
          id: botArt.id,
          title: 'Stale',
          kind: 'doc',
          content: 'nope',
          botDestination: { kind: 'version', artifactId: botArt.id, expectedVersion: 2 },
        }),
      'stale-version',
    );

    // Authorized delete removes only the owned Bot artifact; foreign and archived rows stay intact.
    assert.equal(
      service.deleteArtifact(botArt.id, {
        artifactId: botArt.id,
        expectedVersion: 1,
        commitmentId: 'c-1',
      }),
      true,
    );
    assert.throws(() => service.readArtifact(botArt.id), /Artifact not found/);
    assert.equal(service.readArtifact(userArt.id, 1).content, 'user v1');
    assert.equal(service.readArtifact(ordinaryAgentArt.id, 1).content, 'ordinary agent v1');
    assert.equal(service.readArtifact(projectArt.id, 1).content, 'project v1');
    assert.equal(service.readArtifact(archivedBotArt.id, 1).content, 'archived bot v1');
  });

  it('blocks foreign source-path aliases (symlinks, .., case variants, hard links, auto-captured files) and requires allowedSourceRoots', (t) => {
    const { dir, service } = makeLibrary(t);
    const workspace = join(dir, 'workspace');
    const nested = join(workspace, 'nested');
    const outside = join(dir, 'outside');
    mkdirSync(nested, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const userFile = join(workspace, 'report.md');
    const symlinkAlias = join(workspace, 'report-symlink.md');
    const hardlinkAlias = join(workspace, 'report-hardlink.md');
    const dotDotAlias = join(nested, '..', 'report.md');
    const caseVariantAlias = join(workspace, 'REPORT.md');
    const capturedFile = join(workspace, 'child-output.md');
    const outsideFile = join(outside, 'secret.md');
    const escapeSymlink = join(workspace, 'escape.md');

    writeFileSync(userFile, '# User report', 'utf8');
    writeFileSync(capturedFile, '# Auto-captured output', 'utf8');
    writeFileSync(outsideFile, '# Secret outside root', 'utf8');
    symlinkSync(userFile, symlinkAlias);
    linkSync(userFile, hardlinkAlias);
    symlinkSync(outsideFile, escapeSymlink);

    const userArt = service.saveArtifact({
      title: 'User Report',
      kind: 'doc',
      sourcePath: userFile,
      authorKind: 'user',
    });
    const captured = service.captureSource(capturedFile, 'sig-1', {
      title: 'Child Output',
      authorKind: 'agent',
      appSessionId: 'child-1',
    });
    assert.ok(captured);

    const designArt = service.saveArtifact({
      title: 'Hero Frame',
      kind: 'design',
      designLink: { canvasId: 'c1', frameId: 'f1', frameName: 'Hero Frame', revision: 'r1' },
      authorKind: 'agent',
    });

    const aliasPaths = [userFile, symlinkAlias, hardlinkAlias, dotDotAlias, capturedFile];
    if (process.platform === 'darwin' || process.platform === 'win32') {
      aliasPaths.push(caseVariantAlias);
    }

    for (const [idx, aliasPath] of aliasPaths.entries()) {
      assertAuthError(
        () =>
          service.saveArtifact({
            title: `Alias attempt ${String(idx)}`,
            kind: 'doc',
            sourcePath: aliasPath,
            botDestination: {
              kind: 'new',
              artifactId: `bot-alias-${String(idx)}`,
              allowedSourceRoots: [workspace],
            },
          }),
        'foreign-destination',
        /Pass content directly instead of path/,
      );
    }

    // Design link collision is refused.
    assertAuthError(
      () =>
        service.saveArtifact({
          title: 'Design collide',
          kind: 'design',
          designLink: { canvasId: 'c1', frameId: 'f1', frameName: 'Hero Frame', revision: 'r2' },
          botDestination: { kind: 'new', artifactId: 'bot-design-collide' },
        }),
      'foreign-destination',
    );

    // Missing or empty allowedSourceRoots must refuse any sourcePath (never read /etc/hosts or arbitrary files).
    for (const roots of [undefined, [] as string[]]) {
      assertAuthError(
        () =>
          service.saveArtifact({
            title: 'No roots',
            kind: 'doc',
            sourcePath: outsideFile,
            botDestination: {
              kind: 'new',
              artifactId: 'bot-no-roots',
              ...(roots !== undefined ? { allowedSourceRoots: roots } : {}),
            },
          }),
        'outside-root',
      );
    }

    // Paths outside roots, symlink escapes, relative paths, and URL schemes are refused.
    for (const badPath of [
      outsideFile,
      escapeSymlink,
      'relative/report.md',
      `file://${userFile}`,
    ]) {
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

    assert.equal(service.readArtifact(userArt.id, 1).content, '# User report');
    assert.equal(service.readArtifact(userArt.id).artifact.versionCount, 1);
    assert.equal(service.readArtifact(designArt.id).artifact.versionCount, 1);
  });

  it('settles one version after crash, replays stale writeKeys after later edits, and retries Bot updates without expectedVersion', (t) => {
    const userDataDir = makeTempDir(t, 'droidex-crash-library-');

    const createDest: BotArtifactDestination = {
      kind: 'new',
      artifactId: 'bot-crash-1',
      writeKey: 'save:c1:draft:1',
    };

    // Run 1: commit v1, then close DB to simulate crash before Bot receipt commit.
    {
      const lib = new LibraryService(userDataDir);
      try {
        const created = lib.saveArtifact({
          id: createDest.artifactId,
          title: 'Release Notes',
          kind: 'doc',
          content: '# v1',
          authorKind: 'agent',
          botDestination: createDest,
        });
        assert.equal(created.currentVersion, 1);
      } finally {
        lib.close();
      }
    }

    // Run 2: reconcile, replay after user moves artifact to v2, and verify updateArtifact retries.
    {
      const lib = new LibraryService(userDataDir);
      try {
        const receipt: BotWriteReceipt | undefined = lib.reconcileBotWrite(createDest);
        assert.equal(receipt?.artifact.id, 'bot-crash-1');
        assert.equal(receipt?.version, 1);

        // User edits artifact to v2 before Bot retries writeKey save:c1:draft:1.
        const userV2 = lib.updateArtifact({
          id: 'bot-crash-1',
          content: '# v2 user edit',
        });
        assert.equal(userV2.currentVersion, 2);

        // Replaying the original writeKey returns the recorded v1 receipt (matching reconcileBotWrite) without creating v3.
        const replayedV1 = lib.saveArtifact({
          id: createDest.artifactId,
          title: 'Release Notes',
          kind: 'doc',
          content: '# v1',
          authorKind: 'agent',
          botDestination: createDest,
        });
        const reconciledAfterMove = lib.reconcileBotWrite(createDest);
        assert.equal(replayedV1.currentVersion, 1);
        assert.equal(replayedV1.contentHash, reconciledAfterMove?.contentHash);
        assert.equal(reconciledAfterMove?.version, 1);
        assert.equal(lib.readArtifact('bot-crash-1', 2).content, '# v2 user edit');
        assert.equal(lib.readArtifact('bot-crash-1').artifact.versionCount, 2);

        // Conflicting payload on the same writeKey is still refused as conflict.
        assertAuthError(
          () =>
            lib.saveArtifact({
              id: createDest.artifactId,
              title: 'Release Notes',
              kind: 'doc',
              content: '# tampered',
              authorKind: 'agent',
              botDestination: createDest,
            }),
          'conflict',
        );

        // Bot updateArtifact with writeKey and NO expectedVersion retries cleanly instead of throwing conflict.
        const updateAuthNoVersion: BotArtifactMutationAuth = {
          artifactId: 'bot-crash-1',
          writeKey: 'upd:c1:k1',
        };
        const updFirst = lib.updateArtifact({
          id: 'bot-crash-1',
          content: '# v3 bot update',
          botAuthorization: updateAuthNoVersion,
        });
        assert.equal(updFirst.currentVersion, 3);
        const updRetry = lib.updateArtifact({
          id: 'bot-crash-1',
          content: '# v3 bot update',
          botAuthorization: updateAuthNoVersion,
        });
        assert.equal(updRetry.currentVersion, 3);
        assert.equal(lib.readArtifact('bot-crash-1').artifact.versionCount, 3);

        // Different content on the same update writeKey is still refused as conflict.
        assertAuthError(
          () =>
            lib.updateArtifact({
              id: 'bot-crash-1',
              content: '# v3 tampered',
              botAuthorization: updateAuthNoVersion,
            }),
          'conflict',
        );

        // Unchanged bytes on a version destination with writeKey settles cleanly via reconcileBotWrite.
        const unchangedDest: BotArtifactDestination = {
          kind: 'version',
          artifactId: 'bot-crash-1',
          expectedVersion: 3,
          writeKey: 'save:c1:unchanged',
        };
        const sameResult = lib.saveArtifact({
          id: 'bot-crash-1',
          title: 'Release Notes',
          kind: 'doc',
          content: '# v3 bot update',
          authorKind: 'agent',
          botDestination: unchangedDest,
        });
        assert.equal(sameResult.currentVersion, 3);
        assert.equal(lib.reconcileBotWrite(unchangedDest)?.version, 3);

        // reconcileBotWrite without writeKey never claims a user-owned artifact.
        const userArt = lib.saveArtifact({
          title: 'User Private',
          kind: 'doc',
          content: 'private',
          authorKind: 'user',
        });
        assert.equal(lib.reconcileBotWrite({ kind: 'new', artifactId: userArt.id }), undefined);
      } finally {
        lib.close();
      }
    }
  });

  it('preserves ordinary non-Bot type inference while Bot inline versions inherit existing mimeType and ext', (t) => {
    const { dir, service } = makeLibrary(t);
    const workspace = join(dir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const csvPath = join(workspace, 'metrics.csv');
    writeFileSync(csvPath, 'k,v\na,1\n', 'utf8');

    const ordinary = service.saveArtifact({
      title: 'Metrics Table',
      sourcePath: csvPath,
      authorKind: 'user',
    });
    assert.equal(ordinary.ext, '.csv');
    const ordinaryV2 = service.saveArtifact({
      id: ordinary.id,
      title: 'Metrics Table.md',
      content: '# Now markdown',
      authorKind: 'user',
    });
    assert.equal(ordinaryV2.ext, '.md');
    assert.equal(ordinaryV2.mimeType, 'text/markdown');

    const botCsvPath = join(workspace, 'bot-metrics.csv');
    writeFileSync(botCsvPath, 'k,v\nb,2\n', 'utf8');
    const botArt = service.saveArtifact({
      id: 'bot-csv-1',
      title: 'Bot Metrics',
      sourcePath: botCsvPath,
      authorKind: 'agent',
      botDestination: {
        kind: 'new',
        artifactId: 'bot-csv-1',
        allowedSourceRoots: [workspace],
      },
    });
    assert.equal(botArt.ext, '.csv');
    const botV2 = service.saveArtifact({
      id: botArt.id,
      title: 'Bot Metrics',
      content: 'k,v\nb,3\n',
      authorKind: 'agent',
      botDestination: {
        kind: 'version',
        artifactId: botArt.id,
        expectedVersion: 1,
      },
    });
    assert.equal(botV2.ext, '.csv');
    assert.equal(botV2.mimeType, 'text/csv');
  });

  it('scopes libraryMcpServer in Bot mode, routes saves through authorizeSave destination id, and retries crash-safely', async (t) => {
    const root = makeTempDir(t, 'droidex-bot-mcp-');
    const userDataDir = join(root, 'userdata');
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
    let crashOnSaved = false;

    const botMode: BotLibraryMcpOptions = {
      allowedSourceRoots: () => [workspace],
      authorizeSave: (req: BotLibrarySaveRequest): BotArtifactDestination => {
        if (req.requestedArtifactId === 'alias-to-owned') {
          const ownedVersion = ownedArtifacts.get('bot-mcp-art-1');
          assert.ok(ownedVersion !== undefined);
          return {
            kind: 'version',
            artifactId: 'bot-mcp-art-1',
            expectedVersion: ownedVersion,
          };
        }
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
        return { kind: 'new', artifactId: 'bot-mcp-art-1', writeKey: 'mcp-save:c1:review' };
      },
      onSaved: (artifact) => {
        if (crashOnSaved) {
          throw new Error('Simulated crash before receipt commit');
        }
        ownedArtifacts.set(artifact.id, artifact.currentVersion);
      },
    };

    const server = createLibraryMcpServer(
      service,
      () => 'bot-sess-1',
      () => ({ cwd: workspace, title: 'Bot Child', provider: 'codex' }),
      undefined,
      botMode,
    );

    // 1. Only artifact_save and artifact_read are registered.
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

    // 2. Foreign ID, foreign path (names content route), and outside-root path are refused.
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
    assert.match(refusedByPath.text, /Pass content directly instead of path/i);

    const refusedOutside = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { title: 'Outside Root', path: outsidePath },
    });
    assert.equal(refusedOutside.isError, true);
    assert.match(refusedOutside.text, /Access denied/i);

    // 3. Simulated crash in onSaved, then retry produces one version.
    crashOnSaved = true;
    const crashedAttempt = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: { title: 'Bot Review', path: botDocPath },
    });
    assert.equal(crashedAttempt.isError, true);

    crashOnSaved = false;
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

    // 4. authorizeSave's destination artifactId wins over the model's requestedArtifactId hint.
    const remappedV2 = await rpcMcp(server, 'tools/call', {
      name: 'artifact_save',
      arguments: {
        artifactId: 'alias-to-owned',
        title: 'Bot Review',
        content: '# Bot review body v2',
      },
    });
    assert.equal(remappedV2.isError, false);
    assert.equal(JSON.parse(remappedV2.text).id, 'bot-mcp-art-1');
    assert.equal(JSON.parse(remappedV2.text).version, 2);

    // 5. Exact readback through artifact_read works and rejects missing versions.
    const readBack = await rpcMcp(server, 'tools/call', {
      name: 'artifact_read',
      arguments: { id: 'bot-mcp-art-1', version: 1 },
    });
    assert.equal(readBack.isError, false);
    assert.equal(JSON.parse(readBack.text).content, '# Bot review body');

    const readMissing = await rpcMcp(server, 'tools/call', {
      name: 'artifact_read',
      arguments: { id: 'bot-mcp-art-1', version: 3 },
    });
    assert.equal(readMissing.isError, true);
    assert.match(readMissing.text, /Version v3 not found/i);

    // 6. Ordinary non-Bot Library MCP server retains all 9 tools intact.
    const ordinaryServer = createLibraryMcpServer(
      service,
      () => 'ordinary-sess-1',
      () => ({ cwd: workspace, title: 'Ordinary Chat', provider: 'claude' }),
    );
    const ordinaryListed = await rpcMcp(ordinaryServer, 'tools/list', {});
    const ordinaryTools = (
      (ordinaryListed.rawResult as { tools?: Array<{ name: string }> })?.tools ?? []
    ).map((tool) => tool.name);
    assert.equal(ordinaryTools.length, 9);
    assert.ok(ordinaryTools.includes('memory_remember'));
    assert.ok(ordinaryTools.includes('artifact_search'));
  });
});
