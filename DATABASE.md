# Base de données

PostgreSQL 16 · Drizzle ORM · identifiants UUID · horodatages `timestamptz`.
Schéma : `packages/database/src/schema.ts`. Migrations SQL : `packages/database/migrations/`.

## Tables (phase 1, migration 0000)
| Table | Contenu |
|---|---|
| `users` | email unique, nom affiché, hash argon2id |
| `sessions` | hash SHA-256 du jeton, expiration (30 j), user-agent |
| `user_settings` | budget max (centimes, phase 4), préférences JSONB |
| `projects` | nom, description, `archived_at` |
| `assets` | ressource logique : type (image/video/audio), catégorie, fournisseur d'origine, paramètres de génération (JSONB), licence, statut de validation, favori, `archived_at` |
| `asset_versions` | version immuable : sha256, clé de stockage, nom d'origine, MIME, format, taille, largeur/hauteur, durée, métadonnées ffprobe |
| `activity_logs` | journal des actions (connexion, import, archivage…) avec IP |

Règles : pas de suppression en cascade sur les médias (`RESTRICT`), archivage logique, unicité (asset, version), index sur propriétaire/date et sur sha256 (doublons).

## Tables d'authentification (migration 0001)
| Table | Contenu |
|---|---|
| `passkeys` | identifiant WebAuthn, clé publique (base64url), compteur, appareil |
| `auth_challenges` | défis WebAuthn à usage unique (5 min) |

## Character Vault (migration 0002)
```
characters ─┬─ character_revisions            (instantané de la fiche à chaque modification)
            ├─ character_projects ── projects ── seasons ── episodes ── episode_characters ── characters
            ├─ character_outfits ─────┐
            ├─ character_expressions ─┤
            ├─ character_references ──┴─ character_reference_versions ──► asset_versions (Asset Vault)
            └─ character_voices ──────────────────────────────────────► asset_versions (échantillon audio)
```
| Table | Contenu et règles |
|---|---|
| `characters` | identité (nom, surnom, description, âge fictif, personnalité, caractère, manière de parler, accent, langue, particularités visuelles), cohérence (prompt d'identité, `never_change[]`, `allowed_variations[]`), `revision` |
| `character_revisions` | (character, revision) unique ; `snapshot` JSONB |
| `character_projects` | clé primaire (character, project) |
| `character_outfits` | nom, catégorie (main / alternative / seasonal), description, chaussures, accessoires, saison |
| `character_expressions` | nom, description |
| `character_references` | emplacement d'image : `kind` (portrait, front, profile, back, full_body, pose, proportions, outfit, expression, other), `outfit_id` / `expression_id` (contraintes CHECK : obligatoire pour outfit / expression, interdit sinon), `is_priority`, `current_version_id` (FK) |
| `character_reference_versions` | (reference, version) unique ; `asset_version_id` → fichier de l'Asset Vault (aucune copie) ; `status` draft / validated / rejected |
| `character_voices` | fournisseur, id de voix, vitesse, ton, prononciation, échantillon ; index unique partiel = **une seule voix principale** ; CHECK : voix clonée ⇒ consentement confirmé |
| `seasons` | (project, number) unique |
| `episodes` | (season, number) unique |
| `episode_characters` | clé primaire (episode, character), rôle |

Suppressions : `RESTRICT` partout sur le contenu (on archive). Seuls les liens (personnage↔projet, personnage↔épisode) peuvent être retirés, avec garde-fous.

## World Builder + structure narrative (migration 0003)
```
environments ─┬─ environment_revisions
              ├─ environment_projects ── projects
              ├─ environment_variants ─────────┐   (id, environment_id) uniques
              ├─ environment_camera_angles ────┤   → clés étrangères COMPOSÉES :
              ├─ environment_props ────────────┤     impossible de rattacher l'élément d'un autre décor
              └─ environment_references ───────┴─ environment_reference_versions ──► asset_versions
episodes ─┬─ episode_environments (décor + variante par défaut)
          ├─ episode_characters
          └─ sequences ── scenes ─┬─ scene_characters    (doit faire partie de episode_characters)
                                  └─ scene_references    (référence de personnage OU de décor)
```
| Table | Règles garanties par PostgreSQL |
|---|---|
| `environments` | catégorie (enum), palette JSONB, prompt d'identité, invariants, variantes autorisées, révision |
| `environment_variants` | moment (aube…nuit), météo (dégagé…vent), une seule par défaut (index unique partiel) |
| `environment_camera_angles` | type de plan, position, objectif |
| `environment_props` | type, emplacement, `is_fixed` (continuité) |
| `environment_references` | variante / angle / objet **du même décor** (FK composées) ; type ↔ rattachement cohérent (CHECK) ; version courante **de la même référence** (FK composée) |
| `episode_environments` | variante par défaut **du même décor** |
| `sequences` | position dans l'épisode |
| `scenes` | séquence **du même épisode** ; décor **rattaché à l'épisode** ; variante et angle **du décor de la scène** ; pas de variante/angle sans décor (CHECK) |
| `scene_characters` | personnage **de la distribution de l'épisode** (FK composée) |
| `scene_references` | exactement une référence (personnage OU décor), pas de doublon |

Ajouts au Character Vault dans la même migration : tenue / expression **du même personnage** et version courante **de la même référence** garanties par FK composées (les données existantes ont été vérifiées compatibles par une mise à niveau réelle d'une sauvegarde).

Note : l'ordre des instructions de `0003` a été ajusté à la main (index uniques avant les clés composées) ; `drizzle-kit generate` confirme que le schéma reste synchronisé.

## Provider Hub (migration 0004, phase 4.1)
Uniquement des ajouts : 3 types, 3 tables. Aucune table existante modifiée.
| Table | Rôle | Garanties |
|---|---|---|
| `provider_accounts` | Fournisseur activé par un compte (`adapter_id`, `status`, `last_error_code`, `last_check_at`) | unique (`user_id`, `adapter_id`) ; unique (`id`, `user_id`) pour la clé composée ; format d'`adapter_id` ; état `error` ⇒ code d'erreur |
| `provider_credentials` | Clé API chiffrée : `key_version`, `key_fingerprint`, `ciphertext`, `iv`, `auth_tag` (bytea), `last4`, `revoked_at`, `revoke_reason` | **clé composée** (`account_id`, `user_id`) → `provider_accounts` ; **une seule clé active** par compte (index unique partiel) ; active ⇒ chiffré présent ; révoquée ⇒ chiffré effacé + raison ; IV 12 octets, tag 16 octets |
| `provider_models` | Catalogue des modèles (type, capacités, prix ou `null`, disponible, simulé) | unique (`adapter_id`, `model_id`) |

Note : comme pour `0003`, l'ordre de `0004` a été ajusté (index uniques avant la clé composée) ; `drizzle-kit generate` confirme « No schema changes ».
Vérifiée : base vide → 0004 ; base remplie en 0003 → 0004 (empreinte md5 de chaque table existante identique, test `migration.test.ts`) ; copie de la base de production simulée 0001 → 0004 (9 tables identiques).

## Prompt Factory (migration 0005, phase 4.2)
Uniquement des ajouts : 1 type (`prompt_category`, 23 catégories), 2 tables. Aucune table existante modifiée.
| Table | Rôle | Garanties |
|---|---|---|
| `prompt_templates` | Modèle de prompt : nom, description, catégorie, type de sortie (`generation_kind`), version en usage, archivage | **clé composée** (`current_version_id`, `id`) → la version en usage appartient au modèle ; **catégorie ↔ type** imposé par CHECK (identique au code partagé, vérifié par test) ; nom 1–200 caractères |
| `prompt_template_versions` | Version immuable : texte, variables (JSONB), paramètres (JSONB), modèles compatibles (JSONB), statut (`reference_status`), note | unique (`template_id`, `version`) et (`id`, `template_id`) ; numéro > 0 ; texte 1–20 000 caractères ; formes JSON (tableau / objet) ; `validated_at` renseigné ⇔ validée |

Ordre de `0005` ajusté à la main comme `0003`/`0004` ; `drizzle-kit generate` : « No schema changes ».
Vérifiée : base vide → 0005 ; base remplie en 0003 → 0005 (`migration.test.ts`, empreintes identiques) ; copie de la production simulée 0001 → 0005 (9 tables identiques, original intact).

## Moteur de génération (migration 0006, phase 4.3)
Ajouts uniquement (7 tables, 6 types, 2 index uniques sur des tables existantes pour les clés composées) :
| Table | Rôle |
|---|---|
| `generation_requests` | une demande : état, modèle, prompt rendu figé, références figées, clé d'idempotence (unique par compte), empreinte de la demande, bail, tentatives, échéance, nature du coût |
| `generation_attempts` | une tentative : clé de soumission (unique), identifiant chez le fournisseur, nombre d'envois de la même clé, erreur |
| `generation_events` | historique complet des transitions — **ajout seul** |
| `generation_results` | fichiers produits → `asset_versions` (stockage adressé par contenu, pas de copie) |
| `cost_records` | coûts estimés et réels, nature `real` / `simulated`, montant NULL si prix non communiqué — **ajout seul**, un seul coût réel par demande |
| `budgets` | plafonds (compte / projet / épisode, mois / total, réel / simulé), un seul actif par portée |
| `budget_overrides` | dépassements confirmés explicitement |

Déclencheurs : `generation_status_guard` (transitions autorisées : queued→preparing|cancelled|failed, preparing→running|queued|failed|cancelled, running→succeeded|failed|queued|cancelled, failed→queued ; écriture automatique de l'historique) et `drama_append_only` (UPDATE / DELETE / TRUNCATE refusés, code 42501).
Vérifiée : base vide → 0006, et copie de la production simulée 0001 → 0006 (données identiques, nouvelle exécution sans effet, production intacte).

## Phase 4.4 (migration 0007)
- `generation_requests` : `outcome_unknown` (faux par défaut), `unknown_resolution` (`not_executed` | `executed` | `resubmitted`), `unknown_resolved_at` ; contrainte de cohérence.
- `cost_records.amount` : `numeric(14,6)` → `numeric(20,10)` (élargissement sans perte) ; `currency` ∈ {EUR, USD} ; `source` accepte aussi `presumed`, `confirmed` ; clé étrangère `(request_id, nature)` → `generation_requests(id, cost_nature)` (index unique ajouté).
- `budgets.currency` ∈ {EUR, USD}.
Vérifiée : base vide → 0007 ; base en 0006 remplie (générations, coûts, budget) → 0007, données identiques ; copie de la production simulée 0001 → 0007 (données identiques, production intacte, copie supprimée).

## Phase 4.5 (migration 0008)
- `generation_attempts` : `reported_cost` (`numeric(20,10)`) et `reported_currency` (EUR | USD), coût annoncé par le fournisseur à la création d'une tâche asynchrone ; contrainte `generation_attempts_reported_pair` (les deux ou aucun). Ajouts uniquement, colonnes vides pour l'existant.
- Les options vidéo vont dans `generation_requests.params` (JSONB existant) : aucune autre table modifiée.
Vérifiée : base vide → 0008 ; base en 0007 remplie → 0008 (`migration.test.ts`, colonnes d'origine identiques) ; copie de la production simulée 0001 → 0008 le 14/12/2026 (empreinte des 9 tables identique avant/après, production intacte, copie supprimée) ; `drizzle-kit generate` : aucune différence.

## Phase 4.5 bis (migration 0009)
- `generation_requests` : `cancel_state` (before_submit · remote_cancelled · watching · completed_after_cancel · failed_after_cancel · remote_unknown ; seulement si `status = cancelled`) et `watch_until` (présent si et seulement si `watching`). NULL pour les annulations antérieures.
- `refund_records` (nouvelle, **ajout seul**) : `seq` (ordre), `owner_id`, `request_id`, `cost_record_id`, `nature`, `status` (unknown · confirmed · refused), `amount` (obligatoire et > 0 si confirmed), `currency`, `source` (provider_policy · user · simulated), `note` ≤ 500.
  Clé étrangère composée `(cost_record_id, request_id, owner_id)` → `cost_records` (index unique ajouté) ; `(request_id, nature)` → `generation_requests`.
  Déclencheur `refund_records_guard` : coût du même compte et de la même génération, coût réel chiffré, même devise, montant ≤ coût, rien après un état final, pas deux « inconnu » de suite. Déclencheurs d'ajout seul (UPDATE, DELETE, TRUNCATE refusés).
Vérifiée : base vide → 0009 ; base en 0006 remplie → 0009 (`migration.test.ts`) ; copie de la production simulée 0001 → 0009 le 14/12/2026 (empreinte identique, 2ᵉ exécution sans effet, production intacte, copie supprimée) ; `drizzle-kit generate` : aucune différence.

## Phase 4.6 (migration 0010)
- `character_voice_versions` (nouvelle) :
  - colonnes : `voice_id`, `character_id`, `version` (unique par voix), `adapter_id`, `model_id`, `voice_key`, `language` (BCP 47), `accent`, `params` (JSONB), `license` (JSONB, copie de la fiche de la voix), `sample_asset_version_id`, `based_on_version_id`, `status` (draft · validated · rejected), `note`, `validated_at` ;
  - clés étrangères composées : `(voice_id, character_id)` → `character_voices` ; `(based_on_version_id, voice_id)` → même voix ;
  - déclencheur `character_voice_versions_guard` : jamais de suppression ; validée ou rejetée = figée ; brouillon = seuls l'état, la note et l'échantillon changent ; TRUNCATE refusé.
- `character_voices.current_version_id` (NULL pour l'existant) :
  - clé étrangère composée `(current_version_id, id)` → version de la même voix ;
  - déclencheur `character_voices_guard` : version en service = version validée, jamais retirée ; anciens champs techniques figés dès qu'une version est validée.
- Index uniques `(id, character_id)` sur `character_voices` et `(id, voice_id)` sur les versions, créés **avant** les clés étrangères.

Vérifiée :
- base vide → 0010 ;
- base en 0003 remplie (avec une voix ancienne) → 0010 : colonnes d'origine identiques, voix toujours modifiable ;
- copie de la production simulée 0001 → 0010 le 14/12/2026 : empreinte identique, 2ᵉ exécution sans effet, production intacte, copie supprimée ;
- `drizzle-kit generate` : aucune différence.

## Phase 4.7 (migration 0011)
- Types : `art_style_family`, `shot_size`, `camera_movement`, `camera_height`, `shot_transition`, `shot_status`, `beat_kind`, `beat_timing`, `body_region`, `screen_position`, `lip_sync_mode`.
- `art_directions` (projet, nom, principale — unique par projet —, version en service) ; déclencheur : version en service = version validée, jamais retirée.
- `art_direction_versions` (famille de style, prompt de style, rendu, palette, lumière, langage de caméra, design personnages / décors, interdits, format) ; déclencheur : jamais supprimée, figée hors brouillon.
- `art_direction_references` (fichier de l'Asset Vault) ; modifiable seulement tant que la version est en brouillon.
- `shots` (scène + épisode en clé composée, caméra, durée 0,5–120 s, transition, moment, météo, statut, révision, bible figée) ; CHECK verrou ⇔ date + bible ; déclencheur : plan verrouillé figé, verrou sur version validée.
- `shot_characters` : `(scene_id, character_id)` → `scene_characters` ; tenue et expression du MÊME personnage (clés composées).
- `shot_beats` : personnage et cible → `shot_characters` du plan ; expression du personnage ; CHECK personnage obligatoire sauf pause / caméra, cible ≠ personnage, intensité 1–5, durée 0,1–60 s.
- `dialogue_lines` : `(beat_id, shot_id, character_id)` → `shot_beats` ; `(voice_version_id, character_id)` → `character_voice_versions` ; déclencheurs : temps de jeu « line », voix validée.
- `shot_revisions` : ajout seul (instantané JSON).
- Déclencheur commun : aucune modification des personnages, temps de jeu et répliques d'un plan verrouillé.
- Ajouts sur l'existant : `generation_requests.shot_id` (NULL ; `(shot_id, scene_id)` → `shots`) ; index unique `(id, character_id)` sur `character_voice_versions`.

Vérifiée : base vide → 0011 ; bases en 0003 et 0006 remplies → 0011 ; copie de la production simulée 0001 → 0011 le 14/12/2026 (empreinte identique, 2ᵉ exécution sans effet, production intacte, copie supprimée) ; `drizzle-kit generate` : aucune différence.

## Phase 4.8 (migration 0012)
- Nouveau type : `lipsync_job_status` (pending, preparing, running, completed, failed, canceled). Pistes et performances réutilisent les statuts existants (draft / validated / rejected).
- `dialogue_lines` + `audio_asset_version_id` (→ `asset_versions`), `rate` (0,5–2, défaut 1), `articulation` (0,3–1,5, défaut 1), `pause_before_ms` / `pause_after_ms` (0–5000, défaut 0), `sync_offset_ms` (−500–500, défaut 0), `emotion`, `continues_from_beat_id` ; index unique `(beat_id, character_id)` ; contrainte `dialogue_lines_perf`. Clé `(continues_from_beat_id, character_id)` → `dialogue_lines` (même personnage), `ON DELETE SET NULL (continues_from_beat_id)`.
- `lipsync_tracks` : réplique (`(beat_id, character_id)` → `dialogue_lines`, `ON DELETE SET NULL (beat_id)`), plan, personnage, version, voix et audio figés, durée + source, générateur, empreinte des entrées, données JSON, statut. Déclencheur : jamais supprimée, contenu jamais modifié, figée hors brouillon (seule exception : `beat_id` remis à NULL).
- `shot_performances` : plan, version, révision du plan, bible, directions, données, empreinte, note, statut. Déclencheur : figée hors brouillon, jamais supprimée.
- `lipsync_jobs` : propriétaire, plan, piste, moteur, entrées figées, clé d'idempotence (unique par compte), empreinte, statut, tentatives, bail, prochaine exécution, résultat inconnu + décision, annulation, coût (nature simulée / réelle), résultat. Déclencheur `lipsync_jobs_status_guard` : transitions autorisées seulement, historique écrit par la base.
- `lipsync_job_events` : ajout seul (acteur `drama.actor`).
- TRUNCATE refusé sur les 4 tables.

Vérifiée : base vide → 0012 ; base en 0011 remplie (plan, temps de jeu, réplique) → 0012 : données identiques, nouvelles colonnes à leurs valeurs neutres ; copie de la production simulée → 0012 (identique, 2ᵉ exécution sans effet) ; `drizzle-kit generate` : aucune différence.

## Phase 4.9 (migration 0013)
- Type `media_job_status` (pending, running, completed, failed, canceled).
- `media_jobs` : propriétaire, projet / scène / plan facultatifs, opération (CHECK liste fermée), spécification figée, versions d'entrée, clé d'idempotence (unique par compte), empreinte, statut, tentatives, bail, annulation, résultat (rapport de contrôle), version produite (→ `asset_versions`, seulement si terminée). Déclencheurs : transitions autorisées + historique ; tâche terminée ou annulée figée ; entrées immuables ; jamais supprimée ; TRUNCATE refusé.
- `media_job_events` : ajout seul.

Vérifiée : base vide → 0013 ; copie de la production simulée → 0013 (identique, rejeu sans effet) ; `drizzle-kit generate` : aucune différence.

## Phase 4.10 (migration 0014)
- Types : `production_status`, `production_task_status`, `production_result_status`.
- `productions` (compte, projet, scène, titre, statut, réglages figés après confirmation, avertissements du plan, dates de confirmation et de fin) ; transitions contrôlées, jamais supprimée, annulée = figée.
- `production_tasks` (clé unique par production, type — CHECK liste fermée —, plan, réplique, dépendances, statut, validation requise, « à refaire », tâche média liée) ; structure figée, historique des états.
- `production_results` (version, fichier ou données, origine — CHECK —, tâche média, statut candidat / actif / remplacé / rejeté) ; contenu immuable ; un seul actif par étape (index unique partiel).
- `production_events` : ajout seul. TRUNCATE refusé sur les 4 tables.

## Phase 4.11 (migration 0015)
- `coherence_profiles` : projet (unique), compte, version (≥ 1, +1 à chaque enregistrement), seuils, versions de référence (Asset Vault), contrôle automatique.
- `media_jobs_op` élargie : ajout de `analyze` (toutes les valeurs existantes restent valides).

## Phase 7 (migration 0016)
- `timelines` (compte, projet, production d'origine facultative, titre, révision ≥ 1, contenu JSON, archivage) ; jamais supprimée.
- `timeline_revisions` (révision unique par timeline, titre, contenu) : ajout seul.
- `timeline_exports` (révision, aperçu ou final, tâche média) : ajout seul.
- `media_jobs_op` élargie : `render_timeline`, `clean_audio`.

## Tables prévues (phases suivantes)
asset_tags, collections, collection_items, shot_assets, prompt_templates, generation_requests, generation_attempts, budgets, budget_overrides, production_jobs, production_tasks, task_dependencies, generation_results, timelines, timeline_clips, audio_tracks, exports, cost_records, media_workers, worker_permissions.

## Commandes
```bash
pnpm --filter @drama/database generate   # nouvelle migration après modification du schéma
pnpm --filter @drama/database build && node --env-file=.env packages/database/dist/migrate.js
```

## Phase 2b (migration 0017)
- `asset_tags` (fichier + tag, clé composée ; format du tag contrôlé par la base) : ajout seul.
- `collections` (propriétaire, nom, archivage) et `collection_items` (collection + fichier, clé composée) : ajout seul.
- Aucune table existante modifiée (vérifié sur copie isolée : tables d'origine identiques octet pour octet, rejeu sans effet).
