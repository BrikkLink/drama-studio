# API (phase 1)

Toutes les routes sont sous `/api`. JSON sauf import (multipart). Erreurs : `{ "error": code, "message": texte }`.
🔒 = session requise.

| Méthode | Route | Description |
|---|---|---|
| GET | `/health` | État du serveur et de la base |
| GET | `/auth/status` | `{ registrationOpen, hasUsers }` |
| POST | `/auth/register` | `{ email, password (≥12), displayName }` → 201 + cookie |
| POST | `/auth/login` | `{ email, password }` → cookie |
| POST | `/auth/logout` | Invalide la session |
| GET 🔒 | `/auth/me` | Utilisateur courant |
| GET 🔒 | `/dashboard` | Compteurs réels, derniers médias, activité |
| GET 🔒 | `/projects` | Projets actifs |
| POST 🔒 | `/projects` | `{ name, description? }` |
| POST 🔒 | `/projects/:id/archive` | Archivage |
| POST 🔒 | `/assets` | Multipart : `file` (+ `name`, `projectId` optionnels). 201 créé · 200 `duplicate: true` · 413 trop gros · 415 format refusé |
| GET 🔒 | `/assets?kind=&q=&projectId=` | Liste (200 max) |
| GET 🔒 | `/assets/:id` | Détail + versions |
| GET 🔒 | `/assets/:id/versions/:n/file` | Fichier (prévisualisation) |
| POST 🔒 | `/assets/:id/archive` | Archivage (le fichier est conservé) |
