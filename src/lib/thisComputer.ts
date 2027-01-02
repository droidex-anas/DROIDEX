import { isRemoteClient } from './desktop';

/** What the app calls the computer it runs on. A paired browser shows the laptop's own screens. */
export function thisComputer(): string {
  if (isRemoteClient()) return 'your laptop';
  const { userAgent } = navigator;
  if (userAgent.includes('Mac OS X')) return 'this Mac';
  return userAgent.includes('Windows') ? 'this PC' : 'this computer';
}
