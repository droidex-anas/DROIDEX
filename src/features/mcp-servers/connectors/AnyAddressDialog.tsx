import { useState } from 'react';

import { TextAreaField } from '../../../components/McpServerForm';
import { Field, Input } from '../../../components/ui/Field';
import { SegmentedControl } from '../../../components/ui/SegmentedControl';
import { parseMcpVariables } from '../../../lib/mcpConfig';
import { ConnectorDialog } from './ConnectorDialog';
import type { ConnectorRequests } from './useConnectorRequests';

type Access = 'browser' | 'token' | 'headers';

const ACCESS: { value: Access; label: string }[] = [
  { value: 'browser', label: 'Browser sign-in' },
  { value: 'token', label: 'Token' },
  { value: 'headers', label: 'Headers' },
];

/** Connects any service that has a remote MCP server. */
export function AnyAddressDialog({
  requests,
  onClose,
}: {
  requests: ConnectorRequests;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [access, setAccess] = useState<Access>('browser');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [token, setToken] = useState('');
  const [headers, setHeaders] = useState('');

  const input = () => {
    if (!name.trim() || !url.trim()) throw new Error('Give it a name and an address.');
    const service = { name: name.trim(), url: url.trim() };
    if (access === 'token') {
      if (!token.trim()) throw new Error('Paste the token first.');
      return { ...service, headers: { Authorization: `Bearer ${token.trim()}` } };
    }
    if (access === 'headers') return { ...service, headers: parseMcpVariables(headers) };
    if (!clientId.trim()) return service;
    return { ...service, client: { id: clientId.trim(), secret: clientSecret.trim() } };
  };

  return (
    <ConnectorDialog
      title="Connect an MCP address"
      description="Any service with a remote MCP server. DROIDEX keeps its access encrypted on this Mac."
      requestKey="new-address"
      submitLabel="Connect"
      requests={requests}
      input={input}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        <div className="flex gap-4">
          <Field label="Name" className="w-40 shrink-0">
            <Input
              value={name}
              placeholder="Sentry"
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <Field label="Address" className="min-w-0 flex-1">
            <Input
              value={url}
              placeholder="https://mcp.example.com/mcp"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => {
                setUrl(event.target.value);
              }}
            />
          </Field>
        </div>
        <div className="flex flex-col items-start gap-2">
          <span className="select-none text-label text-secondary">Access</span>
          <SegmentedControl
            label="Access"
            size="md"
            options={ACCESS}
            value={access}
            onChange={setAccess}
          />
        </div>
        {/* As tall as the tallest of the three, so choosing one moves nothing. */}
        <div className="min-h-32">
          {access === 'browser' && (
            <div className="flex flex-col gap-2">
              <div className="flex gap-4">
                <Field label="Client ID (optional)" className="min-w-0 flex-1">
                  <Input
                    value={clientId}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => {
                      setClientId(event.target.value);
                    }}
                  />
                </Field>
                <Field label="Client secret (optional)" className="min-w-0 flex-1">
                  <Input
                    type="password"
                    value={clientSecret}
                    autoComplete="off"
                    onChange={(event) => {
                      setClientSecret(event.target.value);
                    }}
                  />
                </Field>
              </div>
              <p className="text-pretty text-caption text-muted">
                Your browser opens if the service wants a sign-in. Fill these in only if it had you
                register an app.
              </p>
            </div>
          )}
          {access === 'token' && (
            <Field label="Token" hint="Sent as a bearer token with every request.">
              <Input
                type="password"
                value={token}
                autoComplete="off"
                onChange={(event) => {
                  setToken(event.target.value);
                }}
              />
            </Field>
          )}
          {access === 'headers' && (
            <TextAreaField
              label="Headers"
              hint="One KEY=VALUE per line"
              value={headers}
              placeholder="X-Api-Key=…"
              onChange={setHeaders}
            />
          )}
        </div>
      </div>
    </ConnectorDialog>
  );
}
