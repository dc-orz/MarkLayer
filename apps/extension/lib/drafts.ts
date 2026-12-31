import { createStore, del, get, set } from 'idb-keyval';
import type { DrawOp } from './types';

export interface DraftStore {
  restore: (resume?: boolean) => Promise<void>;
  scheduleSave: () => void;
  /** Write the pending save now, instead of when its debounce fires — for a page going away. */
  flush: () => void;
  /** Fire-and-forget. */
  clear: () => void;
}

export interface DraftStoreOptions {
  /** A store belongs to the page that opened it, even during navigation. */
  key: string;
  getOps: () => DrawOp[];
  setOps: (ops: DrawOp[]) => void;
  notify?: (message: string) => void;
  debounceMs?: number;
}

let database: ReturnType<typeof createStore> | undefined;

/** Replay saved ink before new strokes. An edit keeps its place in the drawing order. */
function mergeDraft(saved: DrawOp[] | undefined, live: DrawOp[]): DrawOp[] {
  if (!saved?.length) return live;
  if (!live.length) return saved;
  const byId = new Map(saved.map((op) => [op.id, op]));
  for (const op of live) byId.set(op.id, op);
  return [...byId.values()];
}

export function createDraftStore(opts: DraftStoreOptions): DraftStore {
  database ??= createStore('marklayer-drafts', 'drafts');
  const store = database;
  const { key, getOps, setOps, notify, debounceMs = 500 } = opts;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading: Promise<DrawOp[] | undefined> | undefined;
  let warned = false;
  const warn = () => {
    if (!warned) notify?.('Local drafts unavailable. Save your work before reloading.');
    warned = true;
  };

  async function write() {
    // Navigation swaps the canvas immediately after flush. Capture this page's ops before waiting.
    const live = getOps();
    const token = generation;
    try {
      const saved = reading ? await reading : undefined;
      if (token === generation) await set(key, mergeDraft(saved, live), store);
    } catch {
      warn();
    }
  }

  return {
    restore: async (resume = false) => {
      if (!resume && getOps().length) return;
      let current: typeof reading;
      try {
        current = get<DrawOp[]>(key, store);
        reading = current;
        const saved = await current;
        if (reading === current && saved?.length) {
          setOps(mergeDraft(saved, getOps()));
          notify?.('Draft restored');
        }
      } catch {
        warn();
      } finally {
        if (reading === current) reading = undefined;
      }
    },
    scheduleSave: () => {
      generation++;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void write();
      }, debounceMs);
    },
    flush: () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      void write();
    },
    clear: async () => {
      generation++;
      reading = undefined;
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        await del(key, store);
      } catch {
        warn();
      }
    },
  };
}
