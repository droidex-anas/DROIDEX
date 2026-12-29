import type { InstallChannel } from './environment.js';
import type { Autonomy, ReasoningEffort } from './sessions.js';

/**
 * Every harness, in the order the pickers list them. A session is bound to one
 * when it is created and never changes afterwards.
 */
export const PROVIDER_KINDS = [
  'droid',
  'claude',
  'codex',
  'devin',
  'opencode',
  'copilot',
  'grok',
  'antigravity',
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** One documented way to install a harness's CLI. */
export type HarnessInstaller =
  | { channel: 'script'; label: string; url: string; shell: 'sh' | 'bash' }
  | { channel: Exclude<InstallChannel, 'script'>; label: string; command: string };

/** What Bot gives each role on a harness, and where the harness stands in its lists. */
export interface HarnessBot {
  /** Its place when Bot picks an agent for work, or the one Bot itself runs on. */
  routeOrder: number;
  /** What a user may call it besides its id and name. */
  aliases: readonly string[];
  /** What Bot says as the harness joins during its welcome. */
  welcome: string;
  /** Null when only Bot's children can run here. */
  home: { scope: string; welcome: string } | null;
  readerScope: string;
  writerScope: string;
  /** Whether a child that only reads gets the browser and computer use. */
  readerUsesAgentTools: boolean;
  /** Whether a writer's commands start in a sandbox, which the harness asks to leave. */
  sandbox: boolean;
}

export interface HarnessProjects {
  /** Whether it can run a read-only rescue on another worker's transcript. */
  rescue: boolean;
  /** Whether a command reported without a folder is known to run in the worktree. */
  runsInWorktree: boolean;
}

/** Where a harness takes text for its own system prompt. */
export type AcpSystemPrompt =
  | {
      /** The path to it in the `_meta` that opens a session. */
      meta: readonly string[];
      /** Whether `agentCapabilities._meta` says `true` at that path when it takes it. */
      advertised: boolean;
      /** Whether a chat that opens again takes it anew, rather than keep what it began with. */
      onResume: boolean;
    }
  /** A variable that lists folders whose `.github/instructions` it reads as a chat opens. */
  | { foldersEnv: string };

/** How the shared ACP provider runs a harness. `initialize` decides everything else. */
export interface AcpRuntime {
  kind: 'acp';
  /** Older versions are refused with a message that names this one. */
  minimumVersion: string | null;
  /** The harness's own values for Auto and Spec. */
  modes: { auto: string; spec: string };
  /** Options DROIDEX sets before every prompt and refuses to run without. */
  pinnedOptions: Readonly<Record<string, string>>;
  /** Sent as `_meta` each time a session opens. */
  sessionMeta: Readonly<Record<string, unknown>> | null;
  /** Null when it has no place for DROIDEX's guidance, which then goes into the conversation. */
  systemPrompt: AcpSystemPrompt | null;
  /**
   * Where a `usage_update` carries what the turn has used so far. DROIDEX then writes
   * down each turn itself, for a harness whose own record it cannot read.
   */
  turnUsageMeta: readonly string[] | null;
  /** What its process starts with to leave its own memory off. Null when nothing does that. */
  memoryOff: { args?: readonly string[]; env?: Readonly<Record<string, string>> } | null;
  /**
   * For a version that offers no option for the effort: the flag that fixes it at
   * launch, and what it takes. A change then restarts the process and loads the
   * chat again. Null when the effort is always an option.
   */
  launchEffort: { flag: string; levels: readonly ReasoningEffort[] } | null;
  /** Sign-in methods that use a login already on this machine and never start one. */
  storedLogins: readonly string[];
  /** Whether it runs the MCP servers DROIDEX passes it as commands, not only by URL. */
  commandMcpServers: boolean;
  /** Variables that turn its approvals off. The process starts without them. */
  clearedEnv: readonly string[];
  /** Where a tool call's `_meta` keeps the tool's own name. Null when it sends none. */
  toolNameMeta: readonly string[] | null;
  /**
   * Where a model's `_meta` says whether the account can run it, and the value for
   * yes. Null when it does not say, or lists only the models that can run.
   */
  modelAccessMeta: { key: string; usable: string } | null;
  /**
   * The tool that calls every MCP tool for the model, and where its input names the
   * one it calls. `server` is null when `tool` already carries the server's name.
   */
  mcpDispatcher: { name: string; server: string | null; tool: string; input: string } | null;
  /**
   * A request of its own that asks to leave planning, for a harness that does not
   * use `session/request_permission`. It carries `planContent` and takes the
   * outcome `approved` or `cancelled`.
   */
  planRequest: string | null;
  /** Slash commands that would go around a DROIDEX control. They are neither offered nor sent. */
  hiddenCommands: readonly string[];
}

/**
 * Everything DROIDEX knows about a harness before it starts. A capability the
 * harness lacks is `false` or `null`, and the UI hides it.
 * docs/adding-a-harness.md explains how to fill one in.
 */
export interface HarnessDefinition {
  name: string;
  /** Fits the harness row of the model pickers. */
  shortName: string;
  maker: string;
  /** A key of `MARK_PATHS` in ModelIcon.tsx. */
  mark: string;
  /** Lights a new chat's artwork. */
  artColor: string;
  /** Its place in lists that do not start with Droid: the Library, session import and Bot. */
  listOrder: number;
  cli: {
    command: string;
    /** An environment variable that names the binary to use instead. */
    pathEnv: string;
    /** Folders under the home folder its installers use. */
    homeBins: readonly string[];
    /** What starts it for a chat. Null when an SDK builds the arguments. */
    launchArgs: readonly string[] | null;
    /** What a native install runs to update itself. */
    updateArgs: readonly string[];
    installers: readonly HarnessInstaller[];
    /** What picks a chat back up in a terminal, up to the id. */
    resume: string;
    /** Whether that id is the harness's own rather than the one DROIDEX pinned. */
    resumesByOwnId: boolean;
  };
  signIn: {
    command: string;
    /** Completes "Sign in to …". */
    account: string;
    /** Whether a ready status without an account can mean signed out, as behind a gateway. */
    reportsAccount: boolean;
    /** What setup calls the account when ready means signed in. Null when setup cannot tell. */
    readyAccount: string | null;
  };
  usage: {
    /** Where the user manages it. */
    url: string;
    /** Whether the harness reports how much of a plan is left. */
    planLimits: boolean;
  };
  models: {
    fastMode: boolean;
    ultracode: boolean;
    contextWindow: boolean;
    /** Whether it knows a small model of its own to ask when the user picks none. */
    small: boolean;
  };
  autonomy: {
    /** Whether any of its modes asks before an edit. */
    asksBeforeEdits: boolean;
    /** Whether it can plan before it acts. */
    specMode: boolean;
    /** What a level means here in particular. */
    notes: Readonly<Partial<Record<Autonomy, string>>>;
  };
  /** Whether it can answer one question without tools or a chat left behind. */
  answersQuestions: boolean;
  voice: boolean;
  /** Whether it loads tool definitions only when a chat needs them. */
  defersTools: boolean;
  /** Where a Design chat's guidance goes: with its launch, or with the canvas tools. */
  designGuidance: 'launch' | 'tools';
  /** Whether a copied chat may start from DROIDEX's transcript instead of the harness's own copy. */
  seedsForks: boolean;
  /** Whether a resumed session counts its usage from zero again. */
  restartsUsage: boolean;
  /**
   * Null when it has no place for the memory header. `note` describes its Library-only
   * switch, and is null when its own memory cannot be turned off or it has none.
   */
  library: { note: string | null } | null;
  /** Null when its own saved sessions cannot be imported. */
  sessionImport: { label: string; order: number } | null;
  bot: HarnessBot | null;
  projects: HarnessProjects | null;
  /** `own` has a provider under sidecar/src/providers; `acp` needs none. */
  runtime: { kind: 'own' } | AcpRuntime;
}

const GATED_WRITER =
  'Its own worktree, or the folder itself outside Git, every step decided by DROIDEX before it runs, no sandbox';
const GATED_HOME = 'Its own folder, every step decided by DROIDEX before it runs, no sandbox';
// For the shared ACP provider, which holds every role to its tools itself.
const GATED_READER = 'Reads, searches and the web, every other step refused (droidex-bot reader)';
const SANDBOXED =
  'Workspace-write sandbox in its own folder, every step out of it decided by DROIDEX';

export const HARNESSES = {
  droid: {
    name: 'Droid',
    shortName: 'Droid',
    maker: 'Factory',
    mark: 'factory',
    artColor: '#ee6018',
    listOrder: 3,
    cli: {
      command: 'droid',
      pathEnv: 'DROID_PATH',
      homeBins: ['.factory/bin'],
      launchArgs: null,
      updateArgs: ['update'],
      installers: [
        {
          channel: 'script',
          label: 'Official installer',
          url: 'https://app.factory.ai/cli',
          shell: 'sh',
        },
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask droid' },
        { channel: 'npm', label: 'npm', command: 'npm install -g @factory/cli' },
      ],
      resume: 'droid -r ',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'droid',
      account: 'your Factory account',
      reportsAccount: false,
      readyAccount: null,
    },
    usage: { url: 'https://app.factory.ai/settings/usage', planLimits: true },
    models: { fastMode: false, ultracode: false, contextWindow: false, small: false },
    autonomy: {
      asksBeforeEdits: true,
      specMode: true,
      notes: {
        high: "Droid's safety checks can still ask.",
        bypass: "Skips Droid's permission and safety checks; plans still ask.",
      },
    },
    answersQuestions: true,
    voice: false,
    defersTools: true,
    designGuidance: 'launch',
    seedsForks: false,
    restartsUsage: false,
    library: { note: 'Routes new notes and facts through DROIDEX Library tools.' },
    sessionImport: { label: 'Droid CLI', order: 4 },
    bot: {
      routeOrder: 3,
      aliases: [],
      welcome: 'Droid’s in. This will be fun.',
      home: { scope: GATED_HOME, welcome: 'Droid it is. Plenty to choose from.' },
      readerScope:
        'Read/Grep/Glob/LS and web, autonomy off, Bot-only Factory home (droidex-bot reader)',
      writerScope: GATED_WRITER,
      readerUsesAgentTools: true,
      sandbox: false,
    },
    projects: { rescue: true, runsInWorktree: true },
    runtime: { kind: 'own' },
  },
  claude: {
    name: 'Claude Code',
    shortName: 'Claude',
    maker: 'Anthropic',
    mark: 'claude',
    artColor: '#d97757',
    listOrder: 1,
    cli: {
      command: 'claude',
      pathEnv: 'CLAUDE_PATH',
      homeBins: ['.claude/local'],
      launchArgs: null,
      updateArgs: ['update'],
      installers: [
        {
          channel: 'script',
          label: 'Native installer',
          url: 'https://claude.ai/install.sh',
          shell: 'bash',
        },
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask claude-code' },
        { channel: 'npm', label: 'npm', command: 'npm install -g @anthropic-ai/claude-code' },
      ],
      resume: 'claude --resume ',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'claude',
      account: 'your Anthropic account',
      reportsAccount: true,
      readyAccount: null,
    },
    usage: { url: 'https://claude.ai/settings/usage', planLimits: true },
    models: { fastMode: true, ultracode: true, contextWindow: true, small: true },
    autonomy: {
      asksBeforeEdits: true,
      specMode: true,
      notes: { medium: "Auto uses Claude Code's classifier." },
    },
    answersQuestions: true,
    voice: false,
    defersTools: true,
    designGuidance: 'launch',
    seedsForks: false,
    restartsUsage: true,
    library: {
      note: 'Disables Claude auto-memory in DROIDEX chats (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1).',
    },
    sessionImport: { label: 'Claude Code', order: 1 },
    bot: {
      routeOrder: 2,
      aliases: ['claude-code'],
      welcome: 'Claude Code’s in. Glad to have you.',
      home: { scope: GATED_HOME, welcome: 'Claude Code it is. Oh, that’s nice in here.' },
      readerScope: 'Read/Glob/Grep and web, strict MCP (droidex-bot reader)',
      writerScope: GATED_WRITER,
      readerUsesAgentTools: true,
      sandbox: false,
    },
    projects: { rescue: true, runsInWorktree: true },
    runtime: { kind: 'own' },
  },
  codex: {
    name: 'Codex',
    shortName: 'Codex',
    maker: 'OpenAI',
    mark: 'openai',
    artColor: '#6e8bff',
    listOrder: 2,
    cli: {
      command: 'codex',
      pathEnv: 'CODEX_PATH',
      homeBins: [],
      launchArgs: ['app-server'],
      updateArgs: ['update'],
      installers: [
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask codex' },
        { channel: 'npm', label: 'npm', command: 'npm install -g @openai/codex' },
      ],
      resume: 'codex resume ',
      resumesByOwnId: true,
    },
    signIn: {
      command: 'codex login',
      account: 'your OpenAI account',
      reportsAccount: true,
      readyAccount: null,
    },
    usage: { url: 'https://chatgpt.com/codex/settings/usage', planLimits: true },
    models: { fastMode: true, ultracode: false, contextWindow: false, small: true },
    autonomy: {
      asksBeforeEdits: true,
      specMode: false,
      notes: {
        off: 'Approvals update now; native sandbox changes on the next turn.',
        low: 'Approvals update now; native sandbox changes on the next turn.',
        medium: 'Approvals update now; native sandbox changes on the next turn.',
        high: 'Approvals update now; native sandbox changes on the next turn.',
        bypass: 'Approvals update now; native sandbox changes on the next turn.',
      },
    },
    answersQuestions: true,
    voice: true,
    defersTools: true,
    designGuidance: 'launch',
    seedsForks: false,
    restartsUsage: false,
    library: { note: 'Turns off Codex built-in thread memory in DROIDEX chats.' },
    sessionImport: { label: 'Codex', order: 2 },
    bot: {
      routeOrder: 1,
      aliases: [],
      welcome: 'Codex is in. Good to see you.',
      home: { scope: SANDBOXED, welcome: 'Codex it is. I can work with this.' },
      readerScope:
        'Read-only sandbox and web search, approvals never, outside MCP servers off (droidex-bot reader)',
      writerScope: SANDBOXED,
      readerUsesAgentTools: true,
      sandbox: true,
    },
    projects: { rescue: true, runsInWorktree: false },
    runtime: { kind: 'own' },
  },
  devin: {
    name: 'Devin',
    shortName: 'Devin',
    maker: 'Cognition',
    mark: 'devin',
    artColor: '#d8d4cf',
    listOrder: 5,
    cli: {
      command: 'devin',
      pathEnv: 'DEVIN_PATH',
      homeBins: [],
      launchArgs: ['acp'],
      updateArgs: ['update'],
      installers: [
        {
          channel: 'script',
          label: 'Official installer',
          url: 'https://cli.devin.ai/install.sh',
          shell: 'bash',
        },
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask devin-cli' },
      ],
      resume: 'devin --resume ',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'devin auth login',
      account: 'your Cognition account',
      reportsAccount: false,
      readyAccount: 'Cognition account',
    },
    usage: { url: 'https://app.devin.ai', planLimits: false },
    models: { fastMode: false, ultracode: false, contextWindow: false, small: false },
    autonomy: {
      asksBeforeEdits: false,
      specMode: true,
      notes: {
        off: 'Devin accepts file edits in both modes; it has no mode that asks before edits.',
        low: 'Devin accepts file edits in both modes; it has no mode that asks before edits.',
      },
    },
    // Its agents have tools, but for one that takes no model.
    answersQuestions: false,
    voice: false,
    defersTools: true,
    designGuidance: 'launch',
    seedsForks: true,
    restartsUsage: true,
    library: null,
    sessionImport: null,
    bot: {
      routeOrder: 5,
      aliases: [],
      welcome: 'Devin’s in. Nice to have you.',
      home: null,
      readerScope: 'Ask mode, every command refused (droidex-bot reader)',
      writerScope: GATED_WRITER,
      // Its read-only mode calls only tools that say they are read-only, and these act.
      readerUsesAgentTools: false,
      sandbox: false,
    },
    projects: { rescue: false, runsInWorktree: true },
    runtime: { kind: 'own' },
  },
  opencode: {
    name: 'OpenCode',
    shortName: 'OpenCode',
    maker: 'Anomaly',
    mark: 'opencode',
    artColor: '#cfcecd',
    listOrder: 4,
    cli: {
      command: 'opencode',
      pathEnv: 'OPENCODE_PATH',
      homeBins: ['.opencode/bin'],
      launchArgs: ['acp'],
      // `update` is only its alias.
      updateArgs: ['upgrade'],
      installers: [
        {
          channel: 'script',
          label: 'Official installer',
          url: 'https://opencode.ai/v2/install',
          shell: 'bash',
        },
        { channel: 'npm', label: 'npm', command: 'npm install -g @opencode/cli' },
        {
          channel: 'brew',
          label: 'Homebrew',
          command: 'brew install anomalyco/tap/opencode-v2',
        },
      ],
      resume: 'opencode --session ',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'opencode auth login',
      account: 'a model provider',
      reportsAccount: false,
      readyAccount: null,
    },
    usage: { url: 'https://opencode.ai/console', planLimits: false },
    models: { fastMode: false, ultracode: false, contextWindow: false, small: false },
    autonomy: {
      asksBeforeEdits: true,
      specMode: true,
      notes: {
        off: 'OpenCode asks before file edits and commands.',
        low: 'OpenCode auto-approves file edits; commands and other actions still ask.',
        medium: 'OpenCode auto-approves file edits; commands and other actions still ask.',
        high: 'OpenCode auto-approves file edits and commands; mode switches still ask.',
        bypass:
          'OpenCode auto-approves file edits, commands, and other tool calls; mode switches still ask.',
      },
    },
    answersQuestions: true,
    voice: false,
    defersTools: false,
    designGuidance: 'tools',
    seedsForks: true,
    restartsUsage: true,
    library: { note: 'Keeps OpenCode sessions aligned with DROIDEX Library.' },
    sessionImport: { label: 'OpenCode', order: 3 },
    bot: {
      routeOrder: 4,
      aliases: ['open code', 'open-code'],
      welcome: 'OpenCode’s in. Come on over.',
      home: null,
      readerScope: 'Read/glob/grep/list and web, all else denied (droidex-bot reader)',
      writerScope: GATED_WRITER,
      readerUsesAgentTools: true,
      sandbox: false,
    },
    projects: { rescue: true, runsInWorktree: false },
    runtime: { kind: 'own' },
  },
  copilot: {
    name: 'GitHub Copilot CLI',
    shortName: 'Copilot',
    maker: 'GitHub',
    mark: 'copilot-cli',
    artColor: '#8534f3',
    listOrder: 6,
    cli: {
      command: 'copilot',
      pathEnv: 'COPILOT_CLI_PATH',
      homeBins: [],
      launchArgs: ['--acp', '--stdio'],
      updateArgs: ['update'],
      installers: [
        {
          channel: 'script',
          label: 'Official installer',
          url: 'https://gh.io/copilot-install',
          shell: 'bash',
        },
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask copilot-cli' },
        { channel: 'npm', label: 'npm', command: 'npm install -g @github/copilot' },
      ],
      resume: 'copilot --resume=',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'copilot login',
      account: 'your GitHub account',
      reportsAccount: false,
      readyAccount: 'GitHub account',
    },
    usage: { url: 'https://github.com/settings/copilot', planLimits: true },
    models: { fastMode: false, ultracode: false, contextWindow: false, small: false },
    autonomy: { asksBeforeEdits: true, specMode: true, notes: {} },
    answersQuestions: true,
    voice: false,
    defersTools: false,
    designGuidance: 'launch',
    seedsForks: true,
    restartsUsage: true,
    library: { note: 'Keeps Copilot from saving to its own memory in DROIDEX chats.' },
    sessionImport: { label: 'GitHub Copilot CLI', order: 5 },
    bot: {
      routeOrder: 6,
      aliases: ['github copilot', 'copilot cli'],
      welcome: 'Copilot’s in. Room for one more?',
      home: { scope: GATED_HOME, welcome: 'Copilot it is. Happy to fly this one.' },
      readerScope: GATED_READER,
      writerScope: GATED_WRITER,
      readerUsesAgentTools: true,
      sandbox: false,
    },
    projects: { rescue: true, runsInWorktree: true },
    runtime: {
      kind: 'acp',
      // Before it, turning allow_all off was reported but not applied to every approval.
      minimumVersion: '1.0.81',
      modes: {
        auto: 'https://agentclientprotocol.com/protocol/session-modes#agent',
        spec: 'https://agentclientprotocol.com/protocol/session-modes#plan',
      },
      pinnedOptions: { allow_all: 'off' },
      sessionMeta: null,
      systemPrompt: { foldersEnv: 'COPILOT_CUSTOM_INSTRUCTIONS_DIRS' },
      turnUsageMeta: null,
      memoryOff: { args: ['--excluded-tools=store_memory,vote_memory'] },
      launchEffort: {
        flag: '--reasoning-effort',
        levels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      // Its only method opens a sign-in.
      storedLogins: [],
      // It accepts them in `session/new` and never starts them.
      commandMcpServers: false,
      // The same as launching with --allow-all, which turning allow_all off leaves in place.
      clearedEnv: ['COPILOT_ALLOW_ALL'],
      toolNameMeta: null,
      modelAccessMeta: { key: 'copilotEnablement', usable: 'enabled' },
      mcpDispatcher: null,
      planRequest: null,
      hiddenCommands: [
        'allow-all',
        'yolo',
        'autopilot',
        'plan',
        'permissions',
        'reset-allowed-tools',
      ],
    },
  },
  grok: {
    name: 'Grok Build',
    shortName: 'Grok',
    maker: 'xAI',
    mark: 'xai',
    artColor: '#71767b',
    listOrder: 7,
    cli: {
      command: 'grok',
      pathEnv: 'GROK_PATH',
      homeBins: ['.grok/bin'],
      launchArgs: ['agent', 'stdio'],
      updateArgs: ['update'],
      installers: [
        {
          channel: 'script',
          label: 'Official installer',
          url: 'https://x.ai/cli/install.sh',
          shell: 'bash',
        },
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask grok-build' },
      ],
      resume: 'grok --resume ',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'grok login',
      account: 'your xAI account',
      reportsAccount: false,
      readyAccount: 'xAI account',
    },
    usage: { url: 'https://console.x.ai/', planLimits: true },
    models: { fastMode: false, ultracode: false, contextWindow: false, small: false },
    autonomy: {
      asksBeforeEdits: true,
      specMode: true,
      notes: {
        off: 'Grok Build also runs what an allow rule in your own Grok or Claude Code settings names, without asking.',
        low: 'Grok Build also runs what an allow rule in your own Grok or Claude Code settings names, without asking.',
        medium:
          'Grok Build also runs what an allow rule in your own Grok or Claude Code settings names, without asking.',
      },
    },
    answersQuestions: false,
    voice: false,
    defersTools: false,
    designGuidance: 'launch',
    seedsForks: true,
    restartsUsage: true,
    library: { note: 'Turns off Grok Build’s own memory in DROIDEX chats (GROK_MEMORY=0).' },
    sessionImport: { label: 'Grok Build', order: 6 },
    bot: {
      routeOrder: 7,
      aliases: [],
      welcome: 'Grok’s in. Hello there.',
      home: { scope: GATED_HOME, welcome: 'Grok it is. Let’s see what you’ve got.' },
      readerScope: GATED_READER,
      writerScope: GATED_WRITER,
      readerUsesAgentTools: true,
      sandbox: false,
    },
    projects: { rescue: true, runsInWorktree: true },
    runtime: {
      kind: 'acp',
      minimumVersion: null,
      modes: { auto: 'default', spec: 'plan' },
      pinnedOptions: {},
      // Sent as false, they also override a setting in the user's own Grok config.
      sessionMeta: { yoloMode: false, autoMode: false },
      systemPrompt: { meta: ['rules'], advertised: false, onResume: false },
      turnUsageMeta: null,
      memoryOff: { env: { GROK_MEMORY: '0' } },
      launchEffort: null,
      storedLogins: ['cached_token', 'xai.api_key'],
      commandMcpServers: true,
      clearedEnv: [
        'GROK_SANDBOX_AUTO_ALLOW_BASH',
        'GROK_DEFAULT_PERMISSION_MODE',
        // Set to 0, it runs what a folder sets up without asking whether to trust it.
        'GROK_FOLDER_TRUST',
      ],
      toolNameMeta: ['x.ai/tool', 'name'],
      modelAccessMeta: null,
      mcpDispatcher: { name: 'use_tool', server: null, tool: 'tool_name', input: 'tool_input' },
      // Grok cancels the turn when a client does not know it.
      planRequest: '_x.ai/exit_plan_mode',
      hiddenCommands: ['always-approve', 'yolo', 'auto', 'plan'],
    },
  },
  antigravity: {
    name: 'Antigravity',
    shortName: 'Antigravity',
    maker: 'Google',
    mark: 'antigravity',
    artColor: '#4285f4',
    listOrder: 8,
    cli: {
      command: 'agy',
      pathEnv: 'AGY_PATH',
      homeBins: [],
      launchArgs: ['acp'],
      updateArgs: ['update'],
      installers: [
        {
          channel: 'script',
          label: 'Official installer',
          url: 'https://antigravity.google/cli/install.sh',
          shell: 'bash',
        },
        { channel: 'brew', label: 'Homebrew', command: 'brew install --cask antigravity-cli' },
      ],
      resume: 'agy --conversation ',
      resumesByOwnId: false,
    },
    signIn: {
      command: 'agy login',
      account: 'your Google account',
      reportsAccount: false,
      // Without either, it opens no session.
      readyAccount: 'Google account or API key',
    },
    usage: { url: 'https://antigravity.google/docs/plans/', planLimits: true },
    models: { fastMode: false, ultracode: false, contextWindow: false, small: false },
    autonomy: {
      asksBeforeEdits: true,
      specMode: true,
      notes: {
        off: 'Antigravity also runs what your own Antigravity settings allow, without asking.',
        low: 'Antigravity also runs what your own Antigravity settings allow, without asking.',
        medium: 'Antigravity also runs what your own Antigravity settings allow, without asking.',
      },
    },
    answersQuestions: true,
    voice: false,
    defersTools: true,
    designGuidance: 'launch',
    seedsForks: true,
    restartsUsage: true,
    library: { note: null },
    sessionImport: { label: 'Antigravity', order: 7 },
    bot: {
      routeOrder: 8,
      aliases: ['agy'],
      welcome: 'Antigravity’s in. Things are looking up.',
      home: { scope: GATED_HOME, welcome: 'Antigravity it is. Light on my feet.' },
      readerScope: GATED_READER,
      writerScope: GATED_WRITER,
      readerUsesAgentTools: true,
      sandbox: false,
    },
    projects: { rescue: true, runsInWorktree: true },
    // Google's terms allow another UI over the unmodified CLI's own ACP server, and
    // forbid using its login anywhere else. So DROIDEX only starts `agy`, and never
    // reads its credentials or calls its models itself.
    runtime: {
      kind: 'acp',
      // Before it, `agy acp` ignored the deny rules in the user's own settings.
      minimumVersion: '1.5.30',
      // A session starts in `auto`, which approves edits and commands by itself.
      modes: { auto: 'default', spec: 'plan' },
      pinnedOptions: {},
      sessionMeta: null,
      systemPrompt: {
        meta: ['antigravity', 'systemPrompt', 'append'],
        advertised: true,
        onResume: true,
      },
      turnUsageMeta: ['antigravity', 'turnUsage'],
      memoryOff: null,
      launchEffort: null,
      // It uses the login `agy` already has. Each method it offers would replace that one.
      storedLogins: [],
      commandMcpServers: true,
      clearedEnv: [],
      toolNameMeta: null,
      modelAccessMeta: null,
      mcpDispatcher: {
        name: 'call_mcp_tool',
        server: 'ServerName',
        tool: 'ToolName',
        input: 'Arguments',
      },
      planRequest: null,
      hiddenCommands: ['plan', 'permissions', 'config', 'settings'],
    },
  },
} as const satisfies Record<ProviderKind, HarnessDefinition>;
