import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import { WINDOWS_POWERSHELL } from '../../computerUse/windowsPowershell.js';
import { numberValue, objectValue, stringValue } from '../../values.js';

const execFileAsync = promisify(execFile);
const KEYCHAIN_TIMEOUT_MS = 10_000;

// Prints the key's bytes as base64, or exits 1 when Windows holds no such credential.
const READ_WINDOWS_KEY = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DroidKey {
  [StructLayout(LayoutKind.Sequential)]
  struct Credential {
    public uint Flags, Type;
    public IntPtr TargetName, Comment;
    public long LastWritten;
    public uint BlobSize;
    public IntPtr Blob;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr credential);
  public static byte[] Read(string target) {
    IntPtr found;
    if (!CredRead(target, 1, 0, out found)) return null;
    try {
      var credential = (Credential)Marshal.PtrToStructure(found, typeof(Credential));
      if (credential.BlobSize == 0 || credential.Blob == IntPtr.Zero) return null;
      var bytes = new byte[credential.BlobSize];
      Marshal.Copy(credential.Blob, bytes, 0, bytes.Length);
      return bytes;
    } finally { CredFree(found); }
  }
}
'@
$bytes = [DroidKey]::Read('Factory CLI/auth-encryption-key')
if (-not $bytes) { exit 1 }
[Convert]::ToBase64String($bytes)
`;

export interface DroidLogin {
  accessToken: string;
  organizationId: string;
}

/** The stored access token ran out. It lasts a day, and only a running Droid renews it. */
export class ExpiredDroidLoginError extends Error {
  constructor() {
    super(
      "This account's Droid login has expired and Droid could not renew it. Check the connection, or sign in to Droid on this account again.",
    );
  }
}

export function hasDroidLogin(home: string): boolean {
  const factory = join(home, '.factory');
  return (
    existsSync(join(factory, 'auth.v2.loginkeychain')) ||
    existsSync(join(factory, 'auth.v2.keyring')) ||
    (existsSync(join(factory, 'auth.v2.file')) && existsSync(join(factory, 'auth.v2.key')))
  );
}

/**
 * The token a Droid login under `home` holds now. Droid seals its login with
 * AES-256-GCM and keeps the key in a file beside it, in Windows Credential
 * Manager, or in the macOS login Keychain, which Droid itself reads through
 * `security` as this does. The login is only read: `DroidRuntime.readLogin` has
 * Droid renew one that ran out.
 */
export async function readDroidLogin(
  home: string,
  { platform = process.platform, readWindowsKey = credentialManagerKey } = {},
): Promise<DroidLogin> {
  const factory = join(home, '.factory');
  const keychainSealed = join(factory, 'auth.v2.loginkeychain');
  const keyringSealed = join(factory, 'auth.v2.keyring');
  const fileSealed = join(factory, 'auth.v2.file');
  let unsealed: Promise<string>;
  if (platform === 'darwin' && existsSync(keychainSealed))
    unsealed = unsealWith(keychainSealed, keychainKey());
  else if (platform === 'win32' && existsSync(keyringSealed))
    unsealed = unsealKeyring(keyringSealed, readWindowsKey);
  else if (existsSync(fileSealed))
    unsealed = unsealWith(fileSealed, readFile(join(factory, 'auth.v2.key'), 'utf8'));
  else throw new Error('No Droid login is stored for this account.');
  let login: Record<string, unknown> | undefined;
  try {
    login = objectValue(JSON.parse(await unsealed));
  } catch (error) {
    throw new Error("This account's Droid login could not be read.", { cause: error });
  }
  const accessToken = stringValue(login?.access_token);
  const organizationId = stringValue(login?.active_organization_id);
  if (!accessToken || !organizationId)
    throw new Error("This account's Droid login has no organization token.");
  const expiresAt = tokenExpiry(accessToken);
  if (expiresAt !== undefined && expiresAt <= Date.now()) throw new ExpiredDroidLoginError();
  return { accessToken, organizationId };
}

async function keychainKey(): Promise<string> {
  const { stdout } = await execFileAsync(
    '/usr/bin/security',
    ['find-generic-password', '-s', 'Factory CLI', '-a', 'auth-encryption-key-security-cli', '-w'],
    { timeout: KEYCHAIN_TIMEOUT_MS },
  );
  return stdout;
}

async function credentialManagerKey(): Promise<string> {
  const encoded = Buffer.from(READ_WINDOWS_KEY, 'utf16le').toString('base64');
  const { stdout } = await execFileAsync(
    WINDOWS_POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { timeout: KEYCHAIN_TIMEOUT_MS, env: childEnv(), windowsHide: true },
  ).catch(() => {
    // Its own error would repeat the whole encoded script and anything printed.
    throw new Error('Windows Credential Manager did not give the Droid login key.');
  });
  return Buffer.from(stdout.trim(), 'base64').toString('utf8');
}

// Every home's login shares the Windows user's one key, and reading it takes a
// PowerShell start of about two seconds.
let windowsKey: Promise<string> | undefined;

function keepWindowsKey(read: () => Promise<string>): Promise<string> {
  const reading = read();
  windowsKey = reading;
  reading.catch(() => {
    if (windowsKey === reading) windowsKey = undefined;
  });
  return reading;
}

async function unsealKeyring(path: string, read: () => Promise<string>): Promise<string> {
  const kept = windowsKey;
  const [sealed, key] = await Promise.all([readFile(path, 'utf8'), kept ?? keepWindowsKey(read)]);
  try {
    return unseal(sealed, key);
  } catch (error) {
    if (!kept) throw error;
    // Signing in again can replace the key. A concurrent read may already have the new one.
    if (windowsKey === kept) windowsKey = undefined;
    return unseal(sealed, await (windowsKey ?? keepWindowsKey(read)));
  }
}

async function unsealWith(path: string, key: Promise<string>): Promise<string> {
  const [sealed, value] = await Promise.all([readFile(path, 'utf8'), key]);
  return unseal(sealed, value);
}

// `iv:tag:ciphertext`, each base64, sealed with the base64 key.
function unseal(sealed: string, key: string): string {
  const [iv, tag, ciphertext] = sealed
    .trim()
    .split(':')
    .map((part) => Buffer.from(part, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key.trim(), 'base64'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

// A JWT's `exp`, in milliseconds; undefined when the token does not say.
function tokenExpiry(token: string): number | undefined {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    );
    const seconds = numberValue(objectValue(payload)?.exp);
    return seconds === undefined ? undefined : seconds * 1000;
  } catch {
    return undefined;
  }
}
