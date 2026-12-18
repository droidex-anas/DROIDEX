import type { ProviderInstallSpec, ProviderKind } from './providers.js';

function scriptInstaller(url: string, label = 'Official installer'): ProviderInstallSpec {
  return {
    channel: 'script',
    label,
    displayCommand: `curl -fsSL ${url} | bash`,
    exec: {
      command: 'sh',
      args: [
        '-c',
        `f="$(mktemp)" && curl -fsSL ${url} -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r`,
      ],
    },
  };
}

// Installer payloads are separate so the initial renderer bundle can drop shell and
// package-manager command strings while still using the shared provider registry.
export const PROVIDER_INSTALLERS: Record<ProviderKind, readonly ProviderInstallSpec[]> = {
  droid: [
    {
      channel: 'script',
      label: 'Official installer',
      displayCommand: 'curl -fsSL https://app.factory.ai/cli | sh',
    },
    { channel: 'brew', label: 'Homebrew', displayCommand: 'brew install --cask droid' },
    { channel: 'npm', label: 'npm', displayCommand: 'npm install -g @factory/cli' },
  ],
  claude: [
    /* @__PURE__ */ scriptInstaller('https://claude.ai/install.sh', 'Native installer'),
    {
      channel: 'brew',
      label: 'Homebrew',
      displayCommand: 'brew install --cask claude-code',
      exec: { command: 'brew', args: ['install', '--cask', 'claude-code'] },
    },
    {
      channel: 'npm',
      label: 'npm',
      displayCommand: 'npm install -g @anthropic-ai/claude-code',
      exec: { command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
    },
  ],
  codex: [
    {
      channel: 'brew',
      label: 'Homebrew',
      displayCommand: 'brew install --cask codex',
      exec: { command: 'brew', args: ['install', '--cask', 'codex'] },
    },
    {
      channel: 'npm',
      label: 'npm',
      displayCommand: 'npm install -g @openai/codex',
      exec: { command: 'npm', args: ['install', '-g', '@openai/codex'] },
    },
  ],
  devin: [
    /* @__PURE__ */ scriptInstaller('https://cli.devin.ai/install.sh'),
    {
      channel: 'brew',
      label: 'Homebrew',
      displayCommand: 'brew install --cask devin-cli',
      exec: { command: 'brew', args: ['install', '--cask', 'devin-cli'] },
    },
  ],
  opencode: [
    /* @__PURE__ */ scriptInstaller('https://opencode.ai/v2/install'),
    {
      channel: 'npm',
      label: 'npm',
      displayCommand: 'npm install -g @opencode/cli',
      exec: { command: 'npm', args: ['install', '-g', '@opencode/cli'] },
    },
    {
      channel: 'brew',
      label: 'Homebrew',
      displayCommand: 'brew install anomalyco/tap/opencode-v2',
      exec: { command: 'brew', args: ['install', 'anomalyco/tap/opencode-v2'] },
    },
  ],
  grok: [
    /* @__PURE__ */ scriptInstaller('https://x.ai/cli/unified/install.sh'),
    {
      channel: 'brew',
      label: 'Homebrew',
      displayCommand: 'brew install --cask grok-build',
      exec: { command: 'brew', args: ['install', '--cask', 'grok-build'] },
    },
    {
      channel: 'powershell',
      label: 'PowerShell installer',
      displayCommand: 'irm https://x.ai/cli/unified/install.ps1 | iex',
      exec: {
        command: 'powershell',
        args: ['-NoProfile', '-Command', 'irm https://x.ai/cli/unified/install.ps1 | iex'],
      },
    },
  ],
  copilot: [
    /* @__PURE__ */ scriptInstaller('https://gh.io/copilot-install'),
    {
      channel: 'brew',
      label: 'Homebrew',
      displayCommand: 'brew install --cask copilot-cli',
      exec: { command: 'brew', args: ['install', '--cask', 'copilot-cli'] },
    },
    {
      channel: 'npm',
      label: 'npm',
      displayCommand: 'npm install -g @github/copilot',
      exec: { command: 'npm', args: ['install', '-g', '@github/copilot'] },
    },
  ],
};
