import {createElement, useEffect, useRef, type ReactNode} from 'react';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import type {AppConnection, AppRouteChannel} from './client.ts';

export type HydraRouterProps = {children?: ReactNode; connection?: AppConnection};

// Hydra stores an app's route in its tab or whiteboard card URL
// (`hydra-app://<id>/notes/42`). HydraRouter is react-router's MemoryRouter,
// started at that saved route and reporting every change back to the host, so
// leaving and reopening the app returns to the same screen. Use ordinary
// <Routes>, <Route>, <Link>, useNavigate, useParams and useSearchParams inside it.
export function HydraRouter({children, connection}: HydraRouterProps) {
  const channel = (connection ?? window.hydraAppConnection)?.route;
  return createElement(MemoryRouter, {initialEntries: [channel?.initial ?? '/']}, channel ? createElement(RouteChannel, {channel}) : null, children);
}

function RouteChannel({channel}: {channel: AppRouteChannel}) {
  const location = useLocation(), navigate = useNavigate();
  const path = location.pathname + location.search + location.hash;
  const reported = useRef(channel.initial);
  useEffect(() => {
    if (path === reported.current) return;
    reported.current = path; channel.report(path);
  }, [channel, path]);
  // In-app link clicks and host navigations (for example an agent changing the
  // card URL) arrive here.
  useEffect(() => channel.follow(next => {if (next !== reported.current) {reported.current = next; navigate(next);}}), [channel, navigate]);
  return null;
}
