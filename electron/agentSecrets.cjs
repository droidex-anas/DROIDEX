// Agent secrets: the vault and the requests waiting on the user. Main is the
// only owner of secret values. The sidecar registers each request and run
// here before its card is shown; the user's answer arrives from the renderer
// through the preload, never over the bridge, and values cross to the sidecar
// only for a run main itself approved, once.

const crypto = require('node:crypto');
const path = require('node:path');
const { checkSecret, isCheckable } = require('./agentSecretChecks.cjs');
const { createAgentSecretClients } = require('./agentSecretClients.cjs');
const { createSecretConnections } = require('./secretConnections.cjs');
const { createSecretsFile, keychainProblem, SecretsRefusal } = require('./secretsFile.cjs');

const SERVICES = new Set(['github', 'openai', 'anthropic', 'npm', 'factory', 'figma', 'other']);
const NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_LABEL_LENGTH = 80;
const NOT_WAITING = 'This request is no longer waiting.';

/** Logs a failure nobody can act on, by its message only. */
function logUnexpected(error) {
  console.error('[secrets] %s', error.message);
}

/** The sentence to show for a failure. Anything unexpected is logged. */
function failureMessage(error) {
  if (error instanceof SecretsRefusal) return error.message;
  logUnexpected(error);
  return 'DROIDEX could not update your saved secrets.';
}

function isSavedRecord(record) {
  return (
    record !== null &&
    typeof record === 'object' &&
    ['id', 'name', 'label', 'service', 'status', 'value'].every(
      (key) => typeof record[key] === 'string',
    )
  );
}

/** `browserLogins()` is the browser's own store of logins, made after this one. */
function createAgentSecrets({ app, safeStorage, notifyChanged, browserLogins }) {
  const vault = createSecretsFile({
    filePath: () => path.join(app.getPath('userData'), 'agent-secrets.bin'),
    safeStorage,
    empty: () => [],
    isValid: (records) => Array.isArray(records) && records.every(isSavedRecord),
    unreadable:
      'Your saved secrets could not be read. To start over, quit DROIDEX and delete agent-secrets.bin from its app data folder.',
  });
  const loaded = vault.loaded;
  // requestId -> { kind: 'request', name, label, service, pasted?, clientId?, fromApp?, reply, runEnded }
  //            | { kind: 'run', names, ids, approved, clientId?, reply, runEnded }
  //            | { kind: 'sign-in', browserSessionId, origin, reply, runEnded }
  //            | { kind: 'connection', secretId, site, approved, clientId?, reply, runEnded }
  // clientId marks an entry opened by an agent outside DROIDEX; fromApp, one
  // DROIDEX opened for itself, whose saved value it reads in main.
  const pending = new Map();
  const clients = createAgentSecretClients({
    app,
    safeStorage,
    notifyChanged,
    // A revoked client's open cards can no longer be answered or run.
    onRevoked: (clientId) => {
      for (const [requestId, entry] of pending) {
        if (entry.clientId === clientId) pending.delete(requestId);
      }
    },
  });

  function update(change) {
    return vault.update(change).then((changed) => {
      if (changed) notifyChanged();
    });
  }

  const connections = createSecretConnections({ vault: { loaded, update } });

  function updateSecret(id, change) {
    return update((current) => {
      const index = current.findIndex((secret) => secret.id === id);
      if (index < 0) throw new SecretsRefusal('That secret no longer exists.');
      const next = current.slice();
      next[index] = change(current[index]);
      return next;
    });
  }

  // An entry belongs to the sidecar run that registered it and ends with it.
  function pendingEntry(requestId) {
    const entry = pending.get(requestId);
    if (entry?.runEnded()) {
      pending.delete(requestId);
      return undefined;
    }
    return entry;
  }

  function waiting(requestId, kind) {
    const entry = pendingEntry(requestId);
    if (!entry || entry.approved || (kind && entry.kind !== kind)) {
      throw new SecretsRefusal(NOT_WAITING);
    }
    return entry;
  }

  // Goes back to the run that registered the entry, which `pendingEntry` has
  // just confirmed is still the current one.
  function decide(requestId, entry, decision) {
    // An approved run is kept until it takes its values.
    if (!entry.approved) pending.delete(requestId);
    entry.reply({ type: 'secrets.decision', requestId, decision });
  }

  // ---- Sidecar requests ----

  function handleSidecarMessage(message, reply, runEnded) {
    if (message?.type !== 'secrets.request') return false;
    if (runEnded()) return true;
    // A run that ended while this was in flight gets nothing, values least of all.
    const answer = (fields) => {
      if (!runEnded()) reply({ type: 'secrets.result', id: message.id, ...fields });
    };
    sidecarOperation(message.op, reply, runEnded).then(
      (result) => answer({ ok: true, result }),
      (error) => answer({ ok: false, error: failureMessage(error) }),
    );
    return true;
  }

  async function sidecarOperation(op, reply, runEnded) {
    switch (op?.kind) {
      case 'open-request':
        return openRequest(op, reply, runEnded);
      case 'open-run':
        return openRun(op, reply, runEnded);
      case 'open-connection':
        return openConnection(op, reply, runEnded);
      case 'take-connection':
        return takeConnection(op.requestId);
      case 'open-sign-in':
        return openSignIn(op, reply, runEnded);
      case 'take-values':
        return takeValues(op.requestId);
      case 'cancel':
        browserLogins().revoke(op.requestId);
        pending.delete(op.requestId);
        return {};
      case 'list':
        return { secrets: (await loaded()).map(summary) };
      case 'identify-client':
      case 'outside-watch':
      case 'outside-status':
        return clients.sidecarOperation(op, reply, runEnded);
      default:
        throw new SecretsRefusal('Unknown secrets operation.');
    }
  }

  // The entry is held before the vault is read, so a cancel that arrives
  // during the read removes it and the open fails instead of bringing it back.
  async function opening(requestId, entry, open) {
    pending.set(requestId, entry);
    try {
      const current = await loaded();
      // An outside caller's client is checked again here: it may have been
      // disconnected since the sidecar identified the call.
      if (entry.clientId !== undefined && !(await clients.exists(entry.clientId)))
        throw new SecretsRefusal(clients.REVOKED);
      if (pending.get(requestId) !== entry) throw new SecretsRefusal('This request was cancelled.');
      return open(current);
    } catch (error) {
      if (pending.get(requestId) === entry) pending.delete(requestId);
      throw error;
    }
  }

  function openRequest(op, reply, runEnded) {
    const { requestId, name, label, service, pasted } = op;
    if (
      !NAME_PATTERN.test(name) ||
      !SERVICES.has(service) ||
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > MAX_LABEL_LENGTH ||
      (pasted !== undefined && typeof pasted !== 'string')
    ) {
      throw new SecretsRefusal('Invalid secret request.');
    }
    const entry = {
      kind: 'request',
      name,
      label: label.trim(),
      service,
      pasted,
      clientId: op.clientId,
      reply,
      runEnded,
    };
    return opening(requestId, entry, (current) => {
      const saved = [
        ...current.filter((secret) => secret.service === service),
        ...current.filter((secret) => secret.service !== service),
      ].map(summary);
      const secret = current.find((candidate) => candidate.name === name);
      if (!secret) return { exists: false, saved };
      // The same answer whether or not the value matches, which would confirm a guess.
      if (pasted !== undefined)
        throw new SecretsRefusal(
          `${name} is already saved. Use it by name, or choose another name for the value the user pasted.`,
        );
      pending.delete(requestId);
      return { exists: true, saved };
    });
  }

  function openRun(op, reply, runEnded) {
    const names = [...new Set(op.stdin === undefined ? op.secrets : [...op.secrets, op.stdin])];
    const entry = {
      kind: 'run',
      names,
      ids: [],
      approved: false,
      clientId: op.clientId,
      reply,
      runEnded,
    };
    return opening(op.requestId, entry, (current) => {
      const missing = names.filter((name) => !current.some((secret) => secret.name === name));
      if (missing.length)
        throw new SecretsRefusal(`No saved secret is named ${missing.join(', ')}.`);
      // What the user approves is these secrets, not whatever has their names by then.
      entry.ids = current.filter(({ name }) => names.includes(name)).map(({ id }) => id);
      return {};
    });
  }

  function openConnection(op, reply, runEnded) {
    const { requestId, name } = op;
    const site = connections.siteOf(op.url);
    const entry = {
      kind: 'connection',
      secretId: null,
      site,
      approved: false,
      clientId: op.clientId,
      reply,
      runEnded,
    };
    return opening(requestId, entry, (current) => {
      const secret = current.find((candidate) => candidate.name === name);
      if (!secret) throw new SecretsRefusal(`No saved secret is named ${name}.`);
      entry.secretId = secret.id;
      const settings = connections.existing(secret, site);
      if (settings) pending.delete(requestId);
      return { settings, host: site.host, service: secret.service };
    });
  }

  async function takeConnection(requestId) {
    const entry = pendingEntry(requestId);
    if (entry?.kind !== 'connection' || !entry.approved)
      throw new SecretsRefusal('This use was not approved.');
    pending.delete(requestId);
    return { settings: await connections.connect(entry.secretId, entry.site) };
  }

  function openSignIn({ requestId, browserSessionId, origin }, reply, runEnded) {
    const entry = { kind: 'sign-in', browserSessionId, origin, reply, runEnded };
    return opening(requestId, entry, () => ({}));
  }

  async function takeValues(requestId) {
    const entry = pendingEntry(requestId);
    if (entry?.kind !== 'run' || !entry.approved) {
      throw new SecretsRefusal('This run was not approved.');
    }
    // Gone before the first await: a second take finds nothing.
    pending.delete(requestId);
    const values = {};
    await update((current) => {
      const usedAt = Date.now();
      for (const name of entry.names) {
        const secret = current.find(
          (candidate) => candidate.name === name && entry.ids.includes(candidate.id),
        );
        if (!secret) throw new SecretsRefusal(`${name} is no longer saved.`);
        values[name] = secret.value;
      }
      return current.map((secret) =>
        entry.names.includes(secret.name) ? { ...secret, lastUsedAt: usedAt } : secret,
      );
    });
    return { values };
  }

  // ---- Secrets DROIDEX itself uses ----

  /**
   * A paste card DROIDEX opens for a secret it needs itself, such as the
   * Figma token the canvas imports with. Saving it replaces a value already
   * saved under the name, since the app asks again only when that one failed.
   */
  function askFromApp({ name, label, service }) {
    const requestId = crypto.randomUUID();
    pending.set(requestId, {
      kind: 'request',
      name,
      label,
      service,
      fromApp: true,
      reply: () => {},
      runEnded: () => false,
    });
    return { requestId, name, label, service, reason: '', saved: [] };
  }

  /** The saved value of the service's secret, for main's own use, or null. */
  async function valueFor(service) {
    // Refused tokens are skipped, as the renderer's connected check skips them.
    const saved = (await loaded()).filter(
      (secret) =>
        secret.service === service && !['invalid', 'expired'].includes(summary(secret).status),
    );
    // The newest wins: the app's own card replaces its value on every save.
    const newest = saved.reduce(
      (best, secret) => (secret.updatedAt > best.updatedAt ? secret : best),
      saved[0],
    );
    return newest?.value ?? null;
  }

  // ---- The user's answers and the Settings page ----

  function withNew(current, { id, name, label, service, value }) {
    if (current.some((secret) => secret.name === name))
      throw new SecretsRefusal(`A secret named ${name} is already saved. Use it instead.`);
    const at = Date.now();
    const status = 'unchecked';
    return [...current, { id, name, label, service, value, createdAt: at, updatedAt: at, status }];
  }

  /** Without a value, saves the one the user had already pasted in the chat. */
  async function submit({ requestId, value: typed, label }) {
    const entry = waiting(requestId, 'request');
    const value = typed ?? entry.pasted;
    if (value === undefined) throw new SecretsRefusal('Paste a value first.');
    const id = crypto.randomUUID();
    const at = Date.now();
    let checked = id;
    await update((current) => {
      const index = current.findIndex((secret) => secret.name === entry.name);
      if (index >= 0 && entry.fromApp) {
        // A secret an agent saved under this name for something else stays as it is.
        if (current[index].service !== entry.service) {
          throw new SecretsRefusal(
            `${entry.name} is already saved for another use. Delete it in Settings › Passwords & keys, then connect again.`,
          );
        }
        checked = current[index].id;
        const next = current.slice();
        next[index] = {
          ...current[index],
          value,
          updatedAt: at,
          status: 'unchecked',
          checkedAt: undefined,
          expiresAt: undefined,
        };
        return next;
      }
      const { name, service } = entry;
      return withNew(current, { id, name, service, value, label: label ?? entry.label });
    });
    // Cancelled while it was written: the secret stays saved, nobody is told.
    if (pendingEntry(requestId) === entry)
      decide(requestId, entry, { kind: 'granted', name: entry.name });
    checkInBackground(checked);
  }

  async function useSaved({ requestId, secretId }) {
    const entry = waiting(requestId, 'request');
    const secret = (await loaded()).find((candidate) => candidate.id === secretId);
    if (!secret) throw new SecretsRefusal('That secret no longer exists.');
    if (pendingEntry(requestId) !== entry) throw new SecretsRefusal(NOT_WAITING);
    decide(requestId, entry, { kind: 'granted', name: secret.name });
  }

  function decline({ requestId }) {
    decide(requestId, waiting(requestId), { kind: 'declined' });
  }

  function approve({ requestId }) {
    const entry = waiting(requestId);
    if (entry.kind !== 'run' && entry.kind !== 'connection') throw new SecretsRefusal(NOT_WAITING);
    entry.approved = true;
    decide(requestId, entry, { kind: 'approved' });
  }

  function signIn({ requestId, username, password, save }) {
    const entry = waiting(requestId, 'sign-in');
    if (save) browserLogins().save(entry.origin, { username, password });
    browserLogins().allow({ ...entry, requestId }, { username, password });
    decide(requestId, entry, { kind: 'approved' });
  }

  function useSavedLogin({ requestId, always }) {
    const entry = waiting(requestId, 'sign-in');
    if (always) browserLogins().setAlways({ origin: entry.origin, always });
    browserLogins().allow({ ...entry, requestId });
    decide(requestId, entry, { kind: 'approved' });
  }

  /** The user signed in on the page, or imported their sign-in, which takes a reload. */
  function signedIn({ requestId, reload }) {
    decide(requestId, waiting(requestId, 'sign-in'), { kind: 'signed-in', reload });
  }

  /** A key the user adds themselves, before any agent asks for it. */
  async function add(secret) {
    if (!NAME_PATTERN.test(secret.name) || !SERVICES.has(secret.service))
      throw new SecretsRefusal('Use capital letters, digits and _ for the name, such as API_KEY.');
    const id = crypto.randomUUID();
    await update((current) => withNew(current, { ...secret, id }));
    checkInBackground(id);
  }

  async function list() {
    return (await loaded()).map(summary);
  }

  async function replace({ id, value }) {
    await updateSecret(id, (secret) => ({
      ...secret,
      value,
      updatedAt: Date.now(),
      status: 'unchecked',
      checkedAt: undefined,
      expiresAt: undefined,
    }));
    checkInBackground(id);
  }

  function rename({ id, label }) {
    // Not a new value, so updatedAt (which picks the newest token) stays.
    return updateSecret(id, (secret) => ({ ...secret, label }));
  }

  /** Turns off what `connect` allowed: programs that use the key with this site stop working. */
  function disconnect({ id, origin }) {
    return updateSecret(id, (secret) => ({
      ...secret,
      connections: secret.connections?.filter((connection) => connection.origin !== origin),
    }));
  }

  function remove({ id }) {
    return update((current) => {
      if (!current.some((secret) => secret.id === id)) {
        throw new SecretsRefusal('That secret no longer exists.');
      }
      return current.filter((secret) => secret.id !== id);
    });
  }

  async function check({ id }) {
    const secret = (await loaded()).find((candidate) => candidate.id === id);
    if (!secret) throw new SecretsRefusal('That secret no longer exists.');
    if (!isCheckable(secret.service)) return;
    const outcome = await checkSecret({ service: secret.service, value: secret.value });
    if (outcome.error) throw new SecretsRefusal(outcome.error);
    await update((current) => {
      // A value replaced or deleted during the check keeps its own status.
      const index = current.findIndex(
        (candidate) => candidate.id === id && candidate.value === secret.value,
      );
      if (index < 0) return current;
      const next = current.slice();
      next[index] = {
        ...current[index],
        status: outcome.status,
        checkedAt: Date.now(),
        // A rejected token keeps the expiry it had, so an expired one still reads as expired.
        expiresAt:
          outcome.expiresAt ??
          (outcome.status === 'invalid' ? current[index].expiresAt : undefined),
      };
      return next;
    });
  }

  function checkInBackground(id) {
    check({ id }).catch((error) => {
      // A service that could not answer leaves the status as it was.
      if (!(error instanceof SecretsRefusal)) logUnexpected(error);
    });
  }

  function available() {
    const problem = keychainProblem(safeStorage);
    return problem ? { ok: false, error: problem } : { ok: true };
  }

  return {
    handleSidecarMessage,
    submit,
    useSaved,
    decline,
    approve,
    signIn,
    useSavedLogin,
    signedIn,
    list,
    add,
    replace,
    rename,
    disconnect,
    remove,
    check,
    available,
    askFromApp,
    valueFor,
    clients,
    startConnections: connections.start,
  };
}

// What may leave main about a secret: everything but its value.
function summary(secret) {
  const expired = secret.expiresAt !== undefined && secret.expiresAt < Date.now();
  return {
    id: secret.id,
    name: secret.name,
    label: secret.label,
    service: secret.service,
    status: expired ? 'expired' : secret.status,
    createdAt: secret.createdAt,
    lastUsedAt: secret.lastUsedAt,
    checkedAt: secret.checkedAt,
    expiresAt: secret.expiresAt,
    usedWith: (secret.connections ?? []).map(({ origin }) => origin),
  };
}

module.exports = { createAgentSecrets, SecretsRefusal, failureMessage };
