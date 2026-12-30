import { desktopApi, isRemoteClient } from './desktop';
import type { MenuBarApi } from './desktopContract';

const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac OS X');

/** The macOS menu bar, or undefined on another system and in a paired browser. */
export function menuBarApi(): MenuBarApi | undefined {
  return isMac && !isRemoteClient() ? desktopApi()?.menuBar : undefined;
}
