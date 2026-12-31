// Every release ships its notes, so they open offline and always match the app.
const FILES = import.meta.glob<string>('/docs/releases/v*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

interface Release {
  version: string;
  /** The first thing the notes tell, for the list. */
  headline: string;
  notes: string;
}

/** Newest first, so the first is the version that runs. */
export const RELEASES: readonly Release[] = Object.entries(FILES)
  .map(([path, notes]) => ({
    version: path.slice(path.lastIndexOf('/v') + 2, -'.md'.length),
    headline: headline(notes),
    notes,
  }))
  .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));

// Notes open their bullets with a bold phrase; the oldest have plain ones.
function headline(notes: string): string {
  const point = /^- (.+)/m.exec(notes)?.[1] ?? '';
  const bold = /^\*\*(.+?)\*\*/.exec(point)?.[1];
  return (bold ?? point).replace(/\.$/, '');
}

/** The notes of a release this app does not have yet. */
export async function fetchReleaseNotes(version: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(
    `https://raw.githubusercontent.com/droidex-anas/DROIDEX/v${version}/docs/releases/v${version}.md`,
    { signal },
  );
  if (!response.ok) throw new Error(`Release notes returned HTTP ${String(response.status)}.`);
  return response.text();
}
