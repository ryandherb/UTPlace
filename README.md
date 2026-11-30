# UTPlace

A campus-only take on r/place: a shared pixel canvas where signed-in students place one pixel per cooldown and see everyone's pixels appear live.

## Stack

| Piece | Tech | Where |
| --- | --- | --- |
| Frontend | React 19 + Vite + TypeScript | `apps/web` |
| Backend | Fastify + WebSockets (Node/TS) | `apps/server` |
| Data | Redis (canvas bitfield, cooldowns, sessions, pub/sub) | `docker-compose.yml` |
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
- **Auth (magic link):** the user enters an `@<ALLOWED_EMAIL_DOMAIN>` address, and the server stores a one-time token in Redis (15-minute TTL) and emails `APP_URL/auth/verify?token=…`. Clicking the link sets a signed session cookie. In dev the link is printed in the server log instead of emailed.
- **Live updates go through Redis pub/sub**, so you can run more than one server process later without changing anything.

## Getting started

Prereqs: Node 22+, Docker.

```bash
docker compose up -d                     # start Redis
cp .env.example apps/server/.env         # adjust ALLOWED_EMAIL_DOMAIN etc.
npm install
npm run dev                              # web on :5173, server on :3001
```

Check it's alive:

```bash
curl localhost:3001/health               # {"ok":true,"redis":"PONG"}
```

Open http://localhost:5173. The browser console should log `ws: {type: 'hello', ...}`.

## What's a stub (your TODO list)

Every stub has a numbered `TODO` comment explaining exactly what to write, including the Redis commands. Suggested order:

1. **Show the canvas.** Implement `getCanvasBuffer()` in [canvas.ts](apps/server/src/canvas.ts) and `GET /api/canvas` in [routes/canvas.ts](apps/server/src/routes/canvas.ts). Then decode and draw it in [CanvasView.tsx](apps/web/src/components/CanvasView.tsx) and call `getCanvas()` in [App.tsx](apps/web/src/App.tsx).
2. **Place pixels (no auth yet).** Implement `setPixel()` and steps 4–6 of [routes/pixel.ts](apps/server/src/routes/pixel.ts), and call `placePixel()` from `App.tsx`.
3. **See other people's pixels live.** Paint `pixel` messages from the socket in `App.tsx`/`CanvasView`. The server side of this already works (`ws.ts`). Open two tabs to test.
4. **Cooldown.** Implement [cooldown.ts](apps/server/src/cooldown.ts), make [CooldownTimer.tsx](apps/web/src/components/CooldownTimer.tsx) tick, and handle 429 responses.
5. **Magic-link login.** Implement [auth.ts](apps/server/src/auth.ts), [routes/auth.ts](apps/server/src/routes/auth.ts), and [LoginForm.tsx](apps/web/src/components/LoginForm.tsx), then add steps 1–3 to the pixel route.
6. **Zoom & pan** in `CanvasView`, plus socket reconnection in [socket.ts](apps/web/src/lib/socket.ts).
7. **Deploy** (see below).

## Scripts (root)

| Command | Does |
| --- | --- |
| `npm run dev` | web + server with hot reload |
| `npm run build` | type-check all packages + build the web app |
| `npm run lint` | ESLint (web) |

## Later

- **Real email:** add Resend in [email.ts](apps/server/src/email.ts) and rate-limit `/auth/request-link`.
- **Postgres** for user accounts and full pixel history (timelapse replays, finding vandals).
- **Moderation:** an admin route to wipe a region or ban a user.
- **Deploy:** one small VM (Fly.io, Railway, or a campus server) runs the Node server plus managed Redis. Serve the built `apps/web/dist` from the same domain (a reverse proxy, or `@fastify/static`) so cookies and WebSockets need no CORS setup.
