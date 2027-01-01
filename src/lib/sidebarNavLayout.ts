import { getLocalStorage } from './localStorage';

/* Which of the sidebar's navigation rows show, and in what order. Hidden rows
   wait under More. Kept on this profile, like the sidebar's view options. */

export const NAV_ITEMS = [
  'pull-requests',
  'automations',
  'library',
  'teammates',
  'outside-secrets',
] as const;
export type NavItem = (typeof NAV_ITEMS)[number];

export interface NavLayout {
  order: NavItem[];
  hidden: NavItem[];
}

/** Waits under More until there is a teammate, or the user brings it out. */
const FIRST_HIDDEN: NavItem = 'teammates';

const STORAGE_KEY = 'droid-sidebar-nav';

function isNavItem(value: unknown): value is NavItem {
  return NAV_ITEMS.some((item) => item === value);
}

export function loadNavLayout(): NavLayout {
  const fallback = { order: [...NAV_ITEMS], hidden: [FIRST_HIDDEN] };
  try {
    const raw = getLocalStorage()?.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const value: unknown = JSON.parse(raw);
    if (
      !value ||
      typeof value !== 'object' ||
      !('order' in value) ||
      !Array.isArray(value.order) ||
      !('hidden' in value) ||
      !Array.isArray(value.hidden)
    ) {
      throw new Error('Invalid sidebar navigation layout.');
    }
    // A row this build does not know is dropped, and one added since the
    // layout was saved joins at the end, as a new layout has it.
    const order = new Set(value.order.filter(isNavItem));
    const hidden = new Set(value.hidden.filter(isNavItem));
    for (const item of NAV_ITEMS) {
      if (order.has(item)) continue;
      order.add(item);
      if (item === FIRST_HIDDEN) hidden.add(item);
    }
    return { order: [...order], hidden: [...hidden] };
  } catch (error) {
    console.error('Unable to load the sidebar navigation layout', error);
    return fallback;
  }
}

/** Whether the saved layout says where Teammates goes: the user's choice, or the first teammate's. */
export function isTeammatesPlaced(): boolean {
  return getLocalStorage()?.getItem(STORAGE_KEY)?.includes(`"${FIRST_HIDDEN}"`) ?? false;
}

/** Returns whether the layout was saved. */
export function saveNavLayout(layout: NavLayout): boolean {
  try {
    const storage = getLocalStorage();
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify(layout));
    return true;
  } catch {
    return false;
  }
}
