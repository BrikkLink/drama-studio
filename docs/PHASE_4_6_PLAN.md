# Phase 4.6 — Plan (préparé puis réalisé le 14/12/2026)

Statut : **réalisée et clôturée le 14/12/2026 (validée par Kuros)**, avec les décisions de Kuros : Kokoro-82M en premier candidat, Piper en alternative, aucun moteur verrouillé ; adaptateurs simulés et faux exécutable uniquement ; aucun modèle téléchargé, installé ni exécuté. Licences et faisabilité ARM : `docs/VOICE_ENGINES.md`.

## 1. Périmètre prévu
Suite des connecteurs : **la voix** (texte → voix d'un personnage), avec le même moteur de production, le même
circuit Asset Vault et les mêmes règles que l'image (4.4) et la vidéo (4.5). Pas de montage, pas de mixage complet
(Sound Lab complet = phase 7 / Final Cut).

## 2. Ce qui serait construit
1. **Profil vocal de personnage, versionné et protégé.** Le Character Vault a déjà des voix (`character_voices`).
   Ajout : moteur, voix (modèle), réglages (vitesse, variation), échantillon de référence, licence de la voix.
   Un profil **validé** devient immuable (même règle que les références visuelles : on crée une nouvelle version,
   jamais d'écrasement silencieux). Une génération lit le profil, ne le modifie jamais.
2. **Options voix normalisées** (comme la vidéo en 4.5) : `voice_profile_id`, `speed`, `format` (wav), déclarées par
   chaque modèle et vérifiées par l'API avant toute tâche → changer de moteur de voix = changer d'adaptateur.
3. **Adaptateur de voix local (Piper)**, désactivé par défaut :
   - exécuté par le travailleur dans un **processus séparé** (arguments fixes, aucun shell, délai et taille maximum) ;
   - voix installées par un script d'administration (empreinte SHA-256 vérifiée), **jamais téléchargées pendant une génération** ;
   - coût : 0 (calcul local), temps de calcul enregistré à la place.
4. **Résultat audio** → même circuit Asset Vault (format réel, ffprobe, durée), en brouillon.
5. **Interface** : choix du profil vocal dans « Lancer la génération… », lecteur audio dans la Production Room,
   licence de la voix affichée ; S26 et Chrome PC.
6. **Tests** : fournisseur simulé (déjà capable de voix), faux exécutable local pour les erreurs (délai, sortie vide,
   fichier invalide, arrêt brutal), isolation multi-utilisateur, référence vocale validée intacte après génération.

## 3. Faits vérifiés (14/12/2026) et points à revérifier
- Piper est maintenant développé dans `OHF-Voice/piper1-gpl`, sous **GPL-3.0** (l'ancien dépôt rhasspy/piper était MIT).
  → Utilisé comme **programme séparé** appelé par le travailleur, il ne rend pas le code du studio GPL ; à confirmer
  avant tout usage commercial. L'Open Home Foundation cherche des mainteneurs pour Piper (risque de maintenance).
- Chaque voix a **sa propre licence** (ex. `fr_FR-siwis-medium` : CC BY 4.0 → mention obligatoire). Le studio refuserait
  une voix sans licence connue et afficherait la mention à reprendre dans les crédits.
- Alternative : **Kokoro-82M** (Apache-2.0, voix françaises, pas de clonage). Plus lourd que Piper.
- **À revérifier** : paquets précompilés pour ARM (VM Oracle Ampere), vitesse réelle sur 2 cœurs, qualité des voix
  françaises sur de vrais dialogues (accents, sigles).

## 4. Cohérence des personnages (objectif artistique permanent)
- Déjà en place : prompt d'identité permanent, références validées prioritaires injectées dans chaque prompt,
  image de départ = référence validée envoyée à l'octet près (4.5), références jamais modifiées par une génération.
- En 4.6 : une **voix par personnage**, figée une fois validée, réutilisée à l'identique dans tous les plans et épisodes.
- Proposé pour plus tard (hors 4.6) : graine (seed) mémorisée par plan, fiche « ne jamais changer » contrôlée avant envoi,
  comparaison visuelle d'un résultat avec la référence avant de pouvoir le valider comme nouvelle référence.

## 5. Décisions à prendre par Kuros avant de commencer
1. **Moteur de voix** : Piper (léger, GPL, maintenance incertaine) ou Kokoro (Apache-2.0, plus lourd) ?
2. **Exécution réelle locale** : la consigne actuelle est « adaptateurs simulés uniquement ». Un moteur de voix local
   ne contacte aucun service et ne coûte rien, mais c'est une vraie génération. L'autoriser dans l'espace de test,
   ou rester en simulé + faux exécutable ?
3. **Voix françaises** à retenir (homme / femme, accent) — peut attendre les premiers essais.

## 6. Hors périmètre 4.6
Clonage de voix (exige des autorisations écrites), musique, bruitages, mixage multipiste, synchronisation labiale,
montage final, déploiement.
