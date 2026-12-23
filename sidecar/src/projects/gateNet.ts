import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { GateKind } from '@droidex/protocol';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';

export type { GateKind };
type PromptGate = Exclude<GateKind, 'change-goal'> | 'git-risk';
export type GateClassification =
  | { kind: GateKind | 'git-risk' | 'unreadable'; reason: string }
  | { kind: 'none'; reason: null };

export interface GatePrompt {
  command?: string;
  filePaths?: readonly string[];
  toolKind?: 'shell' | 'delete' | 'edit' | 'read' | 'mcp' | 'other';
  mcpServer?: string;
  mcpTool?: string;
  toolName?: string;
}

export interface GateContext {
  worktree: string;
  cwd?: string;
  defaultBranch?: string;
  currentBranch?: string;
  branchForDir?: (dir: string) => string | undefined;
  /**
   * The branch made for this agent alone, when its Git work is its own to do: it
   * may rewrite that branch, reset its worktree and answer on its pull request.
   */
  ownBranch?: string;
  /** The URL of that pull request, once it is known. */
  ownPr?: string;
  /** Where else it keeps files of its own and may delete them, though never the whole folder. */
  ownFolders?: readonly string[];
  homeDir?: string;
}

const reasons = {
  'git-risk': 'May merge a pull request or branch.',
  'merge-to-main': 'May merge or push to a default branch.',
  deploy: 'May deploy, publish or start a release.',
  delete: 'May delete data outside the task worktree.',
  spend: 'May incur a charge or provision resources.',
  'send-outside': 'May send data outside the local environment.',
};

export function classifyGatePrompt(request: GatePrompt, context: GateContext): GateClassification {
  const command = request.command?.trim();
  const paths = request.filePaths?.filter((path) => path.trim()) ?? [];
  const name = [request.mcpTool, request.toolName].find((value) => value?.trim())?.trim();
  if (!command && !paths.length && !name) {
    return { kind: 'unreadable', reason: 'No readable command, file path or tool name.' };
  }
  if (request.toolKind === 'delete' && paths.some((path) => losesFiles(path, context))) {
    return { kind: 'delete', reason: reasons.delete };
  }
  const kind = mcpGate(request, name) ?? shellGate(command, context);
  return kind ? { kind, reason: reasons[kind] } : { kind: 'none', reason: null };
}

function mcpGate(request: GatePrompt, name?: string): PromptGate | undefined {
  if (!name) return;
  const namespaced =
    (!request.toolKind || request.toolKind === 'other') &&
    !request.command &&
    !request.filePaths?.length &&
    /[_-]/.test(name);
  if (
    !request.mcpTool &&
    !request.mcpServer &&
    request.toolKind !== 'mcp' &&
    !name.startsWith('mcp__') &&
    !namespaced
  ) {
    return;
  }
  const tokens: string[] =
    name
      .replace(/^(?:mcp__)?.+?__/, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  const read = /^(get|read|list|fetch|search|view|show|find|check|describe|count)$/;
  if (read.test(tokens[0]) || (namespaced && !name.includes('__') && read.test(tokens[1]))) return;
  if (tokens.includes('merge')) return 'git-risk';
  if (tokens.some((token) => ['delete', 'destroy', 'drop', 'purge'].includes(token)))
    return 'delete';
  if (tokens.includes('deploy') || tokens.includes('release')) return 'deploy';
  const spend = ['purchase', 'pay', 'payment', 'checkout', 'order', 'subscribe'];
  const send = ['send', 'post', 'reply', 'comment', 'publish', 'message', 'email', 'tweet'];
  if (tokens.some((token) => spend.includes(token))) return 'spend';
  if (
    tokens.some((token) => send.includes(token)) ||
    tokens.slice(-2).join('_') === 'create_issue'
  ) {
    return 'send-outside';
  }
}

function shellGate(command: string | undefined, context: GateContext): PromptGate | undefined {
  if (command)
    return shellSequenceGate(shellCommands(command), context, context.cwd ?? context.worktree);
}

function shellSequenceGate(
  commands: ShellCommand[],
  context: GateContext,
  cwd: string,
): PromptGate | undefined {
  let pipedFromPrevious = false;
  let sending = false;
  for (const { words, nested, fork } of commands) {
    const sharesCwd = !pipedFromPrevious && !fork;
    pipedFromPrevious = fork === 'pipe';
    for (const sequence of nested) {
      const kind = shellSequenceGate(sequence, context, cwd);
      if (kind === 'send-outside') sending = true;
      else if (kind) return kind;
    }
    const command = unwrap(words, context, cwd);
    if (!command) continue;
    const { tool, args, cwd: commandCwd } = command;
    if (tool === 'cd') {
      if (!sharesCwd) continue;
      const target = operands(args).at(0);
      cwd =
        target === undefined
          ? (context.homeDir ?? homedir())
          : resolvePath(target, context, commandCwd);
      continue;
    }
    let kind: PromptGate | undefined;
    if (shells.includes(tool)) {
      const index = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
      if (index < 0) continue;
      const script = args[index + 1] === '--' ? args[index + 2] : args[index + 1];
      if (script) kind = shellSequenceGate(shellCommands(script), context, commandCwd);
    } else {
      kind = classifyCommand(tool, args, context, commandCwd);
      if (tool === 'git' && checksOutDefault(args, context))
        context = { ...context, branchForDir: () => 'main' };
    }
    if (kind === 'send-outside') sending = true;
    else if (kind) return kind;
  }
  if (sending) return 'send-outside';
}

function resolvePath(path: string, context: GateContext, cwd: string): string {
  return resolve(
    cwd,
    path.replace(/^~(?=\/|$)/, () => context.homeDir ?? homedir()),
  );
}

function outside(
  path: string,
  context: GateContext,
  cwd = context.cwd ?? context.worktree,
): boolean {
  const target = resolvePath(path, context, cwd);
  return (
    target !== context.worktree && !pathWithin(canonicalPath(context.worktree), realPath(target))
  );
}

/** A link is deleted itself, and what lies behind one is where the link leads. */
function realPath(target: string): string {
  return join(canonicalPath(dirname(target)), basename(target));
}

/** Whether deleting `path` takes files that are not the agent's own. */
function losesFiles(
  path: string,
  context: GateContext,
  cwd = context.cwd ?? context.worktree,
): boolean {
  if (!outside(path, context, cwd)) return false;
  const real = realPath(resolvePath(path, context, cwd));
  return !context.ownFolders?.some((folder) => {
    const [name, ...rest] = relative(canonicalPath(folder), real).split(sep);
    // A pattern right under it matches what others keep there too.
    return !['', '..'].includes(name) && (rest.length > 0 || !/[*?[{]/.test(name));
  });
}

const shells = ['sh', 'bash', 'zsh'];
const heredocStart = /^<(-?)[ \t]*(['"]?)([\w.-]+)\2/;

interface Heredoc {
  end: string;
  /** `<<-` lets tabs stand before its lines. */
  isIndented: boolean;
  /** The shell fills in its substitutions. */
  expands: boolean;
}

interface ShellCommand {
  words: string[];
  nested: ShellCommand[][];
  fork?: 'pipe' | 'background';
}

// A substitution or parenthesized group has its own quotes and working directory.
// Where a command's output goes is no word of it.
function shellCommands(source: string): ShellCommand[] {
  let i = 0;
  function sequence(end?: ')' | '`'): ShellCommand[] {
    const commands: ShellCommand[] = [];
    let words: string[] = [];
    let nested: ShellCommand[][] = [];
    let word: string | undefined;
    let quote = '';
    let redirects = false;
    let heredocs: Heredoc[] = [];
    const append = (text: string) => {
      word = (word ?? '') + text;
    };
    const finishWord = () => {
      if (word === undefined) return;
      if (!redirects) words.push(word);
      redirects = false;
      word = undefined;
    };
    const finishCommand = (fork?: ShellCommand['fork']) => {
      finishWord();
      redirects = false;
      if (words.length || nested.length) commands.push({ words, nested, fork });
      words = [];
      nested = [];
    };
    const readHeredoc = ({ end, isIndented, expands }: Heredoc) => {
      let at = i;
      for (const line of source.slice(i).split('\n')) {
        const text = isIndented ? line.replace(/^\t+/, '') : line;
        if (text === end || text.startsWith(`${end})`)) {
          const body = source.slice(i, at);
          i = at + line.length - text.length + end.length;
          // A shell that reads it, or that it is piped to, runs it.
          if (commands.some(({ words }) => words.some((name) => shells.includes(basename(name)))))
            commands.push({ words: [], nested: [shellCommands(body)] });
          else if (expands)
            for (const { nested } of shellCommands(`"${body.replaceAll('"', '\\"')}"`))
              commands.push({ words: [], nested });
          return;
        }
        at += line.length + 1;
      }
    };
    while (i < source.length) {
      const c = source[i++];
      const substitution = c === '`' || (c === '$' && source[i] === '(');
      if (c === quote) {
        quote = '';
      } else if (quote === "'") {
        append(c);
      } else if (c === '\\' && i < source.length) {
        const next = source[i++];
        if (next !== '\n') append(quote && !'\\$"`'.includes(next) ? '\\' + next : next);
      } else if (quote && !substitution) {
        append(c);
      } else if (c === end && !quote) {
        break;
      } else if (substitution) {
        // Preserve the argument slot without evaluating the substitution.
        append('$()');
        if (c === '$') i++;
        nested.push(sequence(c === '$' ? ')' : '`'));
      } else if (c === '(') {
        nested.push(sequence(')'));
      } else if (c === '"' || c === "'") {
        append('');
        quote = c;
      } else if (c === '#' && word === undefined) {
        while (i < source.length && source[i] !== '\n') i++;
      } else if (c === '>' || c === '<' || (c === '&' && source[i] === '>')) {
        // The number before it names a stream, and `<(` is a command of its own.
        if (word && /^\d+$/.test(word)) word = undefined;
        finishWord();
        const heredoc = c === '<' ? heredocStart.exec(source.slice(i)) : null;
        if (heredoc) {
          const [start, dash, quoted, delimiter] = heredoc;
          i += start.length;
          heredocs.push({ end: delimiter, isIndented: dash !== '', expands: quoted === '' });
          continue;
        }
        while (i < source.length && '<>&|'.includes(source[i])) i++;
        redirects = source[i] !== '(';
      } else if (';&|\n)'.includes(c)) {
        const pair = c + source[i];
        if (['&&', '||', '|&'].includes(pair)) i++;
        if (c === '|' && pair !== '||') finishCommand('pipe');
        else if (c === '&' && pair !== '&&') finishCommand('background');
        else finishCommand();
        if (c === '\n') {
          for (const heredoc of heredocs) readHeredoc(heredoc);
          heredocs = [];
        }
      } else if (/\s/.test(c)) {
        finishWord();
      } else {
        append(c);
      }
    }
    finishCommand();
    return commands;
  }
  return sequence();
}

const wrapperOptions = new Set([
  '-u',
  '--user',
  '--unset',
  '-g',
  '--group',
  '-C',
  '--chdir',
  '-p',
  '--package',
  '--from',
]);

function unwrap(words: string[], context: GateContext, cwd: string) {
  let i = 0;
  let packageRunner = false;
  while (i < words.length) {
    const word = words[i++];
    if (['if', 'then', 'elif', 'else', 'do', '{', '!'].includes(word)) continue;
    if (/^[a-z_]\w*=/i.test(word)) continue;
    const executable = basename(word);
    const tool: string = packageRunner ? executable.replace(/(?<=.)@[^@]+$/, '') : executable;
    const packageSubcommand =
      (tool === 'pnpm' && words[i] === 'dlx') || (tool === 'npm' && words[i] === 'exec');
    packageRunner = packageSubcommand || ['npx', 'bunx', 'uvx'].includes(tool);
    if (packageSubcommand) i++;
    if (!packageRunner && !['sudo', 'env', 'command', 'exec'].includes(tool)) {
      return { tool, args: words.slice(i), cwd };
    }
    while (words[i]?.startsWith('-')) {
      const flag = words[i++];
      if (flag === '--') break;
      if (tool === 'command' && /^-[a-z]*[vV]/.test(flag)) return;
      if (tool === 'env' && (flag === '-C' || flag === '--chdir')) {
        if (words[i]) cwd = resolvePath(words[i++], context, cwd);
      } else if (tool === 'env' && flag.startsWith('--chdir=')) {
        cwd = resolvePath(flag.slice('--chdir='.length), context, cwd);
      } else if (wrapperOptions.has(flag) || (tool === 'exec' && flag === '-a')) {
        i++;
      }
    }
  }
}

type CliArgument = { operand: string } | { flag: string; value?: string };

function* cliArguments(
  args: string[],
  valueFlags: readonly string[],
  groupedShort = false,
): Generator<CliArgument> {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      for (const operand of args.slice(i + 1)) yield { operand };
      return;
    }
    if (!arg.startsWith('-') || arg === '-') {
      yield { operand: arg };
    } else if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      if (equals >= 0) yield { flag: arg.slice(0, equals), value: arg.slice(equals + 1) };
      else yield { flag: arg, value: valueFlags.includes(arg) ? args[++i] : undefined };
    } else {
      for (let j = 1; j < arg.length; j++) {
        const flag = '-' + arg[j];
        if (valueFlags.includes(flag)) {
          const value = j + 1 < arg.length ? arg.slice(j + 1).replace(/^=/, '') : args[++i];
          yield { flag, value };
          break;
        }
        yield { flag: groupedShort ? flag : arg };
        if (!groupedShort) break;
      }
    }
  }
}

function operands(args: string[], valueFlags: readonly string[] = [], groupedShort = false) {
  return [...cliArguments(args, valueFlags, groupedShort)].flatMap((arg) =>
    'operand' in arg ? [arg.operand] : [],
  );
}

function git(args: string[], context: GateContext, cwd: string): PromptGate | undefined {
  let i = 0;
  while (args[i]?.startsWith('-')) {
    const flag = args[i++];
    if (flag === '-C' && i < args.length) cwd = resolvePath(args[i++], context, cwd);
    else if (flag.startsWith('-C') && flag.length > 2)
      cwd = resolvePath(flag.slice(2), context, cwd);
    else if (flag === '-c' || flag === '--git-dir' || flag === '--work-tree') i++;
  }
  const action = args[i++];
  const flags = args.slice(i);
  if (action === 'reset' && flags.includes('--hard')) {
    // On another branch it could drop commits that only that branch holds.
    const branch = branchAt(context, cwd) ?? context.ownBranch;
    if (!branch || branch !== context.ownBranch || outside('.', context, cwd)) return 'delete';
  }
  if (action && losesShared(action, flags)) return 'delete';
  if (action === 'merge' && !flags.includes('--abort')) {
    const branch = branchAt(context, cwd);
    if (branch && defaultBranches(context).includes(branch)) return 'merge-to-main';
  }
  if (action === 'clean') {
    const paths = operands(flags, ['-e', '--exclude']);
    if ((paths.length ? paths : ['.']).some((path) => outside(path, context, cwd))) return 'delete';
  }
  if (action === 'push') return pushGate(flags, context, cwd);
}

/** Whether it drops work every checkout of the repository shares, not just the worktree's own. */
function losesShared(action: string, flags: string[]): boolean {
  switch (action) {
    case 'branch':
      // `-d` keeps a branch that holds unmerged work.
      return flags.some((flag) => /^-[a-zA-Z]*[DMCf]/.test(flag) || flag === '--force');
    case 'stash':
      return flags[0] === 'drop' || flags[0] === 'clear';
    case 'worktree':
      return flags[0] === 'remove';
    case 'update-ref':
      return flags.includes('-d');
    default:
      return false;
  }
}

export function defaultBranches({ defaultBranch }: Pick<GateContext, 'defaultBranch'>) {
  return ['main', 'master', defaultBranch?.replace(/^refs\/heads\//, '')];
}

// The branch is read before the command runs, so the rest of a command that
// checks out a default branch is read as on it, even once it switches back.
function checksOutDefault(args: string[], context: GateContext): boolean {
  const action = args.findIndex((arg) => arg === 'checkout' || arg === 'switch');
  const rest = args.slice(action + 1);
  // `--` restores files.
  if (action < 0 || rest.includes('--')) return false;
  const startsBranch = ['-b', '-B', '-c', '-C', '--create', '--force-create', '--orphan'];
  const defaults = defaultBranches(context);
  const names: string[] = [];
  let tracks = false;
  for (const arg of cliArguments(rest, startsBranch, true)) {
    if ('operand' in arg) names.push(arg.operand);
    else if (startsBranch.includes(arg.flag)) return defaults.includes(arg.value);
    else if (arg.flag === '-t' || arg.flag === '--track') tracks = true;
  }
  return names.some((name) => defaults.includes(tracks ? name.replace(/^origin\//, '') : name));
}

function branchAt(context: GateContext, cwd: string) {
  const branch = context.branchForDir?.(cwd);
  if (branch || resolve(cwd) !== resolve(context.worktree)) return branch;
  return context.currentBranch;
}

function pushGate(args: string[], context: GateContext, cwd: string): PromptGate | undefined {
  const flags = new Set<string>();
  const refs: string[] = [];
  for (const arg of cliArguments(args, ['-o', '--push-option', '--receive-pack', '--exec'], true)) {
    if ('operand' in arg) refs.push(arg.operand);
    else flags.add(arg.flag);
  }
  const remote = refs.shift();
  const defaults = defaultBranches(context);
  const targets = (refs.length ? refs : ['HEAD']).map((ref) => {
    const target = ref.slice(ref.lastIndexOf(':') + 1).replace(/^\+?(?:refs\/heads\/)?/, '');
    return target === 'HEAD' ? branchAt(context, cwd)?.replace(/^refs\/heads\//, '') : target;
  });
  const rewrites =
    flags.has('--force') ||
    flags.has('-f') ||
    flags.has('--force-with-lease') ||
    refs.some((ref) => ref.startsWith('+'));
  if (
    (rewrites && !targets.every((branch) => branch && branch === context.ownBranch)) ||
    flags.has('--all') ||
    flags.has('--branches') ||
    flags.has('--mirror') ||
    refs.includes(':')
  ) {
    return 'merge-to-main';
  }
  if (flags.has('--delete') || flags.has('-d') || refs.some((ref) => /^\+?:\S/.test(ref))) {
    return 'delete';
  }
  if (remote === 'heroku') return 'deploy';
  if (targets.some((branch) => branch && defaults.includes(branch))) return 'merge-to-main';
}

const methodOptions = ['-X', '--method', '--request'];

function githubGate(args: string[], context: GateContext): PromptGate | undefined {
  const [action, sub] = operands(args, ['-R', '--repo']);
  if (action === 'api') return githubApi(args.slice(args.indexOf(action) + 1), context);
  const operation = `${action} ${sub}`;
  if (['pr comment', 'pr review'].includes(operation) && namesOwnPr(args, context)) return;
  if (operation === 'pr merge') return 'merge-to-main';
  if (['release create', 'workflow run'].includes(operation)) return 'deploy';
  if (['repo delete', 'release delete'].includes(operation)) return 'delete';
  if (['issue create', 'issue comment', 'pr comment', 'pr review'].includes(operation)) {
    return 'send-outside';
  }
}

/** Whether `gh pr comment` or `gh pr review` is about the agent's own pull request. */
function namesOwnPr(args: string[], context: GateContext): boolean {
  if (!context.ownBranch) return false;
  let repo = '';
  const names: string[] = [];
  const values = ['-R', '--repo', '-b', '--body', '-F', '--body-file'];
  for (const arg of cliArguments(args, values)) {
    if ('operand' in arg) names.push(arg.operand);
    else if (arg.flag === '-R' || arg.flag === '--repo') repo = `/${arg.value ?? ''}`;
  }
  const target = names.at(2) ?? '';
  // Without a name gh takes the pull request of the branch it is on.
  if (!repo && (!target || target === context.ownBranch)) return true;
  return isOwnPr(/^\d+$/.test(target) ? `${repo}/pull/${target}` : target, context);
}

/** `name` is a pull request's URL, or the end of one. */
function isOwnPr(name: string, { ownPr }: GateContext): boolean {
  return name !== '' && !!ownPr?.toLowerCase().endsWith(name.toLowerCase());
}

const prThreads = /^\/?repos(\/[^/]+\/[^/]+)\/pulls\/(\d+)\/(?:comments|reviews)(?:\/|$)/;

const mergeStrategy = '(?: --(?:merge|squash|rebase))?';
// The merge itself is spelled out, so no quoting or substitution can hide in it.
const mergeFirst = new RegExp(
  `^gh pr merge${mergeStrategy} ([1-9]\\d*)${mergeStrategy}(?: 2>&1)?(?: \\| tail -\\d+)?(?: *(?:&&|;)(.+))?$`,
  's',
);

/**
 * The pull request number of a plain `gh pr merge <number>`, with a merge
 * strategy at most. What follows it after `&&` or `;` must need no gate of its
 * own. Any other flag, target or shell syntax stays a gate.
 */
export function pullRequestMergeTarget(command: string, context: GateContext): string | undefined {
  const [, number, rest] = mergeFirst.exec(command.trim()) ?? [];
  if (rest && classifyGatePrompt({ command: rest }, context).kind !== 'none') return;
  return number;
}

function githubApi(args: string[], context: GateContext): PromptGate | undefined {
  const fields = ['-f', '-F', '--field', '--raw-field', '--input'];
  let endpoint: string | undefined;
  let explicitMethod: string | undefined;
  let hasFields = false;
  let query: string | undefined;
  let sendsFile = false;
  for (const arg of cliArguments(args, [
    ...methodOptions,
    ...fields,
    '-H',
    '--header',
    '--hostname',
    '-q',
    '--jq',
    '-t',
    '--template',
    '--cache',
  ])) {
    if ('operand' in arg) endpoint ??= arg.operand;
    else if (methodOptions.includes(arg.flag)) explicitMethod = arg.value?.toUpperCase();
    else if (fields.includes(arg.flag)) {
      hasFields = true;
      if (arg.flag === '--input') sendsFile = true;
      if (arg.value?.startsWith('query=')) query = arg.value;
    }
  }
  // GraphQL is always a POST, so only its query says whether it reads.
  if (endpoint === 'graphql' && query && !sendsFile && /^query=\s*(?:query\b|\{)/.test(query))
    if (!/\bmutation\b/.test(query)) return;
  const method = explicitMethod ?? (hasFields ? 'POST' : 'GET');
  if (method === 'GET' || method === 'HEAD') return;
  const path = endpoint?.split('?')[0].replace(/\/$/, '') ?? '';
  if (/\/(merges|pulls\/\d+\/merge)$/.test(path)) return 'merge-to-main';
  if (method === 'POST' && path.endsWith('/pulls')) return;
  const [, repo, number] = prThreads.exec(path) ?? [];
  // gh fills in `{owner}/{repo}` from the checkout.
  if (number && isOwnPr(`${repo.includes('{') ? '' : repo}/pull/${number}`, context)) return;
  if (hasFields || ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return 'send-outside';
}

const curlBody = [
  '-d',
  '-F',
  '-T',
  '--data',
  '--data-raw',
  '--data-binary',
  '--data-urlencode',
  '--data-ascii',
  '--form',
  '--form-string',
  '--json',
  '--upload-file',
];
const wgetBody = ['--post-data', '--post-file', '--body-data', '--body-file'];
const httpieBody = ['--raw'];

function sendsHttp(tool: string, args: string[]): boolean {
  const httpie = tool === 'http' || tool === 'xh';
  const body = tool === 'curl' ? curlBody : httpie ? httpieBody : wgetBody;
  const common = '-o --output --proxy --timeout --connect-timeout --max-time --url';
  const values =
    tool === 'curl'
      ? `-A --user-agent -b --cookie -c --cookie-jar -e --referer -H --header -m -u --user -x
         --resolve --connect-to -w --write-out -K --config --request-target
         --cacert -E --cert --key --interface --retry --retry-delay --limit-rate --max-redirs
         --proxy-user --proxy-header --output-dir -D --dump-header -r --range -U`
      : httpie
        ? `-a --auth -A --auth-type --session --session-read-only --verify --cert --cert-key
           --max-redirects --print -p --pretty --style`
        : `-A --accept -U --user-agent -e --execute --referer --header -O --output-document
           --output-file -a --append-output --user --password --http-user --http-password
           --read-timeout --dns-timeout -T -t --tries -P --directory-prefix -i --input-file
           --load-cookies --save-cookies --limit-rate --wait`;
  let targets: string[] = [];
  let method: string | undefined;
  let data = false;
  const sendsTransfer = () => {
    const positionalMethod = httpie ? httpieMethod(targets) : undefined;
    const requestMethod = method ?? positionalMethod;
    if (!data && (!requestMethod || requestMethod === 'GET' || requestMethod === 'HEAD')) {
      return false;
    }
    // HTTPie accepts one URL followed by request fields; curl and wget can target multiple hosts.
    return (httpie ? targets.slice(0, 1) : targets).some((target) => {
      if (/^(?:https?:\/\/)?::1(?::\d+)?(?:[/?#]|$)/i.test(target)) return false;
      const url = URL.parse(target.includes('://') ? target : `http://${target}`);
      return !url || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    });
  };
  for (const arg of cliArguments(
    args,
    [...methodOptions, ...body, ...common.split(' '), ...values.split(/\s+/)],
    !httpie,
  )) {
    if ('operand' in arg) targets.push(arg.operand);
    else if (tool === 'curl' && (arg.flag === '--next' || arg.flag === '-:')) {
      if (sendsTransfer()) return true;
      targets = [];
      method = undefined;
      data = false;
    } else if (methodOptions.includes(arg.flag)) method = arg.value?.toUpperCase();
    else if (body.includes(arg.flag)) data = true;
    else if (arg.flag === '--url' && arg.value) targets.push(arg.value);
  }
  return sendsTransfer();
}

function httpieMethod(targets: string[]) {
  if (targets.length < 2) return;
  if (/^[a-z]+$/i.test(targets[0]) && targets[0].toLowerCase() !== 'localhost') {
    return targets.shift()?.toUpperCase();
  }
  if (targets.slice(1).some((arg) => /^[^=]+=[^=]/.test(arg))) return 'POST';
}

const deployments = new Set([
  'netlify deploy',
  'fly deploy',
  'flyctl deploy',
  'firebase deploy',
  'wrangler deploy',
  'wrangler publish',
  'railway up',
  'heroku releases:rollback',
  'heroku releases:retry',
  'heroku rollback',
  'heroku container:release',
  'kubectl apply',
  'kubectl create',
  'kubectl rollout',
  'helm install',
  'helm upgrade',
  'terraform apply',
  'pulumi up',
  'serverless deploy',
  'sam deploy',
  'eas submit',
  'eas update',
  'docker push',
  'npm publish',
  'pnpm publish',
  'yarn publish',
  'cargo publish',
  'twine upload',
]);

const vercelSubcommands = new Set(
  'alias bisect blob buy cache certs completion crons dns domains env git help init inspect integration link list login logout logs ls mcp microfrontends open project pull rm switch teams telemetry update upgrade whoami'.split(
    ' ',
  ),
);
const kubectlOptions = [
  '--as',
  '--as-group',
  '--as-uid',
  '--context',
  '-n',
  '--namespace',
  '--kubeconfig',
  '--cluster',
  '--user',
  '--server',
  '-s',
  '--request-timeout',
];

function classifyCommand(
  tool: string,
  args: string[],
  context: GateContext,
  cwd: string,
): PromptGate | undefined {
  if (tool === 'git') return git(args, context, cwd);
  if (tool === 'gh') return githubGate(args, context);
  if (tool === 'vercel') {
    let action: string | undefined;
    for (const arg of cliArguments(args, ['--token', '-t', '--scope', '-S', '--cwd'])) {
      if ('operand' in arg) action ??= arg.operand;
      else if (['--version', '-v', '--help', '-h'].includes(arg.flag)) return;
    }
    return action && vercelSubcommands.has(action) ? undefined : 'deploy';
  }
  const [action, sub] = operands(args, tool === 'kubectl' ? kubectlOptions : []);
  const verb = `${tool} ${action}`;
  if (deployments.has(verb) || (verb === 'kubectl set' && sub === 'image')) return 'deploy';
  if (deletesData(tool, args, context, cwd)) return 'delete';
  if (spends(tool, args)) return 'spend';
  if (sendsOutside(tool, args)) return 'send-outside';
}

const cloudGlobalValues =
  '--region --profile --endpoint-url --output -o --query --ca-bundle --cli-connect-timeout --cli-read-timeout --project --account --configuration --billing-project --impersonate-service-account --flags-file --format --verbosity --zone --subscription'.split(
    ' ',
  );
const cloudGlobalSwitches = new Set(
  '--quiet -q --debug --verbose --no-user-output-enabled --no-cli-pager --no-cli-auto-prompt --cli-auto-prompt --no-paginate --no-sign-request --no-verify-ssl --only-show-errors'.split(
    ' ',
  ),
);

function cloudSpends(tool: string, args: string[]): boolean {
  let service: string | undefined;
  for (const arg of cliArguments(args, cloudGlobalValues)) {
    if (!('operand' in arg)) {
      if (arg.value === undefined && !cloudGlobalSwitches.has(arg.flag)) break;
      continue;
    }
    const word = arg.operand;
    if (!service) {
      if (tool !== 'gcloud' || !['alpha', 'beta'].includes(word)) service = word;
      continue;
    }
    if (tool === 'aws') return word.startsWith('create-') || word === 'run-instances';
    if (word === 'create' || (tool === 'gcloud' && word === 'deploy')) return true;
    if (
      /^(describe|list|show|get|update|delete|remove|add|set|start|stop|wait|ssh|scp)(-|$)/.test(
        word,
      )
    ) {
      return false;
    }
  }
  return false;
}

function spends(tool: string, args: string[]): boolean {
  if (['aws', 'gcloud', 'az'].includes(tool)) return cloudSpends(tool, args);
  if (tool === 'stripe') {
    const [resource, action] = operands(args, ['--project-name', '--api-key', '--stripe-account']);
    const resources = ['charges', 'payment_intents', 'payment-intents', 'subscriptions'];
    return resources.includes(resource) && action === 'create';
  }
  return false;
}

function sendsOutside(tool: string, args: string[]): boolean {
  if (['curl', 'wget', 'http', 'xh'].includes(tool)) return sendsHttp(tool, args);
  if (tool === 'scp' || tool === 'rsync') {
    const values =
      tool === 'scp'
        ? '-c -D -F -i -J -l -o -P -S -X'
        : '-B -e -f -M -T --rsh --exclude --exclude-from --include --include-from --filter --files-from --rsync-path --bwlimit --timeout --port --log-file --backup-dir --partial-dir --out-format --usermap --groupmap --chown --password-file';
    // Both clients put the destination after all sources, even when options follow it.
    const destination = operands(args, values.split(' '), true).at(-1);
    return /^(?:[^/:\s]+|\[[^\]]+\]):/.test(destination ?? '');
  }
  return tool === 'mail' || tool === 'sendmail';
}

function deletesData(tool: string, args: string[], context: GateContext, cwd: string): boolean {
  if (['rm', 'rmdir', 'unlink', 'shred', 'trash'].includes(tool)) {
    return operands(args).some((path) => losesFiles(path, context, cwd));
  }
  if (tool === 'find' && args.includes('-delete')) {
    for (const path of args) {
      if (['-H', '-L', '-P', '--'].includes(path)) continue;
      if (path.startsWith('-')) break;
      if (losesFiles(path, context, cwd)) return true;
    }
  }
  if (!['psql', 'mysql', 'sqlite3'].includes(tool)) return false;
  const literals =
    tool === 'mysql' ? /'(?:''|\\[\s\S]|[^'\\])*'|"(?:""|\\[\s\S]|[^"\\])*"/g : /'(?:''|[^'])*'/g;
  return args.some((arg) => /\b(DROP|TRUNCATE)\b/i.test(arg.replace(literals, ' ')));
}
