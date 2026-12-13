// A command run with a secret may print it back, plainly or in a common
// encoding (a curl -v Authorization header, a JSON dump, a URL). Each such
// spelling is replaced before the output reaches the agent. This guards
// against accidents: a program that holds the value can always disguise it,
// which is why every run waits for the user's approval of the exact command.

export interface SecretScrubber {
  scrub(text: string): string;
  /** Drops a tail that could be the start of a secret cut off by truncation. */
  trimPartialTail(text: string): string;
  /** The longest spelling, so a reader can keep that much past its cap. */
  readonly longest: number;
}

export function secretScrubber(secrets: Record<string, string>): SecretScrubber {
  const spellings = new Map<string, string>();
  for (const [name, value] of Object.entries(secrets)) {
    for (const spelling of encodings(value)) {
      if (spelling && !spellings.has(spelling)) spellings.set(spelling, name);
    }
  }
  // Longest first, so a value inside a longer spelling of another is not
  // replaced first and leave the rest of the longer one behind.
  const ordered = [...spellings.keys()].sort((a, b) => b.length - a.length);
  const pattern = ordered.length ? new RegExp(ordered.map(escapeRegExp).join('|'), 'g') : null;
  const longest = ordered[0]?.length ?? 0;

  return {
    longest,
    scrub(text) {
      if (!pattern) return text;
      return text.replace(pattern, (match) => `[secret ${spellings.get(match) ?? ''}]`);
    },
    trimPartialTail(text) {
      for (let length = Math.min(longest - 1, text.length); length > 0; length -= 1) {
        const tail = text.slice(text.length - length);
        if (ordered.some((spelling) => spelling.startsWith(tail)))
          return text.slice(0, text.length - length);
      }
      return text;
    },
  };
}

function encodings(raw: string): string[] {
  // As the command receives it: a lone surrogate arrives as U+FFFD.
  const bytes = Buffer.from(raw, 'utf8');
  const value = bytes.toString('utf8');
  const base64 = bytes.toString('base64');
  const base64Url = bytes.toString('base64url');
  const hex = bytes.toString('hex');
  return [
    value,
    base64,
    base64.replace(/=+$/, ''),
    base64Url,
    `${base64Url}${'='.repeat((4 - (base64Url.length % 4)) % 4)}`,
    hex,
    hex.toUpperCase(),
    encodeURIComponent(value),
    encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    JSON.stringify(value).slice(1, -1),
    // Base64 of the value when it starts partway into a group, as after
    // "user:" in a Basic auth header. The edge groups depend on the bytes
    // around it, so only the middle is matched. Every saved value is at least
    // 8 bytes, which leaves a middle of 4 characters or more.
    ...(bytes.length >= 8 ? [1, 2].map((offset) => offsetBase64(bytes, offset)) : []),
  ];
}

function offsetBase64(bytes: Buffer, offset: number): string {
  return Buffer.concat([Buffer.alloc(offset), bytes])
    .toString('base64')
    .slice(4, -4);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
