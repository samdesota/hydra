import type {JSX} from 'solid-js';
import type {IntegrationCardRenderer} from '../../integrations/src/ui';
import {Show, createMemo} from 'solid-js';
import {bundledIntegrations, matchIntegrationTab, validateIntegrationCard} from '../../integrations/src/bundled';
import {Library, Reader} from '../../epub/src/views';
import {configureHighlightSync} from '../../epub/src/highlight-sync';
import {epubManifest, passageSchema, passageContent, type Passage} from '../../epub/src/model';
type UI = {tab: (route: string) => JSX.Element; card?: IntegrationCardRenderer};
export function createIntegrationViews(options: {open: (url: string, title: string, matches?: (tabUrl: string) => boolean) => void; replace: (url: string, title: string) => void; boards: () => {id: string; title: string}[]; place: (passage: Passage, boardId: string) => Promise<void>;
  agentRequest: <T>(path: string, body?: unknown) => Promise<T>; whiteboard: (id: string) => JSX.Element; agent: (id: string) => JSX.Element}) {
  configureHighlightSync(options.agentRequest);
  // Each entry supplies its own components; the shell and whiteboard only
  // dispatch through these interfaces. Registration is bundled for now.
  const views = new Map<string, UI>([
    ['hydra.whiteboard', {tab: options.whiteboard}], ['hydra.agent', {tab: options.agent}],
    [epubManifest.id, {tab: route => route.startsWith('library') ? <Library section={route === 'library/highlights' ? 'highlights' : 'books'} open={options.open} replace={options.replace} agentRequest={options.agentRequest}/> : <Reader bookId={route} {...options}/>,
      card: props => {
        const passage = createMemo(() => passageSchema.parse(validateIntegrationCard(props.card().content).data));
        // Initial position is read once by BookFrame. Saving a location must not
        // remount the reader or feed back into its own scroll restoration.
        return <Reader bookId={passage().bookId} initial={passage().location} embedded Frame={props.Frame} onLocation={location => props.readonly ? Promise.resolve() : props.save(passageContent({...passage(), location}))}/>;
      }}],
  ]);
  return {
    tab(url: string) {const match = matchIntegrationTab(url); return match ? views.get(match.integration.manifest.id)?.tab(match.route) : undefined;},
    card: ((props) => {
      const entry = createMemo(() => validateIntegrationCard(props.card().content));
      const render = () => {
        const value = entry(), definition = bundledIntegrations.get(value.integrationId);
        return definition?.card?.version === value.version ? views.get(value.integrationId)?.card : undefined;
      };
      return <Show when={render()} keyed fallback={<p>Integration unavailable: {entry().integrationId} (version {entry().version})</p>}>{component => component(props)}</Show>;
    }) satisfies IntegrationCardRenderer,
  };
}
