# Tread

Open-source, self-hosted UX research & user testing platform.

Tread lets a team publish prototype tests and research studies, collect participant responses, and review clicks, recordings, and shared reports on infrastructure they run themselves.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fsebacaro%2Ftread&env=DATABASE_URL,DATABASE_URL_UNPOOLED,AUTH_SECRET,CRON_SECRET&envDescription=Neon%20database%20URLs%20%28pooled%20and%20direct%29%2C%20an%20Auth.js%20secret%20and%20a%20cron%20secret.%20After%20the%20first%20deploy%2C%20run%20the%20migrations%20and%20create-admin.&envLink=https%3A%2F%2Fgithub.com%2Fsebacaro%2Ftread%23deploy-to-vercel&project-name=tread&repository-name=tread)

The button needs a Neon database. After the first deploy you run the migrations and `create-admin` yourself, set `NEXT_PUBLIC_APP_URL` and deploy again. When you update Tread, run the migrations before you deploy the new version: until they run, its rate limits refuse every request. See [Deploy to Vercel](#deploy-to-vercel).

## Stack

- Next.js and React
- Neon Postgres, reached through Neon's serverless driver over HTTPS. Local development can use a plain Postgres through a loopback-only bridge (see below).
- Auth.js with email and password, and optional Google sign-in
- Rate limits for sign-in, two-step codes, public studies, reports, the tracker and recordings, kept in the same Postgres database (migration 0032). They apply in every environment, local development included, and fail closed: a database error or a wait over three seconds refuses the request. A request refused that way may still count, and the first one after the database wakes from idle can be refused. Keys are HMACs, under a key derived from `AUTH_SECRET` (or the legacy `NEXTAUTH_SECRET`), of addresses, emails and ids, so no identifier is stored in clear; changing that secret resets every budget. Each new counter row removes a few expired ones, and the daily cron clears the rest.
- Enrolling an account in two-step verification turns off Google sign-in for it: from then on it signs in with email, password and code (or a recovery code) only. An account added on the accounts page has no password; give it one with `npm run create-admin` before it enrolls. The security page says so. See [docs/owner-mfa.md](docs/owner-mfa.md).
- Session recordings and research images in Postgres by default
- A private Vercel Blob store for project screenshots, or an optional external object store for recordings, screenshots and images. Its HTTP protocol is in [docs/object-storage.md](docs/object-storage.md).

## Five-minute start

This setup is for local development. For production, see [Deploy](#deploy).

1. Install Node.js 24 and a local Postgres database. `package.json` pins `24.x`, so Vercel builds with the same major version.
2. Copy the environment template and fill in the required values:

```sh
cp .env.example .env.local
```

Set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `AUTH_SECRET`. For a local database both database URLs can point at the same instance, written with an explicit user name, password and database name, for example `postgres://user:password@127.0.0.1:5432/tread`. Also set `LOCAL_PG_URL` to that same URL and `NEON_LOCAL_PROXY=http://127.0.0.1:4444/sql`.

3. Install dependencies and start the local database bridge. The app only speaks Neon's HTTP protocol, and this bridge translates it for a local Postgres. It is a development tool only: it refuses a Postgres that is not on this machine, has no TLS, and must never be exposed or used in production. It reads `LOCAL_PG_URL` from `.env.local` and listens on `127.0.0.1` only. It answers only requests that carry the same database credentials, so it gives a local process no access that Postgres would not. Leave it running while you use the app. `PROXY_PORT` changes its port from 4444.

```sh
npm ci
npm run db:proxy
```

In a second terminal, migrate and create the owner. Type the password at the hidden prompt.

```sh
npm run db:migrate
npm run create-admin -- owner@example.com owner
```

4. For demo data, first set `NEXT_PUBLIC_APP_URL` in `.env.local` to the origin participants will open. Use a reachable host for remote participants. The seed stores that origin in the Kora prototype URL. Rerun the seed if the origin changes: it moves the prototype to the new origin only while its URL exactly matches the value previously recorded by the seed. Earlier installations without that record keep their existing URL.

```sh
npm run db:seed:demo
```

Then set `DEMO_MODE=true` and `NEXT_PUBLIC_DEMO_MODE=true` in `.env.local`. The demo prototype is `/demo/kora`. The demo prototype, the two demo study links and the demo report link are served only while both flags are on. Each of them, and the guest's email, belongs to one seeded row by its fixed id: a report, study, project or account that holds the same token, slug or email under another id, imported from another installation say, is never served or signed in under it.

The seed refuses to write if any row holding a demo id, link, email or token was not made by the seed. Matching public fields prove nothing: the guest account, the demo project, the demo studies and the demo report carry a mark the seed writes on each row it creates (migration 0030), and any of these rows without the right mark stops the seed, even when its id, email, slug, role and creator are the seed's. Rows made by a seed from before the mark stop it too; if an older seed made them in this database, run `DEMO_SEED_ADOPT=1 npm run db:seed:demo` once: it marks those rows only when every field that seed wrote and an owner has no reason to edit still matches: the account's id, email and viewer role; the project's id, slug, creator, name and study type; each study's id, link, creator and title; and, for the report at the Northwind study, the demo link or no link at all (revoked). Anything else stops it, a report at that study with another link included. The seed never recounts a project's participants: each session it adds is counted by the same database trigger as any visit. Seeded tracker sessions carry a mark only the seed writes; after upgrading from a version without it, the guest sees no demo tracker sessions until you rerun the seed. The rerun marks an unmarked tracker session only if it has a fixed seed ID and matches the old seed row and its four clicks exactly. Other collisions with unrecognized sessions at fixed IDs stop the transaction. Visits with other IDs are preserved and do not block the seed. Existing participants and their children are kept in place. Stopped studies and revoked reports stay closed. The seed creates the guest account once and never changes it. An account with the guest's id or email that the seed did not mark, for example a viewer, editor or owner imported from another installation, stops the seed, which writes nothing. The guest account is always a viewer and cannot be changed or removed on the accounts page; turning the demo flags off is what stops it from signing in.

5. Start the app:

```sh
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Participant links look like `/s/<slug>`. Shared reports look like `/r/<token>`.

## Guest demo

When demo mode is on, the login page offers **Continuar como invitado**. In the dashboard that session is a viewer:

- it sees only the seeded demo projects and studies, and in them only the participants and sessions the seed made: never other data in the same installation, and never what a real visitor left in the demo
- it sees the original demo project and study fields even after an editor changes the live rows
- it cannot create, edit, or delete anything, and its page views write nothing
- it cannot open `/admin` or create access tokens, and a token the guest account holds from before reads only what the guest reads, and only while the demo is on

The rule covers the public links too. Signed in as the guest, a study link (`/s/<slug>`) opens as a preview: the guest goes through the steps and nothing is saved. Every public write (participant answers, tracker sessions, events and recordings) refuses a request that carries the guest's sign-in, and also one that carries a session cookie the server cannot read: expired, signed with another `AUTH_SECRET`, or unreadable at that moment. Such a visitor is asked to sign out or use a private window. The guest's preview reads the study under the same per-address limit as the public study link. For the guest, `/demo/kora` is served without the tracker, so looking at the prototype leaves no session or click. The screen and hotspot lists of the demo prototype are the seed's, and no visitor changes them. On every other project the tracker can only add screens and hotspots to those lists, up to 100 of each, and never removes or replaces one already there. The tracker sends cookies only to its own origin: a prototype served by Tread itself carries the guest's sign-in and is refused, while a prototype on another site cannot reveal who is signed in, so its visits count as anonymous.

Anonymous participants keep answering as on any study. What a real visitor leaves in a demo study or the demo prototype is shown to the team, but not to the guest or on the public demo report, which show only the seeded participants.

The guest and the public demo report show the demo report as the seed made it: no filters, no hidden blocks, no notes. Filters, hidden blocks and notes the team saves on the demo report stay visible to the team only. Revoking the demo report link still takes the public report down.

Turn both demo flags off on any installation that holds real research data.

## Images and links

- Screenshots and research images are stored without their metadata, on every storage path (Vercel Blob, the object store and Postgres): Tread keeps only the bytes needed to draw the image, so EXIF, GPS, XMP, ICC profiles, comments, text chunks and embedded thumbnails are dropped. What is kept is rebuilt from its fixed fields (a JPEG's JFIF header without its thumbnail, a WebP's canvas and animation headers, a GIF's frame timing and loop count), so nothing can ride along in it. A PNG's pixel data, and each APNG frame's, is decompressed, refused unless it is exactly the size its header gives, cleared of the unused bits at the end of each row and compressed again, so nothing after the compressed stream or past the last pixel survives; its transparency, background and significant-bits chunks are kept only at the size its color type gives. An indexed PNG keeps only the palette entries its bit depth can address (two for 1 bit, up to 256 for 8), with transparency and background never past them; entries in that range that no pixel uses are kept. A truecolor or grayscale PNG loses its palette, which only suggests colors. A PNG may ask for at most 64 MiB of decompressed pixels, about a million rows and 1024 animation frames, checked before anything is decompressed; the work runs in slices and in zlib's thread pool, so other requests keep running meanwhile. The compressed image data of a JPEG, GIF or WebP is copied as it came: only their containers are rebuilt. A JPEG keeps its orientation. PNG, JPEG, GIF and WebP are accepted; AVIF is refused, because its metadata cannot be removed without an image library. Images stored before this rule keep what they carried; upload them again to clean them.
- One rule keeps stored files and the database in step (migration 0031). A file is written only under an upload hold: one per file, owned by the upload that took it, for an hour (five minutes for a recording chunk, whose store calls give up after 10 seconds). A second upload of the same file, such as a retried recording chunk, is refused while the first holds it. The database statement that saves a reference to a file removes its hold, and refuses a file whose deletion has begun. The statement that drops a reference (a screenshot or logo replaced, a project, study, publication or recording deleted, an image left without its study) lists the file in that same statement: triggers on every table that names a file do both. A file is deleted from storage only after a claim that finds, under a lock per file, no row pointing at it and no upload holding it. From that claim on the file is doomed: no reference or upload of it is accepted again, even when the store refuses the delete or its answer is lost, and the delete is retried until the store confirms it. A deleted file stays listed as such for a week. A file whose reference is never saved is deleted once its hold expires; a recording chunk whose upload failed waits ten minutes for the tracker's retry. Withdrawing a recording first closes its consent, so no upload can hold a new object of it; then its chunk rows go, then each object, from the object store or, for older recordings, from Blob with the recordings' own token (`REPLAY_BLOB_READ_WRITE_TOKEN`); without it those deletes fail and stay queued, never falling back to another store's token. The withdrawal is confirmed only once no object of the session is left to delete and no upload holds one; until then it answers `503`, and the request or the retention route retries it. A participant can always withdraw: only the demo guest's sign-in is refused, not one that has expired or cannot be read. Session ids are matched in any letter case. A claim never waits for a lock: a file another statement has locked is left for the next try. The daily retention route works through the list until it is empty or about 20 seconds have passed, a store call already started included, and answers `500` while any due file is left on it, failed or not yet reached.
- Upload and JSON size limits hold before the body is in memory: a declared `Content-Length` over the limit is refused unread, and a body sent without one is cut as soon as it passes the limit. Research images kept in Postgres (without object storage) share a 100 MiB cap that concurrent uploads cannot pass together.
- A prototype URL must be `http` or `https`, with a host, without a user name or password, and at most 2048 characters. `/share/<slug>` never redirects to a stored URL that breaks this rule.
- A participant's `return_to` is followed only when it has the origin of `PARTICIPANT_RETURN_URL` and no user name or password, both in `/share` and in the tracker. See [docs/participant-return.md](docs/participant-return.md).

## Deploy

Get and share Tread through git: clone it, and push your changes to a remote. Do not pass around a zip or tar of a working folder. An archive can carry the user name of whoever made it, local paths and files git ignores, such as `.env.local`.

### Before you publish commits

Every commit records an author and a committer, each with a name, an email address, a date and a time zone. Anyone who can read the repository can read them. Git takes the name and email from your configuration, and the time zone from your computer's clock.

Check what your commits will record, and what the commits you are about to push already record:

```sh
git config user.name
git config user.email
git log --format='%h author: %an <%ae> %ad | committer: %cn <%ce> %cd' --date=iso-strict origin/main..HEAD
```

Leave out `origin/main..HEAD` to list every commit, for example before you publish a repository for the first time.

Set the name and email for this repository only, without touching your global configuration:

```sh
git config user.name 'Tread maintainers'
git config user.email 'maintainers@example.com'
```

Use a name and address you are happy to publish. A hosting service may offer a private no-reply address for this.

To record times in UTC rather than your local zone, set `TZ` when you commit:

```sh
TZ=UTC git commit
```

Fix commits that are not pushed yet. For the last commit:

```sh
TZ=UTC git commit --amend --reset-author --no-edit
```

`--reset-author` takes the name, email and current time from the settings above for both the author and the committer. For older unpushed commits, rewrite each one from the first commit to fix:

```sh
TZ=UTC git rebase --exec 'git commit --amend --reset-author --no-edit' <commit before the first to fix>
```

Run the `git log` command again before you push. Commits that are already public keep what they recorded: rewriting them changes their ids, needs a force push, and does not remove copies that others already fetched.

Tread is meant to be self-hosted. Deploy it to Vercel, or run `npm run build` and `npm start` on your own host.

Configure proxy, hosting and database logs to omit raw URLs, query strings, SQL bindings, request bodies and authorization headers. Report tokens also occur in URL paths.

Database, on any host:

- Production needs a Neon database. `lib/db.ts` sends every query through Neon's serverless driver as HTTPS requests to `https://api.<rest of the DATABASE_URL host>/sql`, and `npm run db:migrate` connects to a non-local database through Neon's WebSocket proxy. A plain Postgres server does not answer either protocol.
- Another service that implements Neon's HTTP SQL and WebSocket protocols at those addresses could stand in for Neon, but Tread does not ship, document or test one.
- `scripts/local-neon-proxy.mjs` (`npm run db:proxy`) is not that service. It only serves local development, and the app ignores `NEON_LOCAL_PROXY` unless it points at `127.0.0.1` or `localhost`.
- Set `DATABASE_URL` to the pooled connection string and `DATABASE_URL_UNPOOLED` to the direct one, and run migrations against the direct one.

On your own host:

- Set `AUTH_URL` to the public origin, for example `https://tread.example.com`. Without it, or `AUTH_TRUST_HOST=true`, Auth.js refuses sign-in requests outside a platform it recognizes.
- Run Tread behind a reverse proxy that terminates HTTPS and appends the client address to `X-Forwarded-For`, and set `TRUST_PROXY=true`. Rate limits then use the last entry of that header, with IPv6 addresses counted by /64. Without `TRUST_PROXY=true` (and outside Vercel, which sets the header itself) the header is ignored, because Next.js passes on whatever a client sent: every visitor then shares one per-address budget, so sign-in and the tracker soon answer 429. Never set it without such a proxy, or a client can pick a new address for every request.
- In production Tread logs one warning per process when it ignores the header and every visitor shares that budget. On Vercel it trusts the header through the `VERCEL=1` system variable, so keep the project setting that exposes system environment variables turned on (it is on by default).

Retention, on any host:

- Expired recordings are deleted only when `GET /api/cron/replay-retention` runs. That route answers only `Authorization: Bearer <CRON_SECRET>`. Without `CRON_SECRET` it refuses every call, and nothing expired is ever deleted.
- Analytics retention is off by default, and setting `ANALYTICS_RETENTION_DAYS` (30 to 3650) alone deletes nothing: the route then runs a dry run that only counts and logs. It deletes only when `ANALYTICS_RETENTION_DRY_RUN` is exactly `false`; empty, as in `.env.example`, or any other value keeps the dry run. Even then it removes only click events and mouse-grid cells, at most 2,500 of each per call, from sessions that finished more than that many days ago in stopped projects that no live study references. Session rows, recordings, research answers and the data of active projects stay, and a large backlog takes many calls.
- Set `CRON_SECRET` to a long random value, for example the output of `openssl rand -hex 32`.
- Deleting a recording kept in Postgres deletes its rows, but your database provider's history, point-in-time restore and backups keep those bytes until their own retention window ends. Set that window to what you promise participants.
- Upgrading from a version before migration 0028: the deletion queue knows only the recordings that still have a chunk row or a queue entry. An object an older version failed to delete after removing its row is not found. Once, compare a listing of the recordings' Blob store (or object store) under `replay/` with `analytics.replay_chunks` and delete what no row names.
- On your own host, call the route at least once a day from a scheduler, for example `curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://tread.example.com/api/cron/replay-retention`.

On Vercel, import your copy of this repository as a new project, or use the button or the CLI below. Set the required environment variables, `CRON_SECRET` included, before the first deploy, and run migrations against the unpooled database URL. `vercel.json` schedules the retention route every day at 05:00 UTC on the production deployment, and Vercel sends `CRON_SECRET` in that header.

### Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fsebacaro%2Ftread&env=DATABASE_URL,DATABASE_URL_UNPOOLED,AUTH_SECRET,CRON_SECRET&envDescription=Neon%20database%20URLs%20%28pooled%20and%20direct%29%2C%20an%20Auth.js%20secret%20and%20a%20cron%20secret.%20After%20the%20first%20deploy%2C%20run%20the%20migrations%20and%20create-admin.&envLink=https%3A%2F%2Fgithub.com%2Fsebacaro%2Ftread%23deploy-to-vercel&project-name=tread&repository-name=tread)

The button copies [github.com/sebacaro/tread](https://github.com/sebacaro/tread) to your Git account as a new repository named `tread`, and creates a Vercel project from it. If that repository name is taken in your account, for example because you already have a fork, use the CLI path below instead. The button asks for these variables. Enter their values in Vercel; never put them in a URL or a commit:

- `DATABASE_URL`: the pooled Neon connection string (its host contains `-pooler`).
- `DATABASE_URL_UNPOOLED`: the direct Neon connection string, used by migrations.
- `AUTH_SECRET`: for example the output of `openssl rand -base64 32`.
- `CRON_SECRET`: for example the output of `openssl rand -hex 32`.

It requires a Neon database: a plain Postgres server does not work in production (see Database above). The button asks for its URLs, so create the database first, in the Neon console, and copy both connection strings from its connection details: pooled for `DATABASE_URL`, direct for `DATABASE_URL_UNPOOLED`.

#### From the command line

Instead of the button, deploy a clone with the [Vercel CLI](https://vercel.com/docs/cli). The Marketplace integration creates the database and sets its variables in the project:

```sh
git clone https://github.com/sebacaro/tread.git && cd tread
vercel project create tread
vercel link --yes --project tread
vercel integration add neon --no-env-pull   # sets DATABASE_URL and DATABASE_URL_UNPOOLED
openssl rand -base64 32 | tr -d '\n' | vercel env add AUTH_SECRET production
openssl rand -hex 32 | tr -d '\n' | vercel env add CRON_SECRET production
vercel deploy --prod
```

- `vercel env add` reads the value from stdin, so the secrets appear in no argument and no file. `--no-env-pull` keeps the database credentials out of a local `.env.local`. `vercel link` may still write one with a short-lived `VERCEL_OIDC_TOKEN`; git ignores it.
- `vercel.json` sets the framework to `nextjs`. Without it, a project created by name gets the "Other" preset, the build succeeds and every route answers 404.
- The Neon integration also sets about 25 other variables (`POSTGRES_*`, `PG*`, `NEON_*`, `AWS_*`). Tread reads only `DATABASE_URL` and `DATABASE_URL_UNPOOLED` and ignores the rest.

#### After the first deploy

The deploy does not prepare the database. Afterwards, from a clone, run the migrations against the direct URL and create the first owner. With the Marketplace integration, copy both URLs from the database's page under Storage in the Vercel dashboard, or from the Neon console. `read -rs` takes each URL without showing it, so its password stays out of your shell history:

```sh
npm ci
read -rs DATABASE_URL_UNPOOLED && export DATABASE_URL_UNPOOLED   # paste the direct Neon URL
npm run db:migrate
read -rs DATABASE_URL && export DATABASE_URL                     # paste the pooled Neon URL
npm run create-admin -- owner@example.com owner
```

Variables set in the shell take precedence over `.env.local`. Until the migrations run, the app cannot sign anyone in.

- `create-admin` asks for the password on a terminal, hidden, and accepts it from nowhere else, so this step cannot run unattended.
- Against Neon, `db:migrate` and `create-admin` may print a `pg-connection-string` security warning about `sslmode=require`. It says that mode is checked as `verify-full`, which is stricter; nothing needs changing.

Then set `NEXT_PUBLIC_APP_URL` in the Vercel project to the origin participants will open, for example `https://<project>.vercel.app` or your own domain, and deploy again (`printf '%s' https://<project>.vercel.app | vercel env add NEXT_PUBLIC_APP_URL production`, then `vercel deploy --prod`). It is fixed at build time: until that new deploy, the tracker snippet and the participant links point at `http://localhost:3000` and work for nobody. It is not in the button's list, because the origin is not known before the first deploy. Optional settings, such as screenshots in Blob (`BLOB_READ_WRITE_TOKEN`), object storage, Google sign-in and two-step verification, are listed in `.env.example`.

If the owner's correct password gets "Correo o contraseña incorrectos." on a new deploy, check that the migrations ran, 0032 included. Without the rate limit table, production refuses every password sign-in with that same message, and only the function logs show the database error.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm test` | Automated tests |
| `npm run lint` | Lint |
| `npm run db:proxy` | Development only: HTTP bridge to a local Postgres, never for production |
| `npm run db:migrate` | Apply SQL migrations |
| `npm run create-admin` | Create or update an account |
| `npm run db:seed:demo` | Load fictional demo studies |

The scripts that write to a database (`db:migrate`, `create-admin`, `db:seed:demo` and the `verify-*` scripts) refuse a `DATABASE_URL` whose query string sets anything but `sslmode`, `channel_binding`, `connect_timeout` or `application_name`: a `host`, `port`, `user`, `dbname` or `options` there would change which server or account they reach.

Tests that create, wipe or drop databases run only when `RESEARCH_TEST_PG_URL` (any local server) or `SECURITY_TEST_DATABASE_URL` (a database named `security_disposable`) is set. Both must point at a Postgres on this machine and have no query string at all. The HTTP bridge tests require an explicit user and password in RESEARCH_TEST_PG_URL.

`scripts/load-survey.mjs` loads a local app with test participants. Before the first one, it writes a probe study to its `DATABASE_URL` and requires the running app to serve it; an app on any other database is refused. The probe is deleted afterwards. The app applies its rate limits in development too: participants from one address share the 100 requests per minute of the public routes, and the sessions and answers of one study share 3,000 per minute, so a large run gets 429 answers, which it counts as errors.

## Author

[Sebastián Caro](https://github.com/sebacaro)

## License

Tread is licensed under the GNU Affero General Public License v3.0. See [LICENSE](LICENSE). Bundled third-party code and its licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
