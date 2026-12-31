import { setTimeout as delay } from 'node:timers/promises';
import { collectAxSnapshot } from 'serve-sim/src/ax.ts';
import { assignRefs } from 'serve-sim/src/ax-refs.ts';
import { waitForSettle } from 'serve-sim/src/ax-settle.ts';
import { axDescribeAsync } from 'serve-sim/src/native.ts';

// Reads fail for a few seconds after a start and while an app is opening.
const PATIENCE_MS = 10_000;
const RETRY_MS = 500;

// Each engine owns one simulator. Its native accessibility queries share
// Apple's mutable element cache, including reads made during input.
let lastQuery = Promise.resolve();

export function queryAccessibility(query) {
  const result = lastQuery.then(query);
  lastQuery = result.catch(() => undefined);
  return result;
}

export async function readScreen(udid) {
  const found = await collectAxSnapshot(udid, (id) =>
    queryAccessibility(() => axDescribeAsync(id, 'agent')),
  );
  if (found.errors.length > 0) throw new Error('The simulator’s screen could not be read.');
  return found;
}

/**
 * Reads what is on the screen. An element keeps its ref for as long as it is
 * certainly the same one, and a ref is never used for another, counting on from
 * `firstRef` where the engine before this one stopped.
 */
export function createElementReader({ udid, capture, firstRef }) {
  let refs = {
    screen: { width: 0, height: 0 },
    entries: new Map(),
    groups: new Map(),
    keyed: [],
    texts: [],
    retired: [],
    nextRef: firstRef,
  };

  async function patientSnapshot() {
    const deadline = performance.now() + PATIENCE_MS;
    for (;;) {
      try {
        return await readScreen(udid);
      } catch (error) {
        if (performance.now() > deadline) throw error;
      }
      await delay(RETRY_MS);
    }
  }

  async function settledSnapshot() {
    const { last } = await waitForSettle({
      now: () => performance.now(),
      sleep: delay,
      frames: async () => capture.contentChangeCount(),
      read: async () => {
        const value = await readScreen(udid);
        return { value, signature: signatureOf(value) };
      },
    });
    return last ?? patientSnapshot();
  }

  /** With `settled`, once the screen has stopped changing or three seconds are over. */
  return async function readElements({ settled }) {
    refs = assignRefs(refs, settled ? await settledSnapshot() : await patientSnapshot());
    const elements = [...refs.entries.values()].filter(({ visible }) => visible).map(toElement);
    return { elements, nextRef: refs.nextRef };
  };
}

function toElement({ ref, node, rect }) {
  return {
    ref: ref.slice(1),
    role: node.role,
    ...(node.label ? { label: node.label } : {}),
    ...(node.value ? { value: node.value } : {}),
    ...(node.id ? { identifier: node.id } : {}),
    enabled: node.enabled !== false,
    box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
}

// Written out, because the order of a frame's keys changes from read to read.
function signatureOf({ elements }) {
  return JSON.stringify(
    elements.map(({ path, id, role, label, value, enabled, frame }) => [
      path,
      id,
      role,
      label,
      value,
      enabled,
      frame.x,
      frame.y,
      frame.width,
      frame.height,
    ]),
  );
}
