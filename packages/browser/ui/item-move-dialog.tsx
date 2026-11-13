import {stackPanes} from './panes';
import {For, Show, createEffect, createMemo, createSignal} from 'solid-js';
import {Dialog, Button} from './design-system';
import {folderTree} from './folder-tree';
import {isTemporary} from './model';
import {planMove, type MoveIntent, type MoveState} from './move-plan';
import type {ItemDrag} from './item-drag';

export function ItemMoveDialog(props:{drag:ItemDrag;state:()=>MoveState}) {
  return <Show when={props.drag.keyboard()} keyed>{session=>{
    const tree=()=>folderTree(props.state());
    const source=()=>tree().byId.get(session.focusId);
    // Root destinations name a sidebar section: [workspaceId, null, temporary].
    const initialParent=tree().parent(session.focusId);
    const temporaryRow=(id:string)=>{const tab=props.state().tabs.find(tab=>tab.id===id);return !!tab&&isTemporary(tab);};
    const [destination,setDestination]=createSignal(JSON.stringify(initialParent?[source()?.workspaceId,initialParent]:[source()?.workspaceId,null,temporaryRow(session.focusId)]));
    function toIntent(value:string,beforeId:string):MoveIntent{
      const [workspaceId,containerId,temporary,pane]=JSON.parse(value);
      if(pane !== undefined) return {kind:'pane',ids:session.ids,parentId:containerId,pane,beforeId:beforeId||null};
      return{kind:'move',ids:session.ids,workspaceId,containerId,beforeId:beforeId||null,...(containerId?{}:{temporary:!!temporary})};
    }
    const siblings=tree().children(source()!.workspaceId,initialParent).filter(row=>initialParent||temporaryRow(row.id)===temporaryRow(session.focusId));
    const following=siblings.slice(siblings.findIndex(row=>row.id===session.focusId)+1).find(row=>!session.ids.includes(row.id));
    const [before,setBefore]=createSignal(following?.id||'');
    const destinations=createMemo(()=>{
      const state=props.state();
      const candidates=state.workspaces.flatMap(workspace=>[
        {value:JSON.stringify([workspace.id,null,false]),label:`${workspace.name} / Permanent`},
        {value:JSON.stringify([workspace.id,null,true]),label:`${workspace.name} / Temporary`},
        ...[...state.folders,...state.tabs.filter(tab=>!tab.parentTabId)].filter(row=>row.workspaceId===workspace.id).map(row=>({value:JSON.stringify([workspace.id,row.id]),label:[workspace.name,...tree().ancestors(row.id).filter((id):id is string=>!!id).reverse().map(id=>{const ancestor=tree().byId.get(id)!;return 'name' in ancestor?ancestor.name:ancestor.title||'Untitled tab';}),'name' in row?row.name:row.title||'Untitled tab'].join(' / ')})),
      ]);
      for (const parent of state.tabs.filter(tab=>!tab.parentTabId)) {
        const panes=stackPanes(state.tabs,parent.id);
        if(panes.length>1) panes.forEach((pane,index)=>candidates.push({value:JSON.stringify([parent.workspaceId,parent.id,null,pane.id]),label:`${parent.title || 'Untitled stack'} / Pane ${index+1}`}));
      }
      return candidates.filter(row=>{try{planMove(state,toIntent(row.value,''));return true;}catch{return false;}});
    });
    const positions=()=>{
      const [workspace,container,temporary,pane]=JSON.parse(destination());
      if(pane !== undefined) return (stackPanes(props.state().tabs,container).find(row=>row.id===pane)?.tabs || []).filter(tab=>!session.ids.includes(tab.id));
      const moving=new Set(session.ids.flatMap(id=>[...tree().subtree(id)]));
      return tree().children(workspace,container).filter(row=>!moving.has(row.id)&&(container||temporaryRow(row.id)===temporary));
    };
    const intent=():MoveIntent=>toIntent(destination(),before());
    createEffect(()=>{if(!destinations().some(row=>row.value===destination()))setDestination(destinations()[0]?.value || JSON.stringify([source()?.workspaceId,null,false]));props.drag.keyboardPreview(intent());});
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
