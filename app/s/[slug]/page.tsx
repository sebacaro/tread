import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import { Runner } from '@/components/research/runner';
import { fromGuest } from '@/lib/guest-request';
import { limitPublic } from '@/lib/research/http';
import { getLiveStudy } from '@/lib/research/service';

// Public participant link of an Investigación study. No login.
export const instant = false;
export const metadata: Metadata = { title: 'Estudio', robots: { index: false, follow: false } };
// Lets the pinned footer pad the home indicator; without cover the inset stays 0.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

// The demo guest goes through the live study as a preview: the same steps, nothing saved. A
// sign-in that cannot be read also gets the preview, since the write routes refuse it anyway.
// The preview reads the study here instead of through /api/research/public/studies/[slug], so
// it takes the same per-address limit first.
async function guestPreview(slug: string) {
  const requestHeaders = await headers();
  if (!/^[a-f0-9]{24}$/.test(slug) || !await fromGuest(requestHeaders.get('cookie'))) return null;
  // Over the limit, or a missing or stopped study: the participant page, which explains it
  // (its own read of the study takes the same limit).
  return limitPublic({ headers: requestHeaders })
    .then(() => getLiveStudy(slug, { seeded: true }))
    .then(({ study }) => study, () => null);
}

export default async function ParticipantPage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ test?: string }>;
}) {
  await connection();
  const [{ slug }, { test }] = await Promise.all([params, searchParams]);
  const preview = await guestPreview(slug);
  if (preview) return <Runner slug={slug} preview={preview} />;
  return <Runner slug={slug} isTest={test === '1'} />;
}
