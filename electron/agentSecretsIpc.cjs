// The renderer's side of agent secrets: `window.droidex.secrets`. Registered
// on ipcMain directly rather than through desktopIpc, so a paired Remote
// browser can never reach these handlers; only the main window's top frame can.

const { SecretsRefusal, failureMessage } = require('./agentSecrets.cjs');
const { HARNESS_NAMES, CHAT_ACCESS } = require('./agentSecretClients.cjs');

const MIN_VALUE_LENGTH = 8;
const MAX_VALUE_LENGTH = 16_384;
const MAX_LOGIN_LENGTH = 1_024;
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
      value: payload.value === undefined ? undefined : value(payload),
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
    'secrets-approve',
    (payload) => ({ requestId: id(payload, 'requestId') }),
    agentSecrets.approve,
  );
  handleAction(
    'secrets-sign-in',
    (payload) => ({
      requestId: id(payload, 'requestId'),
      username: loginText(payload.username, 'username'),
      password: loginText(payload.password, 'password'),
      save: payload.save === true,
    }),
    agentSecrets.signIn,
  );
  handleAction(
    'secrets-use-saved-login',
    (payload) => ({ requestId: id(payload, 'requestId'), always: payload.always === true }),
    agentSecrets.useSavedLogin,
  );
  handleAction(
    'secrets-signed-in',
    (payload) => ({ requestId: id(payload, 'requestId'), reload: payload.reload === true }),
    agentSecrets.signedIn,
  );
  handleAction(
    'secrets-add',
    (payload) => ({
      name: payload.name,
      label: label(payload),
      service: payload.service,
      value: value(payload),
    }),
    agentSecrets.add,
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
  handleAction(
    'secrets-disconnect',
    (payload) => ({ id: id(payload, 'id'), origin: id(payload, 'origin') }),
    agentSecrets.disconnect,
  );
  handleAction('secrets-check', (payload) => ({ id: id(payload, 'id') }), agentSecrets.check);
  handleAction('secrets-remove', (payload) => ({ id: id(payload, 'id') }), agentSecrets.remove);

  // Agents outside DROIDEX. Main puts the token straight into the harness's
  // own settings, so no answer here ever carries one.
  const { clients } = agentSecrets;
  const harness = (payload) => {
    if (!Object.hasOwn(HARNESS_NAMES, payload.harness)) throw new SecretsRefusal('Invalid agent.');
    return { harness: payload.harness };
  };
  handleAction('secrets-clients-connect', harness, clients.connect);
  handleAction('secrets-clients-disconnect', harness, clients.disconnect);
  handleAction(
    'secrets-clients-set-chat-access',
    (payload) => {
      if (!CHAT_ACCESS.includes(payload.chatAccess))
        throw new SecretsRefusal('Invalid chat access.');
      return { ...harness(payload), chatAccess: payload.chatAccess };
    },
    clients.setChatAccess,
  );
  handleAction('secrets-clients-move-port', () => ({}), clients.movePort);
  ipcMain.handle('secrets-clients-list', async (event) => {
    assertRenderer(event);
    return clients.list();
  });

  // The canvas's Figma import asks for the token on the same paste card.
  ipcMain.handle('secrets-ask-figma', (event) => {
    assertRenderer(event);
    return agentSecrets.askFromApp({ name: 'FIGMA_TOKEN', label: 'Figma token', service: 'figma' });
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

function loginText(text, field) {
  if (typeof text !== 'string' || !text || text.length > MAX_LOGIN_LENGTH || text.includes('\0'))
    throw new SecretsRefusal(`Enter the ${field}.`);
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

module.exports = { registerAgentSecretsIpc };
