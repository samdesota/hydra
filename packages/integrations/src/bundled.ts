import {createIntegrationRegistry, defineIntegration, parseIntegrationCard, type IntegrationLauncherProvider, type IntegrationManifest} from './registry.ts';
import {epubManifest, bookRoute, bookUrl, highlightsUrl, libraryUrl, passageSchema} from '../../epub/src/model.ts';
import {listBooks} from '../../epub/src/storage.ts';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export type BundledIntegration = {
  manifest: IntegrationManifest;
  tab?: {match: (url: string) => string | undefined};
  launcher?: IntegrationLauncherProvider;
  card?: {version: number; validate: (data: unknown) => unknown};
};
export const bundledIntegrations = createIntegrationRegistry<BundledIntegration>([
  {manifest: defineIntegration({id: 'hydra.whiteboard', version: '1.0.0', apiVersion: 1, name: 'Whiteboard', capabilities: ['Canvas tabs']}),
    tab: {match: (url: string) => new RegExp(`^hydra-whiteboard://(${uuid})$`).exec(url)?.[1]}},
  {manifest: defineIntegration({id: 'hydra.agent', version: '1.0.0', apiVersion: 1, name: 'Agent', capabilities: ['Conversation tabs']}),
    tab: {match: (url: string) => new RegExp(`^hydra-agent://(${uuid})$`).exec(url)?.[1]}},
  {manifest: epubManifest, tab: {match: bookRoute}, launcher: {async search(query) {
    const value = query.trim().toLowerCase();
    const library = !value || 'library import read epub books'.includes(value)
      ? [{id: 'library', url: libraryUrl, title: 'Library', detail: 'Import and read EPUB books', icon: 'book' as const}] : [];
    if (!value) return library;
    const highlights = 'highlights notes'.includes(value) || value.startsWith('highlight')
      ? [{id: 'highlights', url: highlightsUrl, title: 'Highlights', detail: 'Your book highlights and notes', icon: 'book' as const}] : [];
    const books = await listBooks();
    return [...library, ...highlights, ...books.filter(book => `${book.metadata.title} ${book.metadata.author}`.toLowerCase().includes(value)).map(book => ({
      id: `book:${book.id}`, url: bookUrl(book.id), title: book.metadata.title,
      detail: book.metadata.author ? `${book.metadata.author} · EPUB book` : 'EPUB book', icon: 'book' as const,
      thumbnail: book.metadata.cover,
    }))];
  }},
    card: {version: 1, validate: (data: unknown) => passageSchema.parse(data)}},
]);
export function matchIntegrationTab(url: string) {
  for (const integration of bundledIntegrations.all()) {const route = integration.tab?.match(url); if (route) return {integration, route};}
}
export function validateIntegrationCard(content: string) {
  const value = parseIntegrationCard(content), integration = bundledIntegrations.get(value.integrationId);
  // Preserve unavailable/future integrations for a readable fallback, without
  // executing their content or discarding persisted cards on another version.
  if (integration?.card && integration.card.version === value.version) integration.card.validate(value.data);
  return value;
}
