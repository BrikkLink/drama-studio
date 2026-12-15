/**
 * Isolation entre comptes : le compte B tente d'agir sur chaque ressource du compte A,
 * par l'URL (identifiant de A) ou par le corps de la requête (identifiant de A glissé dans une requête légitime).
 *
 * Un test de COUVERTURE échoue si une nouvelle route protégée est ajoutée sans être attaquée ici.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = "";
let B = "";
const a: Record<string, string> = {};
const b: Record<string, string> = {};

/** Routes sans identifiant de ressource : publiques, ou limitées par construction au compte connecté. */
const SELF_SCOPED = new Set([
  "GET /api/health", "GET /api/auth/status", "POST /api/auth/register", "POST /api/auth/login", "POST /api/auth/logout",
  "GET /api/auth/me", "POST /api/auth/passkeys/login/options", "POST /api/auth/passkeys/login/verify",
  "GET /api/auth/passkeys", "POST /api/auth/passkeys/register/options", "POST /api/auth/passkeys/register/verify",
  "GET /api/dashboard", "GET /api/projects", "POST /api/projects", "GET /api/assets", "POST /api/assets",
  "GET /api/characters", "POST /api/characters", "GET /api/environments", "POST /api/environments",
  // Provider Hub : la liste et la création sont limitées au compte connecté (aucun identifiant de ressource).
  "GET /api/providers", "GET /api/providers/models", "POST /api/provider-accounts",
  // Prompt Factory : liste et création limitées au compte connecté.
  "GET /api/prompts", "POST /api/prompts",
  // Moteur de génération : liste, création, estimation, budgets, résumé des coûts — limités au compte connecté
  // (les identifiants glissés dans le corps ou l'adresse sont attaqués dans bodyAttacks).
  "GET /api/generations", "POST /api/generations", "POST /api/generations/estimate",
  "GET /api/budgets", "POST /api/budgets", "GET /api/costs/summary",
  // Phase 4.8 : catalogue des moteurs (aucune donnée de compte) ; liste et création de tâches limitées au compte
  // (les identifiants glissés dans le corps sont attaqués dans bodyAttacks).
  "GET /api/lipsync/engines", "GET /api/lipsync-jobs", "POST /api/lipsync-jobs",
  "GET /api/media/capabilities", "GET /api/media-jobs", "POST /api/media-jobs",
  "GET /api/timelines", "POST /api/timelines",
  "GET /api/tags", "GET /api/collections", "POST /api/collections",
]);

/** Une attaque par route protégée : clé = « MÉTHODE motif-de-route ». */
function attacks(): Record<string, { url: string; body?: unknown }> {
  return {
    "POST /api/auth/passkeys/:id/remove": { url: `/api/auth/passkeys/${a.passkey}/remove` },
    "POST /api/projects/:id/archive": { url: `/api/projects/${a.project}/archive` },
    "GET /api/projects/:id": { url: `/api/projects/${a.project}` },
    "POST /api/projects/:id/seasons": { url: `/api/projects/${a.project}/seasons`, body: { number: 9 } },
    "POST /api/seasons/:id/episodes": { url: `/api/seasons/${a.season}/episodes`, body: { number: 9, title: "x" } },
    "POST /api/episodes/:id/archive": { url: `/api/episodes/${a.episode}/archive` },
    "POST /api/episodes/:id/characters": { url: `/api/episodes/${a.episode}/characters`, body: { characterId: b.character } },
    "POST /api/episodes/:id/characters/:characterId/remove": { url: `/api/episodes/${a.episode}/characters/${a.character}/remove` },
    "GET /api/assets/:id": { url: `/api/assets/${a.image}` },
    "GET /api/assets/:id/versions/:version/file": { url: `/api/assets/${a.image}/versions/1/file` },
    "POST /api/assets/:id/archive": { url: `/api/assets/${a.image}/archive` },
    "GET /api/characters/:id": { url: `/api/characters/${a.character}` },
    "PATCH /api/characters/:id": { url: `/api/characters/${a.character}`, body: { name: "Piraté" } },
    "GET /api/characters/:id/revisions": { url: `/api/characters/${a.character}/revisions` },
    "POST /api/characters/:id/archive": { url: `/api/characters/${a.character}/archive` },
    "POST /api/characters/:id/restore": { url: `/api/characters/${a.character}/restore` },
    "POST /api/characters/:id/projects": { url: `/api/characters/${a.character}/projects`, body: { projectId: b.project } },
    "POST /api/characters/:id/projects/:projectId/remove": { url: `/api/characters/${a.character}/projects/${a.project}/remove` },
    "POST /api/characters/:id/outfits": { url: `/api/characters/${a.character}/outfits`, body: { name: "x" } },
    "PATCH /api/characters/:id/outfits/:itemId": { url: `/api/characters/${a.character}/outfits/${a.outfit}`, body: { name: "x" } },
    "POST /api/characters/:id/outfits/:itemId/archive": { url: `/api/characters/${a.character}/outfits/${a.outfit}/archive` },
    "POST /api/characters/:id/expressions": { url: `/api/characters/${a.character}/expressions`, body: { name: "x" } },
    "PATCH /api/characters/:id/expressions/:itemId": { url: `/api/characters/${a.character}/expressions/${a.expression}`, body: { name: "x" } },
    "POST /api/characters/:id/expressions/:itemId/archive": { url: `/api/characters/${a.character}/expressions/${a.expression}/archive` },
    "POST /api/characters/:id/voices": { url: `/api/characters/${a.character}/voices`, body: { name: "x" } },
    "PATCH /api/characters/:id/voices/:itemId": { url: `/api/characters/${a.character}/voices/${a.voice}`, body: { name: "x" } },
    "POST /api/characters/:id/voices/:itemId/archive": { url: `/api/characters/${a.character}/voices/${a.voice}/archive` },
    "POST /api/characters/:id/voices/:voiceId/versions": { url: `/api/characters/${a.character}/voices/${a.voice}/versions`, body: { model: "simulated-media/voice-free", voiceKey: "sim-fr-a" } },
    "POST /api/characters/:id/voices/:voiceId/versions/:versionId/validate": { url: `/api/characters/${a.character}/voices/${a.voice}/versions/${a.voiceVersion}/validate`, body: { makeCurrent: true } },
    "POST /api/characters/:id/voices/:voiceId/versions/:versionId/reject": { url: `/api/characters/${a.character}/voices/${a.voice}/versions/${a.voiceVersion}/reject` },
    "POST /api/characters/:id/voices/:voiceId/current": { url: `/api/characters/${a.character}/voices/${a.voice}/current`, body: { versionId: a.voiceVersion } },
    "POST /api/characters/:id/voices/:voiceId/versions/:versionId/sample": { url: `/api/characters/${a.character}/voices/${a.voice}/versions/${a.voiceVersion}/sample`, body: { assetId: a.audio } },
    "POST /api/characters/:id/references": { url: `/api/characters/${a.character}/references`, body: { kind: "pose", assetId: b.image } },
    "PATCH /api/references/:id": { url: `/api/references/${a.reference}`, body: { isPriority: true } },
    "POST /api/references/:id/versions": { url: `/api/references/${a.reference}/versions`, body: { assetId: b.image, confirmReplaceValidated: true } },
    "POST /api/references/:id/current": { url: `/api/references/${a.reference}/current`, body: { versionId: a.version1, confirmReplaceValidated: true } },
    "POST /api/references/:id/versions/:versionId/validate": { url: `/api/references/${a.reference}/versions/${a.version1}/validate` },
    "POST /api/references/:id/versions/:versionId/reject": { url: `/api/references/${a.reference}/versions/${a.version1}/reject` },
    "POST /api/references/:id/archive": { url: `/api/references/${a.reference}/archive`, body: { confirm: true } },
    // ---- World Builder
    "GET /api/environments/:id": { url: `/api/environments/${a.env}` },
    "PATCH /api/environments/:id": { url: `/api/environments/${a.env}`, body: { name: "Piraté" } },
    "GET /api/environments/:id/revisions": { url: `/api/environments/${a.env}/revisions` },
    "POST /api/environments/:id/archive": { url: `/api/environments/${a.env}/archive` },
    "POST /api/environments/:id/restore": { url: `/api/environments/${a.env}/restore` },
    "POST /api/environments/:id/projects": { url: `/api/environments/${a.env}/projects`, body: { projectId: b.project } },
    "POST /api/environments/:id/projects/:projectId/remove": { url: `/api/environments/${a.env}/projects/${a.project}/remove` },
    "POST /api/environments/:id/variants": { url: `/api/environments/${a.env}/variants`, body: { name: "x" } },
    "PATCH /api/environments/:id/variants/:itemId": { url: `/api/environments/${a.env}/variants/${a.variant}`, body: { name: "x" } },
    "POST /api/environments/:id/variants/:itemId/archive": { url: `/api/environments/${a.env}/variants/${a.variant}/archive` },
    "POST /api/environments/:id/angles": { url: `/api/environments/${a.env}/angles`, body: { name: "x" } },
    "PATCH /api/environments/:id/angles/:itemId": { url: `/api/environments/${a.env}/angles/${a.angle}`, body: { name: "x" } },
    "POST /api/environments/:id/angles/:itemId/archive": { url: `/api/environments/${a.env}/angles/${a.angle}/archive` },
    "POST /api/environments/:id/props": { url: `/api/environments/${a.env}/props`, body: { name: "x" } },
    "PATCH /api/environments/:id/props/:itemId": { url: `/api/environments/${a.env}/props/${a.prop}`, body: { name: "x" } },
    "POST /api/environments/:id/props/:itemId/archive": { url: `/api/environments/${a.env}/props/${a.prop}/archive` },
    "POST /api/environments/:id/references": { url: `/api/environments/${a.env}/references`, body: { kind: "detail", assetId: b.image } },
    "PATCH /api/environment-references/:id": { url: `/api/environment-references/${a.envRef}`, body: { isPriority: true } },
    "POST /api/environment-references/:id/versions": { url: `/api/environment-references/${a.envRef}/versions`, body: { assetId: b.image, confirmReplaceValidated: true } },
    "POST /api/environment-references/:id/current": { url: `/api/environment-references/${a.envRef}/current`, body: { versionId: a.envRefV1, confirmReplaceValidated: true } },
    "POST /api/environment-references/:id/versions/:versionId/validate": { url: `/api/environment-references/${a.envRef}/versions/${a.envRefV1}/validate` },
    "POST /api/environment-references/:id/versions/:versionId/reject": { url: `/api/environment-references/${a.envRef}/versions/${a.envRefV1}/reject` },
    "POST /api/environment-references/:id/archive": { url: `/api/environment-references/${a.envRef}/archive`, body: { confirm: true } },
    // ---- Structure narrative
    "GET /api/episodes/:id": { url: `/api/episodes/${a.episode}` },
    "POST /api/episodes/:id/environments": { url: `/api/episodes/${a.episode}/environments`, body: { environmentId: b.env } },
    "POST /api/episodes/:id/environments/:environmentId/remove": { url: `/api/episodes/${a.episode}/environments/${a.env}/remove` },
    "POST /api/episodes/:id/sequences": { url: `/api/episodes/${a.episode}/sequences`, body: { title: "x" } },
    "POST /api/episodes/:id/sequences/order": { url: `/api/episodes/${a.episode}/sequences/order`, body: { ids: [a.sequence] } },
    "PATCH /api/sequences/:id": { url: `/api/sequences/${a.sequence}`, body: { title: "x" } },
    "POST /api/sequences/:id/archive": { url: `/api/sequences/${a.sequence}/archive` },
    "POST /api/sequences/:id/scenes": { url: `/api/sequences/${a.sequence}/scenes`, body: { title: "x" } },
    "POST /api/sequences/:id/scenes/order": { url: `/api/sequences/${a.sequence}/scenes/order`, body: { ids: [a.scene] } },
    "PATCH /api/scenes/:id": { url: `/api/scenes/${a.scene}`, body: { title: "x" } },
    "POST /api/scenes/:id/archive": { url: `/api/scenes/${a.scene}/archive` },
    "POST /api/scenes/:id/characters": { url: `/api/scenes/${a.scene}/characters`, body: { characterId: b.character } },
    "POST /api/scenes/:id/characters/:characterId/remove": { url: `/api/scenes/${a.scene}/characters/${a.character}/remove` },
    "POST /api/scenes/:id/references": { url: `/api/scenes/${a.scene}/references`, body: { characterReferenceId: b.reference } },
    "POST /api/scenes/:id/references/:linkId/remove": { url: `/api/scenes/${a.scene}/references/${a.sceneRefLink}/remove` },
    // ---- Provider Hub (phase 4.1)
    "GET /api/provider-accounts/:id": { url: `/api/provider-accounts/${a.providerAccount}` },
    "POST /api/provider-accounts/:id/credentials": { url: `/api/provider-accounts/${a.providerAccount}/credentials`, body: { apiKey: "fake_ok_pirate-de-b-123456" } },
    "POST /api/provider-accounts/:id/check": { url: `/api/provider-accounts/${a.providerAccount}/check` },
    "POST /api/provider-accounts/:id/revoke": { url: `/api/provider-accounts/${a.providerAccount}/revoke`, body: { confirm: true } },
    // ---- Prompt Factory (phase 4.2)
    "GET /api/prompts/:id": { url: `/api/prompts/${a.prompt}` },
    "PATCH /api/prompts/:id": { url: `/api/prompts/${a.prompt}`, body: { name: "Piraté" } },
    "POST /api/prompts/:id/versions": { url: `/api/prompts/${a.prompt}/versions`, body: { body: "piraté {{character.name}}", confirmReplaceValidated: true } },
    "POST /api/prompts/:id/current": { url: `/api/prompts/${a.prompt}/current`, body: { versionId: a.promptVersion, confirmReplaceValidated: true } },
    "POST /api/prompts/:id/versions/:versionId/validate": { url: `/api/prompts/${a.prompt}/versions/${a.promptVersion}/validate` },
    "POST /api/prompts/:id/versions/:versionId/reject": { url: `/api/prompts/${a.prompt}/versions/${a.promptVersion}/reject` },
    "POST /api/prompts/:id/archive": { url: `/api/prompts/${a.prompt}/archive`, body: { confirm: true } },
    "POST /api/prompts/:id/restore": { url: `/api/prompts/${a.prompt}/restore` },
    "POST /api/prompts/:id/duplicate": { url: `/api/prompts/${a.prompt}/duplicate` },
    "POST /api/prompts/:id/preview": { url: `/api/prompts/${a.prompt}/preview`, body: { characterId: b.character } },
    "POST /api/prompts/:id/render": { url: `/api/prompts/${a.prompt}/render`, body: { characterId: b.character } },
    // ---- Moteur de génération (phase 4.3)
    "GET /api/generations/:id": { url: `/api/generations/${a.generation}` },
    "POST /api/generations/:id/cancel": { url: `/api/generations/${a.generation}/cancel` },
    "POST /api/generations/:id/retry": { url: `/api/generations/${a.generation}/retry`, body: { confirmBudgetOverride: true } },
    "POST /api/generations/:id/resolve-unknown": { url: `/api/generations/${a.generation}/resolve-unknown`, body: { decision: "not_executed" } },
    "POST /api/costs/:id/refund": { url: `/api/costs/${a.cost}/refund`, body: { decision: "refused" } },
    "PATCH /api/budgets/:id": { url: `/api/budgets/${a.budget}`, body: { limitAmount: 999 } },
    "POST /api/budgets/:id/archive": { url: `/api/budgets/${a.budget}/archive` },
    // ---- Mise en scène (phase 4.7)
    "GET /api/projects/:id/art-directions": { url: `/api/projects/${a.project}/art-directions` },
    "POST /api/projects/:id/art-directions": { url: `/api/projects/${a.project}/art-directions`, body: { name: "x", styleFamily: "anime", stylePrompt: "x" } },
    "GET /api/art-directions/:id": { url: `/api/art-directions/${a.artDirection}` },
    "PATCH /api/art-directions/:id": { url: `/api/art-directions/${a.artDirection}`, body: { name: "Piratée" } },
    "POST /api/art-directions/:id/archive": { url: `/api/art-directions/${a.artDirection}/archive` },
    "POST /api/art-directions/:id/versions": { url: `/api/art-directions/${a.artDirection}/versions`, body: { styleFamily: "anime", stylePrompt: "x" } },
    "PATCH /api/art-directions/:id/versions/:versionId": { url: `/api/art-directions/${a.artDirection}/versions/${a.adVersion}`, body: { stylePrompt: "piraté" } },
    "POST /api/art-directions/:id/versions/:versionId/validate": { url: `/api/art-directions/${a.artDirection}/versions/${a.adVersion}/validate`, body: { makeCurrent: true } },
    "POST /api/art-directions/:id/versions/:versionId/reject": { url: `/api/art-directions/${a.artDirection}/versions/${a.adVersion}/reject` },
    "POST /api/art-directions/:id/current": { url: `/api/art-directions/${a.artDirection}/current`, body: { versionId: a.adVersion } },
    "POST /api/art-directions/:id/versions/:versionId/references": { url: `/api/art-directions/${a.artDirection}/versions/${a.adVersion}/references`, body: { assetId: b.image } },
    "POST /api/art-directions/:id/versions/:versionId/references/:referenceId/remove": { url: `/api/art-directions/${a.artDirection}/versions/${a.adVersion}/references/${a.adRef}/remove` },
    "GET /api/scenes/:id/shots": { url: `/api/scenes/${a.scene}/shots` },
    "POST /api/scenes/:id/shots": { url: `/api/scenes/${a.scene}/shots`, body: { title: "x" } },
    "POST /api/scenes/:id/shots/order": { url: `/api/scenes/${a.scene}/shots/order`, body: { ids: [a.shot] } },
    "GET /api/shots/:id": { url: `/api/shots/${a.shot}` },
    "PATCH /api/shots/:id": { url: `/api/shots/${a.shot}`, body: { title: "Piraté" } },
    "POST /api/shots/:id/archive": { url: `/api/shots/${a.shot}/archive` },
    "POST /api/shots/:id/duplicate": { url: `/api/shots/${a.shot}/duplicate` },
    "POST /api/shots/:id/lock": { url: `/api/shots/${a.shot}/lock` },
    "POST /api/shots/:id/unlock": { url: `/api/shots/${a.shot}/unlock`, body: { confirm: true } },
    "GET /api/shots/:id/revisions": { url: `/api/shots/${a.shot}/revisions` },
    "POST /api/shots/:id/characters": { url: `/api/shots/${a.shot}/characters`, body: { characterId: a.character, screenPosition: "left" } },
    "POST /api/shots/:id/characters/:characterId/remove": { url: `/api/shots/${a.shot}/characters/${a.character}/remove` },
    "POST /api/shots/:id/beats": { url: `/api/shots/${a.shot}/beats`, body: { kind: "pause" } },
    "PATCH /api/beats/:id": { url: `/api/beats/${a.beat}`, body: { intention: "piraté" } },
    "POST /api/beats/:id/remove": { url: `/api/beats/${a.beat}/remove` },
    "POST /api/shots/:id/beats/order": { url: `/api/shots/${a.shot}/beats/order`, body: { ids: [a.beat] } },
    "GET /api/shots/:id/recipe": { url: `/api/shots/${a.shot}/recipe` },
    "GET /api/episodes/:id/continuity": { url: `/api/episodes/${a.episode}/continuity` },
    "GET /api/episodes/:id/storyboard": { url: `/api/episodes/${a.episode}/storyboard` },
    // ---- Lip sync et performance (phase 4.8)
    "GET /api/shots/:id/performance": { url: `/api/shots/${a.shot}/performance` },
    "POST /api/beats/:id/lipsync-tracks": { url: `/api/beats/${a.beat}/lipsync-tracks` },
    "GET /api/lipsync-tracks/:id": { url: `/api/lipsync-tracks/${a.track}` },
    "POST /api/lipsync-tracks/:id/validate": { url: `/api/lipsync-tracks/${a.track2}/validate` },
    "POST /api/lipsync-tracks/:id/reject": { url: `/api/lipsync-tracks/${a.track2}/reject` },
    "POST /api/shots/:id/performances": { url: `/api/shots/${a.shot}/performances`, body: {} },
    "GET /api/performances/:id": { url: `/api/performances/${a.performance}` },
    "PATCH /api/performances/:id": { url: `/api/performances/${a.performance}`, body: { directions: { characters: {} } } },
    "POST /api/performances/:id/validate": { url: `/api/performances/${a.performance}/validate` },
    "POST /api/performances/:id/reject": { url: `/api/performances/${a.performance}/reject` },
    "GET /api/lipsync-jobs/:id": { url: `/api/lipsync-jobs/${a.lipJob}` },
    "POST /api/lipsync-jobs/:id/cancel": { url: `/api/lipsync-jobs/${a.lipJob}/cancel` },
    "POST /api/lipsync-jobs/:id/resolve-unknown": { url: `/api/lipsync-jobs/${a.lipJob}/resolve-unknown`, body: { decision: "not_executed" } },
    "GET /api/media-jobs/:id": { url: `/api/media-jobs/${a.mediaJob}` },
    "POST /api/media-jobs/:id/cancel": { url: `/api/media-jobs/${a.mediaJob}/cancel` },
    "POST /api/media-jobs/:id/retry": { url: `/api/media-jobs/${a.mediaJob}/retry` },
    "GET /api/scenes/:id/production-plan": { url: `/api/scenes/${a.scene}/production-plan` },
    "GET /api/scenes/:id/productions": { url: `/api/scenes/${a.scene}/productions` },
    "POST /api/scenes/:id/productions": { url: `/api/scenes/${a.scene}/productions`, body: {} },
    "GET /api/productions/:id": { url: `/api/productions/${a.production}` },
    "POST /api/productions/:id/confirm": { url: `/api/productions/${a.production}/confirm` },
    "POST /api/productions/:id/pause": { url: `/api/productions/${a.production}/pause` },
    "POST /api/productions/:id/resume": { url: `/api/productions/${a.production}/resume` },
    "POST /api/productions/:id/cancel": { url: `/api/productions/${a.production}/cancel` },
    "POST /api/production-tasks/:id/provide": { url: `/api/production-tasks/${a.prodTask}/provide`, body: { asset: { assetId: b.video } } },
    "POST /api/production-tasks/:id/validate": { url: `/api/production-tasks/${a.prodTask}/validate` },
    "POST /api/production-tasks/:id/reject": { url: `/api/production-tasks/${a.prodTask}/reject` },
    "POST /api/production-tasks/:id/redo": { url: `/api/production-tasks/${a.prodTask}/redo` },
    "GET /api/projects/:id/coherence-profile": { url: `/api/projects/${a.project}/coherence-profile` },
    "PUT /api/projects/:id/coherence-profile": { url: `/api/projects/${a.project}/coherence-profile`, body: { references: [{ assetId: b.image }] } },
    "POST /api/assets/:id/coherence-check": { url: `/api/assets/${a.video}/coherence-check`, body: { projectId: b.project } },
    "GET /api/assets/:id/coherence-checks": { url: `/api/assets/${a.video}/coherence-checks` },
    "PATCH /api/assets/:id": { url: `/api/assets/${a.video}`, body: { name: "volé" } },
    "GET /api/timelines/:id": { url: `/api/timelines/${a.timeline}` },
    "PUT /api/timelines/:id": { url: `/api/timelines/${a.timeline}`, body: { data: {}, baseRevision: 1 } },
    "GET /api/timelines/:id/revisions": { url: `/api/timelines/${a.timeline}/revisions` },
    "POST /api/timelines/:id/restore": { url: `/api/timelines/${a.timeline}/restore`, body: { revision: 1 } },
    "POST /api/timelines/:id/render": { url: `/api/timelines/${a.timeline}/render`, body: {} },
    "POST /api/timelines/:id/archive": { url: `/api/timelines/${a.timeline}/archive` },
    "POST /api/productions/:id/timeline": { url: `/api/productions/${a.production}/timeline` },
    "POST /api/assets/:id/versions": { url: `/api/assets/${a.image}/versions` },
    "PUT /api/assets/:id/tags": { url: `/api/assets/${a.image}/tags`, body: { tags: ["volé"] } },
    "PATCH /api/collections/:id": { url: `/api/collections/${a.collection}`, body: { name: "volé" } },
    "POST /api/collections/:id/archive": { url: `/api/collections/${a.collection}/archive` },
    "POST /api/collections/:id/items": { url: `/api/collections/${a.collection}/items`, body: { assetId: b.image } },
    "POST /api/collections/:id/items/:assetId/remove": { url: `/api/collections/${a.collection}/items/${a.image}/remove` },
    "GET /api/episodes/:id/storyboard.pdf": { url: `/api/episodes/${a.episode}/storyboard.pdf` },
    "PATCH /api/episodes/:id": { url: `/api/episodes/${a.episode}`, body: { title: "volé" } },
  };
}

/** Attaques « par le corps » : B utilise SES ressources mais glisse un identifiant de A. */
function bodyAttacks(): Array<{ name: string; method: string; url: string; body: unknown }> {
  return [
    { name: "relier son personnage au projet de A", method: "POST", url: `/api/characters/${b.character}/projects`, body: { projectId: a.project } },
    { name: "utiliser l'image de A comme référence", method: "POST", url: `/api/characters/${b.character}/references`, body: { kind: "pose", assetId: a.image } },
    { name: "rattacher une image à la tenue de A", method: "POST", url: `/api/characters/${b.character}/references`, body: { kind: "outfit", outfitId: a.outfit, assetId: b.image } },
    { name: "rattacher une image à l'expression de A", method: "POST", url: `/api/characters/${b.character}/references`, body: { kind: "expression", expressionId: a.expression, assetId: b.image } },
    { name: "utiliser l'audio de A comme échantillon", method: "POST", url: `/api/characters/${b.character}/voices`, body: { name: "x", sampleAssetId: a.audio } },
    { name: "nouvelle version avec l'image de A", method: "POST", url: `/api/references/${b.reference}/versions`, body: { assetId: a.image } },
    { name: "pointer sa référence vers une version de A", method: "POST", url: `/api/references/${b.reference}/current`, body: { versionId: a.version1, confirmReplaceValidated: true } },
    { name: "valider une version de A via sa propre référence", method: "POST", url: `/api/references/${b.reference}/versions/${a.version1}/validate`, body: {} },
    { name: "modifier la tenue de A via son propre personnage", method: "PATCH", url: `/api/characters/${b.character}/outfits/${a.outfit}`, body: { name: "x" } },
    { name: "modifier la voix de A via son propre personnage", method: "PATCH", url: `/api/characters/${b.character}/voices/${a.voice}`, body: { name: "x" } },
    { name: "mettre le personnage de A dans son épisode", method: "POST", url: `/api/episodes/${b.episode}/characters`, body: { characterId: a.character } },
    { name: "relier son décor au projet de A", method: "POST", url: `/api/environments/${b.env}/projects`, body: { projectId: a.project } },
    { name: "rattacher une image à la variante de A", method: "POST", url: `/api/environments/${b.env}/references`, body: { kind: "variant", variantId: a.variant, assetId: b.image } },
    { name: "rattacher une image à l'angle de A", method: "POST", url: `/api/environments/${b.env}/references`, body: { kind: "angle", angleId: a.angle, assetId: b.image } },
    { name: "rattacher une image à l'objet de A", method: "POST", url: `/api/environments/${b.env}/references`, body: { kind: "prop", propId: a.prop, assetId: b.image } },
    { name: "référence de décor avec l'image de A", method: "POST", url: `/api/environments/${b.env}/references`, body: { kind: "detail", assetId: a.image } },
    { name: "version de décor avec l'image de A", method: "POST", url: `/api/environment-references/${b.envRef}/versions`, body: { assetId: a.image } },
    { name: "pointer sa référence de décor vers une version de A", method: "POST", url: `/api/environment-references/${b.envRef}/current`, body: { versionId: a.envRefV1, confirmReplaceValidated: true } },
    { name: "modifier la variante de A via son propre décor", method: "PATCH", url: `/api/environments/${b.env}/variants/${a.variant}`, body: { name: "x" } },
    { name: "mettre le décor de A dans son épisode", method: "POST", url: `/api/episodes/${b.episode}/environments`, body: { environmentId: a.env } },
    { name: "scène avec le décor de A", method: "POST", url: `/api/sequences/${b.sequence}/scenes`, body: { title: "x", environmentId: a.env } },
    { name: "scène avec la variante de A", method: "POST", url: `/api/sequences/${b.sequence}/scenes`, body: { title: "x", environmentId: b.env, environmentVariantId: a.variant } },
    { name: "scène avec l'angle de A", method: "PATCH", url: `/api/scenes/${b.scene}`, body: { cameraAngleId: a.angle } },
    { name: "déplacer sa scène dans une séquence de A", method: "PATCH", url: `/api/scenes/${b.scene}`, body: { sequenceId: a.sequence } },
    { name: "mettre le personnage de A dans sa scène", method: "POST", url: `/api/scenes/${b.scene}/characters`, body: { characterId: a.character } },
    { name: "épingler une référence de personnage de A", method: "POST", url: `/api/scenes/${b.scene}/references`, body: { characterReferenceId: a.reference } },
    { name: "épingler une référence de décor de A", method: "POST", url: `/api/scenes/${b.scene}/references`, body: { environmentReferenceId: a.envRef } },
    { name: "réordonner avec les séquences de A", method: "POST", url: `/api/episodes/${b.episode}/sequences/order`, body: { ids: [b.sequence, a.sequence] } },
    // Prompt Factory : B prend SON modèle et essaie d'y injecter les fiches de A.
    { name: "aperçu avec le personnage de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { characterId: a.character } },
    { name: "aperçu avec la scène de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { sceneId: a.scene } },
    { name: "aperçu avec le décor de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { environmentId: a.env } },
    { name: "aperçu avec la tenue de A sur son personnage", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { characterId: b.character, outfitId: a.outfit } },
    { name: "aperçu avec l'expression de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { characterId: b.character, expressionId: a.expression } },
    { name: "aperçu avec la variante de A sur son décor", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { environmentId: b.env, variantId: a.variant } },
    { name: "aperçu avec l'angle de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { environmentId: b.env, angleId: a.angle } },
    { name: "aperçu avec le projet de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { projectId: a.project } },
    { name: "aperçu de sa version… avec l'id de version de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { versionId: a.promptVersion } },
    { name: "rendu final avec la scène de A", method: "POST", url: `/api/prompts/${b.prompt}/render`, body: { sceneId: a.scene } },
    { name: "mettre en usage une version de A dans son modèle", method: "POST", url: `/api/prompts/${b.prompt}/current`, body: { versionId: a.promptVersion, confirmReplaceValidated: true } },
    { name: "valider une version de A via son modèle", method: "POST", url: `/api/prompts/${b.prompt}/versions/${a.promptVersion}/validate`, body: {} },
    // Générations : B glisse les identifiants de A dans SA demande.
    { name: "génération avec le modèle de prompt de A", method: "POST", url: "/api/generations", body: { templateId: a.genPrompt, model: "simulated-image/image-free", characterId: b.character, idempotencyKey: "attaque-0001" } },
    { name: "génération avec le personnage de A", method: "POST", url: "/api/generations", body: { templateId: b.genPrompt, model: "simulated-image/image-free", characterId: a.character, idempotencyKey: "attaque-0002" } },
    { name: "génération avec la scène de A", method: "POST", url: "/api/generations", body: { templateId: b.genPrompt, model: "simulated-image/image-free", sceneId: a.scene, idempotencyKey: "attaque-0003" } },
    { name: "génération imputée à l'épisode de A", method: "POST", url: "/api/generations", body: { templateId: b.genPrompt, model: "simulated-image/image-free", characterId: b.character, episodeId: a.episode, idempotencyKey: "attaque-0004" } },
    { name: "génération imputée au projet de A", method: "POST", url: "/api/generations", body: { templateId: b.genPrompt, model: "simulated-image/image-free", characterId: b.character, projectId: a.project, idempotencyKey: "attaque-0005" } },
    { name: "estimation avec le modèle de A", method: "POST", url: "/api/generations/estimate", body: { templateId: a.genPrompt, model: "simulated-image/image-free", characterId: b.character } },
    { name: "estimation imputée à l'épisode de A", method: "POST", url: "/api/generations/estimate", body: { templateId: b.genPrompt, model: "simulated-image/image-free", characterId: b.character, episodeId: a.episode } },
    { name: "budget sur le projet de A", method: "POST", url: "/api/budgets", body: { scope: "project", projectId: a.project, period: "month", nature: "real", limitAmount: 1 } },
    { name: "budget sur l'épisode de A", method: "POST", url: "/api/budgets", body: { scope: "episode", episodeId: a.episode, period: "month", nature: "real", limitAmount: 1 } },
    { name: "coûts du projet de A", method: "GET", url: `/api/costs/summary?projectId=${a.project}`, body: undefined },
    { name: "coûts de l'épisode de A", method: "GET", url: `/api/costs/summary?episodeId=${a.episode}`, body: undefined },
    // Mise en scène (4.7) : B glisse les identifiants de A dans SES plans, SA bible, SES demandes.
    { name: "mettre le personnage de A dans son plan", method: "POST", url: `/api/shots/${b.shot}/characters`, body: { characterId: a.character } },
    { name: "habiller son personnage avec la tenue de A", method: "POST", url: `/api/shots/${b.shot}/characters`, body: { characterId: b.character, outfitId: a.outfit } },
    { name: "jeu de son plan avec le personnage de A", method: "POST", url: `/api/shots/${b.shot}/beats`, body: { kind: "action", characterId: a.character, description: "x" } },
    { name: "expression de A dans son jeu", method: "POST", url: `/api/shots/${b.shot}/beats`, body: { kind: "expression", characterId: b.character, expressionId: a.expression } },
    { name: "insérer après un temps de jeu de A", method: "POST", url: `/api/shots/${b.shot}/beats`, body: { kind: "pause", afterBeatId: a.beat } },
    { name: "réordonner avec un temps de jeu de A", method: "POST", url: `/api/shots/${b.shot}/beats/order`, body: { ids: [b.beat, a.beat] } },
    { name: "réordonner avec un plan de A", method: "POST", url: `/api/scenes/${b.scene}/shots/order`, body: { ids: [b.shot, a.shot] } },
    { name: "plan avec l'angle de A", method: "POST", url: `/api/scenes/${b.scene}/shots`, body: { title: "x", cameraAngleId: a.angle } },
    { name: "plan modifié avec l'angle de A", method: "PATCH", url: `/api/shots/${b.shot}`, body: { cameraAngleId: a.angle } },
    { name: "référence de style avec l'image de A", method: "POST", url: `/api/art-directions/${b.artDirection}/versions/${b.adVersion}/references`, body: { assetId: a.image } },
    { name: "mettre en service une version de bible de A", method: "POST", url: `/api/art-directions/${b.artDirection}/current`, body: { versionId: a.adVersion } },
    { name: "valider une version de A via sa bible", method: "POST", url: `/api/art-directions/${b.artDirection}/versions/${a.adVersion}/validate`, body: { makeCurrent: true } },
    { name: "version basée sur une version de A", method: "POST", url: `/api/art-directions/${b.artDirection}/versions`, body: { styleFamily: "anime", stylePrompt: "x", basedOnVersionId: a.adVersion } },
    { name: "retirer une référence de style de A via sa bible", method: "POST", url: `/api/art-directions/${b.artDirection}/versions/${b.adVersion}/references/${a.adRef}/remove`, body: {} },
    { name: "aperçu avec le plan de A", method: "POST", url: `/api/prompts/${b.prompt}/preview`, body: { shotId: a.shot } },
    { name: "tâche de lip sync sur la piste de A", method: "POST", url: "/api/lipsync-jobs", body: { trackId: a.track, engine: "simulated-lipsync", idempotencyKey: "attaque-lip-01" } },
    { name: "tâches de lip sync du plan de A", method: "GET", url: `/api/lipsync-jobs?shotId=${a.shot}`, body: undefined },
    { name: "tâche média sur la vidéo de A", method: "POST", url: "/api/media-jobs", body: { idempotencyKey: "attaque-media-01", spec: { op: "check", source: { assetId: a.video } } } },
    { name: "réplique de A posée sur ma vidéo", method: "POST", url: "/api/media-jobs", body: { idempotencyKey: "attaque-media-02", spec: { op: "mix_lines", video: { assetId: b.video }, lines: [{ audio: { assetId: a.audio } }] } } },
    { name: "tâche média rattachée au plan de A", method: "POST", url: "/api/media-jobs", body: { idempotencyKey: "attaque-media-03", shotId: a.shot, spec: { op: "check", source: { assetId: b.video } } } },
    { name: "tâche média rattachée au projet de A", method: "POST", url: "/api/media-jobs", body: { idempotencyKey: "attaque-media-04", projectId: a.project, spec: { op: "check", source: { assetId: b.video } } } },
    { name: "tâches média de la scène de A", method: "GET", url: `/api/media-jobs?sceneId=${a.scene}`, body: undefined },
    { name: "image de A dans mon jeu de référence", method: "PUT", url: `/api/projects/${b.project}/coherence-profile`, body: { references: [{ assetId: a.image }] } },
    { name: "contrôle de ma vidéo avec le profil de A", method: "POST", url: `/api/assets/${b.video}/coherence-check`, body: { projectId: a.project } },
    { name: "vidéo de A dans ma timeline", method: "POST", url: "/api/timelines", body: { projectId: b.project, title: "x", data: { video: [{ id: "v", source: { assetId: a.video } }] } } },
    { name: "ma timeline dans le projet de A", method: "POST", url: "/api/timelines", body: { projectId: a.project, title: "x" } },
    { name: "timelines du projet de A", method: "GET", url: `/api/timelines?projectId=${a.project}`, body: undefined },
    { name: "ma vidéo fournie à une étape de A", method: "POST", url: `/api/production-tasks/${a.prodTask}/provide`, body: { asset: { assetId: b.video } } },
    { name: "audio de A sur sa propre réplique", method: "PATCH", url: `/api/beats/${b.beat}`, body: { line: { audio: { assetId: a.audio } } } },
    { name: "sa réplique continue une réplique de A", method: "PATCH", url: `/api/beats/${b.beat}`, body: { line: { continuesFromBeatId: a.beat } } },
    { name: "direction de jeu pour le personnage de A", method: "POST", url: `/api/shots/${b.shot}/performances`, body: { directions: { characters: { [a.character]: { posture: "x" } } } } },
    { name: "génération depuis le plan de A", method: "POST", url: "/api/generations", body: { templateId: b.genPrompt, model: "simulated-image/image-free", shotId: a.shot, idempotencyKey: "attaque-0006" } },
  ];
}

async function snapshotA() {
  const get = async (url: string) => (await call(A, "GET", url)).json();
  const strip = (o: unknown) => JSON.parse(JSON.stringify(o, (k, v) => (k === "lastSeenAt" ? undefined : v)));
  return strip({
    character: await get(`/api/characters/${a.character}`),
    revisions: await get(`/api/characters/${a.character}/revisions`),
    project: await get(`/api/projects/${a.project}`),
    environment: await get(`/api/environments/${a.env}`),
    envRevisions: await get(`/api/environments/${a.env}/revisions`),
    episode: await get(`/api/episodes/${a.episode}`),
    asset: await get(`/api/assets/${a.image}`),
    passkeys: await get("/api/auth/passkeys"),
    providerAccount: await get(`/api/provider-accounts/${a.providerAccount}`),
    prompt: await get(`/api/prompts/${a.prompt}`),
    generation: await get(`/api/generations/${a.generation}`),
    budgets: await get("/api/budgets"),
    artDirections: await get(`/api/projects/${a.project}/art-directions`),
    shot: await get(`/api/shots/${a.shot}`),
    shotRevisions: await get(`/api/shots/${a.shot}/revisions`),
    performance: await get(`/api/shots/${a.shot}/performance`),
    lipJob: await get(`/api/lipsync-jobs/${a.lipJob}`),
    mediaJob: await get(`/api/media-jobs/${a.mediaJob}`),
    production: await get(`/api/productions/${a.production}`),
    coherence: await get(`/api/projects/${a.project}/coherence-profile`),
    timeline: await get(`/api/timelines/${a.timeline}`),
  });
}

beforeAll(async () => {
  // Plus de 300 requêtes en une minute dans ce fichier : limite globale relevée pour ce test uniquement.
  env = await setupTestEnv({ RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");

  for (const [who, cookie, store] of [["A", A, a], ["B", B, b]] as const) {
    store.image = await upload(env.app, cookie, who === "A" ? "img.png" : "face.png");
    store.audio = await upload(env.app, cookie, "a.wav");
    store.project = (await call(cookie, "POST", "/api/projects", { name: `Projet ${who}` })).json().project.id;
    store.season = (await call(cookie, "POST", `/api/projects/${store.project}/seasons`, { number: 1 })).json().season.id;
    store.episode = (await call(cookie, "POST", `/api/seasons/${store.season}/episodes`, { number: 1, title: "E1" })).json().episode.id;
    store.character = (await call(cookie, "POST", "/api/characters", { name: `Perso ${who}` })).json().character.id;
    await call(cookie, "POST", `/api/characters/${store.character}/projects`, { projectId: store.project });
    await call(cookie, "POST", `/api/episodes/${store.episode}/characters`, { characterId: store.character });
    store.outfit = (await call(cookie, "POST", `/api/characters/${store.character}/outfits`, { name: "Tenue" })).json().item.id;
    store.expression = (await call(cookie, "POST", `/api/characters/${store.character}/expressions`, { name: "Joie" })).json().item.id;
    store.voice = (await call(cookie, "POST", `/api/characters/${store.character}/voices`, { name: "Voix", sampleAssetId: store.audio })).json().item.id;
    store.voiceVersion = (await call(cookie, "POST", `/api/characters/${store.character}/voices/${store.voice}/versions`, { model: "simulated-media/voice-free", voiceKey: "sim-fr-a" })).json().voice.versions[0].id;
    const ref = (await call(cookie, "POST", `/api/characters/${store.character}/references`, { kind: "portrait", assetId: store.image })).json();
    store.reference = ref.reference.id;
    store.version1 = ref.version.id;
    // World Builder + scènes
    store.env = (await call(cookie, "POST", "/api/environments", { name: `Décor ${who}` })).json().environment.id;
    await call(cookie, "POST", `/api/environments/${store.env}/projects`, { projectId: store.project });
    store.variant = (await call(cookie, "POST", `/api/environments/${store.env}/variants`, { name: "Nuit" })).json().item.id;
    store.angle = (await call(cookie, "POST", `/api/environments/${store.env}/angles`, { name: "Large" })).json().item.id;
    store.prop = (await call(cookie, "POST", `/api/environments/${store.env}/props`, { name: "Table" })).json().item.id;
    const eref = (await call(cookie, "POST", `/api/environments/${store.env}/references`, { kind: "establishing", assetId: store.image })).json();
    store.envRef = eref.reference.id;
    store.envRefV1 = eref.version.id;
    store.sequence = (await call(cookie, "POST", `/api/episodes/${store.episode}/sequences`, { title: "Séquence" })).json().sequence.id;
    store.scene = (await call(cookie, "POST", `/api/sequences/${store.sequence}/scenes`, {
      title: "Scène", environmentId: store.env, environmentVariantId: store.variant, cameraAngleId: store.angle,
    })).json().scene.id;
    await call(cookie, "POST", `/api/scenes/${store.scene}/characters`, { characterId: store.character });
    store.sceneRefLink = (await call(cookie, "POST", `/api/scenes/${store.scene}/references`, { environmentReferenceId: store.envRef })).json().item.id;
    store.providerAccount = (await call(cookie, "POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: `fake_ok_secret-de-${who}-0011223344` })).json().account.id;
    const tpl = (await call(cookie, "POST", "/api/prompts", { name: `Prompt ${who}`, category: "portrait", body: `Portrait de {{character.name}} par ${who}` })).json().template;
    store.prompt = tpl.id;
    store.promptVersion = tpl.currentVersion.id;
    store.genPrompt = (await call(cookie, "POST", "/api/prompts", { name: `Génération ${who}`, category: "portrait", body: "{{character.name}}", compatibleModels: ["simulated-image/image-free"] })).json().template.id;
    const gen = await call(cookie, "POST", "/api/generations", { templateId: store.genPrompt, model: "simulated-image/image-free", characterId: store.character, idempotencyKey: `cle-generation-${who}` });
    if (gen.statusCode !== 201) throw new Error(`génération ${who} : ${gen.body}`);
    store.generation = gen.json().generation.id;
    store.cost = (await call(cookie, "GET", `/api/generations/${store.generation}`)).json().generation.costs[0].id;
    store.budget = (await call(cookie, "POST", "/api/budgets", { scope: "project", projectId: store.project, period: "month", nature: "simulated", limitAmount: 50 })).json().budget.id;
    // Phase 4.7 : bible artistique, plan, personnage du plan, temps de jeu et réplique.
    const ad = (await call(cookie, "POST", `/api/projects/${store.project}/art-directions`, { name: `Bible ${who}`, styleFamily: "3d_toon", stylePrompt: `Style ${who}` })).json().artDirection;
    store.artDirection = ad.id;
    store.adVersion = ad.versions[0].id;
    store.adRef = (await call(cookie, "POST", `/api/art-directions/${ad.id}/versions/${store.adVersion}/references`, { assetId: store.image })).json().artDirection.versions[0].references[0].id;
    store.shot = (await call(cookie, "POST", `/api/scenes/${store.scene}/shots`, { title: `Plan ${who}` })).json().shot.id;
    await call(cookie, "POST", `/api/shots/${store.shot}/characters`, { characterId: store.character });
    store.beat = (await call(cookie, "POST", `/api/shots/${store.shot}/beats`, { kind: "line", characterId: store.character, line: { text: `Réplique de ${who}` } })).json().beatId;
    // Phase 4.8 : piste labiale validée, performance, tâche de lip sync simulée.
    store.track = (await call(cookie, "POST", `/api/beats/${store.beat}/lipsync-tracks`)).json().track.id;
    await call(cookie, "POST", `/api/lipsync-tracks/${store.track}/validate`);
    store.track2 = (await call(cookie, "POST", `/api/beats/${store.beat}/lipsync-tracks`)).json().track.id;
    store.performance = (await call(cookie, "POST", `/api/shots/${store.shot}/performances`, {})).json().performance.id;
    store.lipJob = (await call(cookie, "POST", "/api/lipsync-jobs", { trackId: store.track, engine: "simulated-lipsync", idempotencyKey: `lip-${who}-000001` })).json().job.id;
    // Phase 4.9 : une vidéo et une tâche média.
    store.video = await upload(env.app, cookie, "clip-b.mp4");
    store.mediaJob = (await call(cookie, "POST", "/api/media-jobs", { idempotencyKey: `media-${who}-000001`, spec: { op: "check", source: { assetId: store.video } } })).json().job.id;
    // Phase 4.10 : production confirmée de la scène, étape « vidéo » à fournir.
    const prod = (await call(cookie, "POST", `/api/scenes/${store.scene}/productions`, {})).json();
    store.production = prod.production.id;
    store.prodTask = prod.tasks[0].id;
    await call(cookie, "POST", `/api/productions/${store.production}/confirm`);
    // Phase 4.11 : profil de cohérence de la série.
    await call(cookie, "PUT", `/api/projects/${store.project}/coherence-profile`, { references: [{ assetId: store.image }] });
    // Phase 7 : timeline Final Cut.
    store.timeline = (await call(cookie, "POST", "/api/timelines", { projectId: store.project, title: `Montage ${who}`, data: { video: [{ id: "v1", source: { assetId: store.video } }] } })).json().timeline.id;
    // Phase 2b : collection contenant l'image.
    store.collection = (await call(cookie, "POST", "/api/collections", { name: `Collection ${who}` })).json().collection.id;
    await call(cookie, "POST", `/api/collections/${store.collection}/items`, { assetId: store.image });
  }
  // Passkey de A, insérée directement (la création réelle exige un authentificateur, testée en E2E).
  a.passkey = "cGFzc2tleS1kZS1h";
  await env.pool.query(
    `insert into passkeys (id, user_id, public_key, device_type, name)
     select $1, id, 'AAAA', 'singleDevice', 'Téléphone de A' from users where email = 'a@example.com'`, [a.passkey]);
});

afterAll(async () => { await env.close(); });

describe("couverture", () => {
  it("chaque route protégée avec identifiant est attaquée dans ce fichier", () => {
    const covered = new Set(Object.keys(attacks()));
    const missing = env.app.routeList
      .map((r) => `${r.method} ${r.url}`)
      .filter((k) => k.includes("/api/") && !SELF_SCOPED.has(k) && !covered.has(k));
    expect(missing).toEqual([]);
    // Et rien d'obsolète dans la matrice.
    const existing = new Set(env.app.routeList.map((r) => `${r.method} ${r.url}`));
    expect([...covered].filter((k) => !existing.has(k))).toEqual([]);
  });
});

describe("témoin : les mêmes adresses fonctionnent pour le propriétaire", () => {
  it("A obtient 200 sur chaque route de lecture attaquée", async () => {
    const reads = Object.entries(attacks()).filter(([k]) => k.startsWith("GET "));
    expect(reads.length).toBeGreaterThanOrEqual(5);
    for (const [, atk] of reads) expect((await call(A, "GET", atk.url)).statusCode).toBe(200);
  });
  it("tous les identifiants de la matrice sont définis", () => {
    for (const [k, atk] of Object.entries(attacks())) expect(atk.url, k).not.toContain("undefined");
    for (const atk of bodyAttacks()) expect(JSON.stringify(atk), atk.name).not.toContain("undefined");
  });
});

describe("le compte B ne peut rien faire sur les ressources du compte A", () => {
  let before: unknown;
  beforeAll(async () => { before = await snapshotA(); });

  it("chaque route répond 404 (ressource invisible), sans rien révéler", async () => {
    const results: string[] = [];
    for (const [key, atk] of Object.entries(attacks())) {
      const method = key.split(" ")[0]!;
      const res = await call(B, method, atk.url, atk.body ?? (method === "GET" ? undefined : {}));
      if (res.statusCode !== 404) results.push(`${key} → ${res.statusCode}`);
      expect(res.body).not.toContain(a.character === atk.url ? "x" : "Perso A");
    }
    expect(results).toEqual([]);
  });

  it("chaque attaque par le corps de requête est refusée (404, ou 400 sans révéler l'existence)", async () => {
    const results: string[] = [];
    for (const atk of bodyAttacks()) {
      const res = await call(B, atk.method, atk.url, atk.body);
      if (![400, 404].includes(res.statusCode)) results.push(`${atk.name} → ${res.statusCode}`);
      expect(res.body).not.toContain("Décor A");
    }
    expect(results).toEqual([]);
  });

  it("sans session, toutes ces routes répondent 401", async () => {
    const results: string[] = [];
    for (const [key, atk] of Object.entries(attacks())) {
      const method = key.split(" ")[0]!;
      const res = await call("", method, atk.url, atk.body ?? (method === "GET" ? undefined : {}));
      if (res.statusCode !== 401) results.push(`${key} → ${res.statusCode}`);
    }
    expect(results).toEqual([]);
  });

  it("les données de A sont strictement identiques après toutes les attaques", async () => {
    expect(await snapshotA()).toEqual(before);
  });

  it("les listes et le tableau de bord de B ne contiennent rien de A", async () => {
    const lists = [
      ["/api/projects", a.project], ["/api/assets", a.image], ["/api/characters", a.character], ["/api/environments", a.env],
    ] as const;
    for (const [url, id] of lists) {
      const body = (await call(B, "GET", url)).body;
      expect(body).not.toContain(id);
    }
    expect((await call(B, "GET", "/api/assets?kind=audio")).body).not.toContain(a.audio);
    const dash = (await call(B, "GET", "/api/dashboard")).json();
    expect(dash).toMatchObject({ projects: 1, characters: 1, episodes: 1, assets: 3, environments: 1, scenes: 1 });
    expect(JSON.stringify(dash.recentActivity)).not.toContain(a.character);
    expect((await call(B, "GET", "/api/auth/passkeys")).json().items).toEqual([]);
    const providersB = (await call(B, "GET", "/api/providers")).body;
    expect(providersB).not.toContain(a.providerAccount);
    expect(providersB).not.toContain("secret-de-A");
    const promptsB = (await call(B, "GET", "/api/prompts")).body;
    expect(promptsB).not.toContain(a.prompt);
    expect(promptsB).not.toContain("Prompt A");
    expect((await call(B, "GET", "/api/prompts?archived=true")).json().items).toEqual([]);
    const gensB = (await call(B, "GET", "/api/generations")).json().items;
    expect(gensB.map((x: { id: string }) => x.id)).toEqual([b.generation]);
    expect((await call(B, "GET", "/api/budgets")).body).not.toContain(a.budget);
  });

  it("les clés d'idempotence sont propres à chaque compte : la clé de A réutilisée par B crée la génération de B, sans toucher à celle de A", async () => {
    const before = await snapshotA();
    const r = await call(B, "POST", "/api/generations", { templateId: b.genPrompt, model: "simulated-image/image-free", characterId: b.character, idempotencyKey: "cle-generation-A" });
    expect(r.statusCode).toBe(201);
    expect(r.json().generation.id).not.toBe(a.generation);
    expect(r.body).not.toContain(a.generation);
    expect(await snapshotA()).toEqual(before);
  });

  it("le fichier de A n'est pas téléchargeable par B, même en devinant le numéro de version", async () => {
    for (const v of [1, 2, 99]) {
      expect((await call(B, "GET", `/api/assets/${a.image}/versions/${v}/file`)).statusCode).toBe(404);
    }
    const own = await call(A, "GET", `/api/assets/${a.image}/versions/1/file`);
    expect(own.statusCode).toBe(200);
  });
});
