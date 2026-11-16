import {IconButton} from './design-system';

/**
 * Back, forward and reload for any browser surface: tab toolbars, floating
 * windows and whiteboard browser cards all use these, so they look and behave
 * the same everywhere.
 */
export function BrowserControls(props: {
  history: {canGoBack: boolean; canGoForward: boolean};
  /** No page is attached yet. */
  disabled?: boolean;
  navigate: (action: 'back' | 'forward' | 'reload') => void;
}) {
  return <>
    <IconButton class="navigation-back" variant="ghost" size="sm" icon="arrow" label="Back"
      disabled={props.disabled || !props.history.canGoBack} onClick={() => props.navigate('back')}/>
    <IconButton variant="ghost" size="sm" icon="arrow" label="Forward"
      disabled={props.disabled || !props.history.canGoForward} onClick={() => props.navigate('forward')}/>
    <IconButton variant="ghost" size="sm" icon="reload" label="Reload"
      disabled={props.disabled} onClick={() => props.navigate('reload')}/>
  </>;
}
