/**
 * Phase 4.8 — synchronisation labiale et performance de personnage. Tout est SIMULÉ : aucun modèle, aucun réseau,
 * aucun crédit. Couvre : phonèmes / visèmes / pauses, durées estimées ≠ mesurées, audio invalide, scénarios de
 * dialogue (plusieurs personnages, interruptions, réactions silencieuses, hors champ, voix off, écoute, réplique
 * coupée par un changement de plan, décalage, audio plus long que le plan), cohérence des personnages, versions
 * figées, performance verrouillée, moteur de tâches (erreurs, résultat inconnu, reprise, annulation), isolation.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetSimulatedLipSync, simulatedLipSyncStats } from "@drama/providers";
import { buildLipTrack, mouthAt, syncOffsetStatus } from "@drama/shared";
import { GenerationEngine } from "../src/lib/engine.js";
import { LipSyncCrash, LipSyncEngine } from "../src/lib/lipsync-engine.js";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

type Guard = { blocked: Array<{ kind: string; host: string }> };
const guard = () => (globalThis as unknown as { __networkGuard: Guard }).__networkGuard;

let env: TestEnv; let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const ok = async (method: string, url: string, body?: unknown, cookie = A) => {
  const r = await call(cookie, method, url, body);
  if (r.statusCode >= 300) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
};
const err = async (method: string, url: string, body?: unknown, cookie = A) => { const r = await call(cookie, method, url, body); return { status: r.statusCode, error: r.json().error as string }; };
const sqlErr = async (q: string, p: unknown[] = []) => { try { await env.pool.query(q, p); return null; } catch (e) { return (e as { constraint?: string }).constraint ?? String(e); } };
const engine = (extra: Partial<ConstructorParameters<typeof LipSyncEngine>[0]> = {}) => {
  const ctx = env.app.dramaContext;
  return new LipSyncEngine({ db: ctx.db, registry: ctx.lipsync, storage: ctx.storage, leaseMs: 4000, pollMs: 0, backoffMs: [0, 0], submitTimeoutMs: 1000, ...extra });
};
const jobRow = async (id: string) => (await env.pool.query("select * from lipsync_jobs where id = $1", [id])).rows[0];
const beat = async (shot: string, body: Record<string, unknown>) => (await ok("POST", `/api/shots/${shot}/beats`, body)).beatId as string;
const perf = async (shot = ids.shot1) => ok("GET", `/api/shots/${shot}/performance`);
const codes = (p: { live: { issues: Array<{ code: string }> } }) => p.live.issues.map((i) => i.code);

beforeAll(async () => {
  resetSimulatedLipSync();
  guard().blocked.length = 0;
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  ids.audio = await upload(env.app, A, "a.wav");
  ids.img = await upload(env.app, A, "img.png");
  ids.audioB = await upload(env.app, B, "a.wav");
  ids.p = (await ok("POST", "/api/projects", { name: "Série" })).project.id;
  const se = (await ok("POST", `/api/projects/${ids.p}/seasons`, { number: 1 })).season.id;
  ids.ep = (await ok("POST", `/api/seasons/${se}/episodes`, { number: 1, title: "E1" })).episode.id;
  for (const n of ["Lina", "Sami", "Narrateur"]) {
    ids[n] = (await ok("POST", "/api/characters", { name: n, neverChange: ["yeux verts"] })).character.id;
    await ok("POST", `/api/characters/${ids[n]}/projects`, { projectId: ids.p });
  }
  ids.angry = (await ok("POST", `/api/characters/${ids.Sami}/expressions`, { name: "Colère" })).item.id;
  ids.voice = (await ok("POST", `/api/characters/${ids.Lina}/voices`, { name: "Voix Lina", isPrimary: true })).item.id;
  ids.voiceV1 = (await ok("POST", `/api/characters/${ids.Lina}/voices/${ids.voice}/versions`, { model: "simulated-media/voice-free", voiceKey: "sim-fr-b" })).voice.versions[0].id;
  await ok("POST", `/api/characters/${ids.Lina}/voices/${ids.voice}/versions/${ids.voiceV1}/validate`, { makeCurrent: true });
  const seq = (await ok("POST", `/api/episodes/${ids.ep}/sequences`, { title: "S" })).sequence.id;
  ids.scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Le café" })).scene.id;
  for (const n of ["Lina", "Sami", "Narrateur"]) await ok("POST", `/api/scenes/${ids.scene}/characters`, { characterId: ids[n] });
  ids.shot1 = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Plan 1", shotSize: "medium", durationMs: 9000 })).shot.id;
  await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.Lina, screenPosition: "left" });
  await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.Sami, screenPosition: "right" });
  await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.Narrateur, screenPosition: "off_screen" });
});
afterAll(async () => { await env?.close(); });

// =============================================================== calculs (fonctions partagées)

describe("Piste labiale : phonèmes, visèmes, syllabes, pauses, bouche", () => {
  it("découpe une réplique française en phonèmes, visèmes (15 MPEG-4), syllabes et pauses de ponctuation", () => {
    const t = buildLipTrack("Bonjour Sami, tu es en retard.");
    expect(t.generator).toBe("drama-g2p-fr/1");
    expect(t.words.map((w) => w.text)).toEqual(["Bonjour", "Sami", "tu", "es", "en", "retard"]);
    expect(t.phonemes.slice(0, 6).map((p) => p.p)).toEqual(["b", "ɔ̃", "ʒ", "u", "ʁ", "s"]);
    expect(t.visemes[0]).toMatchObject({ viseme: "PP", closed: true, open: 0 });
    expect(t.pauses).toHaveLength(1);
    expect(t.syllables.length).toBeGreaterThanOrEqual(7);
    expect(t.durationSource).toBe("estimated");
    expect(t.phonemes.at(-1)!.endMs).toBeLessThanOrEqual(t.durationMs);
    expect(buildLipTrack("Bonjour Sami, tu es en retard.")).toEqual(t); // déterministe
  });
  it("durée MESURÉE respectée exactement ; rythme et articulation pris en compte", () => {
    const m = buildLipTrack("Tu es en retard", { speechMs: 2400, speechSource: "measured" });
    expect(m).toMatchObject({ durationMs: 2400, durationSource: "measured" });
    expect(m.phonemes.at(-1)!.endMs).toBe(2400);
    expect(buildLipTrack("Tu es en retard", { rate: 2 }).durationMs).toBeLessThan(buildLipTrack("Tu es en retard").durationMs);
    const soft = buildLipTrack("Ah", { articulation: 0.5 }).visemes.find((v) => v.viseme === "aa")!;
    expect(soft.open).toBe(0.5);
  });
  it("signale une langue non prise en charge et les chiffres non convertis ; bouche interpolée ; tolérance EBU R37", () => {
    expect(buildLipTrack("Hello", { language: "en-GB" }).warnings[0]).toContain("non prise en charge");
    expect(buildLipTrack("J'ai 3 chats").warnings.join()).toContain("Chiffres");
    const t = buildLipTrack("Papa");
    const mid = t.visemes.find((v) => v.viseme === "aa")!;
    expect(mouthAt(t, mid.startMs + 40).open).toBe(1);
    expect(mouthAt(t, mid.endMs + 30).open).toBeLessThan(1); // fondu vers la forme suivante (coarticulation)
    expect([syncOffsetStatus(40), syncOffsetStatus(41), syncOffsetStatus(-60), syncOffsetStatus(-61)]).toEqual(["ok", "audio_early", "ok", "audio_late"]);
  });
});

// =============================================================== répliques : audio et interprétation

describe("Répliques : audio mesuré, rythme, pauses, décalage", () => {
  it("compose un dialogue : réplique, interruption simultanée, réaction silencieuse, voix off, hors champ", async () => {
    ids.l1 = await beat(ids.shot1, { kind: "line", characterId: ids.Lina, line: { text: "Tu es encore en retard, Sami.", emotion: "agacée", pauseBeforeMs: 300 } });
    ids.l2 = await beat(ids.shot1, { kind: "line", characterId: ids.Sami, timing: "with_previous", line: { text: "Attends, je peux tout expliquer !" } });
    ids.react = await beat(ids.shot1, { kind: "reaction", characterId: ids.Lina, targetCharacterId: ids.Sami, description: "lève les yeux au ciel" });
    ids.vo = await beat(ids.shot1, { kind: "line", characterId: ids.Narrateur, line: { text: "Ce n'était pas la première fois.", lipSync: "voice_over" } });
    ids.bad = await beat(ids.shot1, { kind: "line", characterId: ids.Narrateur, line: { text: "Je vous vois.", lipSync: "on_screen" } });
    await beat(ids.shot1, { kind: "expression", characterId: ids.Sami, expressionId: ids.angry, intensity: 5 });
    const p = await perf();
    expect(codes(p)).toEqual(expect.arrayContaining(["interruption", "silent_reaction", "voice_over", "speaker_not_visible", "identity_not_locked", "expression_unreferenced"]));
    const d = p.live.dialogue;
    // Sami démarre tout de suite ; Lina parle après une pause de 0,3 s : c'est ELLE qui lui coupe la parole.
    expect(d.find((x: { beatId: string }) => x.beatId === ids.l2)).toMatchObject({ interruptedBy: ids.l1 });
    expect(d.find((x: { beatId: string }) => x.beatId === ids.l1)).toMatchObject({ interrupts: ids.l2, mouthDriven: true, speechSource: "estimated" });
    expect(d.find((x: { beatId: string }) => x.beatId === ids.vo)).toMatchObject({ mouthDriven: false, lipSync: "voice_over" });
    expect(p.live.issues.find((i: { code: string }) => i.code === "speaker_not_visible").level).toBe("error");
  });

  it("refuse un audio invalide : image, fichier d'un autre compte ; accepte un vrai audio (durée MESURÉE)", async () => {
    expect((await err("PATCH", `/api/beats/${ids.l1}`, { line: { audio: { assetId: ids.img } } })).error).toBe("wrong_media_kind");
    expect((await err("PATCH", `/api/beats/${ids.l1}`, { line: { audio: { assetId: ids.audioB } } })).status).toBe(404);
    const s = (await ok("PATCH", `/api/beats/${ids.l1}`, { line: { audio: { assetId: ids.audio } } })).shot;
    const l = s.beats.find((b: { id: string }) => b.id === ids.l1);
    expect(l.line.audio.durationMs).toBeGreaterThan(0);
    expect(l.line.measuredDurationMs).toBe(l.line.audio.durationMs);
    expect(l.timingSource).toBe("measured");
    expect(l.plannedMs).toBe(l.line.measuredDurationMs + 300);
    ids.audioMs = String(l.line.measuredDurationMs);
  });

  it("refuse un audio sans durée lisible (jamais de durée inventée)", async () => {
    await env.pool.query("update asset_versions set duration_ms = null where asset_id = $1", [ids.audio]);
    expect((await err("PATCH", `/api/beats/${ids.l2}`, { line: { audio: { assetId: ids.audio } } })).error).toBe("audio_unreadable");
    await env.pool.query("update asset_versions set duration_ms = $2 where asset_id = $1", [ids.audio, Number(ids.audioMs)]);
  });

  it("rythme, articulation, pauses, émotion, décalage hors tolérance signalé", async () => {
    await ok("PATCH", `/api/beats/${ids.l2}`, { line: { rate: 1.5, articulation: 1.3, pauseAfterMs: 400, syncOffsetMs: 100, emotion: "paniqué" } });
    const p = await perf();
    expect(codes(p)).toContain("sync_audio_early");
    const sami = p.live.characters.find((c: { name: string }) => c.name === "Sami");
    expect(sami.items.map((i: { channel: string }) => i.channel)).toEqual(expect.arrayContaining(["rhythm", "pause", "emotion", "expression", "brows"]));
    expect((await err("PATCH", `/api/beats/${ids.l2}`, { line: { rate: 3 } })).error).toBe("validation");
    await ok("PATCH", `/api/beats/${ids.l2}`, { line: { syncOffsetMs: 0 } });
  });

  it("personnage qui écoute : regarde celui qui parle ; clignements déterministes ; bouche seulement quand il parle à l'image", async () => {
    const p = await perf();
    const lina = p.live.characters.find((c: { name: string }) => c.name === "Lina");
    expect(lina.listening.length).toBeGreaterThan(0);
    expect(lina.items.some((i: { channel: string; label: string }) => i.channel === "gaze" && i.label.startsWith("Écoute"))).toBe(true);
    const blinks = lina.items.filter((i: { channel: string }) => i.channel === "blink");
    expect(blinks.length).toBeGreaterThan(0);
    expect((await perf()).live.characters.find((c: { name: string }) => c.name === "Lina").items.filter((i: { channel: string }) => i.channel === "blink")).toEqual(blinks);
    const narr = p.live.characters.find((c: { name: string }) => c.name === "Narrateur");
    expect(narr).toMatchObject({ visible: false, mouth: [] });
    expect(narr.items.some((i: { channel: string }) => i.channel === "blink")).toBe(false);
  });

  it("réplique coupée par un changement de plan : la suite continue dans le plan suivant (même personnage, autre plan)", async () => {
    ids.shot2 = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Plan 2 — contrechamp", shotSize: "close" })).shot.id;
    expect((await err("POST", `/api/shots/${ids.shot2}/beats`, { kind: "line", characterId: ids.Lina, line: { text: "…et ça suffit.", continuesFromBeatId: ids.l2 } })).error).toBe("continuation_other_character");
    expect((await err("POST", `/api/shots/${ids.shot1}/beats`, { kind: "line", characterId: ids.Lina, line: { text: "x", continuesFromBeatId: ids.l1 } })).error).toBe("continuation_same_shot");
    ids.cont = await beat(ids.shot2, { kind: "line", characterId: ids.Lina, line: { text: "…et ça suffit.", continuesFromBeatId: ids.l1 } });
    const s2 = await perf(ids.shot2);
    expect(s2.live.dialogue[0].continuesFromBeatId).toBe(ids.l1);
  });

  it("audio plus long que le plan = erreur ; réplique qui déborde = avertissement", async () => {
    await ok("PATCH", `/api/shots/${ids.shot2}`, { durationMs: 600 });
    await ok("PATCH", `/api/beats/${ids.cont}`, { line: { audio: { assetId: ids.audio } } });
    const p = await perf(ids.shot2);
    expect(codes(p)).toContain(Number(ids.audioMs) > 600 ? "audio_longer_than_shot" : "line_overflows_shot");
    await ok("PATCH", `/api/beats/${ids.cont}`, { line: { audio: null } });
    expect(codes(await perf(ids.shot2))).toContain("line_overflows_shot");
    await ok("PATCH", `/api/shots/${ids.shot2}`, { durationMs: 6000 });
  });

  it("cohérence : expression très intense en gros plan → risque de déformation (rappel des éléments à ne jamais changer)", async () => {
    await ok("POST", `/api/shots/${ids.shot2}/characters`, { characterId: ids.Sami, screenPosition: "right" });
    await beat(ids.shot2, { kind: "expression", characterId: ids.Sami, expressionId: ids.angry, intensity: 5 });
    const issue = (await perf(ids.shot2)).live.issues.find((i: { code: string }) => i.code === "deformation_risk");
    expect(issue.message).toContain("yeux verts");
  });
});

// =============================================================== pistes labiales versionnées

describe("Pistes labiales : calcul, validation, obsolescence, gel", () => {
  it("calcule une piste MESURÉE (audio) et une ESTIMÉE (sans audio), avec la voix figée de la réplique", async () => {
    const t1 = (await ok("POST", `/api/beats/${ids.l1}/lipsync-tracks`)).track;
    expect(t1).toMatchObject({ version: 1, status: "draft", durationSource: "measured", voiceVersionId: ids.voiceV1, stale: false });
    expect(t1.durationMs).toBe(Number(ids.audioMs));
    ids.t1 = t1.id;
    const t2 = (await ok("POST", `/api/beats/${ids.l2}/lipsync-tracks`)).track;
    expect(t2.durationSource).toBe("estimated");
    ids.t2 = t2.id;
  });

  it("une piste devient obsolète si la réplique change, et ne se valide plus", async () => {
    await ok("PATCH", `/api/beats/${ids.l2}`, { line: { text: "Attends, je t'explique !" } });
    expect((await err("POST", `/api/lipsync-tracks/${ids.t2}/validate`)).error).toBe("track_stale");
    const t = (await ok("POST", `/api/beats/${ids.l2}/lipsync-tracks`)).track;
    expect(t.version).toBe(2);
    ids.t2 = t.id;
    await ok("POST", `/api/lipsync-tracks/${ids.t2}/validate`);
    await ok("POST", `/api/lipsync-tracks/${ids.t1}/validate`);
  });

  it("piste validée = figée (API et base) ; jamais supprimée", async () => {
    expect((await err("POST", `/api/lipsync-tracks/${ids.t1}/reject`)).error).toBe("lipsync_tracks_frozen");
    expect(await sqlErr("update lipsync_tracks set data = '{}' where id = $1", [ids.t1])).toBe("lipsync_tracks_frozen");
    expect(await sqlErr("delete from lipsync_tracks where id = $1", [ids.t1])).toBe("lipsync_tracks_frozen");
    const draft = (await ok("POST", `/api/beats/${ids.l2}/lipsync-tracks`)).track.id;
    expect(await sqlErr("update lipsync_tracks set duration_ms = 999 where id = $1", [draft])).toBe("lipsync_tracks_frozen");
    await ok("POST", `/api/lipsync-tracks/${draft}/reject`);
  });

  it("supprimer une réplique garde ses pistes dans l'historique (lien remis à vide par la base)", async () => {
    const b = await beat(ids.shot2, { kind: "line", characterId: ids.Sami, line: { text: "Bon." } });
    const t = (await ok("POST", `/api/beats/${b}/lipsync-tracks`)).track.id;
    await ok("POST", `/api/beats/${b}/remove`);
    expect((await env.pool.query("select beat_id, status from lipsync_tracks where id = $1", [t])).rows[0]).toEqual({ beat_id: null, status: "draft" });
  });
});

// =============================================================== performance versionnée et verrouillée

describe("Performance : directions, validation, verrouillage, obsolescence", () => {
  it("crée un brouillon avec directions (posture, micro-expressions, regard) ; refuse un personnage hors plan", async () => {
    const outsider = (await ok("POST", "/api/characters", { name: "Autre" })).character.id;
    expect((await err("POST", `/api/shots/${ids.shot1}/performances`, { directions: { characters: { [outsider]: { posture: "x" } } } })).error).toBe("not_in_shot");
    const p = (await ok("POST", `/api/shots/${ids.shot1}/performances`, { directions: { characters: {
      [ids.Lina]: { posture: "Bras croisés, appuyée au comptoir", microExpressions: [{ atMs: 500, durationMs: 300, label: "rictus" }], blinkPerMin: 0 },
    } } })).performance;
    ids.perf1 = p.id;
    const lina = p.data.characters.find((c: { name: string }) => c.name === "Lina");
    expect(lina.items.map((i: { channel: string }) => i.channel)).toEqual(expect.arrayContaining(["posture", "micro_expression", "mouth", "orientation"]));
    expect(lina.items.some((i: { channel: string }) => i.channel === "blink")).toBe(false);
    expect(lina.items.find((i: { channel: string }) => i.channel === "mouth").nature).toBe("parametric");
    expect(lina.items.find((i: { channel: string }) => i.channel === "posture").nature).toBe("artistic");
  });

  it("verrouillage refusé tant qu'il reste une erreur bloquante (personnage invisible qui parle à l'image)", async () => {
    expect((await err("POST", `/api/performances/${ids.perf1}/validate`)).error).toBe("performance_has_errors");
    await ok("PATCH", `/api/beats/${ids.bad}`, { line: { lipSync: "off_screen" } });
    expect((await err("POST", `/api/performances/${ids.perf1}/validate`)).error).toBe("performance_stale");
  });

  it("après recalcul : verrouillage OK ; ensuite figée (API et base)", async () => {
    const p = (await ok("PATCH", `/api/performances/${ids.perf1}`, { directions: { characters: { [ids.Lina]: { posture: "Bras croisés" } } } })).performance;
    expect(p.stale).toBe(false);
    const v = (await ok("POST", `/api/performances/${ids.perf1}/validate`)).performance;
    expect(v.status).toBe("validated");
    expect((await err("PATCH", `/api/performances/${ids.perf1}`, { directions: { characters: {} } })).error).toBe("shot_performances_frozen");
    expect(await sqlErr("update shot_performances set data = '{}' where id = $1", [ids.perf1])).toBe("shot_performances_frozen");
    expect(await sqlErr("delete from shot_performances where id = $1", [ids.perf1])).toBe("shot_performances_frozen");
  });

  it("refuse de verrouiller sans piste validée à jour pour chaque réplique à l'image", async () => {
    const p = (await ok("POST", `/api/shots/${ids.shot2}/performances`, {})).performance;
    expect((await err("POST", `/api/performances/${p.id}/validate`)).error).toBe("tracks_not_validated");
  });

  it("une performance validée devient obsolète si le plan change (signalée, jamais modifiée)", async () => {
    await ok("PATCH", `/api/shots/${ids.shot1}`, { lens: "50 mm" });
    const p = (await perf()).performances.find((x: { id: string }) => x.id === ids.perf1);
    expect(p).toMatchObject({ status: "validated", stale: true });
  });

  it("plan verrouillé : la réplique ne change plus, la piste labiale se calcule quand même (donnée dérivée)", async () => {
    await ok("POST", `/api/art-directions/${(await ok("POST", `/api/projects/${ids.p}/art-directions`, { name: "Toon", styleFamily: "3d_toon", stylePrompt: "3D toon" })).artDirection.id}/versions/${(await ok("GET", `/api/projects/${ids.p}/art-directions`)).artDirections[0].versions[0].id}/validate`, { makeCurrent: true });
    await ok("POST", `/api/shots/${ids.shot1}/lock`);
    expect((await err("PATCH", `/api/beats/${ids.l1}`, { line: { rate: 1.2 } })).error).toBe("shots_locked_frozen");
    expect(await sqlErr("update dialogue_lines set rate = 1.2 where beat_id = $1", [ids.l1])).toBe("shots_locked_frozen");
    expect((await call(A, "POST", `/api/beats/${ids.l1}/lipsync-tracks`)).statusCode).toBe(201);
  });
});

// =============================================================== moteur de tâches (simulé)

describe("Tâches de lip sync : moteur simulé, erreurs, résultat inconnu, reprise, annulation", () => {
  const launch = (simulate?: string, trackId = ids.t1, key = randomUUID()) => call(A, "POST", "/api/lipsync-jobs", { trackId, engine: "simulated-lipsync", idempotencyKey: key, ...(simulate ? { simulate } : {}) });

  it("refuse : piste non validée, moteur absent (aucun moteur réel), réplique non synchronisée", async () => {
    const draft = (await ok("POST", `/api/beats/${ids.l2}/lipsync-tracks`)).track.id;
    expect((await launch(undefined, draft)).json().error).toBe("track_not_validated");
    expect((await call(A, "POST", "/api/lipsync-jobs", { trackId: ids.t1, engine: "sync-lipsync-2", idempotencyKey: randomUUID() })).json().error).toBe("engine_unavailable");
    const vo = (await ok("POST", `/api/beats/${ids.vo}/lipsync-tracks`)).track.id;
    await ok("POST", `/api/lipsync-tracks/${vo}/validate`);
    expect((await launch(undefined, vo)).json().error).toBe("not_lip_synced");
  });

  it("réussite : rapport de DONNÉES simulé (aucune vidéo), historique écrit par la base, idempotence", async () => {
    const key = randomUUID();
    const r = await launch(undefined, ids.t1, key);
    expect(r.statusCode).toBe(201);
    const job = r.json().job;
    expect(job).toMatchObject({ status: "pending", simulated: true, estimatedAmount: 0 });
    expect((await launch(undefined, ids.t1, key)).json()).toMatchObject({ replay: true, job: { id: job.id } });
    expect((await launch("slow", ids.t1, key)).json().error).toBe("idempotency_conflict");
    await engine().drain();
    const d = await ok("GET", `/api/lipsync-jobs/${job.id}`);
    expect(d.job).toMatchObject({ status: "completed", actualAmount: 0 });
    expect(d.job.result).toMatchObject({ format: "drama-sync-report/1", simulated: true, durationSource: "measured", channelsDriven: ["mouth"] });
    expect(d.job.result.notice).toContain("aucune vidéo");
    expect(d.events.map((e: { to: string }) => e.to)).toEqual(["pending", "preparing", "running", "completed"]);
    expect(await sqlErr("delete from lipsync_job_events")).not.toBeNull();
    expect(await sqlErr("update lipsync_jobs set status = 'running', finished_at = null where id = $1", [job.id])).toBe("lipsync_jobs_transition");
  });

  it("tâche longue (plusieurs interrogations), erreur temporaire relancée, erreur définitive, résultat illisible", async () => {
    const slow = (await launch("slow")).json().job.id;
    const retry = (await launch("fail_retry")).json().job.id;
    const fail = (await launch("fail")).json().job.id;
    const garbage = (await launch("garbage")).json().job.id;
    await engine().drain();
    expect((await jobRow(slow)).status).toBe("completed");
    expect(await jobRow(retry)).toMatchObject({ status: "completed", attempt_count: 2 });
    expect(await jobRow(fail)).toMatchObject({ status: "failed", last_error_code: "content_refused" });
    expect(await jobRow(garbage)).toMatchObject({ status: "failed", last_error_code: "invalid_result", result: null });
  });

  it("réponse perdue chez un moteur sans idempotence : « résultat inconnu », jamais renvoyée seule ; relance explicite", async () => {
    const id = (await launch("lost")).json().job.id;
    const before = simulatedLipSyncStats().executions;
    await engine().drain();
    expect(await jobRow(id)).toMatchObject({ status: "failed", outcome_unknown: true, last_error_code: "unknown_outcome" });
    await engine().drain();
    expect(simulatedLipSyncStats().executions).toBe(before + 1);
    expect((await err("POST", `/api/lipsync-jobs/${id}/resolve-unknown`, { decision: "resubmit" })).error).toBe("validation");
    await ok("POST", `/api/lipsync-jobs/${id}/resolve-unknown`, { decision: "resubmit", acknowledgeDuplicateRisk: true });
    expect((await jobRow(id)).status).toBe("pending");
    await engine().drain();
    expect(await jobRow(id)).toMatchObject({ status: "completed", unknown_resolution: "resubmitted" });
  });

  it("reprise après arrêt brutal PENDANT l'envoi : le bail expire, un autre travailleur ne renvoie pas → résultat inconnu", async () => {
    const id = (await launch()).json().job.id;
    const crashing = engine({ fault: (p) => { if (p === "after_submit_noted") throw new LipSyncCrash(p); } });
    await expect(crashing.step()).rejects.toBeInstanceOf(LipSyncCrash);
    expect(await jobRow(id)).toMatchObject({ status: "preparing", submit_tries: 1 });
    await env.pool.query("update lipsync_jobs set lease_expires_at = now() - interval '1 second' where id = $1", [id]);
    await engine().drain();
    expect(await jobRow(id)).toMatchObject({ status: "failed", outcome_unknown: true });
    await ok("POST", `/api/lipsync-jobs/${id}/resolve-unknown`, { decision: "not_executed" });
    expect(await jobRow(id)).toMatchObject({ unknown_resolution: "not_executed", actual_amount: "0.0000000000" });
  });

  it("arrêt avant tout envoi : reprise normale sans doublon", async () => {
    const id = (await launch()).json().job.id;
    const crashing = engine({ fault: (p) => { if (p === "after_claim") throw new LipSyncCrash(p); } });
    await expect(crashing.step()).rejects.toBeInstanceOf(LipSyncCrash);
    await env.pool.query("update lipsync_jobs set lease_expires_at = now() - interval '1 second' where id = $1", [id]);
    await engine().drain();
    expect((await jobRow(id)).status).toBe("completed");
  });

  it("annulation : en attente → annulée tout de suite ; en cours → annulée par le moteur (arrêt confirmé)", async () => {
    const a = (await launch()).json().job.id;
    expect((await ok("POST", `/api/lipsync-jobs/${a}/cancel`)).job.status).toBe("canceled");
    const b = (await launch("slow")).json().job.id;
    await engine().step(); await engine().step();
    expect((await jobRow(b)).status).toBe("running");
    await ok("POST", `/api/lipsync-jobs/${b}/cancel`);
    await engine().drain();
    expect(await jobRow(b)).toMatchObject({ status: "canceled", last_error_message: "annulation confirmée par le moteur" });
    expect((await err("POST", `/api/lipsync-jobs/${b}/cancel`)).error).toBe("job_finished");
  });

  it("intégration au moteur 4.3 : la boucle du travailleur de génération traite aussi les tâches de lip sync", async () => {
    const id = (await launch()).json().job.id;
    const ctx = env.app.dramaContext;
    const ge = new GenerationEngine({ db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer, leaseMs: 8000, pollMs: 10,
      backoffMs: [20], submitTimeoutMs: 5000, attemptTimeoutMs: 8000, tickMs: 20, companions: [engine()] });
    ge.start();
    const end = Date.now() + 5000;
    while (Date.now() < end && (await jobRow(id)).status !== "completed") await new Promise((r) => setTimeout(r, 20));
    await ge.stop();
    expect((await jobRow(id)).status).toBe("completed");
  });
});

// =============================================================== protections

describe("Isolation, versions approuvées, réseau", () => {
  it("B ne voit ni ne pilote rien de A (pistes, performances, tâches, audio)", async () => {
    const job = (await ok("GET", `/api/lipsync-jobs?shotId=${ids.shot1}`)).items[0].id;
    for (const [m, u, b] of [
      ["GET", `/api/shots/${ids.shot1}/performance`], ["POST", `/api/beats/${ids.l1}/lipsync-tracks`], ["GET", `/api/lipsync-tracks/${ids.t1}`],
      ["POST", `/api/lipsync-tracks/${ids.t1}/validate`], ["GET", `/api/performances/${ids.perf1}`], ["POST", `/api/shots/${ids.shot1}/performances`, {}],
      ["GET", `/api/lipsync-jobs/${job}`], ["POST", `/api/lipsync-jobs/${job}/cancel`],
      ["POST", "/api/lipsync-jobs", { trackId: ids.t1, engine: "simulated-lipsync", idempotencyKey: randomUUID() }],
    ] as Array<[string, string, unknown?]>) expect((await call(B, m, u, b)).statusCode, `${m} ${u}`).toBe(404);
    expect((await call(B, "GET", "/api/lipsync-jobs")).json().items).toEqual([]);
  });

  it("voix et bible validées intactes ; aucun appel réseau ; aucun moteur réel enregistré", async () => {
    expect((await env.pool.query("select status from character_voice_versions where id = $1", [ids.voiceV1])).rows[0].status).toBe("validated");
    const e = await ok("GET", "/api/lipsync/engines");
    expect(e.available.map((x: { id: string }) => x.id)).toEqual(["simulated-lipsync"]);
    expect(e.candidates.find((c: { id: string }) => c.id === "wav2lip")).toMatchObject({ status: "excluded", license: { commercial: "no" } });
    expect(e.candidates.every((c: { license: { code: string; weights: string } }) => c.license.code && c.license.weights)).toBe(true);
    expect(guard().blocked).toEqual([]);
  });
});
