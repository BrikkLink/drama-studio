# Contrôle de cohérence (phase 4.11)

> Mesures **locales** (FFmpeg + calcul), **aucun modèle téléchargé**, aucun réseau. **Ce n'est pas une reconnaissance
> de visage** : l'identité d'un personnage reste validée à l'œil. Les indicateurs repèrent une dérive de style,
> de lumière ou de cadrage par rapport à la série.

## Ce qui est mesuré (méthode `hsv-hist-12x3x3 + luma/contraste/saturation + dHash-64`)
Chaque image est réduite à 64 × 64 (même traitement pour toutes) :
- **Palette** : histogramme HSV 12 teintes × 3 saturations × 3 valeurs (les gris à part), comparé par intersection (1 = identique).
- **Lumière** : luminosité moyenne, contraste (écart-type de la luminance), saturation moyenne.
- **Structure** : empreinte perceptuelle dHash 64 bits (distance de Hamming) — utile seulement pour des plans au même cadrage, seuil 0 par défaut.

Une vidéo est échantillonnée sur 5 instants répartis ; chaque instant est comparé à la référence la **plus proche** (une série a plusieurs décors et personnages) ; le score est la moyenne. Une dérive sur une partie seulement des images est signalée (« changement en cours de plan »).

## Jeu de référence et seuils par série
- `coherence_profiles` : une ligne par projet (série), 1 à 12 images ou vidéos de l'Asset Vault du compte, seuils palette / lumière / structure (défaut 55 % / 70 % / 0 %), contrôle automatique en production.
- Suggestions : références **validées** des personnages du projet et références de style de la bible en service.
- Chaque enregistrement crée une nouvelle version ; l'ancienne reste dans le journal d'activité.

## Où c'est utilisé
- Page projet, « Cohérence de la série » : profil, contrôle d'une vidéo à la demande.
- **Graphe de production** : chaque vidéo fournie est contrôlée automatiquement avant ta validation ; le verdict s'affiche sur l'étape. Il **informe** sans bloquer : la décision reste humaine.
- Opération fermée `analyze` du worker média (mêmes protections : aucun shell, limites, propriétaire vérifié).

## Limites
Pas d'identité faciale ; sensible au cadrage pour la structure ; une palette volontairement différente (scène de nuit) doit avoir ses propres références ou des seuils adaptés.
