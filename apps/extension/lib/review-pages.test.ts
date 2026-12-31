import { describe, expect, test } from 'bun:test';
import { clearHeld, heldOps, holdOp } from './batch';
import { openDrafts, operations, restoreDraft, undoStack } from './ops';
import { pageUrl } from './page-url';
import { bindReviewPages } from './review-pages';
import { reviewRevision } from './review-route';
import { activeRoomId, getRoomId, isJoinedRoom, resetRoomIdentity, setAnnotationId } from './room-id';
import type { CommentOp } from './types';

const note: CommentOp = {
  tool: 'comment',
  id: 'note',
  text: 'Check this',
  num: 1,
  x: 10,
  y: 10,
  color: '#111',
  lineWidth: 2,
  ts: 1,
};

describe('extension review pages', () => {
  test('keeps router hashes and query parameters while ignoring section links', () => {
    const page = 'https://example.com/doc?id=2';
    expect(pageUrl(page)).toBe(page);
    expect(pageUrl(`${page}#top`)).toBe(page);
    expect(pageUrl(`${page}#ant=test`)).toBe(page);
    expect(pageUrl(`${page}#/inbox`)).toBe(`${page}#/inbox`);
    expect(pageUrl(`${page}#!/inbox`)).toBe(`${page}#!/inbox`);
  });

  test('a delayed restore cannot populate a different page or a later visit to its own URL', async () => {
    const original = location.href;
    operations.value = [];
    undoStack.value = [];
    resetRoomIdentity();
    const stop = bindReviewPages(() => () => {});
    try {
      openDrafts(({ key, setOps }) => ({
        restore: async () => {
          await Promise.resolve();
          expect(key).toBe(`ml-draft-${pageUrl(original)}`);
          setOps([note]);
        },
        flush() {},
        clear() {},
        scheduleSave() {},
      }));
      const pending = restoreDraft();
      for (const next of ['/archive', original]) {
        history.replaceState({}, '', next);
        window.dispatchEvent(new Event('popstate'));
      }
      await pending;
      expect(operations.peek()).toEqual([]);
    } finally {
      stop();
      openDrafts(undefined);
      operations.value = [];
      history.replaceState({}, '', original);
    }
  });

  test('parks room identity, undo history and unsent work without reusing the previous overlay', () => {
    const original = location.href;
    resetRoomIdentity();
    operations.value = [];
    undoStack.value = [];
    clearHeld();
    const revision = reviewRevision();
    const left: (string | null)[] = [];
    const visit = (path: string) => {
      history.replaceState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    };
    const stop = bindReviewPages(() => () => left.push(activeRoomId.peek()));
    try {
      setAnnotationId('inbox');
      undoStack.value = [note];
      holdOp(note);
      visit('#heading');
      expect(left).toEqual([]);
      visit('/archive');
      expect(left).toEqual(['inbox']);
      expect(activeRoomId.value).toBeNull();
      expect(isJoinedRoom()).toBe(false);
      expect(heldOps.value).toEqual([]);
      expect(undoStack.value).toEqual([]);
      const closing = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(closing);
      expect(closing.defaultPrevented).toBe(true);
      const id = getRoomId();
      expect(id).not.toBe('inbox');
      operations.value = [note];
      visit(original);
      expect(reviewRevision()).toBe(revision + 2);
      expect(operations.value).toEqual([]);
      expect(heldOps.value).toEqual([note]);
      expect(undoStack.value).toEqual([note]);
      expect(activeRoomId.value).toBe('inbox');
      expect(isJoinedRoom()).toBe(true);
      visit('/archive');
      expect(getRoomId()).toBe(id);
      expect(operations.value).toEqual([note]);
    } finally {
      stop();
      resetRoomIdentity();
      operations.value = [];
      undoStack.value = [];
      clearHeld();
      visit(original);
    }
    expect(left).toEqual(['inbox', null, 'inbox', null]);
  });
});
