# API

Toutes les routes sont sous `/api`. JSON sauf import (multipart). Erreurs : `{ "error": code, "message": texte }`.
🔒 = session requise.

| Méthode | Route | Description |
|---|---|---|
| GET | `/health` | État du serveur et de la base |
| GET | `/auth/status` | `{ registrationOpen, hasUsers }` |
| POST | `/auth/register` | `{ email, password (≥12), displayName }` → 201 + cookie |
| POST | `/auth/login` | `{ email, password }` → cookie |
| POST | `/auth/logout` | Invalide la session |
| GET 🔒 | `/auth/me` | Utilisateur courant (session d'1 an, prolongée à l'usage) |
| GET 🔒 | `/auth/passkeys` | Empreintes enregistrées |
| POST 🔒 | `/auth/passkeys/register/options` puis `/register/verify` | Ajouter l'empreinte de l'appareil |
| POST 🔒 | `/auth/passkeys/:id/remove` | Retirer une empreinte |
| POST | `/auth/passkeys/login/options` puis `/login/verify` | Connexion par empreinte |
| GET 🔒 | `/dashboard` | Compteurs réels, derniers médias, activité |
| GET 🔒 | `/projects` | Projets actifs |
| POST 🔒 | `/projects` | `{ name, description? }` |
| POST 🔒 | `/projects/:id/archive` | Archivage |
| POST 🔒 | `/assets` | Multipart : `file` (+ `name`, `projectId` optionnels). 201 créé · 200 `duplicate: true` · 413 trop gros · 415 format refusé |
| GET 🔒 | `/assets?kind=&q=&projectId=` | Liste (200 max) |
| GET 🔒 | `/assets/:id` | Détail + versions |
| GET 🔒 | `/assets/:id/versions/:n/file` | Fichier (prévisualisation) |
| POST 🔒 | `/assets/:id/archive` | Archivage (le fichier est conservé) |

## Character Vault

| Méthode | Route | Description |
|---|---|---|
| GET 🔒 | `/characters?q=&projectId=` | Liste (avec portrait courant et nombre de projets) |
| POST 🔒 | `/characters` | Créer (révision 1) |
| GET 🔒 | `/characters/:id` | Fiche complète : identité, projets, références + versions, tenues, expressions, voix, épisodes |
| PATCH 🔒 | `/characters/:id` | Modifier → nouvelle révision |
| GET 🔒 | `/characters/:id/revisions` | Historique |
| POST 🔒 | `/characters/:id/archive` · `/restore` | Archiver / restaurer |
| POST 🔒 | `/characters/:id/projects` `{projectId}` | Relier à un projet (idempotent) |
| POST 🔒 | `/characters/:id/projects/:projectId/remove` | Délier — 409 s'il joue dans un épisode du projet |
| POST · PATCH 🔒 | `/characters/:id/outfits[/:itemId]` | Tenues ; `/archive` pour archiver |
| POST · PATCH 🔒 | `/characters/:id/expressions[/:itemId]` | Expressions ; `/archive` pour archiver |
| POST · PATCH 🔒 | `/characters/:id/voices[/:itemId]` | Voix (`sampleAssetId` = audio de l'Asset Vault) ; `/archive` |
| POST 🔒 | `/characters/:id/references` | `{kind, assetId, assetVersion?, outfitId?, expressionId?, label?, isPriority?}` → crée l'emplacement + v1 |
| PATCH 🔒 | `/references/:id` | `{label?, isPriority?}` — routes `/references/*` : module commun `lib/references.ts` |
| POST 🔒 | `/references/:id/versions` | Nouvelle version — **409 `validated_reference`** si la version actuelle est validée, sauf `confirmReplaceValidated: true` |
| POST 🔒 | `/references/:id/current` `{versionId}` | Choisir la version utilisée (même règle de confirmation ; une version rejetée est refusée) |
| POST 🔒 | `/references/:id/versions/:versionId/validate` · `/reject` | Statut (rejet de la version utilisée refusé) |
| POST 🔒 | `/references/:id/archive` `{confirm?}` | Archiver (confirmation si validée) |

## Projets, saisons, épisodes

| Méthode | Route | Description |
|---|---|---|
| GET 🔒 | `/projects/:id` | Projet + personnages + saisons + épisodes + distribution |
| POST 🔒 | `/projects/:id/seasons` `{number, title?}` | 409 si numéro déjà pris |
| POST 🔒 | `/seasons/:id/episodes` `{number, title, synopsis?}` | 409 si numéro déjà pris |
| POST 🔒 | `/episodes/:id/archive` | Archiver |
| POST 🔒 | `/episodes/:id/characters` `{characterId, role?}` | 400 `not_in_project` si le personnage n'est pas relié au projet |
| POST 🔒 | `/episodes/:id/characters/:characterId/remove` | Retirer de l'épisode |

## World Builder

| Méthode | Route | Description |
|---|---|---|
| GET 🔒 | `/environments?q=&category=&projectId=` | Liste (couverture, nb de variantes et de scènes) |
| POST 🔒 | `/environments` | Créer (révision 1) |
| GET 🔒 | `/environments/:id` | Fiche : variantes, angles, objets, références + versions, projets, épisodes, scènes |
| PATCH 🔒 | `/environments/:id` | Modifier → nouvelle révision |
| GET 🔒 | `/environments/:id/revisions` | Historique |
| POST 🔒 | `/environments/:id/archive` · `/restore` | |
| POST 🔒 | `/environments/:id/projects` · `/projects/:projectId/remove` | Lien projet (retrait refusé 409 si utilisé dans un épisode) |
| POST · PATCH 🔒 | `/environments/:id/variants[/:itemId]` · `/archive` | Variantes (archivage refusé 409 si utilisée par une scène) |
| POST · PATCH 🔒 | `/environments/:id/angles[/:itemId]` · `/archive` | Angles (idem) |
| POST · PATCH 🔒 | `/environments/:id/props[/:itemId]` · `/archive` | Mobilier et objets |
| POST 🔒 | `/environments/:id/references` | `{kind, assetId, variantId?, angleId?, propId?, label?, isPriority?}` |
| * 🔒 | `/environment-references/:id/…` | Mêmes routes que `/references/:id/…` (module commun) |

## Structure narrative

| Méthode | Route | Description |
|---|---|---|
| GET 🔒 | `/episodes/:id` | Épisode : distribution, décors, séquences → scènes (décor, variante, angle, personnages, références) |
| POST 🔒 | `/episodes/:id/environments` `{environmentId, defaultVariantId?}` | 400 `not_in_project` si le décor n'est pas relié au projet |
| POST 🔒 | `/episodes/:id/environments/:environmentId/remove` | 409 si une scène l'utilise |
| POST 🔒 | `/episodes/:id/sequences` · `/sequences/order {ids}` | Créer / réordonner (liste complète exigée) |
| PATCH · POST 🔒 | `/sequences/:id` · `/sequences/:id/archive` | |
| POST 🔒 | `/sequences/:id/scenes` · `/sequences/:id/scenes/order {ids}` | Créer (le décor est rattaché à l'épisode automatiquement) / réordonner |
| PATCH 🔒 | `/scenes/:id` | Titre, description, décor, variante, angle, `sequenceId` (même épisode uniquement) |
| POST 🔒 | `/scenes/:id/archive` | |
| POST 🔒 | `/scenes/:id/characters` · `/characters/:characterId/remove` | Le personnage doit être relié au projet ; il rejoint la distribution de l'épisode |
| POST 🔒 | `/scenes/:id/references` · `/references/:linkId/remove` | Référence d'un personnage **de la scène** ou du **décor de la scène** |

## Provider Hub (phase 4.1)
Aucune route ne renvoie une clé API (seulement ses 4 derniers caractères). Limite : 20 requêtes/min sur les routes qui écrivent ou vérifient.
| Méthode | Route | Description |
|---|---|---|
| GET 🔒 | `/providers` | `{ encryption: "ready" \| "not_configured", adapters: [{ id, label, kinds, simulated, models, account }] }` |
| GET 🔒 | `/providers/models?kind=image\|video\|voice` | Catalogue (modèles disponibles ; `pricing: null` = prix non communiqué) |
| POST 🔒 | `/provider-accounts` | `{ adapterId, apiKey }` → 201 + vérification de connexion. 409 si déjà configuré · 400 fournisseur inconnu · 503 chiffrement non configuré |
| GET 🔒 | `/provider-accounts/:id` | Compte + historique des clés (sans chiffré) |
| POST 🔒 | `/provider-accounts/:id/credentials` | `{ apiKey }` remplace la clé (l'ancienne est effacée) puis vérifie |
| POST 🔒 | `/provider-accounts/:id/check` | Vérification gratuite (aucune génération). 409 sans clé ou clé illisible |
| POST 🔒 | `/provider-accounts/:id/revoke` | `{ confirm: true }` efface la clé ; le compte repasse « non configuré » |

## Prompt Factory (phase 4.2)
Aucune route ne lance de génération ni ne contacte de fournisseur.
| Méthode | Route | Description |
|---|---|---|
| GET 🔒 | `/prompts?q=&category=&kind=image\|video\|voice&model=fournisseur/modèle&archived=true` | Bibliothèque ; `model` = seulement les modèles dont la version en usage le déclare compatible |
| POST 🔒 | `/prompts` | `{ name, description?, category, body, variables?, params?, compatibleModels?, note? }` → 201, version 1 brouillon en usage. 400 `template_syntax` / `incompatible_model` |
| GET 🔒 | `/prompts/:id` | Modèle + toutes ses versions |
| PATCH 🔒 | `/prompts/:id` | `{ name?, description?, category? }` (même type seulement : 400 `category_kind`) |
| POST 🔒 | `/prompts/:id/versions` | Nouvelle version mise en usage. 409 `validated_version` si la version en usage est validée, sauf `confirmReplaceValidated: true` |
| POST 🔒 | `/prompts/:id/current` | `{ versionId, confirmReplaceValidated? }` ; 400 `rejected_version` |
| POST 🔒 | `/prompts/:id/versions/:versionId/validate` · `/reject` | Rejet de la version en usage refusé (400 `current_version`) |
| POST 🔒 | `/prompts/:id/archive` (`{ confirm }` si validé) · `/restore` · `/duplicate` | Archivage réversible ; duplication en brouillon |
| POST 🔒 | `/prompts/:id/preview` | Contexte `{ versionId?, sceneId?, characterId?, outfitId?, expressionId?, environmentId?, variantId?, angleId?, projectId?, inputs: { nom: valeur }, model? }` → texte, segments, variables manquantes, références jointes, avertissements |
| POST 🔒 | `/prompts/:id/render` | Même contexte → `{ prompt }` complet ; 422 `missing_variables` (variables nommées) ; 400 version rejetée |

## Moteur de génération (phase 4.3)
Toutes les réponses : `Cache-Control: no-store`. Seuls les fournisseurs simulés sont actifs.
| Méthode | Route | Rôle |
|---|---|---|
| POST | `/api/generations/estimate` | estimation + état des budgets ; ne crée rien |
| POST | `/api/generations` | lance (`templateId`, `model`, contexte du prompt, `idempotencyKey`, `confirmBudgetOverride?`). Même clé + même demande → 200 avec l'existante ; même clé + demande différente → 409 `idempotency_conflict` ; budget dépassé → 409 `budget_exceeded` (+ `budgets`) ; variable manquante → 422 `missing_variables`. Limite : 30 / min |
| GET | `/api/generations` | liste (filtres `status`, `projectId`, `episodeId`, `templateId`, `limit`) |
| GET | `/api/generations/:id` | détail : tentatives, historique, résultats, coûts |
| POST | `/api/generations/:id/cancel` | annulation (idempotente) ; en cours chez le fournisseur → annulée là aussi |
| POST | `/api/generations/:id/retry` | relance d'une génération échouée (`confirmBudgetOverride?`), budget revérifié |
| GET / POST | `/api/budgets` | liste / création |
| PATCH | `/api/budgets/:id` | changer le plafond |
| POST | `/api/budgets/:id/archive` | archiver (l'historique des coûts reste) |
| GET | `/api/costs/summary` | coûts réels et simulés **séparés** (`projectId?`, `episodeId?`) |

## Phase 4.4
| Méthode | Route | Rôle |
|---|---|---|
| POST | `/api/generations/:id/resolve-unknown` | trancher un « résultat inconnu » : `{decision:"not_executed"}`, `{decision:"executed"}` ou `{decision:"resubmit", acknowledgeDuplicateRisk:true, confirmBudgetOverride?}` ; une seule fois (409 `already_resolved`) |
| POST | `/api/generations/:id/retry` | refuse désormais un résultat inconnu non tranché (409 `unknown_outcome_unresolved`) |
| POST | `/api/provider-accounts` et `…/:id/credentials` | acceptent `accountId` quand le manifeste le demande (400 `credential_field_missing` / `credential_field_format`, sans jamais renvoyer la valeur) |
| GET | `/api/providers` | expose aussi champs d'identifiant (métadonnées), capacités, limites, idempotence, conditions, notes |
| POST | `/api/budgets` | accepte `currency` (EUR par défaut, ou USD) |
| GET | `/api/costs/summary` | une ligne par nature **et** devise, avec `presumed` et `unresolvedUnknown` |
Nouveaux champs de génération : `outcomeUnknown`, `unknownResolution`, `unknownResolvedAt` ; sources de coût `presumed`, `confirmed`.

## Phase 4.5 (vidéo)
| Méthode | Route | Changement |
|---|---|---|
| POST | `/api/generations` et `/api/generations/estimate` | acceptent `video: { duration_sec?, resolution?, aspect_ratio?, video_mode? }` (vidéo uniquement, champs inconnus refusés) ; erreurs 400 `video_options_not_applicable`, `video_duration`, `video_resolution`, `video_aspect`, `video_mode`, `no_start_image` |
| POST | `/api/generations/estimate` | renvoie aussi `params` (options effectivement retenues, valeurs par défaut comprises) et `startImage` (`{assetId, assetVersion, label}`, en mode image) |
| GET | `/api/generations/:id` et liste | `video` (options retenues) et `referencesSent` (0 en mode texte) |
| GET | `/api/providers/models` | `capabilities.video` : durées, résolutions, formats, modes, valeurs par défaut |
| GET | `/api/providers` | `limits.minPollIntervalSec` ; PixVerse listé seulement si `REAL_PROVIDERS` le contient |

## Phase 4.5 bis
| Méthode | Route | Rôle |
|---|---|---|
| POST | `/api/costs/:id/refund` | déclarer un remboursement constaté : `{decision:"confirmed", amount, note?}` ou `{decision:"refused", note?}` ; 404 hors du compte, 409 `not_refundable` (coût estimé ou non chiffré), 400 `refund_above_cost`, 409 `refund_final` |
| POST | `/api/generations/:id/cancel` | annulation avant envoi → `cancelState: "before_submit"` ; sinon le moteur fixe l'issue précise |
| POST | `/api/generations/:id/resolve-unknown` | accepte aussi une annulée en `remote_unknown` (`not_executed` / `executed` ; `resubmit` → 409 `cancelled_no_resubmit`) |
Nouveaux champs : génération `cancelState`, `watchUntil` ; coût `id`, `refund` (`status`, `amount`, `source`, `note`, `history`), `net` ; résumé des coûts `refunded`, `refundPending`, `net` ; budgets `refunded`, `refundPending` (`spent` = constaté − remboursements confirmés).

## Phase 4.6 — voix
| Méthode | Route | Rôle |
|---|---|---|
| POST | `/api/characters/:id/voices/:voiceId/versions` | nouvelle version (brouillon). Corps : `{ model, voiceKey, params: { speed?, variation? }, note?, basedOnVersionId? }`. Refus : `voice_unknown`, `voice_license_unknown`, `voice_param_unsupported`, `voice_param_range`, `voice_clone_not_supported` (409), `adapter_unavailable` (409) |
| POST | `…/versions/:versionId/validate` | `{ makeCurrent: boolean }` **obligatoire** ; la 1re validation met toujours en service ; 409 `voice_version_frozen` |
| POST | `…/versions/:versionId/reject` | rejeter un brouillon |
| POST | `/api/characters/:id/voices/:voiceId/current` | `{ versionId }` : mettre en service une autre version validée (409 `voice_version_not_validated`) |
| POST | `…/versions/:versionId/sample` | `{ assetId, version? }` : échantillon audio (Asset Vault du même compte), brouillon seulement |
| PATCH | `/api/characters/:id/voices/:itemId` | 409 `voice_locked` sur un champ technique d'une voix validée |
| POST | `/api/generations` (et `/estimate`) | `voice: { voiceId, versionId? }` obligatoire pour un modèle de voix. Refus : `voice_required`, `voice_needs_character`, `voice_not_validated`, `voice_version_rejected`, `voice_model_mismatch`, `voice_options_not_applicable` |

Nouveaux champs :
- génération : `voice` (`voiceId`, `versionId`, `version`, `voiceKey`, `language`, `draft`) ;
- fiche personnage : `voices[].currentVersionId`, `voices[].versions[]` ;
- fournisseurs : `auth` ;
- catalogue : `capabilities.voice`.

## Phase 4.7 — mise en scène
| Méthode | Route | Rôle |
|---|---|---|
| GET / POST | `/api/projects/:id/art-directions` | bibles du projet / nouvelle bible + version 1 en brouillon (`name, styleFamily, stylePrompt, rendering?, palette?, lighting?, cameraLanguage?, characterDesign?, environmentDesign?, forbidden?, aspectRatio?, isPrimary?`) |
| GET / PATCH | `/api/art-directions/:id` | lire / renommer ou `isPrimary: true` |
| POST | `/api/art-directions/:id/archive` | bible secondaire seulement (409 `primary_art_direction`) |
| POST | `/api/art-directions/:id/versions` | nouvelle version (`basedOnVersionId?` reprend les références) |
| PATCH | `/api/art-directions/:id/versions/:versionId` | modifier un brouillon (409 `art_direction_version_frozen`) |
| POST | `…/versions/:versionId/validate` · `…/reject` | `{ makeCurrent }` obligatoire pour valider |
| POST | `/api/art-directions/:id/current` | `{ versionId }` validée (409 `art_direction_version_not_validated`) |
| POST | `…/versions/:versionId/references` · `…/references/:referenceId/remove` | référence de style (image de l'Asset Vault), brouillon seulement |
| GET / POST | `/api/scenes/:id/shots` | plans de la scène / nouveau plan (`inherit` : true par défaut) |
| POST | `/api/scenes/:id/shots/order` | `{ ids }` |
| GET / PATCH | `/api/shots/:id` | plan complet (personnages, temps de jeu, minutage) / caméra, durée, continuité, `status: draft|ready` |
| POST | `/api/shots/:id/archive` · `/duplicate` · `/lock` · `/unlock` | `lock` : 409 `art_direction_required` sans bible validée ; `unlock` : `{ confirm: true }` |
| GET | `/api/shots/:id/revisions` | historique (instantanés) |
| POST | `/api/shots/:id/characters` · `/characters/:characterId/remove` | personnage du plan (tenue, expression, position, accessoires, marques, `continuityNote`) ; refus `not_in_scene`, `outfit_not_of_character`, 409 `has_beats` |
| POST | `/api/shots/:id/beats` | temps de jeu (`kind, timing?, characterId?, targetCharacterId?, expressionId?, bodyRegion?, description?, intention?, intensity?, durationMs?, afterBeatId?, line?`) ; refus `not_in_shot`, `beat_needs_character`, `beat_no_character`, `beat_target_self`, `beat_needs_expression` |
| PATCH | `/api/beats/:id` | modifier ; `line.refreshVoice: true` remplace la voix figée par la voix en service |
| POST | `/api/beats/:id/remove` · `/api/shots/:id/beats/order` | supprimer / réordonner |
| GET | `/api/shots/:id/recipe` | recette à blanc (`drama-shot-recipe/1`, `hash`, `stages`) — aucun envoi |
| GET | `/api/episodes/:id/continuity` | `{ shots, warnings[] }` (niveau, code, message, plan) |
| GET | `/api/episodes/:id/storyboard` | export JSON `drama-storyboard/1` (pièce jointe) |

Autres changements :
- Prompt Factory et générations : `shotId` dans le contexte ; variables `shot.*` et `series.*` ; `context.shotId` dans l'aperçu ; `GET /api/generations?shotId=`.
- Scènes : 409 `in_shots` (retrait d'un personnage présent dans un plan), 409 `shots_use_angles` (changement de décor).
- Garde-fous de la base → 409 avec leur nom (`shots_locked_frozen`, `art_direction_versions_frozen`, `dialogue_lines_voice_validated`…).

## Phase 4.8 — lip sync et performance
Toutes les routes exigent une session ; toute ressource d'un autre compte répond 404.

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/shots/:id/performance` | vue d'ensemble : plan, performance calculée en direct, pistes, versions, tâches, moteurs |
| GET | `/api/lipsync/engines` | moteurs disponibles (simulé) + candidats étudiés (non activables) |
| POST | `/api/beats/:id/lipsync-tracks` | calcule une nouvelle version de piste labiale (201) |
| GET | `/api/lipsync-tracks/:id` | piste (avec `stale`) |
| POST | `/api/lipsync-tracks/:id/validate` | fige la piste — 409 `track_stale`, `lipsync_tracks_frozen` |
| POST | `/api/lipsync-tracks/:id/reject` | rejette un brouillon |
| POST | `/api/shots/:id/performances` | nouvelle version `{ directions, note? }` (201) — 400 `not_in_shot` |
| GET / PATCH | `/api/performances/:id` | lire / modifier les directions d'un brouillon (recalcul) — 409 `shot_performances_frozen` |
| POST | `/api/performances/:id/validate` | verrouille — 409 `performance_stale`, `performance_has_errors`, `tracks_not_validated` |
| POST | `/api/performances/:id/reject` | rejette un brouillon |
| POST | `/api/lipsync-jobs` | `{ trackId, engine, idempotencyKey, simulate? }` — 409 `engine_unavailable`, `track_not_validated`, `track_stale`, `not_lip_synced`, `idempotency_conflict` ; 400 `simulate_not_allowed`, `too_long_for_engine` ; rejouer la même clé → 200 `replay` |
| GET | `/api/lipsync-jobs?shotId=` | tâches du compte (404 si le plan n'est pas au compte) |
| GET | `/api/lipsync-jobs/:id` | tâche + historique |
| POST | `/api/lipsync-jobs/:id/cancel` | annulation (409 `job_finished`) |
| POST | `/api/lipsync-jobs/:id/resolve-unknown` | `{ decision: not_executed | executed | resubmit, acknowledgeDuplicateRisk }` (409 `not_unknown`) |

`PATCH /api/beats/:id` et `POST /api/shots/:id/beats` acceptent en plus dans `line` : `rate`, `articulation`, `pauseBeforeMs`, `pauseAfterMs`, `syncOffsetMs`, `emotion`, `continuesFromBeatId`, `audio: { assetId, version? } | null` — refus `audio_unreadable`, `audio_too_long`, `continuation_not_found`, `continuation_same_shot`, `continuation_other_character`.

## Phase 4.9 — worker média
| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/media/capabilities` | version de FFmpeg, opérations, formats, limites |
| POST | `/api/media-jobs` | `{ idempotencyKey, spec, projectId?, sceneId?, shotId? }` — `spec` = une opération de la liste fermée ; 400 `wrong_media_kind`, `shot_not_in_scene`, `wrong_project` ; 404 fichier / projet / plan d'un autre compte ; 409 `idempotency_conflict` ; rejouer la même clé → 200 `replay` |
| GET | `/api/media-jobs?shotId=&sceneId=&limit=` | tâches du compte |
| GET | `/api/media-jobs/:id` | tâche + historique |
| POST | `/api/media-jobs/:id/cancel` | annulation (409 `job_finished`) |
| POST | `/api/media-jobs/:id/retry` | relance d'une tâche échouée (409 `not_failed`, `too_many_attempts`) |

## Phase 4.10 — graphe de production
| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/scenes/:id/production-plan` | aperçu du plan (aucune écriture) |
| GET / POST | `/api/scenes/:id/productions` | liste / création `{ title?, settings? }` (409 `no_shots`, `production_open`) |
| GET | `/api/productions/:id` | production, étapes (résultat actif, candidat, historique), événements, coût |
| POST | `/api/productions/:id/confirm` · `/pause` · `/resume` · `/cancel` | transitions (409 `production_transition`) |
| POST | `/api/production-tasks/:id/provide` | `{ asset: { assetId, version? } }` — vidéo ou audio du compte (400 `wrong_media_kind` ; 409 `production_not_confirmed`, `not_provided_kind`, `task_not_ready`) |
| POST | `/api/production-tasks/:id/validate` · `/reject` | décision sur le candidat (409 `nothing_to_validate`) |
| POST | `/api/production-tasks/:id/redo` | refaire l'étape (409 `task_busy`, `not_redoable`) |

## Phase 4.11 — cohérence
| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/projects/:id/coherence-profile` | profil (références, seuils, version) + suggestions + seuils par défaut |
| PUT | `/api/projects/:id/coherence-profile` | `{ references: [{assetId, version?}] (1–12), thresholds?, autoCheck? }` — 400 `wrong_media_kind` |
| POST | `/api/assets/:id/coherence-check` | `{ projectId, version? }` → tâche `analyze` (409 `no_coherence_profile`, `no_references`) |
| GET | `/api/assets/:id/coherence-checks` | contrôles d'un fichier |

`GET /api/productions/:id` : chaque étape « vidéo » porte `coherence` (statut, verdict, scores, constats).

## Phase 7 — Final Cut et Sound Lab
| Méthode | Route | Rôle |
|---|---|---|
| GET / POST | `/api/timelines` | liste (`?projectId=`) / création `{ projectId, title, data? }` |
| GET / PUT | `/api/timelines/:id` | détail (placement, durées, exports) / enregistrement `{ data, title?, baseRevision }` (409 `revision_conflict`, `timeline_archived`) |
| GET | `/api/timelines/:id/revisions` | révisions conservées |
| POST | `/api/timelines/:id/restore` | `{ revision }` → nouvelle révision |
| POST | `/api/timelines/:id/render` | `{ preview }` → aperçu 720p ou export (409 `empty_timeline`) |
| POST | `/api/timelines/:id/archive` | archivage |
| POST | `/api/productions/:id/timeline` | timeline depuis une production (409 `nothing_to_edit`) |
| PATCH | `/api/assets/:id` | métadonnées `{ name?, description?, category?, license?, isFavorite? }` |

`GET /api/assets` accepte aussi `category=` et `favorite=true`. Opérations du worker média : `render_timeline`, `clean_audio`.


## Phase 2b — Asset Vault et finitions
| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/assets` | filtres en plus : `tag`, `collectionId`, `favorite`, `category` |
| GET | `/api/assets/:id` | renvoie aussi `tags` et `collections` |
| PATCH | `/api/assets/:id` | nom, description, catégorie, licence, favori |
| POST | `/api/assets/:id/versions` | multipart : nouvelle version (même type, sinon 415 `wrong_media_kind` ; contenu identique → `{ duplicate: true }`) |
| PUT | `/api/assets/:id/tags` | `{ tags }` (20 max, normalisés) |
| GET | `/api/tags` | tags du compte avec leur nombre |
| GET / POST | `/api/collections` | liste / création `{ name }` |
| PATCH | `/api/collections/:id` | renommer |
| POST | `/api/collections/:id/archive` | archiver (aucun fichier touché) |
| POST | `/api/collections/:id/items` | `{ assetId }` (idempotent) |
| POST | `/api/collections/:id/items/:assetId/remove` | retirer |
| PATCH | `/api/episodes/:id` | `{ title?, synopsis? }` (le numéro ne change pas) |
| GET | `/api/episodes/:id/storyboard.pdf` | storyboard en PDF (texte seul) |
| GET | `/api/dashboard` | + `productionsRunning`, `productionsCompleted`, `generationsPending`, `mediaJobsActive`, `timelines` |
