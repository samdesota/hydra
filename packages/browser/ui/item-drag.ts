import {createEffect, createSignal, onCleanup, type Accessor} from 'solid-js';
import {folderTree} from './folder-tree';
import {planMove, moveDescription, type MoveIntent, type MoveState} from './move-plan';

type Box = {left:number; top:number; right:number; bottom:number; width:number; height:number};
type Slot = {id:string; surface:'sidebar'|'bar'|'favorites'|'extensions'; box:Box; element:HTMLElement};
// Sidebar indentation per nesting level. Dragging the row's left edge this far right of a tab or
// folder offers nesting inside it, matching where a child would sit.
export const INDENT=12;
const NEST_INDENT=INDENT;
// A ghost edge left of halfway back to the container's edge leaves it.
const OUTDENT=INDENT/2;
const inside=(b:Box,x:number,y:number)=>x>=b.left && x<=b.right && y>=b.top && y<=b.bottom;
const structure=(state:MoveState)=>JSON.stringify([state.tabs.map(t=>[t.id,t.workspaceId,t.parentTabId,t.position,t.pane,t.panePosition,t.temporary===1]),state.folders.map(f=>[f.id,f.workspaceId,f.position]),state.folderTabs,(state.favorites||[]).map(f=>[f.id,f.position])]);
export type ItemDrag = ReturnType<typeof createItemDrag>;
// A surface outside the tab lists that accepts dragged items (a whiteboard takes a tab as a card).
export type OutsideDrop={target:(ids:string[],x:number,y:number)=>HTMLElement|undefined; drop:(ids:string[],x:number,y:number)=>Promise<void>};
export function createItemDrag(options:{root:()=>ShadowRoot; state:Accessor<MoveState>; workspace:Accessor<string>; commit:(intent:MoveIntent)=>Promise<void>; report:(error:unknown)=>void; outside?:OutsideDrop}) {
  const [preview,setPreview]=createSignal<MoveState|null>(null);
  const [active,setActive]=createSignal(false), [pending,setPending]=createSignal(false);
  const [moving,setMoving]=createSignal<string[]>([]), [announcement,setAnnouncement]=createSignal('');
  const [expanded,setExpanded]=createSignal(new Set<string>());
  // With no favorites, dragging above the first row reveals an in-flow favorites target.
  const [revealFavorites,setRevealFavorites]=createSignal(false);
  const [keyboard,setKeyboard]=createSignal<{ids:string[]; focusId:string}|null>(null);
  const [keyboardError,setKeyboardError]=createSignal('');
  let ids:string[]=[], slots:Slot[]=[], divider:Box|undefined, base:MoveState|undefined, signature='', target:MoveIntent|undefined;
  let paneTargets: {box:Box; parentId:string; pane:number; slots:Slot[]}[] = [];
  let pointer:{id:number;x:number;y:number;startX:number;startY:number;offsetX:number;offsetY:number;height:number;startLeft:number;source:HTMLElement}|undefined;
  let layer:HTMLDivElement|undefined, ghost:HTMLDivElement|undefined, hint:HTMLDivElement|undefined;
  let outside:HTMLElement|undefined;
  const setOutside=(element:HTMLElement|undefined)=>{if(element===outside)return;if(outside)delete outside.dataset.cardDrop;outside=element;if(element)element.dataset.cardDrop='over';ghost?.toggleAttribute('data-outside',!!element);};
  let marked:HTMLElement|undefined, frame=0, suppress=false, hoverId='', hoverSince=0, lastTarget='', focusId='';
  let initialExpanded=new Set<string>(), initialWorkspace='';
  const setOpen=(id:string,open:boolean)=>setExpanded(old=>{const next=new Set(old);open?next.add(id):next.delete(id);return next;});
  const animations=new Map<HTMLElement,Animation>();
  const elements=()=>[...options.root().querySelectorAll<HTMLElement>('[data-drag-id][data-drag-surface]')];
  const visualBox=(element:HTMLElement):Box=>{
    const r=element.getBoundingClientRect(), t=getComputedStyle(element).transform;
    const m=t==='none'?null:new DOMMatrixReadOnly(t);
    return {left:r.left-(m?.m41||0),right:r.right-(m?.m41||0),top:r.top-(m?.m42||0),bottom:r.bottom-(m?.m42||0),width:r.width,height:r.height};
  };
  function animate(change:()=>void) {
    const before=new Map(elements().map(element=>[`${element.dataset.dragSurface}:${element.dataset.dragId}`,element.getBoundingClientRect()]));
    for(const animation of animations.values()) animation.cancel(); animations.clear();
    change();
    if(matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for(const element of elements()) {
      const old=before.get(`${element.dataset.dragSurface}:${element.dataset.dragId}`), now=visualBox(element);
      if(!old) continue;
      const x=old.left-now.left,y=old.top-now.top;
      if(Math.abs(x)+Math.abs(y)<.5) continue;
      const animation=element.animate([{transform:`translate(${x}px,${y}px)`},{transform:'translate(0,0)'}],{duration:180,easing:'cubic-bezier(.2,.8,.2,1)'});
      animations.set(element,animation); animation.onfinish=()=>animations.delete(element);
    }
  }
  function measure() {
    // Cache the unprojected layout; animated rows never determine their own targets.
    const previous=preview(); setPreview(null);
    slots=elements().map(element=>({id:element.dataset.dragId!,surface:element.dataset.dragSurface as Slot['surface'],box:visualBox(element),element}));
    paneTargets=[...options.root().querySelectorAll<HTMLElement>('.subtab-bar[data-pane-id][data-parent-id]')].map(bar=>({box:visualBox(bar),parentId:bar.dataset.parentId!,pane:Number(bar.dataset.paneId),slots:slots.filter(slot=>slot.surface==='bar'&&bar.contains(slot.element))}));
    // The section boundary spans the divider and the New tab row beneath it.
    const rule=options.root().querySelector<HTMLElement>('[data-section-divider]'),below=options.root().querySelector<HTMLElement>('.tab-list .new-tab');
    divider=rule?visualBox(rule):undefined;
    if(divider&&below){const extra=visualBox(below);divider={...divider,bottom:extra.bottom,height:extra.bottom-divider.top};}
    setPreview(previous);
  }
  function clearMarks(){marked?.removeAttribute('data-item-drop');marked=undefined;if(hint)hint.hidden=true;}
  function focusMoved(){queueMicrotask(()=>{
    const row=elements().find(row=>row.dataset.dragId===focusId && row.dataset.dragSurface==='sidebar') || elements().find(row=>row.dataset.dragId===focusId);
    row?.querySelector<HTMLElement>('.tab-select,.folder-name,[role="tab"]')?.focus({preventScroll:true});
  });}
  function cleanup(cancelled=false) {
    const old=pointer;pointer=undefined;cancelAnimationFrame(frame);clearMarks();setOutside(undefined);
    if(old && layer?.hasPointerCapture(old.id))layer.releasePointerCapture(old.id);
    layer?.remove();layer=ghost=hint=undefined;
    animate(()=>{setPreview(null);setMoving([]);if(cancelled)setExpanded(initialExpanded);});
    setActive(false);setRevealFavorites(false);setKeyboard(null);target=undefined;base=undefined;lastTarget='';hoverId='';
    setTimeout(()=>{suppress=false;},0);focusMoved();
  }
  async function settleGhost() {
    if(!ghost||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const sourceSurface=pointer?.source.dataset.dragSurface;
    const rows=elements().filter(row=>row.dataset.dragId===focusId);
    const destination=rows.find(row=>row.dataset.dragSurface===sourceSurface)||rows[0];
    if(!destination)return;
    const r=visualBox(destination);
    await ghost.animate([{transform:ghost.style.transform,opacity:1},{transform:`translate(${r.left}px,${r.top}px)`,opacity:0}],{duration:130,easing:'ease-out',fill:'forwards'}).finished.catch(()=>{});
  }
  async function cancel(){
    if(pending()||(!active()&&!pointer))return;
    setPending(true);cancelAnimationFrame(frame);
    animate(()=>{setPreview(null);setExpanded(initialExpanded);});
    await settleGhost();cleanup(true);setPending(false);setAnnouncement('Move cancelled.');
  }
  function begin(idsToMove:string[], id:string) {
    base=options.state();initialWorkspace=options.workspace();ids=folderTree(base).roots(idsToMove);signature=structure(base);focusId=id;initialExpanded=new Set(expanded());
    lastTarget='';setKeyboardError('');
  }
  function start(event:PointerEvent,id:string,selected:string[]=[id]) {
    suppress=false;
    if(event.button!==0 || !event.isPrimary || pending() || active() || event.metaKey || event.ctrlKey || event.shiftKey || (event.target as Element).closest('input,textarea,.tab-close,.subtab-close,.subtab-split,.folder-close,.subtab-toggle'))return;
    begin(selected.includes(id)?selected:[id],id);
    const source=event.currentTarget as HTMLElement,r=source.getBoundingClientRect();
    pointer={id:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,offsetX:event.clientX-r.left,offsetY:event.clientY-r.top,height:r.height,startLeft:source.dataset.dragSurface==='sidebar'?r.left:-Infinity,source};
  }
  function lift(){
    if(!pointer||!base)return;
    measure();
    layer=document.createElement('div');layer.className='item-drag-layer';layer.setAttribute('popover','manual');
    ghost=document.createElement('div');ghost.className='item-drag-ghost';ghost.style.width=`${pointer.source.getBoundingClientRect().width}px`;
    const clone=pointer.source.cloneNode(true) as HTMLElement;
    clone.removeAttribute('data-drag-id');clone.removeAttribute('data-drag-surface');clone.removeAttribute('data-item-id');clone.removeAttribute('data-tab-id');clone.removeAttribute('data-subtab-id');
    clone.style.cssText='';clone.classList.remove('item-drag-source','subtab-row');
    clone.querySelectorAll('.tab-close,.subtab-close,.subtab-split,.folder-close,.subtab-toggle,[id]').forEach(node=>{if(node.hasAttribute('id'))node.removeAttribute('id');else node.remove();});
    // Extension buttons are live Chromium elements; preview them as static icons.
    const live=[...pointer.source.querySelectorAll<HTMLElement>('webui-browser-extension')];
    clone.querySelectorAll('webui-browser-extension').forEach((node,i)=>{const icon=document.createElement('icon-from-table') as HTMLElement&{iconHandle?:unknown};icon.iconHandle=(live[i] as unknown as {iconHandle?:unknown})?.iconHandle;icon.className='extension-icon-copy';node.replaceWith(icon);});
    ghost.append(clone);ghost.setAttribute('aria-hidden','true');ghost.inert=true;
    if(ids.length>1){const count=document.createElement('span');count.className='folder-drag-count';count.textContent=`${ids.length} items`;ghost.append(count);}
    hint=document.createElement('div');hint.className='item-drag-hint';hint.setAttribute('role','tooltip');hint.hidden=true;
    layer.append(ghost,hint);options.root().append(layer);layer.showPopover();layer.setPointerCapture(pointer.id);
    layer.addEventListener('lostpointercapture',()=>{if(pointer&&!pending())cancel();});
    setActive(true);setMoving(ids);suppress=true;setAnnouncement(`Moving ${ids.length===1?'item':`${ids.length} items`}. Escape cancels.`);
    // Drop zones revealed by an active drag (empty Favorites) can shift the list; measure the settled layout.
    measure();
    frame=requestAnimationFrame(tick);
  }
  function candidate():{intent:MoveIntent;slot?:Slot;center?:boolean;after?:boolean;horizontal?:boolean}|undefined {
    if(!pointer||!base)return;
    const {x,y}=pointer,tree=folderTree(base),workspace=options.workspace();
    // Extensions (ids outside the tab tree) only live in favorites.
    const extension=ids.length===1&&!tree.byId.has(ids[0]);
    const zone=[...options.root().querySelectorAll<HTMLElement>('[data-favorites-zone]')].find(zone=>inside(zone.getBoundingClientRect(),x,y));
    if(zone){
      if(ids.length!==1)return;
      const tiles=slots.filter(row=>row.surface==='favorites'&&row.id!==ids[0]);
      const before=tiles.find(row=>y<row.box.top||(y<=row.box.bottom&&x<row.box.left+row.box.width/2));
      if(!tiles.length){marked=zone;zone.setAttribute('data-item-drop','');}
      return{intent:{kind:'favorite',id:ids[0],workspaceId:workspace,...(extension?{extension:true}:{}),beforeId:before?.id||null}};
    }
    if(extension){
      const sidebar=options.root().querySelector<HTMLElement>('.sidebar');
      const favorite=(base.favorites||[]).some(row=>row.id===ids[0]);
      return favorite&&sidebar&&inside(sidebar.getBoundingClientRect(),x,y)?{intent:{kind:'unfavorite',id:ids[0]}}:undefined;
    }
    const move=(containerId:string|null,beforeId:string|null,workspaceId=workspace,temporary?:boolean):MoveIntent=>{
      // Folders always stay permanent; a drop among temporary tabs appends them above the divider.
      if(temporary&&!containerId&&ids.some(id=>base!.folders.some(folder=>folder.id===id)))return{kind:'move',ids,workspaceId,containerId,beforeId:null,temporary:false};
      return{kind:'move',ids,workspaceId,containerId,beforeId,...(temporary===undefined?{}:{temporary})};
    };
    const paneTarget=paneTargets.find(pane=>inside(pane.box,x,y));
    if(paneTarget){
      const children=paneTarget.slots.filter(row=>!ids.includes(row.id)),before=children.find(row=>x<row.box.left+row.box.width/2);
      return {intent:{kind:'pane',ids,parentId:paneTarget.parentId,pane:paneTarget.pane,beforeId:before?.id||null},slot:before||children.at(-1)||paneTarget.slots[0],after:!before,horizontal:true};
    }
    const ws=[...options.root().querySelectorAll<HTMLElement>('[data-workspace-id]')].find(row=>inside(row.getBoundingClientRect(),x,y));
    if(ws){marked=ws;ws.setAttribute('data-item-drop','');return{intent:move(null,null,ws.dataset.workspaceId!),center:true};}
    const list=options.root().querySelector<HTMLElement>('.tab-list');
    if(!list||!inside(list.getBoundingClientRect(),x,y))return;
    // The divider is a boundary, not a target: just above the line appends to the
    // kept section, just below it (including the New tab row) starts the temporary one.
    if(divider&&inside(divider,x,y)){
      const rule=options.root().querySelector<HTMLElement>('[data-section-divider]')!.getBoundingClientRect();
      if(y<rule.top+rule.height/2)return{intent:move(null,null,workspace,false)};
      const first=tree.children(workspace,null).find(row=>!ids.includes(row.id)&&base!.tabs.some(tab=>tab.id===row.id&&tab.temporary===1));
      return{intent:move(null,first?.id||null,workspace,true)};
    }
    const sidebar=slots.filter(row=>row.surface==='sidebar');
    const hit=sidebar.find(row=>inside(row.box,x,y)) || (sidebar.length && y<=sidebar.at(-1)!.box.bottom ? sidebar.reduce((nearest,row)=>Math.abs(y-(row.box.top+row.box.height/2))<Math.abs(y-(nearest.box.top+nearest.box.height/2))?row:nearest) : undefined);
    const isFolder=(id:string)=>base!.folders.some(f=>f.id===id),isParent=(id:string)=>base!.tabs.some(t=>t.id===id&&!t.parentTabId);
    // Dropping a child back on its own parent promotes it; that stays tied to the pointer.
    if(hit&&isParent(hit.id)&&ids.length===1&&base.tabs.find(tab=>tab.id===ids[0])?.parentTabId===hit.id&&y>hit.box.top+hit.box.height*.25&&y<hit.box.bottom-hit.box.height*.25)
      return{intent:{kind:'promote',id:ids[0],parentId:hit.id},slot:hit,center:true};
    // Nesting inside a tab or folder needs a deliberate rightward drag: the row's edge must sit at
    // the target's child indent and one indent right of where a sidebar drag started, so dragging
    // straight down (even from an already-nested row) reorders. Once indented, any overlap with a
    // container's middle half targets it; when the row spans two containers, the larger overlap wins.
    const ghostTop=pointer.y-pointer.offsetY,ghostBottom=ghostTop+pointer.height,ghostLeft=pointer.x-pointer.offsetX;
    const nest=sidebar.filter(row=>!ids.includes(row.id)&&(isFolder(row.id)||isParent(row.id))&&ghostLeft>=Math.max(row.box.left,pointer!.startLeft)+NEST_INDENT)
      .map(row=>({row,overlap:Math.min(ghostBottom,row.box.bottom-row.box.height*.25)-Math.max(ghostTop,row.box.top+row.box.height*.25)}))
      .filter(entry=>entry.overlap>0).sort((a,b)=>b.overlap-a.overlap)[0]?.row;
    // Over one of the container's visible children, the exact insertion point below wins.
    if(nest&&!(hit&&tree.ancestors(hit.id).includes(nest.id)))return{intent:move(nest.id,null),slot:nest,center:true};
    if(!hit)return{intent:move(null,null,workspace,!divider||y>divider.bottom)};
    if(!tree.byId.has(hit.id))return;
    // Below a container's last child, dragging left (ghost edge back toward the container's
    // edge) inserts after the container instead of at the end of it.
    const after=y>=hit.box.top+hit.box.height/2;
    let container=tree.parent(hit.id),anchor=hit.id;
    // The dragged row may itself be the last child under the pointer, so it counts here.
    while(container&&after&&tree.children(workspace,container).filter(row=>row.id===anchor||!ids.includes(row.id)).at(-1)?.id===anchor){
      const ancestor=sidebar.find(row=>row.id===container);
      if(!ancestor||ghostLeft>=ancestor.box.left+OUTDENT)break;
      anchor=container;container=tree.parent(container);
    }
    // Resolve against the full sibling list so hovering the dragged row's own slot keeps its place.
    const all=tree.children(workspace,container),index=all.findIndex(row=>row.id===anchor);
    const before=all.slice(after?index+1:index).find(row=>!ids.includes(row.id))?.id;
    const section=container?undefined:hit.element.dataset.section==='temporary';
    return{intent:move(container,before||null,workspace,section),slot:hit,after};
  }
  function project(intent:MoveIntent|undefined) {
    const key=JSON.stringify(intent);
    if(key===lastTarget)return;
    lastTarget=key;target=undefined;
    if(!intent){animate(()=>setPreview(null));return;}
    try{
      const next=planMove(options.state(),intent);target=intent;
      animate(()=>setPreview(next));setAnnouncement(moveDescription(options.state(),intent));
    }catch{animate(()=>setPreview(null));}
  }
  function update(){
    if(!pointer||!ghost||!base)return;
    if(structure(options.state())!==signature){cancel();return;}
    ghost.style.transform=`translate(${pointer.x-pointer.offsetX}px,${pointer.y-pointer.offsetY}px)`;
    if(!revealFavorites()&&ids.length===1&&!options.root().querySelector('.favorites-grid')){
      const list=options.root().querySelector<HTMLElement>('.tab-list')?.getBoundingClientRect();
      // Only over the sidebar column (not the subtab bar beside it). Reveal once, then keep it:
      // it pushes the list down, and the layout must stay put for the rest of the drag.
      if(list&&pointer.y<list.top&&pointer.x>=list.left&&pointer.x<=list.right){setRevealFavorites(true);measure();}
    }
    clearMarks();
    // Over an outside surface the lists keep their order; the drop belongs to that surface.
    setOutside(options.outside?.target(ids,pointer.x,pointer.y));
    if(outside){project(undefined);return;}
    const next=candidate();project(next?.intent);
    if(!target||!next)return;
    if(next.center&&next.slot){marked=elements().find(row=>row.dataset.dragSurface===next.slot!.surface&&row.dataset.dragId===next.slot!.id);marked?.setAttribute('data-item-drop','');}
    if(target.kind==='pane'&&hint&&next.slot){const b=next.slot.box;hint.textContent='';hint.className='item-drag-hint pane-drop-line';hint.style.cssText=`left:${next.after?b.right:b.left}px;top:${b.top}px;height:${b.height}px`;hint.hidden=false;}
    if(target.kind==='promote'&&hint){hint.className='item-drag-hint';hint.textContent='Make parent';hint.style.cssText=`left:${Math.max(8,pointer.x-pointer.offsetX)}px;top:${pointer.y+28}px`;hint.hidden=false;}
    const hover=next.center&&next.slot?next.slot.id:'';
    if(hover!==hoverId){hoverId=hover;hoverSince=performance.now();}
    if(hover&&!expanded().has(hover)&&performance.now()-hoverSince>650){
      setExpanded(old=>new Set([...old,hover]));measure();hoverSince=Infinity;
    }
  }
  function scroll(){
    if(!pointer)return;
    const list=options.root().querySelector<HTMLElement>('.tab-list'),bars=[...options.root().querySelectorAll<HTMLElement>('.subtab-list')];
    for(const [element,horizontal] of [[list,false] as const,...bars.map(bar=>[bar,true] as const)]){
      if(!element)continue;const b=element.getBoundingClientRect();if(!inside(b,pointer.x,pointer.y))continue;
      const position=horizontal?pointer.x:pointer.y,start=horizontal?b.left:b.top,end=horizontal?b.right:b.bottom;
      const delta=position<start+28?-8:position>end-28?8:0;if(!delta)continue;
      const old=horizontal?element.scrollLeft:element.scrollTop;
      if(horizontal)element.scrollLeft+=delta;else element.scrollTop+=delta;
      if(old!==(horizontal?element.scrollLeft:element.scrollTop))measure();
    }
  }
  function tick(){if(pointer&&active()&&!pending()){scroll();update();frame=requestAnimationFrame(tick);}}
  function move(event:PointerEvent){if(!pointer||event.pointerId!==pointer.id||pending())return;pointer.x=event.clientX;pointer.y=event.clientY;if(!active()){if(Math.hypot(pointer.x-pointer.startX,pointer.y-pointer.startY)<5)return;lift();}event.preventDefault();update();}
  async function commit(){
    if(!target||pending())return;
    const intent=target;
    const bar=[...options.root().querySelectorAll<HTMLElement>('.subtab-bar')].find(bar=>pointer&&inside(bar.getBoundingClientRect(),pointer.x,pointer.y));
    const reorderInBar=!!(pointer&&bar&&pointer.source.dataset.dragSurface==='bar'&&inside(bar.getBoundingClientRect(),pointer.x,pointer.y));
    setPending(true);cancelAnimationFrame(frame);
    try{
      await options.commit(intent);
      if(intent.kind==='promote'&&initialExpanded.has(intent.parentId))setOpen(intent.id,true);
      if(!reorderInBar){
        const tree=folderTree(options.state());setExpanded(old=>new Set([...old,...tree.ancestors(focusId).filter((id):id is string=>!!id)]));
      }
      await settleGhost();cleanup();setAnnouncement('Move complete.');
    }catch(error){options.report(error);setKeyboardError(String(error instanceof Error?error.message:error));cleanup(true);setAnnouncement('Move failed. Original order restored.');}
    finally{setPending(false);}
  }
  async function dropOutside(){
    const {x,y}=pointer!;
    setPending(true);cancelAnimationFrame(frame);
    try{await options.outside!.drop(ids,x,y);cleanup();setAnnouncement('Moved onto the whiteboard.');}
    catch(error){options.report(error);cleanup(true);setAnnouncement('Move failed. Original order restored.');}
    finally{setPending(false);}
  }
  async function finish(event:PointerEvent){if(!pointer||pointer.id!==event.pointerId||pending())return;if(!active()){pointer=undefined;return;}pointer.x=event.clientX;pointer.y=event.clientY;update();if(outside)await dropOutside();else if(target)await commit();else cancel();}
  function openKeyboard(id:string,selected:string[]=[id]){if(pending())return;if(active())return;begin(selected.includes(id)?selected:[id],id);setActive(true);setKeyboard({ids,focusId:id});setAnnouncement('Choose a destination and position. Enter moves; Escape cancels.');}
  function keyboardPreview(intent:MoveIntent){try{planMove(options.state(),intent);setKeyboardError('');project(intent);}catch(error){setKeyboardError(String(error instanceof Error?error.message:error));project(undefined);}}
  const key=(event:KeyboardEvent)=>{
    if(event.key==='Escape'&&active()){event.preventDefault();event.stopPropagation();cancel();return;}
    if(event.altKey&&event.shiftKey&&event.code==='KeyM'&&!active()){
      const row=event.composedPath().find(node=>node instanceof HTMLElement&&node.hasAttribute('data-drag-id')) as HTMLElement|undefined;
      if(row){event.preventDefault();event.stopPropagation();openKeyboard(row.dataset.dragId!);}
    }
  };
  createEffect(()=>{if(active()&&!pending()&&base&&(structure(options.state())!==signature||options.workspace()!==initialWorkspace))cancel();});
  const blur=()=>{if(pointer)cancel();};
  const resize=()=>{if(active()&&!pending())cancel();};
  window.addEventListener('pointermove',move,{passive:false});window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',cancel);window.addEventListener('keydown',key,true);window.addEventListener('blur',blur);window.addEventListener('resize',resize);
  onCleanup(()=>{cleanup();for(const animation of animations.values())animation.cancel();window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',cancel);window.removeEventListener('keydown',key,true);window.removeEventListener('blur',blur);window.removeEventListener('resize',resize);});
  return {start,revealFavorites,preview,active,pending,moving,expanded,setOpen,announcement,keyboard,keyboardError,openKeyboard,keyboardPreview,commit,cancel,suppress:()=>suppress};
}
