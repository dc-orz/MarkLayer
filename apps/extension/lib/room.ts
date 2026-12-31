import { useSignalEffect } from '@preact/signals';
import { host } from './host-config';
import { mergeOps } from './mergeOps';
import { operations } from './ops';
import { connectRoom } from './realtime';
import { reviewRevision } from './review-route';
import { activeRoomId, bufferFor, setAnnotationId } from './room-id';
import { loadAnnotations } from './share';

let joinAttempt = 0;

/** Point this browser at an existing room and fold its ops in. Merged, not assigned:
 * a joiner has usually drawn something already, and replacing it has no undo. */
export async function joinRoom({ id }: { id: string }): Promise<boolean> {
  const attempt = ++joinAttempt;
  const revision = reviewRevision();
  const previous = activeRoomId.peek();
  if (previous === id) return true;
  const remote = await loadAnnotations(id);
  if (!remote || attempt !== joinAttempt || revision !== reviewRevision() || previous !== activeRoomId.peek())
    return false;
  // The first socket snapshot can already be missing an op deleted since the GET.
  if (host.capabilities.drafts) bufferFor(id).known = new Set(remote.map((op) => op.id));
  operations.value = mergeOps({ local: operations.value, remote });
  // Bound only once the room answers: a typo'd id would otherwise become the next share's target.
  setAnnotationId(id);
  return true;
}

/** Binds a room to a live connection for as long as one is set. */
export function useRoomConnection() {
  useSignalEffect(() => {
    const id = activeRoomId.value;
    if (!id) return;
    const buffer = host.capabilities.drafts ? bufferFor(id) : undefined;
    return connectRoom({ roomId: id, origin: host.origin, buffer });
  });
}
