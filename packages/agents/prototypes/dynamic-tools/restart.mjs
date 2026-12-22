import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {codexTransport} from '../../adapters/codex-transport.mjs';
const provider = process.argv[2];
assert.ok(['codex', 'claude'].includes(provider), 'Usage: node restart.mjs codex|claude');
const out = path.resolve(process.env.PROBE_OUTPUT || `.logs/tool-restart-${provider}-${Date.now()}`);
const cwd = path.join(out, 'workspace'); await mkdir(cwd, {recursive: true});
const log = path.join(out, 'mcp.jsonl');
const server = fileURLToPath(new URL('./restart-server.mjs', import.meta.url));
const memory = randomUUID();
const record = value => appendFileSync(path.join(out, 'runtime.jsonl'), JSON.stringify(value) + '\n');
const initial = `Test toolset loading across a runtime restart. Remember this memory token: ${memory}. Call load_toolset with name proof, then end this turn as the tool requests. After the host resumes this conversation, discover the new probe and call it with the original memory token, then report its receipt. Use native tool discovery/orchestration (including functions.exec, ALL_TOOLS, tools.* if provided); do not use shell, filesystem, HTTP or external execution workarounds.`;
// This continuation deliberately omits both the memory token and new tool name.
const continuation = 'The host has restarted the runtime with the requested toolset. Continue the original task using the conversation history. Do not load the same toolset again.';
const lifetime = new AbortController();
const timer = setTimeout(() => lifetime.abort(new Error('Restart probe timed out after 180 seconds')), 180000);
let sessionId, version, error;
const phases = [];
try {
  for (const phase of ['initial', 'resumed']) {
    const phaseProbe = 'probe_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const prompt = phase === 'initial' ? initial : continuation;
    let final = '', resumedId;
    record({event: 'runtime-start', phase});
    if (provider === 'codex') {
      // A fresh app-server process for EACH phase, not merely another turn.
      const client = await codexTransport({signal: lifetime.signal, config: {
        project_doc_max_bytes: 0, web_search: 'disabled', model_reasoning_effort: 'low',
        'mcp_servers.restart_proof.command': process.execPath,
        'mcp_servers.restart_proof.args': [server, log, phase, memory, phaseProbe],
        'mcp_servers.restart_proof.required': true,
        'mcp_servers.restart_proof.tools.load_toolset.approval_mode': 'approve',
        [`mcp_servers.restart_proof.tools.${phaseProbe}.approval_mode`]: 'approve',
      }});
      try {
        const init = await client.request('initialize', {clientInfo: {name: 'hydra_restart_probe', version: '0.1.0'}, capabilities: {experimentalApi: true}});
        version = init.userAgent; client.notify('initialized');
        const configured = (await client.request('config/read', {cwd, includeLayers: false})).config;
        const isolated = Object.fromEntries(Object.keys(configured.mcp_servers || {}).filter(name => name !== 'restart_proof').map(name => [`mcp_servers.${name}.enabled`, false]));
        const options = {cwd, approvalPolicy: 'never', sandbox: 'read-only', config: {...isolated, 'features.shell_tool': false}, ...(process.env.PROBE_CODEX_MODEL ? {model: process.env.PROBE_CODEX_MODEL} : {})};
        const result = await client.request(sessionId ? 'thread/resume' : 'thread/start', {...options, ...(sessionId ? {threadId: sessionId} : {baseInstructions: 'You are a tool-loading test agent. Discover and use the restart_proof MCP tools. Follow the user task.'})});
        resumedId = result.thread.id; sessionId ||= resumedId;
        const {turn} = await client.request('turn/start', {threadId: sessionId, input: [{type: 'text', text: prompt}]});
        for await (const message of client.messages()) {
          record({phase, ...message});
          if (message.id !== undefined) throw new Error('Unexpected approval/request: ' + message.method);
          if (message.method === 'item/completed' && message.params.item.type === 'agentMessage') final = message.params.item.text;
          if (message.method === 'turn/completed' && message.params.turn.id === turn.id) {
            if (message.params.turn.status !== 'completed') throw new Error(JSON.stringify(message.params.turn.error));
            break;
          }
        }
      } finally {client.close();}
    } else {
      const {query} = await import('@anthropic-ai/claude-agent-sdk');
      version = JSON.parse(await readFile(new URL('../../../../node_modules/@anthropic-ai/claude-agent-sdk/package.json', import.meta.url), 'utf8')).version;
      // Each query creates a fresh CLI process. Persist and resume its session ID.
      const stream = query({prompt, options: {
        cwd, abortController: lifetime, settingSources: [], persistSession: true,
        ...(sessionId ? {resume: sessionId} : {}), tools: [], maxTurns: 6,
        ...(process.env.PROBE_CLAUDE_MODEL ? {model: process.env.PROBE_CLAUDE_MODEL} : {}),
        mcpServers: {restart_proof: {command: process.execPath, args: [server, log, phase, memory, phaseProbe]}},
        allowedTools: ['mcp__restart_proof__*'],
        canUseTool: async (name, input) => name.startsWith('mcp__restart_proof__') ? {behavior: 'allow', updatedInput: input} : {behavior: 'deny', message: 'Only proof tools are permitted.'},
        systemPrompt: 'You are a tool-loading test agent. Use only the restart_proof MCP tools. Follow the user task.',
      }});
      try {
        for await (const message of stream) {
          record({phase, ...message});
          if (message.session_id) {resumedId = message.session_id; sessionId ||= resumedId;}
          if (message.type === 'result') {
            if (message.is_error) throw new Error(JSON.stringify(message.errors));
            final = message.result || '';
          }
        }
      } finally {stream.close();}
    }
    phases.push({phase, sessionId: resumedId, final});
    assert.equal(resumedId, sessionId, 'Must resume the same conversation');
    const trace = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    if (phase === 'initial') assert.ok(trace.some(event => event.event === 'call' && event.name === 'load_toolset'), 'The agent must request loading');
    record({event: 'runtime-closed', phase});
  }
} catch (cause) {error = cause.message;} finally {clearTimeout(timer);}
const trace = await readFile(log, 'utf8').then(text => text.trim().split('\n').map(JSON.parse)).catch(() => []);
const first = trace.find(event => event.event === 'list' && event.phase === 'initial');
const second = trace.find(event => event.event === 'list' && event.phase === 'resumed');
const proof = trace.find(event => event.event === 'proof');
const distinctProcesses = first && second && first.pid !== second.pid;
const passed = !error && phases.length === 2 && distinctProcesses && first.tools.length === 1 && second.tools.length === 2 && !!proof && phases[1].final.includes(proof.receipt);
const result = {provider, version, mode: 'restart-resume', passed: !!passed, error, sameSession: phases.length === 2 && phases[0].sessionId === phases[1].sessionId, distinctMcpProcesses: !!distinctProcesses, memoryPreserved: !!proof, phases, lists: trace.filter(event => event.event === 'list'), calls: trace.filter(event => event.event === 'call'), receipt: proof?.receipt, artifacts: out};
await writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2)); if (!passed) process.exitCode = 1;
