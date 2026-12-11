// Agents outside DROIDEX: a Claude Code or Codex CLI in the user's own
// terminal reaches the secret tools on the sidecar's loopback endpoint with a
// token the user created here. Main keeps only each token's SHA-256, in a file
// encrypted like the vault, so a process that cannot use DROIDEX's keychain
// entry can neither read the list nor plant a client. The endpoint listens
// only while a client exists.

const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { createSecretsFile, SecretsRefusal } = require('./secretsFile.cjs');

const HARNESS_NAMES = { claude: 'Claude Code', codex: 'Codex' };
const MAX_CLIENTS = 20;
const REVOKED = 'This agent was disconnected from DROIDEX.';
// When a client was last used is for the Settings list. Writing it on every
// call would be a disk write per request.
const LAST_USED_STEP_MS = 60_000;

function createAgentSecretClients({ app, safeStorage, notifyChanged, onRevoked }) {
  const file = createSecretsFile({
    filePath: () => path.join(app.getPath('userData'), 'agent-secret-clients.bin'),
    safeStorage,
    empty: () => ({ port: null, clients: [] }),
    isValid: (saved) =>
      saved !== null &&
      typeof saved === 'object' &&
      (saved.port === null || Number.isInteger(saved.port)) &&
      Array.isArray(saved.clients) &&
      saved.clients.every((client) =>
        ['id', 'name', 'harness', 'tokenHash'].every((key) => typeof client?.[key] === 'string'),
      ),
    unreadable: 'The agents connected from outside DROIDEX could not be read.',
  });
  // The current sidecar run, told when the listener or a client changes.
  let watcher = null;
  let listenError = null;

  async function update(change) {
    if (await file.update(change)) notifyChanged();
  }

  async function listeningPort() {
    const { port, clients } = await file.loaded();
    return clients.length > 0 ? port : null;
  }

  function push(message) {
    if (watcher && !watcher.runEnded()) watcher.reply(message);
  }

  async function pushPort() {
    push({ type: 'secrets.outside', port: await listeningPort() });
  }

  // ---- Sidecar ----

  async function sidecarOperation(op, reply, runEnded) {
    switch (op.kind) {
      case 'identify-client':
        return identify(op.token);
      // Answered with a push, not in the reply: a push sent while the reply
      // was on its way would otherwise be overtaken by an older port.
      case 'outside-watch':
        watcher = { reply, runEnded };
        listenError = null;
        await pushPort();
        return {};
      default: // 'outside-status'
        listenError = typeof op.error === 'string' ? op.error.slice(0, 300) : null;
        notifyChanged();
        return {};
    }
  }

  async function identify(token) {
    if (typeof token !== 'string') return { client: null };
    const presented = digest(token);
    const { clients } = await file.loaded();
    const client = clients.find((candidate) =>
      crypto.timingSafeEqual(Buffer.from(candidate.tokenHash, 'hex'), presented),
    );
    if (!client) return { client: null };
    if (Date.now() - (client.lastUsedAt ?? 0) > LAST_USED_STEP_MS) {
      updateClient(client.id, (record) => ({ ...record, lastUsedAt: Date.now() })).catch(() => {});
    }
    return { client: { id: client.id, name: client.name } };
  }

  async function exists(id) {
    return (await file.loaded()).clients.some((client) => client.id === id);
  }

  // ---- Settings ----

  async function list() {
    const { port, clients } = await file.loaded();
    return {
      clients: clients.map(summary),
      url: clients.length > 0 && port ? urlFor(port) : null,
      listenError: clients.length > 0 ? listenError : null,
    };
  }

  /** The new client with its token, shown once for the user to put in the harness's config. */
  async function create({ harness }) {
    const token = crypto.randomBytes(32).toString('base64url');
    // A port nobody listened on while no agent was connected may have been
    // taken since, so the first agent gets a fresh one.
    const free = await reservePort();
    let created;
    await update((current) => {
      if (current.clients.length >= MAX_CLIENTS) {
        throw new SecretsRefusal(`Disconnect an agent first: at most ${MAX_CLIENTS} can connect.`);
      }
      created = {
        id: crypto.randomUUID(),
        name: unusedName(HARNESS_NAMES[harness], current.clients),
        harness,
        tokenHash: digest(token).toString('hex'),
        createdAt: Date.now(),
      };
      const port = current.clients.length > 0 && current.port ? current.port : free;
      return { port, clients: [...current.clients, created] };
    });
    await pushPort();
    return { client: summary(created), url: urlFor((await file.loaded()).port), token };
  }

  function rename({ id, name }) {
    return updateClient(id, (client) => ({ ...client, name }));
  }

  async function revoke({ id }) {
    await update((current) => {
      if (!current.clients.some((client) => client.id === id)) throw notConnected();
      return { ...current, clients: current.clients.filter((client) => client.id !== id) };
    });
    onRevoked(id);
    push({ type: 'secrets.client-revoked', clientId: id });
    await pushPort();
  }

  /**
   * For a port another program took. Every client is disconnected: each must
   * be set up again with the new address, and its token may have gone to
   * whatever holds the old port.
   */
  async function movePort() {
    const port = await reservePort();
    let dropped = [];
    await update((current) => {
      dropped = current.clients;
      return { port, clients: [] };
    });
    listenError = null;
    for (const client of dropped) {
      onRevoked(client.id);
      push({ type: 'secrets.client-revoked', clientId: client.id });
    }
    await pushPort();
  }

  function updateClient(id, change) {
    return update((current) => {
      const index = current.clients.findIndex((client) => client.id === id);
      if (index < 0) throw notConnected();
      const clients = current.clients.slice();
      clients[index] = change(clients[index]);
      return { ...current, clients };
    });
  }

  return {
    sidecarOperation,
    exists,
    list,
    create,
    rename,
    revoke,
    movePort,
    REVOKED,
  };
}

function digest(token) {
  return crypto.createHash('sha256').update(token).digest();
}

function urlFor(port) {
  return `http://127.0.0.1:${String(port)}/mcp`;
}

function notConnected() {
  return new SecretsRefusal('That agent is no longer connected.');
}

// "Claude Code", then "Claude Code 2" for a second terminal or computer.
function unusedName(base, clients) {
  const taken = new Set(clients.map((client) => client.name));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base} ${String(n)}`;
    if (!taken.has(name)) return name;
  }
}

// What may leave main about a client: never its token's hash.
function summary(client) {
  return {
    id: client.id,
    name: client.name,
    harness: client.harness,
    createdAt: client.createdAt,
    lastUsedAt: client.lastUsedAt,
  };
}

// A port nothing listens on now. The sidecar binds it a moment later; if
// another program takes it first, Settings offers to move.
function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

module.exports = { createAgentSecretClients, HARNESS_NAMES };
