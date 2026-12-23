import { z } from 'zod';

const MAX_TEXT_CHARS = 24_000;

interface Node {
  ref_id?: string | undefined;
  role: string;
  name?: string | undefined;
  value?: string | undefined;
  description?: string | undefined;
  states?: string[] | undefined;
  children_count?: number | undefined;
  subtree_truncated?: boolean | undefined;
  children?: Node[] | undefined;
}

const nodeSchema: z.ZodType<Node> = z.lazy(() =>
  z.object({
    ref_id: z.string().optional(),
    role: z.string(),
    name: z.string().optional(),
    value: z.string().optional(),
    description: z.string().optional(),
    states: z.array(z.string()).optional(),
    children_count: z.number().optional(),
    subtree_truncated: z.boolean().optional(),
    children: z.array(nodeSchema).optional(),
  }),
);
const snapshotSchema = z.object({
  snapshot_id: z.string(),
  window: z.object({ id: z.string() }).nullish(),
  tree: nodeSchema,
});

export interface Snapshot {
  id: string;
  /** The window it shows; absent for a menu or another surface of its own. */
  windowId?: string | undefined;
  /** One line per element, indented: `button "Save" [e5] (disabled)`. */
  text: string;
  /** What each ref names, for the approval card. */
  labels: Map<string, string>;
}

export function readSnapshot(data: unknown, surface?: string): Snapshot {
  const { snapshot_id: id, window, tree } = snapshotSchema.parse(data);
  const labels = new Map<string, string>();
  const lines: string[] = [];
  const add = (node: Node, depth: number) => {
    // Every app's menu bar holds the Apple menu, which can lock, restart and log out the Mac.
    if (surface === 'menubar' && node.name === 'Apple') return;
    // agent-desktop qualifies a ref with its snapshot, which every ref here shares.
    const ref = node.ref_id?.split(':').at(-1);
    const name = node.name ?? node.description;
    const value = node.value === name ? undefined : node.value;
    const said = Boolean(ref ?? name ?? value);
    // macOS calls nearly everything collapsed, so only the opposite says something.
    const states = node.states?.filter((state) => state !== 'collapsed');
    if (ref) labels.set(ref, name ? JSON.stringify(name) : node.role);
    if (said) {
      const isCut = node.subtree_truncated ?? node.children_count !== undefined;
      lines.push(
        [
          '  '.repeat(depth) + node.role,
          name && JSON.stringify(name),
          value && `= ${JSON.stringify(value)}`,
          ref && `[${ref}]`,
          states?.length && `(${states.join(', ')})`,
          isCut && '… more inside',
        ]
          .filter(Boolean)
          .join(' '),
      );
    }
    // An element that says nothing would only cost a line.
    for (const child of node.children ?? []) add(child, said ? depth + 1 : depth);
  };
  add(tree, 0);
  const text = lines.join('\n');
  return {
    id,
    windowId: window?.id,
    labels,
    text:
      text.length > MAX_TEXT_CHARS
        ? `${text.slice(0, text.lastIndexOf('\n', MAX_TEXT_CHARS))}\n… cut here. Read one part with its ref.`
        : text,
  };
}
