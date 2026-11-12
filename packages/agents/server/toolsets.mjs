import {z} from 'zod';
import {integrationToolContext} from '../../integrations/src/registry.ts';

const input = z.object({name: z.string().min(1)}).strict();
const saved = z.array(z.string()).max(128);
const guideSchema = z.array(z.object({title: z.string().min(1), source: z.string().min(1), content: z.string().min(1).max(256000)})).max(16);
const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
const handoff = 'Toolset selected. End this provider turn now without further actions. Hydra will restart and resume this same conversation automatically with the new tools. Do not ask the user to continue.';

// Loading changes the next runtime's fixed catalog, never a live MCP tool list.
// Selections persist separately from provider checkpoints; execution authority
// still belongs to the current turn's integration contexts and AbortSignal.
export async function sessionToolsets(contexts, {checkpoint, signal}) {
  const catalog = new Map();
  for (const context of contexts) if (context.toolset) {
    const {name} = context.toolset;
    if (!/^[a-z][a-z0-9_-]*$/.test(name) || catalog.has(name)) throw new Error('Invalid or duplicate toolset: ' + name);
    catalog.set(name, context);
  }
  // Reject collisions before the agent requests a set, including hidden tools.
  integrationToolContext([...contexts, {tools: [{name: 'load_toolset', description: '', inputSchema: {}}], call: async () => {}}]);
  const loaded = new Set(saved.parse(await checkpoint()).filter(name => catalog.has(name)));
  const guides = new Map();
  async function loadGuides(name) {
    if (!guides.has(name)) {
      const value = guideSchema.parse(await catalog.get(name).toolset.guides?.() || []);
      if (value.reduce((size, guide) => size + guide.content.length, 0) > 512000) throw new Error('Toolset guides exceed the context limit');
      guides.set(name, value);
    }
    signal.throwIfAborted();
  }
  for (const name of loaded) await loadGuides(name);
  let pending = false, tail = Promise.resolve();
  return {
    get pending() {return pending || contexts.some(context => (!context.toolset || loaded.has(context.toolset.name)) && context.restartRequested);},
    get maxHandoffs() {return catalog.size + 16;},
    async workspaceFolders() {
      return (await Promise.all(contexts.filter(context => !context.toolset || loaded.has(context.toolset.name)).map(context => context.workspaceFolders?.() || []))).flat();
    },
    get overview() {
      if (!catalog.size) return '';
      return 'Available toolsets (load with load_toolset({name})): ' + [...catalog.values()].map(context => `${context.toolset.name}: ${context.toolset.description}`).join('; ')
        + '\nLoaded toolsets: ' + ([...loaded].join(', ') || 'none')
        + '\n' + [...loaded].map(name => catalog.get(name).toolset.instructions).filter(Boolean).join('\n')
        + [...loaded].flatMap(name => guides.get(name).map(guide => `\n\n# ${guide.title}\nSource: ${guide.source}\nCurrent runtime guide; supersedes earlier versions in this conversation.\n\n${guide.content}`)).join('');
    },
    context() {
      pending = false;
      for (const context of contexts) context.acknowledgeWorkspace?.();
      const active = contexts.filter(context => !context.toolset || loaded.has(context.toolset.name));
      if (!catalog.size) return active.length ? integrationToolContext(active) : undefined;
      const loader = {tools: [{name: 'load_toolset', description: 'Load a named toolset from the available catalog. Hydra resumes the same conversation with its tools. After a new load, end this turn without further actions; continuation is automatic.', inputSchema: z.toJSONSchema(input)}],
        call(name, value) {
          const operation = tail.then(async () => {
            signal.throwIfAborted();
            const {name: selected} = input.parse(value);
            if (!catalog.has(selected)) throw new Error('Unknown toolset: ' + selected);
            if (loaded.has(selected)) return reply({loaded: selected, alreadyLoaded: true, instructions: pending ? handoff : 'Use the loaded tools directly.'});
            await loadGuides(selected);
            const next = [...loaded, selected];
            await checkpoint(next); signal.throwIfAborted();
            loaded.add(selected); pending = true;
            return reply({loaded: selected, restartRequired: true, instructions: handoff});
          });
          tail = operation.catch(() => {}); return operation;
        }};
      const snapshot = integrationToolContext([loader, ...active]);
      return {...snapshot, get restartRequested() {return pending || active.some(context => context.restartRequested);}, async call(name, value) {
        signal.throwIfAborted();
        if ((pending || active.some(context => context.restartRequested)) && name !== 'load_toolset') throw new Error(handoff);
        return snapshot.call(name, value);
      }};
    },
  };
}
