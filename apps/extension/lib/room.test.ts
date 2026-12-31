import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { DrawOp } from '@marklayer/types/ops';

// No IndexedDB in the test DOM, and every write to `operations` schedules a draft save.
mock.module('idb-keyval', () => ({
  createStore: () => ({}),
  get: async () => undefined,
  set: async () => {},
  del: async () => {},
}));

const { operations } = await import('./ops');
const {
  activeRoomId,
  bufferFor,
  canPushSnapshot,
  getRoomId,
  isJoinedRoom,
  resetRoomIdentity,
  restoreRoomIdentity,
  roomSnapshot,
  setAnnotationId,
} = await import('./room-id');
const { watchReviewRoutes } = await import('./review-route');
const { getShareUrl } = await import('./share');
const { joinRoom } = await import('./room');

const op = (id: string): DrawOp => ({
  id,
  color: '#000',
  lineWidth: 2,
  tool: 'text',
  text: id,
  x: 0,
  y: 0,
  fontSize: 14,
});

const originalFetch = globalThis.fetch;
const originalError = console.error;
const setFetch = (value: unknown) =>
  Object.defineProperty(globalThis, 'fetch', { value, configurable: true, writable: true });
const respondWith = (res: () => Response) => setFetch(async () => res());

describe('joinRoom', () => {
  beforeEach(() => {
    resetRoomIdentity();
    activeRoomId.value = null;
    operations.value = [op('L')];
    // loadAnnotations logs its failures; keep the run readable.
    console.error = () => {};
  });

  afterAll(() => {
    setFetch(originalFetch);
    console.error = originalError;
    operations.value = [];
    activeRoomId.value = null;
    resetRoomIdentity();
  });

  test('folds the room in beside local work and binds the canvas to it', async () => {
    respondWith(() => Response.json({ ops: [op('R')], url: 'https://example.com/', width: 1280 }));
    expect(await joinRoom({ id: 'room-ok' })).toBe(true);
    expect(operations.value.map((o) => o.id)).toEqual(['R', 'L']);
    expect(activeRoomId.value).toBe('room-ok');
  });

  test('a response from a previous visit cannot attach after navigating away and back', async () => {
    const url = location.href;
    const stop = watchReviewRoutes(() => {});
    try {
      respondWith(() => Response.json({ ops: [op('remote')] }));
      const joining = joinRoom({ id: 'earlier' });
      for (const next of ['/another-route', url]) {
        window.history.replaceState(null, '', next);
        window.dispatchEvent(new Event('popstate'));
      }
      expect(await joining).toBe(false);
      expect(activeRoomId.peek()).toBeNull();
      expect(operations.peek()).toEqual([op('L')]);
    } finally {
      stop();
      window.history.replaceState(null, '', url);
    }
  });

  test('only the latest requested join may replace the current room', async () => {
    respondWith(() => Response.json({ ops: [op('old')] }));
    const old = joinRoom({ id: 'old' });
    respondWith(() => Response.json({ ops: [op('new')] }));
    const current = joinRoom({ id: 'new' });
    expect(await old).toBe(false);
    expect(await current).toBe(true);
    expect(operations.peek()).toEqual([op('new'), op('L')]);
    expect(activeRoomId.peek()).toBe('new');
  });

  test('restoring a page preserves its room, role and queue even when the same id is used elsewhere', async () => {
    const id = getRoomId();
    activeRoomId.value = id;
    const buffer = bufferFor(id);
    const saved = roomSnapshot();
    resetRoomIdentity();
    setAnnotationId(id);
    expect(bufferFor(id)).not.toBe(buffer);
    expect(isJoinedRoom()).toBe(true);
    resetRoomIdentity();
    restoreRoomIdentity(saved);
    expect(bufferFor(id)).toBe(buffer);
    expect(await joinRoom({ id })).toBe(true);
    expect(isJoinedRoom()).toBe(false);
    expect(getRoomId()).toBe(id);
  });

  // A typo'd id used to stay as the room identity, so the next share pointed at it
  // and saveAnnotations refused it as a joined room.
  test('a room that does not exist leaves local work and the room identity alone', async () => {
    const before = getShareUrl();
    respondWith(() => new Response('not found', { status: 404 }));
    expect(await joinRoom({ id: 'room-typo' })).toBe(false);
    expect(operations.value).toEqual([op('L')]);
    expect(activeRoomId.value).toBeNull();
    expect(getShareUrl()).toBe(before);
    expect(canPushSnapshot()).toBe(true);
  });

  test('a body that is not an op list is a failed join', async () => {
    const before = getShareUrl();
    respondWith(() => Response.json({ error: 'nope' }));
    expect(await joinRoom({ id: 'room-odd' })).toBe(false);
    expect(operations.value).toEqual([op('L')]);
    expect(activeRoomId.value).toBeNull();
    expect(getShareUrl()).toBe(before);
  });
});
