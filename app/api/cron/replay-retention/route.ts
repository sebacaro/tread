import { NextResponse } from 'next/server';
import { purgeExpiredReplays } from '@/lib/replay';
import { purgeExpiredAnalytics } from '@/lib/analytics-retention';
import { retryStorageDeletions } from '@/lib/storage-retry';
import { purgeExpiredRateLimits } from '@/lib/rate-limit-store';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  // Rate limit rows first, and caught: a later stage that throws must not skip this one.
  // 500 while expired rows are left or the purge failed.
  const rateLimits = await purgeExpiredRateLimits().catch(() => ({ deleted: 0, remaining: true, failed: true }));
  const result = await purgeExpiredReplays();
  const analytics = await purgeExpiredAnalytics();
  // Stored files queued for deletion: replaced or deleted images, abandoned uploads, orphaned
  // recording objects. 500 while any due one is left, failed or not reached in this call.
  const storage = await retryStorageDeletions();
  return NextResponse.json({ ...result, analytics, storage, rateLimits }, {
    status: result.failed || storage.failed || storage.remaining || rateLimits.remaining ? 500 : 200,
  });
}
