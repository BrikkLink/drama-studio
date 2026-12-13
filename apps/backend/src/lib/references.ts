/**
 * Logique COMMUNE des références visuelles versionnées (personnages, décors, et modules futurs).
 *
 * Règles garanties ici (et testées) :
 *  - une version pointe vers un fichier de l'Asset Vault (aucune copie) appartenant au même compte ;
 *  - les numéros de version sont uniques et croissants (verrou de ligne) ;
 *  - une version VALIDÉE n'est jamais remplacée sans confirmation explicite (409 validated_reference) ;
 *  - une version rejetée ne peut pas devenir la version utilisée ; la version utilisée ne peut pas être rejetée ;
 *  - archiver une référence validée exige une confirmation.
 *
 * Les noms de tables viennent d'une configuration FIGÉE dans le code (jamais d'une saisie utilisateur).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type Database } from "@drama/database";
import { referenceCurrentSchema, referenceUpdateSchema, referenceVersionAddSchema } from "@drama/shared";
import { currentUser, requireUser } from "./auth.js";
import { logActivity } from "./activity.js";
import { HttpError, badRequest, notFound } from "./errors.js";
import { resolveAssetVersion } from "./ownership.js";

type Executor = Pick<Database, "execute">;

export interface ReferenceConfig {
  /** Préfixe des routes, ex. /api/references */
  routePrefix: string;
  refsTable: string;
  versionsTable: string;
  /** Table parente (characters / environments) et colonne de rattachement dans refsTable. */
  parentTable: string;
  parentColumn: string;
  /** Préfixe des journaux d'activité, ex. "character" */
  activity: string;
}

export const CHARACTER_REFERENCES: ReferenceConfig = {
  routePrefix: "/api/references", refsTable: "character_references", versionsTable: "character_reference_versions",
  parentTable: "characters", parentColumn: "character_id", activity: "character",
};
export const ENVIRONMENT_REFERENCES: ReferenceConfig = {
  routePrefix: "/api/environment-references", refsTable: "environment_references", versionsTable: "environment_reference_versions",
  parentTable: "environments", parentColumn: "environment_id", activity: "environment",
};

const id = (name: string) => sql.identifier(name);

export interface VersionRow {
  id: string; referenceId: string; version: number; status: "draft" | "validated" | "rejected";
  note: string | null; createdAt: Date; validatedAt: Date | null; assetVersionId: string;
}

function mapVersion(r: Record<string, unknown>): VersionRow {
  return {
    id: r.id as string, referenceId: r.reference_id as string, version: Number(r.version),
    status: r.status as VersionRow["status"], note: (r.note as string) ?? null,
    createdAt: new Date(r.created_at as string), validatedAt: r.validated_at ? new Date(r.validated_at as string) : null,
    assetVersionId: r.asset_version_id as string,
  };
}

/** Référence non archivée appartenant au compte (via son parent), sinon 404. */
export async function ownedReference(db: Executor, cfg: ReferenceConfig, userId: string, referenceId: string) {
  const res = await db.execute(sql`
    select r.id, r.${id(cfg.parentColumn)} as parent_id, r.current_version_id, r.archived_at, p.owner_id
    from ${id(cfg.refsTable)} r join ${id(cfg.parentTable)} p on p.id = r.${id(cfg.parentColumn)}
    where r.id = ${referenceId} limit 1`);
  const row = res.rows[0] as { id: string; parent_id: string; current_version_id: string | null; archived_at: unknown; owner_id: string } | undefined;
  if (!row || row.owner_id !== userId || row.archived_at) throw notFound("Référence introuvable");
  return { id: row.id, parentId: row.parent_id, currentVersionId: row.current_version_id };
}

async function statusOf(db: Executor, cfg: ReferenceConfig, versionId: string | null) {
  if (!versionId) return null;
  const res = await db.execute(sql`select status from ${id(cfg.versionsTable)} where id = ${versionId}`);
  return (res.rows[0] as { status?: string } | undefined)?.status ?? null;
}

const validatedConflict = (msg = "La version actuelle est validée. Confirme pour la remplacer (elle reste conservée dans l'historique).") =>
  new HttpError(409, "validated_reference", msg);

/** Crée la version suivante et la rend courante. À appeler dans une transaction. */
export async function addVersion(
  tx: Executor, cfg: ReferenceConfig, referenceId: string, assetVersionId: string,
  opts: { note?: string | null; confirmReplaceValidated?: boolean } = {},
): Promise<VersionRow> {
  // Verrou de la ligne : deux ajouts simultanés ne peuvent pas obtenir le même numéro.
  const locked = await tx.execute(sql`select current_version_id from ${id(cfg.refsTable)} where id = ${referenceId} for update`);
  const current = (locked.rows[0] as { current_version_id: string | null } | undefined)?.current_version_id ?? null;
  if ((await statusOf(tx, cfg, current)) === "validated" && !opts.confirmReplaceValidated) throw validatedConflict();
  const ins = await tx.execute(sql`
    insert into ${id(cfg.versionsTable)} (reference_id, version, asset_version_id, note)
    values (${referenceId},
            (select coalesce(max(version), 0) + 1 from ${id(cfg.versionsTable)} where reference_id = ${referenceId}),
            ${assetVersionId}, ${opts.note ?? null})
    returning *`);
  const v = mapVersion(ins.rows[0] as Record<string, unknown>);
  await tx.execute(sql`update ${id(cfg.refsTable)} set current_version_id = ${v.id}, updated_at = now() where id = ${referenceId}`);
  return v;
}

/** Versions (avec le fichier de l'Asset Vault) de plusieurs références, triées de la plus récente à la plus ancienne. */
export async function loadVersions(db: Executor, cfg: ReferenceConfig, referenceIds: string[]) {
  if (!referenceIds.length) return [];
  const res = await db.execute(sql`
    select v.id, v.reference_id, v.version, v.status, v.note, v.created_at, v.validated_at,
           av.asset_id, av.version as asset_version, av.width, av.height
    from ${id(cfg.versionsTable)} v join asset_versions av on av.id = v.asset_version_id
    where v.reference_id in (${sql.join(referenceIds.map((r) => sql`${r}`), sql`, `)})
    order by v.version desc`);
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    id: r.id as string, referenceId: r.reference_id as string, version: Number(r.version),
    status: r.status as VersionRow["status"], note: (r.note as string) ?? null,
    createdAt: new Date(r.created_at as string).toISOString(),
    validatedAt: r.validated_at ? new Date(r.validated_at as string).toISOString() : null,
    assetId: r.asset_id as string, assetVersion: Number(r.asset_version),
    width: r.width === null ? null : Number(r.width), height: r.height === null ? null : Number(r.height),
  }));
}

/** Associe à chaque référence sa liste de versions et sa version courante. */
export async function withVersions<T extends { id: string; currentVersionId: string | null }>(db: Executor, cfg: ReferenceConfig, refs: T[]) {
  const versions = await loadVersions(db, cfg, refs.map((r) => r.id));
  return refs.map((r) => {
    const vs = versions.filter((v) => v.referenceId === r.id);
    return { ...r, current: vs.find((v) => v.id === r.currentVersionId) ?? null, versions: vs };
  });
}

/** Routes communes : modifier, nouvelle version, version utilisée, valider / rejeter, archiver. */
export function registerReferenceRoutes(app: FastifyInstance, db: Database, cfg: ReferenceConfig) {
  const P = cfg.routePrefix;
  const uuid = z.string().uuid();
  const log = (req: Parameters<typeof logActivity>[1], action: string, parentId: string, meta: Record<string, unknown>) =>
    logActivity(db, req, `${cfg.activity}.${action}`, { entityType: cfg.activity, entityId: parentId, meta });

  app.register(async (s) => {
    s.addHook("preHandler", requireUser);

    s.patch(`${P}/:id`, async (req) => {
      const user = currentUser(req);
      const { id: refId } = z.object({ id: uuid }).parse(req.params);
      const input = referenceUpdateSchema.parse(req.body);
      await ownedReference(db, cfg, user.id, refId);
      const sets = [];
      if (input.label !== undefined) sets.push(sql`label = ${input.label}`);
      if (input.isPriority !== undefined) sets.push(sql`is_priority = ${input.isPriority}`);
      sets.push(sql`updated_at = now()`);
      const res = await db.execute(sql`update ${id(cfg.refsTable)} set ${sql.join(sets, sql`, `)} where id = ${refId}
        returning id, label, is_priority as "isPriority"`);
      return { reference: res.rows[0] };
    });

    s.post(`${P}/:id/versions`, async (req, reply) => {
      const user = currentUser(req);
      const { id: refId } = z.object({ id: uuid }).parse(req.params);
      const input = referenceVersionAddSchema.parse(req.body);
      const ref = await ownedReference(db, cfg, user.id, refId);
      const av = await resolveAssetVersion(db, user.id, input.assetId, "image", input.assetVersion);
      const v = await db.transaction((tx) => addVersion(tx, cfg, refId, av.id, input));
      await log(req, "reference_version", ref.parentId, { referenceId: refId, version: v.version, replacedValidated: Boolean(input.confirmReplaceValidated) });
      return reply.code(201).send({ version: v });
    });

    s.post(`${P}/:id/current`, async (req) => {
      const user = currentUser(req);
      const { id: refId } = z.object({ id: uuid }).parse(req.params);
      const input = referenceCurrentSchema.parse(req.body);
      const ref = await ownedReference(db, cfg, user.id, refId);
      const res = await db.execute(sql`select * from ${id(cfg.versionsTable)} where id = ${input.versionId} and reference_id = ${refId}`);
      if (!res.rows[0]) throw notFound("Version introuvable");
      const target = mapVersion(res.rows[0] as Record<string, unknown>);
      if (target.status === "rejected") throw badRequest("rejected_version", "Une version rejetée ne peut pas être utilisée");
      if (target.id === ref.currentVersionId) return { ok: true };
      if ((await statusOf(db, cfg, ref.currentVersionId)) === "validated" && !input.confirmReplaceValidated) throw validatedConflict();
      await db.execute(sql`update ${id(cfg.refsTable)} set current_version_id = ${target.id}, updated_at = now() where id = ${refId}`);
      await log(req, "reference_current", ref.parentId, { referenceId: refId, version: target.version });
      return { ok: true };
    });

    for (const action of ["validate", "reject"] as const) {
      s.post(`${P}/:id/versions/:versionId/${action}`, async (req) => {
        const user = currentUser(req);
        const { id: refId, versionId } = z.object({ id: uuid, versionId: uuid }).parse(req.params);
        const ref = await ownedReference(db, cfg, user.id, refId);
        if (action === "reject" && ref.currentVersionId === versionId) {
          throw badRequest("current_version", "C'est la version utilisée : choisis d'abord une autre version");
        }
        const res = await db.execute(action === "validate"
          ? sql`update ${id(cfg.versionsTable)} set status = 'validated', validated_at = now() where id = ${versionId} and reference_id = ${refId} returning *`
          : sql`update ${id(cfg.versionsTable)} set status = 'rejected', validated_at = null where id = ${versionId} and reference_id = ${refId} returning *`);
        if (!res.rows[0]) throw notFound("Version introuvable");
        const v = mapVersion(res.rows[0] as Record<string, unknown>);
        await log(req, `reference_${action}`, ref.parentId, { referenceId: refId, version: v.version });
        return { version: v };
      });
    }

    s.post(`${P}/:id/archive`, async (req) => {
      const user = currentUser(req);
      const { id: refId } = z.object({ id: uuid }).parse(req.params);
      const ref = await ownedReference(db, cfg, user.id, refId);
      if ((await statusOf(db, cfg, ref.currentVersionId)) === "validated") {
        const { confirm } = z.object({ confirm: z.boolean().optional() }).parse(req.body ?? {});
        if (!confirm) throw validatedConflict("Cette référence est validée. Confirme pour l'archiver.");
      }
      await db.execute(sql`update ${id(cfg.refsTable)} set archived_at = now(), updated_at = now() where id = ${refId}`);
      await log(req, "reference_archive", ref.parentId, { referenceId: refId });
      return { ok: true };
    });
  });
}
