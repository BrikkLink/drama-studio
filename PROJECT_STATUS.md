# PROJECT_STATUS

**Mis à jour :** 13/12/2026
**Phase actuelle :** 4.4 — adaptateurs d'images Cloudflare + Hugging Face ✅ (testés contre faux serveurs, désactivés) — **en attente de validation avant la 4.5**
**Prochaine étape :** 4.5 PixVerse (vidéo) après validation ; les vraies générations des critères 12 et 13 attendent la VM, tes comptes et ton accord explicite

**Avancement estimé :** MVP ≈ 48 % · produit complet ≈ 24 % (2 adaptateurs d'images prêts mais jamais exécutés pour de vrai ; vidéo, voix, production d'épisode et montage à venir)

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
| **Provider Hub** : clés API chiffrées AES-256-GCM, jamais renvoyées / journalisées / sauvegardées en clair, remplacement, révocation, vérification, blocage par fournisseur | `providers.test.ts` (30), `providers.py` |
| Trousseau versionné : rotation sans perte, mauvaise clé détectée, clé perdue → seules les clés API à ressaisir | `providers.test.ts` « rotation et récupération », `docs/RECOVERY.md` |
| Migration 0004 sur base remplie sans perte (md5 de chaque table identique) | `migration.test.ts` (4) + copie de la prod simulée 0001 → 0004 |
| Vérifications 4.1 : copie externe du trousseau, rotation interrompue puis reprise, droits root:drama 640, fuites (en-têtes, 500, Caddy, PostgreSQL) | `leaks.test.ts` (7), `tests/system/*`, `docs/RECOVERY.md` |
| **Prompt Factory** : modèles versionnés, variables dynamiques, injection des fiches et des références validées, compatibilité modèles, aperçu, rendu final | `prompts.test.ts` (25), `prompt_factory.py` |
| **Moteur de génération** : file à états explicites, historique écrit par la base, baux, idempotence, reprise sans doublon, erreurs temporaires/définitives, tâches bloquées, annulation, relance | `generations.test.ts` (43) |
| Reprise après **vrai** redémarrage du backend (SIGKILL pendant une tâche, pendant l'envoi ; SIGTERM ; 8 tâches et 2 arrêts) : 1 exécution, 1 résultat, 1 coût | `restart.test.ts` (4) |
| Budgets compte / projet / épisode, réel ≠ simulé, blocage, dépassement confirmé, 10 lancements simultanés | `generations.test.ts` |
| Production Room + coûts et budgets, même application téléphone et Chrome PC | `generations.py` |
| **Adaptateurs Cloudflare + Hugging Face** : contrat HTTP conforme à la doc, 17 cas d'erreur classés, capacités/limites déclarées — contre faux serveurs | `real-providers.test.ts` |
| « Résultat inconnu » sans renvoi automatique + résolution contrôlée (3 décisions) | `real-providers.test.ts`, `real_providers.py` |
| Un seul circuit Asset Vault ; fiches et versions validées jamais modifiées par une génération | `real-providers.test.ts` |
| Travailleur séparé du backend (kill -9, reprise, arrêt propre) | `restart.test.ts` |
| Garde réseau des tests (sockets, DNS, UDP, proxy) | `real-providers.test.ts` |

## Migrations
| Fichier | Contenu |
|---|---|
| `0000_init` | comptes, sessions, projets, médias, journal |
| `0001_passkeys` | passkeys, défis WebAuthn |
| `0002_character_vault` | 11 tables (personnages, références, tenues, expressions, voix, saisons, épisodes, distribution) |
| `0003_world_builder_scenes` | 13 tables (décors, variantes, angles, objets, références de décor, liens projets/épisodes, séquences, scènes, personnages et références de scène) + clés composées ajoutées au Character Vault |
| `0004_providers_hub` | 3 tables (comptes fournisseurs, clés chiffrées, catalogue) — ajouts uniquement |
| `0005_prompt_factory` | 2 tables (modèles de prompts, versions) — ajouts uniquement |
| `0006_generation_engine` | 7 tables (demandes, tentatives, historique, résultats, coûts, budgets, dépassements) + déclencheurs — ajouts uniquement |
| `0007_generation_unknown_outcome` | résultat inconnu, nature des coûts imposée, devises, montants à 10 décimales — sans perte |

Vérifiées : base vide → 0007 ; base en 0006 remplie → 0007 (test) ; copie de la production simulée 0001 → 0007 le 14/12/2026 (données identiques, 2ᵉ exécution sans effet, production intacte, copie supprimée).

## Tests (dernier passage : 13/12/2026)
- Backend : **263 / 263** — `api` 25 · `characters` 35 · `isolation` 10 (93 routes attaquées + 51 attaques par le corps) · `world` 27 · `providers` 30 · `leaks` 7 · `migration` 5 · `prompts` 25 · `generations` 43 · `restart` 5 · `real-providers` 51
- Navigateur (format téléphone) : `mobile_flow.py` ✅ · `character_vault.py` ✅ · `world_builder.py` ✅ · `providers.py` ✅ · `prompt_factory.py` ✅ · `generations.py` ✅ · `real_providers.py` ✅ (téléphone + PC) — `prompt_factory.py` : 1 échec intermittent sur 7 passages, non reproduit, à analyser
- Sauvegarde / restauration : ✅ (voir RECOVERY.md)
- **Non testé** : vrai téléphone, vraie VM Oracle, minuteurs systemd, destination distante réelle, `drama-credentials` dans son emballage systemd/sudo (testé en direct)
- **Aucune génération réelle, aucun appel à un fournisseur, aucun crédit consommé, aucun déploiement** en phases 4.1 à 4.4 (les vrais adaptateurs n'ont parlé qu'à des faux serveurs locaux)

## Restant
- Déploiement : VM Oracle, ports 80/443, accès dépôt, destination de sauvegarde distante, mot de passe de sauvegarde à recopier
- Phase 2b : Asset Vault (tags, collections, favoris, nouvelles versions, métadonnées)
- Phase 3 : Prompt Factory, plans (shots), export JSON/PDF du storyboard
- 4.4 : vraies générations Cloudflare / Hugging Face (critères 12, 13) à faire sur la VM avec ton accord · 4.5–4.6 vrais adaptateurs (Cloudflare, PixVerse, Piper) · 4.7 coûts
- Phases 5 à 8 : worker média FFmpeg, production, Final Cut, stabilisation
- Avant mise en ligne : les 4 correctifs listés dans le dossier de préproduction (clés B2 dans backup.env, accès aux métadonnées Oracle, état « dernière sauvegarde », restauration de contrôle mensuelle)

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
- Moteur : `quota_exhausted` traité comme définitif ; période mensuelle des budgets en UTC ; une seule devise (EUR) ; le travailleur tourne dans le processus du backend (pas de service séparé)
- Un fournisseur réel sans idempotence ne pourra pas être repris après une réponse perdue : la tentative échoue en « résultat inconnu » (choix volontaire contre la double facturation)
- Vrais adaptateurs : jamais exécutés contre les vrais services ; taille de sortie Cloudflare (1024²) supposée pour l'estimation ; adresse exacte du routeur Hugging Face à reconfirmer ; comptes Hugging Face gratuits sans crédit inclus
- Budgets : une seule devise par budget, pas de conversion ; un budget par portée/période/nature (pas un par devise)
- Résolution « exécutée » ou « relancer » : le coût retenu est l'estimation publiée (le fournisseur ne renvoie pas le coût réel)
