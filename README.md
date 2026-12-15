# DRAMA STUDIO AI

Studio personnel de production audiovisuelle assistée par IA (mini-séries, films courts, contenus verticaux).
100 % cloud, piloté depuis un smartphone (PWA installable).

**Statut : phase 7 — Final Cut (timeline multipiste, export) et Sound Lab, construits et testés ; finitions en cours.** Voir [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Ce qui fonctionne aujourd'hui
- Compte administrateur (le 1er inscrit), connexion par session sécurisée
- Projets : création, liste, archivage
- Asset Vault : import multiple (PNG, JPG, WEBP, SVG, MP4, MOV, MP3, WAV, AAC, FLAC), détection du vrai format, doublons, prévisualisation, recherche, filtres, archivage ; fiche détaillée, favoris, tags, collections, nouvelles versions d'un fichier (les anciennes restent intactes)
- Character Vault : personnages (identité, personnalité, cohérence), références visuelles versionnées liées à l'Asset Vault, tenues, expressions, voix, projets et épisodes
- Connexion par empreinte digitale, session d'un an
- World Builder (décors, variantes, angles, objets) et structure épisode → séquences → scènes
- Provider Hub : clés API chiffrées (AES-256-GCM versionné), vérification, révocation, catalogue — avec adaptateurs **simulés** uniquement (aucune génération réelle à ce stade)
- Prompt Factory : modèles de prompts versionnés à variables dynamiques, remplis automatiquement depuis les personnages, décors et scènes, avec références visuelles jointes et compatibilité des modèles (aucune génération à ce stade)
- Moteur de génération (Production Room) : file fiable dans PostgreSQL, reprise après redémarrage sans doublon ni double facturation, budgets par compte / projet / épisode, coûts estimés, réels et simulés séparés — **fournisseurs simulés uniquement, aucun crédit consommé**
- Vrais adaptateurs d'images Cloudflare Workers AI et Hugging Face : **désactivés par défaut**, testés uniquement contre de faux serveurs locaux ; « résultat inconnu » avec résolution contrôlée ; travailleur de génération séparable (`dist/worker.js`)
- Vidéo PixVerse (désactivée, faux serveur uniquement) : 9:16 / 16:9 / carré, durée, résolution, départ depuis le texte ou depuis l'image de référence validée d'un personnage ; options vidéo neutres pour pouvoir changer de fournisseur
- Annulation suivie jusqu'au bout (même chez un fournisseur qui ne sait pas annuler) et remboursements comptés seulement une fois confirmés
- Fiche vocale versionnée : chaque personnage garde la même voix sur tous les épisodes ; licences de chaque voix affichées
- Mise en scène : bible artistique de chaque série (plusieurs styles possibles), plans avec caméra et durée, jeu pas à pas (actions, regards, réactions, gestes, expressions, répliques), continuité contrôlée, plans verrouillables, export du storyboard en JSON et PDF ; titre et synopsis des épisodes modifiables
- Performance des personnages : répliques avec audio (durée mesurée), pistes labiales (visèmes), regard, clignements, gestes, interruptions, contrôles de cohérence, aperçu schématique, versions verrouillables ; lip sync **simulé** (aucune vidéo, aucun moteur réel)
- Worker média : vrais fichiers vidéo produits localement par FFmpeg (assemblage, rendu 9:16 / 16:9 / carré, sous-titres), contrôlés avant d'entrer dans l'Asset Vault ; originaux jamais modifiés
- Production d'une scène : plan d'étapes confirmé par toi, vidéos fournies, voix posées, scène assemblée et exportée en vertical sous-titré ; refaire un seul plan sans toucher aux autres
- Cohérence de la série : chaque vidéo comparée au jeu de référence (couleurs, lumière, cadrage) avant ta validation — sans reconnaissance de visage
- Final Cut : timeline multipiste (vidéo, dialogues, musique baissée sous la voix, bruitages, sous-titres, transitions), aperçu et export ; Sound Lab : bibliothèque sonore et nettoyage
- Une seule application responsive : téléphone (S26) et Chrome sur PC
- Dashboard avec chiffres réels uniquement (productions, générations, traitements, montages) ; pages chargées à la demande

## Démarrage rapide
Voir [DEVELOPMENT.md](DEVELOPMENT.md).

## Documentation
- [ARCHITECTURE.md](ARCHITECTURE.md) — composants et choix techniques
- [DATABASE.md](DATABASE.md) — schéma
- [API.md](API.md) — routes
- [CHANGELOG.md](CHANGELOG.md)
- [docs/RECOVERY.md](docs/RECOVERY.md) — sauvegardes, restauration, clés maîtresses
- [docs/LIP_SYNC.md](docs/LIP_SYNC.md) · [docs/CHARACTER_PERFORMANCE.md](docs/CHARACTER_PERFORMANCE.md) · [docs/LIP_SYNC_PROVIDERS.md](docs/LIP_SYNC_PROVIDERS.md) · [docs/PHASE_4_8_REPORT.md](docs/PHASE_4_8_REPORT.md)
- [docs/MEDIA_WORKER.md](docs/MEDIA_WORKER.md) · [docs/PHASE_4_9_REPORT.md](docs/PHASE_4_9_REPORT.md)
- [docs/PRODUCTION_GRAPH.md](docs/PRODUCTION_GRAPH.md) · [docs/PHASE_4_10_REPORT.md](docs/PHASE_4_10_REPORT.md)
- [docs/COHERENCE.md](docs/COHERENCE.md) · [docs/PHASE_4_11_REPORT.md](docs/PHASE_4_11_REPORT.md)
- [docs/FINAL_CUT.md](docs/FINAL_CUT.md) · [docs/PHASE_7_REPORT.md](docs/PHASE_7_REPORT.md)
- [docs/ROADMAP_PRODUCTION.md](docs/ROADMAP_PRODUCTION.md) — feuille de route de production audiovisuelle
