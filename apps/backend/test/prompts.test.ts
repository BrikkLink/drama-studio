/**
 * Phase 4.2 — Prompt Factory : modèles versionnés, variables dynamiques remplies depuis de vraies fiches,
 * compatibilité avec le catalogue (adaptateurs SIMULÉS uniquement), aperçu, rendu final, garanties PostgreSQL.
 * Aucune génération : la Prompt Factory produit du texte et une liste de références, rien d'autre.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_PROMPT_CATEGORIES, PROMPT_CATEGORIES, parsePromptTemplate, renderPrompt } from "@drama/shared";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = "";
const ids: Record<string, string> = {};

const BODY = [
  "Portrait de {{character.name}} ({{character.age}}), {{character.identity_prompt}}.",
  "Tenue : {{character.outfit}}. Expression : {{character.expression}}.",
  "Décor : {{environment.name}} — {{environment.variant}}. Palette : {{environment.palette}}.",
  "Caméra : {{camera.angle}}, {{camera.shot_type}}, objectif {{camera.lens}}.",
  "Action : {{scene.description}}. Style : {{input.style}}. Format {{input.format}}. Note : {{input.note}}.",
  "Ne jamais changer : {{character.never_change}}.",
].join("\n");
const VARS = [
  { name: "input.format", required: true, default: "9:16" },
  { name: "input.note", required: false },
  { name: "input.inexistante", required: true, default: "ignorée" }, // absente du texte : ne doit pas être conservée
];

beforeAll(async () => {
  env = await setupTestEnv();
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  const img = await upload(env.app, A, "img.png");
  const face = await upload(env.app, A, "face.png");

  // Personnage complet + tenue + expression + références (une prioritaire validée, une prioritaire non validée, une de tenue validée)
  ids.char = (await call(A, "POST", "/api/characters", {
    name: "Yasmine", fictionalAge: "28 ans", identityPrompt: "femme aux yeux verts, cheveux bouclés noirs",
    neverChange: ["yeux verts", "grain de beauté sous l'œil gauche"],
  })).json().character.id;
  ids.outfit = (await call(A, "POST", `/api/characters/${ids.char}/outfits`, { name: "Tenue de serveuse", description: "tablier bordeaux", shoes: "baskets blanches" })).json().item.id;
  ids.expr = (await call(A, "POST", `/api/characters/${ids.char}/expressions`, { name: "Sourire en coin", description: "malicieuse" })).json().item.id;
  const r1 = (await call(A, "POST", `/api/characters/${ids.char}/references`, { kind: "portrait", assetId: img, isPriority: true })).json();
  await call(A, "POST", `/api/references/${r1.reference.id}/versions/${r1.version.id}/validate`);
  ids.refPortrait = r1.reference.id;
  const r2 = (await call(A, "POST", `/api/characters/${ids.char}/references`, { kind: "profile", assetId: face, isPriority: true })).json();
  ids.refProfileDraft = r2.reference.id;
  const r3 = (await call(A, "POST", `/api/characters/${ids.char}/references`, { kind: "outfit", outfitId: ids.outfit, assetId: face })).json();
  await call(A, "POST", `/api/references/${r3.reference.id}/versions/${r3.version.id}/validate`);
  ids.refOutfit = r3.reference.id;

  // Décor + variante nuit + angle + référence prioritaire validée
  ids.env = (await call(A, "POST", "/api/environments", {
    name: "Le Resto", category: "restaurant", palette: [{ hex: "#C8501E", label: "orange brique" }, { hex: "#101010" }], lighting: "néons chauds",
  })).json().environment.id;
  ids.variant = (await call(A, "POST", `/api/environments/${ids.env}/variants`, { name: "Nuit pluvieuse", timeOfDay: "night", weather: "rain", lighting: "reflets sur le sol mouillé" })).json().item.id;
  ids.angle = (await call(A, "POST", `/api/environments/${ids.env}/angles`, { name: "Plan large salle", shotType: "wide", lens: "24 mm" })).json().item.id;
  const er = (await call(A, "POST", `/api/environments/${ids.env}/references`, { kind: "establishing", assetId: img, isPriority: true })).json();
  await call(A, "POST", `/api/environment-references/${er.reference.id}/versions/${er.version.id}/validate`);
  ids.envRef = er.reference.id;

  // Projet → saison → épisode → séquence → scène (décor + variante + angle + personnage)
  ids.project = (await call(A, "POST", "/api/projects", { name: "Le Resto — série" })).json().project.id;
  const season = (await call(A, "POST", `/api/projects/${ids.project}/seasons`, { number: 1 })).json().season.id;
  ids.episode = (await call(A, "POST", `/api/seasons/${season}/episodes`, { number: 1, title: "Pilote" })).json().episode.id;
  await call(A, "POST", `/api/characters/${ids.char}/projects`, { projectId: ids.project });
  await call(A, "POST", `/api/environments/${ids.env}/projects`, { projectId: ids.project });
  await call(A, "POST", `/api/episodes/${ids.episode}/characters`, { characterId: ids.char });
  const seq = (await call(A, "POST", `/api/episodes/${ids.episode}/sequences`, { title: "Ouverture" })).json().sequence.id;
  ids.scene = (await call(A, "POST", `/api/sequences/${seq}/scenes`, {
    title: "Le coup de feu", description: "Yasmine porte trois assiettes et esquive un client pressé",
    environmentId: ids.env, environmentVariantId: ids.variant, cameraAngleId: ids.angle,
  })).json().scene.id;
  await call(A, "POST", `/api/scenes/${ids.scene}/characters`, { characterId: ids.char });
  for (const k of ["char", "outfit", "expr", "env", "variant", "angle", "scene", "project"]) if (!ids[k]) throw new Error(`préparation : ${k} manquant`);
});
afterAll(async () => { await env.close(); });

// ---------------------------------------------------------------- moteur (pur)

describe("analyse et rendu (moteur pur)", () => {
  it("détecte les variables, refuse les erreurs de syntaxe et les variables inconnues", () => {
    expect(parsePromptTemplate("Bonjour {{ character.name }} et {{character.name}} à {{input.lieu}}").variables).toEqual(["character.name", "input.lieu"]);
    expect(parsePromptTemplate("{{character.name").errors[0]!.message).toMatch(/sans « }} »/);
    expect(parsePromptTemplate("fin }} orpheline").errors[0]!.message).toMatch(/sans « {{ »/);
    expect(parsePromptTemplate("{{character.mot_de_passe}}").errors[0]!.message).toMatch(/inconnue/);
    expect(parsePromptTemplate("{{ CHARACTER.Name }}").errors[0]!.message).toMatch(/invalide/);
    expect(parsePromptTemplate("{{input.}}").errors).toHaveLength(1);
    expect(parsePromptTemplate("{{process.env}}").errors[0]!.message).toMatch(/inconnue/);
  });

  it("rendu en une passe : une valeur contenant {{…}} n'est jamais réinterprétée", () => {
    const p = parsePromptTemplate("A={{input.a}} B={{input.b}}");
    const r = renderPrompt(p, [], { "input.a": "{{input.b}}", "input.b": "secret" });
    expect(r.text).toBe("A={{input.b}} B=secret");
  });

  it("valeur par défaut, variable facultative vide, variable obligatoire manquante", () => {
    const p = parsePromptTemplate("[{{input.a}}][{{input.b}}][{{input.c}}]");
    const r = renderPrompt(p, [
      { name: "input.a", required: true, default: "défaut", description: null },
      { name: "input.b", required: false, default: null, description: null },
    ], { "input.b": "   " });
    expect(r.text).toBe("[défaut][][⟦input.c⟧]");
    expect(r.missing).toEqual(["input.c"]);
    expect(r.complete).toBe(false);
  });
});

// ---------------------------------------------------------------- bibliothèque et versions

describe("modèles de prompts : création et validation de l'entrée", () => {
  it("crée un modèle : type déduit de la catégorie, version 1 brouillon en usage, variables normalisées", async () => {
    const res = await call(A, "POST", "/api/prompts", {
      name: "Portrait cinéma", category: "portrait", body: BODY, variables: VARS, params: { aspect_ratio: "9:16", steps: 4 },
      compatibleModels: ["simulated-image/image-free", "simulated-image/image-unpriced"],
    });
    expect(res.statusCode).toBe(201);
    const t = res.json().template;
    ids.tpl = t.id;
    expect(t).toMatchObject({ outputKind: "image", category: "portrait", versionCount: 1, currentVersion: { version: 1, status: "draft" } });
    const vars = t.currentVersion.variables as Array<{ name: string; required: boolean; default: string | null }>;
    expect(vars.map((v) => v.name)).toContain("character.outfit");
    expect(vars.find((v) => v.name === "input.format")).toMatchObject({ required: true, default: "9:16" });
    expect(vars.find((v) => v.name === "input.note")).toMatchObject({ required: false });
    expect(vars.find((v) => v.name === "input.inexistante")).toBeUndefined();
    expect(vars.find((v) => v.name === "character.name")).toMatchObject({ required: true, default: null });
  });

  it("refuse une syntaxe invalide, une variable inconnue, un modèle incompatible — sans rien créer", async () => {
    const before = (await env.pool.query("select count(*)::int as n from prompt_templates")).rows[0].n;
    const bad = [
      [{ body: "Bonjour {{character.name" }, "template_syntax"],
      [{ body: "{{character.adresse_ip}}" }, "template_syntax"],
      [{ body: "ok", compatibleModels: ["simulated-media/video-free"] }, "incompatible_model"],   // vidéo pour un modèle image
      [{ body: "ok", compatibleModels: ["openai/gpt-image"] }, "incompatible_model"],            // absent du catalogue
      [{ body: "ok", compatibleModels: ["simulated-image/image-free", "simulated-image/image-free"] }, "validation"],
    ] as const;
    for (const [extra, code] of bad) {
      const r = await call(A, "POST", "/api/prompts", { name: "x", category: "portrait", ...extra });
      expect(r.statusCode, JSON.stringify(extra)).toBe(400);
      expect(r.json().error).toBe(code);
    }
    expect((await env.pool.query("select count(*)::int as n from prompt_templates")).rows[0].n).toBe(before);
  });

  it("modifie nom et catégorie du même type ; refuse de changer de type", async () => {
    expect((await call(A, "PATCH", `/api/prompts/${ids.tpl}`, { name: "Portrait cinéma v2", category: "cinematic_shot" })).json().template)
      .toMatchObject({ name: "Portrait cinéma v2", category: "cinematic_shot", outputKind: "image" });
    expect((await call(A, "PATCH", `/api/prompts/${ids.tpl}`, { category: "music" })).json().error).toBe("category_kind");
    await call(A, "PATCH", `/api/prompts/${ids.tpl}`, { category: "portrait" });
  });
});

describe("versions : jamais d'écrasement silencieux d'une version validée", () => {
  it("v2 remplace librement un brouillon ; v2 validée ; v3 sans confirmation → 409 ; avec → v3 en usage, v2 conservée", async () => {
    const v2 = await call(A, "POST", `/api/prompts/${ids.tpl}/versions`, { body: BODY + "\nLumière : {{environment.lighting}}.", variables: VARS, compatibleModels: ["simulated-image/image-free"] });
    expect(v2.statusCode).toBe(201);
    ids.v2 = v2.json().version.id;
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/versions/${ids.v2}/validate`)).json().version.status).toBe("validated");
    const v3try = await call(A, "POST", `/api/prompts/${ids.tpl}/versions`, { body: "Tout autre chose {{character.name}}" });
    expect(v3try.statusCode).toBe(409);
    expect(v3try.json().error).toBe("validated_version");
    const v3 = await call(A, "POST", `/api/prompts/${ids.tpl}/versions`, { body: "Tout autre chose {{character.name}}", confirmReplaceValidated: true });
    expect(v3.statusCode).toBe(201);
    ids.v3 = v3.json().version.id;
    const full = (await call(A, "GET", `/api/prompts/${ids.tpl}`)).json();
    expect(full.versions.map((v: { version: number; status: string }) => `${v.version}:${v.status}`)).toEqual(["3:draft", "2:validated", "1:draft"]);
    expect(full.template.currentVersion.version).toBe(3);
  });

  it("une version rejetée ne peut pas être mise en usage ; la version en usage ne peut pas être rejetée", async () => {
    const v1 = (await call(A, "GET", `/api/prompts/${ids.tpl}`)).json().versions.find((v: { version: number }) => v.version === 1).id;
    ids.v1 = v1;
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/versions/${v1}/reject`)).json().version.status).toBe("rejected");
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/current`, { versionId: v1 })).json().error).toBe("rejected_version");
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/versions/${ids.v3}/reject`)).json().error).toBe("current_version");
  });

  it("revenir à la version validée v2 ; la remplacer ensuite exige à nouveau une confirmation", async () => {
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/current`, { versionId: ids.v2 })).json().template.currentVersion.version).toBe(2);
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/current`, { versionId: ids.v3 })).statusCode).toBe(409);
    // On reste sur v2 (validée, texte complet) pour la suite.
  });

  it("archiver un modèle validé exige une confirmation ; restauration ; duplication en brouillon", async () => {
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/archive`, {})).statusCode).toBe(409);
    const dup = await call(A, "POST", `/api/prompts/${ids.tpl}/duplicate`);
    expect(dup.statusCode).toBe(201);
    expect(dup.json().template).toMatchObject({ name: "Portrait cinéma v2 (copie)", versionCount: 1, currentVersion: { status: "draft", version: 1 } });
    ids.dup = dup.json().template.id;
    expect((await call(A, "POST", `/api/prompts/${ids.dup}/archive`, {})).statusCode).toBe(200);
    expect((await call(A, "POST", `/api/prompts/${ids.dup}/preview`, {})).statusCode).toBe(404);
    expect((await call(A, "GET", "/api/prompts?archived=true")).json().items.map((t: { id: string }) => t.id)).toEqual([ids.dup]);
    expect((await call(A, "POST", `/api/prompts/${ids.dup}/restore`)).json().template.archivedAt).toBeNull();
  });

  it("filtres de la bibliothèque : texte, catégorie, type, modèle compatible", async () => {
    await call(A, "POST", "/api/prompts", { name: "Bruit de pluie", category: "ambience", body: "Pluie sur {{environment.name}}" });
    const names = async (qs: string) => (await call(A, "GET", `/api/prompts${qs}`)).json().items.map((t: { name: string }) => t.name).sort();
    expect(await names("?kind=voice")).toEqual(["Bruit de pluie"]);
    expect(await names("?category=portrait")).toEqual(["Portrait cinéma v2", "Portrait cinéma v2 (copie)"]);
    expect(await names("?q=pluie")).toEqual(["Bruit de pluie"]);
    // Seule la version EN USAGE compte : v2 déclare image-free ; la copie (de v2) aussi ; image-unpriced n'est plus déclaré.
    expect(await names("?model=simulated-image/image-free")).toEqual(["Portrait cinéma v2", "Portrait cinéma v2 (copie)"]);
    expect(await names("?model=simulated-image/image-unpriced")).toEqual([]);
  });
});

// ---------------------------------------------------------------- aperçu avec de vraies fiches

describe("aperçu : injection automatique des fiches", () => {
  it("à partir de la scène seule : personnage, décor, variante, angle, projet et action remplis", async () => {
    const res = await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene, outfitId: ids.outfit, expressionId: ids.expr, inputs: { style: "film noir" } });
    expect(res.statusCode).toBe(200);
    const p = res.json().preview;
    expect(p.context).toEqual({ characterId: ids.char, environmentId: ids.env, sceneId: ids.scene, shotId: null, projectId: ids.project });
    expect(p.text).toContain("Portrait de Yasmine (28 ans), femme aux yeux verts, cheveux bouclés noirs.");
    expect(p.text).toContain("Tenue : Tenue de serveuse, tablier bordeaux, chaussures : baskets blanches.");
    expect(p.text).toContain("Expression : Sourire en coin : malicieuse.");
    expect(p.text).toContain("Décor : Le Resto — Nuit pluvieuse, moment : Nuit, météo : Pluie, lumière : reflets sur le sol mouillé.");
    expect(p.text).toContain("Palette : #C8501E (orange brique), #101010.");
    expect(p.text).toContain("Caméra : Plan large salle, Plan large, objectif 24 mm.");
    expect(p.text).toContain("Action : Yasmine porte trois assiettes et esquive un client pressé. Style : film noir. Format 9:16. Note : .");
    expect(p.text).toContain("Ne jamais changer : yeux verts ; grain de beauté sous l'œil gauche.");
    expect(p.text).toContain("Lumière : néons chauds.");
    expect(p).toMatchObject({ complete: true, missing: [], version: 2 });
    const sources = Object.fromEntries(p.segments.filter((s: { type: string }) => s.type === "var").map((s: { name: string; source: string }) => [s.name, s.source]));
    expect(sources).toMatchObject({ "character.name": "context", "input.style": "input", "input.format": "default", "input.note": "optional_empty" });
  });

  it("références jointes : seulement les versions validées (prioritaires + tenue choisie + décor), les autres signalées", async () => {
    const p = (await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene, outfitId: ids.outfit })).json().preview;
    expect(p.references.map((r: { referenceId: string }) => r.referenceId).sort()).toEqual([ids.refPortrait, ids.refOutfit, ids.envRef].sort());
    expect(p.references.every((r: { assetVersion: number }) => r.assetVersion === 1)).toBe(true);
    expect(p.warnings).toContain("1 référence(s) visuelle(s) sans version validée non jointe(s)");
    // Sans tenue choisie, la référence de tenue n'est pas jointe.
    const p2 = (await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene })).json().preview;
    expect(p2.references.map((r: { referenceId: string }) => r.referenceId)).not.toContain(ids.refOutfit);
  });

  it("variables manquantes : nommées, marquées ⟦…⟧ dans l'aperçu, et le rendu final est refusé (422)", async () => {
    const p = (await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { characterId: ids.char })).json().preview;
    expect(p.complete).toBe(false);
    expect(p.missing.map((m: { name: string }) => m.name)).toEqual(expect.arrayContaining(["environment.name", "camera.angle", "scene.description", "input.style", "character.outfit"]));
    expect(p.missing.find((m: { name: string }) => m.name === "camera.angle").label).toBe("Angle de caméra");
    expect(p.text).toContain("⟦environment.name⟧");
    const r = await call(A, "POST", `/api/prompts/${ids.tpl}/render`, { characterId: ids.char });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: "missing_variables" });
    expect(r.json().message).toContain("Angle de caméra");
  });

  it("rendu final complet = texte de l'aperçu, identique d'un appel à l'autre", async () => {
    const ctx = { sceneId: ids.scene, outfitId: ids.outfit, expressionId: ids.expr, inputs: { style: "film noir" } };
    const r1 = await call(A, "POST", `/api/prompts/${ids.tpl}/render`, ctx);
    const r2 = await call(A, "POST", `/api/prompts/${ids.tpl}/render`, ctx);
    const p = (await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, ctx)).json().preview;
    expect(r1.statusCode).toBe(200);
    expect(r1.json().prompt).toBe(p.text);
    expect(r2.json().prompt).toBe(r1.json().prompt);
    expect(r1.json().prompt).not.toContain("⟦");
    // Une version rejetée ne peut pas servir au rendu final.
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/render`, { ...ctx, versionId: ids.v1 })).json().error).toBe("rejected_version");
  });

  it("une valeur de fiche contenant {{…}} est insérée telle quelle (pas d'injection de variable)", async () => {
    const c = (await call(A, "POST", "/api/characters", { name: "Piège {{environment.name}} {{input.style}}" })).json().character.id;
    const p = (await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { characterId: c, inputs: { style: "x" } })).json().preview;
    expect(p.text).toContain("Portrait de Piège {{environment.name}} {{input.style}} (");
  });
});

describe("compatibilité des modèles (catalogue simulé)", () => {
  it("modèle non déclaré par la version → 409 ; modèle d'un autre type → 409", async () => {
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene, model: "simulated-image/image-unpriced" })).json().error).toBe("incompatible_model");
    expect((await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene, model: "simulated-media/video-free" })).json().error).toBe("incompatible_model");
  });

  it("modèle compatible : nombre d'images de référence acceptées respecté, l'excédent signalé (jamais ignoré en silence)", async () => {
    const p = (await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene, outfitId: ids.outfit, model: "simulated-image/image-free" })).json().preview;
    expect(p.model).toMatchObject({ ref: "simulated-image/image-free", simulated: true, acceptsImageRefs: 2, referencesSent: 2, referencesNotSent: 1 });
    expect(p.warnings).toContain("Ce modèle accepte 2 image(s) de référence : 1 ne seront pas envoyée(s)");
  });

  it("modèle sans images de référence : toutes signalées comme non envoyées", async () => {
    const t = (await call(A, "POST", "/api/prompts", { name: "Sans ref", category: "object", body: "{{character.name}}", compatibleModels: ["simulated-image/image-unpriced"] })).json().template.id;
    const p = (await call(A, "POST", `/api/prompts/${t}/preview`, { characterId: ids.char, model: "simulated-image/image-unpriced" })).json().preview;
    expect(p.model).toMatchObject({ acceptsImageRefs: 0, referencesSent: 0, referencesNotSent: 1 });
    expect(p.warnings).toContainEqual(expect.stringMatching(/n'accepte pas d'image de référence : 1 référence/));
  });

  it("un modèle devenu indisponible est refusé à l'aperçu", async () => {
    await env.pool.query("update provider_models set available = false where model_id = 'image-free'");
    try {
      expect((await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene, model: "simulated-image/image-free" })).json().error).toBe("model_unavailable");
    } finally {
      await env.pool.query("update provider_models set available = true where model_id = 'image-free'");
    }
  });
});

describe("cohérence du contexte", () => {
  it("conflits et incohérences refusés clairement", async () => {
    const otherEnv = (await call(A, "POST", "/api/environments", { name: "Autre décor" })).json().environment.id;
    const other = (await call(A, "POST", "/api/characters", { name: "Hors scène" })).json().character.id;
    const otherOutfit = (await call(A, "POST", `/api/characters/${other}/outfits`, { name: "x" })).json().item.id;
    const cases: Array<[unknown, number, string]> = [
      [{ sceneId: ids.scene, environmentId: otherEnv }, 400, "context_conflict"],
      [{ sceneId: ids.scene, characterId: other }, 400, "character_not_in_scene"],
      [{ characterId: ids.char, outfitId: otherOutfit }, 404, "not_found"],        // tenue d'un autre personnage
      [{ outfitId: ids.outfit }, 400, "context_incomplete"],
      [{ variantId: ids.variant }, 400, "context_incomplete"],
      [{ environmentId: otherEnv, variantId: ids.variant }, 404, "not_found"],      // variante d'un autre décor
      [{ inputs: { "Mauvais Nom": "x" } }, 400, "validation"],
    ];
    for (const [ctx, status, code] of cases) {
      const r = await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, ctx);
      expect(r.statusCode, JSON.stringify(ctx)).toBe(status);
      expect(r.json().error, JSON.stringify(ctx)).toBe(code);
    }
  });

  it("l'aperçu et le rendu n'écrivent rien (aucune génération, aucune ligne créée)", async () => {
    const snap = async () => (await env.pool.query(`select (select count(*) from prompt_template_versions) a, (select count(*) from activity_logs) b,
      (select count(*) from provider_credentials) c, (select count(*) from assets) d`)).rows[0];
    const before = await snap();
    await call(A, "POST", `/api/prompts/${ids.tpl}/preview`, { sceneId: ids.scene });
    await call(A, "POST", `/api/prompts/${ids.tpl}/render`, { sceneId: ids.scene, inputs: { style: "x" } });
    expect(await snap()).toEqual(before);
  });
});

describe("garanties PostgreSQL (écritures SQL directes)", () => {
  it("la version en usage doit appartenir au modèle (clé composée)", async () => {
    const other = (await env.pool.query("select current_version_id from prompt_templates where id = $1", [ids.dup])).rows[0].current_version_id;
    await expect(env.pool.query("update prompt_templates set current_version_id = $1 where id = $2", [other, ids.tpl]))
      .rejects.toMatchObject({ code: "23503", constraint: "prompt_templates_current_same_template_fk" });
  });
  it("catégorie et type cohérents ; validated_at ⇔ validée ; numéro unique ; texte non vide", async () => {
    const owner = (await env.pool.query("select owner_id from prompt_templates where id = $1", [ids.tpl])).rows[0].owner_id;
    await expect(env.pool.query("insert into prompt_templates (owner_id, name, category, output_kind) values ($1, 'x', 'music', 'image')", [owner]))
      .rejects.toMatchObject({ code: "23514", constraint: "prompt_templates_category_kind" });
    await expect(env.pool.query("update prompt_template_versions set status = 'validated', validated_at = null where id = $1", [ids.v3]))
      .rejects.toMatchObject({ code: "23514", constraint: "prompt_template_versions_validated_at" });
    await expect(env.pool.query("insert into prompt_template_versions (template_id, version, body) values ($1, 2, 'x')", [ids.tpl]))
      .rejects.toMatchObject({ code: "23505" });
    await expect(env.pool.query("insert into prompt_template_versions (template_id, version, body) values ($1, 99, '')", [ids.tpl]))
      .rejects.toMatchObject({ code: "23514" });
  });
  it("le type « prompt_category » et la règle catégorie ↔ type correspondent exactement au code partagé", async () => {
    const dbCats = (await env.pool.query("select unnest(enum_range(null::prompt_category))::text as c")).rows.map((r) => r.c).sort();
    expect(dbCats).toEqual([...ALL_PROMPT_CATEGORIES].sort());
    const owner = (await env.pool.query("select owner_id from prompt_templates limit 1")).rows[0].owner_id;
    const client = await env.pool.connect();
    try {
      await client.query("begin");
      for (const kind of Object.keys(PROMPT_CATEGORIES) as Array<keyof typeof PROMPT_CATEGORIES>) {
        for (const cat of ALL_PROMPT_CATEGORIES) {
          const ok = (PROMPT_CATEGORIES[kind] as readonly string[]).includes(cat);
          await client.query("savepoint s");
          const r = await client.query("insert into prompt_templates (owner_id, name, category, output_kind) values ($1, 'x', $2, $3)", [owner, cat, kind])
            .then(() => true, () => false);
          expect(r, `${kind}/${cat}`).toBe(ok);
          await client.query("rollback to savepoint s");
        }
      }
    } finally { await client.query("rollback"); client.release(); }
  });
});
