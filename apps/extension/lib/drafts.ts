import { createStore, del, get, set } from 'idb-keyval';
import type { DrawOp } from './types';

export interface DraftStore {
  restore: () => Promise<void>;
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

export function createDraftStore(opts: DraftStoreOptions): DraftStore {
  database ??= createStore('marklayer-drafts', 'drafts');
  const store = database;
  const { key, getOps, setOps, notify, debounceMs = 500 } = opts;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    restore: async () => {
      try {
        const token = generation;
        const saved = await get<DrawOp[]>(key, store);
        if (token !== generation) return;
        if (saved?.length && !getOps().length) {
          setOps(saved);
          notify?.('Draft restored');
        }
      } catch {
        // IndexedDB unavailable — silently continue
      }
    },
    scheduleSave: () => {
      generation++;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        set(key, getOps(), store).catch(() => {});
      }, debounceMs);
    },
    flush: () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      set(key, getOps(), store).catch(() => {});
    },
    clear: () => {
      generation++;
      if (timer) clearTimeout(timer);
      timer = null;
      del(key, store).catch(() => {});
    },
  };
}
