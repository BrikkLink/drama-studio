# Rapport — Phase 4.10 : graphe de production

**Date :** 15/12/2026 · **Statut :** construite et testée (bloc 4.9 → 4.11 autorisé). Aucun fournisseur, aucun crédit, aucun déploiement.

## Construit
- `packages/shared/src/production.ts` : réglages, libellés.
- `apps/backend/src/lib/production.ts` : calcul du plan, moteur (boucle propre démarrée avec le travailleur), résultats actifs / remplacés, invalidation des seules étapes dépendantes, suivi de l'audio et des pistes labiales.
- `apps/backend/src/routes/productions.ts` : 13 routes (plan, création, confirmation, pause, reprise, annulation, fournir, valider, rejeter, refaire).
- `createMediaJob` partagé entre la route du worker média et le graphe.
- `apps/web/src/pages/ScenePage.tsx` + lien depuis l'épisode.
- Migration 0014 : 4 tables, 3 types, déclencheurs (ajouts seuls).

## Tests
- Backend **451 / 451** (dont `production` 14 : plan, confirmation obligatoire, dépendances, types de fichiers, validations, lip sync 4.8, pose des voix, assemblage, rendu 1080 × 1920 sous-titré, production terminée, refaire un seul plan, audio changé suivi, échec isolé et relance, rejet, pause, garde-fous SQL, isolation, aucun réseau).
- Navigateur : `production.py` (téléphone + PC) ; batterie complète relancée avant commit.
- Migration : base neuve, bases remplies, copie isolée de la production simulée (identique, rejeu sans effet).

## Comportements à connaître
- Les productions terminées restent surveillées (audio ou piste modifiés → réouverture).
- Une seule production ouverte par scène.
- La vidéo de chaque plan est fournie : aucune génération automatique avant le jalon réel.

## Reste
4.11 contrôle de cohérence ; génération automatique (jalon réel) ; montage fin (timeline) en phase 7.
