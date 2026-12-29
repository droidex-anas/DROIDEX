import { useRef } from 'react';
import type { McpServerInfo } from '@droidex/protocol';

import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../components/ui/Dialog';
import { isConnector, removeVerb, serverLabel } from './mcpServers';

export function RemoveServerDialog({
  server,
  onCancel,
  onConfirm,
}: {
  server: McpServerInfo;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const action = removeVerb(server);
  return (
    <Dialog
      role="alertdialog"
      onClose={onCancel}
      initialFocusRef={cancelRef}
      aria-describedby="remove-server-description"
    >
      <DialogTitle>
        {action} {serverLabel(server)}?
      </DialogTitle>
      <p id="remove-server-description" className="mt-3 text-pretty text-body text-secondary">
        {isConnector(server)
          ? 'DROIDEX forgets its sign-in, and your chats lose its tools.'
          : `It is taken out of Droid’s settings, ${
              server.connector
                ? `but your chats keep its tools until you disconnect ${server.connector.label} under Connectors.`
                : 'and your chats lose its tools.'
            }`}
      </p>
      <DialogActions>
        <Button ref={cancelRef} variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" onClick={onConfirm}>
          {action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
