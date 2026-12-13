# PROJECT_STATUS

**Phase actuelle :** 1 — Fondation ✅ terminée (13/12/2026)
**Prochaine étape :** mise en ligne sur Oracle Cloud, puis Phase 2 — Bibliothèque

## Terminé
- Monorepo, TypeScript, outillage
- Schéma BDD phase 1 + migration `0000_init`
- Authentification (1er compte = admin, inscriptions ensuite fermées)
- Projets (créer, lister, archiver)
- Stockage médias adressé par contenu + import sécurisé + prévisualisation
- Dashboard (chiffres réels ; indicateurs futurs affichés « Disponible en phase X »)
- Navigation 11 sections, design system, mobile-first

## Restant
- Déploiement : docker-compose de production, Caddy (HTTPS), sauvegardes Postgres quotidiennes, VM Oracle
- Phase 2 : Character Vault, World Builder, tags, collections, favoris, versions multiples
- Phases 3 à 8 (voir cahier des charges)

## Erreurs connues / limites
- Pas encore de domaine ni d'HTTPS (attend le déploiement)
- Pas de service worker : la PWA est installable mais ne fonctionne pas hors ligne
- Upload d'un seul fichier à la fois (séquentiel) : volontaire pour la stabilité sur mobile

## Tests effectués
- `apps/backend/test/api.test.ts` : 18/18 ✅ — santé, auth (mot de passe court, 1er compte, fermeture des inscriptions, mauvais mot de passe, CSRF, absence de secrets dans les logs), projets, import PNG/WAV/MP4/SVG, faux fichier refusé, limite de taille, doublon, intégrité SHA-256, persistance après redémarrage, archivage, déconnexion
- Test navigateur (Chromium, écran 412×915) : création de compte → projet → import de 5 fichiers (3 acceptés, 1 refusé, 1 doublon) → reconnexion depuis un nouveau navigateur : données retrouvées

## Écart au cahier des charges
- Drizzle ORM au lieu de Prisma (voir ARCHITECTURE.md)
- Agent local Windows remplacé par un worker média cloud (pas de PC)
