import {
    AnnounceBody,
    BanBody,
    ModActionsQuery,
    PixelInfoQuery,
    RegionBody,
    ReportsQuery,
    ResizeBody,
    ResolveReportBody,
    RoleBody,
    SuspiciousQuery,
    UserMuteBody,
    UserSearchQuery,
    type ModActionsResponse,
    type ModerationResponse,
    type OnlineResponse,
    type PixelInfoResponse,
    type ReportsResponse,
    type SuspiciousResponse,
    type UserSearchResponse,
} from "@utplace/shared";
import { z } from "zod";
import { getSuspicious } from "../abuse";
import { wipeLeaderboard } from "../leaderboard";
import type { FastifyInstance, FastifyReply } from "fastify";
import { unmuteUser } from "../chat";
import {
    banUser,
    getAdminUser,
    listModActions,
    listReports,
    logModAction,
    ModerationError,
    muteUserAs,
    resolveReport,
    revertUserPixels,
    searchUsers,
    setUserRole,
    unbanUser,
} from "../moderation";
import { requireRole } from "../auth";
import { resize, setRegion } from "../canvas";
import { getPixelHistory, getProfiles, recordCanvasResize, recordRegion } from "../db";
import { getPresence, onlineCount } from "../presence";
import { clearAnnouncement, publishAnnouncement, publishRegion, publishResize } from "../ws";

const UserParams = z.object({ id: z.string().uuid() });
const ReportParams = z.object({ id: z.string().regex(/^\d+$/) });

/** Turn a ModerationError into its response; anything else goes to the error handler. */
function refuse(reply: FastifyReply, err: unknown) {
    if (err instanceof ModerationError) return reply.code(err.status).send({ error: err.message });
    throw err;
}

export async function adminRoutes(app: FastifyInstance) {
    app.addHook('preHandler', requireRole('admin'));

    app.post('/api/admin/region', async (req, reply) => {
        const parsed = RegionBody.safeParse(req.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
        }

        const { x1, y1, x2, y2, color } = parsed.data;

        if (!(await setRegion(x1, y1, x2, y2, color))) {
            return reply.code(400).send({ error: 'Region goes off the canvas.' })
        }
        const placedAt = new Date();
        await publishRegion(x1, y1, x2, y2, color);

        // History is best-effort, like recordPixel: the fill is already live.
        const adminId = req.user!.id;
        recordRegion(adminId, x1, y1, x2, y2, color, placedAt).catch((err) => {
            req.log.error({ err, adminId, x1, y1, x2, y2, color }, 'failed to record region event')
        });
        logModAction(req.log, adminId, 'fill', null, { x1, y1, x2, y2, color });

        return { ok: true }
    });

    /** Who placed this pixel: the latest placements and fills at (x, y), newest first. */
    app.get('/api/admin/pixel', async (req, reply) => {
        const parsed = PixelInfoQuery.safeParse(req.query)
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid query', issues: parsed.error.issues })
        }

        const { x, y } = parsed.data;
        const history = await getPixelHistory(x, y);
        return { x, y, history } satisfies PixelInfoResponse
    });

    /** Who's connected right now: counts plus each logged-in user's email and display name. */
    app.get('/api/admin/online', async () => {
        const presence = await getPresence();
        const profiles = await getProfiles([...presence.users.keys()]);

        const users = [...presence.users].map(([userId, connections]) => {
            const profile = profiles.get(userId);
            return {
                userId,
                email: profile?.email ?? null,
                displayName: profile?.display_name ?? null,
                connections,
            };
        });
        users.sort((a, b) => (a.email ?? '\uffff').localeCompare(b.email ?? '\uffff'));

        return {
            online: onlineCount(presence),
            connections: presence.connections,
            anonymous: presence.anonymous,
            users,
        } satisfies OnlineResponse
    });

    /** Leads for botting and alternate accounts, for an admin to review (nothing is automatic). */
    app.get('/api/admin/suspicious', async (req, reply) => {
        const parsed = SuspiciousQuery.safeParse(req.query)
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid query', issues: parsed.error.issues })
        }
        return (await getSuspicious(parsed.data.days)) satisfies SuspiciousResponse
    })

    app.post('/api/admin/announce', async (req, reply) => {
        const parsed = AnnounceBody.safeParse(req.body)
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
        }

        await publishAnnouncement(parsed.data.message);
        logModAction(req.log, req.user!.id, 'announce', null, { message: parsed.data.message });
        return { ok: true }
    })

    app.delete('/api/admin/announce', async (req) => {
        await clearAnnouncement();
        logModAction(req.log, req.user!.id, 'clear-announcement', null);
        return { ok: true }
    })

    app.post('/api/admin/resize', async (req, reply) => {
        const parsed = ResizeBody.safeParse(req.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
        }

        const { width, height } = parsed.data;
        try {
            await resize(width, height);
        } catch (err) {
            req.log.error({ err, width, height }, 'canvas resize failed')
            return reply.code(503).send({ error: (err as Error).message })
        }
        const resizedAt = new Date();
        recordCanvasResize(width, height, resizedAt).catch((err) => {
            req.log.error({ err, width, height }, 'failed to record canvas resize event')
        });
        await publishResize(width, height);
        req.log.info({ adminId: req.user!.id, width, height }, 'canvas resized')
        logModAction(req.log, req.user!.id, 'resize', null, { width, height });

        return { ok: true, width, height }
    })

    /** DELETE /api/admin/leaderboard: reset every window (today, this week, all time). */
    app.delete('/api/admin/leaderboard', async (req) => {
        const deletedKeys = await wipeLeaderboard();
        req.log.info({ adminId: req.user!.id, deletedKeys }, 'leaderboard wiped');
        logModAction(req.log, req.user!.id, 'wipe-leaderboard', null);
        return { ok: true }
    })

    // -----------------------------------------------------------------------
    // Users: look up, ban/unban, mute, roles, pixel revert
    // -----------------------------------------------------------------------

    /** GET /api/admin/users?q=: search by email or display name (or exact user id). */
    app.get('/api/admin/users', async (req, reply) => {
        const parsed = UserSearchQuery.safeParse(req.query);
        if (!parsed.success) {
            return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid query', issues: parsed.error.issues })
        }
        return { users: await searchUsers(parsed.data.q) } satisfies UserSearchResponse
    });

    /** POST /api/admin/users/:id/ban { revertPixels? }: ban, log out everywhere, close sockets. */
    app.post('/api/admin/users/:id/ban', async (req, reply) => {
        const params = UserParams.safeParse(req.params);
        const body = BanBody.safeParse(req.body ?? {});
        if (!params.success || !body.success) return reply.code(400).send({ error: 'Invalid request' });
        try {
            const result = await banUser(req.log, req.user!, params.data.id, body.data);
            req.log.info({ adminId: req.user!.id, userId: params.data.id, ...result }, 'user banned');
            const user = (await getAdminUser(params.data.id)) ?? undefined;
            return { ok: true, ...result, user } satisfies ModerationResponse
        } catch (err) {
            return refuse(reply, err);
        }
    });

    app.post('/api/admin/users/:id/unban', async (req, reply) => {
        const params = UserParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send({ error: 'Invalid user id' });
        try {
            await unbanUser(req.log, req.user!, params.data.id);
            req.log.info({ adminId: req.user!.id, userId: params.data.id }, 'user unbanned');
            const user = (await getAdminUser(params.data.id)) ?? undefined;
            return { ok: true, user } satisfies ModerationResponse
        } catch (err) {
            return refuse(reply, err);
        }
    });

    /** PUT /api/admin/users/:id/role { role }: only the owner can grant or remove admin. */
    app.put('/api/admin/users/:id/role', async (req, reply) => {
        const params = UserParams.safeParse(req.params);
        const body = RoleBody.safeParse(req.body);
        if (!params.success || !body.success) return reply.code(400).send({ error: 'Invalid request' });
        try {
            await setUserRole(req.log, req.user!, params.data.id, body.data.role);
            req.log.info({ adminId: req.user!.id, userId: params.data.id, role: body.data.role }, 'role changed');
            const user = (await getAdminUser(params.data.id)) ?? undefined;
            return { ok: true, user } satisfies ModerationResponse
        } catch (err) {
            return refuse(reply, err);
        }
    });

    app.post('/api/admin/users/:id/mute', async (req, reply) => {
        const params = UserParams.safeParse(req.params);
        const body = UserMuteBody.safeParse(req.body);
        if (!params.success || !body.success) return reply.code(400).send({ error: 'Invalid request' });
        try {
            await muteUserAs(req.log, req.user!, params.data.id, body.data.minutes);
            const user = (await getAdminUser(params.data.id)) ?? undefined;
            return { ok: true, user } satisfies ModerationResponse
        } catch (err) {
            return refuse(reply, err);
        }
    });

    app.post('/api/admin/users/:id/unmute', async (req, reply) => {
        const params = UserParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send({ error: 'Invalid user id' });
        await unmuteUser(params.data.id);
        logModAction(req.log, req.user!.id, 'unmute', params.data.id);
        const user = (await getAdminUser(params.data.id)) ?? undefined;
        return { ok: true, user } satisfies ModerationResponse
    });

    /** POST /api/admin/users/:id/revert-pixels: put back what was under their pixels. */
    app.post('/api/admin/users/:id/revert-pixels', async (req, reply) => {
        const params = UserParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send({ error: 'Invalid user id' });
        if (!(await getAdminUser(params.data.id))) return reply.code(404).send({ error: 'No such user.' });
        try {
            const revertedPixels = await revertUserPixels(req.log, req.user!, params.data.id);
            req.log.info({ adminId: req.user!.id, userId: params.data.id, revertedPixels }, 'pixels reverted');
            return { ok: true, revertedPixels } satisfies ModerationResponse
        } catch (err) {
            req.log.error({ err, userId: params.data.id }, 'pixel revert failed');
            return reply.code(503).send({ error: (err as Error).message })
        }
    });

    // -----------------------------------------------------------------------
    // Report queue and moderation log
    // -----------------------------------------------------------------------

    /** GET /api/admin/reports?status=open&before=: newest first. */
    app.get('/api/admin/reports', async (req, reply) => {
        const parsed = ReportsQuery.safeParse(req.query);
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid query', issues: parsed.error.issues })
        }
        return (await listReports(parsed.data.status, parsed.data.before)) satisfies ReportsResponse
    });

    /** POST /api/admin/reports/:id/resolve { action: 'dismiss' | 'mute' | 'ban', ... } */
    app.post('/api/admin/reports/:id/resolve', async (req, reply) => {
        const params = ReportParams.safeParse(req.params);
        const body = ResolveReportBody.safeParse(req.body);
        if (!params.success || !body.success) return reply.code(400).send({ error: 'Invalid request' });
        try {
            const result = await resolveReport(req.log, req.user!, params.data.id, body.data);
            req.log.info({ adminId: req.user!.id, reportId: params.data.id, action: body.data.action }, 'report resolved');
            return { ok: true, ...result } satisfies ModerationResponse
        } catch (err) {
            return refuse(reply, err);
        }
    });

    /** GET /api/admin/mod-actions?before=: the moderation log, newest first. */
    app.get('/api/admin/mod-actions', async (req, reply) => {
        const parsed = ModActionsQuery.safeParse(req.query);
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid query', issues: parsed.error.issues })
        }
        return (await listModActions(parsed.data.before)) satisfies ModActionsResponse
    });
}
