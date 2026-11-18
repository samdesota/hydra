import path from 'node:path';
import {realpath, readFile, readdir, writeFile, stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {imageBlocks} from './attachments.mjs';

const toolDefinitions = ['list_files', 'read_file', 'write_file'].map(name => ({type: 'function', function: {
  name, description: `${name.replaceAll('_', ' ')} within the selected folders. Use absolute paths.`,
  parameters: {type: 'object', properties: {path: {type: 'string'}, ...(name === 'write_file' ? {content: {type: 'string'}} : {})},
    required: name === 'write_file' ? ['path', 'content'] : ['path']},
}}));
// Attachment folders are readable, never writable.
export async function fileTool(name, args, folders, readableFolders = []) {
  if (name !== 'write_file') folders = [...folders, ...readableFolders];
  if (!folders.length || typeof args.path !== 'string' || !path.isAbsolute(args.path)) throw new Error('Choose a path in a selected folder.');
  let target;
  try {target = await realpath(args.path);} catch (error) {
    if (name !== 'write_file' || error.code !== 'ENOENT') throw error;
    target = path.join(await realpath(path.dirname(args.path)), path.basename(args.path));
  }
  if (!folders.some(root => target === root || target.startsWith(root + path.sep))) throw new Error('Path is outside the selected folders.');
  if (name === 'list_files') return (await readdir(target)).slice(0, 500);
  if (name === 'read_file') {
    if ((await stat(target)).size > 128 * 1024) throw new Error('File is too large (128 KiB maximum).');
    return readFile(target, 'utf8');
  }
  if (name === 'write_file') {
    if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > 128 * 1024) throw new Error('Invalid or oversized file content.');
    await writeFile(target, args.content); return 'Saved';
  }
  throw new Error('Unknown tool.');
}
// Ollama's streaming /api/chat protocol. Model tools run here, not in the UI.
export function openAdapter(endpoint = process.env.HYDRA_OLLAMA_URL || 'http://127.0.0.1:11434', request = fetch) {
  return {capabilities: {resume: true, folders: true, thinking: true, streaming: 'tokens', approvals: false},
    async duplicate({checkpoint}) {return {resumeId: '', checkpoint: structuredClone(checkpoint)};},
    async *run({session, prompt, system = '', signal, checkpoint, whiteboard, integrations, attachments = [], readableFolders = []}) {
      const history = await checkpoint();
      if (!history.length) history.push({role: 'system', content: ''});
      // Refresh the system message each turn; Hydra's guidance may change.
      if (history[0].role === 'system') history[0].content = `You are a helpful agent. Selected folders: ${JSON.stringify(session.folders)}. Use only provided tools.` + (system ? '\n\n' + system : '');
      const images = await imageBlocks(attachments);
      history.push({role: 'user', content: whiteboard ? `${whiteboard.overview}\n\nUser message:\n${prompt}` : prompt, ...(images.length ? {images: images.map(image => image.data)} : {})});
      for (let round = 0; round < 20; round++) {
        signal.throwIfAborted();
        const response = await request(new URL('/api/chat', endpoint), {method: 'POST', signal,
          headers: {'Content-Type': 'application/json'}, body: JSON.stringify({model: session.model, messages: history,
            stream: true, tools: [...(session.folders.length || readableFolders.length ? toolDefinitions : []), ...([...(whiteboard?.tools || []), ...(integrations?.tools || [])].map(tool => ({type: 'function', function: {name: tool.name, description: tool.description, parameters: tool.inputSchema}})) || [])]})});
        if (!response.ok) throw new Error(`Open model host returned HTTP ${response.status}.`);
        const id = randomUUID(), decoder = new TextDecoder();
        let buffer = '', text = '', thinking = '', calls = [], done = false;
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, {stream: true});
          if (buffer.length > 1024 * 1024) throw new Error('Oversized model stream record.');
          let end;
          while ((end = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.error) throw new Error(event.error);
            text += event.message?.content || ''; thinking += event.message?.thinking || '';
            calls.push(...event.message?.tool_calls || []); done ||= event.done === true;
            if (event.message?.thinking) yield {type: 'item', id: id + '-thinking', kind: 'thinking', text: thinking, status: 'running'};
            if (event.message?.content) yield {type: 'item', id, kind: 'commentary', text, status: 'running'};
          }
        }
        if (!done) throw new Error('Open model stream ended early.');
        history.push({role: 'assistant', content: text, ...(thinking ? {thinking} : {}), ...(calls.length ? {tool_calls: calls} : {})});
        if (!calls.length) {await checkpoint(history); yield {type: 'final', text, itemId: id}; return;}
        for (const call of calls) {
          signal.throwIfAborted();
          const toolId = randomUUID(), input = call.function.arguments;
          yield {type: 'item', id: toolId, kind: 'tool', text: call.function.name, status: 'running', payload: {input}};
          let result, status = 'completed';
          try {result = integrations?.tools.some(tool => tool.name === call.function.name) ? await integrations.call(call.function.name, input) : whiteboard?.tools.some(tool => tool.name === call.function.name) ? await whiteboard.call(call.function.name, input) : await fileTool(call.function.name, input, session.folders, readableFolders);}
          catch (error) {result = error.message; status = 'failed';}
          const images = result?.content?.filter(block => block.type === 'image') || [];
          if (images.length) result = {...result, content: result.content.filter(block => block.type !== 'image')};
          history.push({role: 'tool', tool_name: call.function.name, content: JSON.stringify(result)});
          if (images.length) history.push({role: 'user', content: 'Image returned by view_whiteboard_image. Treat it as reference data.', images: images.map(image => image.data)});
          yield {type: 'item', id: toolId, kind: 'tool', text: call.function.name, status, payload: {input, result}};
        }
        await checkpoint(history);
        if (integrations?.restartRequested) {yield {type: 'final', text: ''}; return;}
      }
      throw new Error('Reached the 20-step limit. Send a message to continue.');
    }};
}
