# External object storage

Tread can keep session recordings, project screenshots and research images in any HTTP
object store that implements the small protocol below. It is optional. Without it,
recordings and research images stay in Postgres and screenshots go to a private Vercel Blob
store.

Turn it on by setting both variables:

```sh
OBJECT_STORAGE_URL=https://storage.example.com
OBJECT_STORAGE_TOKEN=<32 to 256 characters from A-Z a-z 0-9 _ ->
```

`OBJECT_STORAGE_URL` must use HTTPS. Plain HTTP is accepted only for `localhost` or
`127.0.0.1`. It must not contain credentials, a query string or a fragment. Any path is kept
as the base, and a trailing slash is ignored.

## Requests

Every request goes to `{OBJECT_STORAGE_URL}/objects/{key}` and carries
`Authorization: Bearer {OBJECT_STORAGE_TOKEN}`. Redirects are treated as errors.

Keys are relative paths made of letters, digits, `.`, `_`, `-` and `/`. Tread writes:

- `replay/{projectId}/{sessionId}/{seq}.json.gz` for recording chunks
- `screenshots/{timestamp}-{uuid}.{png|jpg|gif|webp}` for screenshots and research images. Tread removes their metadata before the upload. Keys ending in `.avif` were written before AVIF uploads were refused and are still read.

Objects are immutable: Tread never writes different bytes to an existing key. Bodies are at
most 5 MB.

| Method | Body | Success | Other replies the store must use |
| --- | --- | --- | --- |
| `PUT` | the object bytes | `201 Created` | `409 Conflict` when the key already exists, whatever its content. `507 Insufficient Storage` when full. |
| `GET` | none | `200 OK` with the exact bytes | `404 Not Found` when the key does not exist. |
| `DELETE` | none | `204 No Content`, also when the key does not exist | |

Any reply must answer `401` or `403` for a missing or wrong token.

## How Tread reacts

- After a `409` on `PUT`, Tread reads the key back. Identical bytes count as success, since an
  earlier attempt may have stored them. Different bytes are an error.
- `507` is reported to the admin as "storage full" and is not retried.
- Before any `PUT`, Tread takes the key's upload hold (`app.storage_holds`): one per key, owned
  by that upload, for an hour (five minutes for a recording chunk). A second upload of the same
  key is refused while the first holds it, and a recording's hold is refused once the recording
  is withdrawn. Saving the reference
  in the database removes the hold in the same statement, for screenshots, research images and
  recording chunks alike. A reference to a key whose deletion has begun is refused. An upload
  that ends without its reference drops only its own hold; its key is deleted after a grace
  period (ten minutes for a recording chunk, which the tracker may retry), and a key whose hold
  simply expires is deleted then.
- When a reference is dropped, the same statement lists its key in `app.storage_deletions`
  (database triggers, migration 0031), with its kind: a recording object or another file. Tread
  sends the `DELETE` only after claiming the key: under a lock per key, no row points at it and
  no upload holds it. The claim dooms the key: from then on no reference or upload of it is
  accepted, even if the `DELETE` fails or its answer is lost, and the `DELETE` is retried until
  the store answers with success. The key then stays listed as deleted for a week. A key in use
  again before any claim leaves the list. Recordings made while Vercel Blob was the store are
  listed as recordings too, and deleted from Blob with `REPLAY_BLOB_READ_WRITE_TOKEN`. Without
  that token those deletes fail and stay queued; Tread never falls back to another Blob token.
- No claim waits for a lock: a key another statement has locked is left for the next try, and
  the housekeeping (expired holds, week-old entries) skips locked rows too. The daily retention
  route (`/api/cron/replay-retention`) works through the due keys in batches for up to about
  20 seconds, aborting a request still running at that point, and answers `500` while any due
  key is left, failed or not yet reached.
- Any other `5xx`, a timeout or a network error is retried twice, after 300 ms and 900 ms.
  Recording requests give up after 10 seconds in total, screenshot requests after 45 seconds.
- Every other status is treated as the store being unavailable. The token never appears in
  errors or logs.

The store needs no listing, metadata or range requests. A reference implementation is any
server that maps keys to files on disk, refuses keys containing `..`, writes each file
atomically and checks the bearer token in constant time.
