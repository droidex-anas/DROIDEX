import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { git } from '../../gitWorktrees.js';
import { mayHoldSecret } from './taskSignals.js';

const MOST_FILES = 10;
/** One area with many matches must not hide the others. */
const MOST_OF_A_FOLDER = 2;
const MOST_FOLDERS = 4;
const LINES_OF_EACH = 3;
const LONGEST_LINE = 160;
/** Written by tools, or too common to say anything. */
const NOT_THESE = [
  ':!*.lock',
  ':!*lock.json',
  ':!*.min.*',
  ':!*.map',
  ':!*.svg',
  ':!*.snap',
  ':(exclude,glob)**/.env*',
];

/** What a search of the repository's tracked files finds for these lower-case words, the best matches first. */
export async function repositoryFacts(
  repository: string,
  words: readonly string[],
): Promise<string[]> {
  if (words.length === 0 || !existsSync(join(repository, '.git'))) return [];
  const paths = linesOf(await git(repository, ['ls-files', '--', ...NOT_THESE]));
  const scores = new Map<string, number>();
  const folders = new Map<string, number>();
  const add = (to: Map<string, number>, name: string, points: number) =>
    to.set(name, (to.get(name) ?? 0) + points);
  for (const word of words) {
    const counts = new Map(
      (await grep(repository, ['-c', '-e', word, '--', ...NOT_THESE])).map((line) => {
        const colon = line.lastIndexOf(':');
        return [line.slice(0, colon), Number(line.slice(colon + 1))];
      }),
    );
    // A word that is in every file says nothing about any of them.
    const weight = Math.log((paths.length + 1) / (counts.size + 1));
    for (const folder of new Set(paths.map(dirname)))
      if (basename(folder).toLowerCase().includes(word)) add(folders, folder, weight);
    for (const path of paths) {
      const said = Math.min((counts.get(path) ?? 0) / 20, 1);
      const matches = (path.toLowerCase().includes(word) ? 3 : 0) + (said > 0 ? 1 + said : 0);
      if (matches > 0) add(scores, path, matches * weight);
    }
  }
  const best: string[] = [];
  for (const path of ranked(scores)) {
    const neighbours = best.filter((other) => dirname(other) === dirname(path)).length;
    if (neighbours < MOST_OF_A_FOLDER) best.push(path);
    if (best.length === MOST_FILES) break;
  }
  if (best.length === 0) return [];
  const matches = await grep(repository, [
    '-n',
    '-m',
    String(LINES_OF_EACH),
    ...words.flatMap((word) => ['-e', word]),
    '--',
    ...best.map((path) => `:(literal)${path}`),
  ]);
  const files = best.map((path) => {
    const lines = matches
      .filter((line) => line.startsWith(`${path}:`) && !mayHoldSecret(line))
      .map((line) => `  ${line.slice(path.length + 1).slice(0, LONGEST_LINE)}`);
    return [path, ...lines].join('\n');
  });
  const named = ranked(folders).slice(0, MOST_FOLDERS);
  return [...named.map((folder) => `${folder}/ (a folder)`), ...files];
}

const ranked = (scores: ReadonlyMap<string, number>): string[] =>
  [...scores]
    .filter(([, score]) => score > 0)
    .sort(([, left], [, right]) => right - left)
    .map(([name]) => name);

const linesOf = (output: string): string[] => output.split(/\r?\n/).filter(Boolean);

async function grep(repository: string, args: string[]): Promise<string[]> {
  try {
    return linesOf(await git(repository, ['grep', '-I', '-i', '-F', ...args]));
  } catch (error) {
    // It says 1 when nothing matches.
    if ((error as { code?: unknown }).code === 1) return [];
    throw error;
  }
}
