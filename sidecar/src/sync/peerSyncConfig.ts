import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { isRecord } from '@droidex/protocol';
import { z } from 'zod';
import { droidexHistoryDir, nonEmptyEnv } from '../droidexPaths.js';

/** Whether `ip` is in 100.64.0.0/10, the range Tailscale assigns from. */
export function isTailscaleIpv4(ip: string): boolean {
  if (!z.string().ip({ version: 'v4' }).safeParse(ip).success) return false;
  const [first, second] = ip.split('.').map(Number);
  return first === 100 && second !== undefined && second >= 64 && second <= 127;
}

export function detectTailscaleIpv4(): string | undefined {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .find(({ address, internal }) => !internal && isTailscaleIpv4(address))?.address;
}

const peerSyncConfigSchema = z
  .object({
    enabled: z.boolean(),
    deviceId: z.string().min(1).max(128),
    deviceName: z
      .string()
      .min(1)
      .default(() => hostname()),
    /** Found from the Tailscale interface when left out. */
    bindHost: z.string().optional(),
    port: z.number().int().min(0).max(65535).default(41790),
    secret: z.string().min(16),
    peers: z.array(
      z.object({
        name: z.string().optional(),
        url: z
          .string()
          .url()
          .regex(/^https?:\/\//, 'A peer URL starts with http:// or https://.'),
      }),
    ),
    allowAnyBind: z.boolean().optional(),
  })
  .superRefine(({ bindHost, allowAnyBind }, context) => {
    if (bindHost === undefined || allowAnyBind) return;
    if (bindHost === '127.0.0.1' || bindHost === '::1' || isTailscaleIpv4(bindHost)) return;
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['bindHost'],
      message: 'Peer sync binds only to loopback or a Tailscale address unless allowAnyBind is on.',
    });
  });

export type PeerSyncConfig = z.infer<typeof peerSyncConfigSchema>;

const peerSyncConfigPath = () =>
  nonEmptyEnv(process.env.DROIDEX_PEER_SYNC_CONFIG, join(droidexHistoryDir(), 'peer-sync.json'));

/** The saved config, or undefined when sync was never set up. An invalid one throws. */
export async function loadPeerSyncConfig(
  path = peerSyncConfigPath(),
): Promise<PeerSyncConfig | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
  return peerSyncConfigSchema.parse(JSON.parse(text));
}

/** Writes a first config with a new device ID and secret. It never replaces an existing one. */
export async function createInitialPeerSyncConfig(
  overrides: Partial<PeerSyncConfig> = {},
  path = peerSyncConfigPath(),
): Promise<PeerSyncConfig> {
  const config = peerSyncConfigSchema.parse({
    enabled: false,
    deviceId: randomUUID(),
    secret: randomBytes(32).toString('base64url'),
    peers: [],
    ...overrides,
  });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return config;
}
