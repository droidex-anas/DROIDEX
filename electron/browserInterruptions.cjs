// What a page raises in the middle of an action: a message or question, a
// pop-up window, a warning that changes would be lost, a download. The user
// gets these on their screen. An agent's are answered here instead, and what
// came up is told in the answer to its action.

const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { basename, join } = require('node:path');

// A page often asks only once a request that the action sent has come back.
const AFTERMATH_MS = 5_000;
const DOWNLOAD_WAIT_MS = 8_000;
const DOWNLOAD_START_MS = 100;
const ANSWER_MARGIN_MS = 1_000;
const MAX_QUOTE = 300;
// A page can ask the same thing in a loop.
const MAX_NOTES = 10;
const NAVIGATIONS = new Set(['open', 'reload', 'goBack', 'goForward']);
const AGAIN = 'repeat the step with confirm: true';

function createBrowserInterruptions({ findEntry, askToLeave, onStayed, redactUrl }) {
  // Runs one action on the page; `confirm` says OK to what the page asks. A
  // navigation without one is the user's own.
  async function during(entry, { action, confirm }, run) {
    const isNavigation = NAVIGATIONS.has(action);
    const isWait = action === 'wait';
    // Waiting does nothing to the page: what comes up belongs to the step
    // before it, whose answer stands, or else to the user.
    const current =
      isWait && isAgents(entry)
        ? entry.action
        : {
            isNavigation,
            isAgents: !isWait && (!isNavigation || confirm !== undefined),
            confirm,
          };
    Object.assign(current, {
      acts: !isWait,
      startedAt: Date.now(),
      until: Infinity,
      refusal: undefined,
      downloaded: false,
    });
    entry.action = current;
    try {
      const outcome = await run();
      if (current.refusal) throw new Error(current.refusal);
      return outcome;
    } finally {
      current.acts = false;
      current.until = Date.now() + AFTERMATH_MS;
    }
  }

  // The user did something on the page, so what it raises next is theirs. While
  // a step acts on the page, its input cannot be told from theirs.
  function userActed(entry) {
    if (entry.action && !entry.action.acts) entry.action.isAgents = false;
  }

  // The page changed hands, so what it raises next is the user's, also in the
  // middle of a step.
  function handedOver(entry) {
    if (entry.action) entry.action.isAgents = false;
  }

  function isAgents(entry) {
    return Boolean(entry.action?.isAgents) && Date.now() < entry.action.until;
  }

  function watch(entry, contents) {
    contents.on('before-mouse-event', (_event, { type }) => {
      if (type === 'mouseDown') userActed(entry);
    });
    contents.on('before-input-event', () => userActed(entry));
    // Electron shows a page's boxes from this listener of its own, and has no
    // public way to answer one. Without it they show as they always did.
    const [show] = contents.listeners('-run-dialog');
    if (show) {
      contents.removeListener('-run-dialog', show);
      contents.on('-run-dialog', (box, answer) => {
        if (isAgents(entry)) answer(answerFor(entry, box), '');
        else show.call(contents, box, answer);
      });
    }
    contents.on('will-prevent-unload', (event) => {
      const leaves = isAgents(entry) ? entry.action.confirm : askToLeave();
      if (leaves) {
        event.preventDefault();
        return;
      }
      if (isAgents(entry)) {
        const stayed = `The page stayed open, since leaving it would lose changes made on it. To leave it, ${AGAIN}.`;
        if (entry.action.isNavigation && entry.action.acts) entry.action.refusal = stayed;
        else tell(entry, stayed);
      }
      onStayed(entry);
    });
  }

  function answerFor(entry, { dialogType, messageText }) {
    const said = JSON.stringify(String(messageText).replace(/\s+/g, ' ').slice(0, MAX_QUOTE));
    if (dialogType === 'alert') {
      tell(entry, `The page showed the message ${said}.`);
      return true;
    }
    // Electron answers a box that asks for text with Cancel.
    const canConfirm = dialogType === 'confirm';
    const isOk = canConfirm && entry.action.confirm === true;
    const next = canConfirm && !isOk ? ` To answer OK, ${AGAIN}.` : '';
    tell(entry, `The page asked ${said} and got ${isOk ? 'OK' : 'Cancel'}.${next}`);
    return isOk;
  }

  function refusePopup(entry, url) {
    if (isAgents(entry))
      tell(entry, `No pop-up window opened for ${redactUrl(url)}: the browser has one page.`);
  }

  function refusePasskey(entry) {
    if (isAgents(entry))
      tell(
        entry,
        'The page asked for a passkey, which this browser does not have. Use another way.',
      );
  }

  // An agent's download goes to a folder of its own that macOS clears in time.
  function watchDownloads(session) {
    session.on('will-download', (_event, item, contents) => {
      const entry = findEntry(contents);
      if (!entry?.action) return;
      entry.action.downloaded = true;
      if (!isAgents(entry)) return;
      const name = basename(item.getFilename()) || 'download';
      const path = join(mkdtempSync(join(tmpdir(), 'droidex-download-')), name);
      item.setSavePath(path);
      const done = new Promise((resolve) => {
        item.once('done', (_event, state) => {
          const size = `${Math.ceil(item.getReceivedBytes() / 1024)} KB`;
          tell(
            entry,
            state === 'completed'
              ? `Downloaded ${name} (${size}) to ${path}.`
              : `The download of ${name} did not finish.`,
          );
          entry.downloads.delete(path);
          resolve();
        });
      });
      entry.downloads.set(path, { name, done });
    });
  }

  // Whether what looked like a failed load was a download, which starts a
  // moment after the load gives up.
  async function becameDownload(entry) {
    await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_START_MS));
    return Boolean(entry.action?.downloaded);
  }

  // What came up since the agent's last answer, once a new download had time to
  // finish before the agent stops waiting (`startBy`). The user's own
  // navigations leave it for the agent.
  async function told(entry, startBy) {
    if (!isAgents(entry)) return [];
    const waitMs = Math.min(DOWNLOAD_WAIT_MS, startBy - Date.now() - ANSWER_MARGIN_MS);
    const fresh = [...entry.downloads.values()].filter((download) => !download.isTold);
    if (fresh.length && waitMs > 0) {
      let timer;
      const late = new Promise((resolve) => {
        timer = setTimeout(resolve, waitMs);
      });
      await Promise.race([Promise.all(fresh.map(({ done }) => done)), late]);
      clearTimeout(timer);
    }
    for (const download of entry.downloads.values()) {
      if (download.isTold) continue;
      download.isTold = true;
      tell(entry, `${download.name} is still downloading; a later answer says when it is there.`);
    }
    return entry.notes.splice(0);
  }

  // What came up after the agent's last answer, for one that only reads.
  function toldLate(entry) {
    return entry.notes.splice(0);
  }

  return {
    during,
    userActed,
    handedOver,
    watch,
    watchDownloads,
    refusePopup,
    refusePasskey,
    becameDownload,
    told,
    toldLate,
  };
}

// Keeps a line for the agent's next answer, which may be the next step's.
function tell(entry, line) {
  const note = entry.action.until === Infinity ? line : `After your last step: ${line}`;
  if (entry.notes.length < MAX_NOTES && !entry.notes.includes(note)) entry.notes.push(note);
}

module.exports = { createBrowserInterruptions, tell };
