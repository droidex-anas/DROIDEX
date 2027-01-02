// CPace (draft-irtf-cfrg-cpace-21, suite CPACE-RISTR255-SHA512) with the key confirmation of its
// section 10.4. Two sides find out whether they know the same password. Who doesn't know it can
// try one per run, and learns nothing that other passwords could be tried on afterwards.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { ristretto255, ristretto255_hasher } from '@noble/curves/ed25519.js';

const { Point } = ristretto255;
const DSI = 'CPaceRistretto255';
const SHA512_BLOCK_BYTES = 128;

type Bytes = string | Uint8Array;
type Role = 'initiator' | 'responder';

/** What both sides have to agree on. */
interface CpaceInputs extends Record<Role, string> {
  password: Bytes;
  channelId: Bytes;
  sessionId: Bytes;
}

const sha512 = (...parts: Uint8Array[]) =>
  createHash('sha512').update(Buffer.concat(parts)).digest();

/** `lv_cat` in the draft: each part after its length in LEB128. */
function withLengths(...parts: Bytes[]): Buffer {
  return Buffer.concat(
    parts.flatMap((part) => {
      const bytes = typeof part === 'string' ? Buffer.from(part) : part;
      const length: number[] = [];
      let rest = bytes.length;
      for (; rest > 127; rest >>= 7) length.push((rest & 127) | 128);
      return [Buffer.from([...length, rest]), bytes];
    }),
  );
}

function generatorFor({ password, channelId, sessionId }: CpaceInputs) {
  // Fills the first block of the hash, so that the work is the same for every password.
  const padding = SHA512_BLOCK_BYTES - 1 - withLengths(password).length - withLengths(DSI).length;
  const zeros = new Uint8Array(Math.max(0, padding));
  const hash = sha512(withLengths(DSI, password, zeros, channelId, sessionId));
  const generator = ristretto255_hasher.deriveToCurve?.(hash);
  if (!generator) throw new Error('ristretto255 has no element derivation');
  return generator;
}

/** Uniform below 2^252, as the draft recommends for this group. */
function randomScalar(): Uint8Array {
  const bytes = randomBytes(32);
  bytes[31] &= 0x0f;
  return bytes;
}

/** One side of one run. The initiator sends its share first. */
export class Cpace {
  readonly share: Uint8Array;
  private readonly scalar: bigint;
  constructor(
    private readonly role: Role,
    private readonly inputs: CpaceInputs,
    scalar = randomScalar(),
  ) {
    this.scalar = Point.Fn.fromBytes(scalar);
    this.share = generatorFor(inputs).multiply(this.scalar).toBytes();
  }

  /** `ISK` in the draft. Equal on both sides only if all inputs are. Throws for an invalid share. */
  key(theirShare: Uint8Array): Buffer {
    const point = Point.fromBytes(theirShare).multiply(this.scalar);
    if (point.is0()) throw new Error('Invalid share');
    return sha512(
      withLengths(`${DSI}_ISK`, this.inputs.sessionId, point.toBytes()),
      ...this.messages(theirShare),
    );
  }

  /** What this side sends to show that it has the key, and what the other one has to send. */
  proofs(theirShare: Uint8Array): { own: Buffer; theirs: Buffer } {
    const macKey = sha512(
      Buffer.from('CPaceMac'),
      Buffer.from(this.inputs.sessionId),
      this.key(theirShare),
    );
    const [initiator, responder] = this.messages(theirShare).map((message) =>
      createHmac('sha512', macKey).update(message).digest(),
    );
    return this.role === 'initiator'
      ? { own: initiator, theirs: responder }
      : { own: responder, theirs: initiator };
  }

  /** The initiator's first. The names tell them apart when a share is sent back to its sender. */
  private messages(theirShare: Uint8Array): [Buffer, Buffer] {
    const { role, share, inputs } = this;
    const [first, second] = role === 'initiator' ? [share, theirShare] : [theirShare, share];
    return [withLengths(first, inputs.initiator), withLengths(second, inputs.responder)];
  }
}
