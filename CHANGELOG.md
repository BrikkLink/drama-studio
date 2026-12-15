# Changelog

## 0.20.0 — 15/12/2026 — Premier vrai fournisseur en service
- **Première génération réelle réussie** (Cloudflare, FLUX.1 schnell, 15/12/2026 17:30) : test d'acceptation n° 7 validé sur la VM.
- **Nouveau modèle Cloudflare : Lucid Origin (Leonardo)**, formats 9:16 (576×1024, par défaut), 16:9, 1:1, 4:5 — indispensable pour une image clé de vidéo verticale. Estimation : tarif publié par tuile + 25 étapes supposées (hypothèse affichée).
- FLUX.1 schnell refuse désormais un format non carré **avant envoi** (il l'ignorait en silence) ; type d'image reconnu à ses premiers octets (JPEG ou PNG).
- **PixVerse : 200 crédits = 1 $** (page tarifs relevée le 15/12/2026 ; 225 auparavant). Estimations et coûts annoncés recalculés ; tests mis à jour.

## 0.19.0 — 15/12/2026 — Design system v2 « Dark Cinematic Glass »
- Fond vivant (halos braise / indigo / champagne qui dérivent, grain, vignette) ; vrai verre sur toutes les cartes (flou + saturation) avec bordure lumineuse en dégradé.
- Titres en Instrument Serif (italique dégradé), interface en Geist ; tailles et interlignages plus affirmés.
- Tableau de bord v2 : affiche (salutation selon l'heure, date, série en cours), bloc « En production » en direct, actions rapides teintées, chiffres du studio en bloc léger, activité en frise.
- Barre du bas : îlot de verre, indicateur qui glisse, bouton « Création rapide » central ; menus « Toutes les sections » et « Créer » en tuiles de verre.
- Interactions : projecteur qui suit la souris, cartes qui se soulèvent, reflet sur les boutons, transitions de page floutées ; Lenis à la souris uniquement.
- États vides illustrés avec action directe (Personnages, Asset Vault…).
- **Corrigé** : une fenêtre ouverte dans une carte restait enfermée dedans et passait sous la barre du bas (fenêtres désormais rendues à la racine) ; un bouton en bas de page ne peut plus finir caché sous la barre ; lecteurs audio natifs en thème sombre ; filtres de l'Asset Vault raccourcis (« Tags », « Collections »).
- **Changements signalés** : polices Fraunces et Inter remplacées ; deux tests navigateur repèrent les chiffres par `data-stat`.

## 0.18.0 — 15/12/2026 — Nouvelle identité visuelle « Dark Cinematic »
- Système de design (`docs/DESIGN_SYSTEM.md`) : noir profond avec halos et grain, cartes en verre, ambre braise et ivoire doré, titres Fraunces, texte Inter (polices auto-hébergées).
- **Tableau de bord refait** : affiche de la série en cours, actions rapides, « En production » avec point qui pulse, compteurs animés, vignettes des derniers médias, journal lisible (toutes les actions traduites).
- Barre du bas flottante en verre (téléphone), barre latérale en verre (PC), fenêtres en verre, transition à chaque changement d'écran.
- Personnages en affiches (portrait plein cadre ou initiale colorée) ; états vides transformés en invitations.
- **Corrigé** : trois cases périmées du tableau de bord (« Disponible en phase 6 / 4 », « Worker média non installé ») qui affichaient un faux état ; le coût réel en € est désormais affiché.
- Animations coupées si le système demande moins de mouvement ; pas de Lenis ni de Framer Motion (choix expliqués dans la doc).
- **Changements signalés** : deux tests navigateur repèrent les compteurs par `data-testid="stats"` au lieu de leur position ; aucune route ni donnée modifiée.

## 0.17.0 — 15/12/2026 — Phase 2b (Asset Vault) et finitions
- **Asset Vault** : fiche détaillée d'un fichier (nom, description, catégorie, licence, favori) ; **tags** normalisés (minuscules, 20 max, accents acceptés) ; **collections** (créer, renommer, archiver, ajouter, retirer) ; **nouvelle version** d'un fichier (même type exigé ; contenu identique → rien ajouté ; les anciennes versions restent téléchargeables et intactes) ; filtres favoris, tag, collection.
- **Épisodes** : titre et synopsis modifiables (`PATCH /api/episodes/:id`, le numéro ne change pas).
- **Storyboard en PDF** (`GET /api/episodes/:id/storyboard.pdf`) : texte seul, polices PDF standard, aucun fichier copié ; bouton « Exporter (PDF) ».
- **Tableau de bord** : productions en cours et terminées, générations en attente, traitements média, montages (chiffres réels).
- **Pages chargées à la demande** : fichier initial 406 Ko (132 Ko compressé) au lieu d'un seul gros fichier.
- Migration **0017** (3 tables : `asset_tags`, `collections`, `collection_items`) — ajouts seuls.
- Dépendance ajoutée : `pdfkit` (MIT).
- **Changements de comportement signalés** : la page Worker média ne propose plus « Rendu Final Cut » ni « Nettoyage audio » (lancés depuis Final Cut et Sound Lab ; le parcours `media` échouait à cause du doublon de libellé) ; `GET /api/assets/:id` renvoie aussi `tags` et `collections` ; `GET /api/dashboard` renvoie 5 compteurs de plus ; le script de batterie e2e note « KO » au lieu d'une ligne vide.

## 0.16.0 — 15/12/2026 — Phase 7 : Final Cut et Sound Lab
- **Final Cut** : timeline multipiste (vidéo, dialogues, musique, bruitages, ambiance, sous-titres), découpe, transitions (coupe, fondu enchaîné, fondu au noir), volumes, fondus, musique baissée sous les dialogues, normalisation, contrôle de la durée, révisions conservées, aperçu 720p et export final par FFmpeg.
- Timeline créée depuis une production (« Ouvrir dans Final Cut »).
- **Sound Lab** : bibliothèque sonore par catégorie, favoris, nettoyage audio (bruit, graves, silences, volume).
- Métadonnées modifiables des fichiers (`PATCH /api/assets/:id`) ; filtres catégorie et favoris.
- Migration **0016** (3 tables ; contrainte d'opération élargie) ; nouvelles opérations fermées `render_timeline`, `clean_audio`.
- **Changements de comportement signalés** : Sound Lab et Final Cut ne sont plus « à venir » dans la navigation ; `media-base.ts` regroupe les définitions de format communes (réexportées comme avant) ; la liste des fichiers renvoie aussi `category`.

## 0.15.0 — 15/12/2026 — Phase 4.11 : contrôle de cohérence
- **Cohérence visuelle** mesurée localement (palette HSV, lumière, structure dHash) face au **jeu de référence de la série** ; seuils réglables ; aucun modèle téléchargé ; affiché clairement : ce n'est pas une reconnaissance de visage.
- Profil par projet, versionné (ancienne version dans le journal) ; suggestions tirées des références validées et de la bible.
- Contrôle d'une vidéo à la demande et **automatiquement pour chaque vidéo fournie en production**, avant ta validation (informe, ne bloque pas).
- Opération fermée `analyze` du worker média ; migration **0015** (1 table ; contrainte `media_jobs_op` élargie).
- **Changements de comportement signalés** : la liste des opérations du worker média contient `analyze` ; une vidéo fournie en production déclenche un contrôle si le profil le demande ; `api.put` côté web.

## 0.14.0 — 15/12/2026 — Phase 4.10 : graphe de production
- **Production d'une scène** : plan d'étapes (vidéo du plan, voix, lip sync, pose des voix, assemblage, rendu final) présenté avec le coût (0 €) puis **confirmé** par l'utilisateur.
- Étapes dépendantes, résultats versionnés (un actif, les autres conservés), validations humaines, export validé = production terminée.
- **Refaire un seul plan** sans toucher aux autres (critère 12) ; audio de réplique et pistes labiales suivis ; échec isolé, relance, pause, annulation.
- Sous-titres du rendu final tirés automatiquement des dialogues.
- Page `/scenes/:id/production` téléphone + PC ; migration **0014** (ajouts seuls).
- **Changements de comportement signalés** : le travailleur démarre aussi la boucle du graphe de production ; la création d'une tâche média est partagée (`createMediaJob`) ; nouveaux 409 lisibles des garde-fous de production ; lien « Produire la scène » sur l'épisode.

## 0.13.0 — 14/12/2026 — Phase 4.9 : worker média (FFmpeg réel, local)
- Phase 4.8 validée par Kuros (14/12/2026) et clôturée.
- **Worker média** : opérations fermées `check`, `trim`, `mix_lines`, `assemble`, `render_final` traduites par le serveur en arguments FFmpeg ; aucun shell, aucune commande venant du navigateur.
- **Contrôle technique** de chaque fichier (décodage complet, format, dimensions, durée, audio, décalage audio / vidéo) ; un résultat en échec n'entre pas dans l'Asset Vault.
- **Rendu vertical 1080 × 1920** H.264 / H.265, sous-titres incrustés ou en piste, normalisation sonore EBU R128 (critères 13 et 14 du cahier des charges, sur fichiers de test).
- Processus isolé : `prlimit` mémoire / CPU, délai puis arrêt forcé, taille plafonnée, dossier de travail dédié ; originaux jamais modifiés.
- File `media_jobs` : bail, reprise après panne sans doublon, relance, annulation, idempotence, historique écrit par la base.
- Page **Worker média** (`/production/media`) téléphone + PC, résultats lus directement dans le navigateur.
- Paquet `@drama/media-engine` ; migration **0013** (ajouts seuls).
- **Changements de comportement signalés** : le travailleur démarre aussi la boucle du worker média (`services`) ; le sélecteur de fichiers accepte les vidéos et transmet le nom du fichier choisi ; `LocalStorage.pathOf` (lecture seule) ; nouveaux 409 `media_jobs_transition`, `media_jobs_frozen`.

## 0.12.0 — 14/12/2026 — Phase 4.8 : lip sync et performance de personnage (tout simulé)
- **Répliques enrichies** : fichier audio de l'Asset Vault (durée **mesurée**), rythme, articulation, pauses avant / après, décalage son / image, émotion, continuation d'une réplique coupée par un changement de plan.
- **Pistes labiales versionnées** (`drama-lipsync/1`) : phonèmes (règles du français), syllabes, mots, 15 visèmes MPEG-4, pauses, images clés de bouche ; durée estimée / mesurée distinguée ; validée = figée par la base ; obsolète si la réplique change.
- **Performance de personnage** (`drama-performance/1`) : visage, corps, interprétation ; regard d'écoute, clignements, interruptions ; éléments « paramètre » séparés des « instructions artistiques » ; contrôles de cohérence (identité non validée, risque de déformation, hors tolérance EBU R37, audio plus long que le plan…) ; versions, **verrouillage**.
- **Interface `LipSyncProvider`** + moteur **simulé** (rapport de données, jamais de vidéo) ; file `lipsync_jobs` avec les garanties du moteur 4.3 (baux, reprise, idempotence, résultat inconnu, annulation, historique écrit par la base).
- **Éditeur de performance** `/shots/:id/performance` (téléphone + PC) : aperçu schématique, timeline par personnage, visèmes, réglages, directions, versions, tâches simulées.
- **Étude des moteurs** (`docs/LIP_SYNC_PROVIDERS.md`) : sync., PixVerse, Kling, LatentSync, MuseTalk, LivePortrait candidats ; **Wav2Lip exclu** (usage commercial interdit). Aucun installé ni appelé.
- Migration **0012** (ajouts seuls).
- **Changements de comportement signalés** :
  - la boucle du travailleur fait aussi avancer la file de lip sync (`companions`) ;
  - le minutage d'une réplique tient compte du rythme et des pauses (sans réglage : identique à avant) ;
  - nouveaux 409 lisibles des garde-fous (`lipsync_tracks_frozen`, `shot_performances_frozen`, `lipsync_jobs_transition`) ;
  - une réplique refuse un audio qui n'est pas de type audio, illisible (< 100 ms) ou trop long (> 120 s), et une continuation invalide (autre personnage, même plan, introuvable) ;
  - les interruptions suivent l'ordre réel des débuts de parole ;
  - `GET /api/lipsync-jobs?shotId=` répond 404 pour un plan d'un autre compte ;
  - banc e2e : option `E2E_FAST_RETRY` (délais courts) utilisée seulement par le parcours `performance`.

## 0.11.0 — 14/12/2026 — Phase 4.7 : mise en scène (tout simulé)
- **Bible artistique de série** (multi-styles) : plusieurs bibles par projet, une principale ; versions validées figées par la base ; mise en service explicite ; références de style (Asset Vault, aucune copie). Préréglages modifiables : 3D toon cinématographique (référence de la première série), 2.5D stylisée, 2D, réaliste. Rien n'est validé sans toi.
- **Plans** sous les scènes : valeur de plan, hauteur et mouvement de caméra, angle du décor, objectif, durée, transition d'entrée, moment / météo, statut, révision ; continuité **héritée** du plan précédent ; duplication ; ordre.
- **Temps de jeu** ordonnés (action, réaction, regard, geste, expression, déplacement, réplique, pause, caméra) avec cible, partie du corps, intensité, intention, enchaînement et minutage calculé (fonction partagée serveur / écran).
- **Répliques** : voix en service figée à l'écriture, remplacée seulement sur demande ; mode lèvres (à l'image / hors champ / voix off) et durée mesurée prévue pour le lip sync.
- **Continuité** contrôlée par épisode ; **verrouillage** d'un plan (mise en scène + version de bible figées) ; **historique** complet en ajout seul.
- **Recette à blanc** (aucun envoi) avec empreinte, prompts image clé / animation, étapes et dépendances (lip sync, jeu dirigé, assemblage déclarés pour 4.8 / 4.9, sans moteur).
- Variables `shot.*` et `series.*` ; génération simulée depuis un plan (`shotId`) ; **export JSON** du storyboard ; entrée « Storyboard » activée.
- Migration **0011** (ajouts seuls).
- **Changements de comportement signalés** :
  - l'ordre des images de référence envoyées suit désormais celui des références (identité d'abord) au lieu de l'ordre de la base ;
  - une référence de style n'est jamais l'image de départ d'une vidéo ;
  - une scène refuse de retirer un personnage présent dans un plan (`in_shots`) et de changer de décor si des plans utilisent un angle de l'ancien (`shots_use_angles`) ;
  - les refus des garde-fous de la base deviennent des 409 lisibles (au lieu d'erreurs 500) ;
  - le contexte d'aperçu de prompt contient `shotId`.

## 0.10.1 — 14/12/2026 — Clôture officielle de la phase 4.6 (documentation seulement)
- Phase 4.6 validée par Kuros et clôturée. Aucune modification du code.
- Feuille de route de production audiovisuelle et proposition pour la 4.7 : `docs/ROADMAP_PRODUCTION.md` (aucun travail de 4.7 commencé).

## 0.10.0 — 14/12/2026 — Phase 4.6 : voix (architecture indépendante du moteur, fiche vocale versionnée)
- **Protocole `drama-voice/1`** : moteur vocal = exécutant local séparé (sans shell, arguments fixes, environnement réduit, délai puis arrêt forcé) + déclaration. Kokoro-82M (premier candidat) et Piper (alternative) **déclarés**, jamais installés ni exécutés ; tests avec un faux exécutable.
- **Licences vérifiées voix par voix** (`docs/VOICE_ENGINES.md`) ; voix sans licence connue refusée ; voix AGPL signalée ; voix à plusieurs locuteurs non déclarées.
- **Réglages** proposés seulement s'ils sont documentés : débit (Kokoro, Piper), variation (Piper) ; ni timbre ni émotions. Langue et accent : seulement ceux déclarés.
- **Fiche vocale versionnée** (migration **0010**, ajouts seuls) :
  - version validée figée par la base ;
  - voix en service changée seulement sur choix explicite ;
  - même version sur tous les épisodes ;
  - chaque génération garde sa version.
- Générations de voix par le même moteur de production et le même circuit Asset Vault (WAV importé en flux, fichier temporaire supprimé, coût 0 €).
- **Changement de comportement signalé** :
  - une génération par un modèle de voix exige désormais une voix de personnage (`voice_required`) ;
  - les anciens champs techniques d'une voix validée ne sont plus modifiables.
- Faisabilité ARM (Oracle Ampere) analysée sur documentation : Piper faisable (roue aarch64) ; Kokoro faisable en Python 3.11/3.12 (torch) ou via ONNX.
- Interface : versions de voix dans le Character Vault, choix de la voix au lancement, moteurs locaux dans les réglages (S26 + Chrome PC).
- Tests : backend 352/352 ; navigateur 11/11.

## 0.9.1 — 14/12/2026 — Clôture 4.5 (« 4.5 bis ») : PixVerse revérifié, téléchargements en flux, annulation précise, remboursements
- **PixVerse revérifié** : endpoints confirmés ; contradiction officielle sur l'`Ai-trace-id` documentée (version prudente gardée) ; hôte des vidéos non documenté par PixVerse → reste une **hypothèse** (vu seulement dans les exemples Cloudflare) ; aucune annulation documentée ; relevé d'usage sans type « remboursement » documenté.
- **Téléchargement en flux** vers un fichier temporaire, reprise vérifiée (Range + If-Range + ETag), jamais de mélange, nettoyage ; plus aucune vidéo gardée entière en mémoire.
- **Annulation** : 6 issues précises, observation en lecture seule de la tâche distante quand le fournisseur ne sait pas annuler ; une tâche bloquée sans annulation confirmée donne « résultat inconnu » au lieu d'être relancée (**changement de comportement**, pour éviter deux exécutions).
- **Remboursements** (migration **0009**, ajouts seuls) : coût initial, remboursement inconnu / confirmé / refusé, coût net ; jamais déduit sans confirmation ; garde-fous dans la base.
- **Changement de comportement signalé** : un fournisseur qui débite à l'acceptation (PixVerse) garde désormais son débit annoncé après un échec (avant : aucun coût compté) — plus fidèle à son relevé.
- Interface : issue d'annulation, bloc « Remboursements » (constater un montant ou « aucun »), net dans les réglages et les budgets.
- Tests : backend 326/326 ; navigateur 10/10.
- Plan de la phase 4.6 (voix) préparé : `docs/PHASE_4_6_PLAN.md` (non commencé).

## 0.9.0 — 14/12/2026 — Phase 4.5 : vidéo PixVerse (testée contre faux serveur uniquement)
- Adaptateur `pixverse` (V6) écrit d'après la documentation officielle, **désactivé par défaut** : texte → vidéo et image → vidéo, 1 à 15 s, 360p à 1080p, 8 formats (9:16 par défaut) ; aucune clé réelle, aucun appel réel, aucun crédit.
- **Options vidéo normalisées** (durée, résolution, format, départ texte/image) déclarées par chaque modèle et vérifiées par l'API avant toute tâche ; traduction propre à chaque adaptateur → fournisseur vidéo remplaçable.
- Image → vidéo depuis la **référence validée prioritaire** du personnage, envoyée à l'identique ; la référence et la fiche ne sont jamais modifiées.
- Tâches longues : intervalle minimal d'interrogation déclaré par l'adaptateur ; coupure au téléchargement → nouvelle interrogation de la même tâche (jamais une nouvelle génération) ; hôte de téléchargement restreint.
- Coût annoncé à la création stocké sur la tentative (migration **0008**, ajouts uniquement) et retenu comme coût constaté.
- Codes d'erreur PixVerse classés (authentification, crédits, modération, paramètres, image, occupation, inconnu) avec l'état d'exécution ; « résultat inconnu » si la réponse à l'envoi est perdue (pas d'idempotence chez PixVerse).
- Interface : bloc « Vidéo » dans « Lancer la génération… » (départ, format, durée, résolution ; format grisé en mode image ; nouvelle estimation à chaque changement) ; résumé vidéo dans la Production Room. Libellés des formats raccourcis pour tenir sur l'écran du S26.
- Tests : `pixverse.test.ts` (33), `tests/e2e/video.py` (téléphone + PC) ; suite backend 301/301 ; 10 parcours navigateur OK.

## 0.8.1 — 14/12/2026 — Clôture 4.4 (« 4.4 bis »)
- **Échec intermittent du parcours Prompt Factory** : non reproduit en 19 passages ; deux défauts réels trouvés et corrigés :
  (1) l'aperçu restait affiché après une modification de la saisie et une réponse tardive pouvait remplacer la plus récente
  → un aperçu n'est plus affiché que pour la sélection exacte qui l'a produit (test de non-régression qui échoue sur l'ancien code) ;
  (2) la pile des tests navigateur démarrait avant l'arrêt complet de l'ancien serveur (1,5 s mesurée pour 1 s d'attente) et
  vite pouvait changer de port → attente des ports libres, port strict, contrôle du serveur réellement à l'écoute. 16/16 passages ensuite.
- **Base dédiée aux tests navigateur** (`drama_studio_e2e`) : le serveur e2e, moteur actif, traitait les générations des tests backend
  dans la base partagée (19 échecs « fournisseur bloqué ») ; les tests backend refusent désormais de démarrer si une autre application est connectée.
- **Hugging Face** : l'ancienne route `hf-inference` était fausse (FLUX.1 schnell n'y est plus servi) → routage officiel
  `router.huggingface.co/nscale/v1/images/generations` (b64_json) ; licence Apache-2.0 ; prix Nscale non publié.
- **Cloudflare** : tarifs, limites et codes reconfirmés ; conditions BFL liées ; taille de sortie = hypothèse.
- Chaque vrai fournisseur sépare **faits confirmés (source + date)** et **hypothèses** (contrôlé au démarrage, affiché dans l'interface).
- **Coûts** : « constaté » n'inclut plus le présumé ; présumé affiché à part (résumé et budgets), toujours compté par prudence dans le plafond.

## 0.8.0 — 14/12/2026 — Phase 4.4 : adaptateurs d'images Cloudflare et Hugging Face (testés contre faux serveurs uniquement)
- Adaptateurs `cloudflare` (FLUX.1 schnell) et `huggingface` écrits d'après la documentation, **désactivés par défaut** (`REAL_PROVIDERS` vide) ; aucune clé réelle, aucun appel réel, aucun crédit
- Manifestes : capacités, limites, hôtes, conditions et notes déclarés explicitement, contrôlés au démarrage ; identifiants à 2 champs chiffrés ensemble
- Erreurs classées avec l'état d'exécution (non exécutée / exécutée / inconnue) ; « résultat inconnu » sans renvoi automatique, résolution contrôlée (`resolve-unknown`) ; coût présumé des exécutions sans résultat
- Un seul circuit Asset Vault (`asset-import.ts`) pour l'import manuel et toutes les générations ; les générations ne touchent jamais aux fiches ni aux versions validées
- Travailleur séparable (`src/worker.ts`, modèle `drama-worker.service.example`)
- Migration `0007` : résultat inconnu, nature des coûts imposée par la base, devises, montants à 10 décimales
- Budgets et résumés par devise, sans conversion inventée
- Garde réseau des tests au niveau des sockets (TCP, DNS, UDP, proxy local)
- Interface : identifiants à 2 champs, capacités et limites, avertissement « pas d'idempotence », bandeau « résultat inconnu » et ses 3 décisions, coûts par devise
- Tests : `real-providers.test.ts` (51), travailleur séparé (restart), migration 0006 → 0007 remplie, `real_providers.py` ; suite 263/263
- Modifications du fonctionnement existant (justifiées) : `resolveUsableCredential`/`openCredential` renvoient un identifiant structuré ; une réponse « terminée » inutilisable compte un coût présumé par tentative (y compris simulé) ; le test 4.1 « aucun réseau dans providers » devient « un seul point réseau (http.ts), aucun dans les simulateurs » ; `cost_records.amount` élargi

## 0.7.0 — 13/12/2026 — Phase 4.3 : moteur de génération (fournisseurs simulés uniquement)
- Migration `0006_generation_engine` (ajouts seuls) : 7 tables, transitions d'état imposées et historique écrit par la base, historique et coûts en ajout seul
- File dans PostgreSQL (baux, `SKIP LOCKED`, garde de bail) au lieu de Redis/BullMQ — écart justifié dans ARCHITECTURE.md
- Idempotence : clé par lancement, clé de soumission enregistrée avant l'envoi, renvoi de la même clé après réponse perdue ; un seul coût réel par demande
- Erreurs temporaires / définitives, délais progressifs, tâches bloquées, échéance, annulation (y compris chez le fournisseur), relance
- Budgets compte / projet / épisode, mois / total, réel / simulé ; blocage, revérification, dépassement confirmé et tracé
- Fournisseurs simulés enrichis : pannes à la demande, vrais fichiers PNG / WAV / MP4, état persistant, compteurs d'exécutions
- Interface (même application téléphone + PC) : lancement depuis l'Aperçu, Production Room (file, détail, historique, résultat, annuler, relancer), coûts et budgets dans les Réglages
- Tests : `generations.test.ts` (43), `restart.test.ts` (4, vrais redémarrages), isolation étendue (11 routes, 16 attaques), `generations.py`
- Modifications du fonctionnement existant (justifiées) : limite globale de requêtes configurable (`RATE_LIMIT_PER_MIN`, défaut 300 inchangé) ; le fournisseur simulé annonce désormais un coût **simulé** (0,04 €/image au lieu de 0) pour exercer les budgets ; contrat fournisseur : `supportsIdempotency`, `supportsCancel`, `cancel?`, 2 codes d'erreur ; section « Production Room » activée

## 0.6.0 — 13/12/2026 — Phase 4.2 : Prompt Factory
- Migration `0005_prompt_factory` (ajouts seuls) : `prompt_templates`, `prompt_template_versions`, type `prompt_category` ; clé composée de la version en usage, catégorie ↔ type imposé en base
- Moteur partagé serveur / écran : `{{ variable }}`, 38 variables de fiches + saisies libres, valeurs par défaut, facultatives, rendu en une passe (sans injection)
- Injection automatique des fiches (personnage, tenue, expression, décor, variante, angle, scène, projet) et des références visuelles validées ; excédent d'images signalé selon le modèle
- Compatibilité modèles vérifiée contre le catalogue ; versions avec les mêmes protections que les références ; aperçu et rendu final (422 si variable manquante)
- Interface « Prompt Factory » (bibliothèque, éditeur, aperçu, versions) ; section activée dans la navigation
- Tests : `prompts.test.ts` (25), isolation étendue (11 routes + 12 attaques par le corps), test navigateur `prompt_factory.py`

## 0.5.1 — 13/12/2026 — Phase 4.1 : vérifications complémentaires
- Copie externe du trousseau vérifiable par empreintes (`drama-credentials fingerprints --compare`) ; preuve que les sauvegardes n'en contiennent pas
- Interruption brutale d'une rotation puis reprise (`tests/system/rotation_interrupt.sh`) ; droits réels root:drama 640 (`tests/system/keyring_permissions.sh`)
- Fuites : en-têtes (vraie socket, `no-store`), erreurs 500 sans valeurs SQL, valeurs des paramètres d'URL masquées, SDK bavard simulé, Caddy et PostgreSQL vérifiés ; `install.sh` : PostgreSQL ne journalise jamais les valeurs (`leaks.test.ts`, 7)

## 0.5.0 — 13/12/2026 — Phase 4.1 : Provider Hub (fournisseurs simulés uniquement)
- Migration `0004_providers_hub` (ajouts seuls) : `provider_accounts`, `provider_credentials`, `provider_models` ; clé composée (compte, utilisateur), une seule clé active par compte, chiffré effacé à la révocation (CHECK)
- Chiffrement AES-256-GCM des clés API, trousseau de clés maîtresses versionné hors base (`/etc/drama-studio/credentials.keys`, jamais écrasé ni sauvegardé), empreinte de clé, données associées liant chaque chiffré à sa ligne/compte/utilisateur
- Outil `drama-credentials` : status, verify, new-key, rotate, retire, mark-lost (aucune clé jamais affichée)
- Paquet `@drama/providers` : contrat commun des fournisseurs + 2 adaptateurs **simulés** (aucun appel externe, désactivés en production)
- API Provider Hub (7 routes) et écran « Fournisseurs IA » (Réglages)
- Tests : `providers.test.ts` (30), `migration.test.ts` (4), isolation étendue aux 4 nouvelles routes, test navigateur `providers.py`
- Modifications du fonctionnement existant (justifiées) : le démarrage synchronise le catalogue des modèles ; `runMigrations` accepte un dossier facultatif (tests) ; journaux : corps de requête et champs chiffrés masqués en plus ; `install.sh` crée le trousseau et installe `drama-credentials`

## 0.4.0 — 13/12/2026 — Sécurité, sauvegardes, World Builder, scènes
- Sécurité : test d'isolation sur toutes les routes (72) avec contrôle de couverture automatique ; PostgreSQL : plus de connexion par défaut, comptes dédiés
- Sauvegardes complètes base + médias (restic chiffré, local + distant), restauration isolée vérifiée par SHA-256, `docs/RECOVERY.md`
- Migration `0003_world_builder_scenes` : 13 tables, clés étrangères composées
- World Builder : décors, variantes jour/nuit et météo, angles, mobilier et objets, références versionnées, cohérence (palette, invariants), projets/épisodes/scènes
- Structure narrative : épisode → séquences → scènes (décor, variante, angle, personnages, références épinglées), réordonnancement
- Logique des références mutualisée (serveur et interface), Character Vault migré dessus sans régression

## 0.3.0 — 13/12/2026 — Phase 2a : Character Vault
- Migration `0002_character_vault` : 11 tables (personnages, révisions, liens projets, tenues, expressions, références + versions, voix, saisons, épisodes, distribution)
- Références visuelles versionnées liées à l'Asset Vault (aucune copie de fichier), statut brouillon / validée / rejetée, protection 409 contre l'écrasement d'une version validée
- Voix : une seule principale, consentement obligatoire pour une voix clonée
- Saisons / épisodes minimaux pour réutiliser un personnage dans plusieurs épisodes
- Interface : liste des personnages, fiche à 7 onglets, sélecteur Asset Vault (import ou réutilisation), page projet avec saisons, épisodes et distribution
- Dashboard : personnages et épisodes comptés réellement
- 35 tests backend + test navigateur Character Vault

## 0.2.0 — 13/12/2026 — Connexion et déploiement
- Connexion par empreinte (passkeys WebAuthn), session d'1 an prolongée à l'usage
- Code d'installation obligatoire pour créer le premier compte
- Scripts de déploiement Ubuntu (Caddy HTTPS, mises à jour auto avec retour arrière, sauvegardes)

## 0.1.0 — 13/12/2026 — Phase 1 : Fondation
- Monorepo pnpm + Turborepo, TypeScript strict
- Base PostgreSQL (Drizzle) : users, sessions, user_settings, projects, assets, asset_versions, activity_logs
- API Fastify : auth par session (argon2id), CSRF, limitation de débit, journaux masqués
- Asset Vault : import avec détection réelle du format, SHA-256, doublons, ffprobe, archivage
- Front mobile-first (PWA) : connexion, dashboard réel, projets, Asset Vault, réglages, 11 sections
- 18 tests d'intégration + test navigateur mobile de bout en bout
