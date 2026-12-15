# Final Cut et Sound Lab (phase 7)

> Montage et son **réels**, rendus par FFmpeg en local (opérations fermées du worker média). Aucun fournisseur, aucun coût. Les fichiers d'origine ne sont jamais modifiés.

## Timeline
- **Piste vidéo** ordonnée : clips de l'Asset Vault, découpe (début / fin), volume, son coupé, **transition** vers le clip : coupe franche, fondu enchaîné, fondu au noir (0 à 3 s ; une transition plus longue qu'un des clips est ramenée à une coupe et signalée).
- **Pistes audio** : dialogues, musique, bruitages, ambiance ; chaque clip est placé dans le temps, découpé, avec volume et fondus d'entrée / sortie.
- **Sous-titres** : incrustés ou en piste séparée (`mov_text`).
- **Musique baissée sous les dialogues** (compression déclenchée par la voix, `sidechaincompress`) — vérifiée par mesure du niveau de la musique dans les tests.
- **Normalisation** EBU R128 ; format 9:16 / 16:9 / 1:1, 720p / 1080p / 4K, 24 / 25 / 30 i/s, H.264 / H.265.
- **Contrôle de la durée** : placement calculé en direct (`layoutTimeline`, même fonction côté serveur), problèmes signalés (clip trop court, son qui dépasse, fondus trop longs).
- **Révisions** : chaque enregistrement est conservé (ajout seul) ; enregistrer avec une révision dépassée → 409 (autre onglet) ; restaurer = nouvelle révision.
- **Aperçu rapide** 720p (x264 ultrafast) et **export final** ; chaque résultat passe le contrôle technique avant d'entrer dans l'Asset Vault ; téléchargement direct.
- **Depuis une production** : « Ouvrir dans Final Cut » crée une timeline avec un clip par plan validé et les sous-titres des dialogues.

## Sound Lab
- Bibliothèque sonore rangée par **catégorie** (musique, ambiances, bruitages, dialogues, à ranger), écoute, favoris.
- **Nettoyage** (`clean_audio`) : réduction du bruit (`afftdn`), coupe des graves, silences du début / de la fin, volume normalisé → nouveau fichier WAV 48 kHz.
- Voix des personnages : dans leur fiche (versions figées, aucune voix clonée).

## Données
`timelines` (contenu JSON validé, révision), `timeline_revisions` (ajout seul), `timeline_exports` (ajout seul) — migration 0016 ; opérations `render_timeline` et `clean_audio` ajoutées à la liste fermée.

## Limites
Pas de glisser-déposer sur la timeline (saisie des temps et boutons ↑ ↓) ; pas de prévisualisation image par image (l'aperçu est un vrai rendu 720p) ; une seule piste vidéo.
