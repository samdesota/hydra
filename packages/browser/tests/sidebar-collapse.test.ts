import assert from 'node:assert/strict';
import {mock, test} from 'node:test';
import {createSidebarCollapse, HIDE_DELAY, PEEK_DELAY} from '../ui/sidebar-collapse';

test('the collapsed sidebar peeks after resting at the edge and hides after leaving', () => {
  mock.timers.enable({apis: ['setTimeout']});
  try {
    let busy = false;
    const sidebar = createSidebarCollapse({canHide: () => !busy});
    sidebar.edgeEnter();
    mock.timers.tick(PEEK_DELAY);
    assert.equal(sidebar.peeking(), false, 'an expanded sidebar never peeks');
    sidebar.toggle();
    assert.equal(sidebar.collapsed(), true);
    // Crossing the edge on the way off the window does not reveal it.
    sidebar.edgeEnter(); mock.timers.tick(PEEK_DELAY - 10); sidebar.edgeLeave(); mock.timers.tick(100);
    assert.equal(sidebar.peeking(), false);
    sidebar.edgeEnter(); mock.timers.tick(PEEK_DELAY);
    assert.equal(sidebar.peeking(), true);
    // Leaving and coming back in time keeps it.
    sidebar.panelLeave(); mock.timers.tick(HIDE_DELAY - 10); sidebar.panelEnter(); mock.timers.tick(HIDE_DELAY);
    assert.equal(sidebar.peeking(), true);
    // An open menu or drag defers hiding until it ends.
    busy = true; sidebar.panelLeave(); mock.timers.tick(HIDE_DELAY * 3);
    assert.equal(sidebar.peeking(), true);
    busy = false; mock.timers.tick(HIDE_DELAY);
    assert.equal(sidebar.peeking(), false);
    // Moving into the header's window-drag area keeps it until the pointer shows up elsewhere.
    sidebar.edgeEnter(); mock.timers.tick(PEEK_DELAY);
    sidebar.panelLeave(true); mock.timers.tick(HIDE_DELAY * 4);
    assert.equal(sidebar.peeking(), true);
    sidebar.pointerElsewhere(); mock.timers.tick(HIDE_DELAY);
    assert.equal(sidebar.peeking(), false);
    // Coming back into the sidebar from the drag area resumes normal hiding.
    sidebar.edgeEnter(); mock.timers.tick(PEEK_DELAY);
    sidebar.panelLeave(true); sidebar.panelEnter(); sidebar.pointerElsewhere(); mock.timers.tick(HIDE_DELAY * 2);
    assert.equal(sidebar.peeking(), true);
    sidebar.panelLeave(); mock.timers.tick(HIDE_DELAY);
    assert.equal(sidebar.peeking(), false);
    // Toggling while peeking pins the sidebar open.
    sidebar.edgeEnter(); mock.timers.tick(PEEK_DELAY);
    sidebar.toggle();
    assert.deepEqual([sidebar.collapsed(), sidebar.peeking()], [false, false]);
    sidebar.dispose();
  } finally {mock.timers.reset();}
});
