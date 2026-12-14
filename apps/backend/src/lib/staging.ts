/**
 * Phase 4.7 — mise en scène : lecture complète des plans, bible en service, historique, continuité,
 * recette de plan (intention NEUTRE, aucun envoi) et export du storyboard.
 */
import { createHash } from "node:crypto";
import {
  and, artDirectionReferences, artDirectionVersions, artDirections, asc, assetVersions, characterExpressions, characterOutfits,
  characterVoiceVersions, characterVoices, characters, dialogueLines, eq, inArray, isNull, providerModels, shotBeats, shotCharacters,
  shotRevisions, shots, sql, type Database,
} from "@drama/database";
import {
  ART_STYLE_LABELS, BEAT_KIND_LABELS, BODY_REGION_LABELS, CAMERA_HEIGHT_LABELS, CAMERA_MOVEMENT_LABELS, LIP_SYNC_LABELS,
  SCREEN_POSITION_LABELS, SHOT_SIZE_LABELS, TIME_OF_DAY_LABELS, WEATHER_LABELS, computeTimeline, type ArtDirectionInfo,
  type ArtDirectionVersionInfo, type BeatInfo, type ContinuityWarning, type RecipeStage, type ShotCharacterInfo, type ShotInfo,
} from "@drama/shared";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;
type VersionRow = typeof artDirectionVersions.$inferSelect;

// ----------------------------------------------------------------- bible artistique

export function versionInfo(v: VersionRow, refs: ArtDirectionVersionInfo["references"], isCurrent: boolean): ArtDirectionVersionInfo {
  return {
    id: v.id, version: v.version, status: v.status, styleFamily: v.styleFamily, stylePrompt: v.stylePrompt, rendering: v.rendering,
    palette: v.palette, lighting: v.lighting, cameraLanguage: v.cameraLanguage, characterDesign: v.characterDesign,
    environmentDesign: v.environmentDesign, forbidden: v.forbidden, aspectRatio: v.aspectRatio, note: v.note,
    basedOnVersionId: v.basedOnVersionId, createdAt: v.createdAt.toISOString(), validatedAt: v.validatedAt?.toISOString() ?? null,
    isCurrent, references: refs,
  };
}

async function versionReferences(db: Db, versionIds: string[]) {
  if (!versionIds.length) return new Map<string, ArtDirectionVersionInfo["references"]>();
  const rows = await db.select({ r: artDirectionReferences, assetId: assetVersions.assetId, assetVersion: assetVersions.version })
    .from(artDirectionReferences).innerJoin(assetVersions, eq(assetVersions.id, artDirectionReferences.assetVersionId))
    .where(inArray(artDirectionReferences.versionId, versionIds)).orderBy(asc(artDirectionReferences.createdAt));
  const out = new Map<string, ArtDirectionVersionInfo["references"]>();
  for (const x of rows) {
    const list = out.get(x.r.versionId) ?? [];
    list.push({ id: x.r.id, assetId: x.assetId, assetVersion: x.assetVersion, note: x.r.note });
    out.set(x.r.versionId, list);
  }
  return out;
}

export async function artDirectionInfos(db: Db, projectId: string, opts: { includeArchived?: boolean } = {}): Promise<ArtDirectionInfo[]> {
  const ads = await db.select().from(artDirections)
    .where(and(eq(artDirections.projectId, projectId), opts.includeArchived ? undefined : isNull(artDirections.archivedAt)))
    .orderBy(asc(artDirections.createdAt));
  if (!ads.length) return [];
  const versions = await db.select().from(artDirectionVersions)
    .where(inArray(artDirectionVersions.artDirectionId, ads.map((a) => a.id))).orderBy(asc(artDirectionVersions.version));
  const refs = await versionReferences(db, versions.map((v) => v.id));
  return ads.map((a) => ({
    id: a.id, projectId: a.projectId, name: a.name, isPrimary: a.isPrimary, currentVersionId: a.currentVersionId,
    archivedAt: a.archivedAt?.toISOString() ?? null,
    versions: versions.filter((v) => v.artDirectionId === a.id).map((v) => versionInfo(v, refs.get(v.id) ?? [], v.id === a.currentVersionId)),
  }));
}

export interface ResolvedBible { artDirectionId: string; name: string; version: ArtDirectionVersionInfo; frozenByShot: boolean }

/**
 * Bible appliquée : celle figée au verrouillage du plan, sinon la version EN SERVICE (validée) de la bible
 * principale du projet. Une version en brouillon n'est jamais appliquée.
 */
export async function resolveBible(db: Db, projectId: string, lockedVersionId: string | null): Promise<ResolvedBible | null> {
  let row: { a: typeof artDirections.$inferSelect; v: VersionRow } | undefined;
  if (lockedVersionId) {
    [row] = await db.select({ a: artDirections, v: artDirectionVersions }).from(artDirectionVersions)
      .innerJoin(artDirections, eq(artDirections.id, artDirectionVersions.artDirectionId))
      .where(eq(artDirectionVersions.id, lockedVersionId)).limit(1);
  } else {
    [row] = await db.select({ a: artDirections, v: artDirectionVersions }).from(artDirections)
      .innerJoin(artDirectionVersions, eq(artDirectionVersions.id, artDirections.currentVersionId))
      .where(and(eq(artDirections.projectId, projectId), eq(artDirections.isPrimary, true), isNull(artDirections.archivedAt))).limit(1);
  }
  if (!row || row.v.status !== "validated") return null;
  const refs = await versionReferences(db, [row.v.id]);
  return { artDirectionId: row.a.id, name: row.a.name, version: versionInfo(row.v, refs.get(row.v.id) ?? [], row.a.currentVersionId === row.v.id), frozenByShot: Boolean(lockedVersionId) };
}

export function seriesValues(b: ResolvedBible | null): Record<string, string | null> {
  if (!b) return {};
  const v = b.version;
  return {
    "series.style": v.stylePrompt, "series.style_family": ART_STYLE_LABELS[v.styleFamily], "series.rendering": v.rendering,
    "series.palette": v.palette, "series.lighting": v.lighting, "series.camera_language": v.cameraLanguage,
    "series.character_design": v.characterDesign, "series.environment_design": v.environmentDesign,
    "series.forbidden": v.forbidden, "series.aspect_ratio": v.aspectRatio,
  };
}

// ----------------------------------------------------------------- plans complets

export async function loadShots(db: Db, shotIds: string[]): Promise<ShotInfo[]> {
  if (!shotIds.length) return [];
  const [rows, cast, beats, lines] = await Promise.all([
    db.select().from(shots).where(inArray(shots.id, shotIds)),
    db.select({ sc: shotCharacters, name: characters.name, outfitName: characterOutfits.name, expressionName: characterExpressions.name })
      .from(shotCharacters).innerJoin(characters, eq(characters.id, shotCharacters.characterId))
      .leftJoin(characterOutfits, eq(characterOutfits.id, shotCharacters.outfitId))
      .leftJoin(characterExpressions, eq(characterExpressions.id, shotCharacters.expressionId))
      .where(inArray(shotCharacters.shotId, shotIds)).orderBy(asc(shotCharacters.createdAt), asc(characters.name)),
    db.select({ b: shotBeats, expressionName: characterExpressions.name }).from(shotBeats)
      .leftJoin(characterExpressions, eq(characterExpressions.id, shotBeats.expressionId))
      .where(inArray(shotBeats.shotId, shotIds)).orderBy(asc(shotBeats.position), asc(shotBeats.createdAt)),
    db.select({ l: dialogueLines, voiceVersion: characterVoiceVersions.version, voiceName: characterVoices.name,
      audioAssetId: assetVersions.assetId, audioVersion: assetVersions.version, audioDurationMs: assetVersions.durationMs })
      .from(dialogueLines).leftJoin(characterVoiceVersions, eq(characterVoiceVersions.id, dialogueLines.voiceVersionId))
      .leftJoin(characterVoices, eq(characterVoices.id, characterVoiceVersions.voiceId))
      .leftJoin(assetVersions, eq(assetVersions.id, dialogueLines.audioAssetVersionId))
      .where(inArray(dialogueLines.shotId, shotIds)),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return shotIds.filter((id) => byId.has(id)).map((id) => {
    const s = byId.get(id)!;
    const characters: ShotCharacterInfo[] = cast.filter((c) => c.sc.shotId === id).map((c) => ({
      characterId: c.sc.characterId, name: c.name, outfitId: c.sc.outfitId, outfitName: c.outfitName, expressionId: c.sc.expressionId,
      expressionName: c.expressionName, screenPosition: c.sc.screenPosition, props: c.sc.props, marks: c.sc.marks, continuityNote: c.sc.continuityNote,
    }));
    const own = beats.filter((x) => x.b.shotId === id);
    const withLines = own.map(({ b, expressionName }) => {
      const l = lines.find((x) => x.l.beatId === b.id);
      return { b, expressionName, line: l ? {
        text: l.l.text, delivery: l.l.delivery, pronunciation: l.l.pronunciation, language: l.l.language, lipSync: l.l.lipSync,
        voiceVersionId: l.l.voiceVersionId, voiceVersion: l.voiceVersion ?? null, voiceName: l.voiceName ?? null, measuredDurationMs: l.l.measuredDurationMs,
        rate: l.l.rate, articulation: l.l.articulation, pauseBeforeMs: l.l.pauseBeforeMs, pauseAfterMs: l.l.pauseAfterMs,
        syncOffsetMs: l.l.syncOffsetMs, emotion: l.l.emotion, continuesFromBeatId: l.l.continuesFromBeatId,
        audio: l.l.audioAssetVersionId && l.audioAssetId ? { assetId: l.audioAssetId, version: l.audioVersion!, assetVersionId: l.l.audioAssetVersionId, durationMs: l.audioDurationMs ?? null } : null,
      } : null };
    });
    const tl = computeTimeline(withLines.map(({ b, line }) => ({ id: b.id, kind: b.kind, timing: b.timing, durationMs: b.durationMs, line })));
    const beatInfos: BeatInfo[] = withLines.map(({ b, line, expressionName }, i) => ({
      id: b.id, position: b.position, kind: b.kind, timing: b.timing, characterId: b.characterId, targetCharacterId: b.targetCharacterId,
      expressionId: b.expressionId, expressionName: expressionName ?? null, bodyRegion: b.bodyRegion, description: b.description, intention: b.intention, intensity: b.intensity,
      durationMs: b.durationMs, line, startMs: tl.entries[i]!.startMs, plannedMs: tl.entries[i]!.durationMs, timingSource: tl.entries[i]!.source,
    }));
    return {
      id: s.id, sceneId: s.sceneId, episodeId: s.episodeId, position: s.position, title: s.title, description: s.description,
      shotSize: s.shotSize, cameraMovement: s.cameraMovement, cameraHeight: s.cameraHeight, cameraAngleId: s.cameraAngleId, lens: s.lens,
      durationMs: s.durationMs, transitionIn: s.transitionIn, timeOfDay: s.timeOfDay, weather: s.weather, continuityNote: s.continuityNote,
      status: s.status, revision: s.revision, lockedArtDirectionVersionId: s.lockedArtDirectionVersionId, lockedAt: s.lockedAt?.toISOString() ?? null,
      characters, beats: beatInfos, timelineMs: tl.totalMs,
    };
  });
}

/** Instantané COMPLET du plan après une modification (historique en ajout seul). `bump` : la révision a déjà été incrémentée ou pas. */
export async function recordRevision(tx: Tx, shotId: string, reason: string, opts: { bumped?: boolean } = {}) {
  let revision: number;
  if (opts.bumped) {
    const [r] = await tx.select({ revision: shots.revision }).from(shots).where(eq(shots.id, shotId));
    revision = r!.revision;
  } else {
    const [r] = await tx.update(shots).set({ revision: sql`${shots.revision} + 1`, updatedAt: new Date() }).where(eq(shots.id, shotId)).returning({ revision: shots.revision });
    revision = r!.revision;
  }
  const [snap] = await loadShots(tx, [shotId]);
  await tx.insert(shotRevisions).values({ shotId, revision, reason, snapshot: snap as unknown as Record<string, unknown> });
  return revision;
}

// ----------------------------------------------------------------- textes de mise en scène (variables shot.*)

const fmtS = (ms: number) => `${(ms / 1000).toFixed(ms % 100 ? 2 : 1).replace(".", ",")} s`;
const nameOf = (shot: ShotInfo, id: string | null) => (id ? shot.characters.find((c) => c.characterId === id)?.name ?? "?" : null);

export function beatText(shot: ShotInfo, b: BeatInfo): string {
  const who = nameOf(shot, b.characterId);
  const target = nameOf(shot, b.targetCharacterId);
  const parts = [
    `${fmtS(b.startMs)}–${fmtS(b.startMs + b.plannedMs)}`,
    [BEAT_KIND_LABELS[b.kind], who].filter(Boolean).join(" · "),
  ];
  const detail: string[] = [];
  if (b.kind === "line" && b.line) detail.push(`« ${b.line.text} »${b.line.delivery ? ` (${b.line.delivery})` : ""}`);
  if (b.description) detail.push(b.description);
  if (target) detail.push(`vers ${target}`);
  if (b.expressionName) detail.push(`expression : ${b.expressionName}`);
  if (b.bodyRegion) detail.push(`(${BODY_REGION_LABELS[b.bodyRegion]})`);
  if (b.intensity) detail.push(`intensité ${b.intensity}/5`);
  if (b.intention) detail.push(`intention : ${b.intention}`);
  return `${parts.join(" — ")} : ${detail.join(", ")}`.trim();
}

export function shotValues(shot: ShotInfo): Record<string, string | null> {
  const chars = shot.characters.map((c) => [
    c.name, SCREEN_POSITION_LABELS[c.screenPosition].toLowerCase(),
    c.outfitName ? `tenue : ${c.outfitName}` : null, c.expressionName ? `expression : ${c.expressionName}` : null,
  ].filter(Boolean).join(", "));
  const action = shot.beats.filter((b) => b.kind !== "line").map((b) => beatText(shot, b));
  const dialogue = shot.beats.filter((b) => b.kind === "line" && b.line).map((b) => `${nameOf(shot, b.characterId)} : « ${b.line!.text} »${b.line!.delivery ? ` (${b.line!.delivery})` : ""}`);
  const continuity = [
    ...shot.characters.flatMap((c) => [c.props ? `${c.name} tient / porte : ${c.props}` : null, c.marks ? `${c.name} : ${c.marks}` : null]),
    shot.timeOfDay && shot.timeOfDay !== "any" ? `moment : ${TIME_OF_DAY_LABELS[shot.timeOfDay as keyof typeof TIME_OF_DAY_LABELS]}` : null,
    shot.weather && shot.weather !== "any" ? `météo : ${WEATHER_LABELS[shot.weather as keyof typeof WEATHER_LABELS]}` : null,
  ].filter((x): x is string => Boolean(x));
  return {
    "shot.title": shot.title, "shot.description": shot.description, "shot.size": SHOT_SIZE_LABELS[shot.shotSize],
    "shot.camera_movement": CAMERA_MOVEMENT_LABELS[shot.cameraMovement], "shot.camera_height": CAMERA_HEIGHT_LABELS[shot.cameraHeight],
    "shot.duration": fmtS(shot.durationMs), "shot.characters": chars.length ? chars.join(" ; ") : null,
    "shot.action": action.length ? action.join("\n") : null, "shot.dialogue": dialogue.length ? dialogue.join("\n") : null,
    "shot.continuity": continuity.length ? continuity.join(" ; ") : null,
  };
}

// ----------------------------------------------------------------- continuité

/**
 * Contrôle d'un épisode (plans dans l'ordre séquences → scènes → plans). Une différence entre deux plans
 * consécutifs d'une même scène est une rupture, sauf si elle est notée comme voulue (note de continuité).
 */
export function continuityWarnings(ordered: ShotInfo[]): ContinuityWarning[] {
  const out: ContinuityWarning[] = [];
  let prev: ShotInfo | null = null;
  for (const s of ordered) {
    if (!s.beats.length) out.push({ level: "info", code: "no_beats", shotId: s.id, message: `« ${s.title} » : aucun temps de jeu` });
    if (s.timelineMs > s.durationMs) out.push({ level: "warning", code: "timeline_overflow", shotId: s.id, message: `« ${s.title} » : le jeu dure ${fmtS(s.timelineMs)} pour un plan de ${fmtS(s.durationMs)}` });
    for (const c of s.characters) {
      if (!c.outfitId) out.push({ level: "info", code: "outfit_unset", shotId: s.id, characterId: c.characterId, message: `« ${s.title} » : tenue de ${c.name} non précisée` });
    }
    for (const b of s.beats) {
      if (b.kind !== "line" || !b.line) continue;
      const who = nameOf(s, b.characterId) ?? "?";
      if (!b.line.voiceVersionId) out.push({ level: "warning", code: "voice_missing", shotId: s.id, characterId: b.characterId ?? undefined, message: `« ${s.title} » : réplique de ${who} sans voix validée` });
      const pos = s.characters.find((c) => c.characterId === b.characterId)?.screenPosition;
      if (b.line.lipSync === "on_screen" && pos === "off_screen") {
        out.push({ level: "warning", code: "lipsync_off_screen", shotId: s.id, characterId: b.characterId ?? undefined, message: `« ${s.title} » : ${who} est hors champ mais sa réplique demande des lèvres synchronisées (${LIP_SYNC_LABELS.on_screen})` });
      }
    }
    if (prev && prev.sceneId === s.sceneId) {
      for (const c of s.characters) {
        const p = prev.characters.find((x) => x.characterId === c.characterId);
        if (!p || c.continuityNote) continue;
        if (p.outfitId && c.outfitId !== p.outfitId) {
          out.push({ level: "error", code: "outfit_changed", shotId: s.id, characterId: c.characterId, message: `« ${s.title} » : ${c.name} change de tenue (${p.outfitName ?? "?"} → ${c.outfitName ?? "aucune"}) dans la même scène` });
        }
        if ((p.props ?? "") !== (c.props ?? "")) out.push({ level: "warning", code: "props_changed", shotId: s.id, characterId: c.characterId, message: `« ${s.title} » : accessoires de ${c.name} différents du plan précédent` });
        if ((p.marks ?? "") !== (c.marks ?? "")) out.push({ level: "warning", code: "marks_changed", shotId: s.id, characterId: c.characterId, message: `« ${s.title} » : marques / coiffure de ${c.name} différentes du plan précédent` });
      }
      if (!s.continuityNote) {
        const differs = (a: string | null, b: string | null) => Boolean(a && b && a !== "any" && b !== "any" && a !== b);
        if (differs(prev.timeOfDay, s.timeOfDay)) out.push({ level: "warning", code: "time_changed", shotId: s.id, message: `« ${s.title} » : le moment de la journée change dans la même scène` });
        if (differs(prev.weather, s.weather)) out.push({ level: "warning", code: "weather_changed", shotId: s.id, message: `« ${s.title} » : la météo change dans la même scène` });
      }
    }
    prev = s;
  }
  return out;
}

// ----------------------------------------------------------------- recette de plan

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function stageModels(db: Db) {
  const rows = await db.select().from(providerModels).where(eq(providerModels.available, true)).orderBy(asc(providerModels.adapterId), asc(providerModels.modelId));
  const by = (kind: string) => rows.filter((m) => m.kind === kind).map((m) => ({ ref: `${m.adapterId}/${m.modelId}`, label: m.label, simulated: m.isSimulated }));
  return { image: by("image"), video: by("video"), voice: by("voice") };
}

/**
 * Étapes de production d'un plan et leurs dépendances. Les étapes sans moteur (lip sync, animation faciale et
 * corporelle, assemblage) sont DÉCLARÉES pour préparer les phases suivantes, jamais simulées comme faites.
 */
export function recipeStages(shot: ShotInfo, models: Awaited<ReturnType<typeof stageModels>>): RecipeStage[] {
  const stages: RecipeStage[] = [
    { id: "keyframe", kind: "image", label: "Image clé du plan", dependsOn: [], models: models.image, plannedPhase: null },
    { id: "animation", kind: "video", label: "Animation du plan", dependsOn: ["keyframe"], models: models.video, plannedPhase: null },
  ];
  const lines = shot.beats.filter((b) => b.kind === "line" && b.line);
  for (const b of lines) {
    const who = nameOf(shot, b.characterId) ?? "?";
    stages.push({ id: `voice:${b.id}`, kind: "voice", label: `Voix — ${who}`, dependsOn: [], models: models.voice, plannedPhase: null, beatId: b.id });
    if (b.line!.lipSync === "on_screen") {
      stages.push({ id: `lipsync:${b.id}`, kind: "lipsync", label: `Synchronisation labiale — ${who}`, dependsOn: ["animation", `voice:${b.id}`], models: [], plannedPhase: "4.8", beatId: b.id });
    }
  }
  if (shot.beats.some((b) => b.bodyRegion || b.kind === "expression" || b.kind === "gesture" || b.kind === "movement")) {
    stages.push({ id: "performance", kind: "performance", label: "Jeu facial et corporel dirigé", dependsOn: ["keyframe"], models: [], plannedPhase: "4.8" });
  }
  stages.push({ id: "assembly", kind: "assembly", label: "Assemblage du plan (image + voix)", dependsOn: stages.map((s) => s.id), models: [], plannedPhase: "4.9" });
  return stages;
}

