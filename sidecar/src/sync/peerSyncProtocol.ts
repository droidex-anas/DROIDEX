import type { Teammate } from '@droidex/protocol';
import { teammateSchema } from '@droidex/protocol/wire';
import { z } from 'zod';

export const PEER_JSON_LIMIT = 16 * 1024 * 1024;
export const PEER_OBJECT_LIMIT = 64 * 1024 * 1024;
export const OBJECT_HASH = /^[a-f0-9]{64}$/;

const row = { id: z.string().min(1), updated_at: z.number() };
const count = z.number().int().nonnegative();

export const peerHelloSchema = z.object({
  protocolVersion: z.literal(1),
  deviceId: z.string().min(1),
  deviceName: z.string(),
  platform: z.string(),
  startedAt: z.number(),
});
export type PeerHello = z.infer<typeof peerHelloSchema>;

export const peerTeammateDigestSchema = z.object({
  id: z.string(),
  hash: z.string(),
  /** When this device last saw it change. Left out when that was before sync was set up. */
  updatedAt: z.number().optional(),
});
export type PeerTeammateDigest = z.infer<typeof peerTeammateDigestSchema>;

const peerMemoryDigestSchema = z.object({
  id: z.string(),
  updatedAt: z.number(),
  status: z.string(),
});
export type PeerMemoryDigest = z.infer<typeof peerMemoryDigestSchema>;

const peerArtifactDigestSchema = z.object({
  id: z.string(),
  updatedAt: z.number(),
  contentHash: z.string().nullish(),
  versionCount: count,
});
export type PeerArtifactDigest = z.infer<typeof peerArtifactDigestSchema>;

const peerSessionDigestSchema = z.object({
  appSessionId: z.string().min(1),
  providerSessionId: z.string(),
  updatedAt: z.number(),
  lineCount: count,
  tailHash: z.string(),
  teammateId: z.string().optional(),
  teammateOwn: z.boolean().optional(),
  sessionPurpose: z.string().optional(),
});
export type PeerSessionDigest = z.infer<typeof peerSessionDigestSchema>;

export const peerManifestSchema = z.object({
  deviceId: z.string().min(1),
  generatedAt: z.number(),
  teammates: z.array(peerTeammateDigestSchema),
  memories: z.array(peerMemoryDigestSchema),
  artifacts: z.array(peerArtifactDigestSchema),
  sessions: z.array(peerSessionDigestSchema),
});
export type PeerManifest = z.infer<typeof peerManifestSchema>;

export const peerSessionBundleSchema = z.object({
  appSessionId: z.string().min(1),
  providerSessionId: z.string(),
  summary: z.record(z.unknown()),
  settings: z.record(z.string()),
  fromLine: count,
  /** Lines in the sender's transcript, which `lines` need not reach. */
  totalLines: count,
  lines: z.array(z.string()),
  settingsJson: z.string().optional(),
});
export type PeerSessionBundle = z.infer<typeof peerSessionBundleSchema>;

export const peerMemoryRowSchema = z.object(row).passthrough();
export type PeerMemoryRow = z.infer<typeof peerMemoryRowSchema>;

export const peerArtifactBundleSchema = z.object({
  artifact: z.object(row).passthrough(),
  tags: z.array(z.object({ tag: z.string(), tag_lower: z.string() })),
  versions: z.array(z.object({ id: z.string(), version: z.number().int() }).passthrough()),
  objectHashes: z.array(z.string().regex(OBJECT_HASH)),
});
export type PeerArtifactBundle = z.infer<typeof peerArtifactBundleSchema>;

export const peerIdsSchema = z.object({ ids: z.array(z.string().min(1)).max(1000) });
export const peerTeammatesSchema = z.array(teammateSchema);

const originDeviceId = z.string().min(1);
export const peerWsMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), originDeviceId, hello: peerHelloSchema }),
  z.object({ type: z.literal('session.delta'), originDeviceId, bundle: peerSessionBundleSchema }),
  z.object({
    type: z.literal('memories.upsert'),
    originDeviceId,
    memories: z.array(peerMemoryRowSchema),
  }),
  z.object({
    type: z.literal('artifacts.upsert'),
    originDeviceId,
    artifacts: z.array(peerArtifactBundleSchema),
  }),
  z.object({
    type: z.literal('teammates.upsert'),
    originDeviceId,
    teammates: peerTeammatesSchema,
  }),
  /** Asks the receiver to fetch the sender's manifest and catch up with it. */
  z.object({ type: z.literal('manifest.request'), originDeviceId }),
  z.object({ type: z.literal('ping'), originDeviceId }),
  z.object({ type: z.literal('pong'), originDeviceId }),
]);
export type PeerWsMessage = z.infer<typeof peerWsMessageSchema>;

/** What sync needs from the stores. Rows keep their `updated_at` when written. */
export interface PeerSyncHost {
  listTeammates(): Promise<readonly Teammate[]>;
  mergeTeammates(incoming: readonly Teammate[]): Promise<boolean>;
  listMemoryDigests(): Promise<PeerMemoryDigest[]>;
  readMemories(ids: readonly string[]): Promise<PeerMemoryRow[]>;
  upsertMemories(rows: readonly PeerMemoryRow[]): Promise<number>;
  listArtifactDigests(): Promise<PeerArtifactDigest[]>;
  readArtifacts(ids: readonly string[]): Promise<PeerArtifactBundle[]>;
  upsertArtifacts(bundles: readonly PeerArtifactBundle[]): Promise<number>;
  hasObject(hash: string): Promise<boolean>;
  readObject(hash: string): Promise<Buffer | undefined>;
  writeObject(hash: string, data: Buffer): Promise<void>;
  listSessionDigests(): Promise<PeerSessionDigest[]>;
  /** Past the end, `lines` is empty and the rest is still filled in. */
  readSessionBundle(appSessionId: string, fromLine: number): Promise<PeerSessionBundle | undefined>;
  /** Whether it changed anything here. */
  ingestSessionDelta(bundle: PeerSessionBundle): Promise<boolean>;
}
