import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderInteractions } from '../interactions.js';
import type { NormalizedEvent } from '../../normalize.js';
import { OpenCodeProvider } from './OpenCodeProvider.js';

const fakeCli = `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('opencode v2.4.2');process.exit(0)}
let buffer='';
const pending=new Map();
let nextRequest=1;
const sessions=new Map();
const send=(value)=>process.stdout.write(JSON.stringify(value)+'\\n');
const respond=(id,result)=>send({jsonrpc:'2.0',id,result});
const notify=(method,params)=>send({jsonrpc:'2.0',method,params});
const request=(method,params)=>new Promise((resolve)=>{const id=nextRequest++;pending.set(id,resolve);send({jsonrpc:'2.0',id,method,params});});
const config=[
 {id:'model',name:'Model',category:'model',type:'select',currentValue:'opencode/big-pickle',options:[{value:'opencode/big-pickle',name:'OpenCode / Big Pickle'},{value:'anthropic/claude',name:'Anthropic / Claude'}]},
 {id:'effort',name:'Effort',category:'thought_level',type:'select',currentValue:'default',options:[{value:'default',name:'Default'},{value:'low',name:'Low'},{value:'high',name:'High'}]},
 {id:'mode',name:'Session Mode',category:'mode',type:'select',currentValue:'build',options:[{value:'build',name:'Build'},{value:'plan',name:'Plan'}]},
];
const update=(sessionId,update)=>notify('session/update',{sessionId,update});
async function prompt(id,params){
 const sessionId=params.sessionId;
 update(sessionId,{sessionUpdate:'available_commands_update',availableCommands:[{name:'review',description:'Review code'},{name:'compact',description:'Compact the session'}]});
 const text=params.prompt.flatMap((block)=>block.type==='text'?[block.text]:[]).join('\\n');
 if(text.includes('approve-me')) await request('session/request_permission',{sessionId,toolCall:{toolCallId:'perm-tool',title:'Run tests',kind:'execute',status:'pending',rawInput:{command:'npm test'}},options:[{optionId:'once',kind:'allow_once',name:'Allow once'},{optionId:'always',kind:'allow_always',name:'Always allow'},{optionId:'reject',kind:'reject_once',name:'Reject'}]});
 if(text.includes('ask-me')) await request('elicitation/create',{mode:'form',sessionId,message:'Choose a value',requestedSchema:{type:'object',properties:{choice:{type:'string',title:'Pick one',enum:['one','two']}},required:['choice']}});
 update(sessionId,{sessionUpdate:'agent_thought_chunk',messageId:'thought-1',content:{type:'text',text:'thinking'}});
 update(sessionId,{sessionUpdate:'agent_message_chunk',messageId:'message-1',content:{type:'text',text:'answer'}});
 update(sessionId,{sessionUpdate:'tool_call',toolCallId:'tool-1',title:'Read file',status:'in_progress',rawInput:{path:'a.txt'}});
 update(sessionId,{sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed',content:[{type:'content',content:{type:'text',text:'file text'}}]});
 update(sessionId,{sessionUpdate:'usage_update',used:100,size:200});
 respond(id,{stopReason:'end_turn',usage:{totalTokens:30,inputTokens:10,outputTokens:15,thoughtTokens:5}});
}
process.stdin.setEncoding('utf8').on('data',(chunk)=>{
 buffer+=chunk;
 for(;;){
  const end=buffer.indexOf('\\n'); if(end<0)return;
  const line=buffer.slice(0,end); buffer=buffer.slice(end+1); if(!line.trim())continue;
  const message=JSON.parse(line);
  if(message.id!==undefined&&!message.method){const resolve=pending.get(message.id);pending.delete(message.id);resolve?.(message.result);continue;}
  const id=message.id;
  if(message.method==='initialize')respond(id,{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{embeddedContext:true,image:true},sessionCapabilities:{close:{},fork:{},resume:{}},_meta:{steering:{supported:true},'opencode/child-session-updates':true}},authMethods:[{id:'opencode-login',name:'OpenCode login'}],agentInfo:{name:'OpenCode',version:'2.4.2'}});
  else if(message.method==='authenticate')respond(id,{});
  else if(message.method==='session/new'){const sessionId='session-1';sessions.set(sessionId,true);respond(id,{sessionId,configOptions:config});}
  else if(message.method==='session/resume'||message.method==='session/load')respond(id,{configOptions:config});
  else if(message.method==='session/fork')respond(id,{sessionId:'fork-1'});
  else if(message.method==='session/close'||message.method==='session/delete')respond(id,{});
  else if(message.method==='session/set_config_option')respond(id,{configOptions:config});
  else if(message.method==='session/prompt')void prompt(id,message.params);
  else if(message.method==='_session/steering')respond(id,{outcome:'injected'});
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

async function fixture(t: test.TestContext): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'opencode-provider-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const executable = join(cwd, 'opencode.cjs');
  await writeFile(executable, fakeCli, { mode: 0o755 });
  const previous = process.env.OPENCODE_PATH;
  process.env.OPENCODE_PATH = executable;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previous;
  });
  return cwd;
}

function openInput(cwd: string, custom?: ProviderInteractions) {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off' as const,
    interactionMode: 'auto' as const,
    mcpServers: [],
    interactions: custom ?? interactions(),
  };
}

test('creates an ACP session and maps config, commands, transcript, tools, and usage', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const session = await provider.create(openInput(cwd));
  t.after(() => session.close());

  const model = session.configOptions.find((option) => option.id === 'model');
  const effort = session.configOptions.find((option) => option.id === 'effort');
  const mode = session.configOptions.find((option) => option.id === 'mode');
  if (model?.currentValue !== 'opencode/big-pickle') throw new Error('model config missing');
  if (!effort || mode?.currentValue !== 'build') throw new Error('effort or mode config missing');

  const catalogs: unknown[][] = [];
  session.onCatalogUpdated((items) => catalogs.push(items));
  const events = await collect(session.stream('hello'));
  const kinds = events.map((event) => event.transcript?.kind).filter(Boolean);
  for (const expected of ['thinking', 'text', 'tool_call', 'tool_result']) {
    if (!kinds.some((kind) => kind === expected))
      throw new Error(`missing ${expected}: ${kinds.join(',')}`);
  }
  const usage = events.find((event) => event.tokens?.tokensIn);
  if (usage?.tokens?.tokensIn !== 10 || usage.tokens.tokensOut !== 20)
    throw new Error(`unexpected usage ${JSON.stringify(usage?.tokens)}`);
  if (events.some((event) => event.tokens?.contextTokens !== undefined))
    throw new Error('context usage arrived before cumulative token usage');
  const second = await collect(session.stream('again'));
  const context = second.find((event) => event.tokens?.contextTokens);
  if (
    context?.tokens?.tokensIn !== 10 ||
    context.tokens.tokensOut !== 20 ||
    context.tokens.contextTokens !== 100 ||
    context.tokens.maxContextTokens !== 200
  )
    throw new Error(`unexpected context ${JSON.stringify(context?.tokens)}`);
  if (!catalogs.at(-1)?.some((item) => (item as { name?: string }).name === 'review'))
    throw new Error('command catalog did not update');
  if (!(await session.steer('continue', undefined))) throw new Error('steering failed');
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
  const events: NormalizedEvent[] = await collect(session.stream('approve-me ask-me'));
  if (approvalKind !== 'exec') throw new Error(`permission kind ${approvalKind}`);
  if (asked !== 1) throw new Error(`questions ${asked}`);
  if (!events.some((event) => event.done)) throw new Error('turn did not finish');
});

test('probe reports ready with the ACP model catalog', async (t) => {
  await fixture(t);
  const models: unknown[][] = [];
  const status = await new OpenCodeProvider().probe(
    new AbortController().signal,
    () => undefined,
    (rows) => models.push(rows),
  );
  if (status.readiness !== 'ready') throw new Error(`probe ${status.readiness}: ${status.message}`);
  if (!status.models?.some((model) => model.id === 'opencode/big-pickle' && model.isDefault))
    throw new Error('probe missed default model');
  if (
    !models
      .at(-1)
      ?.some((model) =>
        (model as { supportedReasoningEfforts?: string[] }).supportedReasoningEfforts?.includes(
          'high',
        ),
      )
  )
    throw new Error('probe missed effort metadata');
});

test('resumes and forks whole provider sessions', async (t) => {
  const cwd = await fixture(t);
  const provider = new OpenCodeProvider();
  const resumed = await provider.resume('session-1', {
    ...openInput(cwd),
    appSessionId: 'app-1',
  });
  t.after(() => resumed.close());
  if (resumed.providerSessionId !== 'session-1') throw new Error('resume lost provider id');
  const fork = await provider.fork({
    providerSessionId: resumed.providerSessionId,
    cwd,
    title: 'copy',
  });
  if (fork.providerSessionId !== 'fork-1') throw new Error(`fork ${fork.providerSessionId}`);
  await provider
    .fork({ providerSessionId: 'session-1', cwd, title: 'copy', forkPointId: 'point' })
    .then(
      () => {
        throw new Error('checkpoint fork unexpectedly succeeded');
      },
      () => undefined,
    );
});
