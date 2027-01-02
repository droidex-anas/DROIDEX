// One user ID and one counting switch for all computers a user linked. The engine
// says what this PC is linked with, and brings what the other computers have over the
// sealed link. Each change gets a later round, and the latest round wins everywhere.

const REQUEST = 'linkedUser.request';
const RESULT = 'linkedUser.result';
const CHANGED = 'linkedUser.changed';
const NEW_LINK = { idRound: 0, switchRound: 0 };

function createLinkedUser({ identity, usageAnalytics, diagnostics }) {
  let tellEngine = () => undefined;
  let work = Promise.resolve();

  function inTurn(task) {
    const done = work.then(task);
    work = done.catch(() => undefined);
    return done;
  }

  /** What this PC is linked with now. Saying it again changes nothing. */
  const follow = ({ status, linkedPcs }) =>
    inTurn(async () => {
      const link = await identity.link();
      if (status === 'left' || status === 'alone') {
        if (status === 'left' && link?.status === 'joined') await identity.renew();
        if (link) await identity.saveLink(null);
      } else if (link?.status !== status && !(link?.status === 'joining' && status === 'joined'))
        // A PC that joins stays so until `sync` has brought it the user ID.
        await identity.saveLink({ ...NEW_LINK, status });
      await identity.setLinkedPcCount(linkedPcs);
    });

  const isCounting = async () => (await usageAnalytics.preference()).enabled;
  const isSending = async () =>
    (await isCounting()) || (await diagnostics.automaticDiagnosticsPreference()).enabled;

  /** Takes what is later from another computer, if given, and returns what this one has. */
  const sync = (theirs) =>
    inTurn(async () => {
      if (theirs && (await take(theirs))) tellEngine({ type: CHANGED });
      const link = await identity.link();
      const { idRound, switchRound } = link ?? NEW_LINK;
      const own = link?.status === 'joined' ? await identity.stored() : null;
      const userId = own?.installationId ?? null;
      return { userId, idRound, switchRound, isCounting: await isCounting() };
    });

  async function take(theirs) {
    const link = await identity.link();
    // An answer that was on its way when this PC left changes nothing here.
    if (!link || link.status === 'worker') return false;
    const isJoining = link.status === 'joining';
    const next = { ...link, status: 'joined' };
    let hasChanged = false;

    const wasCounting = await isCounting();
    const isSwitchLater = theirs.switchRound > link.switchRound;
    if (isJoining && !wasCounting) {
      // Off stays off, and goes off on the others too.
      next.switchRound = theirs.switchRound + 1;
      hasChanged = true;
    } else if (isSwitchLater || (theirs.switchRound === link.switchRound && !theirs.isCounting)) {
      next.switchRound = theirs.switchRound;
      if (wasCounting !== theirs.isCounting) {
        await usageAnalytics.setEnabled(theirs.isCounting);
        hasChanged = true;
      }
    }

    const own = await identity.stored();
    const isIdLater =
      isJoining ||
      !own ||
      theirs.idRound > link.idRound ||
      (theirs.idRound === link.idRound && theirs.userId > own.installationId);
    if (theirs.userId && isIdLater) {
      next.idRound = theirs.idRound;
      if (theirs.userId !== own?.installationId && (await isSending())) {
        await identity.takeUserId(theirs.userId, { isJoining });
        hasChanged = true;
      }
    } else if (!theirs.userId && (isJoining || !own) && (await isSending())) {
      // The other one has no ID, so both use this one.
      if (!own) await identity.create();
      next.idRound = theirs.idRound + 1;
      hasChanged = true;
    }
    await identity.saveLink(next);
    return hasChanged;
  }

  /** For a change the user makes on this PC. The other computers follow it. */
  const changeHere = (round, change) =>
    inTurn(async () => {
      const link = await identity.link();
      const isJoined = link?.status === 'joined';
      // By time, so two old changes here don't beat one newer change on another computer.
      if (isJoined)
        await identity.saveLink({ ...link, [round]: Math.max(link[round] + 1, Date.now()) });
      const result = await change();
      if (isJoined) tellEngine({ type: CHANGED });
      return result;
    });

  /** Answers the engine over its private line, and returns whether the message was for this. */
  function answer(message, reply) {
    if (message?.type !== REQUEST) return false;
    tellEngine = reply;
    const { id, request } = message;
    const done = request.op === 'follow' ? follow(request.links) : sync(request.theirs);
    done.then(
      (user) => reply({ type: RESULT, id, result: { ok: true, user: user ?? null } }),
      (error) => reply({ type: RESULT, id, result: { ok: false, error: error.message } }),
    );
    return true;
  }

  return { answer, changeHere };
}

module.exports = { createLinkedUser };
