// Retries the queued deletions of stored images and recording objects (lib/storage-deletions.ts), from the daily
// retention route. Each entry is settled by the same code that deletes it in a request, chosen by
// the kind the queue recorded: recordings, old Blob ones included, use the recordings' store.
import { releaseScreenshots } from '@/lib/projects';
import { isResearchImage, removeUnusedImages } from '@/lib/research/images';
import { releaseReplayObjects } from '@/lib/replay';
import { dueDeletions, pendingDeletions, sweepQueue, type FileKind } from '@/lib/storage-deletions';

const SCREENSHOT_ROUTE = '/api/screenshots/';

async function retry({ url, kind }: { url: string; kind: FileKind }, signal: AbortSignal) {
  if (kind === 'replay') return releaseReplayObjects([url], signal);
  const name = url.startsWith(SCREENSHOT_ROUTE) ? url.slice(SCREENSHOT_ROUTE.length) : null;
  return name && await isResearchImage(name) ? removeUnusedImages([name], signal) : releaseScreenshots([url], signal);
}

/**
 * Works through every due entry, a batch at a time, until none is left or the time runs out.
 * Each entry is tried at most once per call: a failed one moves to the end of the queue, and the
 * loop stops when a batch holds only entries it already tried. remaining counts the due entries
 * still queued afterwards, failed ones included, so the route reports an error while any is left.
 * The budget also bounds a store call already started: it is aborted at the deadline, and its
 * entry stays queued for the next run. The queue's own statements never wait on a lock: a claim
 * or sweep that finds a file locked elsewhere leaves it for the next run.
 */
export async function retryStorageDeletions({ batch = 100, budgetMs = 20_000 } = {}) {
  const deadline = Date.now() + budgetMs;
  await sweepQueue();
  const tried = new Set<string>();
  let failed = 0;
  while (Date.now() < deadline) {
    const fresh = (await pendingDeletions(batch)).filter((entry) => !tried.has(entry.url));
    if (!fresh.length) break;
    for (const entry of fresh) {
      if (Date.now() >= deadline) break;
      tried.add(entry.url);
      failed += await retry(entry, AbortSignal.timeout(Math.max(1, deadline - Date.now())));
    }
  }
  return { attempted: tried.size, failed, remaining: await dueDeletions() };
}
