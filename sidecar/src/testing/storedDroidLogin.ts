import type { DroidProfile } from '@droidex/protocol';
import { droidHome } from '../droidProfiles.js';
import { readDroidLogin, type DroidLogin } from '../providers/droid/droidLogin.js';

/** A login as it is stored. Unlike `DroidRuntime.readLogin`, it never starts Droid to renew one. */
export function storedDroidLogin(droidProfile?: DroidProfile): Promise<DroidLogin> {
  return readDroidLogin(droidHome(droidProfile));
}
