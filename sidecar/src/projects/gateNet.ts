import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';

export type GateKind =
  | 'merge-to-main'
  | 'deploy'
  | 'delete'
  | 'spend'
  | 'send-outside'
  | 'change-goal';
type PromptGate = Exclude<GateKind, 'change-goal'>;
export type GateClassification =
  | { kind: GateKind | 'unreadable'; reason: string }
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
  defaultBranch?: string;
  currentBranch?: string;
  homeDir?: string;
}

const reasons = {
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
  if (request.toolKind === 'delete' && paths.some((path) => outside(path, context))) {
    return { kind: 'delete', reason: reasons.delete };
  }
  const kind = mcpGate(request, name) ?? shellGate(command, context);
  return kind ? { kind, reason: reasons[kind] } : { kind: 'none', reason: null };
}

function mcpGate(request: GatePrompt, name?: string): PromptGate | undefined {
  if (!name) return;
  if (
    !request.mcpTool &&
    !request.mcpServer &&
    request.toolKind !== 'mcp' &&
    !name.startsWith('mcp__')
  ) {
    return;
  }
  const tokens = name
    .replace(/^mcp__.*?__/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  const spend = ['purchase', 'pay', 'checkout', 'order', 'subscribe'];
  const send = ['send', 'post', 'reply', 'publish', 'message', 'email', 'tweet'];
  if (tokens.some((token) => spend.includes(token))) return 'spend';
  if (tokens.some((token) => send.includes(token))) return 'send-outside';
}

function shellGate(command: string | undefined, context: GateContext): PromptGate | undefined {
  if (!command) return;
  const commands = shellCommands(command);
  for (const words of commands) {
    const [tool, ...args] = unwrap(words);
    if (!tool) continue;
    if (['sh', 'bash', 'zsh'].includes(tool)) {
      const index = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
      if (index >= 0 && args[index + 1]) {
        for (const nested of shellCommands(args[index + 1])) commands.push(nested);
      }
      continue;
    }
    const kind = classifyCommand(tool, args, context);
    if (kind) return kind;
  }
}

function outside(path: string, context: GateContext, cwd = context.worktree): boolean {
  const expanded = path.replace(/^~(?=\/|$)/, () => context.homeDir ?? homedir());
  const fromRoot = relative(context.worktree, resolve(cwd, expanded));
  return fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
}

// Substitutions have their own quoting rules, even inside double quotes. Never evaluate them.
function shellCommands(source: string): string[][] {
  const commands: string[][] = [];
  const stack: { words: string[]; word: string; quote: string; end: string }[] = [];
  let words: string[] = [];
  let word: string | undefined;
  let quote = '';
  let i = 0;
  const append = (text: string) => {
    word = (word ?? '') + text;
  };
  const finishWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const finishCommand = () => {
    finishWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const startSubstitution = (c: string) => {
    // Keep the argument slot so a flag consuming the substitution won't consume the next word.
    stack.push({ words, word: (word ?? '') + '$()', quote, end: c === '`' ? '`' : ')' });
    if (c === '$') i++;
    words = [];
    word = undefined;
    quote = '';
  };
  const consumeQuoted = (c: string, substitution: boolean) => {
    if (c === quote) {
      quote = '';
    } else if (quote === "'") {
      append(c);
    } else if (c === '\\' && i + 1 < source.length) {
      const next = source[++i];
      if (next !== '\n') {
        append(quote && !'\\$"`'.includes(next) ? '\\' + next : next);
      }
    } else if (quote && !substitution) {
      append(c);
    } else if (c === '"' || c === "'") {
      append('');
      quote = c;
    } else {
      return false;
    }
    return true;
  };
  for (; i < source.length; i++) {
    const c = source[i];
    const substitution = c === '`' || source.startsWith('$(', i);
    if (consumeQuoted(c, substitution)) continue;
    const parent = stack.at(-1);
    if (!quote && parent?.end === c) {
      finishCommand();
      stack.pop();
      ({ words, word, quote } = parent);
    } else if (substitution) {
      startSubstitution(c);
    } else if (c === '#' && word === undefined) {
      while (i + 1 < source.length && source[i + 1] !== '\n') i++;
    } else if (';&|\n()'.includes(c)) {
      finishCommand();
    } else if (/\s/.test(c)) {
      finishWord();
    } else {
      append(c);
    }
  }
  finishCommand();
  return commands;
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

function unwrap(words: string[]) {
  let i = 0;
  while (i < words.length) {
    const word = words[i++];
    if (/^[a-z_]\w*=/i.test(word)) continue;
    const tool = basename(word);
    if (tool === 'pnpm' && words[i] === 'dlx') i++;
    else if (!['sudo', 'env', 'npx', 'bunx', 'uvx'].includes(tool)) {
      return [tool, ...words.slice(i)];
    }
    while (words[i]?.startsWith('-')) {
      const flag = words[i++];
      if (flag === '--') break;
      if (wrapperOptions.has(flag)) i++;
    }
  }
  return [];
}

function operands(args: string[], valueFlags: string[] = []): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return result.concat(args.slice(i + 1));
    if (valueFlags.includes(arg)) i++;
    else if (!arg.startsWith('-')) result.push(arg);
  }
  return result;
}

function git(args: string[], context: GateContext): PromptGate | undefined {
  let cwd = context.worktree;
  let i = 0;
  while (args[i]?.startsWith('-')) {
    const flag = args[i++];
    if (flag === '-C' && args[i]) cwd = resolve(cwd, args[i++]);
    else if (flag === '-c' || flag === '--git-dir' || flag === '--work-tree') i++;
  }
  const action = args[i++];
  const flags = args.slice(i);
  if (action === 'clean') {
    const paths = operands(flags, ['-e', '--exclude']);
    if ((paths.length ? paths : ['.']).some((path) => outside(path, context, cwd))) return 'delete';
  }
  if (action === 'push') return pushGate(flags, context);
}

function pushGate(flags: string[], context: GateContext): PromptGate | undefined {
  const [remote, ...refs] = operands(flags, ['-o', '--push-option', '--receive-pack', '--exec']);
  if (
    flags.includes('--delete') ||
    flags.includes('-d') ||
    refs.some((ref) => /^\+?:\S/.test(ref))
  ) {
    return 'delete';
  }
  if (remote === 'heroku') return 'deploy';
  const defaults = ['main', 'master', context.defaultBranch?.replace(/^refs\/heads\//, '')];
  for (const ref of refs.length ? refs : ['HEAD']) {
    const target = ref.slice(ref.lastIndexOf(':') + 1).replace(/^\+?(?:refs\/heads\/)?/, '');
    const branch =
      target === 'HEAD' ? context.currentBranch?.replace(/^refs\/heads\//, '') : target;
    if (branch && defaults.includes(branch)) return 'merge-to-main';
  }
}

const requestOptions = ['-X', '--method', '--request', '-H', '--header'];

function githubGate(args: string[]): PromptGate | undefined {
  const [action, sub] = operands(args, ['-R', '--repo']);
  if (action === 'api') return githubApi(args.slice(args.indexOf(action) + 1));
  const operation = `${action} ${sub}`;
  if (operation === 'pr merge') return 'merge-to-main';
  if (['release create', 'workflow run'].includes(operation)) return 'deploy';
  if (['repo delete', 'release delete'].includes(operation)) return 'delete';
  if (['issue create', 'issue comment', 'pr comment', 'pr review'].includes(operation)) {
    return 'send-outside';
  }
}

function githubApi(args: string[]): PromptGate | undefined {
  const endpoint = operands(args, [
    ...requestOptions,
    '-f',
    '-F',
    '--field',
    '--raw-field',
    '--input',
    '--hostname',
    '-q',
    '--jq',
  ]).at(0);
  const path = endpoint?.split('?')[0].replace(/\/$/, '') ?? '';
  if (/\/(merges|pulls\/\d+\/merge)$/.test(path)) return 'merge-to-main';
  const fields = args.some((arg) => /^(-[fF]|--(field|raw-field|input)(=|$))/.test(arg));
  const method = requestMethod(args) ?? (fields ? 'POST' : 'GET');
  if (method === 'POST' && path.endsWith('/pulls')) return;
  if (fields || ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return 'send-outside';
}

function requestMethod(args: string[]) {
  for (const [i, arg] of args.entries()) {
    if (['-X', '--request', '--method'].includes(arg)) return args[i + 1]?.toUpperCase();
    const match = /^(?:-X=?|--(?:request|method)=)(.+)/.exec(arg);
    if (match) return match[1].toUpperCase();
  }
}

function sendsHttp(tool: string, args: string[]): boolean {
  const httpie = tool === 'http' || tool === 'xh';
  const targets = operands(args, [
    ...requestOptions,
    '-u',
    '--user',
    '-o',
    '--output',
    '-d',
    '--data',
    '--data-raw',
    '--data-binary',
    '--data-urlencode',
    '--data-ascii',
    '-F',
    '-T',
    '--upload-file',
    '--post-data',
    '--post-file',
    '--body-data',
    '--body-file',
    ...(httpie ? [] : ['--form', '--json']),
  ]);
  const method = requestMethod(args) ?? (httpie ? httpieMethod(targets) : undefined);
  const data = args.some((arg) =>
    /^(-[dFT]|--(data[\w-]*|upload-file|form|json|(?:post|body)-(?:data|file))(=|$))/.test(arg),
  );
  if (!data && (!method || method === 'GET' || method === 'HEAD')) return false;
  for (const arg of args) if (arg.startsWith('--url=')) targets.push(arg.slice(6));
  // HTTPie accepts one URL followed by request fields; curl and wget can target multiple hosts.
  return (httpie ? targets.slice(0, 1) : targets).some((target) => {
    if (/^(?:https?:\/\/)?::1(?::\d+)?(?:[/?#]|$)/i.test(target)) return false;
    const url = URL.parse(target.includes('://') ? target : `http://${target}`);
    return !url || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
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

function classifyCommand(
  tool: string,
  args: string[],
  context: GateContext,
): PromptGate | undefined {
  if (tool === 'git') return git(args, context);
  if (tool === 'gh') return githubGate(args);
  const [action, sub] = operands(args, [
    '--context',
    '--namespace',
    '-n',
    '--kubeconfig',
    '--token',
    '--scope',
    '--cwd',
  ]);
  const verb = `${tool} ${action}`;
  if (tool === 'vercel' && (!action || action === 'deploy' || args.includes('--prod'))) {
    return 'deploy';
  }
  if (deployments.has(verb) || (verb === 'kubectl set' && sub === 'image')) return 'deploy';
  if (deletesData(tool, args, context)) return 'delete';
  if (spends(tool, args)) return 'spend';
  if (sendsOutside(tool, args)) return 'send-outside';
}

function spends(tool: string, args: string[]): boolean {
  if (tool === 'aws') {
    return args.some((arg) => arg.startsWith('create-') || arg === 'run-instances');
  }
  if (tool === 'gcloud') return args.includes('create') || args.includes('deploy');
  if (tool === 'az') return args.includes('create');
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
    return /^(?:[^/:\s]+|\[[^\]]+\]):/.test(args.at(-1) ?? '');
  }
  return tool === 'mail' || tool === 'sendmail';
}

function deletesData(tool: string, args: string[], context: GateContext): boolean {
  if (['rm', 'rmdir', 'unlink', 'shred', 'trash'].includes(tool)) {
    return operands(args).some((path) => outside(path, context));
  }
  if (tool === 'find' && args.includes('-delete')) {
    for (const path of args) {
      if (['-H', '-L', '-P', '--'].includes(path)) continue;
      if (path.startsWith('-')) break;
      if (outside(path, context)) return true;
    }
  }
  return (
    ['psql', 'mysql', 'sqlite3'].includes(tool) &&
    args.some((arg) => /\b(DROP|TRUNCATE)\b/i.test(arg))
  );
}
