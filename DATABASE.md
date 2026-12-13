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

## Tables prévues (phases suivantes)
shots, asset_tags, collections, collection_items, shot_characters, shot_assets, prompts, prompt_versions, providers, provider_models, production_jobs, production_tasks, task_dependencies, generation_results, timelines, timeline_clips, audio_tracks, exports, cost_records, media_workers, worker_permissions.

## Commandes
```bash
pnpm --filter @drama/database generate   # nouvelle migration après modification du schéma
pnpm --filter @drama/database build && node --env-file=.env packages/database/dist/migrate.js
```
