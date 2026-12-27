import { useState, type ReactNode } from 'react';
import { ExternalLink } from '@droidex/icons';
import { connectorServerName } from '@droidex/protocol';

import { Button } from '../../../components/ui/Button';
import { Field, Input } from '../../../components/ui/Field';
import { openExternal } from '../../../lib/onboarding';
import { ConnectorDialog } from './ConnectorDialog';
import type { ConnectorRequests } from './useConnectorRequests';

// Google's own setup for personal use, opened with Gmail and a desktop app picked.
const GOOGLE_SETUP =
  'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true';

/** Google gives Gmail only to an app the user made, so this walks them through making it. */
export function GmailSetupDialog({
  requests,
  onClose,
}: {
  requests: ConnectorRequests;
  onClose: () => void;
}) {
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  return (
    <ConnectorDialog
      title="Connect Gmail"
      description="Google asks you to make a private app for this once. Only your own account can use it."
      requestKey={connectorServerName('gmail')}
      submitLabel="Connect Gmail"
      requests={requests}
      input={() => {
        if (!id.trim() || !secret.trim())
          throw new Error('Paste the client ID and the client secret first.');
        return { preset: 'gmail', client: { id: id.trim(), secret: secret.trim() } };
      }}
      onClose={onClose}
    >
      <ol className="space-y-6">
        <Step
          number={1}
          title="Open Google Cloud"
          text="Sign in with the Gmail account you want to connect, then pick a project or make a new one."
        >
          <Button
            size="sm"
            icon={ExternalLink}
            onClick={() => {
              void openExternal(GOOGLE_SETUP);
            }}
          >
            Open Google Cloud
          </Button>
        </Step>
        <Step
          number={2}
          title="Create the app"
          text="Keep “Desktop app” and the option for an AI agent as they are. Agree to Google’s policy and continue."
        />
        <Step
          number={3}
          title="Paste what Google shows you"
          text="Both are kept encrypted on this Mac."
        >
          <div className="flex w-full gap-4">
            <Field label="Client ID" className="min-w-0 flex-1">
              <Input
                value={id}
                placeholder="….apps.googleusercontent.com"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setId(event.target.value);
                }}
              />
            </Field>
            <Field label="Client secret" className="min-w-0 flex-1">
              <Input
                type="password"
                value={secret}
                autoComplete="off"
                onChange={(event) => {
                  setSecret(event.target.value);
                }}
              />
            </Field>
          </div>
        </Step>
        <Step
          number={4}
          title="Sign in to Google"
          text="DROIDEX opens your browser and asks to read, label, draft and send mail. In a chat, it asks you before each change."
        />
      </ol>
    </ConnectorDialog>
  );
}

function Step({
  number,
  title,
  text,
  children,
}: {
  number: number;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className="w-4 shrink-0 text-body tabular-nums text-muted">
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-body-strong text-primary">{title}</p>
        <p className="mt-1 text-pretty text-body text-muted">{text}</p>
        {children && <div className="mt-3 flex">{children}</div>}
      </div>
    </li>
  );
}
