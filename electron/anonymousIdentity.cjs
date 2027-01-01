const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { writeJsonFile } = require('./preferenceFile.cjs');

// The two random IDs that leave this PC: the user ID, which a user's linked PCs
// share, and the PC ID. Neither is derived from hardware, account, username or
// network identity, and neither gives access to anything.
//
// The file and its `installationId` keep the names older versions saved, so an
// installation that was already counted keeps its ID as its user ID.

const FILENAME = 'usage-analytics.json';
const LINK_FILENAME = 'user-link.json';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Files an earlier run leaves in userData. Seeing one means someone who already
// used DROIDEX updated into a build that counts, not a new installation.
const EXISTING_INSTALL_MARKERS = ['diagnostics.json', 'onboarding.json', 'chats'];

function createAnonymousIdentity({
  app,
  logError,
  fs: fileSystem = fs,
  exists = existsSync,
  now = () => new Date(),
}) {
  const userDataFile = (name) => path.join(app.getPath('userData'), name);
  let hadEarlierRun = false;
  let linkedPcCount = 0;
  // The stored record: undefined until read, null when there is none.
  let record;
  // How the user ID is shared, which linkedUser.cjs decides: null on a PC of its own.
  let sharing;
  let work = Promise.resolve();

  function inTurn(task) {
    const done = work.then(task);
    work = done.catch(() => undefined);
    return done;
  }

  /** Call before this run writes anything to userData. */
  function notePriorInstall() {
    hadEarlierRun = EXISTING_INSTALL_MARKERS.some((marker) => exists(userDataFile(marker)));
  }

  async function remove(file) {
    await fileSystem.unlink(file).catch((error) => {
      if (error?.code !== 'ENOENT') throw error;
    });
  }

  /**
   * Crashpad puts a random ID of its own, kept in this file, in every native crash
   * dump. Without the file dumps carry zeros, and the next start makes a new ID.
   */
  const removeCrashpadId = () => remove(path.join(app.getPath('crashDumps'), 'settings.dat'));

  async function save(next) {
    await writeJsonFile(fileSystem, userDataFile(FILENAME), next);
    record = next;
    return next;
  }

  async function load() {
    if (record !== undefined) return record;
    let saved;
    try {
      saved = JSON.parse(await fileSystem.readFile(userDataFile(FILENAME), 'utf8'));
    } catch (error) {
      // Only a missing or malformed record counts as none. After any other failure
      // the IDs may still be there, and new ones must not replace them.
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    if (saved?.version !== 1 || !UUID_PATTERN.test(saved.installationId)) return (record = null);
    linkedPcCount = saved.linkedPcCount ?? linkedPcCount;
    return saved.pcId ? (record = saved) : save({ ...saved, pcId: crypto.randomUUID() });
  }

  async function loadLink() {
    if (sharing !== undefined) return sharing;
    try {
      sharing = JSON.parse(await fileSystem.readFile(userDataFile(LINK_FILENAME), 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      sharing = null;
    }
    return sharing;
  }

  const link = () => inTurn(loadLink);
  const saveLink = (next) =>
    inTurn(async () => {
      if (next) await writeJsonFile(fileSystem, userDataFile(LINK_FILENAME), next);
      else await remove(userDataFile(LINK_FILENAME));
      sharing = next;
    });

  /** Moves the record to another user ID: nothing was sent under it, and it starts now. */
  async function replaceUserId(before, changes) {
    await removeCrashpadId();
    await save({ ...before, createdAt: now().toISOString(), sent: undefined, ...changes });
  }

  function makeRecord(userId = crypto.randomUUID()) {
    return save({
      version: 1,
      installationId: userId,
      pcId: crypto.randomUUID(),
      linkedPcCount,
      origin: hadEarlierRun ? 'existing_install' : 'new_install',
      createdAt: now().toISOString(),
    });
  }

  /** The stored record, or null. Creates nothing. */
  const stored = () => inTurn(load);

  /**
   * The stored record, made on first use. Only for a sender that is turned on. Fails on
   * a worker, and on a linked computer until it has the user ID of the others.
   */
  const current = () =>
    inTurn(async () => {
      const shared = await loadLink();
      const saved = await load();
      if (!shared) return saved ?? makeRecord();
      if (shared.status === 'joined' && saved) return saved;
      throw new Error('This PC sends nothing until it has the user ID of its linked PCs.');
    });

  /** For linked computers, when none of them has a user ID yet. */
  const create = () => inTurn(() => makeRecord());

  /** Changes the stored record, if there is one. */
  const change = (edit) =>
    inTurn(async () => {
      const before = await load();
      if (!before) return;
      const next = edit(before);
      if (next !== before) await save(next);
    });

  /** Deletes the IDs and everything recorded under them. */
  const forget = () =>
    inTurn(async () => {
      await remove(userDataFile(FILENAME));
      record = null;
      // Someone who turns counting off and on again is not a new installation.
      hadEarlierRun = true;
      await removeCrashpadId();
    });

  /**
   * For the link: this PC joined the user of the PC that invited it, or the user made
   * a new ID on another PC. The PC ID then changes too, as in `renew`.
   */
  function takeUserId(userId, { isJoining }) {
    return inTurn(async () => {
      if (!UUID_PATTERN.test(userId)) throw new Error('The user ID from the other PC is invalid.');
      const before = await load();
      if (before?.installationId === userId) return;
      // The user was counted before, on the other PC.
      hadEarlierRun = true;
      if (before)
        await replaceUserId(before, {
          installationId: userId,
          origin: 'existing_install',
          ...(!isJoining && { pcId: crypto.randomUUID() }),
        });
      else await makeRecord(userId);
    });
  }

  /**
   * For Settings, and for the link when this PC leaves or is removed. Both IDs
   * change, because a PC ID that stayed would connect the old user to the new.
   */
  const renew = () =>
    inTurn(async () => {
      const before = await load();
      if (before)
        await replaceUserId(before, {
          installationId: crypto.randomUUID(),
          pcId: crypto.randomUUID(),
        });
    });

  /** For the link: how many other PCs this one is linked with. */
  const setLinkedPcCount = (count) =>
    inTurn(async () => {
      const before = await load();
      linkedPcCount = count;
      if (before && before.linkedPcCount !== count) await save({ ...before, linkedPcCount: count });
    });

  /**
   * Keeps the last content of each kind for Settings. Content under any other ID
   * is skipped, so an ID that was deleted or made for one report is never saved.
   * Never rejects: what it describes has already been sent.
   */
  async function recordSent(kind, userId, content) {
    try {
      const sent = { at: now().toISOString(), content };
      await change((before) =>
        before.installationId === userId
          ? { ...before, sent: { ...before.sent, [kind]: sent } }
          : before,
      );
    } catch (error) {
      logError('What was sent could not be recorded', error);
    }
  }

  return {
    notePriorInstall,
    stored,
    current,
    create,
    link,
    saveLink,
    change,
    forget,
    takeUserId,
    renew,
    setLinkedPcCount,
    recordSent,
  };
}

function registerAnonymousIdentityIpc({
  desktopIpc,
  identity,
  linkedUser,
  usageAnalytics,
  diagnostics,
}) {
  async function overview() {
    const [record, counting, automaticDiagnostics] = await Promise.all([
      identity.stored(),
      usageAnalytics.preference(),
      diagnostics.automaticDiagnosticsPreference(),
    ]);
    return {
      userId: record?.installationId ?? null,
      pcId: record?.pcId ?? null,
      linkedPcs: [],
      sent: {
        appActive: record?.sent?.appActive ?? null,
        appSession: record?.sent?.appSession ?? null,
        crash: record?.sent?.crash ?? null,
        feedback: record?.sent?.feedback ?? null,
      },
      usageAnalytics: counting,
      automaticDiagnostics,
    };
  }
  desktopIpc.handle('anonymous-identity-get', overview);
  desktopIpc.handle('anonymous-identity-renew', async () => {
    await linkedUser.changeHere('idRound', identity.renew);
    return overview();
  });
}

module.exports = { createAnonymousIdentity, registerAnonymousIdentityIpc };
