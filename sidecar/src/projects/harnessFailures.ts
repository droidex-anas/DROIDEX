import type { ProviderKind } from '@droidex/protocol';

import { usageLimitDetails } from '../providers/usageLimit.js';

export type HarnessFailureKind =
  | 'usage-limit'
  | 'auth-error'
  | 'expired-plan'
  | 'crash'
  | 'unknown';

export interface HarnessFailureInput {
  harness: ProviderKind;
  error?: unknown;
  message?: string;
  errorKind?: 'usage_limit';
  resetsAt?: number;
  exitCode?: number | null;
  signal?: string | null;
  cancelled?: boolean;
  now?: number;
}

export interface HarnessFailure {
  kind: HarnessFailureKind;
  harness: ProviderKind;
  summary: string;
  detail: string;
  resetsAt?: number;
  wakeAt?: number;
}

const names: Record<ProviderKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  droid: 'Droid',
  opencode: 'OpenCode',
  devin: 'Devin',
};

function classifyText(message: string): HarnessFailureKind {
  const text = message.replace(/[_-]+/g, ' ');
  const statuses = Array.from(
    text.matchAll(/(?:^|\b(?:http(?:\/[\d.]+)?|status(?: code)?|error)[: ]+)(\d{3})\b/gi),
    (match) => match[1],
  );
  if (
    statuses.includes('402') ||
    /\b(payment required|out of credits|credit balance (?:is )?too low|billing quota|insufficient quota)\b/i.test(
      text,
    ) ||
    /\b(exceeded (?:\w+ )*quota|check your (?:plan and )?billing)\b/i.test(text) ||
    /\b((plan|subscription|trial) (?:has |is )?(expired|ended)|expired (plan|subscription|trial))\b/i.test(
      text,
    )
  ) {
    return 'expired-plan';
  }
  if (
    statuses.includes('401') ||
    /\b(unauthorized|authentication (failed|required)|not (signed|logged) in|(sign|log) in again|check your api key)\b/i.test(
      text,
    ) ||
    /\b(invalid|expired) (api key|(?:api |access |refresh )?token|oauth|login)\b/i.test(text) ||
    /\b(api key|token|oauth|login)(?: session)? (?:is |has )?(invalid|expired)\b/i.test(text)
  ) {
    return 'auth-error';
  }
  if (
    statuses.includes('429') ||
    /\b((rate|usage) limit(?:ed)?|(weekly|monthly) limit exhausted|too many requests)\b/i.test(text)
  ) {
    return 'usage-limit';
  }
  if (
    /\b(ENOENT|EPIPE|ECONNRESET|unexpected EOF|process exited(?! with (?:exit )?code[: ]+0+\b)|daemon disconnected|crashed|killed)\b/i.test(
      text,
    )
  ) {
    return 'crash';
  }
  return 'unknown';
}

function resetFromText(message: string, now: number): number | undefined {
  if (!Number.isFinite(now)) return;
  const iso =
    /\b(?:resets?(?: at)?|try again at|retry at)[: ]+(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))\b/i.exec(
      message,
    );
  if (iso) {
    const date = iso[1].slice(0, 10);
    // V8 rolls some impossible dates into the following month.
    if (new Date(date).getUTCDate() !== Number(date.slice(8))) return;
    return Date.parse(iso[1]);
  }
  const relative = /\bresets in (\d+) (minutes?|seconds?)\b(?![ ,]+(?:and )?\d)/i.exec(message);
  if (relative) return now + Number(relative[1]) * (/^minute/i.test(relative[2]) ? 60_000 : 1000);
}

function resetTiming(resetsAt: number | undefined, now: number) {
  if (!Number.isFinite(now)) return {};
  if (resetsAt === undefined || !Number.isFinite(resetsAt) || resetsAt <= now) return {};
  if (resetsAt - now > 60 * 60_000) return { resetsAt };
  return { resetsAt, wakeAt: resetsAt + 60_000 };
}

function singleLine(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .split(/\n\s*at\s+/, 1)[0]
    .replace(/[\s\u0085]+/g, ' ')
    .trim();
}

function safeDetail(message: string): string {
  return message
    .replace(/\bbearer\s+[^\s,;]+/gi, '[redacted]')
    .replace(/\b(?:sk|fk)-[^\s"',;]+/gi, '[redacted]')
    .replace(
      /(\b(?:\w*_)?(?:api[ _-]?key|(?:(?:access|refresh|auth)[ _-]?)?token|password)["']?\s*[:=]\s*["']?|--(?:api-key|token|password)\s+(?![:=])["']?)[^\s"',;]+/gi,
      '$1[redacted]',
    )
    .slice(0, 240)
    .trim();
}

function errorField(error: unknown, key: string): unknown {
  try {
    return error !== null && typeof error === 'object' ? Reflect.get(error, key) : undefined;
  } catch {
    return undefined;
  }
}

function failureText(input: HarnessFailureInput, error: unknown) {
  const status = errorField(error, 'status') ?? errorField(error, 'statusCode');
  const http = typeof status === 'number' ? `HTTP ${String(status)}` : '';
  const reason = singleLine(errorField(error, 'message') ?? error);
  const message = singleLine(input.message);
  const evidence = [reason, message, singleLine(errorField(error, 'code')), http]
    .filter(Boolean)
    .join(' ');
  const exit = input.exitCode ? `Exit code ${String(input.exitCode)}` : '';
  const termination = singleLine(input.signal) || exit;
  const detail = safeDetail(reason || message || evidence || termination);
  return { evidence, detail, terminated: Boolean(termination) };
}

export function classifyHarnessFailure(input: HarnessFailureInput): HarnessFailure | null {
  if (input.cancelled) return null;
  const error = input.error;
  if (errorField(error, 'name') === 'AbortError') return null;

  const { harness, now = Date.now() } = input;
  const { evidence, detail, terminated } = failureText(input, error);
  let limit: ReturnType<typeof usageLimitDetails> = {};
  try {
    limit = usageLimitDetails(error);
  } catch {
    // Unreadable provider errors can still be classified from the turn fields.
  }
  const typedLimit = input.errorKind === 'usage_limit' || limit.errorKind === 'usage_limit';
  let kind = typedLimit ? 'usage-limit' : classifyText(evidence);
  if (kind === 'unknown' && terminated) kind = 'crash';

  const name = names[harness];
  const summary = {
    'usage-limit': `${name} hit its usage limit`,
    'expired-plan': `${name}'s plan or credits ran out`,
    'auth-error': `${name} needs you to sign in again`,
    crash: `${name} crashed`,
    unknown: `${name} stopped unexpectedly`,
  }[kind];
  const failure: HarnessFailure = { kind, harness, summary, detail: detail || summary };
  if (kind !== 'usage-limit') return failure;
  const reset = input.resetsAt ?? limit.resetsAt ?? resetFromText(evidence, now);
  return { ...failure, ...resetTiming(reset, now) };
}
