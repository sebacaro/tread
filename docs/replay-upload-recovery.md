# Replay upload recovery

Browser path: `public/tracker.js` authorizes replay and loads `public/replay.js`,
which captures rrweb events, gzip-compresses batches and serially POSTs them to
`/api/replay`. The API checks the project token, rate limit, session, content type
and body limit; `acceptReplayChunk` checks consent, expiry and quota. When optional
object storage is configured, `lib/storage.ts` PUTs the immutable object before
indexing its reference and SHA-256 in Postgres. There is no new storage fallback.

Previously normal uploads had four attempts with only 1/2/4 second waits;
pagehide/keepalive uploads had just one attempt. Failure discarded the queue and
stopped capture. A failure of the initial snapshot could therefore leave zero
chunks while independently ingested clicks and task results survived.

Uploads keep the same compressed Blob and sequence for up to fifteen attempts,
with 1/2/4/8 second waits then 10 second waits (Retry-After is respected up to
10 seconds), including keepalive uploads while the page remains alive. Each
request still times out at 15 seconds; the server already retries object-storage
requests up to three times within its 10 second budget. Fast failures can recover
after an 80 second outage: the next request starts at 85 seconds. Later batches
wait for the initial snapshot upload. Queue memory remains capped at 8 MiB.

Normal finish bounds the entire outstanding replay queue to 120 seconds after
stopping capture, including queued chunks, compression, waits and active requests.
At that deadline pending capture is discarded, an active request is aborted and
an upload_timeout error is reported. Timers depend on browser scheduling; a
suspended tab cannot guarantee wall-clock UI updates. Permanent errors and full
storage still stop capture immediately.

The study task completion is acknowledged and remaining interaction events are
sent before waiting for replay, as before. During the final wait the expanded
study panel announces: “Tus actividades están guardadas. Guardando la grabación…
No cierres esta página. Puede tardar hasta 2 minutos.” The status has role=status.
On success the participant sees the normal thank-you message; on recording
failure they see that activities are saved, the recording is incomplete, and they
can close the page. The two-minute bound is for replay saving; the preceding task
and interaction API requests retain their existing behavior.

An indexed sequence is acknowledged only if its SHA-256 matches the incoming
bytes, including reconciliation after a failed insert. A different payload gets
409 without replacing the original. Existing object PUT reconciliation handles a
lost response by accepting 409 only after reading and comparing identical bytes.
The unique database index still prevents duplicate rows and accounting.

Read path: the app manifest lists chunk metadata; `ReplayPlayer` fetches the
authenticated chunk API, which checks session consent/expiry and reads the stored
reference through the same bounded server retries. A sustained outage remains a
503, not a missing recording. Existing legacy Blob and Postgres reads stay intact.

Deploy the Tread Next application, including its updated public/replay.js and public/study.js.
No separate storage deployment, dependency, migration, environment change or Blob storage is
needed for this retry behavior. Already discarded recordings cannot be recovered. Closing or
reloading the page, browser termination, an outage longer than the retry window or exceeding
the queue limit can still lose pending data; keepalive does not keep JavaScript alive after
page destruction. This change tolerates transient storage failures; it does not repair the
storage service itself.
