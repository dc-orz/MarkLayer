import { batch } from '@preact/signals';
import { clearAnchorCache } from './anchor';
import { bumpAnchorGeneration } from './anchor-generation';
import { clearArmed, detachHeld, restoreHeld } from './batch';
import { checkRequest, flashedId, replyRequest } from './checkFix';
import { closeContextMenu } from './context-menu';
import { selectedGuideId } from './guides';
import { hostMutationTick } from './host-mutations';
import { clearInspectorStack, inspectorStack } from './inspector-stack';
import { markPointer } from './mark-hover';
import { attachPageOps, detachPageOps } from './ops';
import { pageUrl } from './page-url';
import { departedPeers } from './presence';
import { createdAt, expiresAt, isOwned, serverUrl, serverWidth } from './realtime';
import { watchReviewRoutes } from './review-route';
import { resetRoomIdentity, restoreRoomIdentity, roomSnapshot } from './room-id';
import { findPageScroller } from './scroller';
import { cancelTextEdit } from './text-edit';
import { clearQuoteCache } from './text-quote';
import { toasts } from './toasts';
import { activeTool, handTool, isDrawingActive, spaceHeld } from './tool-state';
import { showSettings, showShareDialog } from './ui-state';

function parkPage() {
  const state = { room: roomSnapshot(), data: detachPageOps(), held: detachHeld(), stack: inspectorStack.peek() };
  resetRoomIdentity();
  clearInspectorStack();
  clearArmed.value = false;
  closeContextMenu();
  checkRequest.value = replyRequest.value = flashedId.value = selectedGuideId.value = null;
  markPointer.value = null;
  isDrawingActive.value = handTool.value = spaceHeld.value = false;
  activeTool.value = 'navigate';
  showSettings.value = showShareDialog.value = false;
  toasts.value = [];
  createdAt.value = expiresAt.value = serverWidth.value = null;
  serverUrl.value = null;
  isOwned.value = false;
  departedPeers.value = [];
  return state;
}

/** Only installed by the extension. Keep tab-local state for pages with work to return to. */
export function bindReviewPages(mount: () => () => void) {
  const pages = new Map<string, ReturnType<typeof parkPage>>();
  // The current overlay already guards its own unsent work. These other pages live only in memory.
  const onUnload = (event: BeforeUnloadEvent) => {
    for (const page of pages.values()) {
      if (page.held.ops.length || page.stack.length || page.room.buffer?.pending.length) {
        event.preventDefault();
        return;
      }
    }
  };
  window.addEventListener('beforeunload', onUnload);
  let key = pageUrl();
  let unmount = mount();
  let frame = 0;
  const stop = watchReviewRoutes((next) => {
    cancelTextEdit();
    // Unmount first. The old WebSocket flush and teardown must see the old room and operations.
    unmount();
    // Parked operations retain their targets, never the DOM nodes or ranges they used to resolve to.
    clearAnchorCache();
    clearQuoteCache();
    batch(() => {
      const current = parkPage();
      if (
        current.data.ops.length ||
        current.data.undo.length ||
        current.room.id ||
        current.room.mintedId ||
        current.stack.length ||
        current.held.ops.length
      ) {
        pages.set(key, current);
      }
      key = next;
      const saved = pages.get(key);
      pages.delete(key);
      attachPageOps(saved?.data);
      if (saved) {
        restoreHeld(saved.held);
        inspectorStack.value = saved.stack;
        restoreRoomIdentity(saved.room);
      }
    });
    bumpAnchorGeneration();
    unmount = mount();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      findPageScroller(document);
      bumpAnchorGeneration();
      hostMutationTick.value++;
    });
  });
  return () => {
    stop();
    window.removeEventListener('beforeunload', onUnload);
    cancelTextEdit();
    cancelAnimationFrame(frame);
    unmount();
    pages.clear();
  };
}
