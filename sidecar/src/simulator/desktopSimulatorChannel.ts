import { randomUUID } from 'node:crypto';
import type { SimulatorRequest, SimulatorResult } from '@droidex/protocol';
import {
  createDesktopRequestChannel,
  type DesktopChannelProcess,
} from '../desktopRequestChannel.js';

export type SimulatorAnswer = Extract<SimulatorResult, { ok: true }>;

/** Asks for something in one chat's simulator. What could not be done rejects with why. */
export type RequestSimulator = (
  appSessionId: string,
  request: SimulatorRequest,
) => Promise<SimulatorAnswer>;

// Below the shortest tool-call limit a harness enforces (Codex, about 60 s).
// Main answers a build after 45 s, and a simulator can take most of that to start.
const LIMIT_MS = 55_000;
// A chat opens, and a prompt goes, without waiting long for these.
const SHORT_LIMIT_MS: Partial<Record<SimulatorRequest['action'], number>> = {
  support: 5_000,
  prompt_picture: 2_000,
};

/** The desktop app's main process owns the simulators. */
export function createDesktopSimulatorChannel(channel?: DesktopChannelProcess): RequestSimulator {
  const ask = createDesktopRequestChannel<SimulatorRequest, SimulatorResult>(
    {
      requestType: 'simulator.request',
      resultType: 'simulator.result',
      isResult: (result): result is SimulatorResult => 'ok' in result,
      limitMs: ({ action }) => SHORT_LIMIT_MS[action] ?? LIMIT_MS,
      unavailableMessage: 'The simulator is only available in the DROIDEX desktop app.',
      closedMessage: 'The DROIDEX desktop app closed before it answered.',
      lateMessage: ({ action }, seconds) =>
        `The simulator gave no answer to ${action} in ${String(seconds)} seconds.`,
    },
    channel,
  );
  return async (appSessionId, request) => {
    const result = await ask({ id: randomUUID(), appSessionId, request });
    if (!result.ok) throw new Error(result.error);
    return result;
  };
}
