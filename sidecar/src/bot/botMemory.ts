import { randomUUID } from 'node:crypto';
import { BOT_MEMORY_LIMIT, type BotMemory } from '@droidex/protocol';

// What Bot keeps across conversations. Home writes it with its memory tools and
// the user edits it in Customize. All of it leads every Home prompt, so it has
// one size limit, and a full memory asks Home to tidy instead of dropping
// something on its own.

type MemoryItem = BotMemory['items'][number];

/** The items as they would stand; undefined when they are over the limit. */
function withinLimit(items: MemoryItem[]): MemoryItem[] | undefined {
  const size = items.reduce((total, { text }) => total + text.length, 0);
  return size > BOT_MEMORY_LIMIT ? undefined : items;
}

/** Adds an item, or replaces the one with this id. The same words twice are one item. */
export function remember(memory: BotMemory, text: string, id: string | undefined, now: number) {
  const current = memory.items.find((item) =>
    id === undefined ? item.text === text : item.id === id,
  );
  if (id !== undefined && !current)
    throw new Error(`There is no memory ${id}. Leave id out to save a new one.`);
  if (current?.text === text) return current.id;
  const saved = { id: current?.id ?? `m_${randomUUID().slice(0, 8)}`, text, at: now };
  const items = withinLimit([...memory.items.filter(({ id }) => id !== saved.id), saved]);
  if (!items)
    throw new Error(
      'Your memory is full, so this was not saved. Shorten or forget what no longer matters, then save it again.',
    );
  memory.items = items;
  memory.revision += 1;
  return saved.id;
}

export function forget(memory: BotMemory, id: string): void {
  const items = memory.items.filter((item) => item.id !== id);
  if (items.length === memory.items.length) throw new Error(`There is no memory ${id}.`);
  memory.items = items;
  memory.revision += 1;
}

/** The user's edit: exactly these items. One left as it was keeps its time. Undefined over the limit. */
export function editedMemory(
  memory: BotMemory,
  edits: readonly { id?: string; text: string }[],
  now: number,
): MemoryItem[] | undefined {
  return withinLimit(
    edits.map(({ id = `m_${randomUUID().slice(0, 8)}`, text }) => {
      const current = memory.items.find((item) => item.id === id);
      return current?.text === text ? current : { id, text, at: now };
    }),
  );
}
