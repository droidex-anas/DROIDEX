import WebSocket from 'ws';
import { linkGreetingSchema, pcKeySchema } from '@droidex/protocol/wire';
import type { AddedPc, LinkHello, LinkWelcome } from '@droidex/protocol/wire';
import {
  acceptHostHello,
  isRecord,
  MAX_RELAY_FRAME_BYTES,
} from '../../../packages/remote/src/index.js';
import { rawText } from '../remote/relayConnection.js';
import { Refused } from './joinLink.js';
import { pcAddress } from './linkStore.js';
import { PipeClosed, SealedPipe, type LinkBudget } from './sealedPipe.js';

const ANSWER_MS = 10_000;
const HEARTBEAT_MS = 10_000;

/** The other PC, or the relay on the way to it, can't be reached right now. */
export class Unreachable extends Error {}

export const noRelay = () =>
  new Unreachable('Can’t reach the relay. Check your connection and try again.');
const noAnswer = (name: string) =>
  new Unreachable(`${name} did not answer. Try again in a moment.`);

interface Dial {
  relayUrl: string;
  to: { id: string; name: string };
  budget: LinkBudget;
  /** Gives up, also while the other PC's user decides. */
  signal: AbortSignal;
  /** Makes the hello, signed for this one connection. */
  hello: (proof: string) => Promise<LinkHello>;
  /** The other PC asks its user first. */
  onWaiting?: () => void;
}

interface Dialled {
  pipe: SealedPipe;
  key: AddedPc['key'];
}

/** Opens a sealed pipe to the PC with this fingerprint and waits until it lets this one in. */
export async function dialPc(dial: Dial): Promise<Dialled & { welcome: LinkWelcome }> {
  const { pipe, key } = await openPipe(dial);
  // The handshake proved the other side's key, so it may send more than a greeting.
  pipe.trust();
  const giveUp = () => {
    pipe.close();
  };
  const deadline = setTimeout(giveUp, ANSWER_MS);
  dial.signal.addEventListener('abort', giveUp);
  let waiting = false;
  try {
    const hello = await dial.hello(pipe.helloProof);
    dial.signal.throwIfAborted();
    pipe.send(hello);
    for (;;) {
      const greeting = linkGreetingSchema.parse(await pipe.next());
      if (greeting.type === 'welcome') return { pipe, key, welcome: greeting };
      if (greeting.type === 'refused') throw new Refused(greeting.reason, greeting.removal);
      // Only a first-time join with a link may wait for Allow; a listed PC must answer.
      if (!hello.join) throw noAnswer(dial.to.name);
      clearTimeout(deadline);
      waiting = true;
      dial.onWaiting?.();
    }
  } catch (error) {
    pipe.close();
    throw error instanceof PipeClosed && !waiting ? noAnswer(dial.to.name) : error;
  } finally {
    clearTimeout(deadline);
    dial.signal.removeEventListener('abort', giveUp);
  }
}

function openPipe({ relayUrl, to, budget }: Dial): Promise<Dialled> {
  return new Promise((resolve, reject) => {
    const address = pcAddress(to.id);
    const url = new URL(relayUrl);
    url.pathname = `/v1/handles/${address}/socket`;
    const socket = new WebSocket(url, { maxPayload: MAX_RELAY_FRAME_BYTES });
    let pipe: SealedPipe | undefined;
    let greeted = false;
    let problem: Error = noRelay();
    const giveUp = (error = problem) => {
      problem = error;
      socket.terminate();
    };
    const deadline = setTimeout(giveUp, ANSWER_MS);

    // The relay answers a raw ping itself. Silence until the next one means a dead line.
    let silent = false;
    const heartbeat = setInterval(() => {
      if (silent) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.send('ping');
      silent = true;
    }, HEARTBEAT_MS).unref();

    const write = (payload: unknown) => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ type: 'forward', payload }));
    };
    const greet = async (hostHello: unknown) => {
      const { channel, clientHello } = await acceptHostHello(address, to.id, hostHello);
      // The handshake checked that this key has the fingerprint that was dialled.
      const key = pcKeySchema.parse(isRecord(hostHello) ? hostHello.publicKey : null);
      write(clientHello);
      const close = () => {
        socket.close();
      };
      pipe = new SealedPipe(channel, { write, close }, budget);
      clearTimeout(deadline);
      resolve({ pipe, key });
    };
    const receive = (message: unknown) => {
      if (!isRecord(message)) return;
      if (message.type === 'relay-ready') {
        problem = noAnswer(to.name);
        if (message.laptopOnline !== true)
          giveUp(
            new Unreachable(
              `${to.name} is off or has no internet. Start DROIDEX there and try again.`,
            ),
          );
      } else if (message.type === 'forward' && pipe) pipe.receive(message.payload);
      else if (message.type === 'forward' && !greeted) {
        greeted = true;
        greet(message.payload).catch(() => {
          giveUp(
            new Error(`Something else answered in place of ${to.name}, so nothing was sent to it.`),
          );
        });
      }
    };

    socket.on('message', (raw) => {
      silent = false;
      const text = rawText(raw);
      if (text === 'pong') return;
      try {
        receive(JSON.parse(text));
      } catch {
        socket.terminate();
      }
    });
    socket.on('error', () => {
      socket.terminate();
    });
    socket.on('close', () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      pipe?.lineEnded();
      reject(problem);
    });
  });
}
