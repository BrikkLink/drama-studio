# PROJECT_STATUS

**Mis à jour :** 13/12/2026
**Phase actuelle :** 2c — World Builder + structure séquences/scènes ✅ terminée
**Prochaine étape :** mise en ligne Oracle (attend la VM, l'accès au dépôt et la destination de sauvegarde distante), puis phase 2b (Asset Vault : tags, collections, favoris, versions) ou phase 3 (Prompt Factory)

**Avancement estimé :** MVP ≈ 25 % · produit complet ≈ 12 % (la génération IA, la production et le montage ne sont pas commencés)

## Terminé (avec preuve)
| Fonctionnalité | Preuve |
|---|---|
| Compte, empreinte (passkeys), session d'1 an, code d'installation | `api.test.ts`, `mobile_flow.py` |
| Asset Vault : import vérifié, doublons, aperçu, recherche, archivage | `api.test.ts`, `mobile_flow.py` |
| Character Vault complet (identité, références versionnées, tenues, expressions, voix, cohérence, projets, épisodes) | `characters.test.ts` (35), `character_vault.py` |
| **World Builder** : décors, révisions, variantes jour/nuit + météo, angles, objets (fixes), références versionnées, palette et règles, projets | `world.test.ts`, `world_builder.py` |
| **Structure narrative** : séquences, scènes, ordre, décor + variante + angle, personnages, références épinglées | `world.test.ts`, `world_builder.py` |
| Réutilisation d'un décor dans plusieurs scènes, épisodes et projets | `world.test.ts` « réutilise… » |
| Protection des références validées (personnages ET décors, logique commune) | `characters.test.ts`, `world.test.ts` |
| Garanties PostgreSQL (clés composées, CHECK) prouvées par écriture SQL directe refusée | `world.test.ts` (6 cas) |
| Isolation entre comptes sur **toutes** les routes protégées (+ couverture automatique) | `isolation.test.ts` |
| PostgreSQL : pas de connexion par défaut, comptes dédiés, appliqué par `install.sh` | vérification manuelle des 4 accès croisés refusés |
| Sauvegarde base + médias, copie distante, restauration isolée vérifiée | `docs/RECOVERY.md` (procédure + résultats) |

## Migrations
| Fichier | Contenu |
|---|---|
| `0000_init` | comptes, sessions, projets, médias, journal |
| `0001_passkeys` | passkeys, défis WebAuthn |
| `0002_character_vault` | 11 tables (personnages, références, tenues, expressions, voix, saisons, épisodes, distribution) |
| `0003_world_builder_scenes` | 13 tables (décors, variantes, angles, objets, références de décor, liens projets/épisodes, séquences, scènes, personnages et références de scène) + clés composées ajoutées au Character Vault |

Vérifiées : base vide → 0003, et **mise à niveau d'une vraie sauvegarde en 0002 avec données** → 0003 (données conservées, intégrité OK).

## Tests (dernier passage : 13/12/2026)
- Backend : **96 / 96** — `api` 25 · `characters` 35 · `isolation` 9 (72 routes attaquées + 29 attaques par le corps) · `world` 27
- Navigateur (format téléphone + capture ordinateur) : `mobile_flow.py` ✅ · `character_vault.py` ✅ · `world_builder.py` ✅
- Sauvegarde / restauration : ✅ (voir RECOVERY.md)
- **Non testé** : vrai téléphone, vraie VM Oracle, minuteurs systemd, destination distante réelle

## Restant
- Déploiement : VM Oracle, ports 80/443, accès dépôt, destination de sauvegarde distante, mot de passe de sauvegarde à recopier
- Phase 2b : Asset Vault (tags, collections, favoris, nouvelles versions, métadonnées)
- Phase 3 : Prompt Factory, plans (shots), export JSON/PDF du storyboard
- Phases 4 à 8 : connecteurs IA (gratuits vérifiés en priorité), coûts, worker média FFmpeg, production, Final Cut, stabilisation

## Limites connues
- Bundle JS ~520 Ko : découpage par page à faire
- Épisodes : pas encore de modification du titre/synopsis
- Le réordonnancement se fait par boutons ↑/↓ (pas de glisser-déposer)

## Incidents de l'environnement de développement (résolus)
- `REASSIGN OWNED` a transféré par erreur la base de dev → rétablie, vérifiée, consigne dans DEVELOPMENT.md
- PostgreSQL s'arrête quand l'environnement de travail redémarre : relancé, récupération automatique sans perte
- Le script de pile de test n'arrêtait pas l'ancienne API → corrigé (arrêt par port) ; les 3 tests navigateur ont été rejoués sur la version actuelle

## Écarts au cahier des charges
- Drizzle ORM au lieu de Prisma · worker média cloud au lieu de l'agent Windows · interface mobile d'abord
