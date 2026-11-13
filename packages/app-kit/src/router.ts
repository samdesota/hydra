import {createMemoryHistory, MemoryRouter, type MemoryRouterProps} from '@solidjs/router';
import {mergeProps, onCleanup, type JSX} from 'solid-js';
import type {AppConnection} from './client.ts';

export type HydraRouterProps = Omit<MemoryRouterProps, 'history'> & {connection?: AppConnection};

// Hydra stores an app's route in its tab or whiteboard card URL
// (`hydra-app://<id>/notes/42`). HydraRouter is @solidjs/router's MemoryRouter,
// started at that saved route and reporting every change back to the host, so
// leaving and reopening the app returns to the same screen. Use ordinary
// <Route>, <A>, useNavigate, useParams and useSearchParams inside it.
export function HydraRouter(props: HydraRouterProps): JSX.Element {
  const history = createMemoryHistory();
  const channel = (props.connection ?? window.hydraAppConnection)?.route;
  if (channel) {
    if (channel.initial !== '/') history.set({value: channel.initial, replace: true, scroll: false});
    const stopReporting = history.listen(path => channel.report(path));
    // In-app link clicks and host navigations (for example an agent changing
    // the card URL) arrive here.
    const stopFollowing = channel.follow(path => {if (path !== history.get()) history.set({value: path, scroll: true});});
    onCleanup(() => {stopReporting(); stopFollowing();});
  }
  return MemoryRouter(mergeProps(props, {history}));
}
