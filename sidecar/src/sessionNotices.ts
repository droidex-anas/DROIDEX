import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { droidexUserDataDir } from './droidexPaths.js';
import type { PullRequestUpdate, SessionRole, TranscriptEvent } from '@droidex/protocol';
import { dateMs, numberValue, objectValue, stringValue } from './values.js';

interface StoredNoticeLine {
  type: 'status' | 'error' | 'report';
  id: string;
  timestamp: string;
  text: string;
  modelSwitch?: TranscriptEvent['modelSwitch'];
  newSetting?: true;
  errorKind?: TranscriptEvent['errorKind'];
  resetsAt?: number;
  compactType?: TranscriptEvent['compactType'];
}

export function droidPrAutofixNotice(
  appSessionId: string,
  providerSessionId: string,
  role: SessionRole,
  row: { id?: unknown; message?: unknown },
  timestamp?: number,
): TranscriptEvent | undefined {
  const id = stringValue(row.id);
  if (!id?.startsWith('pr-autofix:')) return undefined;
  const message = objectValue(row.message);
  if (
    message?.role !== 'user' ||
    message.visibility === 'llm_only' ||
    !Array.isArray(message.content)
  )
    return undefined;
  const block = objectValue(message.content[0]);
  const body = stringValue(block?.text)?.trimStart();
  if (block?.type !== 'text' || !body?.startsWith('<factory-pr-autofix>')) return undefined;

  const update = droidPrAutofixUpdate(body);
  return {
    id: `${providerSessionId}:${id}:0:status`,
    appSessionId,
    sourceSessionId: role === 'primary' ? 'primary' : providerSessionId,
    role,
    ts: timestamp ?? Date.now(),
    kind: 'status',
    text: update ? droidPrAutofixHeadline(update) : 'Factory PR auto-fix update',
    ...(update ? { pullRequestUpdate: update } : {}),
  };
}

// Only the headline and the PR link: the rest can quote GitHub content and internal metadata.
function droidPrAutofixUpdate(body: string): PullRequestUpdate | undefined {
  const headline = /^<factory-pr-autofix>\s*PR #(\d+):[ \t]*([^\r\n<]*)/.exec(body);
  const url = /^- PR: (https:\/\/github\.com\/\S+\/pull\/\d+)\s*$/m.exec(body)?.[1];
  if (!headline || !url) return undefined;
  const said = headline[2].trim();
  const comment = /^Comment from ([\w-]+(?:\[bot\])?)$/.exec(said);
  const change =
    said === 'Merged' ? 'merged' : said === 'Closed' ? 'closed' : comment ? 'comment' : 'other';
  return { url, number: Number(headline[1]), change, ...(comment ? { from: comment[1] } : {}) };
}

function droidPrAutofixHeadline({ number, change, from }: PullRequestUpdate): string {
  const pr = `PR #${String(number)}`;
  if (change === 'merged') return `${pr} merged`;
  if (change === 'closed') return `${pr} closed`;
  if (change === 'comment') return `New comment on ${pr} from ${from ?? 'someone'}`;
  return `Factory auto-fix update for ${pr}`;
}

// The one gate deciding which notices outlive the run: every error row, and
// every status row except the live progress lines marked transient.
export function storedNoticeLine(event: TranscriptEvent): StoredNoticeLine | undefined {
  if (event.kind !== 'status' && event.kind !== 'error') return undefined;
  if (event.transient) return undefined;
  return {
    type: event.kind,
    id: event.id,
    timestamp: new Date(event.ts).toISOString(),
    text: event.text ?? '',
    ...(event.modelSwitch ? { modelSwitch: event.modelSwitch } : {}),
    ...(event.newSetting ? { newSetting: true } : {}),
    ...(event.errorKind ? { errorKind: event.errorKind } : {}),
    ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}),
    ...(event.compactType ? { compactType: event.compactType } : {}),
  };
}

export function parseStoredNotice(
  appSessionId: string,
  providerSessionId: string,
  role: SessionRole,
  value: unknown,
): TranscriptEvent | undefined {
  const line = objectValue(value);
  if (!line || (line.type !== 'status' && line.type !== 'error' && line.type !== 'report'))
    return undefined;
  const id = stringValue(line.id);
  const text = stringValue(line.text);
  const ts = dateMs(stringValue(line.timestamp));
  if (!id || text === undefined || !Number.isFinite(ts)) return undefined;
  if (line.type === 'report') {
    return {
      id,
      appSessionId,
      sourceSessionId: role === 'primary' ? 'user' : providerSessionId,
      role,
      ts,
      kind: 'text',
      author: 'user',
      text,
    };
  }
  if (
    line.type === 'status' &&
    text ===
      'Session runtime released after 30 minutes idle to free memory. Sending a message restores it.'
  )
    return undefined;
  const modelSwitch = objectValue(line.modelSwitch);
  const from = stringValue(modelSwitch?.from);
  const to = stringValue(modelSwitch?.to);
  const cause = modelSwitch?.cause;
  const resetsAt = numberValue(line.resetsAt);
  return {
    id,
    appSessionId,
    sourceSessionId: role === 'primary' ? appSessionId : providerSessionId,
    role,
    ts,
    kind: line.type,
    text,
    ...(line.type === 'error' ? { isError: true } : {}),
    ...(line.newSetting === true ? { newSetting: true } : {}),
    ...(line.type === 'status' && from && to
      ? {
          modelSwitch: {
            from,
            to,
            ...(cause === 'harness' || cause === 'usage_limit' ? { cause } : {}),
          },
        }
      : {}),
    ...(line.type === 'error' && line.errorKind === 'usage_limit'
      ? { errorKind: 'usage_limit', ...(resetsAt !== undefined ? { resetsAt } : {}) }
      : {}),
    ...(line.compactType === 'auto' || line.compactType === 'manual'
      ? { compactType: line.compactType }
      : {}),
  };
}

function noticesPath(providerSessionId: string): string {
  return join(
    droidexUserDataDir(),
    'session-notices',
    `${encodeURIComponent(providerSessionId)}.jsonl`,
  );
}

// Droid owns its transcript. App notices live separately so they never enter
// the harness's resume input or change a provider-owned record.
export function appendSessionNotice(providerSessionId: string, event: TranscriptEvent): void {
  const line = storedNoticeLine(event);
  if (!line) return;
  mkdirSync(join(droidexUserDataDir(), 'session-notices'), { recursive: true });
  appendFileSync(noticesPath(providerSessionId), `${JSON.stringify(line)}\n`);
}

// Non-waking teammate answers live beside the transcript so the user sees them
// right away and after restart without waking the chat's harness.
export function appendSessionReport(providerSessionId: string, event: TranscriptEvent): void {
  const line: StoredNoticeLine = {
    type: 'report',
    id: event.id,
    timestamp: new Date(event.ts).toISOString(),
    text: event.text ?? '',
  };
  mkdirSync(join(droidexUserDataDir(), 'session-notices'), { recursive: true });
  appendFileSync(noticesPath(providerSessionId), `${JSON.stringify(line)}\n`);
}

export function sessionNoticesRevision(providerSessionId: string): string {
  try {
    const stat = statSync(noticesPath(providerSessionId));
    return `${String(stat.mtimeMs)}:${String(stat.size)}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

export function readSessionNotices(
  appSessionId: string,
  providerSessionId: string,
  role: SessionRole,
): TranscriptEvent[] {
  let text: string;
  try {
    text = readFileSync(noticesPath(providerSessionId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const notices: TranscriptEvent[] = [];
  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    try {
      const notice = parseStoredNotice(appSessionId, providerSessionId, role, JSON.parse(row));
      if (notice) notices.push(notice);
    } catch {
      // A torn final record must not hide earlier notices.
    }
  }
  return notices.sort((left, right) => left.ts - right.ts);
}
