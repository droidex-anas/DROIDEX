const { openSimulatorApp } = require('./simulatorApp.cjs');
const { createSimulatorDevices } = require('./simulatorDevices.cjs');
const { createSimulatorEngine } = require('./simulatorEngine.cjs');
const { noteFrom, stillThere } = require('./simulatorNotes.cjs');
const { playTouch } = require('./simulatorTouch.cjs');

const RECONNECTS = 3;
// An engine that ran for longer than this did not fail to reconnect.
const STEADY_MS = 10_000;
const IDLE_MS = 30_000;
// A simulator runs a whole phone's processes, which slow the Mac down for as long as it is
// on. One that sleeps takes only memory, so unless that is short it stays for longer:
// starting it again loses its place, and is the most work it ever makes for the Mac.
const UNUSED_MS = 10 * 60_000;
const ASLEEP_MS = 60 * 60_000;
const STRAY_MINUTES = 30;
const MOST_NOTES = 5;

/**
 * Which chat has which simulator, and what it looks like to the user. A chat's
 * link lasts from attaching a device to detaching it, and is the generation that
 * late results are checked against. Its engine comes and goes: one runs only
 * while the screen is watched or a call needs it. After that the device sleeps:
 * its apps stand still where they are until it is used again. While the chat's agent
 * works, which can use it from a shell as well, it sleeps later and is not shut down.
 */
function createSimulators({
  onChange,
  devices = createSimulatorDevices(),
  createEngine = createSimulatorEngine,
}) {
  let agents = {}; // by chat: 'working', or 'waiting' for the user's answer
  const isWorking = (appSessionId) => agents[appSessionId] === 'working';
  const chats = new Map();
  // What is on and chats have used, by udid, with whether this run of DROIDEX started
  // it. All of it is shut down once no chat has it or uses it, but what somebody else
  // started, or has restarted since, stays on while they use it.
  const ours = new Map();
  const boots = new Set(); // under way
  const shutdowns = new Set(); // under way
  let shutdownsBegun = 0;
  const bootedAlone = new Map(); // udid -> the timer of a device that no chat has taken yet
  const bootingAlone = new Map(); // udid -> its start, which that timer follows, so nothing else shuts it down
  const watches = new Map(); // udid -> stops watching it
  const lastEngines = new Map(); // udid -> resolves once its last engine has let go of it and its apps are awake
  let isClosing = false;

  function chatOf(appSessionId) {
    let chat = chats.get(appSessionId);
    if (!chat) {
      chat = { appSessionId, agentOpened: 0, isShown: false, choices: 0 };
      chats.set(appSessionId, chat);
    }
    return chat;
  }

  function state(appSessionId) {
    const { link, agentOpened, lastRun } = chatOf(appSessionId);
    if (!link) return { appSessionId, phase: 'none', input: 'ok', agentOpened };
    const { device, phase, screen, input, run, notes } = link;
    return {
      appSessionId,
      device,
      phase,
      ...(screen ? { screen } : {}),
      input,
      ...(run ? { run } : {}),
      ...(phase === 'off' && lastRun?.udid === device.udid ? { reopens: lastRun.app } : {}),
      ...(notes.length > 0
        ? { notes: notes.map(({ id, text, box, element }) => ({ id, text, box, element })) }
        : {}),
      agentOpened,
    };
  }

  const isCurrent = (link) => link.chat.link === link;
  const linkOf = (udid) => [...chats.values()].find(({ link }) => link?.device.udid === udid)?.link;

  function lost(link) {
    const { name } = link.device;
    if (link.phase === 'off') return new Error(`${name} is off. Attach it again to start it.`);
    if (link.phase === 'lost')
      return new Error(`${name} shows no picture. Shut it down and attach it again.`);
    return new Error(`The connection to ${name} was lost.`);
  }

  const inUse = (link) =>
    Object.assign(new Error(`${link.device.name} is in use in another chat.`), {
      code: 'in-use',
      chat: link.chat.appSessionId,
    });

  function update(link, changes) {
    Object.assign(link, changes);
    onChange(state(link.chat.appSessionId));
  }

  function requireLink(appSessionId) {
    const { link } = chatOf(appSessionId);
    if (!link) throw new Error('No simulator is attached to this chat.');
    return link;
  }

  // One that is shutting down can neither be used nor started before that is done.
  async function listDevices() {
    await Promise.all(shutdowns);
    return devices.list();
  }

  async function findDevice(udid) {
    const device = (await listDevices()).find((found) => found.udid === udid);
    if (!device) throw new Error('That simulator no longer exists.');
    return device;
  }

  function stopIdle(link) {
    clearTimeout(link.idle);
    link.idle = undefined;
  }

  function restSoon(link) {
    stopIdle(link);
    link.idle = setTimeout(rest, IDLE_MS, link).unref();
  }

  function stopEngine(link) {
    const { engine } = link;
    stopIdle(link);
    link.engine = undefined;
    link.connection = undefined;
    link.engineStopped = Promise.all([link.engineStopped, engine?.stop()]);
    return link.engineStopped;
  }

  // Whoever asks while it is starting waits for the same engine.
  function connect(link) {
    link.connection ??= startEngine(link);
    return link.connection;
  }

  async function startEngine(link) {
    const isOurs = (engine) => isCurrent(link) && link.engine === engine;
    for (;;) {
      let readyAt;
      const engine = createEngine({
        udid: link.device.udid,
        onScreen: (screen) => isOurs(engine) && screenChanged(link, screen),
        onInput: (input) => isOurs(engine) && update(link, { input }),
        onExit: () => {
          if (readyAt === undefined || !isOurs(engine)) return;
          link.engine = undefined;
          link.connection = undefined;
          // Nobody is watching, and whoever comes next starts another.
          if (link.uses === 0) return;
          if (performance.now() - readyAt > STEADY_MS) link.failures = 0;
          if (!fail(link)) connect(link).catch(() => {});
        },
      });
      link.engine = engine;
      try {
        await engine.ready;
      } catch (error) {
        if (!isOurs(engine) || fail(link)) throw error;
        continue;
      }
      if (!isOurs(engine)) throw lost(link);
      readyAt = performance.now();
      update(link, { phase: 'live' });
      return engine;
    }
  }

  function screenChanged(link, screen) {
    const hasTurned = link.screen && link.screen.turn !== screen.turn;
    // What the notes are on has moved.
    update(link, { screen, ...(hasTurned ? { notes: [] } : {}) });
  }

  // Counts an engine that ended by itself, and says whether to give up.
  function fail(link) {
    link.failures += 1;
    const isLost = link.failures > RECONNECTS;
    if (isLost) {
      stopEngine(link);
      if (link.uses === 0) restSoon(link);
    }
    update(link, { phase: isLost ? 'lost' : 'reconnecting' });
    return isLost;
  }

  /** Keeps the device awake for `work`, and for a while after. */
  async function whileAwake(link, work) {
    stopIdle(link);
    link.uses += 1;
    try {
      await wakeUp(link);
      await link.started;
      return await work();
    } finally {
      link.uses -= 1;
      if (link.uses === 0) restSoon(link);
    }
  }

  /** Runs `work` on the link's engine. */
  function use(link, work) {
    return whileAwake(link, async () => {
      await link.engineStopped;
      if (!isCurrent(link) || link.phase === 'lost' || link.phase === 'off') throw lost(link);
      const engine = await connect(link);
      const result = await work(engine);
      if (link.engine !== engine) throw lost(link);
      return result;
    });
  }

  function rest(link) {
    void stopEngine(link);
    // What its agent runs in a shell may go on using it.
    if (isCurrent(link) && isWorking(link.chat.appSessionId))
      link.idle = setTimeout(leave, UNUSED_MS, link).unref();
    else leave(link);
  }

  function leave(link) {
    const isOn = isCurrent(link) && link.phase !== 'off';
    // Another DROIDEX does not shut it down during the agent's turn either.
    if (!isOn || !isWorking(link.chat.appSessionId)) letGo(link);
    if (!isOn) return;
    endLater(link, UNUSED_MS);
    fallAsleep(link).catch((error) => {
      console.error('[simulator] An unused simulator did not go to sleep:', error);
    });
  }

  async function fallAsleep(link) {
    const { idle, device } = link;
    if (await isUsedElsewhere(device.udid)) return;
    if (await devices.isHeldElsewhere(device.udid)) return;
    const isMemoryShort = await devices.isMemoryShort();
    // It has been used or let go of meanwhile.
    if (link.idle !== idle) return;
    link.sleeping = devices.sleep(device.udid);
    stopIdle(link);
    endLater(link, isMemoryShort ? UNUSED_MS : ASLEEP_MS);
    await link.sleeping;
  }

  function letGo(link) {
    link.letGo?.();
    link.letGo = undefined;
  }

  function wakeUp(link) {
    if (!link.letGo) {
      link.letGo = devices.hold(link.device.udid);
      // Another DROIDEX can have put it to sleep, or have ended while it slept.
      link.sleeping ??= Promise.resolve();
    }
    if (link.sleeping) {
      const { udid } = link.device;
      const awake = link.sleeping.catch(() => {}).then(() => devices.wake(udid));
      link.awake = awake;
      link.sleeping = undefined;
      awake.catch((error) => {
        console.error('[simulator] It did not wake up:', error);
        // The next use tries again, unless it has restarted since.
        if (link.awake === awake) link.sleeping ??= Promise.resolve();
      });
    }
    return link.awake;
  }

  function endLater(link, ms) {
    link.idle = setTimeout(() => {
      stopIdle(link);
      const { udid } = link.device;
      if (isNeeded(udid)) leave(link);
      else void shutDownUnused(udid);
    }, ms).unref();
  }

  /** Whether a device that was left unused is needed after all. */
  function isNeeded(udid) {
    if (bootingAlone.has(udid)) return true;
    const link = linkOf(udid);
    if (!link || link.phase === 'off') return false;
    const isUsed = link.uses > 0 || link.idle || link.run?.state === 'building';
    return isUsed || isWorking(link.chat.appSessionId);
  }

  /** Wakes a device, which sleeps again once nothing needs it. */
  function keepAwake(link) {
    void wakeUp(link);
    rest(link);
  }

  function setAgents(now) {
    const before = agents;
    agents = now;
    for (const chat of chats.values()) {
      const { link, appSessionId } = chat;
      const was = before[appSessionId];
      // The user may just have allowed a command for it.
      if (was === 'waiting' && isWorking(appSessionId) && chat.hasCommand)
        usedFromShell(appSessionId);
      if (!now[appSessionId]) chat.hasCommand = false;
      if (was === 'working' && !isWorking(appSessionId) && link?.uses === 0) restSoon(link);
    }
  }

  /** For when a chat's agent starts a command that may use its simulator. */
  function usedFromShell(appSessionId) {
    const chat = chatOf(appSessionId);
    chat.hasCommand = true; // in this turn
    if (chat.link) whileAwake(chat.link, () => {}).catch(() => {});
  }

  /** For when an app was opened on the Mac: in Xcode's, a sleeping device would seem to hang. */
  async function appOpened() {
    const sleeping = () => [...chats.values()].flatMap(({ link }) => (link?.sleeping ? link : []));
    if (sleeping().length > 0 && (await devices.areOpenInXcode())) sleeping().forEach(keepAwake);
  }

  /** Shuts down what a chat has let go of, unless another has it by then. */
  function shutDownLeft({ device: { udid }, started, engineStopped }) {
    void Promise.allSettled([started, engineStopped]).then(() => {
      if (!linkOf(udid)) void shutDownUnused(udid);
    });
  }

  async function shutDownUnused(udid) {
    if (!ours.has(udid) || bootingAlone.has(udid)) return;
    try {
      await turnOff(udid, { isUnused: true });
    } catch (error) {
      console.error('[simulator] An unused simulator was not shut down:', error);
    }
    // It is still on, and is looked at again later.
    if (!ours.has(udid)) return;
    const link = linkOf(udid);
    if (!link) keepForNow(udid);
    else if (link.uses === 0) keepAwake(link);
  }

  /** Shuts down what a shell or another tool has left on and no chat has used. */
  async function shutDownStrays() {
    for (const udid of await devices.leftOn(STRAY_MINUTES))
      if (!ours.has(udid) && !linkOf(udid)) await turnOff(udid, { isUnused: true });
  }

  /** Turns a device on if it is off, and waits until it has finished starting. */
  async function start(udid) {
    if (isClosing) throw new Error('DROIDEX is quitting.');
    // It would take this for somebody else's restart.
    stopWatching(udid);
    const booting = devices.boot(udid).then((wasOff) => {
      if (wasOff) ours.set(udid, true);
    });
    const settled = booting.catch(() => {});
    boots.add(settled);
    try {
      await booting;
    } finally {
      boots.delete(settled);
    }
    await devices.finishStarting(udid);
  }

  /** Follows a device for as long as a chat has it or DROIDEX is to shut it down. */
  function watch(udid) {
    if (watches.has(udid)) return;
    const stop = devices.watch(udid, (device, hasRestarted) => {
      if (!device || device.state === 'off') ours.delete(udid);
      else if (hasRestarted) ours.set(udid, false);
      const link = linkOf(udid);
      if (link) deviceChanged(link, device, hasRestarted);
      else stopWatchingUnused(udid);
    });
    watches.set(udid, stop);
  }

  function stopWatching(udid) {
    watches.get(udid)?.();
    watches.delete(udid);
  }

  function stopWatchingUnused(udid) {
    if (!linkOf(udid) && !ours.has(udid)) stopWatching(udid);
  }

  function startDevice(link, before) {
    const { udid, state: found } = link.device;
    if (found !== 'off' && !ours.has(udid)) ours.set(udid, false);
    update(link, { phase: found === 'on' ? 'connecting' : 'starting' });
    link.started = (async () => {
      await before;
      // It may have been let go of or turned off by now.
      if (!isCurrent(link) || link.phase !== 'starting') return;
      await start(udid);
      // Let go of while it was starting, it is still to be shut down.
      if (!linkOf(udid)) watch(udid);
      if (!isCurrent(link) || link.phase !== 'starting') throw lost(link);
      update(link, { device: { ...link.device, state: 'on' }, phase: 'connecting' });
    })();
    link.started.catch(() => {
      if (!isCurrent(link) || link.phase !== 'starting') return;
      turnedOff(link);
      // It can be on without ever having finished starting.
      void shutDownUnused(udid);
    });
  }

  function turnedOff(link) {
    void stopEngine(link);
    letGo(link);
    appsClosed(link);
    update(link, { device: { ...link.device, state: 'off' }, phase: 'off', screen: undefined });
  }

  function forgetApp(link) {
    link.app?.close();
    link.app = undefined;
  }

  function appsClosed(link) {
    forgetApp(link);
    link.sleeping = undefined;
    link.awake = undefined;
    link.lastRead = undefined;
    link.notes = [];
    if (link.run?.state === 'running') link.run = undefined;
  }

  function deviceChanged(link, device, hasRestarted) {
    if (!device) {
      void detach(link.chat.appSessionId);
      return;
    }
    if (device.state === 'off') {
      if (link.phase !== 'off') turnedOff(link);
      return;
    }
    // The picture stays dead on an engine from before a restart.
    if (!hasRestarted && link.phase !== 'off') return;
    link.device = { ...device, state: 'starting' };
    link.failures = 0;
    appsClosed(link);
    startDevice(link, stopEngine(link));
    show(link);
  }

  // Connects to the device, and only then follows it, as it settles until then.
  function show(link) {
    link.shown = use(link, () => {}).finally(() => {
      // One whose picture was lost is still on, and can be restarted elsewhere.
      if (isCurrent(link) && link.phase !== 'off') watch(link.device.udid);
    });
    // The chat's state tells of a failure too.
    link.shown.catch(() => {});
  }

  function openLink(chat, device) {
    const link = {
      chat,
      device,
      input: 'ok',
      failures: 0,
      uses: 0,
      notes: [],
      closing: new AbortController(),
    };
    if (device.state === 'off' && chat.lastRun?.udid === device.udid) link.reopens = chat.lastRun;
    chat.link = link;
    chat.lastUdid = device.udid;
    // The next engine waits for the one before it to let go of the device.
    link.engineStopped = lastEngines.get(device.udid);
    startDevice(link, link.engineStopped);
    return link;
  }

  function closeLink(link) {
    const { udid } = link.device;
    link.chat.link = undefined;
    link.closing.abort();
    stopWatchingUnused(udid);
    forgetApp(link);
    link.engineStopped = Promise.all([stopEngine(link), wakeUp(link)?.catch(() => {})]);
    letGo(link);
    lastEngines.set(udid, link.engineStopped);
    return link.engineStopped;
  }

  /**
   * Links a chat to a device, its usual one unless `udid` names another, and starts
   * whatever is needed to show it, without waiting for that. `takeOverFrom` is the
   * chat it may be taken from. No link comes back once the chat has chosen again.
   */
  async function open(appSessionId, udid, { takeOverFrom, byAgent = false } = {}) {
    const chat = chatOf(appSessionId);
    const choice = (chat.choices += 1);
    let device;
    let begun;
    // What was found on can be shutting down by now.
    do {
      begun = shutdownsBegun;
      device = udid ? await findDevice(udid) : await usualDevice(chat, byAgent);
      if (chat.choices !== choice) return undefined;
    } while (shutdownsBegun !== begun);
    if (isClosing) throw new Error('DROIDEX is quitting.');
    const holder = linkOf(device.udid);
    if (
      holder &&
      holder.chat !== chat &&
      holder.chat.appSessionId !== (udid ? takeOverFrom : device.usedBy)
    )
      throw inUse(holder);
    if (byAgent) chat.agentOpened += 1;
    let { link } = chat;
    if (link && link === holder && link.phase !== 'off' && link.phase !== 'lost') {
      if (byAgent) update(link, {});
    } else {
      const before = chat.link;
      for (const old of new Set([before, holder])) if (old) void closeLink(old);
      if (holder && holder.chat !== chat) onChange(state(holder.chat.appSessionId));
      link = openLink(chat, device);
      if (before) shutDownLeft(before);
    }
    show(link);
    return link;
  }

  async function attach(appSessionId, udid, options) {
    const link = await open(appSessionId, udid, options);
    try {
      await link?.shown;
      await goBack(link);
    } catch (error) {
      // Another choice made in the meantime is what counts now.
      if (isCurrent(link)) throw error;
    }
    return state(appSessionId);
  }

  /** Opens the app again that ran on the device before it was shut down. */
  async function goBack(link) {
    if (!link?.reopens || !isCurrent(link)) return;
    const { app, project } = link.reopens;
    link.reopens = undefined;
    link.reopening = new AbortController();
    const signal = AbortSignal.any([link.closing.signal, link.reopening.signal]);
    try {
      const traced = await openApp(link, app, { ...project, signal });
      update(link, { run: { state: 'running', app, traced } });
    } catch (error) {
      if (signal.aborted) return;
      // The simulator itself is there to be used.
      console.error('[simulator] %s was not opened again: %s', app.name, error.message);
    }
  }

  /**
   * The chat's own device, its last one, or else an iPhone. A running one comes
   * first. An agent gets even another chat's that is done with it, as each more slows
   * the Mac down.
   */
  async function usualDevice(chat, byAgent) {
    if (chat.link) return findDevice(chat.link.device.udid);
    const isDone = ({ link, isShown, appSessionId }) =>
      byAgent && !agents[appSessionId] && !isShown && link.run?.state !== 'building';
    const rank = ({ state, usedBy }) => (state === 'on' ? 0 : 2) + (usedBy ? 1 : 0);
    const usable = (await list())
      .filter(({ usedBy }) => !usedBy || isDone(chatOf(usedBy)))
      .toSorted((a, b) => rank(a) - rank(b));
    const device =
      usable.find(({ udid }) => udid === chat.lastUdid) ??
      usable.find(({ family }) => family === 'iphone') ??
      usable[0];
    if (!device) throw new Error('No simulator is free.');
    return device;
  }

  /**
   * The simulator a chat's app is to run on, which can still be starting while
   * the app is built. `signal` aborts once the chat has let go of it.
   */
  async function openForRun(appSessionId, options) {
    const link = await open(appSessionId, undefined, options);
    if (!link) throw new Error('The chat has let go of its simulator.');
    if (link.notes.length > 0) update(link, { notes: [] });
    // It gets the new one instead.
    link.reopens = undefined;
    link.reopening?.abort();
    return {
      udid: link.device.udid,
      signal: link.closing.signal,
      setRun(run) {
        if (isCurrent(link)) update(link, { run });
      },
      install: (appPath) => onDevice(link, (udid) => devices.install(udid, appPath)),
      open: (app, project) => openApp(link, app, project),
    };
  }

  /** Opens an installed app, and says whether it can tell exactly where its views come from. */
  async function openApp(link, app, { folder, code, signal }) {
    forgetApp(link);
    const opened = await openSimulatorApp({
      launch: (env) =>
        onDevice(
          link,
          (udid) => devices.launch(udid, app.bundleId, env),
          () => signal.throwIfAborted(),
        ),
      folder,
      code,
      signal,
    });
    if (signal.aborted || !isCurrent(link) || link.phase === 'off') {
      opened.close();
      throw lost(link);
    }
    link.app = { ...opened, bundleId: app.bundleId };
    link.chat.lastRun = { udid: link.device.udid, app, project: { folder, code } };
    return opened.isTraced;
  }

  /** Runs `work` on a device that is on, which needs no engine. */
  function onDevice(link, work, checkWanted = () => {}) {
    return whileAwake(link, () => {
      if (!isCurrent(link) || link.phase === 'off') throw lost(link);
      checkWanted();
      return work(link.device.udid);
    });
  }

  async function detach(appSessionId) {
    const chat = chatOf(appSessionId);
    chat.choices += 1;
    const { link } = chat;
    if (!link) return;
    const closed = closeLink(link);
    shutDownLeft(link);
    onChange(state(appSessionId));
    await closed;
  }

  async function list() {
    return (await listDevices()).map((device) => {
      const link = linkOf(device.udid);
      if (!link) return device;
      return { ...device, usedBy: link.chat.appSessionId, isAsleep: Boolean(link.sleeping) };
    });
  }

  async function shutDown(udid) {
    await findDevice(udid);
    await turnOff(udid);
  }

  // Somebody else can have started it, and an agent that works opens apps from its shell.
  const isUsedElsewhere = async (udid) =>
    (await devices.areOpenInXcode()) ||
    ((!ours.get(udid) || isWorking(linkOf(udid)?.chat.appSessionId)) &&
      (await devices.hasNewApp(udid)));

  async function turnOff(udid, { isUnused = false } = {}) {
    let isKept = false;
    // A start that is under way would turn it on again.
    const shuttingDown = Promise.all(boots).then(async () => {
      isKept =
        isUnused &&
        ((!ours.get(udid) && (await isUsedElsewhere(udid))) ||
          (await devices.isHeldElsewhere(udid)) ||
          isNeeded(udid));
      if (!isKept) await devices.shutDown(udid);
    });
    const settled = shuttingDown.catch(() => {});
    shutdowns.add(settled);
    shutdownsBegun += 1;
    try {
      await shuttingDown;
    } finally {
      shutdowns.delete(settled);
    }
    if (isKept) return;
    ours.delete(udid);
    const link = linkOf(udid);
    if (link && link.phase !== 'off') turnedOff(link);
  }

  /** Shuts the chat's device down and starts it again, unless the chat chooses again meanwhile. */
  async function restart(appSessionId, udid) {
    const link = requireLink(appSessionId);
    if (link.device.udid !== udid) return;
    const { chat } = link;
    const choice = chat.choices;
    await turnOff(udid);
    if (isCurrent(link) && chat.choices === choice) await attach(appSessionId, udid);
  }

  /** Starts a device without showing it. */
  async function boot(appSessionId, udid) {
    let begun;
    // What was found on can be shutting down by now.
    do {
      begun = shutdownsBegun;
      await findDevice(udid);
    } while (shutdownsBegun !== begun);
    const holder = linkOf(udid);
    if (holder && holder.chat.appSessionId !== appSessionId) throw inUse(holder);
    if (!bootingAlone.has(udid)) bootingAlone.set(udid, startAlone(udid));
    await bootingAlone.get(udid);
  }

  async function startAlone(udid) {
    try {
      await start(udid);
    } finally {
      bootingAlone.delete(udid);
      // It can be on without ever having finished starting.
      if (ours.has(udid) || linkOf(udid)) keepForNow(udid);
    }
  }

  /** Shuts down a device that no chat takes for a while. */
  function keepForNow(udid) {
    watch(udid);
    clearTimeout(bootedAlone.get(udid));
    const timer = setTimeout(() => {
      bootedAlone.delete(udid);
      if (!linkOf(udid)) void shutDownUnused(udid);
    }, UNUSED_MS).unref();
    bootedAlone.set(udid, timer);
  }

  /** Restarts the device's touch service, which closes its open apps. */
  async function restoreInput(appSessionId) {
    const link = requireLink(appSessionId);
    await use(link, (engine) => engine.restoreInput());
    appsClosed(link);
    update(link, {});
  }

  /** With `settled`, once the screen has stopped changing. */
  async function read(appSessionId, { settled = false } = {}) {
    const link = requireLink(appSessionId);
    link.lastRead = await look(link, { settled });
    return link.lastRead;
  }

  /** Reads the screen for DROIDEX itself: the refs of the agent's last read stay good. */
  async function look(link, { settled = false } = {}) {
    const elements = await use(link, async (engine) => {
      const { app } = link;
      const found = await engine.elements({ settled });
      const { screen } = link;
      // Another app has been opened since, which these are not of.
      if (!app || !screen || link.app !== app) return found;
      const places = await app.sourcesOf(found, screen, () => isInFront(engine, app));
      if (link.app !== app) return found;
      return found.map((element, index) => {
        const { source } = places[index];
        return source ? { ...element, source } : element;
      });
    });
    link.elements = elements;
    keepNotes(link, elements);
    return elements;
  }

  const isInFront = async (engine, { bundleId }) => (await engine.appInFront()) === bundleId;

  /** Where an element, or else what is in the middle of a box, comes from in the user's code. */
  async function sourceOf(appSessionId, marked) {
    const link = requireLink(appSessionId);
    return use(link, async (engine) => {
      const { app, screen, elements = [] } = link;
      const found =
        app &&
        screen &&
        (await app.sourceOf(marked, elements, screen, () => isInFront(engine, app)));
      return found && link.app === app ? found : { candidates: [] };
    });
  }

  function keepNotes(link, elements) {
    if (link.notes.length === 0 || !link.screen) return;
    const notes = stillThere(link.notes, elements, link.screen);
    if (JSON.stringify(notes) !== JSON.stringify(link.notes)) update(link, { notes });
  }

  /** Looks again at what the notes are on, once an input has had its effect. */
  async function checkNotes(link) {
    if (link.isCheckingNotes || link.notes.length === 0) return;
    link.isCheckingNotes = true;
    try {
      await look(link, { settled: true });
    } catch {
      // The chat's state tells of a lost connection, and the next input looks again.
    } finally {
      link.isCheckingNotes = false;
    }
  }

  /** Puts an agent's note on an element of the last read or an area, in points. */
  function pointOut(appSessionId, { ref, area, text }) {
    const link = requireLink(appSessionId);
    if (link.phase !== 'live' || !link.screen) throw new Error('The simulator is not showing yet.');
    const note = noteFrom({ ref, area, text }, link);
    update(link, { notes: [...link.notes, note].slice(-MOST_NOTES) });
    return note;
  }

  function dismissNote(appSessionId, id) {
    const { link } = chatOf(appSessionId);
    if (link?.notes.some((note) => note.id === id))
      update(link, { notes: link.notes.filter((note) => note.id !== id) });
  }

  async function input(appSessionId, event) {
    const link = requireLink(appSessionId);
    await use(link, (engine) => engine.input(event));
    const hasEnded = event.type !== 'touch' || event.phase === 'end';
    if (hasEnded) void checkNotes(link);
  }

  /** A tap, or a drag when it goes `to` somewhere, from an element of the last read or a point. */
  async function touch(appSessionId, gesture, checkWanted) {
    const link = requireLink(appSessionId);
    await use(link, (engine) => {
      checkWanted();
      return playTouch(engine, link, gesture);
    });
    void checkNotes(link);
  }

  /** The app in front, or none on the home screen. */
  async function appInFront(appSessionId) {
    const link = requireLink(appSessionId);
    const bundleId = await use(link, (engine) => engine.appInFront());
    return bundleId ? devices.installedApp(link.device.udid, bundleId) : undefined;
  }

  /** Sends the screen to a pane until either side closes the port. */
  async function stream(appSessionId, port) {
    try {
      await use(requireLink(appSessionId), (engine) => engine.stream(port));
    } finally {
      port.close();
    }
  }

  const call = (appSessionId, work) => use(requireLink(appSessionId), work);

  return {
    support: devices.support,
    choices: devices.choices,
    bodies: devices.bodies,
    add: devices.add,
    list,
    shutDown,
    restart,
    state,
    /** The same for as long as the chat keeps its device, and never again after that. */
    attachment: (appSessionId) => chatOf(appSessionId).link,
    attach,
    attachForAgent: (appSessionId, udid) => attach(appSessionId, udid, { byAgent: true }),
    openForRun,
    setAgents,
    usedFromShell,
    appOpened,
    shutDownStrays,
    boot,
    detach,
    stream,
    input,
    pointOut,
    dismissNote,
    /** Several inputs for one device: what is left is dropped if the chat takes another. */
    async inputs(appSessionId, events, checkWanted) {
      const link = requireLink(appSessionId);
      await use(link, async (engine) => {
        for (const event of events) {
          checkWanted();
          await engine.input(event);
        }
      });
      void checkNotes(link);
    },
    touch,
    restoreInput,
    appInFront,
    read,
    look: async (appSessionId) => look(requireLink(appSessionId)),
    sourceOf,
    screenshot: (appSessionId) =>
      call(appSessionId, async (engine) => {
        const { data, width, height } = await engine.screenshot();
        return {
          data: Buffer.from(data).toString('base64'),
          mimeType: 'image/jpeg',
          width,
          height,
        };
      }),
    setAppearance: async (appSessionId, appearance, checkWanted) =>
      onDevice(
        requireLink(appSessionId),
        (udid) => devices.setAppearance(udid, appearance),
        checkWanted,
      ),
    setTextSize: async (appSessionId, size, checkWanted) =>
      onDevice(requireLink(appSessionId), (udid) => devices.setTextSize(udid, size), checkWanted),
    openUrl: async (appSessionId, url, checkWanted) =>
      onDevice(requireLink(appSessionId), (udid) => devices.openUrl(udid, url), checkWanted),
    setShown(appSessionId, isShown) {
      chatOf(appSessionId).isShown = isShown;
    },
    /** Whether the user is looking at the chat's simulator. */
    isShown: (appSessionId) => chatOf(appSessionId).isShown,
    /** For when the window that showed them is gone. */
    hideAll() {
      for (const chat of chats.values()) chat.isShown = false;
    },
    /** For quitting. Nothing starts from here on. */
    async closeAll() {
      isClosing = true;
      const closed = [...chats.values()].flatMap(({ link }) => (link ? closeLink(link) : []));
      // Asked at once, because DROIDEX may not wait.
      const stopOurs = () => {
        const left = [...ours];
        ours.clear();
        return Promise.all(
          left.map(async ([udid, isStartedHere]) => {
            stopWatchingUnused(udid);
            const isKept =
              (await devices.isHeldElsewhere(udid)) ||
              (!isStartedHere && (await devices.areOpenInXcode()));
            if (!isKept) await devices.shutDown(udid);
          }),
        );
      };
      await Promise.all([...closed, stopOurs(), Promise.all(boots).then(stopOurs)]);
    },
  };
}

module.exports = { createSimulators };
