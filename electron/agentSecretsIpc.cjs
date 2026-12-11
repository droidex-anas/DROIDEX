// The renderer's side of agent secrets: `window.droidex.secrets`. Registered
// on ipcMain directly rather than through desktopIpc, so a paired Remote
// browser can never reach these handlers; only the main window's top frame can.

const { SecretsRefusal, failureMessage } = require('./agentSecrets.cjs');
const { HARNESS_NAMES } = require('./agentSecretClients.cjs');

const MIN_VALUE_LENGTH = 8;
const MAX_VALUE_LENGTH = 16_384;
const MAX_LABEL_LENGTH = 80;

function registerAgentSecretsIpc({ ipcMain, assertRenderer, agentSecrets }) {
  // The sender check runs before anything else, and outside the try, so a
  // foreign renderer gets a rejection rather than a Result.
  function handleAction(channel, parse, action) {
    ipcMain.handle(channel, async (event, payload) => {
      assertRenderer(event);
      try {
        await action(parse(payload));
        return { ok: true };
      } catch (error) {
        return { ok: false, error: failureMessage(error) };
      }
    });
  }

  handleAction(
    'secrets-submit',
    (payload) => ({
      requestId: id(payload, 'requestId'),
      value: value(payload),
      label: payload.label === undefined ? undefined : label(payload),
    }),
    agentSecrets.submit,
  );
  handleAction(
    'secrets-use-saved',
    (payload) => ({ requestId: id(payload, 'requestId'), secretId: id(payload, 'secretId') }),
    agentSecrets.useSaved,
  );
  handleAction(
    'secrets-decline',
    (payload) => ({ requestId: id(payload, 'requestId') }),
    agentSecrets.decline,
  );
  handleAction(
    'secrets-approve-run',
    (payload) => ({ requestId: id(payload, 'requestId') }),
    agentSecrets.approveRun,
  );
  handleAction(
    'secrets-replace',
    (payload) => ({ id: id(payload, 'id'), value: value(payload) }),
    agentSecrets.replace,
  );
  handleAction(
    'secrets-rename',
    (payload) => ({ id: id(payload, 'id'), label: label(payload) }),
    agentSecrets.rename,
  );
  handleAction('secrets-check', (payload) => ({ id: id(payload, 'id') }), agentSecrets.check);
  handleAction('secrets-remove', (payload) => ({ id: id(payload, 'id') }), agentSecrets.remove);

  // Agents outside DROIDEX. Creating one is the only answer that carries a
  // token: the window shows it once, inside the setup the user copies.
  const { clients } = agentSecrets;
  ipcMain.handle('secrets-clients-create', async (event, payload) => {
    assertRenderer(event);
    try {
      if (!Object.hasOwn(HARNESS_NAMES, payload.harness)) {
        throw new SecretsRefusal('Invalid agent.');
      }
      return { ok: true, ...(await clients.create({ harness: payload.harness })) };
    } catch (error) {
      return { ok: false, error: failureMessage(error) };
    }
  });
  handleAction(
    'secrets-clients-rename',
    (payload) => ({ id: id(payload, 'id'), name: clientName(payload) }),
    clients.rename,
  );
  handleAction('secrets-clients-revoke', (payload) => ({ id: id(payload, 'id') }), clients.revoke);
  handleAction('secrets-clients-move-port', () => ({}), clients.movePort);
  ipcMain.handle('secrets-clients-list', async (event) => {
    assertRenderer(event);
    return clients.list();
  });

  ipcMain.handle('secrets-list', async (event) => {
    assertRenderer(event);
    return agentSecrets.list();
  });
  ipcMain.handle('secrets-available', async (event) => {
    assertRenderer(event);
    return agentSecrets.available();
  });
}

// The preload always sends an object; what is in it is checked here.
function id(payload, key) {
  if (typeof payload[key] !== 'string') throw new SecretsRefusal('Invalid secret request.');
  return payload[key];
}

function value(payload) {
  const text = payload.value;
  if (
    typeof text !== 'string' ||
    text.length < MIN_VALUE_LENGTH ||
    text.length > MAX_VALUE_LENGTH
  ) {
    throw new SecretsRefusal('Paste a value between 8 and 16,384 characters long.');
  }
  if (text.includes('\0')) throw new SecretsRefusal('The value cannot contain a null character.');
  return text;
}

function label(payload) {
  const text = payload.label;
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed.length === 0 || trimmed.length > MAX_LABEL_LENGTH) {
    throw new SecretsRefusal('A label needs 1 to 80 characters.');
  }
  return trimmed;
}

function clientName(payload) {
  const trimmed = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (trimmed.length === 0 || trimmed.length > 60 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    throw new SecretsRefusal('A name needs 1 to 60 characters.');
  }
  return trimmed;
}

module.exports = { registerAgentSecretsIpc };
