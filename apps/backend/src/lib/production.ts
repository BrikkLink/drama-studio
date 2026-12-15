/**
 * Phase 4.10 — graphe de production d'une scène.
 *
 * Plan : pour chaque plan de la scène → vidéo du plan (fournie), voix de chaque réplique (audio de la réplique ou
 * fourni), contrôle lip sync (piste 4.8 validée et à jour, pour les répliques à l'image), pose des voix (worker
 * média) ; puis, pour la scène → assemblage et rendu final (sous-titres tirés des dialogues).
 *
 * Règles :
 *  - le plan est CONFIRMÉ par l'utilisateur avant toute exécution ;
 *  - une étape ne démarre que si toutes ses dépendances sont validées et à jour ;
 *  - chaque résultat est versionné ; un seul actif ; les précédents restent (remplacés / rejetés) ;
 *  - quand le résultat actif d'une étape change, SEULES les étapes qui en dépendent sont à refaire (les autres
 *    plans ne bougent pas) ;
 *  - une étape échouée ne bloque que ce qui en dépend ;
 *  - aucune génération automatique avant le jalon réel : les vidéos sont fournies (Asset Vault).
 */
import { randomUUID } from "node:crypto";
import {
  and, asc, assetVersions, desc, eq, inArray, isNull, lipsyncTracks, mediaJobs, productionResults, productionTasks, productions, shots, sql,
  type Database,
} from "@drama/database";
import { PRODUCTION_TASK_KIND_LABELS, timelineDataSchema, type MediaOp, type ProductionSettings, type ProductionTaskKind, type ShotInfo, type SubtitleCue, type TimelineData } from "@drama/shared";
import { createMediaJob } from "../routes/media.js";
import { trackInputHash } from "../routes/performance.js";
import { projectProfile, startCoherenceCheck } from "../routes/coherence.js";
import { loadShots } from "./staging.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;
type Task = typeof productionTasks.$inferSelect;
type Production = typeof productions.$inferSelect;
type Line = NonNullable<ShotInfo["beats"][number]["line"]>;

export interface TaskDraft { key: string; kind: ProductionTaskKind; label: string; shotId: string | null; beatId: string | null; dependsOn: string[]; requiresValidation: boolean }

async function sceneShots(db: Db, sceneId: string) {
  const rows = await db.select({ id: shots.id }).from(shots).where(and(eq(shots.sceneId, sceneId), isNull(shots.archivedAt))).orderBy(asc(shots.position));
  return loadShots(db as Database, rows.map((r) => r.id));
}
const lineBeats = (s: ShotInfo) => s.beats.filter((b) => b.kind === "line" && b.line && b.characterId);
const lipBeats = (s: ShotInfo) => lineBeats(s).filter((b) => b.line!.lipSync === "on_screen" && s.characters.find((c) => c.characterId === b.characterId)?.screenPosition !== "off_screen");

/** Calcule le plan de production d'une scène (aucune écriture). */
export async function buildPlan(db: Db, sceneId: string): Promise<{ shots: ShotInfo[]; tasks: TaskDraft[]; warnings: string[] }> {
  const list = await sceneShots(db, sceneId);
  const tasks: TaskDraft[] = []; const warnings: string[] = []; const sceneDeps: string[] = [];
  list.forEach((s, i) => {
    const n = `Plan ${i + 1}`;
    const k = (x: string) => `shot:${s.id}:${x}`;
    tasks.push({ key: k("video"), kind: "video", label: `${n} — vidéo`, shotId: s.id, beatId: null, dependsOn: [], requiresValidation: true });
    if (!s.characters.length) warnings.push(`${n} « ${s.title} » : aucun personnage`);
    const voices: string[] = [];
    for (const b of lineBeats(s)) {
      const who = s.characters.find((c) => c.characterId === b.characterId)?.name ?? "?";
      tasks.push({ key: k(`voice:${b.id}`), kind: "voice", label: `${n} — voix de ${who}`, shotId: s.id, beatId: b.id, dependsOn: [], requiresValidation: true });
      voices.push(k(`voice:${b.id}`));
      if (!b.line!.voiceVersionId) warnings.push(`${n} : réplique de ${who} sans voix validée`);
      if (!b.line!.audio) warnings.push(`${n} : réplique de ${who} sans fichier audio (à fournir pendant la production)`);
    }
    for (const b of lipBeats(s)) {
      const who = s.characters.find((c) => c.characterId === b.characterId)?.name ?? "?";
      tasks.push({ key: k(`lipsync:${b.id}`), kind: "lipsync", label: `${n} — lip sync de ${who}`, shotId: s.id, beatId: b.id, dependsOn: [], requiresValidation: false });
      sceneDeps.push(k(`lipsync:${b.id}`));
    }
    if (voices.length) {
      tasks.push({ key: k("mix"), kind: "mix", label: `${n} — pose des voix`, shotId: s.id, beatId: null, dependsOn: [k("video"), ...voices], requiresValidation: true });
      sceneDeps.push(k("mix"));
    } else sceneDeps.push(k("video"));
  });
  tasks.push({ key: "scene:assembly", kind: "scene_assembly", label: "Assemblage de la scène", shotId: null, beatId: null, dependsOn: sceneDeps, requiresValidation: true });
  tasks.push({ key: "scene:render", kind: "render", label: "Rendu final (export)", shotId: null, beatId: null, dependsOn: ["scene:assembly"], requiresValidation: true });
  return { shots: list, tasks, warnings };
}

async function actor(tx: Tx, who: string, reason: string) {
  await tx.execute(sql`select set_config('drama.actor', ${who}, true), set_config('drama.reason', ${reason.slice(0, 300)}, true)`);
}

export async function createProduction(db: Database, ownerId: string, projectId: string, sceneId: string, title: string, settings: ProductionSettings) {
  const plan = await buildPlan(db, sceneId);
  return db.transaction(async (tx) => {
    await actor(tx, "utilisateur", "plan calculé");
    const [p] = await tx.insert(productions).values({ ownerId, projectId, sceneId, title, settings, planWarnings: plan.warnings }).returning();
    await tx.insert(productionTasks).values(plan.tasks.map((t, i) => ({
      productionId: p!.id, shotId: t.shotId, beatId: t.beatId, key: t.key, kind: t.kind, label: t.label, position: i, dependsOn: t.dependsOn,
      requiresValidation: t.requiresValidation,
    })));
    return { production: p!, plan };
  });
}

// ---------------------------------------------------------------- résultats

async function activeResult(db: Db, taskId: string) {
  return (await db.select().from(productionResults).where(and(eq(productionResults.taskId, taskId), eq(productionResults.status, "active"))).limit(1))[0] ?? null;
}
async function nextVersion(tx: Tx, taskId: string) {
  const r = await tx.execute<{ n: number }>(sql`select coalesce(max(version), 0)::int + 1 as n from production_results where task_id = ${taskId}`);
  return r.rows[0]!.n;
}

/** Enregistre un résultat CANDIDAT (les candidats non tranchés précédents sont rejetés). */
export async function addCandidate(tx: Tx, task: Task, r: { assetVersionId?: string | null; data?: unknown; origin: "provided" | "line_audio" | "media_job" | "lipsync_track"; mediaJobId?: string | null; note?: string | null }, who: string) {
  await actor(tx, who, "nouveau résultat");
  await tx.update(productionResults).set({ status: "rejected", decidedAt: new Date(), note: "remplacé par un nouveau candidat" })
    .where(and(eq(productionResults.taskId, task.id), eq(productionResults.status, "candidate")));
  const [res] = await tx.insert(productionResults).values({
    taskId: task.id, version: await nextVersion(tx, task.id), assetVersionId: r.assetVersionId ?? null, data: r.data ?? null, origin: r.origin,
    mediaJobId: r.mediaJobId ?? null, note: r.note ?? null,
  }).returning();
  return res!;
}

/** Le candidat devient ACTIF ; l'ancien actif est remplacé ; les étapes qui en dépendent sont à refaire. */
export async function activate(tx: Tx, task: Task, resultId: string, who: string, why: string) {
  await actor(tx, who, why);
  const prev = await activeResult(tx, task.id);
  if (prev) await tx.update(productionResults).set({ status: "replaced", decidedAt: new Date() }).where(eq(productionResults.id, prev.id));
  await tx.update(productionResults).set({ status: "active", decidedAt: new Date() }).where(eq(productionResults.id, resultId));
  await tx.update(productionTasks).set({ status: "validated", stale: false, lastErrorCode: null, lastErrorMessage: null }).where(eq(productionTasks.id, task.id));
  if (prev) await invalidateDependents(tx, task, who);
  const [p] = await tx.select().from(productions).where(eq(productions.id, task.productionId)).limit(1);
  if (p?.status === "completed") await tx.update(productions).set({ status: "running", completedAt: null }).where(eq(productions.id, p.id));
  // Dernière validation (export) : la production est terminée tout de suite.
  const left = await tx.execute<{ n: number }>(sql`select count(*)::int as n from production_tasks where production_id = ${task.productionId} and (status <> 'validated' or stale)`);
  if (p && left.rows[0]!.n === 0) {
    await actor(tx, who, "export validé : production terminée");
    await tx.update(productions).set({ status: "completed", completedAt: new Date() }).where(and(eq(productions.id, p.id), eq(productions.status, "running")));
  }
}

/** Toutes les étapes qui dépendent (même indirectement) de `task` repassent « en attente » et « à refaire ». */
export async function invalidateDependents(tx: Tx, task: Task, who: string) {
  const all = await tx.select().from(productionTasks).where(eq(productionTasks.productionId, task.productionId));
  const hit = new Set<string>([task.key]); let grew = true;
  while (grew) {
    grew = false;
    for (const t of all) if (!hit.has(t.key) && (t.dependsOn as string[]).some((d) => hit.has(d))) { hit.add(t.key); grew = true; }
  }
  hit.delete(task.key);
  if (!hit.size) return;
  await actor(tx, who, `à refaire : « ${task.label} » a changé`);
  await tx.update(productionTasks).set({ status: "blocked", stale: true, mediaJobId: null })
    .where(and(eq(productionTasks.productionId, task.productionId), inArray(productionTasks.key, [...hit])));
}

// ---------------------------------------------------------------- moteur

const assetRefOf = async (db: Db, versionId: string) => {
  const [v] = await db.select({ assetId: assetVersions.assetId, version: assetVersions.version, durationMs: assetVersions.durationMs }).from(assetVersions).where(eq(assetVersions.id, versionId)).limit(1);
  return v!;
};

export class ProductionEngine {
  private running = false; private loop: Promise<void> | null = null; private wake: (() => void) | null = null;
  constructor(private o: { db: Database; tickMs?: number; log?: { error: (o: object, m: string) => void } }) {}

  start() {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        let worked = false;
        try { worked = await this.step(); } catch (e) { this.o.log?.error({ err: (e as Error).message }, "Production : erreur inattendue"); }
        if (!worked && this.running) await new Promise<void>((r) => { this.wake = r; setTimeout(r, this.o.tickMs ?? 1000); });
      }
    })();
  }
  async stop() { this.running = false; this.wake?.(); await this.loop; }

  /** Fait avancer toutes les productions en cours d'un cran. Renvoie vrai si quelque chose a changé. */
  async step(): Promise<boolean> {
    // Les productions terminées restent surveillées : un audio de réplique ou une piste labiale modifiés après coup
    // rouvrent la production (seules les étapes concernées sont à refaire).
    const list = await this.o.db.select().from(productions).where(inArray(productions.status, ["running", "completed"])).orderBy(asc(productions.updatedAt)).limit(40);
    let worked = false;
    for (const p of list) worked = (await this.advance(p)) || worked;
    return worked;
  }
  async drain(max = 50) { let n = 0; while (n < max && (await this.step())) n++; return n; }

  async advance(p: Production): Promise<boolean> {
    const db = this.o.db;
    const tasks = await db.select().from(productionTasks).where(eq(productionTasks.productionId, p.id)).orderBy(asc(productionTasks.position));
    const byKey = new Map(tasks.map((t) => [t.key, t]));
    const shotInfo = new Map((await loadShots(db, [...new Set(tasks.map((t) => t.shotId).filter(Boolean) as string[])])).map((s) => [s.id, s]));
    const ready = (t: Task) => (t.dependsOn as string[]).every((d) => { const x = byKey.get(d); return x?.status === "validated" && !x.stale; });
    const lineOf = (t: Task): Line | null => shotInfo.get(t.shotId ?? "")?.beats.find((b) => b.id === t.beatId)?.line ?? null;
    let changed = false;
    for (const t of tasks) {
      const did = await this.advanceTask(p, t, ready(t), lineOf(t), byKey, shotInfo);
      if (did) { changed = true; const [fresh] = await db.select().from(productionTasks).where(eq(productionTasks.id, t.id)); byKey.set(t.key, fresh!); }
    }
    const final = byKey.get("scene:render");
    if (p.status === "running" && final?.status === "validated" && !final.stale && [...byKey.values()].every((t) => t.status === "validated" && !t.stale)) {
      await db.transaction(async (tx) => { await actor(tx, "worker", "export validé : production terminée"); await tx.update(productions).set({ status: "completed", completedAt: new Date() }).where(eq(productions.id, p.id)); });
      changed = true;
    } else if (changed) await db.update(productions).set({ updatedAt: new Date() }).where(eq(productions.id, p.id));
    return changed;
  }

  private async setStatus(t: Task, status: Task["status"], why: string, extra: Partial<typeof productionTasks.$inferInsert> = {}) {
    await this.o.db.transaction(async (tx) => { await actor(tx, "worker", why); await tx.update(productionTasks).set({ status, ...extra }).where(eq(productionTasks.id, t.id)); });
  }

  private async advanceTask(p: Production, t: Task, depsOk: boolean, line: Line | null, byKey: Map<string, Task>, shotInfo: Map<string, ShotInfo>): Promise<boolean> {
    const db = this.o.db;
    // --- résultats « suivis » : l'audio de la réplique ou la piste labiale ont changé depuis la validation
    if (t.status === "validated" && (t.kind === "voice" || t.kind === "lipsync")) {
      const act = await activeResult(db, t.id);
      if (t.kind === "voice" && act?.origin === "line_audio" && line?.audio && act.assetVersionId !== line.audio.assetVersionId) {
        await db.transaction(async (tx) => { const c = await addCandidate(tx, t, { assetVersionId: line.audio!.assetVersionId, origin: "line_audio", note: "audio de la réplique modifié" }, "worker"); await activate(tx, t, c.id, "worker", "audio de la réplique modifié"); });
        return true;
      }
      if (t.kind === "lipsync" && act && line) {
        const d = act.data as { trackId: string; inputHash: string };
        if (d.inputHash !== trackInputHash(line)) {
          await db.transaction(async (tx) => {
            await actor(tx, "worker", "piste labiale obsolète : la réplique a changé");
            await tx.update(productionTasks).set({ status: "needs_input" }).where(eq(productionTasks.id, t.id));
            await invalidateDependents(tx, t, "worker");
            if (p.status === "completed") await tx.update(productions).set({ status: "running", completedAt: null }).where(eq(productions.id, p.id));
          });
          return true;
        }
      }
      return false;
    }
    // --- contrôle de cohérence automatique d'une vidéo fournie, avant ta validation (4.11)
    if (t.kind === "video" && t.status === "awaiting_validation" && !t.mediaJobId) {
      const prof = await projectProfile(db, p.projectId);
      const [c] = await db.select().from(productionResults).where(and(eq(productionResults.taskId, t.id), eq(productionResults.status, "candidate"))).limit(1);
      if (!prof?.autoCheck || !c?.assetVersionId) return false;
      const ref = await assetRefOf(db, c.assetVersionId);
      try {
        const { job } = await startCoherenceCheck(db, p.ownerId, p.projectId, { assetId: ref.assetId, version: ref.version }, { sceneId: p.sceneId, ...(t.shotId ? { shotId: t.shotId } : {}) });
        await db.update(productionTasks).set({ mediaJobId: job.id }).where(eq(productionTasks.id, t.id));
        return true;
      } catch { return false; }
    }
    if (t.status === "blocked") {
      if (!depsOk) return false;
      if (t.kind === "video") { await this.setStatus(t, "needs_input", "vidéo à fournir"); return true; }
      if (t.kind === "voice" || t.kind === "lipsync") { await this.setStatus(t, "needs_input", "vérification"); return true; }
      await this.setStatus(t, "queued", "étapes précédentes validées"); return true;
    }
    if (t.status === "needs_input") {
      if (t.kind === "voice" && line?.audio) {
        await db.transaction(async (tx) => { const c = await addCandidate(tx, t, { assetVersionId: line.audio!.assetVersionId, origin: "line_audio", note: "audio choisi dans la réplique" }, "worker"); await activate(tx, t, c.id, "worker", "audio de la réplique"); });
        return true;
      }
      if (t.kind === "lipsync" && line) {
        const [tr] = await db.select().from(lipsyncTracks).where(and(eq(lipsyncTracks.beatId, t.beatId!), eq(lipsyncTracks.status, "validated"))).orderBy(desc(lipsyncTracks.version)).limit(1);
        const h = trackInputHash(line);
        if (tr && tr.inputHash === h) {
          await db.transaction(async (tx) => { const c = await addCandidate(tx, t, { data: { trackId: tr.id, version: tr.version, inputHash: h }, origin: "lipsync_track", note: `piste labiale v${tr.version} validée` }, "worker"); await activate(tx, t, c.id, "worker", "piste labiale validée et à jour"); });
          return true;
        }
        const msg = "Valide une piste labiale à jour pour cette réplique (éditeur de performance)";
        if (t.lastErrorMessage !== msg) { await db.update(productionTasks).set({ lastErrorMessage: msg }).where(eq(productionTasks.id, t.id)); return true; }
      }
      return false;
    }
    if (t.status === "queued") {
      let spec: MediaOp;
      try { spec = await this.specFor(p, t, byKey, shotInfo); } catch (e) {
        await this.setStatus(t, "failed", "préparation impossible", { lastErrorCode: "prepare_failed", lastErrorMessage: (e as Error).message }); return true;
      }
      const { job } = await createMediaJob(db, p.ownerId, { idempotencyKey: `prod-${t.id.slice(0, 8)}-${t.attempts + 1}-${randomUUID().slice(0, 8)}`, projectId: p.projectId, sceneId: p.sceneId, ...(t.shotId ? { shotId: t.shotId } : {}), spec });
      await this.setStatus(t, "running", `tâche média lancée (${spec.op})`, { mediaJobId: job.id, attempts: t.attempts + 1, lastErrorCode: null, lastErrorMessage: null });
      return true;
    }
    if (t.status === "running" && t.mediaJobId) {
      const [j] = await db.select().from(mediaJobs).where(eq(mediaJobs.id, t.mediaJobId)).limit(1);
      if (!j || j.status === "pending" || j.status === "running") return false;
      if (j.status === "completed" && j.outputAssetVersionId) {
        await db.transaction(async (tx) => {
          const c = await addCandidate(tx, t, { assetVersionId: j.outputAssetVersionId, origin: "media_job", mediaJobId: j.id, data: { warnings: (j.result as { warnings?: string[] } | null)?.warnings ?? [] } }, "worker");
          if (t.requiresValidation) { await actor(tx, "worker", "résultat à valider"); await tx.update(productionTasks).set({ status: "awaiting_validation" }).where(eq(productionTasks.id, t.id)); }
          else await activate(tx, t, c.id, "worker", "validé automatiquement");
        });
        return true;
      }
      await this.setStatus(t, "failed", "tâche média en échec", { lastErrorCode: j.lastErrorCode ?? "media_failed", lastErrorMessage: j.lastErrorMessage ?? "Traitement échoué" });
      return true;
    }
    return false;
  }

  /** Spécification de la tâche média à partir des résultats ACTIFS des étapes amont. */
  private async specFor(p: Production, t: Task, byKey: Map<string, Task>, shotInfo: Map<string, ShotInfo>): Promise<MediaOp> {
    const db = this.o.db;
    const settings = p.settings as ProductionSettings;
    const activeAsset = async (key: string) => {
      const dep = byKey.get(key); const r = dep ? await activeResult(db, dep.id) : null;
      if (!r?.assetVersionId) throw new Error(`Résultat actif manquant pour « ${dep?.label ?? key} »`);
      return { ...(await assetRefOf(db, r.assetVersionId)), versionId: r.assetVersionId };
    };
    if (t.kind === "mix") {
      const s = shotInfo.get(t.shotId!)!;
      const video = await activeAsset(`shot:${s.id}:video`);
      const lines = [];
      for (const b of lineBeats(s)) {
        const a = await activeAsset(`shot:${s.id}:voice:${b.id}`);
        lines.push({ audio: { assetId: a.assetId, version: a.version }, atMs: b.startMs + b.line!.pauseBeforeMs, gainDb: 0 });
      }
      return { op: "mix_lines", video: { assetId: video.assetId, version: video.version }, lines, keepOriginalAudio: settings.keepOriginalAudio, originalGainDb: -12 };
    }
    const shotKeys = [...shotInfo.keys()].sort((a, b) => (byKey.get(`shot:${a}:video`)!.position - byKey.get(`shot:${b}:video`)!.position));
    if (t.kind === "scene_assembly") {
      const clips = [];
      for (const id of shotKeys) { const a = await activeAsset(byKey.has(`shot:${id}:mix`) ? `shot:${id}:mix` : `shot:${id}:video`); clips.push({ source: { assetId: a.assetId, version: a.version } }); }
      return { op: "assemble", clips, format: settings.format };
    }
    // Rendu final : sous-titres calés sur la durée réelle de chaque plan assemblé.
    const src = await activeAsset("scene:assembly");
    const cues: SubtitleCue[] = [];
    if (settings.subtitles) {
      let offset = 0;
      for (const id of shotKeys) {
        const clip = await activeAsset(byKey.has(`shot:${id}:mix`) ? `shot:${id}:mix` : `shot:${id}:video`);
        const dur = clip.durationMs ?? 0;
        for (const b of lineBeats(shotInfo.get(id)!)) {
          const l = b.line!; const start = b.startMs + l.pauseBeforeMs;
          const voice = byKey.has(`shot:${id}:voice:${b.id}`) ? await activeAsset(`shot:${id}:voice:${b.id}`).catch(() => null) : null;
          const len = voice?.durationMs ?? l.measuredDurationMs ?? Math.max(800, b.plannedMs - l.pauseBeforeMs - l.pauseAfterMs);
          const end = Math.min(start + len, dur);
          if (start < dur && end - start >= 200) cues.push({ startMs: offset + start, endMs: offset + end, text: l.text.slice(0, 300) });
        }
        offset += dur;
      }
    }
    return { op: "render_final", source: { assetId: src.assetId, version: src.version }, format: settings.format, subtitles: cues, burnSubtitles: settings.burnSubtitles, loudnessNormalize: true };
  }
}

export const taskLabel = (k: ProductionTaskKind) => PRODUCTION_TASK_KIND_LABELS[k];

/**
 * Phase 7 — timeline Final Cut pré-remplie depuis une production : un clip par plan (pose des voix validée, sinon
 * vidéo du plan), sous-titres tirés des dialogues calés sur la durée réelle de chaque clip.
 */
export async function productionTimeline(db: Database, p: Production): Promise<TimelineData> {
  const tasks = await db.select().from(productionTasks).where(eq(productionTasks.productionId, p.id)).orderBy(asc(productionTasks.position));
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const shotIds = tasks.filter((t) => t.kind === "video").map((t) => t.shotId!);
  const info = new Map((await loadShots(db, shotIds)).map((s) => [s.id, s]));
  const settings = p.settings as ProductionSettings;
  const data = timelineDataSchema.parse({ format: settings.format, burnSubtitles: settings.burnSubtitles });
  let offset = 0;
  for (const sid of shotIds) {
    const t = byKey.get(`shot:${sid}:mix`) ?? byKey.get(`shot:${sid}:video`);
    const r = t ? await activeResult(db, t.id) : null;
    if (!r?.assetVersionId) continue;
    const ref = await assetRefOf(db, r.assetVersionId);
    data.video.push({ id: `p${data.video.length + 1}`, source: { assetId: ref.assetId, version: ref.version }, transition: { type: "cut", durationMs: 0 }, gainDb: 0, muted: false });
    const dur = ref.durationMs ?? 0;
    if (settings.subtitles) for (const b of lineBeats(info.get(sid)!)) {
      const l = b.line!; const start = b.startMs + l.pauseBeforeMs;
      const end = Math.min(start + (l.measuredDurationMs ?? Math.max(800, b.plannedMs - l.pauseBeforeMs - l.pauseAfterMs)), dur);
      if (start < dur && end - start >= 200) data.subtitles.push({ startMs: offset + start, endMs: offset + end, text: l.text.slice(0, 300) });
    }
    offset += dur;
  }
  return data;
}
