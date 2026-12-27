import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { devinCredentialsPath } from '../providers/devin/devinCredentials.js';
// Keep even direct harness invocations away from the real home.
import './isolatedTestEnv.js';

export async function writeDevinTestCredentials(): Promise<string> {
  const credentials = devinCredentialsPath();
  const offset = relative(resolve(tmpdir()), resolve(credentials));
  if (offset === '' || offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset))
    throw new Error(
      `Refusing to write Devin test credentials outside the isolated test home: ${credentials}. Run sidecar tests through npm test.`,
    );
  await mkdir(dirname(credentials), { recursive: true });
  await writeFile(
    credentials,
    'windsurf_api_key = "test-key"\napi_server_url = "https://devin.test"\n',
  );
  return credentials;
}

export const devinAcpCli = String.raw`#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, watch } = require('node:fs');
const { createInterface } = require('node:readline');
const { join } = require('node:path');
const root = __dirname;
const persistedFile = join(root, 'persisted-sessions');
if (process.argv[2] === '--version') { console.log('devin 3000.14.30821 (fake)'); process.exit(0); }
const variant = (model_uid, tier, context) => ({ model_uid,
  label: model_uid, description: 'Fake ' + model_uid + ' coding model',
  max_context_tokens: context, max_output_tokens: 64000,
  cost_tier: tier,
  cost_summary: tier === 'Free' ? 'Included in every plan' : 'Billed at the ' + tier + ' rate',
  is_new: false, is_beta: false });
const modelCatalog = { families: [
  { family_label: 'SWE Fast', family_uid: 'swe-fast', slug: 'swe-fast', aliases: ['swe-1-6-fast'],
    variants: [variant('swe-fast-low', 'Free', 200000), variant('swe-fast-medium', 'Free', 200000),
      variant('swe-fast-high', 'Free', 200000)] },
  { family_label: 'SWE', family_uid: 'swe', slug: 'swe', aliases: ['swe-1-6'],
    variants: [variant('swe-high', 'Premium', 1000000), variant('swe-xhigh', 'Premium', 1000000)] } ] };
if (process.argv[2] === 'models') {
  console.log(JSON.stringify(modelCatalog));
  process.exit(0);
}
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const result = (id, result) => send({ id, result });
const failure = (id, code, message) => send({ id, error: { code, message } });
let sessionId = 'devin-one';
const update = (update) => send({ method: 'session/update', params: { sessionId, update } });
const childUpdate = (id, event) => update({ ...event, _meta: { ...event._meta,
  'cognition.ai/subagent_context': { parentAgentId: id } } });
const childStarted = (agentId) => update({ sessionUpdate: 'tool_call', toolCallId: 'spawn-' + agentId,
  title: 'Task', _meta: { 'cognition.ai/subagent_started': {
    agentId, title: 'Review ' + agentId, task: 'Inspect ' + agentId, model: 'swe-child' } } });
const childCompleted = (agentId, success = true) => update({ sessionUpdate: 'tool_call_update',
  toolCallId: 'spawn-' + agentId, _meta: { 'cognition.ai/subagent_completed': {
    agentId, success, summary: 'Summary ' + agentId } } });
const childText = (agentId, text) => childUpdate(agentId, { sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text }, _meta: { 'cognition.ai/streamingMessageId': 'answer' } });
// The selectable models carry their default effort in the id suffix, like the
// real CLI. Each model supports a different set of thought levels, and picking
// a model resets the level to that model's default.
const MODELS = {
  'swe-fast-medium': { name: 'SWE Fast', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  'swe-high': { name: 'SWE', efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high' },
};
let currentModel = 'swe-fast-medium';
let currentEffort = MODELS[currentModel].defaultEffort;
const currentConfigOptions = () => [
  { id: 'model', name: 'Model', type: 'select', currentValue: currentModel,
    options: existsSync(join(root, 'empty-models')) ? []
      : Object.keys(MODELS).map((value) => ({ value, name: MODELS[value].name })) },
  { id: 'thought_level', name: 'Thought level', type: 'select', currentValue: currentEffort,
    options: MODELS[currentModel].efforts.map((value) => ({ value,
      name: value === 'xhigh' ? 'Extra high' : value.charAt(0).toUpperCase() + value.slice(1) })) },
];
const availableCommands = [
  { name: 'status', description: 'Check authentication status',
    _meta: { 'cognition.ai/category': 'Account' } },
  { name: 'fast', description: 'Run with the fastest model', input: { hint: '[prompt]' },
    _meta: { 'cognition.ai/category': 'Session' } },
  { name: 'rename', description: 'Rename this session', input: { hint: '[new title]' },
    _meta: { 'cognition.ai/category': 'Session' } },
  { name: 'review-code', description: 'Review the current changes',
    _meta: { 'cognition.ai/category': 'Skills' } },
];
let authenticated = false, pending, pendingConfig, permission, pendingClose, permissionEndsTurn = true, servers = [];
let terminalSequence = 0, terminalDone = Promise.resolve(), terminalFinished;
const terminalRequests = new Map();
const terminalCall = (method, params) => new Promise((resolve, reject) => {
  const id = 'terminal-' + ++terminalSequence;
  terminalRequests.set(id, { resolve, reject });
  send({ id, method: 'terminal/' + method, params: { sessionId: 'devin-one', ...params } });
});
createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line);
  appendFileSync(join(root, 'requests.jsonl'), JSON.stringify(message) + '\n');
  if (terminalRequests.has(message.id)) {
    const { resolve, reject } = terminalRequests.get(message.id);
    terminalRequests.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  if (message.id === 'permission') {
    appendFileSync(join(root, 'permission.json'), JSON.stringify(message.result) + '\n');
    if (permissionEndsTurn) result(permission, { stopReason: 'end_turn' });
    else childCompleted('approval-child');
    permission = undefined;
    if (pendingClose !== undefined) { result(pendingClose, {}); pendingClose = undefined; }
    return;
  }
  const { id, method, params } = message;
  if (method === 'session/set_config_option' && params.value === 'terminal-sync') await terminalDone;
  if (method === 'initialize') {
    if (existsSync(join(root, 'hang'))) return;
    result(id, { protocolVersion: 1, authMethods: [{ id: 'devin-browser', name: 'Log in with browser' }],
      agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true },
      _meta: { 'cognition.ai/persistOnCreate': true },
      sessionCapabilities: { close: {}, delete: {}, ...(existsSync(join(root, 'native-fork')) ? { fork: {} } : {}) } } });
  } else if (method === 'authenticate') {
    if (params.methodId !== 'devin-browser' || params._meta?.api_key !== 'test-key')
      failure(id, -32602, 'Authentication failed: invalid api key');
    else if (params._meta?.api_server_url !== 'https://devin.test')
      failure(id, -32603, 'Authentication failed: this login is for another server');
    else {
      authenticated = true;
      result(id, {});
    }
  } else if (method === 'session/fork') {
    if (!authenticated) failure(id, -32000, 'ACP host has not authenticated.');
    else {
      sessionId = 'devin-native-copy';
      appendFileSync(persistedFile, sessionId + '\n');
      result(id, { sessionId });
    }
  } else if (method === 'session/new' || method === 'session/load') {
    if (!authenticated) {
      failure(id, -32000, 'ACP host has not authenticated.');
      return;
    }
    if (method === 'session/new' && existsSync(join(root, 'next-session-id')))
      sessionId = readFileSync(join(root, 'next-session-id'), 'utf8').trim();
    if (method === 'session/new' && params._meta?.['cognition.ai/persistOnCreate'] === true)
      appendFileSync(persistedFile, sessionId + '\n');
    if (method === 'session/load') {
      const persisted = existsSync(persistedFile) ? readFileSync(persistedFile, 'utf8').split('\n') : [];
      if (!persisted.includes(params.sessionId)) {
        failure(id, -32000, 'Session not found');
        return;
      }
      sessionId = params.sessionId;
    }
    servers = params.mcpServers;
    update({ sessionUpdate: 'config_option_update', configOptions: currentConfigOptions() });
    update({ sessionUpdate: 'available_commands_update', availableCommands });
    if (method === 'session/load') {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REPLAY' } });
      if (existsSync(join(root, 'usage.json')))
        for (const event of JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'))) update(event);
      if (existsSync(join(root, 'replay-children'))) {
        childStarted('background'); childText('background', 'Replayed child answer');
        childStarted('finished'); childCompleted('finished');
        childStarted('untracked');
      }
    }
    result(id, { sessionId });
  } else if (method === 'session/set_config_option') {
    if (existsSync(join(root, 'title-updates')))
      update({ sessionUpdate: 'session_info_update', title: 'Devin refined title' });
    if (params.value === 'finish-background') {
      childText('background', 'Background answer');
      childCompleted('background');
    }
    if (params.configId === 'mode' && existsSync(join(root, 'reject-mode'))) {
      failure(id, -32603, 'Mode change refused');
    } else if (params.configId === 'thought_level' && !MODELS[currentModel].efforts.includes(params.value)) {
      failure(id, -32602, 'Invalid params');
    } else if (params.value === 'blocked') pendingConfig = id;
    else {
      if (params.configId === 'model' && MODELS[params.value]) {
        currentModel = params.value;
        currentEffort = MODELS[params.value].defaultEffort;
      }
      if (params.configId === 'thought_level') currentEffort = params.value;
      result(id, { configOptions: currentConfigOptions() });
    }
  }
  else if (method === 'session/close') {
    childStarted('late'); childText('background', 'Late output'); childCompleted('approval-child');
    if (permission !== undefined) pendingClose = id;
    else result(id, {});
  }
  else if (method === 'session/delete') result(id, {});
  else if (method === 'session/cancel') {
    if (pendingConfig !== undefined) { result(pendingConfig, { configOptions: currentConfigOptions() }); pendingConfig = undefined; }
    if (pending !== undefined) { result(pending, { stopReason: 'cancelled' }); pending = undefined; }
  }
  else if (method === 'session/prompt') {
    const text = params.prompt.find((block) => block.type === 'text')?.text ?? '';
    if (existsSync(join(root, 'title-updates')))
      update({ sessionUpdate: 'session_info_update', title: 'Devin generated title' });
    if (text === 'usage') {
      for (const event of JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'))) update(event);
      result(id, { stopReason: 'end_turn' }); return;
    }
    if (text === 'exit') { process.stderr.write('backend failed\n'); process.exit(7); }
    if (text === 'exit-orphan') {
      // The orphan keeps Devin's pipes open until the test removes its directory.
      const script = 'const fs = require("fs"); setInterval(() => { if (!fs.existsSync(' + JSON.stringify(root) + ')) process.exit(); }, 50);';
      require('node:child_process').spawn(process.execPath, ['-e', script],
        { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();
      process.exit(9);
    }
    if (text === 'compact') {
      send({ method: '_cognition.ai/compaction', params: { status: 'completed', sessionId } });
      result(id, { stopReason: 'end_turn' }); return;
    }
    if (text === 'refuse') { result(id, { stopReason: 'refusal' }); return; }
    if (text === 'empty') { result(id, { stopReason: 'end_turn' }); return; }
    if (text === 'wait') { pending = id; update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'waiting' } }); return; }
    if (text === 'background') { childStarted('background'); result(id, { stopReason: 'end_turn' }); return; }
    if (text === 'children') {
      childStarted('child-a'); childStarted('child-b');
      update({ sessionUpdate: 'tool_call', toolCallId: 'shared', title: 'Parent tool', status: 'in_progress' });
      for (const agentId of ['child-a', 'child-b']) {
        childText(agentId, 'Answer ' + agentId);
        childUpdate(agentId, { sessionUpdate: 'usage_update', used: 999, size: 1000,
          _meta: { 'cognition.ai/inputTokens': 900, 'cognition.ai/outputTokens': 99 } });
        childUpdate(agentId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Think ' + agentId } });
        childUpdate(agentId, { sessionUpdate: 'tool_call', toolCallId: 'shared', title: 'Tool', kind: 'execute',
          status: 'in_progress', rawInput: { command: agentId }, _meta: { 'cognition.ai/inferenceToolName': 'shell' } });
      }
      for (const agentId of ['child-b', 'child-a']) {
        childUpdate(agentId, { sessionUpdate: 'tool_call_update', toolCallId: 'shared',
          status: agentId === 'child-b' ? 'failed' : 'completed', rawOutput: 'Result ' + agentId });
        childCompleted(agentId, agentId !== 'child-b');
      }
      childCompleted('child-a'); childText('child-a', 'Late child output');
      childText('unknown', 'Unknown child output');
      update({ sessionUpdate: 'tool_call', toolCallId: 'invalid', title: 'Task',
        _meta: { 'cognition.ai/subagent_started': { agentId: 123 } } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'shared', status: 'completed', rawOutput: 'Parent result' });
      childText('root', 'Parent answer');
      result(id, { stopReason: 'end_turn' }); return;
    }
    if (['approve', 'approve-child', 'approve-background', 'approve-completed', 'approve-orphan'].includes(text)) {
      const childId = text === 'approve-orphan' ? 'unknown' : 'approval-child';
      if (text === 'approve-child' || text === 'approve-background') childStarted(childId);
      if (text === 'approve-completed') childCompleted(childId);
      const toolCall = { toolCallId: 'edit', title: 'Edit file', kind: 'edit', rawInput: { path: '/file' } };
      const sparse = text === 'approve' || text === 'approve-child';
      if (text === 'approve') update({ sessionUpdate: 'tool_call', ...toolCall });
      if (text === 'approve-child') {
        update({ sessionUpdate: 'tool_call', ...toolCall, rawInput: { path: '/parent' } });
        childUpdate(childId, { sessionUpdate: 'tool_call', ...toolCall, rawInput: { path: '/old' } });
        childUpdate(childId, { sessionUpdate: 'tool_call_update', toolCallId: 'edit', rawInput: toolCall.rawInput,
          _meta: { 'cognition.ai/inferenceToolName': 'edit_file', 'cognition.ai/permissionRule': 'Edit(/old)' } });
      }
      permission = id;
      permissionEndsTurn = text !== 'approve-background';
      send({ id: 'permission', method: 'session/request_permission', params: {
        sessionId: 'devin-one', toolCall: {
          ...(sparse ? { toolCallId: 'edit' } : toolCall),
          _meta: {
            ...(sparse ? { 'cognition.ai/permissionRule': 'Edit(/file)' } : {}),
            ...(text !== 'approve' ? { 'cognition.ai/subagent_context': { parentAgentId: childId } } : {}),
          } },
        options: [ { optionId: 'plan_bypass', name: 'Bypass', kind: 'allow_once' },
          { optionId: 'once', name: 'Once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always', kind: 'allow_always' },
          { optionId: 'no', name: 'No', kind: 'reject_once' } ] } });
      if (!permissionEndsTurn) result(id, { stopReason: 'end_turn' });
      return;
    }
    if (text.startsWith('terminal-redirected-')) {
      const pidFile = join(root, 'redirected-pid');
      const ready = new Promise((resolve) => {
        const watcher = watch(root, () => {
          if (!existsSync(pidFile)) return;
          watcher.close(); resolve(Number(readFileSync(pidFile, 'utf8')));
        });
      });
      const script = 'const fs = require("fs"); const root = ' + JSON.stringify(root) + '; const watcher = fs.watch(root, () => { if (!fs.existsSync(root)) watcher.close(); }); fs.writeFileSync(' + JSON.stringify(pidFile + '.tmp') + ', String(process.pid)); fs.renameSync(' + JSON.stringify(pidFile + '.tmp') + ', ' + JSON.stringify(pidFile) + ');';
      const { terminalId } = await terminalCall('create', {
        command: JSON.stringify(process.execPath) + ' -e ' + JSON.stringify(script) + ' >/dev/null 2>&1 &',
      });
      await terminalCall('wait_for_exit', { terminalId });
      const pid = await ready;
      if (text === 'terminal-redirected-release') {
        await terminalCall('release', { terminalId });
        await terminalCall('release', { terminalId });
        result(id, { stopReason: 'end_turn' });
      } else {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REDIRECTED:' + pid } });
        if (text === 'terminal-redirected-interrupt') result(id, { stopReason: 'end_turn' });
        else pending = id;
      }
      return;
    }
    if (text.startsWith('terminal-')) {
      terminalDone = new Promise((resolve) => { terminalFinished = resolve; });
      const script = text === 'terminal-live'
        ? 'const fs = require("fs"); const watch = fs.watch(' + JSON.stringify(root) + ', () => { if (fs.existsSync(' + JSON.stringify(join(root, 'terminal-go')) + ')) { watch.close(); process.stdout.write("|DONE"); } }); process.stdout.write("READY|" + process.env.ACP_TEST + "|" + process.cwd());'
        : 'process.stdout.write("READY:" + process.pid); setInterval(() => {}, 1000);';
      const command = ['terminal-args', 'terminal-env'].includes(text) ? process.execPath
        : text === 'terminal-truncate' ? "printf '123ééZ'"
        : text === 'terminal-empty' ? 'true'
        // The sidecar drains a finished command's output for one second, less than Node may take to start.
        : text === 'terminal-background-exit' ? "{ printf 'READY:'; exec sleep 1000; } &"
        : JSON.stringify(process.execPath) + ' -e ' + JSON.stringify(script) + (text.startsWith('terminal-background') ? ' &' : '');
      try {
        const { terminalId } = await terminalCall('create', { command,
          ...(text === 'terminal-args' ? { args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'space value', 'paren(value);$(literal)'] } : {}),
          ...(text === 'terminal-env' ? { args: ['-e', 'process.stdout.write(JSON.stringify([process.env.HOME, process.env.DROIDEX_USER_DATA_DIR, process.env.USERPROFILE, process.env.WORKER_PORT_MIN, process.env.ACP_TEST]))'] } : {}),
          cwd: text === 'terminal-error' ? join(root, 'missing') : root,
          env: [{ name: 'ACP_TEST', value: 'terminal-env' }],
          ...(text === 'terminal-truncate' ? { outputByteLimit: 4 } : {}) });
        const terminal = { terminalId };
        const initial = await terminalCall('output', terminal);
        update({ sessionUpdate: 'tool_call', toolCallId: 'terminal-tool', title: 'shell',
          kind: 'execute', status: 'in_progress', rawInput: { command },
          content: [{ type: 'terminal', terminalId }] });
        if (text === 'terminal-wait' || text === 'terminal-background') pending = id;
        if (text === 'terminal-release') await terminalCall('release', terminal);
        if (text === 'terminal-kill') await terminalCall('kill', terminal);
        const exit = await terminalCall('wait_for_exit', terminal).catch((error) => ({ error: error.message }));
        const output = await terminalCall('output', terminal).catch((error) => ({ error: error.message }));
        await terminalCall('release', terminal);
        await terminalCall('release', terminal);
        const released = await terminalCall('output', terminal).catch((error) => ({ error: error.message }));
        appendFileSync(join(root, 'terminal-result'), JSON.stringify({ initial, exit, output, released }));
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'terminal-tool', status: 'completed',
          content: [{ type: 'terminal', terminalId }] });
      } catch (error) {
        appendFileSync(join(root, 'terminal-result'), JSON.stringify({ error: error.message }));
      } finally { terminalFinished(); }
      if (text !== 'terminal-wait' && text !== 'terminal-background') result(id, { stopReason: 'end_turn' });
      return;
    }
    if (text === 'mcp') {
      const server = servers.find((server) => server.name === 'app');
      const response = await fetch(server.url, { method: 'POST', headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...Object.fromEntries((server.headers ?? []).map((header) => [header.name, header.value])),
      }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: {} } }) });
      appendFileSync(join(root, 'mcp-result'), await response.text());
    }
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'child' },
      _meta: { 'cognition.ai/subagent_context': { parentAgentId: 'child-one' } } });
    for (const text of ['Hello ', 'world']) update({ sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text }, _meta: { 'cognition.ai/streamingMessageId': 'answer' } });
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Think' },
      _meta: { 'cognition.ai/streamingMessageId': 'thought' } });
    update({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Run a command', kind: 'execute',
      status: 'in_progress', rawInput: { command: 'pwd' }, name: 'shell' });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed', name: null, rawOutput: '/workspace' });
    update({ sessionUpdate: 'tool_call', toolCallId: 'failed', title: 'Fail', status: 'failed', rawOutput: 'broken' });
    update({ sessionUpdate: 'usage_update', used: 20, size: 100 });
    result(id, { stopReason: 'end_turn' });
  }
});
`;
