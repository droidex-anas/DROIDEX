import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { shallowEqual, useStoreDispatch, useStoreSelector, type AppState } from '../hooks/useStore';
import { respondPermission } from '../lib/commands';
import type { PermissionKind, PermissionOutcome, PermissionRequest } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import { inlineCardMotion } from './inlineCardMotion';
import { levelLabel, MEANING } from '../lib/computerUseLevels';
import { loadedTool } from '../lib/tools';
import { DiffPreview } from './DiffView';
import { MacAppIcon } from './MacAppIcon';
import { permissionDiff } from './permissionDiff';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';

// A plain-language explanation of what the agent is asking to do, so the
// prompt is never just a bare "Permission required". The subject is the chat's
// own provider: only it is actually asking.
const KIND_PROMPT: Record<PermissionKind, string> = {
  exec: 'wants to run a terminal command',
  edit: 'wants to edit a file',
  create: 'wants to create a file',
  apply_patch: 'wants to apply a code patch',
  mcp: 'wants to use a tool',
  spec: 'wants to finish planning',
  mission_plan: 'proposed a mission plan',
  other: 'is requesting permission to proceed',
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

/** The concrete thing being asked about, headlined: a path keeps its
    directory quiet so the file's own name carries the line. */
function Subject({ kind, detail }: { kind: PermissionKind; detail: string }) {
  const headline = detail.split('\n')[0];
  if (!FILE_KINDS.has(kind) || headline.includes(' ')) {
    return (
      <span className="break-words whitespace-pre-wrap text-primary">{headline || detail}</span>
    );
  }
  const slash = headline.lastIndexOf('/');
  if (slash <= 0) return <span className="break-all text-primary">{headline}</span>;
  return (
    <span className="break-all">
      <span className="text-muted/60">{headline.slice(0, slash + 1)}</span>
      <span className="text-primary">{headline.slice(slash + 1)}</span>
    </span>
  );
}

/** An ask to use a Mac app: who wants it and why, then the app with what an Allow gives. */
function AppRequest({
  request: { access, canAlwaysAllow },
  app,
  step,
  provider,
}: {
  request: PermissionRequest;
  app: NonNullable<PermissionRequest['app']>;
  /** The step it wants to take, when it asks for that step alone. */
  step: string;
  provider: string;
}) {
  const risk =
    app.level === 'click' || app.level === 'full' ? ', which can change or delete things' : '';
  let caption =
    canAlwaysAllow && `Always allow gives ${levelLabel(app.level)} in every chat${risk}.`;
  if (access)
    caption = `${MEANING[app.level]} in every chat${risk}. You can change this in Settings.`;
  return (
    <div className="px-4 pb-3 pt-3.5">
      <div className="text-body-strong text-primary">
        {provider} wants to use {app.name}
      </div>
      {access?.reason && (
        <div className="mt-0.5 max-h-32 overflow-y-auto text-pretty break-words text-body text-muted">
          {access.reason}
        </div>
      )}
      <div className="mt-3 flex items-start gap-3 rounded-lg bg-bg/50 p-3">
        <MacAppIcon app={app} size={32} />
        <div className="min-w-0 flex-1">
          <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-body text-primary">
            {access ? app.name : step}
          </div>
          {caption && <div className="mt-0.5 text-pretty text-caption text-muted">{caption}</div>}
        </div>
        {access && <Badge>{levelLabel(app.level)}</Badge>}
      </div>
    </div>
  );
}

export default function PermissionInline({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  const reduceMotion = useReducedMotion();
  // Permission requests are session-scoped, and a session can be waiting on
  // more than one: the oldest is the one the user is asked about.
  const state = useStoreSelector((current) => {
    const sessions: Partial<AppState['sessions']> = current.sessions;
    return {
      request: current.pendingPermissions[appSessionId]?.[0],
      provider: sessions[appSessionId]?.provider,
    };
  }, shallowEqual);
  const req = state.request;

  // Spec/mission plans use the dedicated approval bar (<PlanApprovalInline />).
  if (!req || req.kind === 'spec' || req.kind === 'mission_plan') return null;

  const detail = cleanDetail(req);
  const title = readableTitle(req.title);
  const provider = PROVIDER_LABELS[state.provider ?? 'droid'];
  const reason = `${provider} ${KIND_PROMPT[req.kind]}`;
  const explanation = title ? `${reason} · ${title}` : reason;
  // Whatever is asked about has to be readable in full before it is allowed:
  // a command past its first line, every file of a change, every input of a
  // tool call.
  const fullDetail = detail.includes('\n') ? detail : '';
  const change = permissionDiff(req.diff, detail);

  const respond = (outcome: PermissionOutcome) => {
    // An answer that could not be sent leaves the card up to answer again.
    if (!respondPermission(req.appSessionId, req.requestId, outcome)) return;
    dispatch({
      type: 'CLEAR_PERMISSION',
      appSessionId: req.appSessionId,
      requestId: req.requestId,
    });
  };

  return (
    <AnimatePresence>
      <motion.div
        key={req.requestId}
        {...inlineCardMotion(reduceMotion)}
        className="mb-2.5 overflow-hidden rounded-xl bg-raised shadow-lg"
      >
        {req.app ? (
          <AppRequest request={req} app={req.app} step={detail} provider={provider} />
        ) : (
          <>
            <div className="flex items-start gap-2 px-4 pt-3.5 pb-3">
              {/* Permission asks are an attention signal: a warning dot marks the ask. */}
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="text-body-strong">
                  {detail ? <Subject kind={req.kind} detail={detail} /> : explanation}
                </div>
                {detail && (
                  <div className="mt-0.5 text-body text-pretty break-words text-muted">
                    {explanation}
                  </div>
                )}
              </div>
            </div>

            {fullDetail && (
              <div className="px-4 pb-3">
                <div className="max-h-32 overflow-y-auto rounded-lg bg-bg/50 px-3.5 py-2.5 text-body">
                  <span className="whitespace-pre-wrap break-words text-primary">{fullDetail}</span>
                </div>
              </div>
            )}
          </>
        )}

        {change && (
          <div className="px-4 pb-3">
            {/* Every line, in the same box: allowing it agrees to all of it. */}
            {change.kind === 'parsed' ? (
              <DiffPreview ops={change.change.ops} complete />
            ) : (
              <pre className="max-h-56 overflow-auto rounded-lg bg-bg/50 px-3.5 py-2.5 font-mono text-code whitespace-pre-wrap break-words text-primary">
                {change.text}
              </pre>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 px-4 pb-3.5">
          <Button
            variant="ghost"
            onClick={() => {
              respond('refuse');
            }}
          >
            Deny
          </Button>
          {/* Only offered when the harness will let a grant be remembered. */}
          {req.canAlwaysAllow && !req.access && (
            <Button
              onClick={() => {
                respond('proceed_always');
              }}
            >
              Always allow
            </Button>
          )}
          {req.access && !req.canAlwaysAllow ? (
            // A Project worker's chat cannot give anything lasting, but Settings can.
            <Button
              variant="primary"
              onClick={() => {
                dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Computer use' } });
              }}
            >
              Open Settings
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => {
                respond(req.access ? 'proceed_always' : 'proceed_once');
              }}
            >
              {req.access ? 'Allow' : 'Allow once'}
            </Button>
          )}
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
