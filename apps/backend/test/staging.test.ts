/**
 * Phase 4.7 — mise en scène : bible artistique multi-styles versionnée, plans, temps de jeu ordonnés, répliques à
 * voix figée, continuité, verrouillage, historique, recette à blanc, export du storyboard, génération SIMULÉE depuis
 * un plan. Aucun modèle, aucun appel réel, aucun crédit.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeTimeline, estimateLineMs } from "@drama/shared";
import { GenerationEngine } from "../src/lib/engine.js";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

type Guard = { blocked: Array<{ kind: string; host: string }> };
const guard = () => (globalThis as unknown as { __networkGuard: Guard }).__networkGuard;

let env: TestEnv; let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = async (method: string, url: string, body?: unknown, cookie = A) => {
  const r = await call(cookie, method, url, body);
  if (r.statusCode >= 300) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
};
const sqlErr = async (q: string, params: unknown[] = []) => {
  try { await env.pool.query(q, params); return null; } catch (e) { return (e as { constraint?: string }).constraint ?? String(e); }
};

const TOON = {
  name: "Toon cinéma", styleFamily: "3d_toon", stylePrompt: "Animation 3D toon cinématographique, personnages expressifs",
  rendering: "Ombrage doux", lighting: "Trois points", characterDesign: "Grands yeux", forbidden: "Photo-réalisme", aspectRatio: "9:16",
};

beforeAll(async () => {
  guard().blocked.length = 0;
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  ids.img = await upload(env.app, A, "img.png");
  for (const n of [1, 2]) {
    ids[`p${n}`] = (await ok("POST", "/api/projects", { name: `Série ${n}` })).project.id;
    const s = (await ok("POST", `/api/projects/${ids[`p${n}`]}/seasons`, { number: 1 })).season.id;
    ids[`ep${n}`] = (await ok("POST", `/api/seasons/${s}/episodes`, { number: 1, title: `Épisode ${n}` })).episode.id;
  }
  for (const [k, name] of [["lina", "Lina"], ["sami", "Sami"]] as const) {
    ids[k] = (await ok("POST", "/api/characters", { name, identityPrompt: `${name}, identité permanente` })).character.id;
    for (const p of ["p1", "p2"]) await ok("POST", `/api/characters/${ids[k]}/projects`, { projectId: ids[p] });
  }
  ids.outfitCoat = (await ok("POST", `/api/characters/${ids.lina}/outfits`, { name: "Manteau rouge" })).item.id;
  ids.outfitApron = (await ok("POST", `/api/characters/${ids.lina}/outfits`, { name: "Tablier" })).item.id;
  ids.smile = (await ok("POST", `/api/characters/${ids.lina}/expressions`, { name: "Sourire en coin" })).item.id;
  ids.samiAngry = (await ok("POST", `/api/characters/${ids.sami}/expressions`, { name: "Colère" })).item.id;
  // Voix VALIDÉE de Lina (moteur simulé), pour les répliques.
  ids.voice = (await ok("POST", `/api/characters/${ids.lina}/voices`, { name: "Voix de Lina", isPrimary: true })).item.id;
  const v1 = (await ok("POST", `/api/characters/${ids.lina}/voices/${ids.voice}/versions`, { model: "simulated-media/voice-free", voiceKey: "sim-fr-b" })).voice.versions[0].id;
  await ok("POST", `/api/characters/${ids.lina}/voices/${ids.voice}/versions/${v1}/validate`, { makeCurrent: true });
  ids.voiceV1 = v1;
  const seq = (await ok("POST", `/api/episodes/${ids.ep1}/sequences`, { title: "Ouverture" })).sequence.id;
  ids.seq = seq;
  ids.scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Le café", description: "Lina et Sami se retrouvent" })).scene.id;
  for (const c of ["lina", "sami"]) await ok("POST", `/api/scenes/${ids.scene}/characters`, { characterId: ids[c] });
  for (const adapterId of ["simulated-image", "simulated-media"]) await ok("POST", "/api/provider-accounts", { adapterId, apiKey: `fake_ok_${adapterId}-123456` });
});
afterAll(async () => { await env?.close(); });

// =============================================================== bible artistique

describe("Bible artistique de série (multi-styles, versionnée)", () => {
  it("crée la bible de référence 3D toon en brouillon ; elle n'est pas en service tant qu'elle n'est pas validée", async () => {
    const r = (await ok("POST", `/api/projects/${ids.p1}/art-directions`, TOON)).artDirection;
    ids.ad = r.id;
    expect(r).toMatchObject({ isPrimary: true, currentVersionId: null });
    expect(r.versions[0]).toMatchObject({ version: 1, status: "draft", styleFamily: "3d_toon", aspectRatio: "9:16" });
    ids.adV1 = r.versions[0].id;
  });

  it("une deuxième bible (autre style) coexiste dans le même projet sans devenir principale", async () => {
    const r = (await ok("POST", `/api/projects/${ids.p1}/art-directions`, { ...TOON, name: "2D test", styleFamily: "2d_animation", stylePrompt: "Animation 2D" })).artDirection;
    expect(r.isPrimary).toBe(false);
    ids.ad2 = r.id;
    const list = (await ok("GET", `/api/projects/${ids.p1}/art-directions`)).artDirections;
    expect(list.map((x: { versions: Array<{ styleFamily: string }> }) => x.versions[0]!.styleFamily)).toEqual(["3d_toon", "2d_animation"]);
  });

  it("une autre série a sa propre bible (réaliste) sans fuite de style", async () => {
    const r = (await ok("POST", `/api/projects/${ids.p2}/art-directions`, { ...TOON, name: "Réaliste", styleFamily: "realistic", stylePrompt: "Image cinéma réaliste" })).artDirection;
    await ok("POST", `/api/art-directions/${r.id}/versions/${r.versions[0].id}/validate`, { makeCurrent: true });
    expect((await ok("GET", `/api/projects/${ids.p1}/art-directions`)).artDirections.some((x: { id: string }) => x.id === r.id)).toBe(false);
  });

  it("brouillon modifiable + référence de style ; validation → figée, en service", async () => {
    await ok("PATCH", `/api/art-directions/${ids.ad}/versions/${ids.adV1}`, { palette: "Chaud et saturé" });
    await ok("POST", `/api/art-directions/${ids.ad}/versions/${ids.adV1}/references`, { assetId: ids.img, note: "Planche de style" });
    const r = (await ok("POST", `/api/art-directions/${ids.ad}/versions/${ids.adV1}/validate`, { makeCurrent: false })).artDirection;
    expect(r.currentVersionId).toBe(ids.adV1); // première validation : devient la version en service
    expect(r.versions[0]).toMatchObject({ status: "validated", palette: "Chaud et saturé" });
    expect(r.versions[0].references).toHaveLength(1);
  });

  it("une version validée ne se modifie plus : ni par l'API, ni directement dans la base", async () => {
    expect((await call(A, "PATCH", `/api/art-directions/${ids.ad}/versions/${ids.adV1}`, { palette: "x" })).json().error).toBe("art_direction_version_frozen");
    expect((await call(A, "POST", `/api/art-directions/${ids.ad}/versions/${ids.adV1}/references`, { assetId: ids.img })).statusCode).toBe(409);
    expect(await sqlErr("update art_direction_versions set style_prompt = 'piraté' where id = $1", [ids.adV1])).toBe("art_direction_versions_frozen");
    expect(await sqlErr("delete from art_direction_versions where id = $1", [ids.adV1])).toBe("art_direction_versions_frozen");
    expect(await sqlErr("delete from art_direction_references where version_id = $1", [ids.adV1])).toBe("art_direction_references_frozen");
  });

  it("v2 basée sur v1 reprend ses références ; validée SANS mise en service, v1 reste en service ; bascule explicite", async () => {
    const r = (await ok("POST", `/api/art-directions/${ids.ad}/versions`, { ...TOON, stylePrompt: "Toon v2", basedOnVersionId: ids.adV1 })).artDirection;
    const v2 = r.versions.find((v: { version: number }) => v.version === 2);
    ids.adV2 = v2.id;
    expect(v2.references).toHaveLength(1);
    const after = (await ok("POST", `/api/art-directions/${ids.ad}/versions/${ids.adV2}/validate`, { makeCurrent: false })).artDirection;
    expect(after.currentVersionId).toBe(ids.adV1);
    expect(await sqlErr("update art_directions set current_version_id = null where id = $1", [ids.ad])).toBe("art_directions_current_validated");
  });

  it("refuse la mise en service d'un brouillon ; la bible principale ne s'archive pas", async () => {
    const r = (await ok("POST", `/api/art-directions/${ids.ad}/versions`, { ...TOON, stylePrompt: "Toon v3" })).artDirection;
    const v3 = r.versions.find((v: { version: number }) => v.version === 3).id;
    expect((await call(A, "POST", `/api/art-directions/${ids.ad}/current`, { versionId: v3 })).json().error).toBe("art_direction_version_not_validated");
    expect((await call(A, "POST", `/api/art-directions/${ids.ad}/archive`)).json().error).toBe("primary_art_direction");
    expect((await call(A, "POST", `/api/art-directions/${ids.ad2}/archive`)).statusCode).toBe(200);
  });
});

// =============================================================== plans et jeu

describe("Plans, personnages et continuité héritée", () => {
  it("crée un plan ; refuse un personnage absent de la scène ; refuse la tenue d'un autre personnage", async () => {
    const s = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Plan 1 — entrée", shotSize: "medium", cameraMovement: "dolly_in", durationMs: 6000, timeOfDay: "day" })).shot;
    ids.shot1 = s.id;
    expect(s).toMatchObject({ position: 1, status: "draft", revision: 1, characters: [] });
    const outsider = (await ok("POST", "/api/characters", { name: "Inconnu" })).character.id;
    expect((await call(A, "POST", `/api/shots/${ids.shot1}/characters`, { characterId: outsider })).json().error).toBe("not_in_scene");
    expect((await call(A, "POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.sami, outfitId: ids.outfitCoat })).json().error).toBe("outfit_not_of_character");
    await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.lina, outfitId: ids.outfitCoat, expressionId: ids.smile, screenPosition: "left", props: "Tasse de café" });
    const r = (await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.sami, screenPosition: "right" })).shot;
    expect(r.characters.map((c: { name: string }) => c.name)).toEqual(["Lina", "Sami"]);
    expect(r.revision).toBe(3);
  });

  it("le plan suivant HÉRITE des personnages, tenues, accessoires et du moment de la journée", async () => {
    const s = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Plan 2 — contrechamp", shotSize: "close" })).shot;
    ids.shot2 = s.id;
    expect(s.timeOfDay).toBe("day");
    expect(s.characters.find((c: { name: string }) => c.name === "Lina")).toMatchObject({ outfitName: "Manteau rouge", props: "Tasse de café", screenPosition: "left" });
    const fresh = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Plan neutre", inherit: false })).shot;
    expect(fresh.characters).toEqual([]);
    await ok("POST", `/api/shots/${fresh.id}/archive`);
  });

  it("un personnage d'un plan ne peut plus quitter la scène", async () => {
    expect((await call(A, "POST", `/api/scenes/${ids.scene}/characters/${ids.sami}/remove`)).json().error).toBe("in_shots");
  });
});

describe("Temps de jeu ordonnés, regards, réactions, répliques", () => {
  it("compose un jeu fin : action, regard vers Sami, réplique (voix figée), réaction simultanée, expression", async () => {
    await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "action", characterId: ids.lina, description: "pose sa tasse", bodyRegion: "hands", durationMs: 1200 });
    await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "look", characterId: ids.lina, targetCharacterId: ids.sami, bodyRegion: "eyes", intention: "elle le jauge" });
    const line = await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "line", characterId: ids.lina, line: { text: "Tu es en retard, encore.", delivery: "amusée", language: "fr-BE" } });
    ids.lineBeat = line.beatId;
    await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "reaction", characterId: ids.sami, timing: "with_previous", targetCharacterId: ids.lina, description: "baisse les yeux", intensity: 2 });
    const r = (await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "expression", characterId: ids.sami, expressionId: ids.samiAngry })).shot;
    expect(r.beats.map((b: { kind: string }) => b.kind)).toEqual(["action", "look", "line", "reaction", "expression"]);
    const l = r.beats[2];
    expect(l.line).toMatchObject({ text: "Tu es en retard, encore.", voiceVersionId: ids.voiceV1, voiceVersion: 1, lipSync: "on_screen" });
    // Minutage : action 1,2 s ; regard 0,8 s ; réplique estimée ; réaction EN MÊME TEMPS que la réplique.
    expect(r.beats.map((b: { startMs: number }) => b.startMs)).toEqual([0, 1200, 2000, 2000, 2000 + estimateLineMs("Tu es en retard, encore.")]);
    expect(r.beats[3].timingSource).toBe("default");
    expect(l.timingSource).toBe("estimated");
  });

  it("refuse : personnage hors plan, regard vers soi-même, pause avec personnage, expression d'un autre personnage", async () => {
    const outsider = (await ok("POST", "/api/characters", { name: "Figurant" })).character.id;
    const bad = async (b: Record<string, unknown>) => (await call(A, "POST", `/api/shots/${ids.shot1}/beats`, b)).json().error;
    expect(await bad({ kind: "action", characterId: outsider, description: "x" })).toBe("not_in_shot");
    expect(await bad({ kind: "look", characterId: ids.lina, targetCharacterId: ids.lina })).toBe("beat_target_self");
    expect(await bad({ kind: "pause", characterId: ids.lina })).toBe("beat_no_character");
    expect(await bad({ kind: "action" })).toBe("beat_needs_character");
    expect(await bad({ kind: "expression", characterId: ids.lina, expressionId: ids.samiAngry })).toBe("expression_not_of_character");
    expect((await call(A, "POST", `/api/shots/${ids.shot1}/beats`, { kind: "line", characterId: ids.lina })).statusCode).toBe(400);
  });

  it("la base refuse aussi les incohérences (clés composées et garde-fous)", async () => {
    expect(await sqlErr("insert into shot_beats (shot_id, position, kind, character_id) values ($1, 99, 'action', $2)", [ids.shot2, randomUUID()])).toBe("shot_beats_character_fk");
    expect(await sqlErr("insert into shot_beats (shot_id, position, kind) values ($1, 99, 'action')", [ids.shot1])).toBe("shot_beats_character_rule");
    expect(await sqlErr("update shot_beats set kind = 'action' where id = $1", [ids.lineBeat])).toBe("dialogue_lines_beat_kind");
  });

  it("la voix d'une réplique NE CHANGE PAS quand la voix en service change ; seulement sur demande explicite", async () => {
    const v2 = (await ok("POST", `/api/characters/${ids.lina}/voices/${ids.voice}/versions`, { model: "simulated-media/voice-free", voiceKey: "sim-fr-a" })).voice.versions.find((v: { version: number }) => v.version === 2).id;
    await ok("POST", `/api/characters/${ids.lina}/voices/${ids.voice}/versions/${v2}/validate`, { makeCurrent: true });
    ids.voiceV2 = v2;
    let shot = (await ok("GET", `/api/shots/${ids.shot1}`)).shot;
    expect(shot.beats[2].line.voiceVersionId).toBe(ids.voiceV1);
    shot = (await ok("PATCH", `/api/beats/${ids.lineBeat}`, { line: { refreshVoice: true } })).shot;
    expect(shot.beats[2].line.voiceVersionId).toBe(ids.voiceV2);
    // Une voix non validée ne peut pas être imposée, même directement dans la base.
    const draft = (await ok("POST", `/api/characters/${ids.lina}/voices/${ids.voice}/versions`, { model: "simulated-media/voice-free", voiceKey: "sim-fr-a" })).voice.versions.at(-1).id;
    expect(await sqlErr("update dialogue_lines set voice_version_id = $1 where beat_id = $2", [draft, ids.lineBeat])).toBe("dialogue_lines_voice_validated");
  });

  it("insertion après un temps de jeu, réordonnancement, suppression ; historique complet en ajout seul", async () => {
    const pause = (await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "pause", afterBeatId: ids.lineBeat, durationMs: 500 })).beatId;
    let s = (await ok("GET", `/api/shots/${ids.shot1}`)).shot;
    expect(s.beats.map((b: { kind: string }) => b.kind)).toEqual(["action", "look", "line", "pause", "reaction", "expression"]);
    const order = s.beats.map((b: { id: string }) => b.id);
    s = (await ok("POST", `/api/shots/${ids.shot1}/beats/order`, { ids: [order[1], order[0], ...order.slice(2)] })).shot;
    expect(s.beats[0].kind).toBe("look");
    s = (await ok("POST", `/api/beats/${pause}/remove`)).shot;
    expect(s.beats).toHaveLength(5);
    const revs = (await ok("GET", `/api/shots/${ids.shot1}/revisions`)).revisions;
    expect(revs[0].revision).toBe(s.revision);
    expect(revs.length).toBe(s.revision);
    expect(revs[0].snapshot.beats).toHaveLength(5);
    expect(await sqlErr("delete from shot_revisions where shot_id = $1", [ids.shot1])).not.toBeNull();
  });

  it("duplique un plan (jeu et voix figées compris) juste après l'original", async () => {
    const d = (await ok("POST", `/api/shots/${ids.shot1}/duplicate`)).shot;
    expect(d.position).toBe(2);
    expect(d.beats.map((b: { kind: string }) => b.kind)).toEqual((await ok("GET", `/api/shots/${ids.shot1}`)).shot.beats.map((b: { kind: string }) => b.kind));
    expect(d.beats.find((b: { kind: string }) => b.kind === "line").line.voiceVersionId).toBe(ids.voiceV2);
    await ok("POST", `/api/shots/${d.id}/archive`);
  });
});

// =============================================================== continuité

describe("Continuité contrôlée", () => {
  it("signale un changement de tenue / d'accessoire / de moment non voulu dans la même scène", async () => {
    await ok("POST", `/api/shots/${ids.shot2}/characters`, { characterId: ids.lina, outfitId: ids.outfitApron, props: null });
    await ok("PATCH", `/api/shots/${ids.shot2}`, { timeOfDay: "night" });
    const w = (await ok("GET", `/api/episodes/${ids.ep1}/continuity`)).warnings;
    const codes = w.filter((x: { shotId: string }) => x.shotId === ids.shot2).map((x: { code: string }) => x.code);
    expect(codes).toEqual(expect.arrayContaining(["outfit_changed", "props_changed", "time_changed"]));
    expect(w.find((x: { code: string }) => x.code === "outfit_changed").level).toBe("error");
  });

  it("une rupture notée comme voulue n'est plus signalée", async () => {
    await ok("POST", `/api/shots/${ids.shot2}/characters`, { characterId: ids.lina, continuityNote: "Elle s'est changée en cuisine" });
    await ok("PATCH", `/api/shots/${ids.shot2}`, { continuityNote: "Ellipse : le soir tombe" });
    const w = (await ok("GET", `/api/episodes/${ids.ep1}/continuity`)).warnings.filter((x: { shotId: string }) => x.shotId === ids.shot2);
    expect(w.map((x: { code: string }) => x.code)).not.toEqual(expect.arrayContaining(["outfit_changed"]));
    expect(w.map((x: { code: string }) => x.code)).not.toContain("time_changed");
  });

  it("signale le jeu plus long que le plan, et une réplique sans voix validée", async () => {
    await ok("PATCH", `/api/shots/${ids.shot1}`, { durationMs: 1000 });
    await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "line", characterId: ids.sami, line: { text: "Désolé." } });
    const w = (await ok("GET", `/api/episodes/${ids.ep1}/continuity`)).warnings.filter((x: { shotId: string }) => x.shotId === ids.shot1).map((x: { code: string }) => x.code);
    expect(w).toEqual(expect.arrayContaining(["timeline_overflow", "voice_missing"]));
    await ok("PATCH", `/api/shots/${ids.shot1}`, { durationMs: 8000 });
  });
});

// =============================================================== verrouillage

describe("Verrouillage : mise en scène et bible figées", () => {
  it("refuse de verrouiller sans bible validée ; verrouille sur la version EN SERVICE", async () => {
    const seq = (await ok("POST", `/api/episodes/${ids.ep2}/sequences`, { title: "S" })).sequence.id;
    const sc = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Sc" })).scene.id;
    const s = (await ok("POST", `/api/scenes/${sc}/shots`, { title: "P" })).shot.id;
    // Série 2 a une bible validée ; on vérifie le refus sur une série sans bible :
    const p3 = (await ok("POST", "/api/projects", { name: "Sans bible" })).project.id;
    const se = (await ok("POST", `/api/projects/${p3}/seasons`, { number: 1 })).season.id;
    const e3 = (await ok("POST", `/api/seasons/${se}/episodes`, { number: 1, title: "E" })).episode.id;
    const q = (await ok("POST", `/api/episodes/${e3}/sequences`, { title: "S" })).sequence.id;
    const scn = (await ok("POST", `/api/sequences/${q}/scenes`, { title: "Sc" })).scene.id;
    const shotNoBible = (await ok("POST", `/api/scenes/${scn}/shots`, { title: "P" })).shot.id;
    expect((await call(A, "POST", `/api/shots/${shotNoBible}/lock`)).json().error).toBe("art_direction_required");
    expect((await call(A, "POST", `/api/shots/${s}/lock`)).statusCode).toBe(200);
    const locked = (await ok("POST", `/api/shots/${ids.shot1}/lock`)).shot;
    expect(locked).toMatchObject({ status: "locked", lockedArtDirectionVersionId: ids.adV1 });
  });

  it("un plan verrouillé ne se modifie plus (API et base), mais se déplace et s'archive", async () => {
    expect((await call(A, "PATCH", `/api/shots/${ids.shot1}`, { title: "x" })).json().error).toBe("shots_locked_frozen");
    expect((await call(A, "POST", `/api/shots/${ids.shot1}/beats`, { kind: "pause" })).statusCode).toBe(409);
    expect((await call(A, "PATCH", `/api/beats/${ids.lineBeat}`, { intention: "x" })).statusCode).toBe(409);
    expect(await sqlErr("update shots set duration_ms = 9999 where id = $1", [ids.shot1])).toBe("shots_locked_frozen");
    expect(await sqlErr("update dialogue_lines set text = 'piraté' where beat_id = $1", [ids.lineBeat])).toBe("shots_locked_frozen");
    expect(await sqlErr("delete from shot_characters where shot_id = $1", [ids.shot1])).toBe("shots_locked_frozen");
    expect((await call(A, "POST", `/api/scenes/${ids.scene}/shots/order`, { ids: [ids.shot2, ids.shot1] })).statusCode).toBe(200);
    expect((await call(A, "POST", `/api/scenes/${ids.scene}/shots/order`, { ids: [ids.shot1, ids.shot2] })).statusCode).toBe(200);
  });

  it("la bible figée du plan reste appliquée même si la bible en service change", async () => {
    await ok("POST", `/api/art-directions/${ids.ad}/current`, { versionId: ids.adV2 });
    const rec = (await ok("GET", `/api/shots/${ids.shot1}/recipe`)).recipe;
    expect(rec.bible).toMatchObject({ versionId: ids.adV1, frozenByShot: true });
    expect(rec.prompts.keyframe).toContain("Animation 3D toon cinématographique");
    const rec2 = (await ok("GET", `/api/shots/${ids.shot2}/recipe`)).recipe;
    expect(rec2.bible).toMatchObject({ versionId: ids.adV2, frozenByShot: false });
  });

  it("déverrouillage : confirmation obligatoire, tracé dans l'historique", async () => {
    expect((await call(A, "POST", `/api/shots/${ids.shot1}/unlock`, {})).statusCode).toBe(400);
    const s = (await ok("POST", `/api/shots/${ids.shot1}/unlock`, { confirm: true })).shot;
    expect(s).toMatchObject({ status: "draft", lockedArtDirectionVersionId: null });
    const revs = (await ok("GET", `/api/shots/${ids.shot1}/revisions`)).revisions;
    expect(revs[0].reason).toContain("déverrouillage");
    expect(revs[1].reason).toBe("verrouillage");
  });
});

// =============================================================== recette, prompts, export, génération simulée

describe("Recette à blanc, variables de prompt, export, génération simulée depuis un plan", () => {
  it("recette déterministe : mêmes entrées → même empreinte ; étapes futures déclarées sans moteur", async () => {
    const a = (await ok("GET", `/api/shots/${ids.shot1}/recipe`)).recipe;
    const b = (await ok("GET", `/api/shots/${ids.shot1}/recipe`)).recipe;
    expect(a.hash).toBe(b.hash);
    expect(a.dryRun).toBe(true);
    expect(a.prompts.video).toContain("DÉROULÉ");
    expect(a.prompts.video).toContain("Tu es en retard, encore.");
    const kinds = a.stages.map((s: { kind: string }) => s.kind);
    expect(kinds).toEqual(expect.arrayContaining(["image", "video", "voice", "lipsync", "performance", "assembly"]));
    for (const s of a.stages.filter((x: { kind: string }) => ["lipsync", "performance", "assembly"].includes(x.kind))) {
      expect(s.models).toEqual([]);
      expect(s.plannedPhase).toMatch(/^4\.(8|9)$/);
    }
    expect(a.stages.find((s: { kind: string }) => s.kind === "image").models.every((m: { simulated: boolean }) => m.simulated)).toBe(true);
    // Une modification du plan change l'empreinte.
    await ok("PATCH", `/api/shots/${ids.shot1}`, { lens: "35 mm" });
    expect((await ok("GET", `/api/shots/${ids.shot1}/recipe`)).recipe.hash).not.toBe(a.hash);
  });

  it("les variables shot.* et series.* sont remplies dans l'aperçu de prompt (tenue / expression du plan reprises)", async () => {
    ids.tpl = (await ok("POST", "/api/prompts", {
      name: "Image clé", category: "cinematic_shot", compatibleModels: ["simulated-image/image-free"],
      body: "{{series.style}} | {{shot.size}} | {{character.name}} {{character.outfit}} {{character.expression}} | {{shot.action}}",
    })).template.id;
    const r = (await ok("POST", `/api/prompts/${ids.tpl}/preview`, { shotId: ids.shot1, characterId: ids.lina }));
    const text: string = r.preview?.text ?? r.text;
    expect(text).toContain("Toon v2"); // plan déverrouillé → bible EN SERVICE (v2)
    expect(text).toContain("Plan moyen");
    expect(text).toContain("Manteau rouge");
    expect(text).toContain("Sourire en coin");
    expect(text).toContain("vers Sami");
  });

  it("refuse un personnage hors du plan et une scène qui ne correspond pas au plan", async () => {
    const outsider = (await ok("POST", "/api/characters", { name: "Autre" })).character.id;
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { shotId: ids.shot1, characterId: outsider })).statusCode).toBeGreaterThanOrEqual(400);
    const other = (await ok("POST", `/api/sequences/${ids.seq}/scenes`, { title: "Autre scène" })).scene.id;
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { shotId: ids.shot1, sceneId: other })).json().error).toBe("context_conflict");
  });

  it("génération SIMULÉE depuis un plan : rattachée au plan et à sa scène, coût simulé, aucun réseau", async () => {
    const r = await call(A, "POST", "/api/generations", { templateId: ids.tpl, model: "simulated-image/image-free", shotId: ids.shot1, characterId: ids.lina, idempotencyKey: randomUUID() });
    expect(r.statusCode).toBe(201);
    const g = r.json().generation;
    expect(g).toMatchObject({ shotId: ids.shot1, sceneId: ids.scene, episodeId: ids.ep1 });
    const ctx = env.app.dramaContext;
    const e = new GenerationEngine({ db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer, downloadDir: join(ctx.config.STORAGE_DIR, "downloads"), leaseMs: 8000, pollMs: 10, backoffMs: [20], submitTimeoutMs: 5000, attemptTimeoutMs: 8000 });
    for (let i = 0; i < 200; i++) { await e.drain(); const st = (await env.pool.query("select status from generation_requests where id = $1", [g.id])).rows[0].status; if (st === "succeeded") break; await sleep(20); }
    const row = (await env.pool.query("select status, shot_id, cost_nature from generation_requests where id = $1", [g.id])).rows[0];
    expect(row).toMatchObject({ status: "succeeded", shot_id: ids.shot1, cost_nature: "simulated" });
    const list = (await ok("GET", `/api/generations?shotId=${ids.shot1}`)).items;
    expect(list.map((x: { id: string }) => x.id)).toEqual([g.id]);
    expect(guard().blocked).toEqual([]);
    // Les références et voix validées sont intactes.
    expect((await env.pool.query("select status from art_direction_versions where id = $1", [ids.adV1])).rows[0].status).toBe("validated");
    expect((await env.pool.query("select status from character_voice_versions where id = $1", [ids.voiceV1])).rows[0].status).toBe("validated");
  });

  it("une référence de style n'est jamais l'image de départ d'une vidéo", async () => {
    const tplV = (await ok("POST", "/api/prompts", { name: "v", category: "dialogue_scene", body: "{{shot.action}}", compatibleModels: ["simulated-media/video-free"] })).template.id;
    // Lina n'a aucune référence d'identité : seule la référence de STYLE existe → refus en mode image.
    const r = await call(A, "POST", "/api/generations/estimate", { templateId: tplV, model: "simulated-media/video-free", shotId: ids.shot1, characterId: ids.lina, video: { video_mode: "image" } });
    expect(r.json().error).toBe("no_start_image");
  });

  it("export JSON du storyboard : structure complète, ordre, minutage, bible, continuité, aucun secret", async () => {
    const r = await call(A, "GET", `/api/episodes/${ids.ep1}/storyboard`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-disposition"]).toContain("storyboard-ep1.json");
    const doc = r.json();
    expect(doc.format).toBe("drama-storyboard/1");
    expect(doc.bible).toMatchObject({ name: "Toon cinéma", version: 2, status: "validated" });
    const shots = doc.sequences[0].scenes[0].shots;
    expect(shots.map((s: { title: string }) => s.title)).toEqual(["Plan 1 — entrée", "Plan 2 — contrechamp"]);
    expect(shots[0].beats[0]).toHaveProperty("startMs");
    expect(Array.isArray(doc.continuity)).toBe(true);
    expect(r.body).not.toMatch(/fake_ok|apiKey|password/i);
  });
});

// =============================================================== isolation

describe("Isolation entre comptes", () => {
  it("B ne voit ni ne modifie rien de la mise en scène de A", async () => {
    for (const [m, u, b] of [
      ["GET", `/api/shots/${ids.shot1}`], ["PATCH", `/api/shots/${ids.shot1}`, { title: "x" }], ["GET", `/api/shots/${ids.shot1}/recipe`],
      ["GET", `/api/episodes/${ids.ep1}/storyboard`], ["GET", `/api/art-directions/${ids.ad}`], ["PATCH", `/api/beats/${ids.lineBeat}`, { intention: "x" }],
      ["POST", `/api/scenes/${ids.scene}/shots`, { title: "x" }], ["GET", `/api/projects/${ids.p1}/art-directions`],
    ] as Array<[string, string, unknown?]>) {
      expect((await call(B, m, u, b)).statusCode, `${m} ${u}`).toBe(404);
    }
  });
});

describe("Minutage (fonction partagée serveur / écran)", () => {
  it("après / en même temps, durées saisies, mesurées, estimées, par défaut", () => {
    const t = computeTimeline([
      { id: "a", kind: "action", timing: "after_previous", durationMs: 1000 },
      { id: "b", kind: "line", timing: "after_previous", durationMs: null, line: { text: "x".repeat(28), measuredDurationMs: null } },
      { id: "c", kind: "gesture", timing: "with_previous", durationMs: null },
      { id: "d", kind: "line", timing: "after_previous", durationMs: null, line: { text: "court", measuredDurationMs: 2500 } },
    ]);
    expect(t.entries.map((e) => [e.startMs, e.durationMs, e.source])).toEqual([[0, 1000, "set"], [1000, 2000, "estimated"], [1000, 1000, "default"], [3000, 2500, "measured"]]);
    expect(t.totalMs).toBe(5500);
  });
});
