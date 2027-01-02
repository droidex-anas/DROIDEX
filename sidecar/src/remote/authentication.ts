import { timingSafeEqual } from 'node:crypto';
import { authenticatorUri, createTotpSecret } from '../../../packages/remote/src/index.js';
import { privateKeySchema } from './hostState.js';
import { createPushIdentity } from './push.js';
import {
  fingerprint,
  isRecord,
  publicKey,
  verifyIdentity,
  verifyTotp,
  type SecureChannel,
} from '../../../packages/remote/src/index.js';
import type { RemoteDevice } from '../../../packages/remote/src/desktop.js';
import type { Stored } from './hostState.js';

/** Lets one browser ask for approval without a code. Lives in memory only. */
export interface Invite {
  secret: string;
  expiresAt: number;
}

type Authentication =
  | { kind: 'trusted'; device: RemoteDevice }
  | { kind: 'returning'; id: string }
  | { kind: 'new'; id: string; key: JsonWebKey; name: string; invited: boolean }
  | { kind: 'locked' };

export async function authenticateDevice(
  state: Stored,
  channel: SecureChannel,
  value: unknown,
  isActive: () => boolean,
  isReturning: (id: string) => boolean = () => false,
  invite: Invite | null = null,
): Promise<Authentication> {
  if (
    !isRecord(value) ||
    value.type !== 'auth' ||
    typeof value.signature !== 'string' ||
    typeof value.deviceName !== 'string' ||
    value.deviceName.length > 80
  )
    return { kind: 'locked' };
  const key = publicKey(value.publicKey);
  if (!(await verifyIdentity(key, channel.challenge, value.signature)) || !isActive())
    return { kind: 'locked' };
  const id = await fingerprint(key);
  if (!isActive()) return { kind: 'locked' };
  const device = state.devices.find((item) => item.id === id && item.expiresAt > Date.now());
  if (device) {
    device.lastSeenAt = Date.now();
    device.name = value.deviceName.trim() || device.name;
    renewTrust(state, device);
    return { kind: 'trusted', device };
  }
  // Its key already passed a code, which cannot be used twice.
  if (isReturning(id)) return { kind: 'returning', id };
  const name = value.deviceName.trim() || 'Phone';
  // Ahead of the lock: wrong codes must not stop an invite, nor an old invite count as one.
  if (invite && invite.expiresAt > Date.now() && isSecret(value.invite, invite.secret))
    return { kind: 'new', id, key, name, invited: true };
  if (
    state.lockedUntil > Date.now() ||
    typeof value.code !== 'string' ||
    !state.secret ||
    !state.authenticatorReady
  )
    return { kind: 'locked' };
  if (state.lockedUntil && state.lockedUntil <= Date.now()) {
    state.failures = 0;
    state.lockedUntil = 0;
  }
  const step = await verifyTotp(state.secret, value.code, Date.now(), state.lastStep);
  if (!isActive()) return { kind: 'locked' };
  if (step === null) {
    state.failures = Math.min(5, state.failures + 1);
    if (state.failures === 5) state.lockedUntil = Date.now() + 15 * 60_000;
    return { kind: 'locked' };
  }
  state.lastStep = step;
  state.failures = 0;
  state.lockedUntil = 0;
  return { kind: 'new', id, key, name, invited: false };
}

function isSecret(value: unknown, secret: string): boolean {
  if (typeof value !== 'string') return false;
  const given = Buffer.from(value);
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Trust counts from a device's last visit, so one in regular use never needs a new code. */
export function renewTrust(state: Stored, device: RemoteDevice): void {
  const { trustDays } = state.settings;
  if (trustDays > 0) device.expiresAt = Date.now() + trustDays * 86_400_000;
}

/** The laptop's identity key, made the first time a username is claimed. */
export async function identityKey(state: Stored): Promise<JsonWebKey> {
  if (state.privateKey) return state.privateKey;
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  return crypto.subtle.exportKey('jwk', keys.privateKey);
}

export async function setupAuthenticator(state: Stored, save: () => Promise<void>) {
  if (state.settings.enabled) throw new Error('Turn off remote access before setup');
  if (!state.usernameClaimed) throw new Error('Claim your username first');
  if (state.authenticatorReady)
    throw new Error('Authenticator already configured. Reset pairing to replace it');
  if (!state.pushIdentity) {
    const generated = await createPushIdentity();
    state.pushIdentity = {
      ...generated,
      privateKey: privateKeySchema.parse(generated.privateKey),
    };
  }
  state.secret ??= createTotpSecret();
  await save();
  return {
    secret: state.secret,
    uri: authenticatorUri(state.settings.profile.username, state.secret),
  };
}
