export function fakeAcpCliSource(
  options: { startReasoning?: boolean; agentVersion?: string } = {},
): string {
  const initialModel = options.startReasoning ? 'reasoningModel' : "'opencode/big-pickle'";
  const initialEffort = options.startReasoning ? "'high'" : 'null';
  const agentVersion = options.agentVersion ?? '1.18.30';
  return `#!/usr/bin/env node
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
const requestLog=process.env['ACP_TEST_REQUEST_LOG'];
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
 {value:'opencode/big-pickle',name:'Acp/Big Pickle'},
 {value:'openai/gpt-6.1-sol',name:'OpenAI/GPT-6.1 Sol'},
];
const effortValues=['low','medium','high','xhigh','max'];
const reasoningModel='openai/gpt-6.1-sol';
const configFor=(state)=>{
 const model={id:'model',name:'Model',category:'model',type:'select',currentValue:state.model,options:models};
 if(grok()||fs.existsSync(path.join(process.cwd(),'no-mode-option')))return state.effort?[model,{id:'effort',name:'Effort',category:'thought_level',type:'select',currentValue:state.effort,options:effortValues.map((value)=>({value,name:value}))}]:[model];
 const customOnly=fs.existsSync(path.join(process.cwd(),'custom-mode-only'));
 const mode={id:'mode',name:'Session Mode',category:'mode',type:'select',currentValue:state.mode,options:customOnly?[
  {value:'custom',name:'custom',description:'Custom agent'},
 ]:copilot()?[
  {value:copilotAgentMode,name:'Agent'},
  {value:copilotPlanMode,name:'Plan'},
 ]:[
  {value:'build',name:'build',description:'The default agent. Executes tools based on configured permissions.'},
  {value:'plan',name:'plan',description:'Plan mode. Disallows all edit tools.'},
 ]};
 if(!state.effort)return [model,mode];
 const effort={id:'effort',name:'Effort',description:'Available effort levels for this model',category:'thought_level',type:'select',currentValue:state.effort,options:effortValues.map((value)=>({value,name:value[0].toUpperCase()+value.slice(1)}))};
 return [model,effort,mode];
};
const legacy=()=>fs.existsSync(path.join(process.cwd(),'legacy-acp'));
const mixedLegacy=()=>Boolean(process.env['CURSOR_AGENT_PATH']);
const grok=()=>Boolean(process.env['GROK_PATH']);
const copilot=()=>Boolean(process.env['COPILOT_PATH']);
const pi=()=>Boolean(process.env['PI_ACP_PATH']);
const copilotAgentMode='https://agentclientprotocol.com/protocol/session-modes#agent';
const copilotPlanMode='https://agentclientprotocol.com/protocol/session-modes#plan';
const extensionEffort=(value)=>({id:'reasoning',name:'Reasoning',category:'thought_level',type:'select',currentValue:value,options:effortValues.map((effort)=>({value:effort,name:effort}))});
const extensionCatalog=()=>({models:models.map((option)=>({value:option.value,name:option.name,configOptions:option.value===reasoningModel?[extensionEffort('high')]:[]}))});
const replacementModel=(state)=>({id:'model',name:'Model',category:'model',type:'select',currentValue:state.model,options:models});
const replacement=()=>fs.existsSync(path.join(process.cwd(),'replace-legacy-model'));
const configWrite=(state)=>mixedLegacy()?[
 ...(replacement()?[replacementModel(state)]:[]),
 extensionEffort(state.effort??'high'),
]:configFor(state);
const sessionConfig=(sessionId,state)=>{
 if(mixedLegacy())return {
  sessionId,
  configOptions:[extensionEffort('high')],
  models:{currentModelId:state.model,availableModels:models.map((option)=>({modelId:option.value,name:option.name}))},
  modes:{currentModeId:'agent',availableModes:[{id:'agent',name:'Agent'},{id:'plan',name:'Plan'}]},
 };
 if(!legacy())return {sessionId,configOptions:configFor(state)};
 return {
  sessionId,
  models:{currentModelId:state.model,availableModels:models.map((option)=>({modelId:option.value,name:option.name}))},
  modes:{currentModeId:state.mode==='build'?'default':state.mode,availableModes:[{id:'default',name:'Default'},{id:'plan',name:'Plan'}]},
 };
};
const newState=()=>({model:${initialModel},effort:copilot()?'low':${initialEffort},mode:fs.existsSync(path.join(process.cwd(),'custom-mode-only'))?'custom':copilot()?copilotAgentMode:'build'});
const update=(sessionId,update)=>notify('session/update',{sessionId,update});
const cancelPrompt=(sessionId)=>{
 const held=heldPrompts.get(sessionId);
 if(held!==undefined){heldPrompts.delete(sessionId);respond(held,{stopReason:'cancelled'});}
};
function permissionKind(text){
 if(text.includes('approve-exec'))return 'execute';
 if(text.includes('approve-edit'))return 'edit';
 if(text.includes('approve-switch'))return 'switch_mode';
 if(text.includes('approve-other'))return 'other';
 return undefined;
}
async function prompt(id,params){
 const sessionId=params.sessionId;
 update(sessionId,{sessionUpdate:'available_commands_update',availableCommands:[{name:'review',description:'Review code'},{name:'always-approve',description:'Toggle always-approve mode'},{name:'allow-all',description:'Toggle allow-all mode'},{name:'permissions',description:'Edit permissions'},{name:'reset-allowed-tools',description:'Reset approvals'},{name:'autopilot',description:'Toggle autopilot mode'}]});
 const text=params.prompt.flatMap((block)=>block.type==='text'?[block.text]:[]).join('\\n');
 const kind=permissionKind(text);
 heldPrompts.set(sessionId,id);
 if(text.includes('hold-turn')){update(sessionId,{sessionUpdate:'agent_thought_chunk',messageId:'held-thought',content:{type:'text',text:'working'}});return;}
 if(kind)await request('session/request_permission',{sessionId,toolCall:{toolCallId:'perm-tool',title:kind==='execute'?'Run tests':'Change files',kind,status:'pending',rawInput:{command:'npm test'}},options:[{optionId:'once',kind:'allow_once',name:'Allow once'},{optionId:'always',kind:'allow_always',name:'Always allow'},{optionId:'reject',kind:'reject_once',name:'Reject'}]});
 if(text.includes('ask-me'))await request('elicitation/create',{mode:'form',sessionId,message:'Choose a value',requestedSchema:{type:'object',properties:{choice:{type:'string',title:'Pick one',enum:['one','two']}},required:['choice']}});
 if(heldPrompts.get(sessionId)!==id)return;
 heldPrompts.delete(sessionId);
 update(sessionId,{sessionUpdate:'agent_thought_chunk',messageId:'thought-1',content:{type:'text',text:'thinking'}});
 update(sessionId,{sessionUpdate:'agent_message_chunk',messageId:'message-1',content:{type:'text',text:'answer'}});
 update(sessionId,{sessionUpdate:'tool_call',toolCallId:'tool-1',title:'Read file',status:'in_progress',rawInput:{path:'a.txt'}});
 update(sessionId,{sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed',content:[{type:'content',content:{type:'text',text:'file text'}}]});
 if(!text.includes('no-usage-update'))update(sessionId,{sessionUpdate:'usage_update',used:100,size:200});
 update(sessionId,{sessionUpdate:'session_info_update',title:'Acp generated title'});
 respond(id,{stopReason:'end_turn',usage:{totalTokens:30,inputTokens:10,outputTokens:15,thoughtTokens:5}});
}
function setConfig(id,params){
 const state=sessions.get(params.sessionId);
 if(!state){fail(id,-32002,'Resource not found',{sessionId:params.sessionId});return}
 if(params.configId==='model'&&models.some((option)=>option.value===params.value)){
  state.model=params.value;
  state.effort=params.value===reasoningModel?(state.effort??'low'):null;
  if(params.value===reasoningModel)update(params.sessionId,{sessionUpdate:'session_info_update',title:'Acp refined title'});
  respond(id,{configOptions:configWrite(state)});
  return;
 }
 if((params.configId==='effort'||params.configId==='reasoning')&&state.effort&&effortValues.includes(params.value)&&!fs.existsSync(path.join(process.cwd(),'reject-effort'))){
  state.effort=params.value;
  respond(id,{configOptions:configWrite(state)});
  return;
 }
 if(params.configId==='mode'&&['build','default','plan',copilotAgentMode,copilotPlanMode].includes(params.value)){
  state.mode=params.value;
  respond(id,{configOptions:configWrite(state)});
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
  if(message.method==='initialize')respond(id,{protocolVersion:1,agentCapabilities:{loadSession:true,mcpCapabilities:pi()?{http:false,sse:false}:{http:true,sse:true},promptCapabilities:{embeddedContext:true,image:true},sessionCapabilities:{close:{},fork:{},list:{},resume:{}}},authMethods:grok()?[{id:'cached_token',name:'Cached token'}]:process.env['CURSOR_AGENT_PATH']?[{id:'cursor_login',name:'Cursor Login'}]:[{id:'opencode-login',name:'Login with opencode',description:'Run \\\`opencode auth login\\\` in the terminal'}],agentInfo:{name:'Acp',version:'${agentVersion}'},_meta:grok()?{defaultAuthMethodId:'cached_token'}:undefined});
  else if(message.method==='authenticate')respond(id,grok()?{_meta:{email:'grok@example.com'}}:{});
  else if(message.method==='session/new'){
   if(process.env['ACP_FAKE_AUTH_REQUIRED'])fail(id,-32000,'Authentication required');
   else{const sessionId='session-'+process.pid+'-'+nextSession++;sessions.set(sessionId,newState());respond(id,sessionConfig(sessionId,sessions.get(sessionId)));}
  }
  else if(message.method==='session/resume'||message.method==='session/load'){
   const state=newState();sessions.set(message.params.sessionId,state);
   if(fs.existsSync(path.join(process.cwd(),'resume-notify-config'))){
    update(message.params.sessionId,{sessionUpdate:'config_option_update',configOptions:configFor(state)});
    respond(id,{sessionId:message.params.sessionId});
   }else respond(id,sessionConfig(message.params.sessionId,state));
  }
  else if(message.method==='session/fork')respond(id,{sessionId:'fork-1'});
  else if(message.method==='session/cancel')cancelPrompt(message.params.sessionId);
  else if(message.method==='session/close'){cancelPrompt(message.params.sessionId);respond(id,{});}
  else if(message.method==='session/set_model'){const state=sessions.get(message.params.sessionId);if(!state)fail(id,-32002,'Resource not found',{sessionId:message.params.sessionId});else{state.model=message.params.modelId;if(mixedLegacy())state.effort=message.params.modelId===reasoningModel?(state.effort??'low'):null;if(mixedLegacy()&&fs.existsSync(path.join(process.cwd(),'replace-legacy-model')))update(message.params.sessionId,{sessionUpdate:'config_option_update',configOptions:[replacementModel(state),extensionEffort(state.effort??'high')]});respond(id,{});}}
  else if(message.method==='session/set_mode'){const state=sessions.get(message.params.sessionId);if(!state)fail(id,-32002,'Resource not found',{sessionId:message.params.sessionId});else{state.mode=message.params.modeId;respond(id,{});}}
  else if(message.method==='session/set_config_option')setConfig(id,message.params);
  else if(message.method==='cursor/list_available_models')respond(id,extensionCatalog());
  else if(message.method==='session/prompt')void prompt(id,message.params);
  else fail(id,-32601,'"Method not found": '+message.method,{method:message.method});
 }
});
process.on('SIGTERM',()=>process.exit(0));
`;
}

export const fakeAcpCli = fakeAcpCliSource();
