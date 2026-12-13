import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, desc, eq, isNull, projects } from "@drama/database";
import { projectCreateSchema } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { notFound } from "../lib/errors.js";

const idParam = z.object({ id: z.string().uuid() });

export async function projectRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  app.get("/api/projects", async (req) => {
    const user = currentUser(req);
    const items = await db.select().from(projects)
      .where(and(eq(projects.ownerId, user.id), isNull(projects.archivedAt)))
      .orderBy(desc(projects.createdAt));
    return { items };
  });

  app.post("/api/projects", async (req, reply) => {
    const user = currentUser(req);
    const input = projectCreateSchema.parse(req.body);
    const [p] = await db.insert(projects).values({ ...input, ownerId: user.id }).returning();
    await logActivity(db, req, "project.create", { entityType: "project", entityId: p!.id, meta: { name: p!.name } });
    return reply.code(201).send({ project: p });
  });

  /** Archivage (pas de suppression définitive). */
  app.post("/api/projects/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [p] = await db.update(projects).set({ archivedAt: new Date() })
      .where(and(eq(projects.id, id), eq(projects.ownerId, user.id), isNull(projects.archivedAt)))
      .returning({ id: projects.id });
    if (!p) throw notFound("Projet introuvable");
    await logActivity(db, req, "project.archive", { entityType: "project", entityId: id });
    return { ok: true };
  });
}
