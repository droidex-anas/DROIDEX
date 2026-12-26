// Keeps the computer from going to sleep on its own while it is on. The screen
// still turns off, and closing the lid still puts a laptop to sleep.
function createKeepAwake(powerSaveBlocker) {
  let blocker = null;
  return (enabled) => {
    if (enabled && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!enabled && blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
  };
}

module.exports = { createKeepAwake };
