import { NextResponse } from 'next/server';
import { purgeExpiredReplays } from '@/lib/replay';
import { purgeExpiredAnalytics } from '@/lib/analytics-retention';
import { retryStorageDeletions } from '@/lib/storage-retry';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const result = await purgeExpiredReplays();
  const analytics = await purgeExpiredAnalytics();
  // Stored files queued for deletion: replaced or deleted images, abandoned uploads, orphaned
  // recording objects. 500 while any due one is left, failed or not reached in this call.
  const storage = await retryStorageDeletions();
  return NextResponse.json({ ...result, analytics, storage }, { status: result.failed || storage.failed || storage.remaining ? 500 : 200 });
}
