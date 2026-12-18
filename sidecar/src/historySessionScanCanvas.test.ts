import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { providerSessionJsonl } from './testing/providerSessionFixtures.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { reconciledHistorySessions } from './testing/historyCharacterizationSupport.js';

const originalHome = process.env.HOME;
const originalUserDataDir = process.env.DROIDEX_USER_DATA_DIR;
const home = mkdtempSync(join(tmpdir(), 'droid-history-canvas-scan-home-'));
process.env.HOME = home;
delete process.env.DROIDEX_USER_DATA_DIR;

const { ProviderTranscriptFile } = await import('./providers/ProviderTranscriptFile.js');
const { providerSessionsDir } = await import('./droidexPaths.js');

test.after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserDataDir !== undefined) process.env.DROIDEX_USER_DATA_DIR = originalUserDataDir;
  rmSync(home, { recursive: true, force: true });
});

let seq = 0;

function providerSummary(
  appSessionId: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return sessionSummary({
    appSessionId,
    providerSessionId: undefined,
    provider: 'claude',
    title: 'Claude session',
    autonomy: 'medium',
    ...overrides,
  });
}

function transcriptEvent(
  appSessionId: string,
  kind: TranscriptEvent['kind'],
  extra: Partial<TranscriptEvent>,
): TranscriptEvent {
  seq += 1;
  return {
    id: `provider-event-${String(seq)}`,
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary',
    ts: 1,
    kind,
    ...extra,
  };
}

test('a Codex transcript keeps the Canvas tools its thread started with', async () => {
  const scanned = async (appSessionId: string, summary: SessionSummary) => {
    const transcript = new ProviderTranscriptFile(appSessionId, () => summary);
    await transcript.appendPrompt('design a card');
    transcript.append(transcriptEvent(appSessionId, 'text', { text: 'Done.' }));
    await transcript.flush();
    return reconciledHistorySessions().find((row) => row.summary.appSessionId === appSessionId)
      ?.summary.canvasTools;
  };
  const codex = { provider: 'codex', resumeId: 'thread-canvas' } as const;
  const started = providerSummary('codex-canvas-v2', { ...codex, canvasTools: 'v2' });
  assert.equal(await scanned(started.appSessionId, started), 'v2');
  // A thread stored before the record existed started before Canvas did.
  const older = providerSummary('codex-canvas-before', codex);
  assert.equal(await scanned(older.appSessionId, older), 'none');
  // One started with the toolkit before v2 keeps tools DROIDEX no longer answers.
  const earlier = 'codex-canvas-at-start';
  mkdirSync(providerSessionsDir(), { recursive: true });
  writeFileSync(
    join(providerSessionsDir(), `${earlier}.jsonl`),
    providerSessionJsonl({
      type: 'session_start',
      provider: 'codex',
      id: earlier,
      title: earlier,
      resumeId: 'thread-earlier',
      canvasTools: 'at_start',
    }),
  );
  assert.equal(
    reconciledHistorySessions().find((row) => row.summary.appSessionId === earlier)?.summary
      .canvasTools,
    'none',
  );
  const claude = providerSummary('claude-canvas-per-open');
  assert.equal(await scanned(claude.appSessionId, claude), undefined);
  const copilot = providerSummary('copilot-canvas-none', {
    provider: 'copilot',
    canvasTools: 'none',
  });
  assert.equal(await scanned(copilot.appSessionId, copilot), 'none');
  const opencode = providerSummary('opencode-canvas-before-record', { provider: 'opencode' });
  assert.equal(await scanned(opencode.appSessionId, opencode), undefined);
});
