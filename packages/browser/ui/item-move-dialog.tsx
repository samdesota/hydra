import {For, Show, createEffect, createMemo, createSignal} from 'solid-js';
import {Dialog, Button} from './design-system';
import {folderTree} from './folder-tree';
import {planMove, type MoveIntent, type MoveState} from './move-plan';
import type {ItemDrag} from './item-drag';

export function ItemMoveDialog(props:{drag:ItemDrag;state:()=>MoveState}) {
  return <Show when={props.drag.keyboard()} keyed>{session=>{
    const tree=()=>folderTree(props.state());
    const source=()=>tree().byId.get(session.focusId);
    const [destination,setDestination]=createSignal(JSON.stringify([source()?.workspaceId,tree().parent(session.focusId)]));
    const siblings=tree().children(source()!.workspaceId,tree().parent(session.focusId));
    const following=siblings.slice(siblings.findIndex(row=>row.id===session.focusId)+1).find(row=>!session.ids.includes(row.id));
    const [before,setBefore]=createSignal(following?.id||'');
    const destinations=createMemo(()=>{
      const state=props.state();
      const candidates=state.workspaces.flatMap(workspace=>[
        {value:JSON.stringify([workspace.id,null]),label:workspace.name},
        ...[...state.folders,...state.tabs.filter(tab=>!tab.parentTabId)].filter(row=>row.workspaceId===workspace.id).map(row=>({value:JSON.stringify([workspace.id,row.id]),label:[workspace.name,...tree().ancestors(row.id).filter((id):id is string=>!!id).reverse().map(id=>{const ancestor=tree().byId.get(id)!;return 'name' in ancestor?ancestor.name:ancestor.title||'Untitled tab';}),'name' in row?row.name:row.title||'Untitled tab'].join(' / ')})),
      ]);
      return candidates.filter(row=>{try{const [workspaceId,containerId]=JSON.parse(row.value);planMove(state,{kind:'move',ids:session.ids,workspaceId,containerId,beforeId:null});return true;}catch{return false;}});
    });
    const positions=()=>{
      const [workspace,container]=JSON.parse(destination());
      const moving=new Set(session.ids.flatMap(id=>[...tree().subtree(id)]));
      return tree().children(workspace,container).filter(row=>!moving.has(row.id));
    };
    const intent=():MoveIntent=>{const [workspaceId,containerId]=JSON.parse(destination());return{kind:'move',ids:session.ids,workspaceId,containerId,beforeId:before()||null};};
    createEffect(()=>{if(!destinations().some(row=>row.value===destination()))setDestination(destinations()[0]?.value || JSON.stringify([source()?.workspaceId,null]));props.drag.keyboardPreview(intent());});
    const promote=()=>{const tab=props.state().tabs.find(row=>row.id===session.focusId);if(tab?.parentTabId)props.drag.keyboardPreview({kind:'promote',id:tab.id,parentId:tab.parentTabId});};
    return <Dialog id="hydra-move-items" open title="Move items" description="Choose where to place the selection. Arrow keys change choices; Enter moves; Escape cancels." onClose={()=>{if(props.drag.keyboard()===session)props.drag.cancel();}}>
      <form class="item-move-form" onSubmit={event=>{event.preventDefault();void props.drag.commit();}}>
        <label>Destination<select autofocus aria-label="Move destination" value={destination()} disabled={props.drag.pending()} onChange={event=>{setBefore('');setDestination(event.currentTarget.value);}}>
          <For each={destinations()}>{row=><option value={row.value}>{row.label}</option>}</For>
        </select></label>
        <label>Position<select aria-label="Move position" value={before()} disabled={props.drag.pending()} onChange={event=>setBefore(event.currentTarget.value)}>
          <For each={positions()}>{row=><option value={row.id}>Before {'name' in row?row.name:row.title||'Untitled tab'}</option>}</For>
          <option value="">At the end</option>
        </select></label>
        <Show when={props.drag.keyboardError()}><p role="alert">{props.drag.keyboardError()}</p></Show>
        <div class="item-move-actions">
          <Show when={session.ids.length===1&&props.state().tabs.find(row=>row.id===session.focusId)?.parentTabId}><Button type="button" onClick={()=>{promote();void props.drag.commit();}} disabled={props.drag.pending()}>Make parent</Button></Show>
          <Button type="button" onClick={props.drag.cancel} disabled={props.drag.pending()}>Cancel</Button>
          <Button type="submit" disabled={props.drag.pending()||!!props.drag.keyboardError()}>Move</Button>
        </div>
      </form>
    </Dialog>;
  }}</Show>;
}
