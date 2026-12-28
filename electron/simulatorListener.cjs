const { randomBytes, timingSafeEqual } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');

// The app connects as it starts, before it draws anything.
const CONNECT_MS = 10_000;
const ANSWER_MS = 2_000;
const LONGEST_ANSWER = 16 * 1024 * 1024;
// More than any screen has, and few enough to go through.
const MOST_VIEWS = 10_000;
const MOST_NODES = 50_000;
const DEEPEST = 1_000;
const MOST_BARS = 100;
const NEWLINE = '\n'.charCodeAt(0);

/**
 * Waits for the one traced app that is given the `port` and the `token`. The port
 * is open to this Mac only, and closes once the app has shown the token, or when
 * it has not after ten seconds. `connected` then resolves, with nothing if no app
 * came. What is said is in native/simulator-trace/Listener/listener.m.
 */
async function listenForApp(signal) {
  const token = randomBytes(24).toString('hex');
  const greeting = Buffer.from(`${token}\n`);
  const server = net.createServer();
  const strangers = new Set();
  const connected = Promise.withResolvers();
  const stop = () => {
    clearTimeout(late);
    signal.removeEventListener('abort', stop);
    for (const socket of strangers) socket.destroy();
    if (server.listening) server.close();
    connected.resolve(undefined);
  };
  const late = setTimeout(stop, CONNECT_MS);
  signal.addEventListener('abort', stop, { once: true });

  server.on('connection', (socket) => {
    strangers.add(socket);
    // It is closed after that too.
    socket.on('error', () => {});
    socket.once('close', () => strangers.delete(socket));
    let given = Buffer.alloc(0);
    socket.on('data', function greet(chunk) {
      given = Buffer.concat([given, chunk]);
      if (given.length < greeting.length) return;
      if (given.length > greeting.length || !timingSafeEqual(given, greeting)) {
        socket.destroy();
        return;
      }
      socket.off('data', greet);
      strangers.delete(socket);
      connected.resolve(createConnection(socket));
      stop();
    });
  });
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    signal.throwIfAborted();
  } catch (error) {
    stop();
    throw error;
  }
  return { port: server.address().port, token, connected: connected.promise, stop };
}

function createConnection(socket) {
  let last = Promise.resolve();
  let waiting;
  let chunks = [];
  let size = 0;

  socket.on('data', (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
    if (!waiting || size > LONGEST_ANSWER) {
      socket.destroy();
      return;
    }
    // One question is asked at a time, so nothing follows the end of its answer.
    if (chunk.at(-1) !== NEWLINE) return;
    waiting.resolve(Buffer.concat(chunks).toString('utf8'));
    waiting = undefined;
    chunks = [];
    size = 0;
  });
  const closed = () => new Error('The app is no longer connected.');
  socket.once('close', () => waiting?.reject(closed()));

  /** What the app says about its screen, with whether each of the points is covered. */
  async function ask(points) {
    const answer = last.then(() => {
      if (socket.destroyed) throw closed();
      waiting = Promise.withResolvers();
      socket.write(`${JSON.stringify(points.map(({ x, y }) => [x, y]))}\n`);
      return waiting.promise;
    });
    last = answer.catch(() => {});
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('The app did not answer in time.')), ANSWER_MS);
    });
    try {
      return JSON.parse(await Promise.race([answer, late]));
    } finally {
      clearTimeout(timer);
    }
  }

  return { ask, close: () => socket.destroy() };
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => typeof value === 'object' && value !== null;
const areNumbers = (list, length) =>
  Array.isArray(list) && list.length === length && list.every(Number.isFinite);
const isList = (list, most, isValid) =>
  Array.isArray(list) && list.length <= most && list.every(isValid);

/** Whether an answer has all that the resolver goes by. The app could send anything. */
function isScreen(screen, points, isSite) {
  if (!isObject(screen)) return false;
  const { nodes, records, active, covered, bars, presented, screen: size, safe } = screen;
  return (
    areNodes(nodes, isSite) &&
    isList(records, MOST_VIEWS, (record) => isRecord(record, nodes.length)) &&
    typeof active === 'boolean' &&
    isList(covered, points.length, (value) => typeof value === 'boolean') &&
    covered.length === points.length &&
    isList(bars, MOST_BARS, (bar) => areNumbers(bar, 4)) &&
    isCount(presented) &&
    areNumbers(size, 2) &&
    areNumbers(safe, 4)
  );
}

/** They are numbered from 1, each after the one that it is in. */
function areNodes(nodes, isSite) {
  const depths = [0];
  return isList(nodes, MOST_NODES, (node, index) => {
    if (!areNumbers(node, 3)) return false;
    const [number, parent, site] = node;
    if (number !== index + 1 || !isCount(parent) || parent > index || !isSite(site)) return false;
    depths.push(depths[parent] + 1);
    return depths[number] <= DEEPEST;
  });
}

function isRecord(record, lastNode) {
  if (!isObject(record)) return false;
  const { node, order, x, y, width, height, opacity } = record;
  return (
    isCount(node) &&
    node >= 1 &&
    node <= lastNode &&
    areNumbers([order, x, y, width, height, opacity], 6)
  );
}

module.exports = { isScreen, listenForApp };
