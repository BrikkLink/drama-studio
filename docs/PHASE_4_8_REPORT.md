# Rapport — Phase 4.8 : Lip Sync & Character Performance

**Date :** 14/12/2026 · **Statut :** construite et testée, en attente de validation. **La 4.9 n'est pas commencée.**
**Aucun** appel à un fournisseur réel, téléchargement de modèle, achat de crédits, déploiement ni changement sur la production. Le budget de 15 € reste réservé.

## 1. Relevé initial
Relu avant toute modification : moteur 4.3 (file, baux, idempotence, résultat inconnu, `drama_append_only`), voix figées 4.6, plans / temps de jeu / répliques / verrouillage 4.7 (`staging.ts`, `shots.ts`, migration 0011), isolation, Asset Vault (durée mesurée des audios). La 4.8 s'appuie dessus sans en modifier les garanties.

## 2. Architecture construite
- **Calculs partagés** (`@drama/shared`) : `lipsync.ts` (phonèmes français, 15 visèmes, syllabes, pauses, bouche, tolérance EBU R37) et `performance.ts` (performance visage / corps / interprétation, contrôles, aperçu).
- **Fournisseurs** (`@drama/providers/lipsync.ts`) : interface `LipSyncProvider`, manifeste détaillé, moteur simulé à 6 scénarios, catalogue `LIPSYNC_CANDIDATES` non activable.
- **Moteur** (`apps/backend/src/lib/lipsync-engine.ts`) : file `lipsync_jobs` avec les garanties 4.3, exécutée dans la boucle du travailleur existant.
- **Routes** (`apps/backend/src/routes/performance.ts`) + extension des répliques (`routes/shots.ts`).
- **Interface** : `apps/web/src/pages/PerformancePage.tsx`, lien « Performance » sur chaque plan.

Détails : `docs/LIP_SYNC.md`, `docs/CHARACTER_PERFORMANCE.md`.

## 3. Migration 0012 (ajouts seuls)
4 tables (`lipsync_tracks`, `shot_performances`, `lipsync_jobs`, `lipsync_job_events`), 1 type, 8 colonnes sur `dialogue_lines` avec valeurs neutres, déclencheurs de protection. Voir `DATABASE.md`.

Vérifiée :
- base neuve → 0012 ;
- bases remplies en 0003, 0006 et **0011** (plan, temps de jeu, réplique) → 0012 : données d'origine identiques (md5), nouvelles colonnes à leurs valeurs neutres, nouvelles contraintes actives ;
- **copie isolée** de la production simulée → 0012 : 9 tables d'origine identiques octet pour octet, 2ᵉ exécution sans effet, base d'origine intacte, copie supprimée ;
- `drizzle-kit generate` : aucune différence.

## 4. Routes
Voir `API.md` (section 4.8) : vue d'ensemble d'un plan, moteurs, pistes (calcul, validation, rejet), performances (création, directions, verrouillage, rejet), tâches (création idempotente, liste, détail, annulation, résultat inconnu).

## 5. Interface (S26 + Chrome PC)
Contrôles · aperçu schématique (visages, lecture, curseur — « schéma, pas une animation ») · timeline par personnage (parole, écoute, regard, gestes, visage, fin du plan) · répliques (estimée / mesurée, décalage, voix, audio, interruption, continuation) · réglages (rythme, articulation, pauses, décalage, émotion, audio) · visèmes et courbe d'ouverture · directions de jeu · versions verrouillables · tâches simulées · moteurs étudiés. Grandes zones tactiles, thème sombre.

## 6. Tests
| Suite | Résultat |
|---|---|
| Backend complet | **415 / 415** (dont `lipsync` 31, `isolation` 10, `migration` 6) |
| Navigateur | **13 / 13** dont `performance.py` (téléphone + PC) |

`lipsync.test.ts` couvre : phonèmes / visèmes / pauses, estimé vs mesuré, audio invalide ou trop long, continuation, dialogues multiples, interruption, réaction silencieuse, hors champ, voix off, personnage invisible qui parle, audio plus long que le plan, décalage hors tolérance, pistes obsolètes et figées, performances verrouillées, versions de voix et références inchangées, transitions SQL interdites, erreurs simulées, résultat inconnu, reprise après panne à 3 moments, annulation, idempotence, **aucun appel réseau**.
`isolation.test.ts` : toutes les nouvelles routes, attaques par l'URL et par le corps (piste, plan, audio, continuation, direction d'un autre compte).
`performance.py` : parcours complet avec import d'un vrai WAV et vérification qu'aucune requête ne sort du serveur local.

## 7. Commits
Voir l'historique Git : commit « Phase 4.8 — lip sync et performance de personnage (simulé) » sur `main`.

## 8. Fonctionnalités simulées
Moteur de lip sync (rapport de données), aperçu de performance (schéma). Aucune vidéo, aucune voix générée, aucune mesure acoustique.

## 9. Licences étudiées et moteurs envisagés
Voir `docs/LIP_SYNC_PROVIDERS.md`. Candidats : sync., PixVerse, Kling (services) ; LatentSync, MuseTalk, LivePortrait (GPU loué). **Wav2Lip exclu.** Recommandation pour le premier plan réel : un service, sans installation, un locuteur par audio, voix figée, jamais de clonage.

## 10. Limites
- Phonèmes par règles (français approximatif, chiffres non convertis) ; pas d'alignement forcé sur l'audio réel.
- Durée mesurée = durée du fichier ; pas de détection des silences dans l'audio.
- Aperçu schématique uniquement.
- Contrôles de cohérence basés sur les données (pas d'analyse d'image).
- Licence des poids MuseTalk contradictoire ; conditions des services à lire avant activation.

## 11. Changements de comportement (signalés)
Boucle du travailleur avec la file de lip sync · minutage tenant compte du rythme et des pauses (identique sans réglage) · nouveaux 409 lisibles · contrôles d'audio et de continuation sur les répliques · interruptions selon l'ordre réel des débuts de parole · liste des tâches filtrée par plan → 404 pour un plan étranger · option `E2E_FAST_RETRY` du banc e2e.

## 12. Reste à développer
- Activation d'un vrai moteur de lip sync (sur autorisation, budget ≤ 15 €) : adaptateur, faux serveur, puis essai réel.
- Alignement phonétique sur l'audio réel ; autres langues.
- Rendu d'animation réel (4.9+), assemblage FFmpeg, contrôle visuel de cohérence.
