# Rapport — Phase 4.9 : worker média

**Date :** 14/12/2026 · **Statut :** construite et testée (bloc 4.9 → 4.11 autorisé par Kuros). Aucun fournisseur appelé, aucun crédit, aucun déploiement.

## Relevé initial
`probeMedia` (lecture technique à l'import), circuit unique d'import de l'Asset Vault, stockage adressé par contenu, exécutant vocal isolé (4.6), boucle du travailleur (4.3), file 4.8. FFmpeg 6.1 disponible avec libx264, libx265, AAC, libass, `prlimit` présent.

## Construit
- `packages/shared/src/media-ops.ts` : schémas des 5 opérations, formats, contrôle technique pur, SRT.
- `packages/media-engine` : commandes FFmpeg fermées, exécution isolée, ffprobe, décodage complet.
- `apps/backend/src/lib/media-engine.ts` : file, reprise, contrôle avant import, transaction unique.
- `apps/backend/src/routes/media.ts` : 6 routes.
- `apps/web/src/pages/MediaPage.tsx` + lien depuis la Production Room ; `AssetPicker` accepte les vidéos.
- Migration 0013 (2 tables, ajouts seuls).

## Tests
- Backend **437 / 437** (dont `media` 22 avec le vrai FFmpeg : contrôle sain / format / corrompu / tronqué, découpe avec original intact au SHA-256 près, pose de réplique, réplique trop longue, assemblage 9:16, rendu 1080 × 1920 sous-titré avec tentative d'injection, H.265 + `mov_text`, liste fermée, types de média, isolation, idempotence, garde-fous SQL, panne puis reprise sans doublon, annulation, entrée archivée, délai dépassé puis relance, limite mémoire, taille plafonnée, aucun réseau).
- Isolation : toutes les nouvelles routes, attaques par l'URL et par le corps (fichier, réplique, plan, projet, scène d'un autre compte).
- Navigateur **14 / 14** dont `media.py` (dimensions réelles lues par le navigateur : 720 × 1280 et 1080 × 1920).
- Migration : base neuve et copie isolée de la production simulée (identique, rejeu sans effet, base d'origine intacte).

## Limites
Annulation d'un rendu effective à la fin du traitement ; clips vidéo uniquement ; police des sous-titres à installer sur la VM ; vitesse sur ARM à mesurer.

## Reste
4.10 graphe de production (enchaîner image clé → animation → voix → lip sync → pose des répliques → assemblage par plan et par scène), 4.11 contrôle de cohérence.
