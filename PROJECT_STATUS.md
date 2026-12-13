# PROJECT_STATUS

**Mis à jour :** 13/12/2026
**Phase actuelle :** 2a — Character Vault ✅ terminée
**Prochaine étape :** mise en ligne sur Oracle Cloud (attend la création de la VM par Kuros), puis phase 2b (fin de l'Asset Vault : tags, collections, favoris, versions multiples)

## Terminé (avec preuve)
| Fonctionnalité | Preuve |
|---|---|
| Monorepo, TypeScript strict | `tsc --noEmit` OK sur les 4 paquets |
| Compte : code d'installation, 1er compte, inscriptions fermées | `api.test.ts`, `mobile_flow.py` |
| Session d'1 an prolongée, déconnexion serveur | `api.test.ts` |
| Connexion par empreinte (passkeys) | `mobile_flow.py` (authentificateur WebAuthn virtuel) |
| Sécurité : CSRF, limitation de débit, journaux masqués | `api.test.ts` |
| Projets : créer, lister, archiver, page détaillée | `api.test.ts`, `characters.test.ts`, `character_vault.py` |
| Asset Vault : import vérifié, doublons, aperçu, recherche, filtre, archivage | `api.test.ts`, `mobile_flow.py` |
| **Character Vault** — créer, modifier (révisions), archiver, restaurer | `characters.test.ts` §1-2, `character_vault.py` |
| Identité et personnalité | idem |
| Portrait principal importé | §3-4, `character_vault.py` |
| Références face / profil / dos / corps entier, poses, proportions | §3-4 |
| Versions des références, validation, rejet, retour arrière, **409 sans confirmation** | bloc « Versions » |
| Aucune duplication de fichier (référence = pointeur vers asset_versions) | test « ne duplique aucun fichier » |
| Tenues (créer, modifier, archiver, images) | §5-6 |
| Expressions (créer, modifier, archiver, images) | §5-6 |
| Voix (principale unique, échantillon audio, consentement voix clonée) | §7 |
| Règles de cohérence (prompt d'identité, invariants, variantes, références prioritaires) | §8 |
| Personnage dans plusieurs projets | §9-10 |
| Personnage réutilisé dans plusieurs épisodes (saisons/épisodes minimaux) | §9-10, `character_vault.py` |
| Isolation entre comptes | tests « isole… » |

## Migrations
| Fichier | Contenu |
|---|---|
| `0000_init` | users, sessions, user_settings, projects, assets, asset_versions, activity_logs |
| `0001_passkeys` | passkeys, auth_challenges |
| `0002_character_vault` | characters, character_revisions, character_projects, character_outfits, character_expressions, character_references, character_reference_versions, character_voices, seasons, episodes, episode_characters |

Appliquées et vérifiées sur la base de test (`drama_studio_test`). La base de production simulée de l'environnement de développement est en 0001 ; la mise à jour automatique appliquera 0002 au déploiement.

## Tests (dernier passage : 13/12/2026)
- Backend : **60 / 60** (`api.test.ts` 25, `characters.test.ts` 35)
- Navigateur : `mobile_flow.py` ✅, `character_vault.py` ✅ (format téléphone + capture ordinateur)
- Non testé : vrai téléphone, vrai certificat public, timers systemd, sauvegarde, retour arrière automatique, téléchargement Node.js, pare-feu Oracle

## Restant
- **Déploiement** : créer la VM Oracle, ouvrir 80/443, accès au dépôt (jeton ou dépôt public)
- Phase 2b : Asset Vault (tags, collections, favoris, ajout de version, modification des métadonnées)
- Phase 2c : World Builder
- Phase 3 : Prompt Factory, Storyboard (séquences, scènes, plans), export JSON/PDF
- Phases 4 à 8 : connecteurs IA (gratuits vérifiés en priorité), worker média, production, Final Cut, stabilisation

## Erreurs connues / limites
- Le bundle JS du front fait ~500 Ko (avertissement Vite) : découpage par page à prévoir
- Les épisodes n'ont pas encore de modification (titre/synopsis) : création, archivage et distribution seulement
- Une image d'expression ou de tenue apparaît aussi dans la recherche de l'Asset Vault (normal : c'est le même fichier)

## Incident de l'environnement de développement (résolu)
- Le test d'installation a changé le mot de passe du rôle `drama` partagé → création d'un rôle `drama_test` dédié à `drama_studio_test`.
- Pendant cette réparation, `REASSIGN OWNED` a transféré par erreur la propriété de la base `drama_studio` → rétablie immédiatement (`ALTER DATABASE … OWNER TO drama`), tables et schémas vérifiés intacts. Consigne ajoutée dans DEVELOPMENT.md.

## Écarts au cahier des charges
- Drizzle ORM au lieu de Prisma (ARCHITECTURE.md)
- Agent local Windows remplacé par un worker média cloud (pas de PC)
- Interface mobile d'abord (navigation en bas), desktop conservé
