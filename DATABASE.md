# Base de données

PostgreSQL 16 · Drizzle ORM · identifiants UUID · horodatages `timestamptz`.
Schéma : `packages/database/src/schema.ts`. Migrations SQL : `packages/database/migrations/`.

## Tables (phase 1)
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

## Tables prévues (phases suivantes)
seasons, episodes, sequences, scenes, shots, characters, character_projects, character_outfits, character_expressions, character_voices, character_references, environments, environment_variants, asset_tags, collections, collection_items, shot_characters, shot_assets, prompts, prompt_versions, providers, provider_models, production_jobs, production_tasks, task_dependencies, generation_results, timelines, timeline_clips, audio_tracks, exports, cost_records, media_workers, worker_permissions.

## Commandes
```bash
pnpm --filter @drama/database generate   # nouvelle migration après modification du schéma
pnpm --filter @drama/database build && node --env-file=.env packages/database/dist/migrate.js
```
