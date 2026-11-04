import {Show} from 'solid-js';
import {boardIdFromUrl} from '../../whiteboard/src/model';
import {agentIdFromUrl} from '../../agents/src/tabs';
import {Icon} from './design-system';
import {MenuSelect} from './design-system/menu-select';
import {TabFavicon} from './tab-favicon';

export type ParentTabChoice = {id: string; title: string; url: string; faviconUrl?: string; emoji?: string};
export function ParentTabControl(props: {
  parents: ParentTabChoice[]; parent: string | null; setParent: (id: string | null) => void; disabled?: boolean;
}) {
  const parent = () => props.parents.find(tab => tab.id === props.parent);
  return <span class="parent-tab-control" classList={{'has-parent': !!props.parent}}>
    <MenuSelect label="Parent" align="end" value={props.parent || ''} caption={parent()?.title || 'Unavailable'}
      iconOnly={!props.parent} hideCaret disabled={props.disabled}
      leading={<Show when={props.parent} fallback={<><span class="launcher-parent-label">Parent</span><Icon name="chevron" class="parent-tab-chevron" size={10}/></>}>
        <span class="parent-tab-icon" aria-hidden="true">
          <Show when={parent()?.emoji} fallback={
            <Show when={boardIdFromUrl(parent()?.url || '') || agentIdFromUrl(parent()?.url || '')}
              fallback={<TabFavicon url={parent()?.url || ''} src={parent()?.faviconUrl}/>}>
              <Icon name={boardIdFromUrl(parent()?.url || '') ? 'grid' : 'layers'} size={12}/>
            </Show>
          }>{parent()?.emoji}</Show>
        </span>
      </Show>}
      options={[{value: '', label: 'None'}, ...props.parents.map(tab => ({value: tab.id, label: tab.title || 'New tab'}))]}
      onChange={value => props.setParent(value || null)}/>
  </span>;
}
