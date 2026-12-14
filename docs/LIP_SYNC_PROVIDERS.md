# Moteurs de lip sync étudiés (phase 4.8)

> **Rien n'est installé, téléchargé ni appelé.** Étude sur documentation publique (consultée le 14/12/2026). Aucun moteur n'est activable : `LIPSYNC_CANDIDATES` est un catalogue, pas un registre. La licence du **code** ne vaut jamais licence des **poids**, ni des voix.

## Synthèse
| Moteur | Type | Code | Poids | Commercial | GPU | ARM64 / x86_64 | Statut |
|---|---|---|---|---|---|---|---|
| sync. lipsync-2 / 2-pro | service | propriétaire | propriétaire | sous conditions du service | aucun (API) | API | candidat |
| PixVerse lip sync | service | propriétaire | propriétaire | sous conditions ; voix personnalisées **interdites** (clonage) | aucun | API | candidat |
| Kling lip sync | service | propriétaire | propriétaire | sous conditions Kuaishou | aucun | API | candidat |
| LatentSync 1.5 / 1.6 | auto-hébergé | Apache-2.0 | OpenRAIL++ | sous restrictions d'usage | ≥ 8 Go (1.5) / ≥ 18 Go (1.6) | x86_64 ; ARM64 non documenté | candidat |
| MuseTalk 1.5 | auto-hébergé | MIT | contradiction (fiche « tout usage » vs étiquette creativeml-openrail-m) | **à trancher** | ≈ 4–6 Go (source non officielle) | x86_64 | candidat |
| LivePortrait | auto-hébergé | MIT | MIT | seulement **sans InsightFace** (non commercial) | recommandé | x86_64 | candidat (jeu facial, pas lip sync) |
| Wav2Lip | auto-hébergé | aucune licence | recherche (LRS2) | **non** | — | — | **exclu** |

## Détail

### sync. (lipsync-2, lipsync-2-pro, sync-3)
- Entrées : vidéo + audio → vidéo ; seule la bouche est retouchée. La vidéo d'entrée doit déjà montrer un mouvement de parole pour un bon résultat.
- Durée audio ≠ vidéo : modes `cut_off`, `loop`, `bounce`, `silence`, `remap`. Réglage « temperature » 0–1 (expressivité). Un audio = un locuteur (API « segments » pour plusieurs).
- Accès API à 2-pro réservé à l'offre Scale (d'après Replicate). Prix : non retenu (variable selon revendeur) → aucun prix inventé.
- Qualité attendue : la meilleure des services étudiés pour du doublage ; maintenance : service actif.
- Sources : https://sync.so/docs/models/lipsync · https://sync.so/docs/compatibility-and-tips/improving-lip-sync-quality · https://replicate.com/sync/lipsync-2-pro/api · https://fal.ai/models/fal-ai/sync-lipsync/v2/api

### PixVerse lip sync
- Même compte que la vidéo 4.5 ; vidéo + audio ou texte. Les « voix personnalisées » à partir d'un échantillon sont du **clonage vocal : interdit** dans le studio. Pas d'idempotence ni d'annulation documentées.
- Source : https://docs.platform.pixverse.ai

### Kling lip sync
- Vidéo de 2 à 10 s + audio ou texte ; prix lu en 4.7 : 0,07 $ / 5 s (à revérifier avant usage).
- Source : https://app.klingai.com/global/dev/document-api

### LatentSync (ByteDance)
- Diffusion latente audio-conditionnée ; qualité élevée ; dépôt actif.
- Code Apache-2.0, poids OpenRAIL++ (restrictions d'usage à respecter). Certaines redistributions embarquent des modèles **InsightFace non commerciaux** : à exclure.
- VRAM : ≥ 8 Go (1.5), ≥ 18 Go (1.6). Pas de GPU sur Oracle Ampere → GPU loué obligatoire ; ARM64 non documenté.
- Source : https://github.com/bytedance/LatentSync

### MuseTalk (Tencent Music)
- Temps réel sur GPU ; code MIT. La fiche annonce des modèles utilisables « même commercialement », mais le dépôt Hugging Face est étiqueté creativeml-openrail-m : **contradiction à trancher par écrit avant tout usage**.
- Dépendances à licences propres : whisper, sd-vae, dwpose, S3FD. Données de test : recherche non commerciale.
- Sources : https://github.com/TMElyralab/MuseTalk · https://huggingface.co/TMElyralab/MuseTalk

### LivePortrait (Kuaishou)
- Transfert d'expressions et de mouvements de tête depuis une vidéo de référence : utile pour le **jeu facial**, pas pour le lip sync piloté par l'audio.
- Code et poids MIT, mais le détecteur InsightFace par défaut est non commercial : seulement avec un détecteur remplacé (ex. MediaPipe).
- Sources : https://github.com/KwaiVGI/LivePortrait · https://huggingface.co/spaces/jbilcke-hf/FacePoke/blob/main/LICENSE

### Wav2Lip — EXCLU
- Aucun fichier de licence ; README : usage commercial strictement interdit (poids entraînés sur LRS2). Ne sera pas intégré sans autorisation écrite des ayants droit.
- Source : https://github.com/Rudrabha/Wav2Lip

## Recommandation pour le premier plan réel (budget ≤ 15 €, sur autorisation)
1. Un **service** (sync. ou Kling) : rien à installer, compatible avec notre serveur ARM sans GPU, coût à l'usage.
2. Auto-hébergé plus tard seulement avec GPU loué et licence des poids vérifiée par écrit (LatentSync en tête).
3. Dans tous les cas : un seul locuteur par audio, voix issue de nos versions figées, **jamais** de clonage.

## Ce qui reste à vérifier avant activation
Conditions d'utilisation complètes de chaque service ; prix réels ; idempotence et annulation réelles ; hôtes de téléchargement ; formats et durées maximales exacts ; retour d'erreur en cas de refus de contenu.
