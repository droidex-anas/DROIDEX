// The code that links a new PC, such as K7M4-QX9P. The new PC shows it, and the user types it on
// a computer. Its first half is the address at the relay where the two meet. Its second half is
// the password that each proves to the other there, before either says who it is.
import { createECDH, createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import * as wire from '@droidex/protocol/wire';
import { decodeBase64, encodeBase64, fingerprint } from '../../../packages/remote/src/index.js';
import { errMsg } from '../errors.js';
import { importIdentity } from '../remote/hostState.js';
import { claimHandle, HandleTaken } from '../remote/relayConnection.js';
import { Cpace } from './cpace.js';
import { IncomingLinks, openPipe } from './dialPc.js';
import type { PcLink } from './pcLink.js';

// Without characters that look alike.
const CHARACTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = new RegExp(`^[${CHARACTERS}]{8}$`);
const CODE_MS = 10 * 60_000;
const RETRY_MS = 3_000;
const LONGEST_WAIT_MS = 5 * 60_000;
const ANSWER_MS = 10_000;

export type Showing = NonNullable<wire.YourPcs['showing']>;
/** What the user sees of the PC at the other end. */
export interface OtherPc {
  name: string;
  kind: wire.PcKind;
}
interface ShowOptions {
  relayUrl: string;
  name: string;
  kind: wire.PcKind;
  signal: AbortSignal;
  onShow: (showing: Showing) => void;
  join: (invitation: wire.Invitation) => Promise<OtherPc>;
}

function newCode(): string {
  const all = Array.from({ length: 8 }, () => CHARACTERS.charAt(randomInt(CHARACTERS.length)));
  return `${all.slice(0, 4).join('')}-${all.slice(4).join('')}`;
}

export function readCode(typed: string): { address: string; password: string } {
  const code = typed.toUpperCase().replace(/[\s\p{Pd}]/gu, '');
  if (!CODE.test(code))
    throw new Error('This is not a code. A code has eight letters and digits, such as K7M4-QX9P.');
  return { address: `code-${code.slice(0, 4).toLowerCase()}`, password: code.slice(4) };
}

/**
 * The relay keeps an address for the key that claimed it first. So this key is made from the
 * address, for the next PC that gets the same one. It proves nothing, since anyone can make it.
 */
export async function addressKey(address: string) {
  const secret = createHash('sha256').update(`droidex-link:code-address:1|${address}`).digest();
  // Below the order of the curve, so that it is always a valid key.
  secret[0] = 0;
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(secret);
  const point = ecdh.getPublicKey();
  return importIdentity({
    kty: 'EC',
    crv: 'P-256',
    d: secret.toString('base64url'),
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url'),
  });
}

const inputsFor = (password: string, pipe: PcLink) => ({
  password,
  channelId: 'droidex-link:code:1',
  // Names the sealed channel. A relay in the middle has one with each side, so nothing that one
  // side proves is right for the other.
  sessionId: pipe.helloProof,
  initiator: 'computer',
  responder: 'new PC',
});
const isProof = (proof: string, expected: Buffer) => timingSafeEqual(decodeBase64(proof), expected);

/** How a code ended without a link. `guessed`: a caller got the share and didn't prove the code. */
type Ended = 'guessed' | 'over';

/** Waits with a new code at its address. `typed` is the line to who proved it, or how it ended. */
async function putUp({ relayUrl, name, kind, signal }: ShowOptions) {
  const code = newCode();
  const { address, password } = readCode(code);
  const identity = await addressKey(address);
  await claimHandle(relayUrl, address, identity);

  let end: (how: PcLink | Ended) => void = () => undefined;
  const typed = new Promise<PcLink | Ended>((resolve) => {
    end = resolve;
  });
  let isUsed = false;
  const useUp = () => {
    end(isUsed ? 'guessed' : 'over');
  };
  const prove = async (pipe: PcLink) => {
    const { share } = wire.codeShareSchema.parse(await pipe.next());
    if (isUsed) throw new Error('This code was already used.');
    const cpace = new Cpace('responder', inputsFor(password, pipe));
    const proofs = cpace.proofs(decodeBase64(share));
    // With this share the other side can check one guess, so the code is used up even if it then
    // says nothing.
    isUsed = true;
    try {
      pipe.send({ share: encodeBase64(cpace.share) });
      const { proof } = wire.codeProofSchema.parse(await pipe.next());
      if (!isProof(proof, proofs.theirs)) throw new Error('The code is wrong.');
    } catch (error) {
      useUp();
      throw error;
    }
    return proofs.own;
  };
  const room = new IncomingLinks({
    relayUrl,
    address,
    identity,
    signal,
    prove,
    admit: (proof, pipe, letThrough) => {
      letThrough();
      pipe.send({ proof: encodeBase64(proof), name, kind });
      end(pipe);
      return Promise.resolve();
    },
    onDisconnected: useUp,
    onTaken: useUp,
  });
  const expiry = setTimeout(() => {
    if (!isUsed) useUp();
  }, CODE_MS);
  const close = () => {
    clearTimeout(expiry);
    signal.removeEventListener('abort', close);
    room.relay.stop();
  };
  signal.addEventListener('abort', close);
  const isTaken = typed.then(() => {
    throw new HandleTaken('Someone is at this address already.');
  });
  try {
    await Promise.race([room.goOnline(), isTaken]);
  } catch (error) {
    close();
    throw error;
  }
  return { code, typed, close };
}

/** Lets the computer that typed the code link this PC. */
async function useCode(
  { code, typed }: Awaited<ReturnType<typeof putUp>>,
  { onShow, join }: ShowOptions,
): Promise<OtherPc | Ended> {
  onShow({ code, by: null });
  const pipe = await typed;
  if (typeof pipe === 'string') return pipe;
  try {
    const { name } = wire.codeTypedBySchema.parse(await pipe.next());
    onShow({ code, by: name });
    return await join(wire.invitationSchema.parse(await pipe.next()));
  } catch (error) {
    // The user is at the computer, and reads there what went wrong here.
    const reason = errMsg(error).slice(0, 500);
    await pipe.closeWith({ type: 'refused', reason } satisfies wire.LinkRefused);
    return 'over';
  }
}

/** Shows one code after the other until this PC has joined. Null once `signal` aborts. */
export async function showCodes(options: ShowOptions): Promise<OtherPc | null> {
  const { signal, onShow } = options;
  let hasShown = false;
  let waitMs = 0;
  // Grows with each guess, or a relay could guess at one code after the other.
  let guessWaitMs = 0;
  while (!signal.aborted) {
    onShow({ code: null, by: null });
    try {
      await delay(waitMs, undefined, { signal });
      const shown = await putUp(options);
      hasShown = true;
      const result = await useCode(shown, options).finally(shown.close);
      if (typeof result === 'object') return result;
      waitMs = 0;
      if (result === 'guessed') {
        waitMs = guessWaitMs;
        guessWaitMs = Math.min(guessWaitMs * 2 || RETRY_MS, LONGEST_WAIT_MS);
      }
    } catch (error) {
      // The user hears at once that the first code can't be had. Later ones are tried again.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- It can abort meanwhile.
      if (!hasShown && !signal.aborted && !(error instanceof HandleTaken)) throw error;
      waitMs = RETRY_MS;
    }
  }
  return null;
}

export interface FoundPc extends OtherPc {
  /** Ends when the new PC or `signal` ends it. */
  pipe: PcLink;
}

/** Finds the PC that shows `code`, which learns the name of this one. */
export async function findPc(
  code: string,
  { relayUrl, name, signal }: Pick<ShowOptions, 'relayUrl' | 'name' | 'signal'>,
): Promise<FoundPc> {
  const { address, password } = readCode(code);
  const { publicKey } = await addressKey(address);
  const { pipe } = await openPipe({
    relayUrl,
    address,
    pin: await fingerprint(publicKey),
    name: 'The new PC',
    nobodyThere: 'No PC shows this code now. Type the one that the new PC shows.',
  });
  const close = pipe.close.bind(pipe);
  const deadline = setTimeout(close, ANSWER_MS);
  signal.addEventListener('abort', close);
  try {
    signal.throwIfAborted();
    const cpace = new Cpace('initiator', inputsFor(password, pipe));
    pipe.send({ share: encodeBase64(cpace.share) });
    const { share } = wire.codeShareSchema.parse(await pipe.next());
    const proofs = cpace.proofs(decodeBase64(share));
    pipe.send({ proof: encodeBase64(proofs.own) });
    const found = wire.codeShownBySchema.parse(await pipe.next());
    if (!isProof(found.proof, proofs.theirs)) throw new Error('The proof is wrong.');
    pipe.send({ name });
    return { name: found.name, kind: found.kind, pipe };
  } catch {
    close();
    throw new Error('This code is not right. Type the one that the new PC shows now.');
  } finally {
    clearTimeout(deadline);
  }
}
