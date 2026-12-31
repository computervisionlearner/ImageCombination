// Clone handles before transfer: cancellation must never detach a displayed bitmap.
// Some browsers can share immutable backing storage for an exact bitmap copy.
export async function sendTask(worker, task, cancelled = () => false) {
  if (task.task === 'verify') return worker.postMessage(task);
  const copies = [];
  try {
    for (const image of task.images) {
      copies.push(await createImageBitmap(image));
      if (cancelled()) return;
    }
    worker.postMessage({ ...task, images: copies }, copies);
  } catch {
    if (!cancelled()) worker.postMessage(task);
  } finally {
    for (const copy of copies) copy.close();
  }
}
