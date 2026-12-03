# UTPlace

A campus-only take on r/place: a shared pixel canvas where signed-in students place one pixel per cooldown and see everyone's pixels appear live.

## Stack

| Piece | Tech | Where |
| --- | --- | --- |
| Frontend | React 19 + Vite + TypeScript | `apps/web` |
| Backend | Fastify + WebSockets (Node/TS) | `apps/server` |
| Data | Redis (canvas bitfield, cooldowns, sessions, pub/sub) | `docker-compose.yml` |
| Accounts | Supabase Auth (email + password, confirm once) | Supabase dashboard |
| History | Supabase Postgres (`profiles`, `pixel_events`, `region_events`) | `supabase/migrations` |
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
- **Cooldown:** `SET cooldown:<userId> 1 NX EX <seconds>` checks and starts the cooldown in one atomic command.
- **Auth (Supabase email + password):** students sign up with an `@<ALLOWED_EMAIL_DOMAIN>` address and confirm it once by email. After that, signing in sends no email. The browser signs in with Supabase and posts the access token to `POST /auth/exchange`. The server verifies the token, checks that the email is confirmed and on the allowed domain, and sets its own signed session cookie (stored in Redis for 30 days). Password resets go through Supabase's email link.
- **Turning email confirmation off and on:** if confirmation emails can't be delivered, turn off **Authentication → Sign In / Providers → Email → Confirm email** in Supabase. Also set `VITE_EMAIL_CONFIRMATION=off` in the web env and rebuild, which hides password reset because it needs email too. New sign-ups are then confirmed right away and logged straight in, and the server still checks the domain. To turn confirmation back on, reverse both steps. Accounts created while confirmation was off never proved they own their inbox. You can find them by `created_at` in `auth.users`.
- **Postgres (Supabase):** the server connects directly through the transaction pooler (`DATABASE_URL`, `apps/server/src/db.ts`). `/auth/exchange` creates a `profiles` row on first sign-in and refuses banned users, and `/api/pixel` also checks the ban. Every placed pixel is appended to `pixel_events` after it goes live; a failed insert is logged and doesn't fail the request. Both tables have RLS on with no policies, so only the server can reach them.
- **Pixel hover:** hovering the board shows the pixel's coordinates. For admins it also calls `GET /api/admin/pixel?x=&y=` after the cursor rests for 250 ms. That returns the last 5 placements at that spot, with email or display name and time, merged from `pixel_events` and `region_events` (admin fills are recorded there so an overwritten placer isn't blamed). Results are cached in the browser and dropped when a live update touches that pixel. Note: the base `profiles` and `pixel_events` tables were created in the Supabase dashboard and aren't in `supabase/migrations` yet.
- **Abuse checks (botting, alternate accounts):** sign-up refuses `+tag` addresses (`eid+x@…` reaches the same inbox, so it would allow unlimited accounts). Signed-in requests record the account's IP and user agent in `client_sightings`, at most once an hour per combination (throttled in Redis), and rows are deleted 90 days after they were last seen. Admin panel → **Suspicious accounts** (`GET /api/admin/suspicious`, `apps/server/src/abuse.ts`) lists accounts with long runs of placements right as the cooldown ends, or placements in 16+ hours of one day, and IPs shared by 2–8 accounts (busier IPs are campus Wi-Fi). These are leads for a person to review; nothing is banned automatically. In production set `TRUST_PROXY` to the number of proxies in front of the server, or every IP will be the proxy's.
- **Live updates go through Redis pub/sub**, so you can run more than one server process later without changing anything.

## Getting started

Prereqs: Node 22+, Docker.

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
curl localhost:3001/health               # {"ok":true,"redis":"PONG","postgres":"ok"}
```

Open http://localhost:5173. The browser console should log `ws: {type: 'hello', ...}`.

## What needs to be done

1. **Deploy** (see below).

## Scripts (root)

| Command | Does |
| --- | --- |
| `npm run dev` | web + server with hot reload |
| `npm run build` | type-check all packages + build the web app |
| `npm run lint` | ESLint (web) |

## Later

- **Deploy:** one small VM (Fly.io, Railway, or a campus server) runs the Node server plus managed Redis. Serve the built `apps/web/dist` from the same domain (a reverse proxy, or `@fastify/static`) so cookies and WebSockets need no CORS setup. The web app routes by path (`/privacy`, `/terms`), so any path that isn't `/api`, `/auth`, `/ws` or a file in `dist` must return `index.html` (with `@fastify/static`, a `setNotFoundHandler` that sends it).
