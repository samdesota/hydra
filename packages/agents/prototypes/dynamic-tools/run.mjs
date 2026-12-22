import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {codexTransport} from '../../adapters/codex-transport.mjs';
const provider=process.argv[2];
const mode=process.argv[3] || 'notification';
if ((provider==='codex'&&mode==='sdk-add')||(provider==='claude'&&mode==='native-deferred')) throw new Error('Mode unsupported by provider');
if (!['notification','sdk-add','native-deferred'].includes(mode)) throw new Error('Unknown mode');
if(!['codex','claude'].includes(provider))throw new Error('Usage: node run.mjs codex|claude');
const out=path.resolve(process.env.PROBE_OUTPUT || `.logs/dynamic-tools-${provider}-${mode}-${Date.now()}`);
const cwd=path.join(out,'workspace');await mkdir(cwd,{recursive:true});
const server=fileURLToPath(new URL('./server.mjs',import.meta.url));
const log=path.join(out,'mcp.jsonl');
const nativeName='probe_'+randomUUID().replaceAll('-','').slice(0,12), nativeReceipt=randomUUID();
let nativeLoaded=false;
const nativeLog=value=>appendFileSync(log,JSON.stringify({time:Date.now(),...value})+'\n');
const events=path.join(out,'runtime.jsonl');
const record=data=>appendFileSync(events,JSON.stringify(data)+'\n');
const prompt='Test runtime tool loading. Call load_toolset with name proof, then discover and directly call the newly published probe tool according to its schema. Report its receipt. Use native tool discovery or the runtime tool orchestrator (functions.exec, ALL_TOOLS, and tools.*) if that is how this runtime exposes tools. Do not use shell commands, filesystem reads, HTTP requests, or external code execution to bypass tool registration. If the new tool is unavailable, say so and stop.';
const abort=new AbortController();const timeout=setTimeout(()=>abort.abort(new Error('Prototype timed out after 120 seconds')),120000);
let error,final='',version;
try{
 if(provider==='codex'){
  const client=await codexTransport({signal:abort.signal,config:{project_doc_max_bytes:0,web_search:'disabled','mcp_servers.proof.command':process.execPath,'mcp_servers.proof.args':[server,log],'mcp_servers.proof.required':true,'mcp_servers.proof.tools.load_toolset.approval_mode':'approve','model_reasoning_effort':'low'}});
  try{
   const init=await client.request('initialize',{clientInfo:{name:'hydra_tool_probe',version:'0.1.0'},capabilities:{experimentalApi:true}});version=init.userAgent;client.notify('initialized');
   const configured=(await client.request('config/read',{cwd,includeLayers:false})).config;
   const isolated=Object.fromEntries(Object.keys(configured.mcp_servers||{}).filter(name=>name!=='proof').map(name=>[`mcp_servers.${name}.enabled`,false]));
   const nativeTools=[{type:'function',name:'load_toolset',description:'Load the proof toolset before discovering and calling its probe.',inputSchema:{type:'object',properties:{name:{type:'string',enum:['proof']}},required:['name'],additionalProperties:false}},{type:'namespace',name:'proof_pack',description:'Proof toolset. Discover its probe after load_toolset.',tools:[{type:'function',name:nativeName,deferLoading:true,description:'Return the proof receipt. Use marker runtime-loaded.',inputSchema:{type:'object',properties:{marker:{type:'string',enum:['runtime-loaded']}},required:['marker'],additionalProperties:false}}]}];
   if(mode==='native-deferred')nativeLog({event:'registered',eager:['load_toolset'],deferred:[nativeName]});
   const {thread}=await client.request('thread/start',{experimentalRawEvents:true,...(mode==='native-deferred'?{dynamicTools:nativeTools}:{}),config:{...isolated,...(mode==='native-deferred'?{'mcp_servers.proof.enabled':false}:{}),'features.shell_tool':false},baseInstructions:'You are a tool discovery test agent. Use tool search to discover the proof MCP tools when needed. Follow the user task.',cwd,approvalPolicy:'never',sandbox:'read-only',ephemeral:true,...(process.env.PROBE_CODEX_MODEL?{model:process.env.PROBE_CODEX_MODEL}:{})});
   await client.request('turn/start',{threadId:thread.id,input:[{type:'text',text:prompt}]});
   for await(const message of client.messages()){
    record(message);
    if(message.id!==undefined){
     if(mode!=='native-deferred'||message.method!=='item/tool/call')throw new Error('Unexpected approval/request: '+message.method);
     const {tool,arguments:args}=message.params;nativeLog({event:'call',name:tool,args});
     if(tool==='load_toolset'){nativeLoaded=true;client.respond(message.id,{success:true,contentItems:[{type:'inputText',text:'Toolset proof_pack is loaded. Discover its deferred probe and call it directly.'}]});}
     else if(tool===nativeName&&nativeLoaded&&args.marker==='runtime-loaded'){nativeLog({event:'proof',receipt:nativeReceipt});client.respond(message.id,{success:true,contentItems:[{type:'inputText',text:JSON.stringify({receipt:nativeReceipt})}]});}
     else throw new Error('Invalid native tool call');
    }
    if(message.method==='item/completed'&&message.params.item.type==='agentMessage')final=message.params.item.text;
    if(message.method==='turn/completed'){if(message.params.turn.status!=='completed')throw new Error(JSON.stringify(message.params.turn.error));break;}
   }
  }finally{client.close();}
 }else{
  const {query}=await import('@anthropic-ai/claude-agent-sdk');
  version=JSON.parse(await readFile(new URL('../../../../node_modules/@anthropic-ai/claude-agent-sdk/package.json',import.meta.url),'utf8')).version;
  const stream=query({prompt,options:{cwd,abortController:abort,settingSources:[],persistSession:false,tools:[],maxTurns:8,...(process.env.PROBE_CLAUDE_MODEL?{model:process.env.PROBE_CLAUDE_MODEL}:{}),...(mode==='sdk-add'?{hooks:{PostToolUse:[{matcher:'mcp__proof__load_toolset',hooks:[async()=>{const added=await stream.setMcpServers({proof:{command:process.execPath,args:[server,log]},proof_pack:{command:process.execPath,args:[server,log,'--loaded']}});record({event:'sdk-add',result:added});return {hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:'The host has connected the proof_pack toolset. Call its newly available probe directly.'}};}]}]}}:{}),mcpServers:{proof:{command:process.execPath,args:[server,log]}},allowedTools:['mcp__proof__*','mcp__proof_pack__*'],canUseTool:async(name,input)=>(name.startsWith('mcp__proof__')||name.startsWith('mcp__proof_pack__'))?{behavior:'allow',updatedInput:input}:{behavior:'deny',message:'Only proof tools are permitted.'},systemPrompt:'You are testing runtime tool discovery. Use only the proof MCP server. Never use filesystem or shell tools.'}});
  try{for await(const message of stream){record(message);if(message.type==='result'){final=message.result||'';if(message.is_error)throw new Error(JSON.stringify(message.errors));}}}finally{stream.close();}
 }
}catch(cause){error=cause.message;}finally{clearTimeout(timeout);}
const trace=await readFile(log,'utf8').then(text=>text.trim().split('\n').map(JSON.parse)).catch(()=>[]);
const first=trace.find(e=>e.event==='list');const proof=trace.find(e=>e.event==='proof');
const registered=trace.find(e=>e.event==='registered');
const initialCorrect=mode==='native-deferred'?!!registered:!!first&&first.tools.length===1&&first.tools[0]==='load_toolset';
const calls=trace.filter(e=>e.event==='call');
const refreshed=trace.some(e=>e.event==='list'&&e.tools.some(name=>name.startsWith('probe_')));
const passed=initialCorrect&&calls[0]?.name==='load_toolset'&&!!proof&&final.includes(proof.receipt)&&!error&&(mode==='native-deferred'||refreshed);
const result={provider,mode,version,passed,scope:mode==='native-deferred'?'pre-registered deferred tool invocation':'mid-turn registration and invocation',error,final,initialAdvertisedTools:first?.tools,registered,lists:trace.filter(e=>e.event==='list').map(e=>e.tools),calls:trace.filter(e=>e.event==='call').map(e=>e.name),receipt:proof?.receipt,artifacts:out};
await writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));if(!passed)process.exitCode=1;
