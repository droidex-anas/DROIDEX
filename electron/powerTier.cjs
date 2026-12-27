// Productive agent execution is not paused here; the tier only drops
// informational/UI maintenance work.

function createPowerTier(options = {}) {
  const powerMonitor = options.powerMonitor;
  const now = options.now || Date.now;
  const rssPressureBytes = Number(options.rssPressureBytes) || 0;
  let windowVisible = true;
  let onBattery = false;
  let pressureArmed = false;
  const listeners = new Set();
  const pressureListeners = new Set();

  function emit() {
    const tier = current();
    for (const listener of listeners) listener(tier);
  }

  function current() {
    if (windowVisible) return 'interactive';
    return onBattery ? 'low-power' : 'hidden';
  }

  function snapshot() {
    return { tier: current(), windowVisible, onBattery };
  }

  function setWindowVisible(visible) {
    const next = Boolean(visible);
    if (windowVisible === next) return;
    windowVisible = next;
    emit();
  }

  function setOnBattery(value) {
    const next = Boolean(value);
    if (onBattery === next) return;
    onBattery = next;
    emit();
  }

  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function onMemoryPressure(listener) {
    pressureListeners.add(listener);
    return () => pressureListeners.delete(listener);
  }

  function noteRss(rssBytes) {
    if (!(rssPressureBytes > 0)) return false;
    const over = rssBytes >= rssPressureBytes;
    if (over && !pressureArmed) {
      pressureArmed = true;
      for (const listener of pressureListeners) listener({ rssBytes, at: now() });
      return true;
    }
    if (!over) pressureArmed = false;
    return false;
  }

  function attachWindow(win) {
    const hide = () => setWindowVisible(false);
    const show = () => setWindowVisible(true);
    win.on('hide', hide);
    win.on('show', show);
    win.on('minimize', hide);
    win.on('restore', show);
    setWindowVisible(win.isVisible() && !win.isMinimized());
  }

  function start() {
    onBattery = powerMonitor.isOnBatteryPower();
    const battery = () => setOnBattery(true);
    const ac = () => setOnBattery(false);
    powerMonitor.on('on-battery', battery);
    powerMonitor.on('on-ac', ac);
    return () => {
      powerMonitor.off('on-battery', battery);
      powerMonitor.off('on-ac', ac);
    };
  }

  return {
    current,
    snapshot,
    setWindowVisible,
    setOnBattery,
    onChange,
    onMemoryPressure,
    noteRss,
    attachWindow,
    start,
  };
}

module.exports = { createPowerTier };
