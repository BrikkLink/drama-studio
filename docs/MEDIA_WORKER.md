# Worker média (phase 4.9)

> FFmpeg et ffprobe **réels**, en local, en **opérations fermées**. Aucun fournisseur, aucun réseau, aucun coût.

## Opérations (liste fermée)
| Opération | Entrées | Sortie | Contrôle du résultat |
|---|---|---|---|
| `check` — contrôle technique | vidéo, audio ou image | rapport `drama-qc/1` | — |
| `trim` — découpe | vidéo ou audio + début / fin | MP4 H.264 + AAC (ou WAV) | durée ±250 ms |
| `mix_lines` — pose des répliques | 1 vidéo + 1 à 20 audios (instant, gain), son d'origine gardé ou non | MP4, image copiée telle quelle | son présent, durée = vidéo |
| `assemble` — assemblage | 1 à 60 clips (découpe facultative) + format | MP4 normalisé | dimensions, format, son, durée |
| `render_final` — rendu final | 1 vidéo + format + sous-titres (incrustés ou piste `mov_text`) + normalisation EBU R128 | MP4 H.264 ou H.265 | dimensions, format, son, durée |

Formats : 9:16, 16:9, 1:1 · 720p, 1080p, 4K (« 1080 » = petit côté → 1080 × 1920 en vertical) · 24, 25, 30 i/s · H.264 ou H.265 (`hvc1`).

## Contrôle technique (`evaluateQc`, fonction partagée)
Décodage **complet** (corruption), flux présents, conteneur, largeur, hauteur, format, dimensions paires, durée min / max, audio obligatoire / interdit, décalage audio / vidéo au démarrage (tolérance EBU R37 −40 / +60 ms), durées audio et vidéo différentes. Chaque résultat produit est contrôlé **avant** d'entrer dans l'Asset Vault ; un résultat en échec n'y entre pas (`qc_failed`).

## Sécurité
- Aucun shell (`spawn`, `shell: false`), aucune commande ni argument venant du navigateur : le serveur traduit un schéma strict en arguments.
- Filtres FFmpeg construits uniquement à partir de nombres validés et de noms de fichiers créés par le serveur. Les sous-titres sont écrits dans un fichier (`subs.srt`, nettoyé de tout balisage) ; leur texte n'apparaît jamais dans la commande (testé avec une tentative d'injection).
- Processus isolé : environnement réduit, dossier de travail propre à la tâche (droits 700, supprimé après), `prlimit` (mémoire virtuelle et temps CPU), délai maximal puis `SIGKILL`, taille de sortie plafonnée (`-fs`, un fichier à la limite est refusé comme tronqué), jamais d'écrasement (`-n`), métadonnées retirées.
- Entrées : versions de l'Asset Vault du **même compte**, figées à la création, revérifiées à l'exécution (archivée → échec). Originaux lus sur place, jamais écrits (empreinte SHA-256 vérifiée par les tests).

## File (`media_jobs`)
- États `pending → running → completed / failed / canceled` ; transitions contrôlées et historique écrit par la base (`media_job_events`, ajout seul) ; tâche terminée figée ; jamais supprimée.
- Boucle **propre** (démarrée avec le travailleur) : un long rendu ne bloque pas les générations.
- Bail `FOR UPDATE SKIP LOCKED` ; reprise après arrêt brutal (nouvelle tentative, résultat déterministe) ; l'entrée dans l'Asset Vault et la fin de la tâche sont dans la **même transaction** (pas de doublon).
- Erreurs : délai dépassé et mémoire → nouvelle tentative avec délai progressif ; fichier illisible, refus FFmpeg, sortie trop grande → échec. Relance manuelle d'une tâche échouée ; annulation (immédiate en attente, sans enregistrement pendant le traitement).
- Idempotence par clé.

## Réglages
`MEDIA_TIMEOUT_SEC` (900), `MEDIA_MAX_MEMORY_MB` (3072), `MEDIA_THREADS` (2), taille de sortie = `MAX_VIDEO_MB`.

## Limites
- L'annulation d'un rendu en cours prend effet à la fin du traitement (le fichier n'est alors pas enregistré).
- Sous-titres incrustés : police DejaVu Sans (doit être installée sur la VM).
- Images fixes non acceptées comme clips (vidéos seulement).
- Sur Oracle Ampere (2 cœurs ARM, sans GPU) : encodage logiciel ; une minute en 1080p H.264 demande de l'ordre de la minute de calcul (à mesurer sur la VM).
