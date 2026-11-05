import type {Accessor, JSX} from 'solid-js';
export type IntegrationCardFrameProps = {
  title: JSX.Element;
  leading?: JSX.Element;
  actions?: JSX.Element;
  children: JSX.Element;
};
export type IntegrationCardFrame = (props: IntegrationCardFrameProps) => JSX.Element;
// Only the serialized integration payload crosses the host's card boundary.
export type IntegrationCardRenderer = (props: {
  card: Accessor<{content: string}>; readonly?: boolean;
  save: (content: string) => Promise<unknown>;
  Frame: IntegrationCardFrame;
}) => JSX.Element;
