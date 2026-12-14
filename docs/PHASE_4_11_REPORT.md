# Rapport — Phase 4.11 : contrôle de cohérence

**Date :** 15/12/2026 · **Statut :** construite et testée (fin du bloc 4.9 → 4.11). Aucun modèle téléchargé, aucun fournisseur, aucun crédit, aucun déploiement.

## Construit
- `packages/shared/src/coherence.ts` : mesures pures (palette HSV, lumière, dHash), comparaison au jeu de référence, verdict, avertissement « pas une reconnaissance de visage ».
- Opération fermée `analyze` (`media-ops.ts`) ; `rgbFrame` dans `@drama/media-engine` ; branche d'analyse dans le worker média.
- `apps/backend/src/routes/coherence.ts` : profil par série (lecture, enregistrement versionné, suggestions), contrôle d'un fichier, historique.
- Graphe de production : contrôle automatique de chaque vidéo fournie avant validation.
- Interface : `CoherencePanel` (page projet), verdict sur les étapes « vidéo » de la production ; `api.put`.
- Migration 0015 : table `coherence_profiles` ; contrainte `media_jobs_op` **élargie** (ajout de `analyze`, aucune donnée touchée).

## Tests
- Backend **458 / 458** (dont `coherence` 7 : mesures pures, profil refusé pour audio / fichier ou projet d'un autre compte, vidéo conforme, vidéo sombre en dérive, versions du profil et journal, historique, isolation, contrôle automatique en production, aucun réseau).
- Navigateur : `coherence.py` (téléphone + PC) ; batterie complète.
- Migration : base neuve et copie isolée de la production simulée.

## Limites
Pas d'identité faciale (assumé, affiché) ; la structure n'a de sens qu'à cadrage égal ; références à adapter pour des ambiances volontairement différentes.
