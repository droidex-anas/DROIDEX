import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import type { HarnessDefinition } from '@droidex/protocol';
import type { NormalizedEvent } from '../normalize.js';
import type { ProviderInteractions } from '../providers/interactions.js';
import type { ProviderOpenInput } from '../providers/session.js';

interface Select {
  id: string;
  category?: string;
  currentValue: string;
  values: string[];
  /** What it says of a value in `_meta`. */
  meta?: Record<string, unknown>;
}

/** How a fake CLI answers, taken from what the real one was seen or documented to send. */
export interface FakeHarness {
  version?: string;
  /** An old CLI that has no ACP: it prints its version and exits on anything else. */
  withoutAcp?: boolean;
  authMethods?: { id: string; name: string }[];
  defaultAuthMethodId?: string;
  signedOut?: boolean;
  resume?: boolean;
  options?: Select[];
  /** What a permission offers, in place of the usual three and one that stops asking. */
  approvals?: { optionId: string; kind: string; name: string }[];
  modes?: { currentModeId: string; availableModes: { id: string; name: string }[] };
  /** The method a turn asks to leave planning with, instead of a permission. */
  planRequest?: string;
  /** How a DROIDEX tool call is titled or named, from its server's alias and its tool. */
  ownTool?: (alias: string, tool: string) => Record<string, unknown>;
  /** Whether a permission for that call repeats it whole, instead of only pointing at it. */
  repeatsCall?: boolean;
  /** The hook every permission names as why it asks. */
  hookAsk?: string;
  /** Whether it does a 'say' turn again when told that a step was refused. */
  repeatsRefused?: boolean;
  /** What a 'say' turn sends of its calls, word for word. One with `asks` is a permission. */
  says?: (alias: string) => ({ asks?: true } & Record<string, unknown>)[];
  /** The chats it kept, one page after another. */
  saved?: Record<string, unknown>[][];
  /** What loading a chat sends before it answers. */
  replay?: { update: Record<string, unknown>; _meta?: Record<string, unknown> }[];
}

// The prompt's first word picks what a turn does; every message it gets is logged.
const SOURCE = `
const fs=require('node:fs'),path=require('node:path');
const log=(entry)=>fs.appendFileSync(path.join(__dirname,'log.jsonl'),JSON.stringify(entry)+'\\n');
if(process.argv.includes('--version')){console.log('Fake CLI '+profile.version+'.\\nRun update to check.');process.exit(0)}
log({method:'argv',params:process.argv.slice(2)});
log({method:'env',params:Object.keys(process.env)});
const {ACME_INSTRUCTIONS}=process.env;
if(ACME_INSTRUCTIONS)log({method:'instructions',params:ACME_INSTRUCTIONS});
if(profile.withoutAcp){console.error("error: unknown option");process.exit(1)}
const options=structuredClone(profile.options??[]);
let modes=structuredClone(profile.modes);
let mcpServers=[],held,next=1;
const pending=new Map();
const send=(value)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\\n');
const ask=(method,params)=>new Promise((done)=>{const id=next++;pending.set(id,done);send({id,method,params})});
const configOptions=()=>profile.options?options.map(({values,meta,...option})=>({type:'select',name:option.id,...option,options:values.map((value)=>({value,name:value,_meta:meta?.[value]}))})):undefined;
const OPTIONS=profile.approvals??[{optionId:'enable-always-approve',kind:'allow_once',name:'Yes, and stop asking'},...['allow_once','allow_always','reject_once'].map((kind)=>({optionId:kind,kind,name:kind}))];
const allowed=({optionId})=>OPTIONS.some((option)=>option.optionId===optionId&&option.kind==='allow_once');
async function turn(id,{sessionId,prompt}){
 const text=prompt.filter((block)=>!block.annotations).map((block)=>block.text??'').join('\\n');
 const word=text.trim().split(/\\s+/).at(-1);
 const update=(update)=>send({method:'session/update',params:{sessionId,update}});
 const permission=async(toolCall,options=OPTIONS)=>(await ask('session/request_permission',{sessionId,toolCall,options,...(profile.hookAsk?{_meta:{hookAsk:{hookName:profile.hookAsk}}}:{})})).outcome;
 update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'working'}});
 if(word==='hold'){held={id,sessionId};return}
 if(word==='unpin'){held={id,sessionId};options.find((option)=>option.id==='allow_all').currentValue='on';update({sessionUpdate:'config_option_update',configOptions:configOptions()});return}
 const call=word+'-'+id;
 if(word==='run'){
  update({sessionUpdate:'tool_call',toolCallId:call,title:'Print a word',kind:'execute',status:'pending',rawInput:{command:'echo hi',description:'Print a word'}});
  const outcome=await permission({toolCallId:call,title:'Print a word',kind:'execute',status:'pending',rawInput:{command:'echo hi'}});
  update({sessionUpdate:'tool_call_update',toolCallId:call,status:allowed(outcome)?'completed':'failed',rawOutput:allowed(outcome)?'hi':{message:'The user rejected this tool call.',code:'rejected'}});
 }
 if(word==='say'||profile.repeatsRefused&&word==='need.')for(const {asks,...said} of says(mcpServers[0]?.name)){
  const message={toolCallId:call,...said};
  if(asks)await permission(message);
  else update({sessionUpdate:message.title?'tool_call':'tool_call_update',...message});
 }
 if(word==='refine'){
  const _meta={'acme/tool':{name:'run_shell'}};
  update({sessionUpdate:'tool_call',toolCallId:call,title:'run_shell',kind:'other',status:'pending',rawInput:{command:'echo hi'},_meta});
  update({sessionUpdate:'tool_call_update',toolCallId:call,title:'Print a word',kind:'execute',_meta});
  update({sessionUpdate:'tool_call_update',toolCallId:call,status:'completed',rawOutput:'hi'});
 }
 if(word==='edit'||word==='remove'){
  const patch=word==='edit'?'*** Begin Patch\\n*** Add File: a.txt\\n+kiwi\\n*** End Patch\\n':'*** Begin Patch\\n*** Delete File: a.txt\\n*** End Patch\\n';
  update({sessionUpdate:'tool_call',toolCallId:call,title:'apply_patch',kind:'edit',status:'pending',rawInput:patch});
  const outcome=await permission({toolCallId:call,title:'Change file',kind:'edit',status:'pending',rawInput:{fileName:'/work/a.txt',diff:word==='edit'?'+++ b/work/a.txt':'deleted file mode 100644'}});
  update({sessionUpdate:'tool_call_update',toolCallId:call,status:allowed(outcome)?'completed':'failed',content:[{type:'diff',path:'/work/a.txt',oldText:'',newText:'kiwi\\n'}]});
 }
 if(word==='replace')for(const status of ['pending','completed'])update({sessionUpdate:status==='pending'?'tool_call':'tool_call_update',toolCallId:call,title:'Edit a.txt',kind:'edit',status,rawInput:{target:'a.txt'},...(status==='completed'?{content:[{type:'diff',path:'/work/a.txt',oldText:'one',newText:'two'}]}:{})});
 if(word==='own'){
  const own={toolCallId:call,kind:'other',status:'pending',rawInput:{title:'Next'}};
  const announced={...own,...ownTool(mcpServers[0].name,'session_start')};
  update({sessionUpdate:'tool_call',...announced});
  await permission(profile.repeatsCall?announced:{...own,title:'session_start'});
  update({sessionUpdate:'tool_call_update',toolCallId:call,status:'completed',rawOutput:'started'});
 }
 if(word==='leave-plan'&&profile.planRequest)await ask(profile.planRequest,{sessionId,toolCallId:call,planContent:'1. Do it'});
 else if(word==='leave-plan')await permission({toolCallId:call,title:'Exit plan mode',kind:'switch_mode',rawInput:{plan:'1. Do it'}},[{optionId:'autopilot',kind:'allow_once',name:'Approve and run without asking'},{optionId:'agent',kind:'allow_once',name:'Approve'},{optionId:'stay',kind:'reject_once',name:'Keep planning'}]);
 send({id,result:{stopReason:'end_turn',usage:{totalTokens:30,inputTokens:10,outputTokens:20}}});
}
const opened=()=>({configOptions:configOptions(),modes});
const answers={
 initialize:()=>({protocolVersion:1,agentInfo:{name:'Fake',version:profile.version},authMethods:profile.authMethods??[],_meta:profile.defaultAuthMethodId?{defaultAuthMethodId:profile.defaultAuthMethodId}:undefined,agentCapabilities:{loadSession:true,mcpCapabilities:{http:true,sse:true},promptCapabilities:{},sessionCapabilities:{close:{},...(profile.saved?{list:{}}:{}),...(profile.resume?{resume:{}}:{})}}}),
 authenticate:()=>profile.signedOut?undefined:{},
 'session/new':(params)=>{mcpServers=params.mcpServers;return profile.signedOut?undefined:{sessionId:'fake-'+process.pid,...opened()}},
 'session/list':({cursor})=>({sessions:profile.saved[+(cursor??0)],nextCursor:profile.saved[+(cursor??0)+1]?String(+(cursor??0)+1):undefined}),
 'session/load':({sessionId})=>{for(const said of profile.replay??[])send({method:'session/update',params:{sessionId,...said}});return opened()},
 'session/resume':opened,'session/close':()=>({}),
 'session/set_mode':({modeId})=>{modes={...modes,currentModeId:modeId};return {}},
 'session/set_config_option':({configId,value})=>{
  const option=options.find((candidate)=>candidate.id===configId);
  if(!option?.values.includes(value))return undefined;
  option.currentValue=value;return {configOptions:configOptions()}
 },
};
let buffer='';
process.stdin.setEncoding('utf8').on('data',(chunk)=>{
 const lines=(buffer+chunk).split('\\n');buffer=lines.pop();
 for(const line of lines){
  const {id,method,params,result}=JSON.parse(line);
  if(!method){log({method:'answer',params:result});pending.get(id)?.(result);continue}
  log({method,params});
  if(method==='session/prompt'){void turn(id,params);continue}
  if(method==='session/cancel'){if(held)send({id:held.id,result:{stopReason:'cancelled'}});held=undefined;continue}
  const answer=answers[method]?.(params);
  send(answer?{id,result:answer}:{id,error:profile.signedOut?{code:-32000,message:'Authentication required'}:{code:-32602,message:'Invalid params'}});
 }
});
`;

interface LoggedMessage {
  method: string;
  params?: Record<string, unknown>;
}

const folders: string[] = [];
after(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

/** Puts a fake CLI where the definition looks for it, and reads back what it was sent. */
export async function fakeHarness(
  t: TestContext,
  definition: HarnessDefinition,
  { ownTool, says = () => [], ...profile }: FakeHarness,
) {
  const cwd = await mkdtemp(join(tmpdir(), 'acp-harness-'));
  folders.push(cwd);
  const executable = join(cwd, 'fake.cjs');
  const name = ownTool ?? ((alias: string, tool: string) => ({ title: `${alias}-${tool}` }));
  await writeFile(
    executable,
    `#!/usr/bin/env node\nconst profile=${JSON.stringify({ version: '9.0.0', ...profile })};const ownTool=${name.toString()};const says=${says.toString()};${SOURCE}`,
    { mode: 0o755 },
  );
  const { pathEnv } = definition.cli;
  const previous = process.env[pathEnv];
  process.env[pathEnv] = executable;
  t.after(() => {
    if (previous === undefined) Reflect.deleteProperty(process.env, pathEnv);
    else process.env[pathEnv] = previous;
  });
  const sent = async (method: string) =>
    (await readFile(join(cwd, 'log.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as LoggedMessage)
      .filter((message) => message.method === method)
      .map(({ params }) => params);
  return { cwd, sent };
}

export function harnessInput(
  cwd: string,
  interactions: Partial<ProviderInteractions> = {},
): ProviderOpenInput & { appSessionId: string } {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off',
    interactionMode: 'auto',
    mcpServers: [],
    interactions: {
      isActive: () => true,
      cancelPending: () => undefined,
      requestApproval: () => Promise.resolve('cancel'),
      requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
      ...interactions,
    },
  };
}

export async function collect(stream: AsyncIterable<NormalizedEvent>): Promise<NormalizedEvent[]> {
  const events: NormalizedEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}
