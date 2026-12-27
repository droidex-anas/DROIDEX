// The sidecar's requests for the simulator tools of a chat's agent, and for the
// picture that goes with the user's prompt.

const PICTURE_MS = 1500;
const LATE = 'The simulator did not get to it in time.';

function createSimulatorRequests({ simulators, builds }) {
  const turns = new Map(); // appSessionId -> the agent's last touch or typing there
  const stops = new Map(); // appSessionId -> how often the user has stopped its agent

  const actions = {
    support: async () => ({ support: await simulators().support() }),
    devices: async () => ({ devices: await simulators().list() }),
    attach: async ({ appSessionId, udid, working }) => {
      await simulators().attachForAgent(appSessionId, udid, working);
    },
    detach: async ({ appSessionId }) => {
      await simulators().detach(appSessionId);
    },
    boot: async ({ appSessionId, udid }) => {
      await simulators().boot(appSessionId, udid);
    },
    shutdown: async ({ appSessionId, udid }) => {
      if (simulators().state(appSessionId).device?.udid !== udid)
        throw new Error('Only the simulator attached to this chat can be shut down.');
      await simulators().shutDown(udid);
    },
    run: async ({ appSessionId, folder, scheme, appPath, working }) =>
      withScreen(
        appSessionId,
        await builds().run(appSessionId, { folder, scheme, appPath }, { byAgent: true, working }),
      ),
    // Without the screen: the build can be the user's own, which no agent was let see.
    wait: async ({ appSessionId }) => ({ run: await builds().wait(appSessionId) }),
    // Whatever the chat's agent asked for that has not begun yet does not begin.
    stop: async ({ appSessionId }) => {
      stops.set(appSessionId, (stops.get(appSessionId) ?? 0) + 1);
      builds().cancelByAgent(appSessionId);
    },
    read: ({ appSessionId }) => readScreen(appSessionId),
    screenshot: async ({ appSessionId }) => ({
      ...(await readScreen(appSessionId).catch(() => undefined)),
      picture: await simulators().screenshot(appSessionId),
    }),
    prompt_picture: ({ appSessionId }) => promptPicture(appSessionId),
    input: ({ appSessionId, steps, thenRead, checkWanted }) =>
      inTurn(appSessionId, thenRead, () => simulators().inputs(appSessionId, steps, checkWanted)),
    touch: ({ appSessionId, from, to, seconds, thenRead, checkWanted }) =>
      inTurn(appSessionId, thenRead, () =>
        simulators().touch(appSessionId, { from, to, seconds }, checkWanted),
      ),
    appearance: async ({ appSessionId, appearance, checkWanted }) => {
      await simulators().setAppearance(appSessionId, appearance, checkWanted);
    },
    text_size: async ({ appSessionId, size, checkWanted }) => {
      await simulators().setTextSize(appSessionId, size, checkWanted);
    },
    open_url: async ({ appSessionId, url, checkWanted }) => {
      await simulators().openUrl(appSessionId, url, checkWanted);
    },
    point_out: async ({ appSessionId, at, text }) => {
      simulators().pointOut(appSessionId, { ...at, text });
    },
  };

  /** Answers a request, and says whether the message was one. */
  function handle(message, reply, runEnded) {
    if (message?.type !== 'simulator.request') return false;
    void answer(message, runEnded).then((result) => {
      reply({ type: 'simulator.result', id: message.id, result });
    });
    return true;
  }

  async function answer({ appSessionId, request, expiresAt }, runEnded) {
    const stopped = stops.get(appSessionId);
    // Nothing starts once the sidecar no longer waits for it.
    const checkWanted = () => {
      if (stops.get(appSessionId) !== stopped) throw new Error('The user stopped this.');
      if (Date.now() >= expiresAt || runEnded()) throw new Error(LATE);
    };
    try {
      checkWanted();
      const found = await actions[request.action]({ ...request, appSessionId, checkWanted });
      return { ok: true, state: simulators().state(appSessionId), ...found };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  // Two of an agent's calls at once would mix one's touch with the other's.
  function inTurn(appSessionId, thenRead, work) {
    const isSame = sameAttachment(appSessionId);
    const turn = (turns.get(appSessionId) ?? Promise.resolve())
      .then(() => {
        if (!isSame()) throw new Error('The chat has let go of that simulator since.');
        return work();
      })
      .then(() => (thenRead && isSame() ? lookAtScreen(appSessionId) : undefined));
    turns.set(
      appSessionId,
      turn.catch(() => {}),
    );
    return turn;
  }

  async function readScreen(appSessionId) {
    const elements = await simulators().read(appSessionId, { settled: true });
    return { elements, app: await simulators().appInFront(appSessionId) };
  }

  /** Tells whether the chat still has the simulator it has now. */
  function sameAttachment(appSessionId) {
    const attachment = simulators().attachment(appSessionId);
    return () => simulators().attachment(appSessionId) === attachment;
  }

  // What was asked before this is done, whether or not the screen can be read now.
  // The chat may take another simulator in the meantime, which nothing is told of.
  async function lookAtScreen(appSessionId, { withPicture = false } = {}) {
    const isSame = sameAttachment(appSessionId);
    const read = await readScreen(appSessionId).catch(() => undefined);
    if (!isSame()) return undefined;
    // Words cost a model far less than a picture, which it can still ask for.
    if (!withPicture && read?.elements.length > 0) return read;
    const picture = await simulators()
      .screenshot(appSessionId)
      .catch(() => undefined);
    return isSame() ? { ...read, picture } : undefined;
  }

  async function withScreen(appSessionId, run) {
    if (run?.state !== 'running') return { run };
    return { run, ...(await lookAtScreen(appSessionId, { withPicture: true })) };
  }

  // The prompt does not wait for a picture that is slow to come.
  async function promptPicture(appSessionId) {
    if (!simulators().isShown(appSessionId) || simulators().state(appSessionId).phase !== 'live')
      return undefined;
    const taken = Promise.all([
      simulators().screenshot(appSessionId),
      simulators().appInFront(appSessionId),
    ]).then(([picture, app]) => ({ picture, app }));
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, PICTURE_MS);
    });
    try {
      return await Promise.race([taken, late]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  return { handle };
}

module.exports = { createSimulatorRequests };
