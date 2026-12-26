import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import test, { after } from 'node:test';
import type { McpServerConfig } from '@factory/droid-sdk';
import type { NormalizedEvent } from '../../normalize.js';
import type { ProviderInteractions } from '../interactions.js';
import { projectWorkerRecovery } from '../../testing/projectWorkerRecovery.js';
import { OpenCodeProvider } from './OpenCodeProvider.js';
import type { AcpClient } from '../acp/acpClient.js';
import { effortMetadata } from '../acp/acpModels.js';
import { acpPromptContent } from '../acp/acpPrompt.js';
import { readAcpForkSeed } from '../acp/acpForkSeed.js';
import { openCodeElicitation } from './opencodePermissions.js';
import { openCodeEnvironment } from './opencodePermissionConfig.js';
import { VISUALS_NOTE } from '../../testing/visualsNote.js';

const fakeCli = `#!/usr/bin/env node
const fs=require('node:fs');
const path=require('node:path');
if(process.argv.includes('--version')){console.log('1.18.30');process.exit(0)}
if(process.argv.includes('models'))process.exit(0)
process.stdout.write('[auto-update-checker] Package not found, nothing to invalidate: opencode-antigravity-auth\\n');
let buffer='';
const pending=new Map();
let nextRequest=1;
let nextSession=1;
const sessions=new Map();
const heldPrompts=new Map();
const send=(value)=>process.stdout.write(JSON.stringify(value)+'\\n');
const respond=(id,result)=>send({jsonrpc:'2.0',id,result});
const fail=(id,code,message,data)=>send({jsonrpc:'2.0',id,error:{code,message,...(data?{data}:{})}});
const notify=(method,params)=>send({jsonrpc:'2.0',method,params});
const request=(method,params)=>new Promise((resolve)=>{const id=nextRequest++;pending.set(id,resolve);send({jsonrpc:'2.0',id,method,params});});
const requestLog=process.env['OPENCODE_TEST_REQUEST_LOG'];
const log=(message)=>{
 if(!requestLog||!message.method)return;
 fs.appendFileSync(requestLog,JSON.stringify({method:message.method,params:message.params})+'\\n');
};
fs.watch(process.cwd(),(_event,file)=>{
 if(file==='close-stdout-now')process.stdout.end();
 if(file==='close-stdin-now'){
  process.stdin.destroy();
  fs.closeSync(0);
  fs.writeFileSync(path.join(process.cwd(),'stdin-closed'),'');
 }
});
const models=[
 {value:'opencode/big-pickle',name:'OpenCode/Big Pickle'},
 {value:'openai/gpt-6.1-sol',name:'OpenAI/GPT-6.1 Sol'},
];
const effortValues=['low','medium','high','xhigh','max'];
const reasoningModel='openai/gpt-6.1-sol';
const configFor=(state)=>{
 const model={id:'model',name:'Model',category:'model',type:'select',currentValue:state.model,options:models};
 const customOnly=fs.existsSync(path.join(process.cwd(),'custom-mode-only'));
 const mode={id:'mode',name:'Session Mode',category:'mode',type:'select',currentValue:state.mode,options:customOnly?[
  {value:'custom',name:'custom',description:'Custom agent'},
 ]:[
  {value:'build',name:'build',description:'The default agent. Executes tools based on configured permissions.'},
  {value:'plan',name:'plan',description:'Plan mode. Disallows all edit tools.'},
 ]};
 if(!state.effort)return [model,mode];
 const effort={id:'effort',name:'Effort',description:'Available effort levels for this model',category:'thought_level',type:'select',currentValue:state.effort,options:effortValues.map((value)=>({value,name:value[0].toUpperCase()+value.slice(1)}))};
 return [model,effort,mode];
};
const newState=()=>({model:'opencode/big-pickle',effort:null,mode:fs.existsSync(path.join(process.cwd(),'custom-mode-only'))?'custom':'build'});
const update=(sessionId,update)=>notify('session/update',{sessionId,update});
function permissionKind(text){
 if(text.includes('approve-exec'))return 'execute';
 if(text.includes('approve-edit'))return 'edit';
 if(text.includes('approve-switch'))return 'switch_mode';
 if(text.includes('approve-other'))return 'other';
 return undefined;
}
async function prompt(id,params){
 const sessionId=params.sessionId;
 update(sessionId,{sessionUpdate:'available_commands_update',availableCommands:[{name:'review',description:'Review code'}]});
 const text=params.prompt.flatMap((block)=>block.type==='text'?[block.text]:[]).join('\\n');
 const kind=permissionKind(text);
 if(text.includes('hold-turn')){update(sessionId,{sessionUpdate:'agent_thought_chunk',messageId:'held-thought',content:{type:'text',text:'working'}});heldPrompts.set(sessionId,id);return;}
 if(kind)await request('session/request_permission',{sessionId,toolCall:{toolCallId:'perm-tool',title:kind==='execute'?'Run tests':'Change files',kind,status:'pending',rawInput:{command:'npm test'}},options:[{optionId:'once',kind:'allow_once',name:'Allow once'},{optionId:'always',kind:'allow_always',name:'Always allow'},{optionId:'reject',kind:'reject_once',name:'Reject'}]});
 if(text.includes('ask-me'))await request('elicitation/create',{mode:'form',sessionId,message:'Choose a value',requestedSchema:{type:'object',properties:{choice:{type:'string',title:'Pick one',enum:['one','two']}},required:['choice']}});
 update(sessionId,{sessionUpdate:'agent_thought_chunk',messageId:'thought-1',content:{type:'text',text:'thinking'}});
 update(sessionId,{sessionUpdate:'agent_message_chunk',messageId:'message-1',content:{type:'text',text:'answer'}});
 update(sessionId,{sessionUpdate:'tool_call',toolCallId:'tool-1',title:'Read file',status:'in_progress',rawInput:{path:'a.txt'}});
 update(sessionId,{sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed',content:[{type:'content',content:{type:'text',text:'file text'}}]});
 if(!text.includes('no-usage-update'))update(sessionId,{sessionUpdate:'usage_update',used:100,size:200});
 update(sessionId,{sessionUpdate:'session_info_update',title:'OpenCode generated title'});
 respond(id,{stopReason:'end_turn',usage:{totalTokens:30,inputTokens:10,outputTokens:15,thoughtTokens:5}});
}
function setConfig(id,params){
 const state=sessions.get(params.sessionId);
 if(!state){fail(id,-32002,'Resource not found',{sessionId:params.sessionId});return}
 if(params.configId==='model'&&models.some((option)=>option.value===params.value)){
  state.model=params.value;
  state.effort=params.value===reasoningModel?(state.effort??'low'):null;
  if(params.value===reasoningModel)update(params.sessionId,{sessionUpdate:'session_info_update',title:'OpenCode refined title'});
  respond(id,{configOptions:configFor(state)});
  return;
 }
 if(params.configId==='effort'&&state.effort&&effortValues.includes(params.value)&&!fs.existsSync(path.join(process.cwd(),'reject-effort'))){
  state.effort=params.value;
  respond(id,{configOptions:configFor(state)});
  return;
 }
 if(params.configId==='mode'&&['build','plan'].includes(params.value)){
  state.mode=params.value;
  respond(id,{configOptions:configFor(state)});
  return;
 }
 fail(id,-32602,'Invalid params',{configId:params.configId,value:params.value});
}
process.stdin.setEncoding('utf8').on('data',(chunk)=>{
 buffer+=chunk;
 for(;;){
  const end=buffer.indexOf('\\n');if(end<0)return;
  const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!line.trim())continue;
  const message=JSON.parse(line);
  if(message.id!==undefined&&!message.method){const resolve=pending.get(message.id);pending.delete(message.id);resolve?.(message.result);continue}
  log(message);
  const id=message.id;
  if(message.method==='initialize')respond(id,{protocolVersion:1,agentCapabilities:{loadSession:true,mcpCapabilities:{http:true,sse:true},promptCapabilities:{embeddedContext:true,image:true},sessionCapabilities:{close:{},fork:{},list:{},resume:{}}},authMethods:[{id:'opencode-login',name:'Login with opencode',description:'Run \\\`opencode auth login\\\` in the terminal'}],agentInfo:{name:'OpenCode',version:'1.18.30'}});
  else if(message.method==='session/new'){
   if(process.env['OPENCODE_FAKE_AUTH_REQUIRED'])fail(id,-32000,'Authentication required');
   else{const sessionId='session-'+process.pid+'-'+nextSession++;sessions.set(sessionId,newState());respond(id,{sessionId,configOptions:configFor(sessions.get(sessionId))});}
  }
  else if(message.method==='session/resume'||message.method==='session/load'){sessions.set(message.params.sessionId,newState());respond(id,{configOptions:configFor(sessions.get(message.params.sessionId))});}
  else if(message.method==='session/fork')respond(id,{sessionId:'fork-1'});
  else if(message.method==='session/cancel'){const held=heldPrompts.get(message.params.sessionId);if(held!==undefined){heldPrompts.delete(message.params.sessionId);respond(held,{stopReason:'cancelled'});}}
  else if(message.method==='session/close'){const held=heldPrompts.get(message.params.sessionId);if(held!==undefined){heldPrompts.delete(message.params.sessionId);respond(held,{stopReason:'cancelled'});}respond(id,{});}
  else if(message.method==='session/set_config_option')setConfig(id,message.params);
  else if(message.method==='session/prompt')void prompt(id,message.params);
  else fail(id,-32601,'"Method not found": '+message.method,{method:message.method});
 }
});
process.on('SIGTERM',()=>process.exit(0));
`;

function interactions(overrides: Partial<ProviderInteractions> = {}): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    ...overrides,
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function fileCreated(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), (_event, file) => {
      if (file !== basename(path)) return;
      watcher.close();
      resolve();
    });
    watcher.on('error', (error) => {
      watcher.close();
      reject(error);
    });
  });
}

const temporaryDirectories: string[] = [];
after(async () => {
  await Promise.all(temporaryDirectories.map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(t: test.TestContext): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'opencode-provider-'));
  temporaryDirectories.push(cwd);
  const executable = join(cwd, 'opencode.cjs');
  await writeFile(executable, fakeCli, { mode: 0o755 });
  const previousPath = process.env['OPENCODE_PATH'];
  const previousLog = process.env['OPENCODE_TEST_REQUEST_LOG'];
  process.env['OPENCODE_PATH'] = executable;
  process.env['OPENCODE_TEST_REQUEST_LOG'] = join(cwd, 'requests.jsonl');
  t.after(() => {
    if (previousPath === undefined) delete process.env['OPENCODE_PATH'];
    else process.env['OPENCODE_PATH'] = previousPath;
    if (previousLog === undefined) delete process.env['OPENCODE_TEST_REQUEST_LOG'];
    else process.env['OPENCODE_TEST_REQUEST_LOG'] = previousLog;
  });
  return cwd;
}

function openInput(cwd: string, custom?: ProviderInteractions, mcpServers: McpServerConfig[] = []) {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off' as const,
    interactionMode: 'auto' as const,
    mcpServers,
    interactions: custom ?? interactions(),
  };
}

async function approvalCountingSession(
  t: test.TestContext,
  autonomy: 'low' | 'medium' | 'high' | 'off',
) {
  const cwd = await fixture(t);
  let asked = 0;
  const session = await new OpenCodeProvider().create({
    ...openInput(
      cwd,
      interactions({
        requestApproval: () => {
          asked += 1;
          return Promise.resolve('proceed_once');
        },
      }),
    ),
    autonomy,
  });
  t.after(() => session.close());
  return { cwd, session, asked: () => asked };
}

async function requests(cwd: string): Promise<
  {
    method?: string;
    params?: {
      configId?: string;
      value?: unknown;
      mcpServers?: unknown;
      prompt?: unknown;
      sessionId?: string;
      cwd?: string;
    };
  }[]
> {
  try {
    return (await readFile(join(cwd, 'requests.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            method?: string;
            params?: {
              configId?: string;
              value?: unknown;
              mcpServers?: unknown;
              prompt?: unknown;
              sessionId?: string;
              cwd?: string;
            };
          },
      );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

test('OpenCode routes delayed titles outside a prompt refused during setup', async (t) => {
  const cwd = await fixture(t);
  const session = await new OpenCodeProvider().create(openInput(cwd));
  t.after(() => session.close());
  const titles: string[] = [];
  session.onBackgroundEvent(({ sessionTitle }) => {
    if (sessionTitle) titles.push(sessionTitle);
  });
  const refused = collect(session.stream('unsent', undefined, false, () => false));
  const concurrent = assert.rejects(session.stream('second').next(), /already running/);
  session['handleNotification']({
    sessionId: session.providerSessionId,
    update: { sessionUpdate: 'session_info_update', title: 'Previous turn' },
  });
  await concurrent;
  assert.deepEqual(await refused, []);
  assert.deepEqual(titles, ['Previous turn']);
  const closing = collect(session.stream('closing', undefined, false, () => !session.isClosed));
  await Promise.all([session.close(), closing]);
  assert.deepEqual(
    (await requests(cwd)).filter((r) => r.method === 'session/prompt'),
    [],
  );
});

test('creates an ACP session and maps config, commands, transcript, tools, usage, and titles', async (t) => {
  const cwd = await fixture(t);
  const session = await new OpenCodeProvider().create(openInput(cwd));
  t.after(() => session.close());

  const model = session.configOptions.find((option) => option.id === 'model');
  const effort = session.configOptions.find((option) => option.id === 'effort');
  const mode = session.configOptions.find((option) => option.id === 'mode');
  assert.equal(model?.currentValue, 'opencode/big-pickle');
  assert.equal(effort, undefined);
  assert.equal(mode?.currentValue, 'build');
  await session.setInteractionMode('spec');
  assert.equal(session.configOptions.find((option) => option.id === 'mode')?.currentValue, 'plan');
  await session.setInteractionMode('auto');
  assert.equal(session.configOptions.find((option) => option.id === 'mode')?.currentValue, 'build');
  assert.deepEqual(
    (await requests(cwd))
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['mode', 'plan'],
      ['mode', 'build'],
    ],
  );

  const catalogs: unknown[][] = [];
  session.onCatalogUpdated((items) => catalogs.push(items));
  const background: NormalizedEvent[] = [];
  session.onBackgroundEvent((event) => background.push(event));
  const events = await collect(session.stream('hello'));
  const kinds = events.map((event) => event.transcript?.kind).filter(Boolean);
  for (const expected of ['thinking', 'text', 'tool_call', 'tool_result'] as const)
    assert.ok(kinds.includes(expected), `missing ${expected}`);
  assert.deepEqual(
    events.find((event) => event.sessionTitle),
    {
      sessionTitle: 'OpenCode generated title',
    },
  );
  assert.deepEqual(
    events.filter((event) => event.tokens).map((event) => event.tokens),
    [
      { tokensIn: 0, tokensOut: 0, contextTokens: 100, maxContextTokens: 200 },
      { tokensIn: 10, tokensOut: 20, contextTokens: 100, maxContextTokens: 200 },
    ],
  );
  const nextTurn = await collect(session.stream('no-usage-update'));
  assert.deepEqual(nextTurn.find((event) => event.tokens)?.tokens, {
    tokensIn: 10,
    tokensOut: 20,
  });
  assert.ok(catalogs.at(-1)?.some((item) => (item as { name?: string }).name === 'review'));
  assert.deepEqual(background, [{ failedMcpServers: [] }]);
  assert.equal(await session.steer(), false);

  await session.setModel({ modelId: 'openai/gpt-6.1-sol' });
  assert.deepEqual(background.at(-1), { sessionTitle: 'OpenCode refined title' });
});

test('applies model before dynamic effort, clears remembered effort, and rolls back failures', async (t) => {
  const cwd = await fixture(t);
  const session = await new OpenCodeProvider().create(openInput(cwd));
  t.after(() => session.close());

  await session.setModel({ modelId: 'openai/gpt-6.1-sol', reasoningEffort: 'high' });
  let effort = session.configOptions.find((option) => option.id === 'effort');
  assert.equal(effort?.currentValue, 'high');

  const writesBeforeClear = (await requests(cwd)).length;
  await session.setModel({ reasoningEffort: null });
  assert.equal((await requests(cwd)).length, writesBeforeClear);

  await session.setModel({ modelId: 'opencode/big-pickle' });
  assert.equal(
    session.configOptions.some((option) => option.id === 'effort'),
    false,
  );
  await session.setModel({ modelId: 'openai/gpt-6.1-sol' });
  effort = session.configOptions.find((option) => option.id === 'effort');
  assert.equal(effort?.currentValue, 'low');

  await session.setModel({ modelId: 'opencode/big-pickle' });
  await writeFile(join(cwd, 'reject-effort'), '');
  await assert.rejects(
    session.setModel({ modelId: 'openai/gpt-6.1-sol', reasoningEffort: 'high' }),
    /Invalid params/,
  );
  const model = session.configOptions.find((option) => option.id === 'model');
  assert.equal(model?.currentValue, 'opencode/big-pickle');
  const settings = (await requests(cwd))
    .filter((request) => request.method === 'session/set_config_option')
    .map((request) => [request.params?.configId, request.params?.value]);
  assert.deepEqual(settings.at(-3), ['model', 'openai/gpt-6.1-sol']);
  assert.deepEqual(settings.at(-2), ['effort', 'high']);
  assert.deepEqual(settings.at(-1), ['model', 'opencode/big-pickle']);
});

test('enforces autonomy on provider permission requests', async (t) => {
  const cases = [
    ['low', 'approve-edit', true],
    ['medium', 'approve-edit', true],
    ['high', 'approve-exec', true],
    ['low', 'approve-exec', false],
    ['off', 'approve-edit', false],
    ['low', 'approve-other', false],
  ] as const;
  for (const [autonomy, prompt, automatic] of cases) {
    await t.test(`${autonomy} ${prompt}`, async (t) => {
      const { session, asked } = await approvalCountingSession(t, autonomy);
      await collect(session.stream(prompt));
      assert.equal(asked(), automatic ? 0 : 1);
    });
  }
});

test('passes spec mode to the permission boundary', async (t) => {
  const { session, asked } = await approvalCountingSession(t, 'off');
  await session.setInteractionMode('spec');
  await collect(session.stream('approve-exec'));
  assert.equal(asked(), 0);
});

test('forces a visible build policy and fails closed without build mode', async (t) => {
  const config = JSON.parse(
    openCodeEnvironment({ PATH: '/bin' }).OPENCODE_CONFIG_CONTENT ?? '{}',
  ) as {
    default_agent?: string;
    permissions: { action: string; effect: string }[];
    agents?: Record<string, Record<string, unknown> | undefined>;
  };
  assert.equal(config.default_agent, 'build');
  assert.equal(config.permissions[0]?.action, '*');
  assert.equal(config.permissions[0]?.effect, 'ask');
  assert.equal(config.agents?.build?.disabled, false);
  assert.equal(config.agents?.build?.hidden, false);
  assert.equal(config.agents?.plan?.disabled, false);
  assert.equal(config.agents?.plan?.hidden, false);

  const cwd = await fixture(t);
  await writeFile(join(cwd, 'custom-mode-only'), '');
  await assert.rejects(
    new OpenCodeProvider().create(openInput(cwd)),
    /OpenCode build mode is unavailable/,
  );
});

test('revoking autonomy stops later automatic permission approvals', async (t) => {
  const { session, asked } = await approvalCountingSession(t, 'high');
  await collect(session.stream('approve-exec'));
  assert.equal(asked(), 0);
  await session.setAutonomy('off');
  await collect(session.stream('approve-exec'));
  assert.equal(asked(), 1);
});

test('switch-mode permission requests cannot earn always-allow grants', async (t) => {
  const cwd = await fixture(t);
  const seen: { kind: string; canAlwaysAllow: boolean }[] = [];
  const session = await new OpenCodeProvider().create(
    openInput(
      cwd,
      interactions({
        requestApproval: (approval) => {
          seen.push({
            kind: approval.request.kind,
            canAlwaysAllow: approval.request.canAlwaysAllow,
          });
          return Promise.resolve('proceed_once');
        },
      }),
    ),
  );
  t.after(() => session.close());
  await collect(session.stream('approve-switch'));
  assert.deepEqual(seen, [{ kind: 'spec', canAlwaysAllow: false }]);
});

test('bridges permissions and form elicitation into provider interactions', async (t) => {
  const cwd = await fixture(t);
  let approvalKind: string | undefined;
  let asked = 0;
  const session = await new OpenCodeProvider().create(
    openInput(
      cwd,
      interactions({
        requestApproval: (approval) => {
          approvalKind = approval.request.kind;
          return Promise.resolve('proceed_once');
        },
        requestQuestion: (questions) => {
          asked = questions.length;
          return Promise.resolve({
            cancelled: false,
            answers: [{ index: 0, question: questions[0]?.question ?? '', selected: ['one'] }],
          });
        },
      }),
    ),
  );
  t.after(() => session.close());
  const events = await collect(session.stream('approve-exec ask-me'));
  assert.equal(approvalKind, 'exec');
  assert.equal(asked, 1);
  assert.ok(events.some((event) => event.done));
});

test('a closed connection preserves a fork seed instead of consuming it', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const copy = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  const session = await provider.resume(copy.providerSessionId, openInput(cwd));
  t.after(() => session.close().catch(() => undefined));
  const client = Reflect.get(session, 'client') as AcpClient;
  await writeFile(join(cwd, 'close-stdout-now'), '');
  await client.connection.closed;
  assert.equal(session.isClosed, true);
  await assert.rejects(collect(session.stream('First request')));
  assert.equal(await readAcpForkSeed('opencode', copy.providerSessionId), 'Earlier conversation');
});

test('a transport write failure preserves a fork seed instead of consuming it', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const copy = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  const session = await provider.resume(copy.providerSessionId, openInput(cwd));
  t.after(() => session.close().catch(() => undefined));

  const stdinClosed = fileCreated(join(cwd, 'stdin-closed'));
  await writeFile(join(cwd, 'close-stdin-now'), '');
  await stdinClosed;
  await assert.rejects(collect(session.stream('First request')));
  assert.equal(await readAcpForkSeed('opencode', copy.providerSessionId), 'Earlier conversation');
});

test('OpenCode multiselect preserves stock choices alongside custom text', async () => {
  const result = await openCodeElicitation(
    {
      mode: 'form',
      sessionId: 'session',
      message: 'Settings',
      requestedSchema: {
        type: 'object',
        properties: {
          choice: { type: 'array', items: { type: 'string', enum: ['red', 'blue'] } },
          choice_custom: { type: 'string' },
        },
        required: ['choice'],
      },
    },
    interactions({
      requestQuestion: async (questions) => {
        assert.equal(questions.length, 1);
        return {
          cancelled: false,
          answers: [{ index: 0, question: 'choice', selected: ['red'], custom: 'green' }],
        };
      },
    }),
  );
  assert.deepEqual(result, {
    action: 'accept',
    content: { choice: ['red'], choice_custom: 'green' },
  });
});

test('probe scans each ACP model for its own valid reasoning efforts', async (t) => {
  const cwd = await fixture(t);
  const models: unknown[][] = [];
  const status = await new OpenCodeProvider().probe(
    new AbortController().signal,
    () => undefined,
    (rows) => models.push(rows),
  );
  assert.equal(status.readiness, 'ready', status.message);
  assert.equal(status.version, '1.18.30');
  assert.equal(status.defaultModelId, 'opencode/big-pickle');
  const bigPickle = status.models.find((model) => model.id === 'opencode/big-pickle');
  const sol = status.models.find((model) => model.id === 'openai/gpt-6.1-sol');
  assert.equal(bigPickle?.isDefault, true);
  assert.equal(bigPickle?.supportedReasoningEfforts, undefined);
  assert.deepEqual(sol?.supportedReasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(sol?.defaultReasoningEffort, 'low');
  assert.equal(sol?.isDefault, false);
  assert.deepEqual(
    effortMetadata({
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: 'default',
      options: ['default', 'low', 'thinking', 'none'].map((value) => ({ value, name: value })),
    }),
    { supportedReasoningEfforts: ['none', 'low'] },
  );
  assert.equal(models.at(-1)?.length, 2);
  const entries = await requests(cwd);
  assert.deepEqual(
    entries
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['model', 'opencode/big-pickle'],
      ['model', 'openai/gpt-6.1-sol'],
    ],
  );
  assert.equal(
    entries.some((request) => request.method === 'authenticate'),
    false,
  );
});

test('probe turns an auth-required session rejection into a sign-in action', async (t) => {
  await fixture(t);
  const previous = process.env['OPENCODE_FAKE_AUTH_REQUIRED'];
  process.env['OPENCODE_FAKE_AUTH_REQUIRED'] = '1';
  t.after(() => {
    if (previous === undefined) delete process.env['OPENCODE_FAKE_AUTH_REQUIRED'];
    else process.env['OPENCODE_FAKE_AUTH_REQUIRED'] = previous;
  });
  const status = await new OpenCodeProvider().probe(new AbortController().signal);
  assert.equal(status.readiness, 'unauthenticated');
  assert.match(status.message ?? '', /opencode auth login/);
});

test('delivers stdio, http, and sse MCP servers when advertised', async (t) => {
  const cwd = await fixture(t);
  const mcpServers: McpServerConfig[] = [
    { name: 'stdio', command: '/bin/echo', args: ['ready'], env: { A: 'b' } },
    {
      name: 'http',
      type: 'http',
      url: 'https://mcp.example/http',
      headers: [{ name: 'Authorization', value: 'Bearer test' }],
    },
    { name: 'sse', type: 'sse', url: 'https://mcp.example/sse', headers: [] },
  ];
  const session = await new OpenCodeProvider().create(openInput(cwd, undefined, mcpServers));
  await session.close();
  const created = (await requests(cwd)).find((request) => request.method === 'session/new');
  assert.deepEqual(created?.params?.mcpServers, [
    {
      name: 'stdio',
      command: '/bin/echo',
      args: ['ready'],
      env: [{ name: 'A', value: 'b' }],
    },
    {
      name: 'http',
      type: 'http',
      url: 'https://mcp.example/http',
      headers: [{ name: 'Authorization', value: 'Bearer test' }],
    },
    { name: 'sse', type: 'sse', url: 'https://mcp.example/sse', headers: [] },
  ]);
});

test(
  'OpenCode sends Project worker guidance for recovery and normal turns without recording it',
  { timeout: 12_000 },
  async (t) => {
    const recovery = projectWorkerRecovery();
    try {
      const cwd = await fixture(t);
      await recovery.verify('opencode', 'session-1', cwd, () => requests(cwd));
    } finally {
      await recovery.close();
    }
  },
);

test('resumes, forks, and closes whole provider sessions without delete or authenticate', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const resumed = await provider.resume('session-1', openInput(cwd));
  assert.equal(resumed.providerSessionId, 'session-1');
  const fork = await provider.fork({
    providerSessionId: resumed.providerSessionId,
    cwd,
    title: 'copy',
  });
  assert.equal(fork.providerSessionId, 'fork-1');
  await assert.rejects(
    provider.fork({ providerSessionId: 'session-1', cwd, title: 'copy', forkPointId: 'point' }),
    /transcript is unavailable or empty/,
  );
  await resumed.close();
  const methods = (await requests(cwd)).map((request) => request.method);
  assert.ok(methods.includes('session/close'));
  assert.equal(methods.includes('session/delete'), false);
  assert.equal(methods.includes('authenticate'), false);
});

test('abandoned streams interrupt, while close lets session close cancel an active turn', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const abandoned = await provider.create(openInput(cwd));
  t.after(() => abandoned.close().catch(() => undefined));
  assert.equal(abandoned.isHarnessProcess?.('/opt/opencode serve --stdio --port 0'), 'self');
  assert.equal(abandoned.isHarnessProcess?.('/bin/zsh -c sleep 60'), false);
  const abandonedStream = abandoned.stream('hold-turn');
  assert.equal((await abandonedStream.next()).done, false);
  await abandonedStream.return(undefined);
  assert.equal(
    (await requests(cwd)).filter((request) => request.method === 'session/cancel').length,
    1,
  );
  await abandoned.close();

  const closing = await provider.create(openInput(cwd));
  const stream = closing.stream('hold-turn');
  assert.equal((await stream.next()).done, false);
  await closing.close();
  for (;;) if ((await stream.next()).done) break;
  const methods = (await requests(cwd)).map((request) => request.method);
  assert.ok(methods.lastIndexOf('session/prompt') < methods.lastIndexOf('session/close'));
  assert.equal(methods.filter((method) => method === 'session/cancel').length, 1);
});

test('a launch failure falls back to the next executable candidate', async (t) => {
  const cwd = await fixture(t);
  const validDir = join(cwd, 'path-bin');
  await mkdir(validDir);
  await writeFile(join(validDir, 'opencode'), fakeCli, { mode: 0o755 });
  const broken = join(cwd, 'broken-opencode');
  await writeFile(broken, '#!/bin/sh\nexec /definitely/missing/opencode\n', { mode: 0o755 });
  process.env.OPENCODE_PATH = broken;
  const previousPath = process.env.PATH;
  process.env.PATH = [validDir, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  const session = await new OpenCodeProvider().create(openInput(cwd));
  t.after(() => session.close());
  const events = await collect(session.stream('hello'));
  assert.deepEqual(events.at(-1), { done: true });
  assert.ok((await requests(cwd)).some((request) => request.method === 'session/new'));
});

test('a chat is told its tools once, and again only when they change or a compaction drops them', async (t) => {
  const cwd = await fixture(t);
  const told = (systemPromptAppend: string) => ({ ...openInput(cwd), systemPromptAppend });
  const first = await new OpenCodeProvider().create(told('Tools A.'));
  const sessionId = first.providerSessionId;
  for (const prompt of ['one', 'two']) await collect(first.stream(prompt));
  first['handleNotification']({
    sessionId,
    update: { sessionUpdate: 'compaction_update', compactionId: 'c', status: 'completed' },
  });
  await collect(first.stream('three'));
  await first.close();
  for (const tools of ['Tools A.', 'Tools B.']) {
    const resumed = await new OpenCodeProvider().resume(sessionId, told(tools));
    await collect(resumed.stream('again'));
    await resumed.close();
  }
  const heard = (await requests(cwd))
    .filter(({ method }) => method === 'session/prompt')
    .map(({ params }) => JSON.stringify(params?.prompt).match(/Tools ./)?.[0]);
  assert.deepEqual(heard, ['Tools A', undefined, 'Tools A', undefined, 'Tools B']);
});

test('checkpoint forks stay idle and seed their first non-command prompt', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const copy = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  assert.equal(
    (await requests(cwd)).some((request) => request.method === 'session/prompt'),
    false,
  );

  const first = await provider.resume(copy.providerSessionId, openInput(cwd));
  await collect(first.stream('/review'));
  assert.equal(await readAcpForkSeed('opencode', copy.providerSessionId), 'Earlier conversation');
  await collect(first.stream('First request'));
  await first.close();
  const resumed = await provider.resume(copy.providerSessionId, openInput(cwd));
  t.after(() => resumed.close());
  await collect(resumed.stream('Second request'));

  const prompts = (await requests(cwd)).filter((request) => request.method === 'session/prompt');
  assert.deepEqual(
    prompts.map((request) => request.params?.prompt),
    [
      [{ type: 'text', text: '/review' }],
      [
        VISUALS_NOTE,
        {
          type: 'resource',
          resource: {
            uri: `droidex://fork-seed/${encodeURIComponent(copy.providerSessionId)}`,
            mimeType: 'text/markdown',
            text: 'Conversation so far:\nEarlier conversation',
          },
        },
        { type: 'text', text: 'First request' },
      ],
      [{ type: 'text', text: 'Second request' }],
    ],
  );
  assert.ok(!(await requests(cwd)).some((request) => request.method === 'session/fork'));
});

test('copying an unsent seeded fork seeds the next copy instead of cloning incomplete history', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const first = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'first copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  const second = await provider.fork({
    providerSessionId: first.providerSessionId,
    cwd,
    title: 'second copy',
    transcriptSeed: 'Earlier conversation',
  });
  assert.notEqual(second.providerSessionId, first.providerSessionId);
  assert.equal(
    (await requests(cwd)).some((request) => request.method === 'session/fork'),
    false,
  );
});

test('inline fork seeds are plain prompt text when embedded context is not advertised', () => {
  assert.deepEqual(
    acpPromptContent(
      'Current',
      undefined,
      { fork: { sessionId: 'copy', seed: 'Earlier' } },
      undefined,
    ),
    [{ type: 'text', text: 'Conversation so far:\nEarlier\n\nCurrent request:\nCurrent' }],
  );
});
