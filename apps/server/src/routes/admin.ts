import { AnnounceBody, RegionBody } from "@utplace/shared";
import type { FastifyInstance } from "fastify";
import { requireRole } from "../auth";
import { setRegion } from "../canvas";
import { clearAnnouncement, publishAnnouncement, publishRegion } from "../ws";

export async function adminRoutes(app: FastifyInstance) {
    app.addHook('preHandler', requireRole('admin'));

    app.post('/api/admin/region', async (req, reply) => {
        const parsed = RegionBody.safeParse(req.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
        }

        const { x1, y1, x2, y2, color } = parsed.data;

        await setRegion(x1, y1, x2, y2, color);
        await publishRegion(x1, y1, x2, y2, color);

        return { ok: true }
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
}