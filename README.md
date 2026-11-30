# UTPlace

A campus-only take on r/place: a shared pixel canvas where signed-in students place one pixel per cooldown and see everyone's pixels appear live.

## Stack

| Piece | Tech | Where |
| --- | --- | --- |
| Frontend | React 19 + Vite + TypeScript | `apps/web` |
| Backend | Fastify + WebSockets (Node/TS) | `apps/server` |
| Data | Redis (canvas bitfield, cooldowns, sessions, pub/sub) | `docker-compose.yml` |
| Accounts | Supabase Auth (email + password, confirm once) | Supabase dashboard |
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
- **Live updates go through Redis pub/sub**, so you can run more than one server process later without changing anything.

## Getting started

Prereqs: Node 22+, Docker.

```bash
docker compose up -d                     # start Redis
cp .env.example apps/server/.env         # adjust ALLOWED_EMAIL_DOMAIN, Supabase keys etc.
cp apps/web/.env.example apps/web/.env.local
npm install
npm run dev                              # web on :5173, server on :3001
```

Check it's alive:

```bash
curl localhost:3001/health               # {"ok":true,"redis":"PONG"}
```

Open http://localhost:5173. The browser console should log `ws: {type: 'hello', ...}`.

### Supabase setup (one time)

1. Create a project. Under **Authentication → Sign In / Providers → Email**, enable email and turn on **Confirm email**.
2. **Authentication → URL Configuration:** set Site URL to `APP_URL` (`http://localhost:5173` in dev) and add it to the redirect URLs.
3. Restrict sign-ups to the college domain with a **Before User Created** hook. Run this in the SQL editor, then select it under **Authentication → Hooks**:

   ```sql
   create or replace function public.hook_restrict_signup_domain(event jsonb)
   returns jsonb language plpgsql as $$
   begin
     if lower(event->'user'->>'email') not like '%@utexas.edu' then
       return jsonb_build_object('error', jsonb_build_object(
         'http_code', 403, 'message', 'Use your college email.'));
     end if;
     return '{}'::jsonb;
   end $$;
   grant execute on function public.hook_restrict_signup_domain to supabase_auth_admin;
   revoke execute on function public.hook_restrict_signup_domain from authenticated, anon, public;
   ```

   The server checks `ALLOWED_EMAIL_DOMAIN` again at `/auth/exchange`, so a misconfigured hook can't let outsiders place pixels.
4. Supabase's built-in mailer only sends a few emails per hour, which is fine for dev. For production, set custom SMTP (for example Resend) under **Authentication → Emails → SMTP Settings**.

## What needs to be done

1. **Moderation** Enable moderation such as deleting pixel sections, refreshing canvas to blank, resizing, etc.
2. **Production email:** set custom SMTP (Resend) in Supabase so confirmation and reset emails aren't rate-limited.
3. **Postgres (Supabase)** for `profiles` (banned flag, display name) and full pixel history (timelapse replays, moderation)
4. **Deploy** (see below).

## Scripts (root)

| Command | Does |
| --- | --- |
| `npm run dev` | web + server with hot reload |
| `npm run build` | type-check all packages + build the web app |
| `npm run lint` | ESLint (web) |

## Later

- **Production email:** custom SMTP (Resend) in Supabase.
- **Postgres (Supabase)** for profiles and full pixel history (timelapse replays, finding vandals).
- **Deploy:** one small VM (Fly.io, Railway, or a campus server) runs the Node server plus managed Redis. Serve the built `apps/web/dist` from the same domain (a reverse proxy, or `@fastify/static`) so cookies and WebSockets need no CORS setup.
