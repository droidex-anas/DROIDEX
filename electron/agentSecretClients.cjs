// Agents outside DROIDEX: a Claude Code or Codex CLI in the user's own
// terminal reaches the secret tools on the sidecar's loopback endpoint with a
// token DROIDEX put in that harness's own settings when the user connected it. Main keeps only each token's SHA-256, in a file
// encrypted like the vault, so a process that cannot use DROIDEX's keychain
// entry can neither read the list nor plant a client. The endpoint listens
// only while a client exists.

const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { createSecretsFile, SecretsRefusal } = require('./secretsFile.cjs');
const setup = require('./outsideAgentSetup.cjs');

// Same list as OUTSIDE_AGENT_HARNESSES in packages/protocol/src/secrets.ts.
const HARNESS_NAMES = { claude: 'Claude Code', codex: 'Codex' };
// Same values as OutsideChatAccess there. A client starts with 'none'; a
// record saved before chats could be reached has no field and means the same.
const CHAT_ACCESS = ['none', 'off', 'low', 'medium', 'high'];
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
      saved.clients.every(
        (client) =>
          typeof client?.id === 'string' &&
          typeof client.harness === 'string' &&
          /^[0-9a-f]{64}$/.test(client.tokenHash) &&
          (client.chatAccess === undefined || CHAT_ACCESS.includes(client.chatAccess)) &&
          (client.chatTools === undefined || client.chatTools === true),
      ),
    unreadable: 'The agents connected from outside DROIDEX could not be read.',
  });
  // The current sidecar run, told when the listener or a client changes.
  let watcher = null;
  let listenError = null;
  // Clients removed in memory before their removal is written, so a failed
  // write cannot leave a disconnected token working.
  const revoked = new Set();

  async function liveClients() {
    return (await file.loaded()).clients.filter((client) => !revoked.has(client.id));
  }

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
        for (const client of await liveClients()) {
          push({
            type: 'secrets.client-chat-access',
            clientId: client.id,
            chatAccess: client.chatAccess ?? 'none',
          });
        }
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
    const clients = await liveClients();
    const client = clients.find((candidate) =>
      crypto.timingSafeEqual(Buffer.from(candidate.tokenHash, 'hex'), presented),
    );
    if (!client) return { client: null };
    if (Date.now() - (client.lastUsedAt ?? 0) > LAST_USED_STEP_MS) {
      // Checked again inside the write, so a burst of calls writes once. Awaited,
      // so no write is still running after the answer goes back.
      await update((current) => {
        const record = current.clients.find((candidate) => candidate.id === client.id);
        if (!record || Date.now() - (record.lastUsedAt ?? 0) <= LAST_USED_STEP_MS) return current;
        return {
          ...current,
          clients: current.clients.map((candidate) =>
            candidate === record ? { ...record, lastUsedAt: Date.now() } : candidate,
          ),
        };
      }).catch((error) => console.error('An agent’s last use was not saved:', error.message));
    }
    return {
      client: {
        id: client.id,
        name: HARNESS_NAMES[client.harness],
        chatAccess: client.chatAccess ?? 'none',
      },
    };
  }

  async function exists(id) {
    return (await liveClients()).some((client) => client.id === id);
  }

  // ---- Settings ----

  async function list() {
    const { clients } = await file.loaded();
    return {
      agents: clients.map(({ harness, createdAt, lastUsedAt, chatAccess, chatTools }) => ({
        harness,
        connectedAt: createdAt,
        lastUsedAt,
        chatAccess: chatAccess ?? 'none',
        // Records saved before the chat tools lack chatTools and offer Reconnect;
        // drop the check once no saved connection predates them.
        chatToolsInstalled: chatTools === true,
      })),
      listenError: clients.length > 0 ? listenError : null,
    };
  }

  /**
   * Gives the harness a new token and puts it in the harness's own settings.
   * A harness has one connection: connecting again replaces it, keeping what
   * the user allowed it to do with chats. The token never leaves main except
   * into that config.
   */
  async function connect({ harness }, moved) {
    const token = crypto.randomBytes(32).toString('base64url');
    const current = await file.loaded();
    const others = current.clients.filter((client) => client.harness !== harness);
    const previous = current.clients.find((client) => client.harness === harness);
    // A port nobody listened on while no agent was connected may have been
    // taken since, so the first agent gets a fresh one. A move names its own.
    const port =
      moved?.port ?? (others.length > 0 && current.port ? current.port : await reservePort());
    // The old token stops working first, since the harness config is about to lose it.
    dropped(current.clients.filter((client) => client.harness === harness));
    const client = {
      id: crypto.randomUUID(),
      harness,
      tokenHash: digest(token).toString('hex'),
      createdAt: Date.now(),
      chatAccess: moved?.chatAccess ?? previous?.chatAccess ?? 'none',
      // A record without it was connected before the chat tools existed.
      chatTools: true,
    };
    try {
      await setup.install(harness, { origin: originFor(port), token });
      await update((latest) => ({
        port,
        clients: [...latest.clients.filter((record) => record.harness !== harness), client],
      }));
    } catch (error) {
      // Half a connection is none: the harness ends up disconnected on both sides.
      await disconnect({ harness }).catch(() => {});
      throw error;
    }
    await pushPort();
  }

  /** Resolves with the DROIDEX servers the harness's own settings still list. */
  async function disconnect({ harness }) {
    dropped((await file.loaded()).clients.filter((client) => client.harness === harness));
    // Out of the harness config before the record is written: if that write
    // fails, the record outlives a restart, but no agent holds its token.
    const left = await setup.uninstall(harness);
    await update((current) => {
      if (!current.clients.some((client) => client.harness === harness)) return current;
      return {
        ...current,
        clients: current.clients.filter((client) => client.harness !== harness),
      };
    });
    await pushPort();
    return left;
  }

  async function disconnectReportingLeftovers({ harness }) {
    const left = await disconnect({ harness });
    if (left.length > 0) {
      throw new SecretsRefusal(
        `Disconnected, but ${HARNESS_NAMES[harness]}'s own settings still list ${left.join(' and ')}. They no longer work; remove them there.`,
      );
    }
  }

  /** Read again on every call to /sessions, so the next call already gets it. */
  async function setChatAccess({ harness, chatAccess }) {
    let clientId = null;
    await update((current) => {
      const record = current.clients.find((client) => client.harness === harness);
      if (!record) throw new SecretsRefusal(`${HARNESS_NAMES[harness]} is not connected.`);
      clientId = record.id;
      if ((record.chatAccess ?? 'none') === chatAccess) return current;
      return {
        ...current,
        clients: current.clients.map((client) =>
          client === record ? { ...record, chatAccess } : client,
        ),
      };
    });
    // Work a call left waiting reads it before it reaches a chat.
    push({ type: 'secrets.client-chat-access', clientId, chatAccess });
  }

  /**
   * For a port another program took. Every harness is set up again on a new
   * port with a new token: the old one may have gone to whatever holds the
   * old port.
   */
  async function movePort() {
    const { clients } = await file.loaded();
    listenError = null;
    const failed = [];
    for (const { harness } of clients) {
      await disconnect({ harness }).catch(() => failed.push(HARNESS_NAMES[harness]));
    }
    // One fresh port for every agent, even one whose old record outlived a failed disconnect.
    const port = await reservePort();
    for (const { harness, chatAccess } of clients) {
      await connect({ harness }, { port, chatAccess }).catch(() => {
        if (!failed.includes(HARNESS_NAMES[harness])) failed.push(HARNESS_NAMES[harness]);
      });
    }
    if (failed.length > 0) {
      throw new SecretsRefusal(
        `${failed.join(' and ')} could not be set up on the new port. Connect again here.`,
      );
    }
  }

  function dropped(clients) {
    for (const client of clients) {
      revoked.add(client.id);
      onRevoked(client.id);
      push({ type: 'secrets.client-revoked', clientId: client.id });
    }
  }

  // Connect, disconnect and move each pick a port and edit the harness's
  // config, so two at once could split the agents across ports.
  let changing = Promise.resolve();
  const oneAtATime =
    (operation) =>
    (...args) => {
      const run = changing.then(() => operation(...args));
      changing = run.catch(() => {});
      return run;
    };

  return {
    sidecarOperation,
    exists,
    list,
    // Only a move picks the port; a caller outside names just the harness.
    connect: oneAtATime((input) => connect(input)),
    disconnect: oneAtATime(disconnectReportingLeftovers),
    setChatAccess: oneAtATime(setChatAccess),
    movePort: oneAtATime(movePort),
    REVOKED,
  };
}

function digest(token) {
  return crypto.createHash('sha256').update(token).digest();
}

function originFor(port) {
  return `http://127.0.0.1:${String(port)}`;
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

module.exports = { createAgentSecretClients, HARNESS_NAMES, CHAT_ACCESS };
