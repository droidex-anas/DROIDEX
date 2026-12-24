// The bot on its way between the welcome and its row in the sidebar, so you see
// where it went and where it comes from.

const FLIGHT_MS = 640;
/** How far it rises on the way, in px. */
const LIFT = 56;
const FRAMES = 24;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

/** Its row, unless the sidebar is folded away. */
export function sidebarRow(): { row: HTMLElement; icon: Element } | null {
  const row = document.querySelector<HTMLElement>('[data-bot-row]');
  const icon = row?.querySelector('.bot-glyph');
  const at = icon?.getBoundingClientRect();
  return row && icon && at && at.width > 0 && at.right > 0 ? { row, icon } : null;
}

/** From where it stands, up and over into something small. */
function overTo(from: DOMRect, to: DOMRect): Keyframe[] {
  const right = to.left + to.width / 2 - (from.left + from.width / 2);
  const down = to.top + to.height / 2 - (from.top + from.height / 2);
  return Array.from({ length: FRAMES + 1 }, (_, frame) => {
    const along = easeInOut(frame / FRAMES);
    const lift = LIFT * Math.sin(Math.PI * along);
    return {
      translate: `${String(right * along)}px ${String(down * along - lift)}px`,
      scale: String(1 + (to.width / from.width - 1) * along),
      opacity: along < 0.96 ? 1 : 0,
    };
  });
}

/** Into its row, which gives a little as it lands. */
export async function flyHome(face: Element): Promise<void> {
  const home = sidebarRow();
  if (!home) return;
  const { icon } = home;
  await face.animate(overTo(face.getBoundingClientRect(), icon.getBoundingClientRect()), {
    duration: FLIGHT_MS,
    fill: 'forwards',
  }).finished;
  icon.animate([{ scale: 1 }, { scale: 1.4 }, { scale: 0.92 }, { scale: 1 }], {
    duration: 420,
    easing: 'ease-out',
  });
}

/** Out of its row, to where the welcome has it. */
export function flyOut(face: Element): Animation | undefined {
  const home = sidebarRow();
  if (!home) return undefined;
  return face.animate(overTo(face.getBoundingClientRect(), home.icon.getBoundingClientRect()), {
    duration: FLIGHT_MS,
    direction: 'reverse',
  });
}
