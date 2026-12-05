# UTPlace

A campus-only take on r/place: a shared pixel canvas where signed-in students place one pixel per cooldown and see everyone's pixels appear live.

## Stack

| Piece | Tech | Where |
| --- | --- | --- |
| Frontend | React 19 + Vite + TypeScript | `apps/web` |
| Backend | Fastify + WebSockets (Node/TS) | `apps/server` |
| Data | Redis (canvas bitfield, cooldowns, sessions, pub/sub) | `docker-compose.yml` |
| Accounts | Supabase Auth (email + password, confirm once) | Supabase dashboard |
| History | Supabase Postgres (`profiles`, `pixel_events`, `region_events`, `canvas_snapshots`, `reports`, `mod_actions`) | `supabase/migrations` |
| Shared types | constants, palette, zod schemas | `packages/shared` |

## How it works

```
Browser (React)                     Server (Fastify)                       Redis
 ├─ GET /api/canvas  ─────────────► read whole canvas ──────────────────► GET canvas (binary)
 ├─ draws pixels on a <canvas>
 ├─ opens WS /ws  ◄──────────────── broadcasts {x,y,color} to all sockets ◄─ SUBSCRIBE pixels
 └─ POST /api/pixel ──────────────► check session → check cooldown ──────► SET cooldown:<user> NX EX 300
                                    write pixel ─────────────────────────► BITFIELD canvas SET u4 #i color
                                    publish ─────────────────────────────► PUBLISH pixels
```

- **Canvas:** one Redis string used as a bitfield, 4 bits per pixel (16 colors). 500×500 is 125 KB and 1000×1000 is 500 KB. The browser downloads it once, then applies live updates from the WebSocket.
- **Canvas download** (`apps/server/src/routes/canvas.ts`): `/api/canvas` is gzipped when the browser accepts it, and the compressed copy is cached until the board changes. It also has a weak ETag (a hash of the size and the bytes) with `cache-control: no-cache`, so the browser checks it again each time and an unchanged board comes back as an empty 304.
- **No missed pixels at load** (`apps/web/src/App.tsx`): the page opens the socket first and downloads the canvas each time the socket opens (first load, reconnect, account switch) or the canvas is resized. Pixel and region messages that arrive while the download is in flight are held and applied on top of it, so no pixel is lost between the download and the live feed. If the socket hasn't opened after 5 s, the board loads anyway.
- **Reconnects** (`apps/web/src/lib/socket.ts`): after a drop, the first retry waits 1–3 s at random, and later retries back off exponentially with jitter. This spreads out the wave of reconnects and canvas reloads after a deploy.
- **Shareable links** (`apps/web/src/lib/viewUrl.ts`, `CanvasView.tsx`): the URL keeps `?x=&y=&zoom=`, the board pixel at the middle of the view and the zoom level. It updates 300 ms after you stop panning or zooming, without adding history entries. A page opened with those params starts centered there, with out-of-range values clamped to the board. The **Copy link to this spot** button at the board's bottom-right copies the link. If the clipboard is blocked, the button says to copy from the address bar.
- **Cooldown:** `SET cooldown:<userId> 1 NX EX <seconds>` checks and starts the cooldown in one atomic command.
- **Auth (Supabase email + password):** students sign up with an `@<ALLOWED_EMAIL_DOMAIN>` address and confirm it once by email. After that, signing in sends no email. The browser signs in with Supabase and posts the access token to `POST /auth/exchange`. The server verifies the token, checks that the email is confirmed and on the allowed domain, and sets its own signed session cookie (stored in Redis for 30 days). Password resets go through Supabase's email link.
- **Turning email confirmation off and on:** if confirmation emails can't be delivered, turn off **Authentication → Sign In / Providers → Email → Confirm email** in Supabase. Also set `VITE_EMAIL_CONFIRMATION=off` in the web env and rebuild, which hides password reset because it needs email too. New sign-ups are then confirmed right away and logged straight in, and the server still checks the domain. To turn confirmation back on, reverse both steps. Accounts created while confirmation was off never proved they own their inbox. You can find them by `created_at` in `auth.users`.
- **Postgres (Supabase):** the server connects directly through the transaction pooler (`DATABASE_URL`, `apps/server/src/db.ts`). `/auth/exchange` creates a `profiles` row on first sign-in and refuses banned users, and `/api/pixel` also checks the ban. Every placed pixel is appended to `pixel_events` after it goes live; a failed insert is logged and doesn't fail the request. Both tables have RLS on with no policies, so only the server can reach them.
- **Pixel hover:** hovering the board shows the pixel's coordinates. For admins it also calls `GET /api/admin/pixel?x=&y=` after the cursor rests for 250 ms. That returns the last 5 placements at that spot, with email or display name and time, merged from `pixel_events` and `region_events` (admin fills are recorded there so an overwritten placer isn't blamed). Results are cached in the browser and dropped when a live update touches that pixel. Note: the base `profiles` and `pixel_events` tables were created in the Supabase dashboard and aren't in `supabase/migrations` yet.
- **Abuse checks (botting, alternate accounts):** sign-up refuses `+tag` addresses (`eid+x@…` reaches the same inbox, so it would allow unlimited accounts). Signed-in requests record the account's IP and user agent in `client_sightings`, at most once an hour per combination (throttled in Redis), and rows are deleted 90 days after they were last seen. Admin panel → **Suspicious accounts** (`GET /api/admin/suspicious`, `apps/server/src/abuse.ts`) lists accounts with long runs of placements right as the cooldown ends, or placements in 16+ hours of one day, and IPs shared by 2–8 accounts (busier IPs are campus Wi-Fi). These are leads for a person to review; nothing is banned automatically. In production set `TRUST_PROXY` to the number of proxies in front of the server, or every IP will be the proxy's.
- **Moderation** (admin panel, `apps/server/src/moderation.ts`):
  - **Reports:** chat reports, filed by users or automatically by the profanity and spam filters, copy the message text into `reports.message_text` (Redis forgets messages after an hour). The **Reports** tile (`GET /api/admin/reports`, `POST /api/admin/reports/:id/resolve`) lists open, actioned and dismissed reports. An open report can be dismissed, or its author muted or banned. A ban also closes that user's other open reports.
  - **Users:** look someone up by email or display name (`GET /api/admin/users?q=`), then ban or unban them, mute or unmute them in chat, change their role, or revert their pixels. A ban sets `profiles.banned`, logs the user out of every session, and closes their sockets on every instance (a `kick` message over Redis pub/sub; the page then shows itself signed out). Admins can make mods; only the owner (`OWNER_USER_ID`) can grant or remove admin, or ban an admin. Nobody can act on themselves or on the owner.
  - **Pixel revert:** every pixel of the user's that is still showing goes back to the latest earlier placement or fill by someone else (white if none). The restored pixels are written to `pixel_events` under the admin who reverted them, so replays and the hover lookup stay correct. Up to 500 changed pixels go out live; for more, clients re-download the canvas.
  - **Moderation log:** mutes, message deletes, bans, unbans, reverts, role changes, fills, resizes, announcements and report decisions are recorded in `mod_actions`, shown read-only in the **Moderation log** tile (`GET /api/admin/mod-actions`). Writing the log is best-effort, like `pixel_events`.
- **Clean text** (`cleanText` in `packages/shared`): chat messages, display names and announcements are NFKC-normalized, and control, zero-width, bidi-override, tag and blank-filler characters are stripped (a zero-width joiner between emoji is kept) inside the shared zod schemas, before any length, profanity or duplicate check. New display names may use only ASCII letters, digits and `_`, which stops look-alike names such as a Cyrillic "аdmin" or a fullwidth "ａｄｍｉｎ". Names set before this rule stay until their owner changes them.
- **Leaderboard** (`apps/server/src/leaderboard.ts`, `LeaderboardButton.tsx`): the **Leaderboard** header button lists the top 25 placers for **Today**, **This week** or **All time**, by display name. Signed-in users also see their own rank. Counts are Redis sorted sets (`lb:all`, `lb:day:<date>`, `lb:week:<monday>`, with days and weeks in America/Chicago and weeks starting Monday), incremented only by `POST /api/pixel`. Admin fills and pixel reverts never count toward anyone's score. Banned users are left out of the list. `GET /api/leaderboard?window=day|week|all` caches the top list for 10 s. Admins can reset every window from **Danger zone → Wipe leaderboard** (`DELETE /api/admin/leaderboard`), which deletes every `lb:*` key and is recorded in the moderation log.
- **Live updates go through Redis pub/sub**, so you can run more than one server process later without changing anything.
- **Rate limits:** every HTTP route has a generous per-IP limit (600/min), and abusable routes have tighter ones: sign-in exchange, renames, reports and history replays (`apps/server/src/rateLimit.ts`). Counters live in Redis, so they're shared across instances. Each user can hold at most 5 sessions; signing in on a 6th device logs out the oldest.
- **WebSocket limits** (`apps/server/src/ws.ts`): in production, only pages from `APP_URL` may open a socket. Each IP may hold `WS_MAX_PER_IP` sockets. A client sending frames too fast is disconnected, repeated chat joins are ignored, and clients that stop reading are dropped. The server pings every socket every 30 s and closes the ones that don't answer, so the online count doesn't fill up with dead connections.
- **Canvas snapshots:** every `SNAPSHOT_INTERVAL_MINUTES` the server saves a compressed copy of the canvas to `canvas_snapshots` in Postgres (`apps/server/src/snapshots.ts`). History replays start from the nearest snapshot, so they stay fast however long the canvas has been running. Snapshots from the last 8 days are all kept; older days keep only their first.

## Getting started

Prereqs: Node 22+ (`.nvmrc`), Docker.

```bash
docker compose up -d                     # start Redis
cp .env.example apps/server/.env         # adjust ALLOWED_EMAIL_DOMAIN, Supabase keys, DATABASE_URL etc.
cp apps/web/.env.example apps/web/.env.local
npm install
npm run dev                              # web on :5173, server on :3001
```

Database (one time): run `supabase/migrations/*.sql` in the Supabase SQL editor (or `supabase db push` with the Supabase CLI). Set `DATABASE_URL` to the **Transaction pooler** URI from the dashboard's **Connect** button.

Check it's alive:

```bash
curl localhost:3001/health               # {"ok":true,"redis":"ok","postgres":"ok"} (503 if either is down)
```

Open http://localhost:5173. The browser console should log `ws: {type: 'hello', ...}`.

## Production

The server refuses to start with `NODE_ENV=production` unless `SESSION_SECRET` is set to something other than the dev default and `APP_URL` is set. It logs a warning if `TRUST_PROXY=0`. Behind Caddy or nginx that must be `1`, or every visitor shares the proxy's IP and one rate-limit bucket.

**Security headers:** import `deploy/security-headers.caddy` in the Caddy site block that serves the web app. It sets HSTS, a CSP, and blocks framing, so the page can't be embedded to trick people into clicking (clickjacking). Fill in your Supabase host first.

**Backups and restoring the canvas:** the live canvas exists only in Redis. Keep these three layers:

1. Redis AOF (`--appendonly yes` in `docker-compose.yml`) survives restarts.
2. The hourly snapshots in Postgres (above) survive losing Redis entirely.
3. A nightly off-box copy of Redis itself, for example from cron on the VPS:

   ```bash
   # 4am daily: dump Redis and keep 14 days of copies (sync /var/backups/utplace off the box too)
   0 4 * * * cd /path/to/UTPlace && docker compose exec -T redis redis-cli --rdb /data/backup.rdb && docker compose cp redis:/data/backup.rdb /var/backups/utplace/redis-$(date +\%F).rdb && find /var/backups/utplace -name 'redis-*.rdb' -mtime +14 -delete
   ```

If Redis loses the canvas, rebuild it from the latest snapshot plus the pixel events since then:

```bash
npm run restore-canvas -w @utplace/server                      # dry run
npm run restore-canvas -w @utplace/server -- --yes             # write it (refuses if a canvas already exists)
npm run restore-canvas -w @utplace/server -- --yes --force --at 2026-12-01T18:00:00Z   # roll back to a time
```

Connected clients reload the board automatically.

**Daily timelapse for Instagram:** render a day of the canvas as a 1080×1920 MP4, ready to post as a Reel or Story. It reads Postgres directly, so it isn't limited by the History panel's event caps, and it never touches Redis. Needs `ffmpeg` on the PATH.

```bash
npm run timelapse -w @utplace/server -- --date 2026-12-05                       # writes timelapse-2026-12-05.mp4
npm run timelapse -w @utplace/server -- --date 2026-12-05 --seconds 20 --out /srv/timelapses/
npm run timelapse -w @utplace/server -- --start 2026-12-05T18:00:00Z --end 2026-12-05T22:00:00Z
```

- `--tz` (default `America/Chicago`) sets where the day starts and ends, and the clock shown in the video.
- `--seconds` (default 30) sets the playback length. The last frame is then held for `--hold` seconds (default 2).
- Frames are spaced by number of placements, not by clock time, so quiet overnight hours go by quickly.

To have yesterday's video waiting each morning, add a cron job on the server, then upload the file in the Instagram app:

```bash
# Render yesterday at 12:05am Central (CRON_TZ works with cronie; otherwise convert to the server's time zone)
CRON_TZ=America/Chicago
5 0 * * * cd /path/to/UTPlace && npm run timelapse -w @utplace/server -- --date $(TZ=America/Chicago date -d yesterday +\%F) --out /srv/timelapses/
```

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:

- **Typecheck, lint, build:** `npm run typecheck`, `npm run lint`, then `npm run build` (the production Vite build).
- **Server boots in production mode:** starts the server with `NODE_ENV=production` against throwaway Redis and Postgres containers, then checks that `/health` returns 200 and `/api/canvas` serves a board. This catches crashes at startup that type-checking misses, such as a bad env schema or a duplicate route. The empty database has no tables, so the display-name backfill and sightings-prune errors in its log are expected.

To make CI a real gate, work on branches and open pull requests, then turn on branch protection for `main` (**Settings → Branches**, require the **Typecheck, lint, build** and **Server boots in production mode** checks). A push straight to `main` runs CI too, but only after the code is already there.

## In development

**Quality of life**
- **Extras:** an optional browser notification when your cooldown ends.

## Scripts (root)

| Command | Does |
| --- | --- |
| `npm run dev` | web + server with hot reload |
| `npm run build` | type-check all packages + build the web app |
| `npm run lint` | ESLint (web) |
| `npm run typecheck` | type-check all packages without building |
