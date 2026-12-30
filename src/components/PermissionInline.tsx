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
import { usePermissionTranslation, type Translate } from '../lib/locales/permissions';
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

function appRisk({ level }: NonNullable<PermissionRequest['app']>): boolean {
  return level === 'click' || level === 'full';
}

/** What Always allow covers. Codex holds it to the request, for the chat, and on the
    shared ACP runtime DROIDEX does so itself; the other harnesses keep rules of
    their own, so nothing narrower is promised. */
function alwaysMeans(
  t: Translate,
  { app, connector, kind }: PermissionRequest,
  provider: ProviderKind,
): string {
  if (app) return t(appRisk(app) ? 'allChatsRisk' : 'allChats', { level: t(`level.${app.level}`) });
  // DROIDEX keeps this one itself, whatever the harness.
  if (connector) return t('toolRule');
  if (harnessDefinition(provider).runtime.kind === 'acp') return t('exactRule');
  if (provider !== 'codex') return t('providerRule', { agent: PROVIDER_LABELS[provider] });
  if (kind === 'exec') return t('commandRule');
  if (FILE_KINDS.has(kind)) return t('fileRule');
  return t('toolRule');
}

function answerLabel(t: Translate, id: 'allow' | 'settings' | 'once' | 'always' | 'deny') {
  return { id, label: t(id) };
}

/** The ways to say yes, narrowest first. */
function allowAnswers(
  t: Translate,
  request: PermissionRequest,
  provider: ProviderKind,
  respond: (outcome: PermissionOutcome) => void,
  openSettings: () => void,
): ApprovalAnswer[] {
  const { access, app, canAlwaysAllow, kind, simulatorFolder } = request;
  const always = () => {
    respond('proceed_always');
  };
  if (access && app) {
    const means = t(appRisk(app) ? 'accessRisk' : 'access', { meaning: t(`meaning.${app.level}`) });
    // A Project worker's chat cannot give anything lasting, but Settings can.
    return [
      canAlwaysAllow
        ? { ...answerLabel(t, 'allow'), means, lasting: true, onPick: always }
        : { ...answerLabel(t, 'settings'), means, onPick: openSettings },
    ];
  }
  if (simulatorFolder) {
    const means = t('projectRule');
    return [{ ...answerLabel(t, 'allow'), means, lasting: true, onPick: always }];
  }
  const once = {
    ...answerLabel(t, 'once'),
    // Codex holds extra permissions open until the turn ends.
    means: provider === 'codex' && kind === 'other' ? t('turn') : t('only'),
    onPick: () => {
      respond('proceed_once');
    },
  };
  if (!canAlwaysAllow) return [once];
  return [
    once,
    {
      ...answerLabel(t, 'always'),
      means: alwaysMeans(t, request, provider),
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
  const t = usePermissionTranslation();
  return (
    <ToolPanel className="flex items-center gap-3">
      <MacAppIcon app={app} size={32} />
      <div className="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words text-body text-primary">
        {access ? app.name : step}
      </div>
      {access && <Badge>{t(`level.${app.level}`)}</Badge>}
    </ToolPanel>
  );
}

export default function PermissionInline({ appSessionId }: { appSessionId: string }) {
  // Permission requests are session-scoped, and a session can be waiting on
  // more than one: the oldest is the one the user is asked about.
  const { request, waiting, provider } = useStoreSelector((current) => {
    const sessions: Partial<AppState['sessions']> = current.sessions;
    const pending = current.pendingPermissions[appSessionId];
    return {
      request: pending?.[0],
      waiting: (pending?.length ?? 0) - 1,
      provider: sessions[appSessionId]?.provider,
    };
  }, shallowEqual);
  // Spec plans use the dedicated approval bar (<PlanApprovalInline />).
  const plan = request?.kind === 'spec';

  return (
    <AnimatePresence mode="wait">
      {request && !plan && (
        <DockedCard key={request.requestId}>
          <PermissionCard request={request} provider={provider ?? 'droid'} waiting={waiting} />
        </DockedCard>
      )}
    </AnimatePresence>
  );
}

function PermissionCard({
  request,
  provider,
  waiting,
}: {
  request: PermissionRequest;
  provider: ProviderKind;
  waiting: number;
}) {
  const t = usePermissionTranslation();
  const dispatch = useStoreDispatch();
  const { access, app, appSessionId, connector, kind, requestId, simulatorFolder } = request;
  const agent = PROVIDER_LABELS[provider];
  const detail = cleanDetail(request);
  const title = readableTitle(request.title);
  // One file is named under the heading; anything else is shown exactly as it will run.
  const file = FILE_KINDS.has(kind) && detail !== '' && !/\s/.test(detail);

  const respond = (outcome: PermissionOutcome) => {
    // An answer that could not be sent leaves the card up to answer again.
    if (!respondPermission(appSessionId, requestId, outcome)) return;
    dispatch({ type: 'CLEAR_PERMISSION', appSessionId, requestId });
  };
  const answers = allowAnswers(t, request, provider, respond, () => {
    dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Computer use' } });
  });
  const deny = {
    ...answerLabel(t, 'deny'),
    means: t('denied', { agent }),
    onPick: () => {
      respond('refuse');
    },
  };

  if (app)
    return (
      <Approval asks={t('app', { agent, app: app.name })} why={access?.reason} waiting={waiting}>
        <AppSubject app={app} access={access} step={detail} />
        <ApprovalAnswers answers={[...answers, deny]} />
      </Approval>
    );
  if (simulatorFolder)
    return (
      <Approval asks={t('simulator', { agent })} why={detail} waiting={waiting}>
        <ToolPanel className="text-body text-muted">
          <FilePath>{simulatorFolder}</FilePath>
        </ToolPanel>
        <ApprovalAnswers answers={[...answers, deny]} />
      </Approval>
    );
  return (
    <Approval
      asks={connector ? t('connector', { agent, connector }) : t(kind, { agent })}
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
        <CommandBlock label={kind === 'exec' ? t('command') : t('request')}>{detail}</CommandBlock>
      )}
      <ChangeBlock detail={detail} diff={request.diff} />
      <ApprovalAnswers answers={[...answers, deny]} />
    </Approval>
  );
}
