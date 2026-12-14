# Drama Studio — feuille de route de production audiovisuelle

Version 1 — 14/12/2026. Document de préparation, validé par Kuros le 14/12/2026 pour la 4.7 (avec la 3D toon cinématographique / 2.5D comme direction de référence de la première série et un budget maximal de 15 € pour le premier essai réel, rien d'activé). **État : 4.7 construite (voir CHANGELOG 0.11.0) ; 4.8 et suivantes non commencées.**
Contraintes de préparation respectées :
- aucun code modifié, aucun modèle téléchargé ;
- aucun appel réel à un fournisseur, aucun crédit consommé, aucun déploiement ;
- références visuelles et versions vocales validées non touchées.

Les prix et licences cités ont été lus le 14/12/2026 sur des pages publiques. Ils seront **revérifiés sur la page officielle** avant toute activation, comme pour les phases 4.4 à 4.6. Ce document n'est pas un avis juridique.

---

## 0. L'idée directrice

Le studio ne doit pas être une suite de boutons « générer une vidéo ». Il doit produire des **plans**. Un plan est une unité de mise en scène qui réunit :
- des personnages figés (références visuelles validées, voix validée, tenue, expression) ;
- un décor figé (variante, angle) ;
- une **intention de jeu** : action, expression, réaction, regard, réplique ;
- une **caméra** : valeur de plan, mouvement, durée ;
- une **direction artistique** propre à la série.

Les moteurs IA ne sont que des exécutants interchangeables de ce plan. Toute la cohérence (personnages, voix, style, continuité) vit dans le studio, versionnée et vérifiable, jamais dans la mémoire d'un fournisseur.

---

## 1. Audit : ce qui existe déjà

| Objectif artistique | Ce qui existe (fichiers) | Ce qui manque |
|---|---|---|
| Personnages visuellement cohérents | Character Vault (`packages/database/src/schema.ts` : `characters`, `character_revisions`, `character_references` + `character_reference_versions` immuables, `character_outfits`, `character_expressions`) ; prompt d'identité permanent, « à ne jamais modifier », variantes autorisées ; références validées prioritaires injectées dans les prompts (`apps/backend/src/lib/prompts.ts`) ; image de départ = référence validée envoyée à l'identique (PixVerse, 4.5) | Planche de personnage (model sheet : face, profil, dos, expressions clés) déclarée **par série** ; contrôle automatique de ressemblance d'un résultat avec les références ; règle « une génération ne devient référence qu'après validation » étendue aux plans |
| Voix récurrentes | Fiche vocale versionnée (4.6 : `character_voice_versions`, `routes/voices.ts`) ; même version sur tous les épisodes ; licences par voix | Réplique liée à une version de voix figée ; prononciation et intention par réplique ; moteur vocal réel (non activé) |
| Dialogues structurés par personnage | Prompt Factory : catégories « dialogue », « narration » (`packages/shared/src/prompts.ts`) | **Aucune table de répliques** : un dialogue n'est aujourd'hui qu'un texte libre dans une saisie de prompt |
| Actions, expressions, réactions | Expressions du personnage ; description de scène (`scenes.description`) | **Aucune notion de plan** (`shots` prévu au cahier, non construit) ; aucune intention de jeu structurée (action, expression, réaction, regard) |
| Mouvements corporels et faciaux | Vidéo PixVerse texte/image → vidéo (4.5) | Mouvement dirigé (référence de geste, contrôle de pose ou de caméra) ; animation faciale pilotée par l'audio |
| Synchronisation labiale | — | Étape « lip sync » absente : ni interface fournisseur, ni étape de production |
| Mise en scène cinématographique | Angles de caméra du décor (`environment_camera_angles`), variantes jour/nuit | Valeur de plan, mouvement de caméra, durée, découpage par plan ; enchaînement des plans ; montage |
| Plusieurs directions artistiques | — (`projects` n'a qu'un nom et une description) | **Direction artistique versionnée par série** (style, palette, rendu, références de style, interdits) injectée dans tous les prompts |
| Continuité plans / scènes / épisodes | Décors et personnages réutilisables ; épisode → séquence → scène ; références figées | État de continuité par plan (tenue, accessoires, blessures, heure, météo, position) et contrôle d'un plan à l'autre |
| Production d'un épisode | Moteur de génération fiable (file PostgreSQL, reprise, coûts, budgets, remboursements, annulation) ; un seul circuit Asset Vault | **Graphe de production** (`production_jobs` / `production_tasks` du cahier) : enchaîner image → animation → voix → lip sync → montage pour chaque plan |
| Montage et export | — | Worker média (FFmpeg) prévu phase 5 ; Final Cut phase 7 |

**Bilan.** Les fondations de cohérence existent : identité, références immuables, voix versionnée, moteur fiable, coûts. Le maillon manquant central est **le plan et sa mise en scène**. Sans lui, ni dialogue structuré, ni lip sync, ni continuité, ni production d'épisode ne peuvent exister proprement.

---

## 2. Phases prévues et dépendances

Le cahier des charges prévoit : Phase 3 (Prompt Factory, **Storyboard / plans**, export JSON/PDF), Phase 4 (connecteurs), 5 (agent → chez nous : **worker média cloud** FFmpeg), 6 (production automatisée), 7 (Final Cut), 8 (stabilisation).

État réel :
- Phase 3 est **incomplète** (plans et export du storyboard non faits, cf. `PROJECT_STATUS.md`).
- Phase 4 a avancé sur les connecteurs (4.1 à 4.6), mais **aucune génération réelle** n'a encore eu lieu.
- L'ancienne mention « 4.7 coûts » est déjà couverte par 4.3 à 4.5 (budgets, coûts réels, présumés, remboursements).

```
Direction artistique ─┐
Character Vault ──────┼─► PLANS (mise en scène, dialogues, continuité) ─► Graphe de production ─► Worker média ─► Final Cut
World Builder ────────┘          │                                          │
                                 └─► interfaces fournisseurs : image · vidéo · voix · lip sync · mouvement
```

Dépendances dures :
- **Les plans dépendent** de la direction artistique, du Character Vault et du World Builder.
- **Le lip sync dépend** du plan (réplique + version de voix + vidéo du plan) et du worker média (découpe et mixage audio).
- **Le montage dépend** des plans ordonnés et du worker média.
- **Les vraies générations dépendent** de la VM, de tes comptes et de ton accord.

---

## 3. Fonctionnalités manquantes (sans doublon)

Règle : on **étend** les modules existants. Pas de second Character Vault, pas de second moteur, pas de second circuit d'import.

1. **Direction artistique de série**
   - Contenu : style, rendu (2D, 3D toon, réaliste…), palette, éclairage type, grain, références de style validées (Asset Vault), mots interdits, ratio par défaut.
   - Versionnée (même règle que les voix : validée = figée), rattachée à un projet.
   - Variables de prompt `series.*` ajoutées au catalogue existant.
2. **Planche de personnage par série** : les références existantes (face, profil, dos, corps entier, expressions) regroupées en « planche validée ». Le même personnage peut avoir une planche par direction artistique (version 2D, version 3D) sans dupliquer son identité.
3. **Plans (`shots`)** sous la scène existante :
   - numéro et ordre, durée visée, valeur de plan, mouvement de caméra (reprend les angles du décor), personnages présents (sous-ensemble de la scène), tenue et expression par personnage ;
   - intention de jeu : action, réaction, regard, émotion ;
   - statut et versions.
4. **Répliques (`dialogue_lines`)** :
   - par plan, ordonnées, chacune liée à un personnage et à **sa version de voix figée** ;
   - texte, intention ou émotion (seulement si le moteur la gère, sinon note de jeu), prononciation, durée mesurée après synthèse.
5. **État de continuité par plan** : tenue, accessoires, marques, heure, météo, position dans le décor. Il est hérité du plan précédent et modifiable explicitement ; toute rupture est signalée.
6. **Recette de plan**. Le plan est traduit en tâches pour chaque étape (image clé → animation → voix → lip sync), avec les prompts compilés **à partir des fiches versionnées**. Version imprimable et export JSON (complète la phase 3).
7. **Interfaces fournisseurs manquantes**, sur le modèle des adaptateurs existants (déclaration + adaptateur simulé + faux serveur) :
   - `LipSyncProvider` : vidéo + audio → vidéo ;
   - `PerformanceProvider` : image + vidéo ou pose de référence → animation, optionnelle.
8. **Graphe de production** (`production_jobs` / `production_tasks`) au-dessus du moteur de génération existant :
   - dépendances entre étapes d'un plan ;
   - reprise d'un seul plan sans refaire les autres (critère 12) ;
   - résultat actif ou remplacé, l'ancien est gardé.
9. **Worker média** (phase 5 adaptée) : opérations fermées FFmpeg et ffprobe (découpe, mixage voix + vidéo, normalisation, assemblage, sous-titres), confinées au stockage.
10. **Contrôle qualité** : techniques (format, durée, audio présent, décalage audio/vidéo), cohérence (ressemblance aux références, style), puis **validation humaine** obligatoire.

---

## 4. Proposition détaillée pour la phase 4.7 — « Mise en scène »

**Objectif :** construire le plan, ses répliques, sa continuité et la direction artistique de série. Tout est vérifiable **sans aucune génération externe**, avec les adaptateurs simulés. C'est la fondation de tout le reste et elle ne coûte rien.

### 4.7 — périmètre
1. Direction artistique versionnée par projet (validée = figée, en service sur choix explicite, comme les voix).
2. Plans sous les scènes : ordre, durée, valeur de plan, caméra, personnages présents, tenue et expression, intention de jeu, statut.
3. Répliques par plan, liées au personnage **et** à sa version de voix en service au moment de l'écriture (figée dans la réplique).
4. État de continuité par plan, hérité et contrôlé (avertissements de rupture).
5. Recette de plan : compilation des prompts image, vidéo et voix depuis les fiches (variables `series.*`, `shot.*`, `line.*`), en essai à blanc (aucun envoi), plus export JSON du storyboard.
6. Lancement d'une génération **depuis un plan** avec le moteur existant (simulé seulement), le résultat étant rattaché au plan.
7. Interface S26 et Chrome PC : storyboard en cartes (téléphone), liste des plans réordonnables, écriture des répliques par personnage.

### Hors 4.7
Lip sync réel, mouvement piloté, worker média, montage, toute génération réelle.

### Fichiers concernés (estimation)
- **Base** :
  - `packages/database/src/schema.ts` et migration **0011** (ajouts seuls) : `art_directions`, `art_direction_versions`, `shots`, `shot_characters`, `dialogue_lines`, `shot_continuity` ;
  - clés composées « même épisode / même personnage / même voix » ;
  - déclencheurs « version validée figée ».
- **Partagé** : `packages/shared/src/` (schémas zod, catalogue de variables `series.*`, `shot.*`, `line.*`).
- **API** :
  - nouveau fichier `apps/backend/src/routes/shots.ts` ;
  - `routes/scenes.ts` (lien vers les plans) ;
  - `lib/prompts.ts` (nouvelles variables et compilation de recette) ;
  - `routes/generations.ts` (contexte `shotId`, voix de la réplique).
- **Interface** : nouvelles pages Storyboard et Plan ; composants plan, réplique et continuité ; `EpisodePage.tsx`.
- **Tests** :
  - `shots.test.ts`, `art-direction.test.ts` ;
  - isolation (couverture automatique) ;
  - migration sur copie ;
  - parcours `tests/e2e/storyboard.py`.

### Risques 4.7
- Modèle de données trop riche : on se limite aux champs utilisés par la recette.
- Recette trop dépendante d'un fournisseur : la recette produit une intention **neutre**, et c'est chaque adaptateur qui la traduit (comme les options vidéo de la 4.5).

---

## 5. Moteurs et solutions par étape

Légende : **L** = local (sur nos machines), **API** = service externe, **H** = hybride (modèle ouvert sur GPU loué à la seconde).

### 5.1 Images clés cohérentes (personnage dans un nouveau plan)

| Solution | Type | Licence / conditions | Coût indicatif | Remarque |
|---|---|---|---|---|
| FLUX.1 Kontext [pro] | API | Conditions BFL | 0,04 $ / image (revendeurs) | Édition par instruction en conservant le personnage |
| FLUX.1 Kontext [dev] | L/H | **Non commerciale** (licence payante BFL sinon) | 999 $/mois jusqu'à 100 000 images | Exclu sans licence commerciale |
| Cloudflare FLUX.1 schnell (déjà adapté) | API | Apache-2.0 (poids) | Fractions de centime | Pas de référence d'identité : convient aux décors et essais |

### 5.2 Animation (image → vidéo, mouvement, dialogue)

| Solution | Type | Licence | Coût indicatif | Remarque |
|---|---|---|---|---|
| PixVerse V6 (déjà adapté) | API | Conditions PixVerse | 5 à 18 crédits/s (lu en 4.5) | Image de départ = référence validée ; **lip sync disponible dans la même API** |
| Kling 3.0 / Omni | API | Conditions Kuaishou | ≈ 0,084 à 0,112 $/s sans audio (1080p) | Audio natif avec dialogues synchronisés (Omni), multi-image, contrôle de mouvement |
| Veo 3.1 | API | Conditions Google | 0,40 $/s avec audio (Standard) | Très bonne qualité, cher |
| Wan 2.2 (TI2V-5B, A14B, S2V, Animate) | H | **Apache-2.0** | GPU loué | 5B : GPU grand public ; A14B : 80 Go de VRAM conseillés sans optimisation. Animate : remplacement et animation de personnage |

### 5.3 Synchronisation labiale

| Solution | Type | Licence | Coût indicatif | Remarque |
|---|---|---|---|---|
| sync.so (lipsync-2, -2-pro, sync-3) | API | Conditions Sync Labs | 0,04 à 0,133 $/s à 25 i/s | sync-3 gère les profils ; -2 et -2-pro demandent un visage qui parle déjà |
| PixVerse lip sync | API | Conditions PixVerse | À lire sur sa page de tarifs | Même compte que la vidéo ; **ses voix personnalisées par échantillon = clonage → interdit dans le studio** |
| Kling lip sync | API | Conditions Kuaishou | 0,07 $ / 5 s (prix officiel) | Vidéo de 2 à 10 s |
| MuseTalk | H | Code MIT, poids utilisables commercialement (dépendances à vérifier une par une) | GPU loué | Temps réel sur GPU |
| LatentSync | H | Code Apache-2.0, poids **OpenRAIL** (règles d'usage à respecter) | GPU loué | Diffusion, bonne qualité |
| Wav2Lip | — | **Usage commercial interdit** | — | **Exclu** |

### 5.4 Animation faciale pilotée (jeu d'acteur)

| Solution | Type | Licence | Remarque |
|---|---|---|---|
| LivePortrait | H | Code et poids MIT, **mais** détecteur InsightFace non commercial | Utilisable seulement en remplaçant InsightFace (ex. MediaPipe) ; à valider |
| Kling motion control / avatar | API | Conditions Kuaishou | Transfert de mouvement d'une vidéo de référence vers un personnage |

### 5.5 Voix
Déjà traité (4.6) : Kokoro (premier candidat) et Piper, locaux. Les API vocales externes restent possibles via la même interface. **Aucun clonage.**

---

## 6. Faisabilité sur Oracle Ampere (ARM, 2 OCPU, 12 Go, sans GPU)

| Rôle | Faisable sur la VM ? |
|---|---|
| Studio (web, API, PostgreSQL), moteur de génération, coûts | Oui (déjà prévu) |
| Worker média FFmpeg (découpe, mixage, assemblage, sous-titres) | Oui, lent mais suffisant pour des formats courts en 720p/1080p |
| Voix locale (Piper, Kokoro) | Oui sur le papier (cf. `docs/VOICE_ENGINES.md`), vitesse à mesurer |
| Contrôles qualité légers (ffprobe, durées, décalage audio/vidéo) | Oui |
| Génération d'images, de vidéos, lip sync ou animation faciale par modèles ouverts | **Non** : ces modèles demandent un GPU (Wan 5B : environ 8 Go de VRAM au minimum ; A14B : jusqu'à 80 Go). Pas de GPU sur une instance Ampere A1 |

**Conséquence : architecture hybride recommandée.**
- La VM Oracle reste le cerveau : données, orchestration, coûts, montage, contrôle.
- Les étapes lourdes passent :
  - (a) par des API externes à la seconde ;
  - ou (b) par un GPU loué à la seconde, mis en veille hors usage, appelé par la même interface d'adaptateur (« exécutant distant »).
- Aucun GPU permanent : coût nul quand rien ne tourne.

---

## 7. Coûts potentiels (ordre de grandeur, avant revérification officielle)

Hypothèse d'un épisode d'**1 minute** :
- 12 plans de 5 s, dont 30 s de dialogue ;
- **3 essais par plan** en moyenne (coefficient de rebut prudent) ;
- images clés : 2 par plan.

| Poste | Option économique | Option qualité |
|---|---|---|
| Images clés (24 × 3) | Kontext pro : 72 × 0,04 = 2,9 $ | idem |
| Animation (60 s × 3) | Kling 1080p sans audio : 180 × 0,112 = 20 $ | Veo 3.1 avec audio : 180 × 0,40 = 72 $ |
| Lip sync (30 s × 3) | sync lipsync-2 : 90 × 0,05 = 4,5 $ | sync-3 : 90 × 0,133 = 12 $ |
| Voix | Locale : 0 $ | 0 $ |
| Montage | Local (VM) : 0 $ | 0 $ |
| **Total / minute finie** | **≈ 27 $** | **≈ 87 $** |

Le coefficient de rebut est le vrai levier de coût. D'où l'importance des contrôles automatiques *avant* les étapes chères :
- valider l'image clé avant d'animer ;
- valider l'animation avant le lip sync.

Les budgets, plafonds et confirmations existants s'appliquent tels quels.

---

## 8. Licences et contraintes commerciales

- **Exclus en l'état** :
  - Wav2Lip (commercial interdit) ;
  - FLUX.1 Kontext [dev] sans licence BFL ;
  - modèles de visage InsightFace (non commerciaux) ;
  - tout clonage de voix.
- **À valider avant usage commercial** :
  - poids OpenRAIL de LatentSync (restrictions d'usage) ;
  - dépendances de MuseTalk (whisper, VAE, dwpose, S3FD…) ;
  - conditions de chaque API (propriété des résultats, données d'entraînement, contenus interdits, mentions) ;
  - licence SIWIS des voix.
- **Règle du studio** : chaque moteur et chaque modèle déclare sa licence avec sa source et sa date. Ce qui n'a pas de licence connue est refusé, comme pour les voix en 4.6.

---

## 9. Tests nécessaires (cohérence et qualité)

### Automatiques, dès la 4.7 (sans génération)
- Plans : ordre, durée, personnages présents ⊂ scène ⊂ épisode ; isolation entre comptes ; reprise après redémarrage.
- Répliques : personnage présent dans le plan ; version de voix figée dans la réplique ; changement de voix en service sans effet sur les répliques déjà écrites.
- Direction artistique : version validée figée ; injection dans toutes les recettes de la série ; deux séries = deux styles sans fuite de l'une à l'autre.
- Continuité : héritage d'un plan au suivant ; rupture signalée (tenue, heure, accessoire).
- Recette : compilation déterministe (même plan → mêmes prompts) ; aucune variable manquante ; rien n'est envoyé en essai à blanc.

### Automatiques, avec les étapes de génération (simulées d'abord, réelles plus tard avec accord)
- **Ressemblance** d'une image ou d'une vidéo avec la planche validée :
  - mesure par plongements d'image ;
  - seuil par série ;
  - échec = plan à revoir, **jamais** de remplacement automatique de la référence ;
  - modèle de mesure à licence commerciale vérifiée (pas InsightFace).
- **Style** : conformité à la direction artistique (même méthode).
- **Lip sync** : décalage audio/vidéo mesuré, durée vidéo = durée audio, présence de l'audio.
- **Technique** : résolution, ratio, fréquence d'images, codec, fichier non corrompu (ffprobe), ordre des plans au montage.
- **Jeu de référence** : quelques plans de test rejoués à chaque évolution pour détecter une dérive.

### Humains (obligatoires)
- Validation de chaque plan (image clé, puis animation, puis lip sync) sur S26.
- Grille simple : personnage reconnaissable, expression juste, voix reconnaissable, lèvres en accord, continuité respectée, style de la série.

---

## 10. Risques principaux

| Risque | Parade |
|---|---|
| Dérive des personnages d'un plan à l'autre | Planche validée, image de départ = référence, contrôle de ressemblance, validation humaine |
| Coûts qui s'emballent (rebuts) | Validation par étape avant l'étape chère, budgets et plafonds existants, essais en basse résolution |
| Dépendance à un fournisseur | Intentions neutres traduites par adaptateur (déjà fait pour la vidéo et la voix) |
| Licences (modèles ouverts « non commerciaux ») | Déclaration obligatoire de licence par modèle, exclusions explicites |
| VM sans GPU | Architecture hybride : API ou GPU loué à la seconde |
| Lip sync sur personnages stylisés (2D, toon) | Tester sur la direction artistique réelle avant de choisir le fournisseur |
| Dialogues longs (limites de durée des API) | Découpage par réplique et par plan, assemblage au montage |

---

## 11. Ordre de construction proposé

| Étape | Contenu | Génération réelle ? |
|---|---|---|
| **4.7 Mise en scène** | Direction artistique de série, plans, répliques, continuité, recettes, export JSON | Non (simulé) |
| **4.8 Lip sync et jeu** | Interfaces `LipSyncProvider` et `PerformanceProvider`, adaptateurs déclarés (sync.so, PixVerse lip sync, Kling) avec faux serveurs ; étape lip sync dans le plan | Non |
| **4.9 Worker média** | Opérations fermées FFmpeg et ffprobe : découpe, mixage réplique + vidéo, contrôles techniques, assemblage d'une scène | Non (local) |
| **4.10 Graphe de production** | Production d'un plan puis d'une scène : étapes dépendantes, reprise d'un seul plan, résultat actif ou remplacé, validations humaines | Non (simulé) |
| **4.11 Contrôle de cohérence** | Ressemblance et style mesurés, jeu de référence, seuils par série | Non |
| **Jalon « premier plan réel »** | Sur la VM, avec tes comptes et ton accord : 1 image clé, 1 animation, 1 voix, 1 lip sync, sous budget plafonné | **Oui**, sur autorisation |
| Phase 7 Final Cut | Timeline simplifiée mobile, sous-titres, mixage, export 9:16 1080 × 1920 | — |

Chaque étape s'arrête sur un rapport et attend ta validation, comme aujourd'hui.

---

## 12. Décisions à prendre

1. Valider la **4.7 « Mise en scène »** telle que décrite (ou ajuster le périmètre).
2. Première **direction artistique cible** (2D animée, 3D toon, réaliste) : elle oriente le choix du lip sync et de l'animation.
3. Préférence de principe pour les étapes lourdes : **API d'abord**, **GPU loué**, ou mixte.
4. **Budget plafond** du futur jalon « premier plan réel ».
