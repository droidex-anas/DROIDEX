/** Below this the chat gets too thin beside the panel, so the panel goes over it. */
const CHAT_MIN_PX = 440;

/** A panel of rows, and one there is something to read or watch in, which takes about half. */
export const ROWS_PX = 360;
export const halfOf = (room: number) => Math.round(Math.min(720, Math.max(400, room * 0.52)));

/**
 * How a panel that wants this width sits beside a chat. On a phone it takes the
 * whole width, 0 being a chat not laid out yet.
 */
export function fitPanel(wanted: number, room: number): { width: number; overlay: boolean } {
  const width = room > 0 && room < CHAT_MIN_PX ? room : wanted;
  return { width, overlay: room - width < CHAT_MIN_PX };
}
