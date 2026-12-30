import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { canonicalPrUrl, type GateKind } from '@droidex/protocol';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';

export type { GateKind };
type PromptGate = Exclude<GateKind, 'change-goal'> | 'git-risk';
/** What an agent may be let do by itself. A merge into a default branch is never that. */
export type PassableGate = Exclude<GateKind, 'merge-to-main' | 'change-goal'>;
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

/** A pull request a command merges, named as gh reads it in `cwd`. Without `pr` it is that of the branch there. */
export interface PullRequestMerge {
  pr?: string;
  repo?: string;
  cwd?: string;
}

export interface GateContext {
  worktree: string;
  cwd?: string;
  defaultBranch?: string;
  currentBranch?: string;
  branchForDir?: (dir: string) => string | undefined;
  /** The branch made for this agent alone, which it may reset and delete. */
  ownBranch?: string;
  /**
   * The gates one of Bot's agents passes by itself. It also rewrites every branch
   * but a default one. What stands beside a passed step is still read.
   */
  passes?: readonly PassableGate[];
  /** Where else it keeps files of its own and may delete them, though never the whole folder. */
  ownFolders?: readonly string[];
  /** The folder is the user's own and not in Git, so nothing brings back what is deleted there. */
  inPlace?: boolean;
  homeDir?: string;
  /** What the command itself set before this part of it. */
  variables?: ReadonlyMap<string, string>;
  /**
   * Notes each pull request the command merges, instead of a gate, so that its
   * base branch can be looked up. What could make that another one still gates.
   */
  mergeNotes?: { merges: PullRequestMerge[]; mayHaveSwitched: boolean };
  /** The pull requests, by canonical URL, that the turn was woken about and may merge. */
  mayMerge?: readonly string[];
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
  const deletes = request.toolKind === 'delete' && paths.some((path) => losesFiles(path, context));
  const kind =
    held(deletes ? 'delete' : mcpGate(request, name), context) ?? shellGate(command, context);
  return kind ? { kind, reason: reasons[kind] } : { kind: 'none', reason: null };
}

/** `kind`, unless this agent passes it by itself. */
function held(kind: PromptGate | undefined, { passes }: GateContext): PromptGate | undefined {
  return passes?.some((passed) => passed === kind) ? undefined : kind;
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
  // The paths the head of a pipeline names stand for the ones it prints.
  let piped: string[] = [];
  let sending = false;
  // What each folder is on when a switch to another branch did not go through.
  let settledBranches = context.branchForDir;
  let lastSwitch: ReturnType<typeof switchesTo>;
  for (const { words: written, nested, fork, after } of commands) {
    if (after !== '&&' || !keepsBranch({ words: written, nested }, context, cwd))
      context = { ...context, branchForDir: settledBranches };
    const triedSwitch = lastSwitch;
    lastSwitch = undefined;
    const words = written.map((word) => expandVariables(word, context, cwd));
    const isPiped = pipedFromPrevious;
    const sharesCwd = !isPiped && !fork;
    pipedFromPrevious = fork === 'pipe';
    for (const sequence of nested) {
      const kind = shellSequenceGate(sequence, context, cwd);
      if (kind === 'send-outside') sending = true;
      else if (kind) return kind;
    }
    const command = unwrap(words, context, cwd);
    if (context.mergeNotes && misleadsLookup(written, command)) return 'merge-to-main';
    context = withVariables(words, command, piped, context, cwd);
    if (!command) continue;
    const { tool, args, cwd: commandCwd } = command;
    if (!isPiped) piped = pathsNamedBy(tool, args);
    if (tool === 'cd') {
      if (!sharesCwd) continue;
      cwd = resolvePath(operands(args).at(0) ?? '~', context, commandCwd);
      continue;
    }
    let kind: PromptGate | undefined;
    if (shells.includes(tool)) {
      const index = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
      if (index < 0) continue;
      // As written, since the script may set the variables it names.
      const [next, afterNext] = written.slice(written.length - args.length + index + 1);
      const script = next === '--' ? afterNext : next;
      if (script) kind = shellSequenceGate(shellCommands(script), context, commandCwd);
    } else if (tool === 'eval') {
      // As written, since the script may set the variables it names, then filled in, since one may hold it.
      const asWritten = written.slice(written.length - args.length).join(' ');
      for (const script of new Set([asWritten, args.join(' ')]))
        kind ??= shellSequenceGate(shellCommands(script), context, commandCwd);
    } else {
      const run = commandRunBy(tool, args, piped.length > 0 ? piped : ['.']);
      // It runs on more than the paths that stand for them, so a merge there is not noted.
      const runContext = { ...context, mergeNotes: undefined, mayMerge: undefined };
      kind =
        (run && shellSequenceGate([{ words: run, nested: [] }], runContext, commandCwd)) ??
        held(classifyCommand(tool, args, context, commandCwd), context);
      if (tool === 'git' && checksOutDefault(args, context)) {
        settledBranches = () => 'main';
        context = { ...context, branchForDir: settledBranches };
      } else if (tool === 'git' && !fork && !written.some((word) => /^!$|\$/.test(word))) {
        // `!` takes a failure for success, and a `$` may stand for more than the one name known here.
        const to = switchesTo(args, context, commandCwd);
        // After `||` it may not run, unless the one before it goes to the same branch.
        const isSure =
          after !== '||' || (to?.branch === triedSwitch?.branch && to?.dir === triedSwitch?.dir);
        if (to && isSure) {
          const others = settledBranches;
          lastSwitch = to;
          context = {
            ...context,
            branchForDir: (dir) => (dir === to.dir ? to.branch : others?.(dir)),
          };
        }
      }
    }
    if (kind === 'send-outside') sending = true;
    else if (kind) return kind;
  }
  if (sending) return 'send-outside';
}

const ghTarget = /^(?:GH_(?:REPO|HOST)|GIT_DIR)\b/;

/** Whether a step can make a merge in the same command another than the one looked up before it runs. */
function misleadsLookup(written: string[], command: ReturnType<typeof unwrap>): boolean {
  if (written.some((word) => ghTarget.test(word))) return true;
  const { tool, args } = command ?? { tool: '', args: [] };
  // The folder is followed through `cd` alone.
  if (tool === 'pushd' || tool === 'popd') return true;
  if (tool !== 'gh') return false;
  const [action, sub] = operands(args, ['-R', '--repo']);
  const operation = `${action} ${sub}`;
  if (operation === 'pr edit') return args.some((arg) => /^(?:-B|--base)/.test(arg));
  if (['pr create', 'pr new', 'repo edit', 'repo set-default'].includes(operation)) return true;
  // Read as written, since a loop's variable stands for only one of its items.
  const merges = operation === 'pr merge' || args.some((arg) => arg.endsWith('/merge'));
  return merges && written.some((word) => word.includes('$'));
}

/** Fills in the variables whose value is known. Any other stays as written. */
function expandVariables(text: string, context: GateContext, cwd: string): string {
  const known = new Map([
    ['HOME', context.homeDir ?? homedir()],
    ['PWD', cwd],
    ...(context.variables ?? []),
  ]);
  return text.replace(
    /\$(?:\{(\w+)\}|(\w+))/g,
    (written, braced?: string, bare?: string) => known.get(braced ?? bare ?? '') ?? written,
  );
}

const keywords = ['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!'];
const assignment = /^([a-z_]\w*)=([\s\S]*)$/i;

/** The context for what follows a command, when it sets variables or takes one item after another. */
function withVariables(
  words: string[],
  command: ReturnType<typeof unwrap>,
  piped: string[],
  context: GateContext,
  cwd: string,
): GateContext {
  // Assignments with no command after them last, as exported ones do.
  const { tool, args } = command ?? { tool: 'export', args: words };
  const variables = new Map(context.variables);
  if (['export', 'local', 'readonly'].includes(tool)) {
    for (const word of args) {
      const [, name, value] = assignment.exec(word) ?? [];
      if (name) variables.set(name, value);
    }
  } else if (tool === 'read' || (tool === 'for' && args[1] === 'in')) {
    const items = tool === 'read' ? piped : args.slice(2);
    // One item stands for all of them, so it is one that needs an answer, if any does.
    const item =
      items.find((path) => losesFiles(path, context, cwd)) ??
      items.find((name) => defaultBranches(context).includes(name)) ??
      items.at(0);
    if (item === undefined) return context;
    for (const name of tool === 'read' ? operands(args) : [args[0]]) variables.set(name, item);
  }
  return { ...context, variables };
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
  if (!outside(path, context, cwd)) return context.inPlace === true;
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
  after?: '&&' | '||';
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
    let after: ShellCommand['after'];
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
      if (words.length || nested.length) {
        commands.push({ words, nested, fork, after });
        after = undefined;
      }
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
        if (c === '$') i++;
        const inner = sequence(c === '$' ? ')' : '`');
        nested.push(inner);
        const [listed = '$()', ...others] = listedPaths(inner);
        append(listed);
        if (!quote) words.push(...others);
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
        if (pair === '&&' || pair === '||') after = pair;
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

/** Commands that run the one after them, with their options that take a value. */
const wrappers = new Map([
  ['sudo', ['-u', '--user', '-g', '--group', '-C', '-p']],
  ['env', ['-u', '--unset']],
  ['command', []],
  ['time', []],
  ['nohup', []],
  ['exec', ['-a']],
  ['timeout', ['-k', '-s']],
  ['nice', ['-n']],
  ['caffeinate', ['-t', '-w']],
]);
const packageOptions = ['-p', '--package', '--from', '-C'];

function unwrap(words: string[], context: GateContext, cwd: string) {
  let i = 0;
  let packageRunner = false;
  while (i < words.length) {
    const word = words[i++];
    if (keywords.includes(word) || assignment.test(word)) continue;
    const executable = basename(word);
    const tool: string = packageRunner ? executable.replace(/(?<=.)@[^@]+$/, '') : executable;
    const packageSubcommand =
      (tool === 'pnpm' && words[i] === 'dlx') || (tool === 'npm' && words[i] === 'exec');
    packageRunner = packageSubcommand || ['npx', 'bunx', 'uvx'].includes(tool);
    if (packageSubcommand) i++;
    if (!packageRunner && !wrappers.has(tool)) {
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
      } else if ((packageRunner ? packageOptions : wrappers.get(tool))?.includes(flag)) {
        i++;
      }
    }
    // Its first word is how long.
    if (tool === 'timeout') i++;
  }
}

const xargsOptions = ['-I', '-J', '-L', '-n', '-P', '-R', '-S', '-s', '-d', '-E', '-a'];

/** The command `find` or `xargs` runs, on the paths it is given. */
function commandRunBy(tool: string, args: string[], piped: string[]): string[] | undefined {
  if (tool === 'xargs') {
    let i = 0;
    while (args[i]?.startsWith('-')) i += xargsOptions.includes(args[i]) ? 2 : 1;
    return i < args.length ? onPaths(args.slice(i), piped) : undefined;
  }
  if (tool !== 'find') return;
  const start = args.findIndex((arg) => /^-(?:exec|ok)(?:dir)?$/.test(arg));
  if (start < 0) return;
  const run = args.slice(start + 1);
  const end = run.findIndex((arg) => arg === ';' || arg === '+');
  return onPaths(end < 0 ? run : run.slice(0, end), findRoots(args));
}

/** The command with its paths, also where a script of its own names them. */
function onPaths(run: string[], paths: string[]): string[] {
  return [...run.map((word) => word.replaceAll('{}', paths.join(' '))), ...paths];
}

/** Where a substitution that lists files looks for them, which stands for those it prints. */
function listedPaths(commands: ShellCommand[]): string[] {
  return commands.flatMap(({ words: [word = '', ...args] }) => {
    const tool = basename(word);
    return ['find', 'ls'].includes(tool) ? pathsNamedBy(tool, args) : [];
  });
}

/** The paths a command that lists files looks through. */
function pathsNamedBy(tool: string, args: string[]): string[] {
  if (tool === 'find') return findRoots(args);
  // A search names what it looks for first.
  return operands(args).slice(['grep', 'rg'].includes(tool) ? 1 : 0);
}

function findRoots(args: string[]): string[] {
  const from = args.filter((arg) => !['-H', '-L', '-P', '--'].includes(arg));
  const end = from.findIndex((arg) => /^[-(!]/.test(arg));
  const roots = end < 0 ? from : from.slice(0, end);
  return roots.length > 0 ? roots : ['.'];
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

/** What `git` is told to do, and the folder it does it in. */
function gitAction(args: string[], context: GateContext, cwd: string) {
  let i = 0;
  while (args[i]?.startsWith('-')) {
    const flag = args[i++];
    if (flag === '-C' && i < args.length) cwd = resolvePath(args[i++], context, cwd);
    else if (flag.startsWith('-C') && flag.length > 2)
      cwd = resolvePath(flag.slice(2), context, cwd);
    else if (flag === '-c' || flag === '--git-dir' || flag === '--work-tree') i++;
  }
  return { action: args[i], flags: args.slice(i + 1), cwd };
}

function git(args: string[], context: GateContext, from: string): PromptGate | undefined {
  const { action, flags, cwd } = gitAction(args, context, from);
  if (context.mergeNotes && (action === 'checkout' || action === 'switch'))
    context.mergeNotes.mayHaveSwitched = true;
  if (action === 'reset' && flags.includes('--hard')) {
    // On another branch it could drop commits that only that branch holds.
    const branch = branchAt(context, cwd) ?? context.ownBranch;
    if (!branch || branch !== context.ownBranch || outside('.', context, cwd)) return 'delete';
  }
  if (losesShared(action, flags)) return 'delete';
  if (action === 'worktree' && flags[0] === 'remove') {
    // Git keeps edits it holds without --force, though not the files Git ignores. It
    // takes the end of another worktree's path for its name, unless it is told a path.
    const paths = operands(flags.slice(1));
    const isSafe = (path: string) =>
      /^(?:~?\/|\.\.?(?:\/|$))[^$`]*$/.test(path) && !losesFiles(path, context, cwd);
    if (paths.length === 0 || !paths.every(isSafe)) return 'delete';
  }
  if (dropsEdits(action, flags, cwd) && losesFiles('.', context, cwd)) return 'delete';
  if (action === 'merge' && !flags.includes('--abort')) {
    const branch = branchAt(context, cwd);
    if (branch && defaultBranches(context).includes(branch)) return 'merge-to-main';
  }
  if (action === 'clean') {
    const paths = operands(flags, ['-e', '--exclude']);
    if ((paths.length ? paths : ['.']).some((path) => losesFiles(path, context, cwd)))
      return 'delete';
  }
  if (action === 'push') return pushGate(flags, context, cwd);
}

/** Whether it throws away edits that no commit holds. */
function dropsEdits(action: string, flags: string[], cwd: string): boolean {
  const has = (...names: string[]) => flags.some((flag) => names.includes(flag));
  switch (action) {
    case 'restore':
      return !has('--staged', '-S') || has('--worktree', '-W');
    case 'checkout':
      // A path among its operands is restored. Git refuses a name that is a branch as well.
      return (
        has('-f', '--force', '--') ||
        operands(flags, startsBranch).some((name) => existsSync(resolve(cwd, name)))
      );
    case 'switch':
      return has('-f', '--force', '--discard-changes');
    default:
      return false;
  }
}

/** Whether it drops work every checkout of the repository shares, not just the worktree's own. */
function losesShared(action: string, flags: string[]): boolean {
  switch (action) {
    case 'branch':
      // `-d` keeps a branch that holds unmerged work.
      return flags.some((flag) => /^-[a-zA-Z]*[DMCf]/.test(flag) || flag === '--force');
    case 'stash':
      return flags[0] === 'drop' || flags[0] === 'clear';
    case 'update-ref':
      return flags.includes('-d');
    default:
      return false;
  }
}

export function defaultBranches({ defaultBranch }: Pick<GateContext, 'defaultBranch'>) {
  return ['main', 'master', defaultBranch?.replace(/^refs\/heads\//, '')];
}

const startsBranch = ['-b', '-B', '-c', '-C', '--create', '--force-create', '--orphan'];

/** The branch a `git checkout` or `git switch` surely leaves its folder on, if it works. */
function switchesTo(args: string[], context: GateContext, cwd: string) {
  const { action, flags, cwd: dir } = gitAction(args, context, cwd);
  if (action !== 'checkout' && action !== 'switch') return;
  const names: string[] = [];
  let branch: string | undefined;
  for (const arg of cliArguments(flags, startsBranch)) {
    if ('operand' in arg) names.push(arg.operand);
    else if (startsBranch.includes(arg.flag)) branch = arg.value;
    else if (!['-q', '--quiet', '--no-track'].includes(arg.flag)) return;
  }
  if (!branch) {
    if (names.length !== 1 || flags.includes('--')) return;
    if (action === 'checkout' && mayBePath(names[0], dir)) return;
    branch = names[0];
  }
  // Names such as `-`, `@{-1}` and `HEAD` can stand for a default branch.
  if (branch !== 'HEAD' && /^\w[\w./-]*$/.test(branch)) return { branch, dir };
}

/** Whether `git checkout` may restore a file of that name, also one that is gone now. */
function mayBePath(name: string, dir: string): boolean {
  return (
    !name.includes('/') ||
    // A folder named by a variable cannot be looked into.
    dir.includes('$') ||
    /\.[a-z]\w*$/i.test(name) ||
    existsSync(dirname(resolve(dir, name)))
  );
}

const staysOnBranch =
  'add apply branch cherry-pick commit config diff fetch log ls-files ls-remote ls-tree merge merge-base mv pull push remote reset restore rev-list rev-parse revert rm show stash status tag'.split(
    ' ',
  );

/** Whether the folder is surely still on its branch after this command. */
function keepsBranch({ words, nested }: ShellCommand, context: GateContext, cwd: string): boolean {
  if (!nested.flat().every((command) => keepsBranch(command, context, cwd))) return false;
  if (words.some((word) => [...shells, 'eval', 'gh'].includes(basename(word)))) return false;
  const git = words.findIndex((word) => basename(word) === 'git');
  if (git < 0) return true;
  const { action, flags } = gitAction(words.slice(git + 1), context, cwd);
  // A second name is a branch it switches to.
  if (action === 'rebase') return flags.length === 1;
  return staysOnBranch.includes(action);
}

// The branch is read before the command runs, so what follows a checkout of a
// default branch is read as on it, unless a switch that worked comes in between.
function checksOutDefault(args: string[], context: GateContext): boolean {
  const action = args.findIndex((arg) => arg === 'checkout' || arg === 'switch');
  const rest = args.slice(action + 1);
  // `--` restores files.
  if (action < 0 || rest.includes('--')) return false;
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
  if (branch || canonicalPath(cwd) !== canonicalPath(context.worktree)) return branch;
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
    const target = ref.slice(ref.lastIndexOf(':') + 1).replace(/^\+?(?:(?:refs\/)?heads\/)?/, '');
    return target === 'HEAD' || target === '@'
      ? branchAt(context, cwd)?.replace(/^refs\/heads\//, '')
      : target;
  });
  const isPattern = (branch: string) => /[*?{[]/.test(branch);
  // One that cannot be named here may be a default one.
  const mayBeDefault = (branch?: string) =>
    !branch || branch.includes('$') || isPattern(branch) || defaults.includes(branch);
  const rewrites =
    flags.has('--force') ||
    flags.has('-f') ||
    flags.has('--force-with-lease') ||
    refs.some((ref) => ref.startsWith('+'));
  if (
    (rewrites && (!context.passes || targets.some(mayBeDefault))) ||
    flags.has('--all') ||
    flags.has('--branches') ||
    flags.has('--mirror') ||
    refs.includes(':')
  ) {
    return 'merge-to-main';
  }
  const deletes = flags.has('--delete') || flags.has('-d');
  const deleted = targets.filter((_, i) => deletes || /^\+?:\S/.test(refs[i]));
  if (context.passes && deleted.some(mayBeDefault)) return 'merge-to-main';
  const isOthers = deleted.some((branch) => !branch || branch !== context.ownBranch);
  if (isOthers && held('delete', context)) return 'delete';
  if (remote === 'heroku') return 'deploy';
  if (targets.some((branch) => branch && (defaults.includes(branch) || isPattern(branch))))
    return 'merge-to-main';
}

const methodOptions = ['-X', '--method', '--request'];

function githubGate(args: string[], context: GateContext, cwd: string): PromptGate | undefined {
  const [action, sub] = operands(args, ['-R', '--repo']);
  if (action === 'api') return githubApi(args.slice(args.indexOf(action) + 1), context, cwd);
  const operation = `${action} ${sub}`;
  if (operation === 'pr merge') return mergeGate(args, context, cwd);
  if (context.mergeNotes && (operation === 'pr checkout' || action === 'co'))
    context.mergeNotes.mayHaveSwitched = true;
  if (['release create', 'release edit', 'workflow run'].includes(operation)) return 'deploy';
  if (['repo delete', 'release delete'].includes(operation)) return 'delete';
  if (['issue create', 'issue comment', 'pr comment', 'pr review'].includes(operation)) {
    return 'send-outside';
  }
}

const mergeSwitches = '-m --merge -s --squash -r --rebase'.split(' ');
const mergeValues =
  '-R --repo --match-head-commit -t --subject -b --body -F --body-file -A --author-email'.split(
    ' ',
  );

/** What `gh pr merge` merges. An option that does more than merge it needs an answer. */
function mergeGate(args: string[], context: GateContext, cwd: string): PromptGate | undefined {
  const { mergeNotes, passes, mayMerge } = context;
  if (!mergeNotes && !mayMerge) return 'merge-to-main';
  const names: string[] = [];
  let repo: string | undefined;
  for (const arg of cliArguments(args, mergeValues, true)) {
    if ('operand' in arg) names.push(arg.operand);
    else if (arg.flag === '-R' || arg.flag === '--repo') repo = arg.value;
    else if (arg.flag === '-d' || arg.flag === '--delete-branch') {
      if (!passes) return 'delete';
    } else if (![...mergeSwitches, ...mergeValues].includes(arg.flag)) return 'merge-to-main';
  }
  const [, , pr, ...others] = names;
  if (others.length > 0 || (!pr && mergeNotes?.mayHaveSwitched)) return 'merge-to-main';
  const kind = mergeKind({ pr, repo, cwd }, context);
  // `--delete-branch` leaves the merged branch.
  if (mergeNotes) mergeNotes.mayHaveSwitched = true;
  return kind;
}

/** Lets through a pull request the turn may merge, and notes any other where that is asked for. */
function mergeKind(
  merge: PullRequestMerge,
  { mergeNotes, mayMerge, worktree }: GateContext,
): PromptGate | undefined {
  if (mayMerge?.some((url) => isPr(merge, url, worktree))) return;
  if (!mergeNotes) return 'merge-to-main';
  mergeNotes.merges.push(merge);
}

/** Whether a merge names this pull request: by its link, or by its number in its repository. */
function isPr({ pr, repo, cwd }: PullRequestMerge, url: string, worktree: string): boolean {
  const [, slug, number] = /([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url) ?? [];
  if (pr?.includes('/')) return canonicalPrUrl(pr) === url;
  if (pr !== number) return false;
  if (repo) return repo.toLowerCase().split('/').slice(-2).join('/') === slug;
  return pathWithin(canonicalPath(worktree), canonicalPath(cwd ?? worktree));
}

/** The writes of GitHub's API that change a branch with no pull request to look up. */
const branchWrite = /\/(?:merges|merge-upstream|contents\/.+|git\/refs\/heads\/(.+))$/;
const branchMutation =
  /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|(?:update|delete)Refs?|createCommitOnBranch)\b/;

/** What can give a pull request another base once that was looked up. */
const baseMutation = /\b(?:create|update)PullRequest\b/;

/**
 * Whether a write to `path` may change a default branch, which only another
 * branch's name rules out, in the path itself or in the field `named`.
 */
function writesDefault(path: string, context: GateContext, named?: string): boolean {
  const write = branchWrite.exec(path);
  if (!write) return false;
  // Only Bot's agents merge into another branch by themselves.
  if (!context.passes && path.endsWith('/merges')) return true;
  const branch = write.at(1) ?? named;
  return !branch || /[${]/.test(branch) || defaultBranches(context).includes(branch);
}

const prMerge = /^\/?repos\/([^/{]+\/[^/{]+)\/pulls\/(\d+)\/merge$/;

function githubApi(args: string[], context: GateContext, cwd: string): PromptGate | undefined {
  const fields = ['-f', '-F', '--field', '--raw-field', '--input'];
  let endpoint: string | undefined;
  let host: string | undefined;
  let explicitMethod: string | undefined;
  let hasFields = false;
  let query: string | undefined;
  let sendsFile = false;
  let branch: string | undefined;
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
    else if (arg.flag === '--hostname') host = arg.value;
    else if (methodOptions.includes(arg.flag)) explicitMethod = arg.value?.toUpperCase();
    else if (fields.includes(arg.flag)) {
      hasFields = true;
      if (arg.flag === '--input') sendsFile = true;
      if (arg.value?.startsWith('query=')) query = arg.value;
      branch = /^(?:base|branch)=(.+)$/.exec(arg.value ?? '')?.[1] ?? branch;
    }
  }
  // GraphQL is always a POST, so only its query says whether it reads.
  if (endpoint === 'graphql' && query && !sendsFile && /^query=\s*(?:query\b|\{)/.test(query))
    if (!/\bmutation\b/.test(query)) return;
  const method = explicitMethod ?? (hasFields ? 'POST' : 'GET');
  if (method === 'GET' || method === 'HEAD') return;
  const path = endpoint?.split('?')[0].replace(/\/$/, '') ?? '';
  if (writesDefault(path, context, branch) || branchMutation.test(query ?? ''))
    return 'merge-to-main';
  if (context.mergeNotes && baseMutation.test(query ?? '')) return 'merge-to-main';
  // One kept in a file, or filled in by the shell, may merge unseen.
  const isUnread = sendsFile || !query || /^query=\s*[@$]/.test(query);
  if (endpoint === 'graphql' && context.passes && isUnread) return 'merge-to-main';
  if (/\/pulls\/\d+\/merge$/.test(path)) {
    const [, merged, pr] = prMerge.exec(path) ?? [];
    if (!pr) return 'merge-to-main';
    return mergeKind({ pr, repo: host ? `${host}/${merged}` : merged, cwd }, context);
  }
  if (method === 'POST' && path.endsWith('/pulls')) return context.mergeNotes && 'merge-to-main';
  // It can give a pull request another base once that was looked up.
  if (method === 'PATCH' && context.mergeNotes) return 'merge-to-main';
  if (method === 'DELETE' && context.passes) return 'delete';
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

/** A path of GitHub's API, whatever stands for its host. */
const githubPath = /(?:^|[/=])(repos\/[^/]+\/[^/]+\/[^?]+?)\/?(?:\?|$)/;
const githubGraphql = /\bgithub\b.*\/graphql\/?$/i;

/** Whether it merges through GitHub's API without gh, where no pull request is looked up. */
function mergesByHttp(args: string[], context: GateContext): boolean {
  if (args.some((arg) => githubGraphql.test(arg))) {
    // A body kept in a file, or filled in by the shell, may merge unseen.
    return args.some(
      (arg) =>
        branchMutation.test(arg) ||
        (!!context.mergeNotes && baseMutation.test(arg)) ||
        /^(?:--[a-z-]+=)?[@$]/.test(arg),
    );
  }
  return args.some((arg) => {
    const path = githubPath.exec(arg)?.[1];
    if (!path) return false;
    if (context.mergeNotes && /\/pulls(?:\/\d+)?$/.test(path)) return true;
    return /\/pulls\/\d+\/merge$/.test(path) || writesDefault(path, context);
  });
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
  'wrangler pages deploy',
  'railway up',
  'heroku releases:rollback',
  'heroku releases:retry',
  'heroku rollback',
  'heroku container:release',
  'kubectl apply',
  'kubectl create',
  'kubectl rollout',
  'kubectl set image',
  'helm install',
  'helm upgrade',
  'terraform apply',
  'pulumi up',
  'cdk deploy',
  'aws cloudformation deploy',
  'serverless deploy',
  'sam deploy',
  'eas submit',
  'eas update',
  'docker push',
  'npm publish',
  'pnpm publish',
  'yarn publish',
  'yarn npm publish',
  'cargo publish',
  'twine upload',
]);
const teardowns = new Set([
  'kubectl delete',
  'helm uninstall',
  'helm delete',
  'terraform destroy',
  'pulumi destroy',
  'cdk destroy',
  'aws s3 rm',
  'aws s3 rb',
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
  if (tool === 'gh') return githubGate(args, context, cwd);
  if (tool === 'vercel') {
    let action: string | undefined;
    for (const arg of cliArguments(args, ['--token', '-t', '--scope', '-S', '--cwd'])) {
      if ('operand' in arg) action ??= arg.operand;
      else if (['--version', '-v', '--help', '-h'].includes(arg.flag)) return;
    }
    return action && vercelSubcommands.has(action) ? undefined : 'deploy';
  }
  const [action, sub] = operands(args, valueOptions.get(tool));
  const verbs = [`${tool} ${action}`, `${tool} ${action} ${sub}`];
  if (verbs.some((verb) => deployments.has(verb))) return 'deploy';
  if (verbs.some((verb) => teardowns.has(verb)) || deletesData(tool, args, context, cwd))
    return 'delete';
  if (['aws', 'gcloud', 'az'].includes(tool)) return cloudGate(tool, args);
  if (spends(tool, args)) return 'spend';
  if (sendsOutside(tool, args))
    return mergesByHttp(args, context) ? 'merge-to-main' : 'send-outside';
}

const cloudGlobalValues =
  '--region --profile --endpoint-url --output -o --query --ca-bundle --cli-connect-timeout --cli-read-timeout --project --account --configuration --billing-project --impersonate-service-account --flags-file --format --verbosity --zone --subscription'.split(
    ' ',
  );
/** The options before a tool's action that take a value, which would read as the action. */
const valueOptions = new Map([
  ['kubectl', kubectlOptions],
  ['npm', ['--prefix', '-C', '-w', '--workspace']],
  ['pnpm', ['--dir', '-C', '-F', '--filter']],
  ['yarn', ['--cwd']],
  ['aws', cloudGlobalValues],
]);
const cloudGlobalSwitches = new Set(
  '--quiet -q --debug --verbose --no-user-output-enabled --no-cli-pager --no-cli-auto-prompt --cli-auto-prompt --no-paginate --no-sign-request --no-verify-ssl --only-show-errors'.split(
    ' ',
  ),
);

function cloudGate(tool: string, args: string[]): PromptGate | undefined {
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
    if (tool === 'aws') {
      if (word.startsWith('create-') || word === 'run-instances') return 'spend';
      return /^(delete|terminate)-/.test(word) ? 'delete' : undefined;
    }
    if (word === 'create' || (tool === 'gcloud' && word === 'deploy')) return 'spend';
    if (/^delete(-|$)/.test(word)) return 'delete';
    if (/^(describe|list|show|get|update|remove|add|set|start|stop|wait|ssh|scp)(-|$)/.test(word))
      return;
  }
}

function spends(tool: string, args: string[]): boolean {
  if (tool === 'stripe') {
    const [resource, action] = operands(args, ['--project-name', '--api-key', '--stripe-account']);
    const resources = ['charges', 'payment_intents', 'payment-intents', 'subscriptions'];
    return resources.includes(resource) && action === 'create';
  }
  return false;
}

/** How scp and rsync name a file on another machine. */
const remotePath = /^(?:[^/:\s]+|\[[^\]]+\]):/;
const scpOptions = '-c -D -F -i -J -l -o -P -S -X'.split(' ');
const rsyncOptions =
  '-B -e -f -M -T --rsh --exclude --exclude-from --include --include-from --filter --files-from --rsync-path --bwlimit --timeout --port --log-file --backup-dir --partial-dir --temp-dir --compare-dest --copy-dest --link-dest --out-format --usermap --groupmap --chown --password-file'.split(
    ' ',
  );

function sendsOutside(tool: string, args: string[]): boolean {
  if (['curl', 'wget', 'http', 'xh'].includes(tool)) return sendsHttp(tool, args);
  if (tool === 'scp' || tool === 'rsync') {
    const values = tool === 'scp' ? scpOptions : rsyncOptions;
    // Both clients put the destination after all sources, even when options follow it.
    const destination = operands(args, values, true).at(-1);
    return remotePath.test(destination ?? '');
  }
  return tool === 'mail' || tool === 'sendmail';
}

function deletesData(tool: string, args: string[], context: GateContext, cwd: string): boolean {
  if (['rm', 'rmdir', 'unlink', 'shred', 'trash'].includes(tool)) {
    return operands(args).some((path) => losesFiles(path, context, cwd));
  }
  if (tool === 'find' && args.includes('-delete'))
    return findRoots(args).some((path) => losesFiles(path, context, cwd));
  if (tool === 'rsync') {
    const parsed = [...cliArguments(args, rsyncOptions, true)];
    if (parsed.some((arg) => 'flag' in arg && ['-n', '--dry-run'].includes(arg.flag))) return false;
    const paths = parsed.flatMap((arg) => ('operand' in arg ? [arg.operand] : []));
    const destination = paths.splice(-1);
    const emptied = [
      ...(args.some((arg) => arg.startsWith('--del')) ? destination : []),
      ...(args.includes('--remove-source-files') ? paths : []),
    ];
    return emptied.some((path) => remotePath.test(path) || losesFiles(path, context, cwd));
  }
  if (!['psql', 'mysql', 'sqlite3'].includes(tool)) return false;
  const literals =
    tool === 'mysql' ? /'(?:''|\\[\s\S]|[^'\\])*'|"(?:""|\\[\s\S]|[^"\\])*"/g : /'(?:''|[^'])*'/g;
  return args.some((arg) => /\b(DROP|TRUNCATE)\b/i.test(arg.replace(literals, ' ')));
}
