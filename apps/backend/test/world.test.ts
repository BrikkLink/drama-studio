/**
 * World Builder + structure séquences/scènes (vraie base, vrais fichiers).
 * Certains tests écrivent directement en SQL pour prouver que PostgreSQL refuse
 * les incohérences même si une future route oubliait un contrôle.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = "";
const ids: Record<string, string> = {};
const get = async (url: string) => (await call(A, "GET", url)).json();
const sqlError = async (q: string, params: unknown[] = []) => {
  try { await env.pool.query(q, params); return null; } catch (e) { return (e as { code?: string }).code ?? "error"; }
};

beforeAll(async () => {
  env = await setupTestEnv();
  call = caller(env.app);
  A = await register(env.app, "kuros@example.com");
  ids.img1 = await upload(env.app, A, "img.png");
  ids.img2 = await upload(env.app, A, "face.png");
  ids.img3 = await upload(env.app, A, "back.png");
  ids.audio = await upload(env.app, A, "a.wav");
});
afterAll(async () => { await env.close(); });

describe("Décors : créer, modifier, archiver, cohérence", () => {
  it("crée un décor complet", async () => {
    const res = await call(A, "POST", "/api/environments", {
      name: "Restaurant de Yasmine", category: "restaurant", location: "Koekelberg, chaussée de Gand",
      description: "Petite salle de 30 couverts, cuisine ouverte", lighting: "Néons chauds au-dessus du comptoir",
      mood: "Chaleureux, bruyant", palette: [{ hex: "#C8501E", label: "Brique" }, { hex: "#1C1C1C" }],
      identityPrompt: "Petit restaurant bruxellois, murs en brique, comptoir en zinc",
      neverChange: ["Comptoir en zinc à gauche de l'entrée"], allowedVariations: ["Tables déplacées"],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().environment).toMatchObject({ revision: 1, category: "restaurant" });
    ids.envA = res.json().environment.id;
  });

  it("refuse une couleur invalide", async () => {
    expect((await call(A, "POST", "/api/environments", { name: "X", palette: [{ hex: "rouge" }] })).statusCode).toBe(400);
  });

  it("garde l'historique des révisions", async () => {
    await call(A, "PATCH", `/api/environments/${ids.envA}`, { mood: "Chaleureux, bruyant, odeur de frites" });
    const revs = (await get(`/api/environments/${ids.envA}/revisions`)).items;
    expect(revs.map((r: { revision: number }) => r.revision)).toEqual([2, 1]);
    expect(revs[1].snapshot.mood).toBe("Chaleureux, bruyant");
  });

  it("archive et restaure", async () => {
    const tmp = (await call(A, "POST", "/api/environments", { name: "Temporaire" })).json().environment.id;
    await call(A, "POST", `/api/environments/${tmp}/archive`);
    expect((await get("/api/environments")).items.map((e: { id: string }) => e.id)).not.toContain(tmp);
    await call(A, "POST", `/api/environments/${tmp}/restore`);
    expect((await get("/api/environments")).items.map((e: { id: string }) => e.id)).toContain(tmp);
  });
});

describe("Variantes jour/nuit et météo, angles, mobilier", () => {
  it("crée des variantes ; une seule par défaut", async () => {
    const day = await call(A, "POST", `/api/environments/${ids.envA}/variants`, { name: "Midi ensoleillé", timeOfDay: "day", weather: "clear", isDefault: true });
    const night = await call(A, "POST", `/api/environments/${ids.envA}/variants`, { name: "Soir de pluie", timeOfDay: "night", weather: "rain", lighting: "Reflets de pluie sur la vitrine", isDefault: true });
    expect(day.statusCode).toBe(201);
    expect(night.statusCode).toBe(201);
    ids.day = day.json().item.id;
    ids.night = night.json().item.id;
    const variants = (await get(`/api/environments/${ids.envA}`)).variants;
    expect(variants.filter((v: { isDefault: boolean }) => v.isDefault).map((v: { id: string }) => v.id)).toEqual([ids.night]);
    expect(variants.find((v: { id: string }) => v.id === ids.night)).toMatchObject({ timeOfDay: "night", weather: "rain" });
  });

  it("refuse une météo inconnue", async () => {
    expect((await call(A, "POST", `/api/environments/${ids.envA}/variants`, { name: "X", weather: "tornade" })).statusCode).toBe(400);
  });

  it("crée des angles de caméra", async () => {
    const wide = await call(A, "POST", `/api/environments/${ids.envA}/angles`, { name: "Entrée vers comptoir", shotType: "wide", lens: "24 mm", cameraPosition: "Porte d'entrée, 1,60 m" });
    const close = await call(A, "POST", `/api/environments/${ids.envA}/angles`, { name: "Derrière le comptoir", shotType: "close" });
    ids.wide = wide.json().item.id;
    ids.close = close.json().item.id;
    expect((await get(`/api/environments/${ids.envA}`)).angles).toHaveLength(2);
  });

  it("gère mobilier et objets (dont éléments fixes de continuité)", async () => {
    const zinc = await call(A, "POST", `/api/environments/${ids.envA}/props`, { name: "Comptoir en zinc", category: "furniture", isFixed: true, placement: "À gauche de l'entrée" });
    const menu = await call(A, "POST", `/api/environments/${ids.envA}/props`, { name: "Ardoise du menu", category: "signage" });
    ids.zinc = zinc.json().item.id;
    const upd = await call(A, "PATCH", `/api/environments/${ids.envA}/props/${menu.json().item.id}`, { description: "Plat du jour à la craie" });
    expect(upd.json().item.description).toBe("Plat du jour à la craie");
    await call(A, "POST", `/api/environments/${ids.envA}/props/${menu.json().item.id}/archive`);
    const props = (await get(`/api/environments/${ids.envA}`)).props;
    expect(props).toHaveLength(1);
    expect(props[0]).toMatchObject({ name: "Comptoir en zinc", isFixed: true });
  });
});

describe("Références visuelles versionnées (logique commune)", () => {
  it("ajoute un plan d'ensemble et des références rattachées à une variante, un angle, un objet", async () => {
    const est = await call(A, "POST", `/api/environments/${ids.envA}/references`, { kind: "establishing", assetId: ids.img1, isPriority: true });
    expect(est.statusCode).toBe(201);
    ids.refEst = est.json().reference.id;
    ids.refEstV1 = est.json().version.id;
    for (const [kind, key, val] of [["variant", "variantId", ids.night], ["angle", "angleId", ids.wide], ["prop", "propId", ids.zinc]] as const) {
      const r = await call(A, "POST", `/api/environments/${ids.envA}/references`, { kind, [key]: val, assetId: ids.img2 });
      expect(r.statusCode).toBe(201);
      ids[`ref_${kind}`] = r.json().reference.id;
    }
    const list = (await get("/api/environments")).items.find((e: { id: string }) => e.id === ids.envA);
    expect(list.cover).toEqual({ assetId: ids.img1, version: 1 });
  });

  it("refuse les combinaisons incohérentes", async () => {
    expect((await call(A, "POST", `/api/environments/${ids.envA}/references`, { kind: "variant", assetId: ids.img1 })).statusCode).toBe(400);
    expect((await call(A, "POST", `/api/environments/${ids.envA}/references`, { kind: "detail", angleId: ids.wide, assetId: ids.img1 })).statusCode).toBe(400);
    expect((await call(A, "POST", `/api/environments/${ids.envA}/references`, { kind: "detail", assetId: ids.audio })).statusCode).toBe(400);
  });

  it("protège une référence validée (409), conserve l'historique, permet le retour arrière", async () => {
    await call(A, "POST", `/api/environment-references/${ids.refEst}/versions/${ids.refEstV1}/validate`);
    expect((await call(A, "POST", `/api/environment-references/${ids.refEst}/versions`, { assetId: ids.img3 })).statusCode).toBe(409);
    const v2 = await call(A, "POST", `/api/environment-references/${ids.refEst}/versions`, { assetId: ids.img3, confirmReplaceValidated: true });
    expect(v2.json().version.version).toBe(2);
    expect((await call(A, "POST", `/api/environment-references/${ids.refEst}/current`, { versionId: ids.refEstV1 })).statusCode).toBe(200);
    const ref = (await get(`/api/environments/${ids.envA}`)).references.find((r: { id: string }) => r.id === ids.refEst);
    expect(ref.current.version).toBe(1);
    expect(ref.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect((await call(A, "POST", `/api/environment-references/${ids.refEst}/archive`, {})).statusCode).toBe(409);
  });

  it("aucune copie : les références pointent vers les fichiers de l'Asset Vault", async () => {
    expect((await get("/api/assets")).items).toHaveLength(4);
  });

  it("PostgreSQL refuse une référence rattachée à la variante d'un AUTRE décor", async () => {
    ids.envB = (await call(A, "POST", "/api/environments", { name: "Appartement de Karim", category: "apartment" })).json().environment.id;
    ids.envBvar = (await call(A, "POST", `/api/environments/${ids.envB}/variants`, { name: "Matin" })).json().item.id;
    // Par l'API : 404
    expect((await call(A, "POST", `/api/environments/${ids.envA}/references`, { kind: "variant", variantId: ids.envBvar, assetId: ids.img1 })).statusCode).toBe(404);
    // En SQL direct (sans passer par l'API) : la clé étrangère composée refuse.
    expect(await sqlError(`insert into environment_references (environment_id, kind, variant_id) values ($1, 'variant', $2)`, [ids.envA, ids.envBvar])).toBe("23503");
    // Version courante d'une autre référence : refusée aussi.
    expect(await sqlError(`update environment_references set current_version_id = $1 where id = $2`, [ids.refEstV1, ids.ref_angle])).toBe("23503");
  });
});

describe("Projets, épisodes, séquences, scènes", () => {
  it("relie le décor à deux projets et prépare deux épisodes", async () => {
    for (const n of [1, 2]) {
      const p = (await call(A, "POST", "/api/projects", { name: `Projet ${n}` })).json().project.id;
      ids[`p${n}`] = p;
      const s = (await call(A, "POST", `/api/projects/${p}/seasons`, { number: 1 })).json().season.id;
      ids[`ep${n}`] = (await call(A, "POST", `/api/seasons/${s}/episodes`, { number: 1, title: `Épisode ${n}` })).json().episode.id;
      expect((await call(A, "POST", `/api/environments/${ids.envA}/projects`, { projectId: p })).statusCode).toBe(201);
    }
    ids.char = (await call(A, "POST", "/api/characters", { name: "Yasmine" })).json().character.id;
    ids.charRef = (await call(A, "POST", `/api/characters/${ids.char}/references`, { kind: "portrait", assetId: ids.img2 })).json().reference.id;
  });

  it("refuse un décor non relié au projet de l'épisode", async () => {
    const r = await call(A, "POST", `/api/episodes/${ids.ep1}/environments`, { environmentId: ids.envB });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("not_in_project");
  });

  it("rattache le décor à l'épisode avec une variante par défaut ; refuse la variante d'un autre décor", async () => {
    expect((await call(A, "POST", `/api/episodes/${ids.ep1}/environments`, { environmentId: ids.envA, defaultVariantId: ids.envBvar })).statusCode).toBe(400);
    expect((await call(A, "POST", `/api/episodes/${ids.ep1}/environments`, { environmentId: ids.envA, defaultVariantId: ids.night })).statusCode).toBe(201);
  });

  it("crée et réordonne des séquences", async () => {
    const s1 = (await call(A, "POST", `/api/episodes/${ids.ep1}/sequences`, { title: "Le coup de feu" })).json().sequence;
    const s2 = (await call(A, "POST", `/api/episodes/${ids.ep1}/sequences`, { title: "La fermeture" })).json().sequence;
    expect([s1.position, s2.position]).toEqual([1, 2]);
    ids.seq1 = s1.id;
    ids.seq2 = s2.id;
    expect((await call(A, "POST", `/api/episodes/${ids.ep1}/sequences/order`, { ids: [s1.id] })).statusCode).toBe(400);
    expect((await call(A, "POST", `/api/episodes/${ids.ep1}/sequences/order`, { ids: [s2.id, s1.id] })).statusCode).toBe(200);
    expect((await get(`/api/episodes/${ids.ep1}`)).sequences.map((s: { id: string }) => s.id)).toEqual([s2.id, s1.id]);
  });

  it("crée une scène avec décor + variante + angle (décor rattaché à l'épisode automatiquement)", async () => {
    const res = await call(A, "POST", `/api/sequences/${ids.seq1}/scenes`, {
      title: "Service de midi", description: "Yasmine jongle entre trois commandes",
      environmentId: ids.envA, environmentVariantId: ids.day, cameraAngleId: ids.wide,
    });
    expect(res.statusCode).toBe(201);
    ids.scene1 = res.json().scene.id;
    const s2 = await call(A, "POST", `/api/sequences/${ids.seq1}/scenes`, { title: "Rush", environmentId: ids.envA });
    ids.scene2 = s2.json().scene.id;
    const ep = await get(`/api/episodes/${ids.ep1}`);
    const scene = ep.sequences.find((s: { id: string }) => s.id === ids.seq1).scenes[0];
    expect(scene).toMatchObject({ position: 1, environmentName: "Restaurant de Yasmine", variantName: "Midi ensoleillé", angleName: "Entrée vers comptoir" });
  });

  it("refuse variante/angle d'un autre décor, ou sans décor", async () => {
    expect((await call(A, "POST", `/api/sequences/${ids.seq1}/scenes`, { title: "X", environmentId: ids.envA, environmentVariantId: ids.envBvar })).statusCode).toBe(400);
    expect((await call(A, "POST", `/api/sequences/${ids.seq1}/scenes`, { title: "X", cameraAngleId: ids.wide })).statusCode).toBe(400);
    expect((await call(A, "PATCH", `/api/scenes/${ids.scene1}`, { environmentVariantId: ids.envBvar })).statusCode).toBe(400);
  });

  it("PostgreSQL refuse en direct une scène incohérente", async () => {
    // Variante d'un autre décor
    expect(await sqlError(`update scenes set environment_variant_id = $1 where id = $2`, [ids.envBvar, ids.scene1])).toBe("23503");
    // Décor non rattaché à l'épisode
    expect(await sqlError(`update scenes set environment_id = $1, environment_variant_id = null, camera_angle_id = null where id = $2`, [ids.envB, ids.scene1])).toBe("23503");
    // Angle sans décor
    expect(await sqlError(`update scenes set environment_id = null where id = $1`, [ids.scene1])).toBe("23514");
    // Scène rattachée à une séquence d'un autre épisode
    const other = (await call(A, "POST", `/api/episodes/${ids.ep2}/sequences`, { title: "Ailleurs" })).json().sequence.id;
    ids.seqEp2 = other;
    expect(await sqlError(`update scenes set sequence_id = $1 where id = $2`, [other, ids.scene1])).toBe("23503");
  });

  it("déplace une scène dans une autre séquence du même épisode, jamais vers un autre épisode", async () => {
    expect((await call(A, "PATCH", `/api/scenes/${ids.scene2}`, { sequenceId: ids.seqEp2 })).statusCode).toBe(400);
    const r = await call(A, "PATCH", `/api/scenes/${ids.scene2}`, { sequenceId: ids.seq2 });
    expect(r.json().scene).toMatchObject({ sequenceId: ids.seq2, position: 1 });
    expect((await call(A, "POST", `/api/sequences/${ids.seq1}/scenes/order`, { ids: [ids.scene1] })).statusCode).toBe(200);
  });

  it("personnages de la scène : exige le projet, alimente la distribution, protège le retrait", async () => {
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/characters`, { characterId: ids.char })).json().error).toBe("not_in_project");
    await call(A, "POST", `/api/characters/${ids.char}/projects`, { projectId: ids.p1 });
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/characters`, { characterId: ids.char, note: "Au comptoir" })).statusCode).toBe(201);
    const ep = await get(`/api/episodes/${ids.ep1}`);
    expect(ep.cast.map((c: { characterId: string }) => c.characterId)).toContain(ids.char);
    expect((await call(A, "POST", `/api/episodes/${ids.ep1}/characters/${ids.char}/remove`)).statusCode).toBe(409);
    // En SQL direct : un personnage hors distribution est refusé.
    const outsider = (await call(A, "POST", "/api/characters", { name: "Inconnu" })).json().character.id;
    expect(await sqlError(`insert into scene_characters (scene_id, episode_id, character_id) values ($1, $2, $3)`, [ids.scene1, ids.ep1, outsider])).toBe("23503");
  });

  it("références épinglées sur la scène : décor de la scène et personnages présents uniquement", async () => {
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/references`, { environmentReferenceId: ids.refEst })).statusCode).toBe(201);
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/references`, { characterReferenceId: ids.charRef })).statusCode).toBe(201);
    const refB = (await call(A, "POST", `/api/environments/${ids.envB}/references`, { kind: "establishing", assetId: ids.img3 })).json().reference.id;
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/references`, { environmentReferenceId: refB })).json().error).toBe("not_scene_environment");
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/references`, {})).statusCode).toBe(400);
    const scene = (await get(`/api/episodes/${ids.ep1}`)).sequences.flatMap((s: { scenes: unknown[] }) => s.scenes).find((s: { id: string }) => s.id === ids.scene1);
    expect(scene.references).toHaveLength(2);
    expect(scene.references.every((r: { image: unknown }) => r.image !== null)).toBe(true);
    // Protections : changer de décor ou retirer le personnage avec des références épinglées
    expect((await call(A, "PATCH", `/api/scenes/${ids.scene1}`, { environmentId: null })).statusCode).toBe(409);
    expect((await call(A, "POST", `/api/scenes/${ids.scene1}/characters/${ids.char}/remove`)).statusCode).toBe(409);
  });

  it("protège variantes et angles utilisés par une scène, et le lien décor ↔ épisode / projet", async () => {
    expect((await call(A, "POST", `/api/environments/${ids.envA}/variants/${ids.day}/archive`)).statusCode).toBe(409);
    expect((await call(A, "POST", `/api/environments/${ids.envA}/angles/${ids.wide}/archive`)).statusCode).toBe(409);
    expect((await call(A, "POST", `/api/episodes/${ids.ep1}/environments/${ids.envA}/remove`)).statusCode).toBe(409);
    expect((await call(A, "POST", `/api/environments/${ids.envA}/projects/${ids.p1}/remove`)).statusCode).toBe(409);
  });

  it("réutilise le même décor dans plusieurs scènes et épisodes de deux projets", async () => {
    await call(A, "POST", `/api/sequences/${ids.seqEp2}/scenes`, { title: "Même resto, autre histoire", environmentId: ids.envA, environmentVariantId: ids.night, cameraAngleId: ids.close });
    const d = await get(`/api/environments/${ids.envA}`);
    expect(d.scenes).toHaveLength(3);
    expect(new Set(d.scenes.map((s: { episodeId: string }) => s.episodeId)).size).toBe(2);
    expect(d.episodes).toHaveLength(2);
    expect(new Set(d.episodes.map((e: { projectId: string }) => e.projectId)).size).toBe(2);
  });

  it("compte décors et scènes sur le tableau de bord", async () => {
    const dash = await get("/api/dashboard");
    expect(dash).toMatchObject({ environments: 3, scenes: 3 });
  });

  it("archive une scène (rien n'est supprimé)", async () => {
    expect((await call(A, "POST", `/api/scenes/${ids.scene2}/archive`)).statusCode).toBe(200);
    expect((await get("/api/dashboard")).scenes).toBe(2);
    const { rows } = await env.pool.query("select archived_at from scenes where id = $1", [ids.scene2]);
    expect(rows[0].archived_at).not.toBeNull();
  });
});
