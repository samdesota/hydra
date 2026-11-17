import type {Accessor, JSX} from 'solid-js';
import type {CardDrag, PlacedCard} from './card-drag';
export type IntegrationCardFrameProps = {
  title?: JSX.Element;
  // Offer the host's fullscreen action (default true).
  fullscreenable?: boolean;
  // No title bar: the host's card actions float over the content on hover.
  // Integrations mark their own drag area with the `wb-card-frame-drag` class.
  compact?: boolean;
  // The card's height follows its content; users choose only the width.
  fitContent?: boolean;
  leading?: JSX.Element;
  actions?: JSX.Element;
  children: JSX.Element;
};
export type IntegrationCardFrame = (props: IntegrationCardFrameProps) => JSX.Element;
// Only the serialized integration payload crosses the host's card boundary.
export type IntegrationCardRenderer = (props: {
  card: Accessor<{content: string}>; readonly?: boolean;
  save: (content: string) => Promise<unknown>;
  // Places another card beside this one on the same board.
  place?: (card: PlacedCard) => Promise<unknown>;
  Frame: IntegrationCardFrame;
}) => JSX.Element;
// `open` boards have a tab in the current workspace; hosts list them first.
export type BoardChoice = {id: string; title: string; open: boolean};
// The host's whiteboard menu, anchored to (and toggled by) the integration's own button.
export type BoardPickerProps = {label: string; anchor: HTMLElement; onPick: (boardId: string) => void; onClose: () => void};
// Whiteboard services the host offers every integration. Integrations never
// touch boards directly: they hand over serialized cards.
export type IntegrationHost = {
  cardDrag: CardDrag;
  boards: () => BoardChoice[];
  // An empty board id creates a new whiteboard.
  placeCard: (boardId: string, card: PlacedCard) => Promise<void>;
  BoardPicker: (props: BoardPickerProps) => JSX.Element;
};
