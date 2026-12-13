import type { FastifyRequest } from "fastify";
import { activityLogs, type Database } from "@drama/database";

export async function logActivity(
  db: Database,
  req: FastifyRequest,
  action: string,
  opts: { userId?: string | null; entityType?: string; entityId?: string; meta?: Record<string, unknown> } = {},
) {
  await db.insert(activityLogs).values({
    userId: opts.userId ?? req.user?.id ?? null,
    action,
    entityType: opts.entityType,
    entityId: opts.entityId,
    meta: opts.meta ?? {},
    ip: req.ip,
  });
}
