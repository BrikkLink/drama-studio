# Character Performance (phase 4.8)

> La performance est un **plan de jeu structuré**, calculé à partir du plan, des pistes labiales et des directions de jeu. L'aperçu est un **schéma**, pas une animation : c'est écrit sur l'écran.

## 1. Canaux
| Famille | Canaux |
|---|---|
| Visage | bouche, sourcils, yeux, clignements, regard, expression, micro-expression |
| Corps | geste, tête, posture, orientation, déplacement |
| Interprétation | intention, émotion, intensité, rythme, pause, réaction |

Chaque élément (`PerformanceItem`) a un début, une fin, un libellé, une **source** (temps de jeu, réplique, piste labiale, direction, automatique) et une **nature** :
- `parametric` : une valeur exploitable par un moteur (ouverture de bouche, clignement, regard vers une cible, durée de pause) ;
- `artistic` : une instruction en clair (intention, émotion, posture, geste décrit) qu'aucun moteur ne garantit.

Les moteurs candidats déclarent dans leur manifeste quels canaux ils pilotent **réellement** par paramètre, avec la source. Le reste reste une instruction : on n'invente pas de capacité.

## 2. Calcul (`buildPerformance`, déterministe)
- **Horaires des répliques** : début du temps de jeu + pause avant ; durée mesurée sinon piste sinon estimation ; pause après ; décalage son/image.
- **Interruptions** : si deux personnages parlent en même temps, celui qui commence **plus tard** coupe l'autre.
- **Bouche** : depuis la piste labiale, seulement si le personnage est à l'image et la réplique « à l'image ».
- **Regard** : temps de jeu « regard » ; sinon, en écoute, vers celui qui parle ; sinon le regard par défaut choisi.
- **Clignements** : 15 / min par défaut (choix artistique), réglable 0–40, pseudo-aléatoires mais reproductibles ; aucun hors champ.
- **Tête, orientation, réactions, gestes, déplacements, expressions** : depuis les temps de jeu 4.7, orientés vers le partenaire.
- **Directions de jeu** par personnage : posture, style de tête, regard par défaut, clignements, micro-expressions (≤ 20) ; notes.

## 3. Contrôles (« issues »)
| Niveau | Code | Cas |
|---|---|---|
| Bloquant | `speaker_not_visible` | réplique « à l'image » d'un personnage hors champ |
| Bloquant | `audio_longer_than_shot` | audio plus long que le plan |
| Attention | `line_overflows_shot` | réplique qui dépasse la fin du plan |
| Attention | `sync_audio_early` / `sync_audio_late` | décalage hors tolérance EBU R37 |
| Attention | `track_missing` / `track_stale` | piste absente ou obsolète |
| Attention | `identity_not_locked` | aucune référence d'identité validée → risque de dérive |
| Attention | `expression_unreferenced` | expression sans référence validée |
| Attention | `deformation_risk` | intensité ≥ 4 en gros plan, rappel des « éléments à ne jamais changer » |
| Attention | `mouth_too_small`, `profile_risk`, `articulation_vs_style` | plan trop large, profil, articulation incompatible avec le style |
| Info | `duration_estimated`, `off_screen_voice`, `voice_over`, `silent_reaction`, interruption | situations normales signalées |

## 4. Cohérence des personnages
La performance **lit** les données approuvées (références d'identité validées, expressions, « à ne jamais changer », bible du plan) et **n'écrit jamais** dans un personnage, une référence, une voix ou une bible. Une performance ne contient aucune image : elle ne peut pas remplacer l'identité visuelle.

## 5. Versions et verrouillage
- `shot_performances` : versions numérotées ; brouillon modifiable (directions → recalcul) ; **validée = verrouillée** par la base.
- Refus de verrouiller : plan modifié depuis le calcul (`performance_stale`), erreur bloquante (`performance_has_errors`), réplique à l'image sans piste validée et à jour (`tracks_not_validated`).
- Une nouvelle version reste toujours possible ; l'ancienne n'est jamais modifiée.

## 6. Éditeur (`/shots/:id/performance`)
Téléphone d'abord, lisible sur Chrome PC : contrôles, aperçu schématique (visages, lecture, curseur), timeline par personnage (parole, écoute, regard, gestes, visage, fin du plan), répliques (badges estimée / mesurée, décalage, voix, audio, interruption, suite d'un plan précédent), réglages par réplique (rythme, articulation, pauses, décalage, émotion, audio), visèmes et courbe d'ouverture, directions, versions, tâches simulées, moteurs étudiés.

## 7. Situations simulées couvertes
Plusieurs personnages · répliques successives · interruption · réaction silencieuse · voix hors champ · voix off · personnage qui écoute · personnage qui parle sans être visible · réplique qui continue d'un plan à l'autre (`continues_from_beat_id`) · pauses et silences · décalage de synchronisation · audio plus long que le plan.
