import {createIntegrationRegistry, defineIntegration, integrationCardKind, parseIntegrationCard, type IntegrationCardDefinition, type IntegrationLauncherProvider, type IntegrationManifest} from './registry.ts';
import {epubManifest, bookRoute, bookUrl, highlightCardSchema, highlightCardSize, highlightsUrl, libraryUrl, passageCardSize, passageSchema} from '../../epub/src/model.ts';
import {listBooks} from '../../epub/src/storage.ts';
import {bookmarksManagerUrl} from '../../browser/ui/bookmark-url.ts';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export type BundledIntegration = {
  manifest: IntegrationManifest;
  tab?: {match: (url: string) => string | undefined};
  launcher?: IntegrationLauncherProvider;
  // Card kinds this integration places on whiteboards, keyed by kind.
  cards?: Record<string, IntegrationCardDefinition>;
};
export const bundledIntegrations = createIntegrationRegistry<BundledIntegration>([
  {manifest: defineIntegration({id: 'hydra.whiteboard', version: '1.0.0', apiVersion: 1, name: 'Whiteboard', capabilities: ['Canvas tabs']}),
    tab: {match: (url: string) => new RegExp(`^hydra-whiteboard://(${uuid})$`).exec(url)?.[1]}},
  {manifest: epubManifest, tab: {match: bookRoute}, launcher: {async search(query) {
    const value = query.trim().toLowerCase();
    const library = !value || 'library import read epub books'.includes(value)
      ? [{id: 'library', url: libraryUrl, title: 'Library', detail: 'Import and read EPUB books'}] : [];
    if (!value) return library;
    const highlights = 'highlights notes'.includes(value) || value.startsWith('highlight')
      ? [{id: 'highlights', url: highlightsUrl, title: 'Highlights', detail: 'Your book highlights and notes'}] : [];
    const books = await listBooks();
    return [...library, ...highlights, ...books.filter(book => `${book.metadata.title} ${book.metadata.author}`.toLowerCase().includes(value)).map(book => ({
      id: `book:${book.id}`, url: bookUrl(book.id), title: book.metadata.title,
      detail: book.metadata.author ? `${book.metadata.author} · EPUB book` : 'EPUB book',
    }))];
  }},
    cards: {
      default: {version: 1, validate: (data: unknown) => passageSchema.parse(data), ...passageCardSize},
      highlight: {version: 1, validate: (data: unknown) => highlightCardSchema.parse(data), ...highlightCardSize},
    }},
  {manifest: defineIntegration({id: 'hydra.bookmarks', version: '1.0.0', apiVersion: 1, name: 'Bookmarks', capabilities: ['Bookmark manager tab']}),
    tab: {match: (url: string) => url === bookmarksManagerUrl ? 'manager' : undefined},
    launcher: {search(query) {
      const value = query.trim().toLowerCase();
      return value && 'bookmarks manage bookmarks folders'.includes(value)
        ? [{id: 'manager', url: bookmarksManagerUrl, title: 'Bookmarks', detail: 'Organize bookmarks and folders'}] : [];
    }}},
]);
export function matchIntegrationTab(url: string) {
  for (const integration of bundledIntegrations.all()) {const route = integration.tab?.match(url); if (route) return {integration, route};}
}
/** The registered definition for a card's integration and kind, if this build supports it. */
export function integrationCardDefinition(value: {integrationId: string; kind?: string}) {
  const cards = bundledIntegrations.get(value.integrationId)?.cards ?? {}, kind = integrationCardKind(value);
  return Object.hasOwn(cards, kind) ? cards[kind] : undefined;
}
export function validateIntegrationCard(content: string) {
  const value = parseIntegrationCard(content), definition = integrationCardDefinition(value);
  // Preserve unavailable/future integrations and kinds for a readable fallback,
  // without executing their content or discarding persisted cards on another version.
  if (definition && definition.version === value.version) definition.validate(value.data);
  return value;
}
