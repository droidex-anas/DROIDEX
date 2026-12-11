// Which inline code in a model's prose names a file the Review panel can open.
// "See `src/components/ChatView.tsx:42`" should be reachable; `npm ci`,
// `useState`, `console.log` and `either/or` should stay plain text, so the
// mention has to end in a file name rather than merely look like a path.

// A mention may end in the line it is about (and editors often add the column);
// Review opens whole files, so the suffix is trimmed off the path.
const LINE_SUFFIX = /:\d+(?::\d+)?$/;

export function stripFileLineSuffix(path: string): string {
  return path.replace(LINE_SUFFIX, '');
}

// Whitespace other than a plain space, plus shell and code punctuation: a
// command, a call, or a glob. A plain space is judged by where it falls, and a
// backslash is turned into a separator before this runs.
const NOT_A_PATH_CHAR = /[^\S ]|[*?"'`<>|(){}[\],;=$!]/;

// The one colon a path may carry.
const DRIVE_LETTER = /^[a-z]:/i;

// Extensions the Files preview can render inline or hand off externally. The
// text half mirrors electron/files.cjs; the binary half covers the document,
// image, media and archive files a repo commonly carries.
const FILE_EXTENSIONS = new Set([
  'txt',
  'text',
  'log',
  'md',
  'markdown',
  'mdx',
  'json',
  'json5',
  'jsonc',
  'csv',
  'tsv',
  'yaml',
  'yml',
  'xml',
  'html',
  'htm',
  'xhtml',
  'css',
  'scss',
  'sass',
  'less',
  'styl',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'pyi',
  'rb',
  'php',
  'go',
  'rs',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'java',
  'kt',
  'swift',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'lua',
  'pl',
  'r',
  'scala',
  'clj',
  'cljs',
  'ex',
  'exs',
  'erl',
  'hs',
  'ml',
  'mli',
  'fs',
  'fsi',
  'vim',
  'toml',
  'ini',
  'cfg',
  'conf',
  'config',
  'properties',
  'env',
  'editorconfig',
  'sql',
  'graphql',
  'gql',
  'diff',
  'patch',
  'lock',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'avif',
  'ico',
  'svg',
  'tif',
  'tiff',
  'heic',
  'pdf',
  'doc',
  'docx',
  'odt',
  'rtf',
  'xls',
  'xlsx',
  'ods',
  'ppt',
  'pptx',
  'zip',
  'tar',
  'gz',
  'tgz',
  'rar',
  '7z',
  'mp4',
  'mov',
  'webm',
  'mkv',
  'avi',
  'm4v',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'flac',
]);

function hasFileExtension(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && FILE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

// Repo files whose whole name identifies them, so no extension can. Drawn from
// the text filenames of the Files classifier in electron/files.cjs. "profile"
// is left out on purpose: as inline code it reads as the word, not the file.
// The dotted names are listed apart because without their dot they are
// ordinary words: "gitignore" in a sentence is prose, ".gitignore" is a file.
const WHOLE_NAME_FILES = new Set(['dockerfile', 'makefile', 'rakefile', 'gemfile', 'procfile']);

// Extensionless documents a repository keeps by convention.
const PROJECT_DOCUMENTS = new Set(
  'LICENSE README CHANGELOG NOTICE AUTHORS CONTRIBUTING CODEOWNERS'.split(' '),
);

const DOTFILE_NAMES = new Set([
  'prettierignore',
  'eslintignore',
  'dockerignore',
  'npmignore',
  'gitmodules',
  'editorconfig',
  'babelrc',
  'eslintrc',
  'prettierrc',
  'gitignore',
  'gitattributes',
  'npmrc',
  'yarnrc',
  'nvmrc',
  'bashrc',
  'zshrc',
]);

function namesWholeNameFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (WHOLE_NAME_FILES.has(lower)) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  return lower.startsWith('.') && DOTFILE_NAMES.has(lower.slice(1));
}

// A bare dotted name that reads as code or a product rather than a file: a
// runtime member whose last part is also a file extension (`console.log`,
// `process.env`), or a library named for its language (`Node.js`, `Next.js`).
const CODE_MEMBERS = new Set(['console.log', 'process.env', 'import.meta.env']);
const JS_LIBRARIES = new Set(
  'node next nuxt vue react express nest three d3 chart ember angular'.split(' '),
);

function readsAsCode(name: string): boolean {
  const lower = name.toLowerCase();
  return CODE_MEMBERS.has(lower) || (lower.endsWith('.js') && JS_LIBRARIES.has(lower.slice(0, -3)));
}

// Top-level domains a host may end in. None is also a file extension, so
// `install.sh` stays a file while `github.com/org/repo` and
// `example.com/docs` read as pages on a site.
const SITE_DOMAINS = new Set(
  'com org net io dev app ai co edu gov me xyz info site page cloud uk de eu'.split(' '),
);

/** Whether a path segment is a web host: `www.` something, or a name under a known domain. */
export function namesASiteHost(segment: string): boolean {
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(segment)) return false;
  const lower = segment.toLowerCase();
  return lower.startsWith('www.') || SITE_DOMAINS.has(lower.slice(lower.lastIndexOf('.') + 1));
}

// Inline code that cannot be a path at all: a command, a call, a glob, a URL or
// a command-line flag.
function couldBeAPath(mention: string): boolean {
  if (!mention || NOT_A_PATH_CHAR.test(mention)) return false;
  return !mention.includes('://') && !mention.startsWith('-');
}

// A space belongs inside a file name, never to the directories above it, and
// only a directory in front vouches for it: `src/My Component.tsx` is a path,
// while `see README.md` and `npm ci` stay prose.
function spaceSitsInsideTheFileName(segments: string[]): boolean {
  if (segments.length < 2) return !segments[0]?.includes(' ');
  return segments.slice(0, -1).every((directory) => !directory.includes(' '));
}

// The last segment names a file on its own: a known extension or a whole-name
// file (Dockerfile, .gitignore). A bare directory fails it.
export function namesAFileName(name: string): boolean {
  return hasFileExtension(name) || namesWholeNameFile(name);
}

/**
 * The file path an inline-code mention names, or null when it names something
 * else. A path ends in a known file name or extension, so directories, routes
 * and module names (`src/components`, `api/v1/users`, `next/font/google`) stay
 * plain, and so do pages on a site (`github.com/org/repo`) and bare dotted
 * names that read as code (`console.log`, `Node.js`).
 */
export function repoPathInProse(text: string): string | null {
  // A Windows mention names the same file; Review compares normalized paths.
  const mention = text.trim().replaceAll('\\', '/');
  if (!couldBeAPath(mention)) return null;
  const path = stripFileLineSuffix(mention);
  const drive = DRIVE_LETTER.exec(path)?.[0] ?? '';
  const body = path.slice(drive.length);
  if (!body || body.endsWith('/') || body.includes(':')) return null;
  const segments = body.split('/');
  if (!spaceSitsInsideTheFileName(segments)) return null;
  const name = segments.at(-1) ?? '';
  // A line number is only ever cited for a file.
  if (segments.length === 1 && path === mention && readsAsCode(name)) return null;
  if (namesASiteHost(segments[0])) return null;
  if (namesAFileName(name)) return path;
  // `LICENSE` alone reads as the word; under a directory or cited with a line
  // it is the file. Written in capitals, as the convention has it: `app/authors`
  // is a route.
  const placed = segments.length > 1 || path !== mention;
  return placed && PROJECT_DOCUMENTS.has(name) ? path : null;
}
