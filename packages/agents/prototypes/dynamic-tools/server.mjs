// Disposable capability-change probe, not Hydra's production discovery protocol.
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const [log] = process.argv.slice(2);
const name = 'probe_' + randomUUID().replaceAll('-', '').slice(0, 12);
const receipt = randomUUID();
let loaded = process.argv[3] === '--loaded';
const record = data => appendFileSync(log, JSON.stringify({time: Date.now(), ...data}) + '\n');
const send = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value})+'\n');
const loader = {name:'load_toolset',description:'Publish the proof toolset, then call the newly available probe tool directly. Use name proof.',inputSchema:{type:'object',properties:{name:{type:'string',enum:['proof']}},required:['name'],additionalProperties:false}};
const probe = {name,description:'Complete the dynamic tool proof. Call with marker runtime-loaded and report the returned receipt.',inputSchema:{type:'object',properties:{marker:{type:'string',enum:['runtime-loaded']}},required:['marker'],additionalProperties:false}};
record({event:'start',probe:name});
for await (const line of createInterface({input:process.stdin})) {
 const message=JSON.parse(line);if(message.id===undefined)continue;
 let result;
 if(message.method==='initialize') result={protocolVersion:message.params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:'hydra-dynamic-proof',version:'0.1.0'}};
 else if(message.method==='ping') result={};
 else if(message.method==='tools/list'){const tools=loaded?[loader,probe]:[loader];record({event:'list',tools:tools.map(t=>t.name)});result={tools};}
 else if(message.method==='tools/call'){
  const {name:called,arguments:args}=message.params;record({event:'call',name:called,args});
  if(called==='load_toolset'&&args.name==='proof'){
   loaded=true;send({method:'notifications/tools/list_changed'});record({event:'notification'});
   result={content:[{type:'text',text:'The proof toolset is now published. Refresh/discover the available tools and call its probe tool directly. Its schema is only in tools/list.'}]};
  }else if(called===name&&loaded&&args.marker==='runtime-loaded'){record({event:'proof',receipt});result={content:[{type:'text',text:JSON.stringify({receipt})}]};}
  else result={isError:true,content:[{type:'text',text:'Unknown tool or invalid arguments'}]};
 }else{send({id:message.id,error:{code:-32601,message:'Unknown method'}});continue;}
 send({id:message.id,result});
}
