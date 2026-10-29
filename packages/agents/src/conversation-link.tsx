import {createContext, useContext, type JSX} from 'solid-js';

export const ConversationLinkContext = createContext<(url: string) => void>();

export function ConversationLink(props: {href?: string; children: JSX.Element}) {
  const openTab = useContext(ConversationLinkContext);
  return <a href={props.href} target="_blank" rel="noopener noreferrer" onClick={event => {
    if (props.href && openTab) {event.preventDefault(); openTab(props.href);}
  }}>{props.children}</a>;
}
