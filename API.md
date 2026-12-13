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
| PATCH 🔒 | `/references/:id` | `{label?, isPriority?}` |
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
