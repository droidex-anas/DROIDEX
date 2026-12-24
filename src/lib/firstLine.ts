/** The first line that says something, for a one-line summary of longer text. */
export function firstLine(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim()) ?? text;
  return line.trim();
}
