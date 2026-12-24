export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  component: string;
  msg: string;
  requestId?: string;
  fields?: Record<string, unknown>;
}

export interface LoggerOptions {
  component: string;
  requestId?: string;
  minLevel?: LogLevel;
  sink?: (line: string, entry: LogEntry) => void;
}

export interface StructuredLogger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bindings: { component?: string; requestId?: string }): StructuredLogger;
}

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY =
  /^(?:authorization|cookie|set-cookie|password|passwd|passphrase|secret|token|apikey|api_key|privatekey|private_key|sessionkey|session_key|dsn|credential)$/i;
const SENSITIVE_KEY_PART = /(?:token|secret|password|passphrase|privatekey|apikey|credential)/i;
const REDACTED = '[REDACTED]';

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || SENSITIVE_KEY_PART.test(key);
}

/** Recursively redacts sensitive keys and guards against circular references. */
export function redactLogValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, seen));
  }

  return redactRecord(value, seen);
}

function redactRecord(value: object, seen: WeakSet<object>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = isSensitiveKey(key) ? REDACTED : redactLogValue(entry, seen);
  }
  return result;
}

function defaultSink(line: string, entry: LogEntry): void {
  if (entry.level === 'error') {
    console.error(line);
  } else if (entry.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function createLogger(options: LoggerOptions): StructuredLogger {
  const minRank = LEVEL_RANK[options.minLevel ?? 'info'];
  const sink = options.sink ?? defaultSink;

  const emit = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
    if (LEVEL_RANK[level] < minRank) return;
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      component: options.component,
      msg,
    };
    if (options.requestId) entry.requestId = options.requestId;
    if (fields) entry.fields = redactRecord(fields, new WeakSet<object>([fields]));
    sink(JSON.stringify(entry), entry);
  };

  return {
    debug: (msg, fields) => {
      emit('debug', msg, fields);
    },
    info: (msg, fields) => {
      emit('info', msg, fields);
    },
    warn: (msg, fields) => {
      emit('warn', msg, fields);
    },
    error: (msg, fields) => {
      emit('error', msg, fields);
    },
    child: (bindings) =>
      createLogger({
        component: bindings.component ?? options.component,
        requestId: bindings.requestId ?? options.requestId,
        minLevel: options.minLevel,
        sink,
      }),
  };
}
