import { readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

export interface WindowsCmdInvocation {
  command: string;
  args: string[];
  windowsVerbatimArguments: true;
}

const META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

// npm's Windows `.cmd` launcher invokes `%_prog%` with the package's JavaScript
// entry point. Resolve that entry point so long-lived provider processes can
// run under Node directly; the Factory SDK does not expose cmd.exe's required
// verbatim-argument spawn option.
export function windowsNpmShimTarget(command: string): string | undefined {
  if (!/\.(?:cmd|bat)$/i.test(command)) return undefined;
  let text: string;
  try {
    text = readFileSync(command, 'utf8');
  } catch {
    return undefined;
  }
  const target = /"%_prog%"\s+"%dp0%([^"\r\n]+)"/i.exec(text)?.[1];
  if (!target) return undefined;
  return join(dirname(command), target.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep));
}

// cmd.exe parses its /c command before the batch shim parses it again. The
// quoting and double escaping follow the established cross-spawn algorithm.
export function windowsCmdInvocation(
  command: string,
  args: string[],
  commandShell = process.env.ComSpec,
): WindowsCmdInvocation {
  const doubleEscape = /\.(?:cmd|bat)$/i.test(command);
  const shellCommand = [
    escapeCommand(command),
    ...args.map((arg) => escapeArgument(arg, doubleEscape)),
  ].join(' ');
  return {
    command: commandShell?.trim() ? commandShell : 'cmd.exe',
    args: ['/d', '/s', '/c', `"${shellCommand}"`],
    windowsVerbatimArguments: true,
  };
}

function escapeCommand(value: string): string {
  return value.replace(META_CHARS, '^$1');
}

function escapeArgument(value: string, doubleEscape: boolean): string {
  let escaped = value.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  escaped = escaped.replace(/(?=(\\+?)?)\1$/, '$1$1');
  escaped = `"${escaped}"`.replace(META_CHARS, '^$1');
  return doubleEscape ? escaped.replace(META_CHARS, '^$1') : escaped;
}
