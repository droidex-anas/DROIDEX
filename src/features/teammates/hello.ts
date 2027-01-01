import type { Teammate } from '@droidex/protocol';

/** The first thing it says. One the user made says how to begin. */
export const helloOf = ({ name, hello }: Teammate): string =>
  hello ?? `Hi, I’m ${name}. Tell me what to start with, or tag me with @${name} in any chat.`;
