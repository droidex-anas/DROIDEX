import { AnimatePresence } from 'framer-motion';
import { useState, type ReactNode } from 'react';
import { Plus } from '@droidex/icons';
import {
  CONNECTOR_PRESETS,
  connectorServerName,
  type ConnectorPreset,
  type McpServerGroup,
  type McpServerInfo,
} from '@droidex/protocol';

import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/Card';
import { SectionHeader } from '../../../components/ui/SectionHeader';
import { connectorHost } from '../../../lib/appTools';
import { McpServerRow, type McpServerActions } from '../McpServerRow';
import { isPreset, serverLabel } from '../mcpServers';
import { AnyAddressDialog } from './AnyAddressDialog';
import { ConnectorMark } from './ConnectorMark';
import { GmailSetupDialog } from './GmailSetupDialog';
import type { ConnectorRequests } from './useConnectorRequests';

const ABOUT: Record<ConnectorPreset, string> = {
  notion: 'Search, read and write your pages',
  linear: 'Read and update issues and projects',
  gmail: 'Read, label and draft mail, and send what you allow',
};

/** The services the user can connect, each one row whether it is connected or not. */
export function ConnectorSection({
  servers,
  group,
  requests,
  onSwitch,
}: {
  servers: readonly McpServerInfo[];
  group: McpServerGroup | undefined;
  requests: ConnectorRequests;
  onSwitch: McpServerActions['onSwitch'];
}) {
  const [openDialog, setOpenDialog] = useState<'gmail' | 'address'>();
  const [problems, setProblems] = useState<Partial<Record<string, string>>>({});
  const connectors = servers.filter(({ owner }) => owner === 'connector');

  const run = (name: string, start: () => Promise<boolean>) => {
    setProblems((shown) => ({ ...shown, [name]: undefined }));
    start().catch((error: unknown) => {
      const problem = error instanceof Error ? error.message : String(error);
      setProblems((shown) => ({ ...shown, [name]: problem }));
    });
  };
  const actions: McpServerActions = {
    onSwitch,
    onAuthenticate: (name) => {
      run(name, () => requests.signIn(name));
    },
    onRemove: (name) => {
      const connector = connectors.find((candidate) => candidate.name === name);
      const label = connector ? serverLabel(connector) : name;
      if (!window.confirm(`Disconnect ${label}? DROIDEX forgets its sign-in, and chats lose it.`))
        return;
      run(name, () => requests.disconnect(name));
    },
  };

  const row = (name: string, host: string | undefined, label: string, notConnected?: ReactNode) => {
    const server = connectors.find((candidate) => candidate.name === name);
    // The dialog that started it says so itself.
    const isWaiting = requests.isWaiting(name) || server?.status === 'connecting';
    if (isWaiting)
      return (
        <ConnectorRow
          key={name}
          host={host}
          label={label}
          about="Finish signing in in your browser"
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                requests.cancel(name);
              }}
            >
              Cancel
            </Button>
          }
        />
      );
    if (server)
      return (
        <McpServerRow
          key={name}
          server={server}
          servers={servers}
          actions={actions}
          problem={problems[name]}
        />
      );
    return notConnected;
  };

  return (
    <section aria-label="Connectors" className="mb-6">
      <SectionHeader
        title="Connectors"
        description="Services your chats can use on every harness. Reading runs on its own. DROIDEX asks you before anything is changed or sent."
      />
      <Card>
        {group?.state === 'failed' ? (
          <p className="text-pretty px-4 py-3 text-caption text-warning">
            {group.message ?? 'Your connected services could not be read.'}
          </p>
        ) : (
          <>
            {CONNECTOR_PRESETS.map(({ id, name: label, host }) => {
              const name = connectorServerName(id);
              return row(
                name,
                host,
                label,
                <ConnectorRow
                  key={name}
                  host={host}
                  label={label}
                  about={ABOUT[id]}
                  problem={problems[name]}
                  action={
                    <Button
                      size="sm"
                      aria-label={`Connect ${label}`}
                      disabled={group?.state !== 'ready'}
                      onClick={() => {
                        if (id === 'gmail') setOpenDialog('gmail');
                        else run(name, () => requests.connect(name, { preset: id }));
                      }}
                    >
                      Connect
                    </Button>
                  }
                />,
              );
            })}
            {connectors
              .filter((server) => !isPreset(server))
              .map((server) => row(server.name, connectorHost(server), serverLabel(server)))}
            <ConnectorRow
              host=""
              label="Any MCP address"
              about="Connect another service with a browser sign-in, a token or headers"
              action={
                <Button
                  size="sm"
                  icon={Plus}
                  aria-label="Add an MCP address"
                  disabled={group?.state !== 'ready'}
                  onClick={() => {
                    setOpenDialog('address');
                  }}
                >
                  Add
                </Button>
              }
            />
          </>
        )}
      </Card>
      <AnimatePresence>
        {openDialog === 'gmail' && (
          <GmailSetupDialog
            requests={requests}
            onClose={() => {
              setOpenDialog(undefined);
            }}
          />
        )}
        {openDialog === 'address' && (
          <AnyAddressDialog
            requests={requests}
            onClose={() => {
              setOpenDialog(undefined);
            }}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

function ConnectorRow({
  host,
  label,
  about,
  problem,
  action,
}: {
  host: string | undefined;
  label: string;
  about: string;
  /** Why it could not be connected, in place of what it is for. */
  problem?: string;
  action: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="flex shrink-0 text-muted">
        <ConnectorMark host={host} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-strong text-primary">{label}</span>
        <span
          role={problem ? 'alert' : undefined}
          className={`mt-0.5 block text-pretty text-caption ${problem ? 'text-warning' : 'text-muted'}`}
        >
          {problem ?? about}
        </span>
      </span>
      {action}
    </div>
  );
}
