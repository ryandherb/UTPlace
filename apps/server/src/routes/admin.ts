import { AnnounceBody, PixelInfoQuery, RegionBody, ResizeBody, type PixelInfoResponse } from "@utplace/shared";
import type { FastifyInstance } from "fastify";
import { requireRole } from "../auth";
import { resize, setRegion } from "../canvas";
import { getPixelHistory, recordRegion } from "../db";
import { clearAnnouncement, publishAnnouncement, publishRegion, publishResize } from "../ws";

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
        await publishRegion(x1, y1, x2, y2, color);

        // History is best-effort, like recordPixel: the fill is already live.
        const adminId = req.user!.id;
        recordRegion(adminId, x1, y1, x2, y2, color).catch((err) => {
            req.log.error({ err, adminId, x1, y1, x2, y2, color }, 'failed to record region event')
        });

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

    app.post('/api/admin/announce', async (req, reply) => {
        const parsed = AnnounceBody.safeParse(req.body)
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
        }

        await publishAnnouncement(parsed.data.message);
        return { ok: true }
    })

    app.delete('/api/admin/announce', async () => {
        await clearAnnouncement();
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
        await publishResize(width, height);
        req.log.info({ adminId: req.user!.id, width, height }, 'canvas resized')

        return { ok: true, width, height }
    })
}