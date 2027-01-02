import { AnimatePresence } from 'framer-motion';
import { shallowEqual, useStoreDispatch, useStoreSelector, type AppState } from '../hooks/useStore';
import { respondPermission } from '../lib/commands';
import {
  harnessDefinition,
  type PermissionKind,
  type PermissionOutcome,
  type PermissionRequest,
  type ProviderKind,
} from '@droidex/protocol';
import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import { levelLabel, MEANING } from '../lib/computerUseLevels';
import { loadedTool } from '../lib/tools';
import {
  Approval,
  ApprovalAnswers,
  ChangeBlock,
  CommandBlock,
  type ApprovalAnswer,
} from './Approval';
import { DockedCard } from './DockedCard';
import { MacAppIcon } from './MacAppIcon';
import { ToolPanel } from './transcript/row';
import { Badge } from './ui/Badge';

// A plain-language explanation of what the agent is asking to do, so the
// prompt is never just a bare "Permission required". The subject is the chat's
// own provider, or the teammate it is with: only it is actually asking.
const KIND_PROMPT: Record<PermissionKind, string> = {
  exec: 'wants to run a command',
  edit: 'wants to edit a file',
  create: 'wants to create a file',
  apply_patch: 'wants to change files',
  mcp: 'wants to use a tool',
  spec: 'wants to finish planning',
  other: 'asks for your permission',
};

// Backend titles that only restate the kind add nothing to the explanation;
// meaningful ones (e.g. MCP "server · tool") are worth naming.
const GENERIC_TITLES = new Set([
  'Permission required',
  'Run command',
  'Edit file',
  'Create file',
  'Apply patch',
]);

const FILE_KINDS = new Set<PermissionKind>(['edit', 'create', 'apply_patch']);

// Devin repeats the title of a call that has no input.
function cleanDetail({ detail, title }: PermissionRequest): string {
  const t = detail.trim();
  if (!t || t === '{}' || t === '[]' || t === 'null' || t === 'undefined') return '';
  return t === JSON.stringify(title) ? '' : t;
}

// Some harnesses title a request with the tool's full name, others with a
// sentence or a path.
function readableTitle(title: string): string {
  if (GENERIC_TITLES.has(title)) return '';
  if (!/^[\w-]+$/.test(title)) return title;
  const { server, name } = loadedTool(title);
  return server ? `${server} · ${name}` : title;
}

/** The file a change is about, its folder quiet so the name carries the line. */
function FilePath({ children }: { children: string }) {
  const name = children.lastIndexOf('/') + 1;
  return (
    <p className="break-all">
      {children.slice(0, name)}
      <span className="text-primary">{children.slice(name)}</span>
    </p>
  );
}

function appRisk({ level }: NonNullable<PermissionRequest['app']>): string {
  return level === 'click' || level === 'full' ? ', which can change or delete things' : '';
}

/** What Always allow covers. Codex holds it to the request, for the chat, and on the
    shared ACP runtime DROIDEX does so itself; the other harnesses keep rules of
    their own, so nothing narrower is promised. */
function alwaysCovers(
  { alwaysMeans, app, connector, kind }: PermissionRequest,
  provider: ProviderKind,
  agent: string,
): string {
  if (app) return `${levelLabel(app.level)} in every chat${appRisk(app)}.`;
  if (alwaysMeans) return alwaysMeans;
  // DROIDEX keeps this one itself, whatever the harness.
  if (connector) return 'Stop asking about this tool in this chat.';
  if (harnessDefinition(provider).runtime.kind === 'acp')
    return 'Stop asking about this exact request in this chat.';
  if (provider !== 'codex')
    return `${agent} decides what to remember, which can go beyond this request and chat.`;
  if (kind === 'exec') return 'Stop asking about this command in this chat.';
  if (FILE_KINDS.has(kind)) return 'Stop asking about changes to these files in this chat.';
  return 'Stop asking about this tool in this chat.';
}

/** The ways to say yes, narrowest first. */
function allowAnswers(
  request: PermissionRequest,
  provider: ProviderKind,
  agent: string,
  respond: (outcome: PermissionOutcome) => void,
  openSettings: () => void,
): ApprovalAnswer[] {
  const { access, app, canAlwaysAllow, kind, simulatorFolder } = request;
  const always = () => {
    respond('proceed_always');
  };
  if (access && app) {
    const means = `${MEANING[app.level]} in every chat${appRisk(app)}. You can change this in Settings.`;
    // A Project worker's chat cannot give anything lasting, but Settings can.
    return [
      canAlwaysAllow
        ? { label: 'Allow', means, lasting: true, onPick: always }
        : { label: 'Open Settings', means, onPick: openSettings },
    ];
  }
  if (simulatorFolder) {
    const means = 'In every chat in this project. You can change this in Settings.';
    return [{ label: 'Allow', means, lasting: true, onPick: always }];
  }
  const once = {
    label: 'Allow once',
    // Codex holds extra permissions open until the turn ends.
    means:
      provider === 'codex' && kind === 'other'
        ? 'For the rest of this turn.'
        : 'Only this request.',
    onPick: () => {
      respond('proceed_once');
    },
  };
  if (!canAlwaysAllow) return [once];
  return [
    once,
    {
      label: 'Always allow',
      means: alwaysCovers(request, provider, agent),
      lasting: true,
      onPick: always,
    },
  ];
}

/** The Mac app a request is about, with the step it wants to take when it asks for that step alone. */
function AppSubject({
  app,
  access,
  step,
}: {
  app: NonNullable<PermissionRequest['app']>;
  access: PermissionRequest['access'];
  step: string;
}) {
  return (
    <ToolPanel className="flex items-center gap-3">
      <MacAppIcon app={app} size={32} />
      <div className="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words text-body text-primary">
        {access ? app.name : step}
      </div>
      {access && <Badge>{levelLabel(app.level)}</Badge>}
    </ToolPanel>
  );
}

export default function PermissionInline({ appSessionId }: { appSessionId: string }) {
  // Permission requests are session-scoped, and a session can be waiting on
  // more than one: the oldest is the one the user is asked about.
  const { request, waiting, provider, agent } = useStoreSelector((current) => {
    const sessions: Partial<AppState['sessions']> = current.sessions;
    const { provider = 'droid', teammate } = sessions[appSessionId] ?? {};
    const pending = current.pendingPermissions[appSessionId];
    return {
      request: pending?.[0],
      waiting: (pending?.length ?? 0) - 1,
      provider,
      agent: teammate?.name ?? PROVIDER_LABELS[provider],
    };
  }, shallowEqual);
  // Spec plans use the dedicated approval bar (<PlanApprovalInline />).
  const plan = request?.kind === 'spec';

  return (
    <AnimatePresence mode="wait">
      {request && !plan && (
        <DockedCard key={request.requestId}>
          <PermissionCard request={request} provider={provider} agent={agent} waiting={waiting} />
        </DockedCard>
      )}
    </AnimatePresence>
  );
}

function PermissionCard({
  request,
  provider,
  agent,
  waiting,
}: {
  request: PermissionRequest;
  provider: ProviderKind;
  /** Who asks. */
  agent: string;
  waiting: number;
}) {
  const dispatch = useStoreDispatch();
  const { access, app, appSessionId, connector, kind, requestId, simulatorFolder } = request;
  const detail = cleanDetail(request);
  const title = readableTitle(request.title);
  // One file is named under the heading; anything else is shown exactly as it will run.
  const file = FILE_KINDS.has(kind) && detail !== '' && !/\s/.test(detail);

  const respond = (outcome: PermissionOutcome) => {
    // An answer that could not be sent leaves the card up to answer again.
    if (!respondPermission(appSessionId, requestId, outcome)) return;
    dispatch({ type: 'CLEAR_PERMISSION', appSessionId, requestId });
  };
  const answers = allowAnswers(request, provider, agent, respond, () => {
    dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Computer use' } });
  });
  const deny = {
    label: 'Deny',
    means: `${agent} won't do this.`,
    onPick: () => {
      respond('refuse');
    },
  };

  if (app)
    return (
      <Approval asks={`${agent} wants to use ${app.name}`} why={access?.reason} waiting={waiting}>
        <AppSubject app={app} access={access} step={detail} />
        <ApprovalAnswers answers={[...answers, deny]} />
      </Approval>
    );
  if (simulatorFolder)
    return (
      <Approval
        asks={`${agent} wants to build and use this app in the simulator`}
        why={detail}
        waiting={waiting}
      >
        <ToolPanel className="text-body text-muted">
          <FilePath>{simulatorFolder}</FilePath>
        </ToolPanel>
        <ApprovalAnswers answers={[...answers, deny]} />
      </Approval>
    );
  return (
    <Approval
      asks={`${agent} ${connector ? `wants to make a change in ${connector}` : KIND_PROMPT[kind]}`}
      why={
        (title || file) && (
          <>
            {title && <p>{title}</p>}
            {file && <FilePath>{detail}</FilePath>}
          </>
        )
      }
      waiting={waiting}
    >
      {detail && !file && (
        <CommandBlock label={kind === 'exec' ? 'Command' : 'Request'}>{detail}</CommandBlock>
      )}
      <ChangeBlock detail={detail} diff={request.diff} />
      <ApprovalAnswers answers={[...answers, deny]} />
    </Approval>
  );
}
