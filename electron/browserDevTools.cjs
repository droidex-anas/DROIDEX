// Developer tools for agents: running script in a web page (http/https only,
// never the app's own pages).

const MAX_RESULT_CHARS = 4_000;
const SCRIPT_MS = 5_000;

function createBrowserDevTools({
  isHostAppUrl,
  runWithWebContentsDebugger,
  savedSecretsFor = () => [],
}) {
  // Runs the script as the body of an async function in the page and gives
  // what it returns as JSON, cut to a length an agent can read. `stillWanted`
  // throws once the caller has given up or the guest has gone, either of which
  // the debugger's queue can outlast. `onRun` is called once, just before the
  // script runs.
  async function evaluate(contents, script, stillWanted, onRun) {
    const origin = originOf(contents.getURL());
    const outcome = await runWithWebContentsDebugger(contents, (dbg) => {
      stillWanted();
      onRun();
      return withinLimit(dbg, guarded(origin, String(script ?? '')));
    });
    // No answer at all: the guest was gone before its turn came.
    if (!outcome) throw new Error('The browser page closed.');
    const secrets = await savedSecretsFor(origin);
    const { result, exceptionDetails } = outcome;
    if (exceptionDetails) {
      // The first line says what went wrong; the rest is a stack through the wrapper.
      const [what] = String(exceptionDetails.exception?.description ?? exceptionDetails.text).split(
        '\n',
      );
      throw new Error(`The script failed: ${redactText(what, secrets)}`.slice(0, 1000));
    }
    // The page hands over the start of the JSON and how long the whole was. It
    // is the page's own word, so neither is trusted to be what it should be.
    const [start, length] = Array.isArray(result.value) ? result.value : [];
    if (typeof start !== 'string') return 'undefined';
    const json = redactJsonResult(start.slice(0, MAX_RESULT_CHARS), secrets);
    return Number(length) > MAX_RESULT_CHARS
      ? `${json}… (${String(Number(length))} characters; return less)`
      : json;
  }

  // Only a web page's own origin, never the app's.
  function originOf(url) {
    const { protocol, origin } = new URL(url);
    if (!['http:', 'https:'].includes(protocol) || isHostAppUrl(url))
      throw new Error('Developer tools work only on web pages.');
    return origin;
  }

  return { evaluate };
}

// Sends the wrapped script. What it awaits is timed inside the page; a script
// that keeps the page busy past that is stopped from here.
async function withinLimit(dbg, expression) {
  const stop = setTimeout(() => {
    dbg.sendCommand('Runtime.terminateExecution').catch(() => undefined);
  }, SCRIPT_MS + 1_000);
  try {
    return await dbg.sendCommand('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout: SCRIPT_MS,
    });
  } finally {
    clearTimeout(stop);
  }
}

// The wrapper around a script. The script goes in as text and is compiled
// inside it, after the origin check and in the same step, so nothing in the
// script can run in a document of another origin or change the wrapper. The
// result is turned to JSON there, as the page would, and cut there, so a huge
// one never crosses to the app. What the script awaits is raced against a
// timer so a promise that never settles ends in time. Work the script left
// behind goes on in the page, like any script of the page.
function guarded(origin, script) {
  return `(async (origin, ms, max, body) => {
  if (location.origin !== origin) throw new Error('the page changed before the script ran');
  const run = new (async () => {}).constructor(body);
  const late = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('it did not finish in ' + ms / 1000 + ' s')), ms),
  );
  const json = JSON.stringify(await Promise.race([run(), late]));
  return typeof json === 'string' ? [json.slice(0, max), json.length] : [];
})(${JSON.stringify(origin)}, ${String(SCRIPT_MS)}, ${String(MAX_RESULT_CHARS)}, ${JSON.stringify(script)})`;
}

// Substring redaction requires at least this many characters so short saved
// usernames (like "id", "dev", or "admin") do not corrupt unrelated text.
const MIN_SUBSTRING_SECRET_LEN = 6;

function secretSets(secrets) {
  const exact = new Set();
  const substrings = new Set();
  for (const raw of Array.isArray(secrets) ? secrets : []) {
    if (typeof raw !== 'string' || !raw) continue;
    exact.add(raw);
    if (raw.length >= MIN_SUBSTRING_SECRET_LEN) substrings.add(raw);
  }
  return { exact, substrings: [...substrings].sort((a, b) => b.length - a.length) };
}

// Redact saved login values from JSON output without touching object keys.
// Falls back to raw + JSON-escaped substring redaction when output was cut at
// MAX_RESULT_CHARS and is no longer valid JSON.
function redactJsonResult(json, secrets) {
  const { exact, substrings } = secretSets(secrets);
  if (exact.size === 0) return json;
  try {
    const parsed = JSON.parse(json);
    const walk = (value) => {
      if (typeof value === 'string') {
        if (exact.has(value)) return '[redacted]';
        let out = value;
        for (const needle of substrings) out = out.replaceAll(needle, '[redacted]');
        return out;
      }
      if (Array.isArray(value)) return value.map(walk);
      if (value && typeof value === 'object') {
        const copy = Object.create(null);
        for (const [k, v] of Object.entries(value)) copy[k] = walk(v);
        return copy;
      }
      return value;
    };
    return JSON.stringify(walk(parsed));
  } catch {
    return redactRawWithJsonEscapes(json, substrings);
  }
}

function redactText(text, secrets) {
  const { exact, substrings } = secretSets(secrets);
  if (!text || exact.size === 0) return text;
  if (exact.has(text)) return '[redacted]';
  return redactRawWithJsonEscapes(text, substrings);
}

function redactRawWithJsonEscapes(text, substrings) {
  if (!text || substrings.length === 0) return text;
  const needles = new Set();
  for (const raw of substrings) {
    needles.add(raw);
    const escaped = JSON.stringify(raw).slice(1, -1);
    if (escaped) needles.add(escaped);
  }
  let output = text;
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    output = output.replaceAll(needle, '[redacted]');
  }
  return output;
}

module.exports = { createBrowserDevTools, redactText };
