import type {JSX} from 'solid-js';
import type {IntegrationCardRenderer, IntegrationHost} from '../../integrations/src/ui';
import {Show, createMemo} from 'solid-js';
import {integrationCardDefinition, matchIntegrationTab, validateIntegrationCard} from '../../integrations/src/bundled';
import {integrationCardKind} from '../../integrations/src/registry';
import {Library, Reader} from '../../epub/src/views';
import {HighlightCardView} from '../../epub/src/highlight-card';
import {configureHighlightSync} from '../../epub/src/highlight-sync';
import {epubManifest, highlightCardSchema, passageSchema, passageContent, type ReaderAppearance} from '../../epub/src/model';
// Card renderers keyed by card kind (see IntegrationCardDefinition).
type UI = {tab: (route: string) => JSX.Element; cards?: Record<string, IntegrationCardRenderer>};
export function createIntegrationViews(options: {open: (url: string, title: string, matches?: (tabUrl: string) => boolean) => void; replace: (url: string, title: string) => void; host: IntegrationHost;
  agentRequest: <T>(path: string, body?: unknown) => Promise<T>;
  readerAppearance: () => ReaderAppearance; setReaderAppearance: (value: ReaderAppearance) => void; whiteboard: (id: string) => JSX.Element; bookmarks: () => JSX.Element}) {
  configureHighlightSync(options.agentRequest);
  // Each entry supplies its own components; the shell and whiteboard only
  // dispatch through these interfaces. Registration is bundled for now.
  const views = new Map<string, UI>([
    ['hydra.whiteboard', {tab: options.whiteboard}],
    ['hydra.bookmarks', {tab: () => options.bookmarks()}],
    [epubManifest.id, {tab: route => route.startsWith('library') ? <Library section={route === 'library/highlights' ? 'highlights' : 'books'} open={options.open} replace={options.replace} host={options.host} agentRequest={options.agentRequest}/> : <Reader bookId={route} open={options.open} host={options.host} appearance={options.readerAppearance} setAppearance={options.setReaderAppearance}/>,
      cards: {
        default: props => {
          const passage = createMemo(() => passageSchema.parse(validateIntegrationCard(props.card().content).data));
          // Initial position is read once by BookFrame. Saving a location must not
          // remount the reader or feed back into its own scroll restoration.
          return <Reader bookId={passage().bookId} initial={passage().location} embedded Frame={props.Frame} onLocation={location => props.readonly ? Promise.resolve() : props.save(passageContent({...passage(), location}))}/>;
        },
        highlight: props => {
          const card = createMemo(() => highlightCardSchema.parse(validateIntegrationCard(props.card().content).data));
          return <HighlightCardView card={card} readonly={props.readonly} Frame={props.Frame} open={options.open} place={props.place}/>;
        },
      }}],
  ]);
  return {
    tab(url: string) {const match = matchIntegrationTab(url); return match ? views.get(match.integration.manifest.id)?.tab(match.route) : undefined;},
    card: ((props) => {
      const entry = createMemo(() => validateIntegrationCard(props.card().content));
      const render = () => {
        const value = entry();
        return integrationCardDefinition(value)?.version === value.version ? views.get(value.integrationId)?.cards?.[integrationCardKind(value)] : undefined;
      };
      return <Show when={render()} keyed fallback={<p>Integration unavailable: {entry().integrationId}{entry().kind ? ` ${entry().kind}` : ''} (version {entry().version})</p>}>{component => component(props)}</Show>;
    }) satisfies IntegrationCardRenderer,
  };
}
