import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { DrawOp } from '@marklayer/types/ops';

/**
 * IndexedDB does not exist in the test DOM, and the store is what the debounce
 * and the restore guard are written around - so stand it in rather than skip them.
 */
const db = new Map<string, DrawOp[]>();
let getImpl: (key: string) => Promise<DrawOp[] | undefined> = async (key) => db.get(key);

mock.module('idb-keyval', () => ({
  createStore: () => ({ name: 'test-store' }),
  get: (key: string) => getImpl(key),
  set: async (key: string, value: DrawOp[]) => {
    db.set(key, value);
  },
  del: async (key: string) => {
    db.delete(key);
  },
}));

const { createDraftStore } = await import('./drafts');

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

const harness = ({ initial = [] as DrawOp[], debounceMs = 5 } = {}) => {
  let ops = initial;
  const notices: string[] = [];
  const store = createDraftStore({
    key: 'ml-draft-test',
    getOps: () => ops,
    setOps: (next) => {
      ops = next;
    },
    notify: (m) => notices.push(m),
    debounceMs,
  });
  return {
    store,
    notices,
    replace(next: DrawOp[]) {
      ops = next;
    },
    get ops() {
      return ops;
    },
  };
};

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  db.clear();
  getImpl = async (key) => db.get(key);
});

describe('createDraftStore', () => {
  test('restores a saved draft onto an empty canvas', async () => {
    db.set('ml-draft-test', [op('a')]);
    const h = harness();
    await h.store.restore();
    expect(h.ops).toEqual([op('a')]);
    expect(h.notices).toEqual(['Draft restored']);
  });

  test('does not clobber work already on the canvas', async () => {
    // The user has drawn since the page loaded; the older draft loses.
    db.set('ml-draft-test', [op('saved')]);
    const h = harness({ initial: [op('live')] });
    await h.store.restore();
    expect(h.ops).toEqual([op('live')]);
    expect(h.notices).toEqual([]);
  });

  test('a stroke made during restore stays after earlier ink, including after a flush and reload', async () => {
    const ink: DrawOp = {
      id: 'ink',
      tool: 'pen',
      color: '#000',
      lineWidth: 2,
      compositeOperation: 'source-over',
      points: [
        { x: 4, y: 8 },
        { x: 5, y: 10 },
      ],
    };
    const eraser: DrawOp = { ...ink, id: 'erase', tool: 'eraser', compositeOperation: 'destination-out' };
    db.set('ml-draft-test', [ink]);
    const h = harness();
    const loading = h.store.restore();
    h.replace([eraser]);
    h.store.scheduleSave();
    h.store.flush();
    await loading;
    expect(h.ops).toEqual([ink, eraser]);
    const reloaded = harness();
    await reloaded.store.restore();
    expect(reloaded.ops).toEqual([ink, eraser]);
  });

  test('returning during restore keeps the live copy of an overlapping op and restores the missing ones', async () => {
    db.set('ml-draft-test', [op('first'), op('edited'), op('last')]);
    const live = { ...op('edited'), color: '#fff' };
    const h = harness({ initial: [live] });
    await h.store.restore(true);
    expect(h.ops).toEqual([op('first'), live, op('last')]);
  });

  test('clear cancels a flush still waiting on the initial read', async () => {
    db.set('ml-draft-test', [op('first')]);
    const h = harness();
    const loading = h.store.restore();
    h.replace([op('second')]);
    h.store.scheduleSave();
    h.store.flush();
    h.replace([]);
    h.store.clear();
    await loading;
    expect(h.ops).toEqual([]);
    expect(db.has('ml-draft-test')).toBe(false);
  });

  test('says nothing when there is no draft, or an empty one', async () => {
    const h = harness();
    await h.store.restore();
    expect(h.notices).toEqual([]);

    db.set('ml-draft-test', []);
    await h.store.restore();
    expect(h.notices).toEqual([]);
  });

  test('swallows an unavailable store rather than throwing into the caller', async () => {
    // Private browsing, or site data blocked: `restore` runs at startup, so a
    // rejection here would take the whole content script down.
    getImpl = async () => {
      throw new Error('IndexedDB disabled');
    };
    const h = harness();
    await h.store.restore();
    expect(h.ops).toEqual([]);
    expect(h.notices).toEqual(['Local drafts unavailable. Save your work before reloading.']);
  });

  test('coalesces a burst of saves into one write of the latest ops', async () => {
    let ops = [op('a')];
    const store = createDraftStore({
      key: 'ml-draft-test',
      getOps: () => ops,
      setOps: () => {},
      debounceMs: 20,
    });
    store.scheduleSave();
    ops = [op('a'), op('b')];
    store.scheduleSave();
    ops = [op('a'), op('b'), op('c')];
    store.scheduleSave();

    expect(db.get('ml-draft-test')).toBeUndefined();
    await tick(40);
    // The write reads the ops at flush time, so it lands on the final state.
    expect(db.get('ml-draft-test')).toEqual(ops);
  });

  test('flush writes a pending save now, and writes nothing when none is pending', async () => {
    const store = createDraftStore({
      key: 'ml-draft-test',
      getOps: () => [op('a')],
      setOps: () => {},
      debounceMs: 5000,
    });
    store.flush();
    await tick(0);
    expect(db.get('ml-draft-test')).toBeUndefined();

    store.scheduleSave();
    store.flush();
    await tick(0);
    expect(db.get('ml-draft-test')).toEqual([op('a')]);
  });

  test('clearing a page cancels both an in-flight restore and a debounced save', async () => {
    db.set('ml-draft-test', [op('old')]);
    const h = harness();
    const loading = h.store.restore();
    h.store.clear();
    await loading;
    expect(h.ops).toEqual([]);
    expect(h.notices).toEqual([]);
    h.store.scheduleSave();
    h.store.clear();
    h.store.flush();
    await tick(10);
    expect(db.has('ml-draft-test')).toBe(false);
  });

  test('clears the saved draft', async () => {
    db.set('ml-draft-test', [op('a')]);
    harness().store.clear();
    await tick(5);
    expect(db.has('ml-draft-test')).toBe(false);
  });
});
