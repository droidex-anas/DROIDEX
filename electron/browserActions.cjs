// Agent actions on a page, sent from main: trusted pointer and keyboard input
// that also reaches cross-site frames, and field changes made on a ref's own
// element. The page script never acts for the agent. An action
// stops before it sends anything once a new document starts loading, and one
// whose input never went out fails rather than report a navigation it did not
// cause.

const { send, frameHolds, focusedFrame, ELEMENT_TAKES_TEXT } = require('./browserFrames.cjs');
const { callPageScript } = require('./browserPageScript.cjs');
const { keyOf, modifiersOf, pressOn, insertTextOn } = require('./browserKeys.cjs');
const { observeNavigation, NAVIGATION_GRACE_MS } = require('./browserNavigation.cjs');
const { createBrowserCover } = require('./browserCover.cjs');
const { dragOn } = require('./browserDrag.cjs');

const PAGE_CHANGED = 'The page changed before the action ran; call browser_read_page.';
const LATE = 'The browser page did not finish in time.';
const MAX_CLICKS = 3;
const MAX_REPEAT = 50;
const SCROLL_SETTLE_MS = 1_000;
const SCROLL_START_MS = 300;
const SCROLL_POLL_MS = 40;
function createBrowserActions({
  reading,
  runWithWebContentsDebugger,
  credentials,
  interruptions,
  files,
  unthrottled,
  redactUrl,
  onPoint,
  onTouch,
  onPress,
}) {
  const { refuseCovered } = createBrowserCover({ reading });

  async function act(contents, entry, request) {
    // After a navigation or a wait, errors count from when the request came.
    if (request.action === 'snapshot')
      return result(request, contents, entry, request.receivedAt ?? Date.now());
    if (request.action === 'inspect') return inspect(contents, entry, request);
    const since = Date.now();
    const urlBefore = contents.getURL();
    const navigation = observeNavigation(contents);
    try {
      return await unthrottled(contents, async () => {
        const step = {
          navigation,
          sent: false,
          startBy: request.startBy,
          runEnded: request.runEnded,
          scrolled: undefined,
          signIn: undefined,
        };
        // The action's own input ends before it reports, even when a navigation
        // settles first, so nothing of it lands under the next one.
        const run = async () => {
          let failure;
          await perform(contents, entry, request, step).catch((error) => {
            failure = error;
          });
          if (navigation.started() && !step.sent) throw new Error(PAGE_CHANGED);
          // Once its input went out, a navigation that started is the answer,
          // whatever that navigation then cut short.
          if (failure && !navigation.started()) throw failure;
        };
        const activates =
          ['click', 'drag', 'press'].includes(request.action) ||
          (request.action === 'type' && request.submit);
        if (activates)
          await files.withoutChooser(contents, entry, async () => {
            await run();
            // A click starts a navigation, or opens a file chooser, a moment
            // after the input lands.
            if (step.sent && !navigation.started())
              await navigation.startsWithin(NAVIGATION_GRACE_MS);
          });
        else await run();
        // An action that started a navigation reports the page it led to.
        if (navigation.started()) await navigation.wait();
        const outcome = await result(request, contents, entry, since, urlBefore);
        return { ...outcome, scrolled: step.scrolled, signIn: step.signIn };
      });
    } finally {
      navigation.dispose();
    }
  }

  async function perform(contents, entry, request, step) {
    switch (request.action) {
      case 'click':
      case 'hover':
        return pointer(contents, entry, request, step);
      case 'drag':
        return drag(contents, entry, request, step);
      case 'scroll':
        return scroll(contents, entry, request, step);
      case 'type':
        if (request.ref) await showField(contents, entry, request, step);
        return type(contents, entry, request, step);
      case 'press':
        return press(contents, request, step);
      case 'fill':
        return fill(contents, entry, request, step);
      case 'fillCredentials':
        startInput(step);
        step.signIn = await credentials.fillForAgent(
          contents,
          entry.browserSessionId,
          step.startBy,
        );
        return;
      default:
        throw new Error(`Unsupported browser action: ${request.action}`);
    }
  }

  async function fill(contents, entry, request, step) {
    if (!request.ref) throw new Error('Filling a field needs its ref from browser_read_page.');
    await showField(contents, entry, request, step);
    const { value: isFile } = await reading.callOnRef(
      contents,
      entry,
      request.ref,
      [request.value, step.startBy],
      FILL,
      () => startInput(step),
    );
    if (isFile) await files.setFiles(contents, entry, request);
  }

  async function pointer(contents, entry, request, step) {
    const target = await pointAt(entry, request, () => targetOf(contents, entry, request, step));
    const { x, y, box } = target;
    const modifiers = modifiersOf(request.modifiers);
    await dispatchMouse(contents, step, target, [{ type: 'mouseMoved', x, y, modifiers }]);
    if (request.action !== 'click') return;
    const button = ['left', 'right', 'middle'].includes(request.button) ? request.button : 'left';
    const clicks = Math.min(MAX_CLICKS, Math.max(1, Math.round(Number(request.count) || 1)));
    for (let clickCount = 1; clickCount <= clicks; clickCount++) {
      // The pointer arriving can move the ref or open something over it, and
      // each click can change the page for the next; a click that navigates
      // is the last.
      if (clickCount > 1 && step.navigation.started()) return;
      if (request.ref) {
        const now = await reading.pointForRef(contents, entry, request.ref, () => notLate(step));
        if (Math.abs(now.x - x) > 1 || Math.abs(now.y - y) > 1)
          throw new Error(`${request.ref} moved when the pointer reached it; try again.`);
        await refuseCovered(contents, entry, request.ref, now);
      }
      onTouch(entry, { x, y, box, isPress: true });
      const press = { x, y, button, clickCount, modifiers };
      // A press moves the app's keyboard focus into the page; the pane hands
      // it back if the user's focus left after the press began.
      const pressedAt = Date.now();
      onPress(entry, { pressedAt, done: false });
      try {
        await dispatchMouse(contents, step, target, [
          { type: 'mousePressed', ...press },
          { type: 'mouseReleased', ...press },
        ]);
      } finally {
        onPress(entry, { pressedAt, done: true });
      }
    }
  }

  // Presses on the ref or point, and lets go on the one it is dragged to.
  async function drag(contents, entry, request, step) {
    const end = request.to;
    if (Boolean(request.ref) !== Boolean(end.ref))
      throw new Error(
        'Drag from a ref to a ref, or from a point to a point: bringing a ref into view can move a point.',
      );
    const to = await targetOf(contents, entry, end, step);
    const from = await pointAt(entry, request, () => targetOf(contents, entry, request, step));
    // Bringing the first into view can scroll the second away.
    if (end.ref)
      await refuseCovered(contents, entry, end.ref, to).catch(() => {
        throw new Error(
          `${end.ref} is not in view with it; scroll so that both are, then try again.`,
        );
      });
    onTouch(entry, { ...from, isPress: true });
    const pressedAt = Date.now();
    onPress(entry, { pressedAt, done: false });
    void onPoint(entry, request.cursor, to);
    try {
      await runWithWebContentsDebugger(contents, (dbg, holding) =>
        dragOn(dbg, {
          from,
          to,
          ready: () => inputReady(dbg, step, holding, from.sessionId, from.document),
          stillOn: onSamePage(dbg, holding, from.sessionId, from.document),
        }),
      );
    } finally {
      onPress(entry, { pressedAt, done: true });
    }
  }

  // Takes the agent's cursor to what an action is about to touch, and says
  // where that is once the cursor is there: the page can move it meanwhile.
  async function pointAt(entry, request, find) {
    const target = await find();
    if (!(await onPoint(entry, request.cursor, target))) return target;
    const now = await find();
    if (now.x !== target.x || now.y !== target.y) void onPoint(entry, request.cursor, now);
    return now;
  }

  // Takes the agent's cursor to a field and outlines it. This is only for
  // whoever watches: a field with no place on the page is filled all the same.
  async function showField(contents, entry, request, step) {
    const field = await reading
      .pointForRef(contents, entry, request.ref, () => notLate(step))
      .catch(() => undefined);
    if (!field) return;
    await onPoint(entry, request.cursor, field);
    onTouch(entry, { x: field.x, y: field.y, box: field.box, isPress: false });
  }

  // A wheel turn at the ref (scrolling whatever scrolls under it) or at the
  // given point; a ref with no direction is only brought into view.
  async function scroll(contents, entry, request, step) {
    if (request.ref && !request.direction) {
      await reading.pointForRef(contents, entry, request.ref, () => startInput(step));
      return;
    }
    // No cover check: the wheel scrolls whatever is under the point.
    const target = await pointAt(entry, request, () =>
      request.ref
        ? reading.pointForRef(contents, entry, request.ref, () => notLate(step))
        : targetOf(contents, entry, request, step),
    );
    const pixels = Math.max(1, Math.round(Number(request.pixels) || 500));
    const sign = request.direction === 'up' || request.direction === 'left' ? -1 : 1;
    const horizontal = request.direction === 'left' || request.direction === 'right';
    const before = await scrollPosition(contents, target);
    await dispatchMouse(contents, step, target, [
      {
        type: 'mouseWheel',
        x: target.x,
        y: target.y,
        deltaX: horizontal ? sign * pixels : 0,
        deltaY: horizontal ? 0 : sign * pixels,
      },
    ]);
    step.scrolled = await scrollSettled(contents, target, before);
  }

  // Wheel scrolling animates, so the page is read once it has moved and
  // stopped, or once nothing has moved for a moment (nothing could scroll).
  // Says whether anything moved.
  async function scrollSettled(contents, point, before) {
    const started = Date.now();
    let last = before;
    while (Date.now() - started < SCROLL_SETTLE_MS) {
      await new Promise((resolve) => setTimeout(resolve, SCROLL_POLL_MS));
      const now = await scrollPosition(contents, point);
      if (now === before && Date.now() - started > SCROLL_START_MS) return false;
      if (now !== before && now === last) return true;
      last = now;
    }
    return true;
  }

  // Where the page and every box around the element at the point are
  // scrolled to; for a point in a cross-site frame, inside that frame too.
  async function scrollPosition(contents, target) {
    return runWithWebContentsDebugger(contents, async (dbg) => {
      const scrolled = async (sessionId, { x, y }) => {
        const { result } = await send(dbg, sessionId, 'Runtime.evaluate', {
          expression: `(${SCROLLED})(${x}, ${y})`,
          returnByValue: true,
        });
        return result?.value;
      };
      const page = await scrolled(undefined, target);
      return target.sessionId ? `${page};${await scrolled(target.sessionId, target.local)}` : page;
    });
  }

  // Text goes to the frame that holds the focus (a cross-site frame only
  // takes keys sent to its own session); a ref is focused first.
  async function type(contents, entry, request, step) {
    const text = String(request.text ?? '');
    await runWithWebContentsDebugger(contents, async (dbg, holding) => {
      let sessionId;
      let document;
      let refNode;
      let takesText;
      if (request.ref) {
        const target = await reading.lookupRef(dbg, entry, request.ref);
        ({ document } = target);
        refNode = target.backendNodeId;
        sessionId = target.frame.sessionId;
        // Only the deadline: nothing counts as typed until text or Enter goes out.
        notLate(step);
        if (!holding()) throw new Error(LATE);
        await send(dbg, sessionId, 'DOM.focus', { backendNodeId: target.backendNodeId });
        // A focus handler can send the focus on to another element or frame.
        await keepsFocus(dbg, sessionId, document);
        if (!(await hasFocus(dbg, sessionId, target.backendNodeId)))
          throw new Error(`${request.ref} did not keep the focus; read the page again.`);
        // Asked of the node itself, which the focused frame cannot reach
        // inside a closed shadow root.
        takesText = await callOnNode(dbg, sessionId, target.backendNodeId, ELEMENT_TAKES_TEXT);
      } else {
        ({ sessionId, document, takesText } = await focusedFrame(dbg));
      }
      // The page acknowledges text it drops, so where it goes is checked first.
      if (text && !takesText)
        throw new Error(
          request.ref
            ? `${request.ref} does not take typed text; use browser_fill or browser_click.`
            : 'Nothing that takes typed text has the focus; pass the ref of a field.',
        );
      const stillOn = onSamePage(dbg, holding, sessionId, document);
      // The text, and then Enter, go only to the document they were aimed at.
      await inputReady(dbg, step, holding, sessionId, document);
      if (text) await insertTextOn(contents, dbg, sessionId, text);
      if (request.submit) {
        await keepsFocus(dbg, sessionId, document);
        // An input handler can move the focus on to another control.
        if (request.ref && !(await hasFocus(dbg, sessionId, refNode)))
          throw new Error(`${request.ref} lost the focus before Enter; read the page again.`);
        // The page check comes last, right before the key.
        await inputReady(dbg, step, holding, sessionId, document);
        await pressOn(contents, dbg, sessionId, keyOf('Enter'), stillOn);
      }
    });
  }

  async function press(contents, request, step) {
    const key = keyOf(request.key);
    const repeat = Math.min(MAX_REPEAT, Math.max(1, Math.round(Number(request.repeat) || 1)));
    await runWithWebContentsDebugger(contents, async (dbg, holding) => {
      const { sessionId, document } = await focusedFrame(dbg);
      const stillOn = onSamePage(dbg, holding, sessionId, document);
      for (let i = 0; i < repeat; i++) {
        // A key that navigates is the last.
        if (i > 0 && step.navigation.started()) return;
        // A key can move the focus; the rest go only to the frame they began in.
        if (i > 0) await keepsFocus(dbg, sessionId, document);
        await inputReady(dbg, step, holding, sessionId, document);
        await pressOn(contents, dbg, sessionId, key, stillOn);
      }
    });
  }

  // A ref becomes the point at its middle, scrolled into view, and is refused
  // when something else would receive input there.
  async function targetOf(contents, entry, request, step) {
    if (!request.ref) {
      const x = Math.round(Number(request.x));
      const y = Math.round(Number(request.y));
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new Error('Pass a ref from browser_read_page, or viewport x and y.');
      // A point is on the top document, which its input then has to stay on.
      const document = await reading.withPage(
        contents,
        async (dbg) => (await dbg.sendCommand('Page.getFrameTree')).frameTree.frame.loaderId,
      );
      return { x, y, document };
    }
    const target = await reading.pointForRef(contents, entry, request.ref, () => notLate(step));
    await refuseCovered(contents, entry, request.ref, target);
    return target;
  }

  // Before each event, inside the debugger queue, a new page or a replaced
  // ref document stops the gesture.
  function dispatchMouse(contents, step, target, events) {
    return runWithWebContentsDebugger(contents, async (dbg, holding) => {
      const stillOn = onSamePage(dbg, holding, target.sessionId, target.document);
      for (const event of events) {
        // A press that went out is always released, on the page that took it.
        if (event.type === 'mouseReleased') {
          if (await stillOn()) await dbg.sendCommand('Input.dispatchMouseEvent', event);
          continue;
        }
        await inputReady(dbg, step, holding, target.sessionId, target.document);
        await dbg.sendCommand('Input.dispatchMouseEvent', event);
      }
    });
  }

  // Whether the page that took a press is still there, so the press can be
  // released: its document, which a navigation that aborts leaves in place.
  // Once the debugger queue has moved on, nothing is released either.
  function onSamePage(dbg, holding, sessionId, document) {
    return async () => (!document || (await frameHolds(dbg, sessionId, document))) && holding();
  }

  // Whether a node is what its own document or shadow root has focused.
  async function hasFocus(dbg, sessionId, backendNodeId) {
    const focused = 'function () { return this.getRootNode().activeElement === this; }';
    return callOnNode(dbg, sessionId, backendNodeId, focused);
  }

  // Whether a function called on a node returns true.
  async function callOnNode(dbg, sessionId, backendNodeId, functionDeclaration) {
    const { object } = await send(dbg, sessionId, 'DOM.resolveNode', { backendNodeId });
    try {
      const { result } = await send(dbg, sessionId, 'Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration,
        returnByValue: true,
      });
      return result?.value === true;
    } finally {
      await send(dbg, sessionId, 'Runtime.releaseObject', { objectId: object.objectId }).catch(
        () => undefined,
      );
    }
  }

  // Keys go on only while the frame they were aimed at still has the focus.
  async function keepsFocus(dbg, sessionId, document) {
    const focused = await focusedFrame(dbg);
    if (focused.sessionId !== sessionId || focused.document !== document)
      throw new Error('The focus moved to another frame; read the page again.');
    return focused;
  }

  // Input goes out only while the document it was aimed at is still there,
  // and while its operation still holds the debugger.
  async function inputReady(dbg, step, holding, sessionId, document) {
    if (document && !(await frameHolds(dbg, sessionId, document))) throw new Error(PAGE_CHANGED);
    if (!holding()) throw new Error(LATE);
    startInput(step);
  }

  async function inspect(contents, entry, request) {
    const target = request.ref
      ? await reading.selectorForRef(contents, entry, request.ref)
      : { selector: request.selector };
    const inspection = await callPageScript(contents, '__droidexInspect', target.selector);
    // The selector ran on whatever document was there; the answer counts only
    // if that is still the ref's, and the selector still names the ref.
    if (target.document) await reading.assertDocument(contents, target.document);
    if (request.ref) await stillSelects(contents, entry, request.ref, target.selector);
    return { requestId: request.requestId, ok: true, inspection };
  }

  async function stillSelects(contents, entry, ref, selector) {
    await reading.withPage(contents, async (dbg) => {
      const { backendNodeId } = await reading.lookupRef(dbg, entry, ref);
      const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
      const { nodeId } = await dbg.sendCommand('DOM.querySelector', {
        nodeId: root.nodeId,
        selector,
      });
      const found = nodeId && (await dbg.sendCommand('DOM.describeNode', { nodeId })).node;
      if (found?.backendNodeId !== backendNodeId)
        throw new Error(`${ref} changed while it was inspected; read the page again.`);
    });
  }

  // Where the page is after an action, with what the agent reads about it: what
  // came up besides the action itself, then the [Title · url] footer.
  async function result(request, contents, entry, since, urlBefore = contents.getURL()) {
    const snapshot = await pageSnapshot(contents);
    const notes = [];
    if (snapshot.url !== urlBefore) notes.push('The page went to a new address.');
    if (contents.isLoadingMainFrame()) notes.push('The page is still loading.');
    notes.push(...(await interruptions.told(entry, request.startBy)));
    const errors = entry.errorTimes.filter((at) => at >= since).length;
    if (errors)
      notes.push(
        `${errors} new console error${errors === 1 ? '' : 's'}; browser_console has them.`,
      );
    notes.push(`[${snapshot.title || 'Untitled'} · ${redactUrl(snapshot.url)}]`);
    return { requestId: request.requestId, ok: true, snapshot, text: notes.join('\n') };
  }

  // Where the page is, read by main rather than asked of the page.
  async function pageSnapshot(contents) {
    if (contents.isDestroyed()) throw new Error('The browser page closed.');
    const metrics = await runWithWebContentsDebugger(contents, (dbg) =>
      dbg.sendCommand('Page.getLayoutMetrics'),
    ).catch(() => undefined);
    const view = metrics?.cssVisualViewport;
    const history = contents.navigationHistory;
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      scroll: { x: Math.round(view?.pageX ?? 0), y: Math.round(view?.pageY ?? 0) },
      canGoBack: history.canGoBack(),
      canGoForward: history.canGoForward(),
    };
  }

  return { act, pageSnapshot };
}

// Called right before an action changes the page. No input goes out once
// its caller has given up.
function startInput(step) {
  if (step.navigation.started()) throw new Error(PAGE_CHANGED);
  notLate(step);
  step.sent = true;
}

// Nothing more is done to the page once the caller has given up, or once the
// sidecar run that asked has ended.
function notLate(step) {
  if (Date.now() >= step.startBy || step.runEnded()) throw new Error(LATE);
}

// Run on the ref's own element. A value goes through the element's own
// setter and the input and change events, so frameworks that track it (React
// and others) see the change; a checkbox or radio is clicked when it needs to
// change. The value is never handed back, so a masked field stays unread. Says
// whether the field takes a file, which a page's own script cannot give it.
const FILL = `function fill(value, startBy) {
  // A date or time field reads as its parts; filling one fills the field.
  const whole = this.getRootNode().host;
  if (whole instanceof HTMLInputElement) return fill.call(whole, value, startBy);
  // The page can run this late, and its focus handlers can take their time;
  // nothing changes once the caller has given up, or once a focus handler has
  // swapped the field for another.
  const inTime = () => {
    if (startBy && Date.now() >= startBy) throw new Error('The browser page did not finish in time.');
  };
  const focus = () => {
    inTime();
    this.focus();
    inTime();
    if (!this.isConnected) throw new Error('the field was replaced when it took the focus; read the page again');
  };
  inTime();
  if (!this.isConnected) throw new Error('the field is not on the page any more; read the page again');
  if (this instanceof HTMLSelectElement) {
    const wanted = String(value);
    const options = [...this.options];
    const option =
      options.find((candidate) => candidate.value === wanted) ??
      options.find((candidate) => candidate.label.trim() === wanted || candidate.text.trim() === wanted);
    if (!option) throw new Error('no option "' + wanted + '"');
    this.value = option.value;
  } else if (this instanceof HTMLInputElement && (this.type === 'checkbox' || this.type === 'radio')) {
    const checked = value === true || ['true', 'on', 'checked', 'yes'].includes(String(value).toLowerCase());
    if (this.checked !== checked) this.click();
    if (this.checked !== checked)
      throw new Error(this.type === 'radio' ? 'a radio turns off when another one is chosen' : 'the page kept it as it was');
    return;
  } else if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
    if (this.type === 'file') return true;
    const proto = this instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    focus();
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(this, String(value));
    // The browser empties a typed field, such as a date, of what it cannot read.
    if (String(value) && !this.value) {
      const takes = {
        number: 'a plain number', date: 'YYYY-MM-DD', time: 'HH:MM', month: 'YYYY-MM',
        week: 'YYYY-Www', 'datetime-local': 'YYYY-MM-DDTHH:MM',
      };
      throw new Error('this field takes ' + (takes[this.type] ?? 'something else') + ', so it is empty now');
    }
  } else if (this.isContentEditable) {
    focus();
    this.textContent = String(value);
  } else {
    throw new Error('not a field');
  }
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
}`;

// The scroll offsets of the page and of each element around the one at a
// viewport point.
const SCROLLED = `(x, y) => {
  const offsets = [scrollX, scrollY];
  for (let node = document.elementFromPoint(x, y); node; node = node.parentElement)
    offsets.push(node.scrollLeft, node.scrollTop);
  return offsets.join();
}`;

module.exports = { createBrowserActions };
