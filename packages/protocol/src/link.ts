import { isRecord } from './record.js';

export const PC_KINDS = ['computer', 'worker'] as const;
export type PcKind = (typeof PC_KINDS)[number];

export const LINK_JOIN_TTL_MS = 10 * 60_000;
export const LINK_IDLE_CLOSE_MS = 5 * 60_000;
export const LINK_MAX_AGE_MS = 24 * 60 * 60_000;
export const LINK_MAX_MESSAGE_BYTES = 256 * 1024;
export const LINK_MAX_ANSWER_BYTES = 256 * 1024;
export const LINK_SMALL_MESSAGE_BYTES = 4 * 1024;
export const LINK_MAX_INFLIGHT_CALLS = 32;
export const LINK_MAX_LIST_ENTRIES = 256;
export const LINK_NAME_MAX_LENGTH = 40;

// At most half the relay's 1 MiB/s limit so links leave room for other traffic.
export const LINK_SEND_LIMITS = {
  bytesPerSecond: 512 * 1024,
  framesPerSecond: 200,
} as const;

export const PC_ADDRESS_PATTERN = /^pc-[0-9a-f]{26}$/;
export const PC_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const PC_NAME_PATTERN = /^[A-Za-z0-9 _.'()-]{1,40}$/;
export const LINK_CALL_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
export const LINK_SECRET_PATTERN = /^[A-Za-z0-9_-]{24,128}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{64,256}$/;
const KEY_COORD_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

export interface PcInfo {
  id: string;
  key: PublicJwk;
  name: string;
  kind: PcKind;
  address: string;
}

export interface PcAddEntry {
  type: 'add';
  id: string;
  key: PublicJwk;
  name: string;
  kind: PcKind;
  address: string;
  addedAt: number;
  addedBy: string;
  signature: string;
}

export interface PcRemoveEntry {
  type: 'remove';
  targetId: string;
  removedAt: number;
  removedBy: string;
  signature: string;
}

export interface SignedPcList {
  adds: PcAddEntry[];
  removes: PcRemoveEntry[];
}

export interface LinkHelloMessage {
  type: 'hello';
  pc: PcInfo;
  signature: string;
  joinSecret?: string;
}

export interface LinkWelcomeMessage {
  type: 'welcome';
  pc: PcInfo;
  as: PcKind;
  list: SignedPcList;
  mayControl: boolean;
}

export interface LinkPendingMessage {
  type: 'pending';
  pc: PcInfo;
  message: string;
}

export interface LinkCallMessage {
  type: 'call';
  id: string;
  method: string;
  args: unknown;
}

export interface LinkProgressMessage {
  type: 'progress';
  id: string;
  value: unknown;
}

export type LinkResultMessage =
  | { type: 'result'; id: string; ok: true; value: unknown }
  | { type: 'result'; id: string; ok: false; error: string };

export type LinkWireMessage =
  | LinkHelloMessage
  | LinkWelcomeMessage
  | LinkPendingMessage
  | LinkCallMessage
  | LinkProgressMessage
  | LinkResultMessage;

export interface PingInput {
  sentAt?: number;
}

export interface PingOutput {
  pong: true;
  at: number;
  from: string;
}

export interface ListSyncInput {
  list: SignedPcList;
  mayControl?: boolean;
}

export interface ListSyncOutput {
  list: SignedPcList;
  mayControl: boolean;
}

export interface ParsedJoinLink {
  address: string;
  id: string;
  secret: string;
}

const textEncoder = new TextEncoder();

export function linkByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function assertMessageSize(value: unknown, maxBytes = LINK_MAX_MESSAGE_BYTES): string {
  const encoded = JSON.stringify(value);
  if (linkByteLength(encoded) > maxBytes) {
    throw new Error(`Message exceeds the ${String(Math.round(maxBytes / 1024))} KiB link limit.`);
  }
  return encoded;
}

export function isPcKind(value: unknown): value is PcKind {
  return value === 'computer' || value === 'worker';
}

export function parsePcName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('PC name must be text.');
  const trimmed = value.trim();
  if (!PC_NAME_PATTERN.test(trimmed)) {
    throw new Error(
      'PC name must be 1 to 40 letters, numbers, spaces, or basic punctuation (no shell characters).',
    );
  }
  return trimmed;
}

export function parsePublicJwk(value: unknown): PublicJwk {
  if (
    !isRecord(value) ||
    value.kty !== 'EC' ||
    value.crv !== 'P-256' ||
    typeof value.x !== 'string' ||
    typeof value.y !== 'string' ||
    'd' in value ||
    !KEY_COORD_PATTERN.test(value.x) ||
    !KEY_COORD_PATTERN.test(value.y)
  ) {
    throw new Error('Invalid P-256 public key.');
  }
  return { kty: 'EC', crv: 'P-256', x: value.x, y: value.y };
}

export function parsePcInfo(value: unknown): PcInfo {
  if (!isRecord(value)) throw new Error('Invalid PC info.');
  if (typeof value.id !== 'string' || !PC_ID_PATTERN.test(value.id)) {
    throw new Error('Invalid PC id.');
  }
  if (typeof value.address !== 'string' || !PC_ADDRESS_PATTERN.test(value.address)) {
    throw new Error('Invalid PC address.');
  }
  if (!isPcKind(value.kind)) throw new Error('Invalid PC kind.');
  return {
    id: value.id,
    key: parsePublicJwk(value.key),
    name: parsePcName(value.name),
    kind: value.kind,
    address: value.address,
  };
}

export function parsePcAddEntry(value: unknown): PcAddEntry {
  if (!isRecord(value) || value.type !== 'add') throw new Error('Invalid add entry.');
  const info = parsePcInfo(value);
  if (typeof value.addedAt !== 'number' || !Number.isFinite(value.addedAt) || value.addedAt < 0) {
    throw new Error('Invalid addedAt timestamp.');
  }
  if (typeof value.addedBy !== 'string' || !PC_ID_PATTERN.test(value.addedBy)) {
    throw new Error('Invalid addedBy id.');
  }
  if (typeof value.signature !== 'string' || !SIGNATURE_PATTERN.test(value.signature)) {
    throw new Error('Invalid add entry signature.');
  }
  return {
    type: 'add',
    ...info,
    addedAt: value.addedAt,
    addedBy: value.addedBy,
    signature: value.signature,
  };
}

function requirePattern(value: unknown, pattern: RegExp, message: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(message);
  return value;
}

function requireTimestamp(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(message);
  return value;
}

export function parsePcRemoveEntry(value: unknown): PcRemoveEntry {
  if (!isRecord(value) || value.type !== 'remove') throw new Error('Invalid remove entry.');
  return {
    type: 'remove',
    targetId: requirePattern(value.targetId, PC_ID_PATTERN, 'Invalid targetId.'),
    removedAt: requireTimestamp(value.removedAt, 'Invalid removedAt timestamp.'),
    removedBy: requirePattern(value.removedBy, PC_ID_PATTERN, 'Invalid removedBy id.'),
    signature: requirePattern(value.signature, SIGNATURE_PATTERN, 'Invalid remove entry signature.'),
  };
}

export function parseSignedPcList(value: unknown): SignedPcList {
  if (!isRecord(value) || !Array.isArray(value.adds) || !Array.isArray(value.removes)) {
    throw new Error('Invalid signed PC list.');
  }
  if (value.adds.length + value.removes.length > LINK_MAX_LIST_ENTRIES) {
    throw new Error('Signed PC list exceeds entry limit.');
  }
  return {
    adds: value.adds.map(parsePcAddEntry),
    removes: value.removes.map(parsePcRemoveEntry),
  };
}

export function parseJoinLink(raw: string): ParsedJoinLink {
  const trimmed = raw.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid join link. Ask the other computer to create a fresh invite link.');
  }
  const [address, id, secret] = parts;
  if (
    !PC_ADDRESS_PATTERN.test(address) ||
    !PC_ID_PATTERN.test(id) ||
    !LINK_SECRET_PATTERN.test(secret)
  ) {
    throw new Error('Invalid join link. Ask the other computer to create a fresh invite link.');
  }
  return { address, id, secret };
}

export function parsePingInput(value: unknown): PingInput {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new Error('Invalid ping input.');
  if (value.sentAt !== undefined) {
    if (typeof value.sentAt !== 'number' || !Number.isFinite(value.sentAt)) {
      throw new Error('Invalid ping timestamp.');
    }
    return { sentAt: value.sentAt };
  }
  return {};
}

export function parseListSyncInput(value: unknown): ListSyncInput {
  if (!isRecord(value)) throw new Error('Invalid list.sync input.');
  const list = parseSignedPcList(value.list);
  if (value.mayControl !== undefined && typeof value.mayControl !== 'boolean') {
    throw new Error('Invalid mayControl value.');
  }
  return value.mayControl === undefined ? { list } : { list, mayControl: value.mayControl };
}

function parseHello(value: Record<string, unknown>): LinkHelloMessage {
  const hello: LinkHelloMessage = {
    type: 'hello',
    pc: parsePcInfo(value.pc),
    signature: requirePattern(value.signature, SIGNATURE_PATTERN, 'Invalid hello signature.'),
  };
  if (value.joinSecret !== undefined) {
    hello.joinSecret = requirePattern(value.joinSecret, LINK_SECRET_PATTERN, 'Invalid join secret.');
  }
  return hello;
}

function parseWelcome(value: Record<string, unknown>): LinkWelcomeMessage {
  if (!isPcKind(value.as)) throw new Error('Invalid welcome kind.');
  if (typeof value.mayControl !== 'boolean') throw new Error('Invalid welcome mayControl.');
  return {
    type: 'welcome',
    pc: parsePcInfo(value.pc),
    as: value.as,
    list: parseSignedPcList(value.list),
    mayControl: value.mayControl,
  };
}

function parseResult(value: Record<string, unknown>): LinkResultMessage {
  const id = requirePattern(value.id, LINK_CALL_ID_PATTERN, 'Invalid result call id.');
  if (value.ok === true) return { type: 'result', id, ok: true, value: value.value };
  if (value.ok === false && typeof value.error === 'string') {
    return { type: 'result', id, ok: false, error: value.error.slice(0, 1000) };
  }
  throw new Error('Invalid result message.');
}

function parseCall(value: Record<string, unknown>): LinkCallMessage {
  const id = requirePattern(value.id, LINK_CALL_ID_PATTERN, 'Invalid call id.');
  if (typeof value.method !== 'string' || value.method.length === 0 || value.method.length > 80) {
    throw new Error('Invalid call method.');
  }
  return { type: 'call', id, method: value.method, args: value.args };
}

function parsePending(value: Record<string, unknown>): LinkPendingMessage {
  if (typeof value.message !== 'string' || value.message.length > 500) {
    throw new Error('Invalid pending message.');
  }
  return { type: 'pending', pc: parsePcInfo(value.pc), message: value.message };
}

const WIRE_PARSERS: Record<string, (value: Record<string, unknown>) => LinkWireMessage> = {
  hello: parseHello,
  welcome: parseWelcome,
  pending: parsePending,
  call: parseCall,
  progress: (value) => ({
    type: 'progress',
    id: requirePattern(value.id, LINK_CALL_ID_PATTERN, 'Invalid progress call id.'),
    value: value.value,
  }),
  result: parseResult,
};

export function parseLinkWireMessage(value: unknown): LinkWireMessage {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new Error('Invalid link message.');
  }
  const parser = Object.hasOwn(WIRE_PARSERS, value.type) ? WIRE_PARSERS[value.type] : undefined;
  if (!parser) throw new Error(`Unknown link message type: ${value.type}`);
  return parser(value);
}
