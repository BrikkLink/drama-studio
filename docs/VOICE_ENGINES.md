# Moteurs vocaux — licences et faisabilité ARM (phase 4.6)

Vérifié le 14/12/2026, **par lecture de documentation uniquement** : aucun modèle n'a été téléchargé, installé ni exécuté.
Règle appliquée : la licence d'une voix est lue sur **sa propre fiche**, jamais déduite de celle du moteur.
Ce document n'est pas un avis juridique.

## 1. Kokoro-82M (premier candidat)

| Élément | Licence | Source |
|---|---|---|
| Poids du modèle (v1.0, 27/01/2025, 54 voix, 8 langues) | Apache-2.0 | huggingface.co/hexgrad/Kokoro-82M |
| Bibliothèque `kokoro` 0.9.4 (pur Python, Python ≥ 3.10 et < 3.13) | Apache-2.0 | pypi.org/project/kokoro, github.com/hexgrad/kokoro |
| `misaki` (phonétisation) | Apache-2.0 | github.com/hexgrad/misaki |
| `espeak-ng` — **obligatoire pour le français** (`fr-fr`) | GPL-3.0 ou ultérieure | github.com/espeak-ng/espeak-ng ; VOICES.md de Kokoro |
| `phonemizer` (bootphon) | GPL-3.0 | github.com/bootphon/phonemizer |
| `torch` 2.15 | Licences de type BSD (Apache-2.0, BSD, MIT…) | pypi.org/project/torch |
| Variante `kokoro-onnx` 0.6.1 (sans torch) | MIT (bibliothèque) ; modèle Apache-2.0 | pypi.org/project/kokoro-onnx |
| `onnxruntime` 1.32 | MIT | pypi.org/project/onnxruntime |

**Voix française : une seule, `ff_siwis`** (femme, qualité visée B, note globale B-, moins de 11 h d'entraînement).
- Licence : VOICES.md indique « CC BY » ; le README du corpus SIWIS (copie publiée par un tiers) précise CC BY 4.0.
- Le document « End-user Licence » officiel de l'université d'Édimbourg n'a pas pu être lu.
- **Statut : à confirmer avant tout usage commercial.**
- Mention à reprendre : SIWIS French Speech Synthesis Database — Yamagishi, Honnet, Garner, Lazaridis (2017), University of Edinburgh, CSTR, doi:10.7488/ds/1705.

**Réglages documentés :**
- `speed` : débit, seul réglage proposé.
- Aucun réglage d'émotion, de hauteur ni de style.
- Le mélange de voix (moyenne de plusieurs voix) est documenté mais **non proposé** : il change l'identité vocale et mélange les licences.
- Accent : non documenté, donc non déclaré.

**Points d'attention :**
- Le français dépend d'espeak-ng (GPL) : l'exécutant reste un **programme séparé** du studio (protocole `drama-voice/1`). Le code du studio ne lie aucune bibliothèque GPL.
- Une seule voix française : pour plusieurs personnages, Kokoro seul ne suffit pas en français (Piper ou un autre moteur en complément).

## 2. Piper (alternative légère)

| Élément | Licence | Source |
|---|---|---|
| `piper-tts` 1.9.1 (11/12/2026), Python ≥ 3.9 | GPL-3.0 ou ultérieure | pypi.org/project/piper-tts |
| Développement | `OHF-Voice/piper1-gpl` ; l'Open Home Foundation cherche des mainteneurs | README du dépôt |

**Voix françaises** (licence lue sur la fiche de chaque voix) :

| Voix | Licence | Détails | Déclarée ? |
|---|---|---|---|
| `fr_FR-siwis-medium` | CC BY 4.0 (corpus SIWIS) | 22 050 Hz, 1 locuteur ; affinée depuis une voix anglaise (hifi_tts_92) dont la licence n'est pas vérifiée ici | oui, « à confirmer » |
| `fr_FR-gilles-low` | CC0 (corpus Kaggle) | 16 000 Hz, 1 locuteur ; affinée depuis la voix anglaise Ryan (non vérifiée) | oui, « à confirmer » |
| `fr_FR-tom-medium` | **AGPL-3.0** (corpus et poids) | 44 100 Hz, 1 locuteur ; copyleft forte : usage des audios à faire valider | oui, avec avertissement |
| `fr_FR-upmc-medium` | CC BY-SA 4.0 | 2 locuteurs | **non** : choix du locuteur non vérifié |
| `fr_FR-mls-medium` | CC BY 4.0 | 125 locuteurs | **non** : même raison |
| `fr_FR-mls_1840-low` | — | fiche non lue | **non** |

**Réglages documentés (API Python officielle) :**
- `length_scale` (lenteur), `noise_scale` (variation audio), `noise_w_scale` (variation de parole), `volume`.
- Aucune émotion ni hauteur.
- Proposés dans le studio : débit (traduit en `length_scale = 1 / débit`) et variation (`noise_scale`).
- La page des options en ligne de commande n'a pas pu être lue (limite du service de lecture).

## 3. Faisabilité sur Oracle Ampere (ARM64, 2 OCPU, 12 Go) — analyse documentaire

| | Piper | Kokoro (torch) | Kokoro (ONNX) |
|---|---|---|---|
| Paquet ARM64 Linux publié | oui : roue manylinux aarch64 (glibc 2.17+/2.28+) | `kokoro` pur Python ; `torch` 2.15 a des roues aarch64 (~483 Mo) | `kokoro-onnx` pur Python ; `onnxruntime` 1.32 a des roues aarch64 (glibc 2.28+) |
| Python | ≥ 3.9 | **3.11 ou 3.12 seulement** (kokoro < 3.13, torch ≥ 3.11) | 3.11 à 3.13 (kokoro-onnx < 3.14, onnxruntime ≥ 3.11) |
| espeak-ng | intégré au paquet (notes de version) | paquet système `espeak-ng` | via les dépendances de kokoro-onnx (non vérifié) |
| Mémoire / disque | voix « medium » ≈ 63 Mo | modèle 82 M de paramètres + torch | modèle ONNX + onnxruntime |
| Verdict documentaire | **faisable** | **faisable** si Python 3.11/3.12 | **faisable**, plus léger que torch |

**Non vérifiable sans essai réel (à faire plus tard, avec ton accord) :**
- vitesse de synthèse sur 2 cœurs ARM ;
- qualité réelle des voix françaises (accents, sigles) ;
- version de glibc et de Python de l'image Oracle retenue ;
- licence de `phonemizer-fork` (utilisé par misaki) ;
- comportement de l'exécutant sous le délai imposé par le studio.

## 4. Ce que fait le studio
- Moteur ajouté = exécutant (chemin absolu dans `VOICE_RUNNERS`) + déclaration (voix, langues, accents, réglages, licences).
- **Vide par défaut** : en 4.6, seul un faux exécutable de test est configuré.
- Une voix sans licence connue est refusée. Chaque version de voix copie la licence au moment du choix.
- Aucun clonage.
