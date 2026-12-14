# Lip sync — architecture (phase 4.8)

> Tout est **simulé**. Aucun moteur réel n'est installé, appelé ni activable. Le lip sync de cette phase produit des **données** (piste labiale, rapport de synchronisation), jamais une vidéo.

## 1. Chaîne de données

```
Réplique (dialogue_lines)                 ← texte, voix figée, audio éventuel, rythme, articulation, pauses, décalage, émotion
   │  buildLipTrack()  (@drama/shared, déterministe)
   ▼
Piste labiale (lipsync_tracks)            ← phonèmes, syllabes, mots, visèmes, pauses, images clés de bouche
   │  validation = figée par la base
   ▼
Tâche de lip sync (lipsync_jobs)          ← entrées figées, idempotence, file 4.3
   │  LipSyncProvider (simulé aujourd'hui)
   ▼
Rapport de synchronisation (drama-sync-report/1)
```

## 2. Chaque réplique est liée à
| Élément | Où |
|---|---|
| Personnage | `dialogue_lines.character_id` (clé composée avec le temps de jeu et le plan) |
| Version de voix figée | `dialogue_lines.voice_version_id` (validée, même personnage — 4.7) |
| Plan | `dialogue_lines.shot_id` |
| Fichier audio éventuel | `dialogue_lines.audio_asset_version_id` (Asset Vault, type audio, même compte) |
| Durée | `measured_duration_ms` (mesurée depuis l'audio) **ou** estimation calculée |
| Données de synchro | `lipsync_tracks.data` (format `drama-lipsync/1`) |
| Statut de validation | `lipsync_tracks.status` : draft / validated / rejected |

## 3. Durées estimées ≠ durées mesurées
- **Mesurée** : durée de l'`asset_version` audio associée (lue à l'import). Refus si < 100 ms (`audio_unreadable`) ou > 120 s (`audio_too_long`).
- **Estimée** : 14 caractères / s ÷ rythme, plus pauses de ponctuation.
- La source est stockée partout (`duration_source`) et affichée en badge (« Durée mesurée » vert / « Durée estimée » ambre). Une durée estimée produit une info dans les contrôles.

## 4. Piste labiale (`drama-lipsync/1`)
- **Phonèmes** : règles du français (`drama-g2p-fr/1`) — eau, au, ou, oi, nasales, ch, gn, ph, qu, gu, -er/-ez, consonnes finales muettes, e muet. Approximatif, documenté comme tel.
- **Visèmes** : les 15 visèmes MPEG-4 / Meta (`sil PP FF TH DD kk CH SS nn RR aa E I O U`), chacun avec ouverture, arrondi, fermeture.
- **Horodatages** : mots, syllabes, phonèmes, visèmes en ms.
- **Pauses** : ponctuation (`,` 180 ms · `;` `:` 260 · `.` 350 · `!` `?` 300 · `…` 500).
- **Articulation** 0,3–1,5 : multiplie l'ouverture ; **rythme** 0,5–2 : compresse la durée.
- **Transitions** : 40 ms entre positions (images clés `mouth`, interpolées par `mouthAt`).
- **Avertissements** : langue non française (règles inadaptées), chiffres non convertis, ponctuation trop dense.

## 5. Synchronisation
- Tolérance **EBU R37** : son en avance ≤ 40 ms, en retard ≤ 60 ms (`SYNC_TOLERANCE_MS`). Au-delà : avertissement `sync_audio_early` / `sync_audio_late`.
- `sync_offset_ms` (−500 à +500) par réplique : décalage voulu, appliqué aux images clés de bouche dans la performance.
- Une piste dont les entrées ont changé (texte, rythme, articulation, langue, audio, durée mesurée) devient **obsolète** : elle ne peut plus être validée ni envoyée (`track_stale`), il faut la recalculer.

## 6. Interface `LipSyncProvider` (`packages/providers/src/lipsync.ts`)
- `manifest` : entrées (vidéo / image / audio / texte), sortie (`video` ou `sync_report`), **canaux réellement pilotables par paramètre** avec leur source, durée maximale, comportement si audio ≠ vidéo, asynchrone, idempotence, annulation, prix, **licence du code ET des poids séparées**, matériel (GPU, ARM64 / x86_64), hôtes réseau, faits confirmés et hypothèses.
- `submit` / `poll` / `cancel` ; erreurs classées (temporaire, définitive, inconnue).
- `assertLipSyncManifest` refuse un moteur réel sans source ou non commercial.
- Seul `simulated-lipsync` est enregistrable. `LIPSYNC_CANDIDATES` n'est qu'un catalogue d'étude, jamais branché.

## 7. Tâches (`lipsync_jobs`) — garanties du moteur 4.3
- États : `pending → preparing → running → completed`, plus `failed` et `canceled`. Transitions contrôlées par un déclencheur ; chaque transition est écrite dans `lipsync_job_events` (ajout seul) avec l'acteur.
- Même boucle que le travailleur de génération (`companions` de `GenerationEngine`) : baux `SKIP LOCKED`, reprise après redémarrage, délais progressifs.
- **Idempotence** par clé ; même clé + autre demande → 409 `idempotency_conflict`.
- **Résultat inconnu** : un moteur sans idempotence qui ne répond plus → `failed` + `outcome_unknown`, **aucun renvoi automatique** ; l'utilisateur tranche (non exécutée / exécutée / relancer avec risque de doublon accepté).
- Résultat illisible → `invalid_result`, jamais accepté.
- Entrées figées dans la tâche (piste, voix, audio, décalage, durée) ; empreinte de la demande.
- Refus : moteur indisponible, piste non validée ou obsolète, réplique non dite à l'image, durée au-delà de la limite du moteur, scénario de test sur un moteur réel.

## 8. Simulation
Scénarios du moteur simulé : `ok`, `slow`, `fail_retry` (échoue une fois puis réussit), `fail` (refus définitif), `lost` (réponse perdue → résultat inconnu), `garbage` (rapport illisible). Le rapport porte toujours « Données SIMULÉES : aucune vidéo produite, aucune mesure acoustique ».

## 9. Sécurité
Aucun processus externe lancé en 4.8 ; aucun réseau (garde réseau active sur toute la suite de tests et sur le serveur e2e) ; audio vérifié par l'Asset Vault (vrai format, taille) ; propriétaire contrôlé à chaque route (piste, réplique, audio, plan, tâche) ; aucun clonage vocal, aucune voix réelle traitée.
