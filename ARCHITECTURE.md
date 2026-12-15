# Architecture

## Vue d'ensemble
```
Smartphone (PWA) ──HTTPS──► Caddy ──► API Fastify ─── PostgreSQL (source de vérité)
                                        │       └── Redis/BullMQ (exécution, phase 6)
                                        ├── worker-production ──► adaptateurs IA (phase 4)
                                        └── worker-média ──► FFmpeg / ffprobe (phase 5)
```
Hébergement cible : VM Oracle Cloud Always Free (ARM, 2 OCPU / 12 Go). Pas de PC : l'« agent local » du cahier des charges est remplacé par un **worker média cloud** (mêmes règles : opérations typées en liste fermée, aucune commande arbitraire).

## Monorepo (pnpm + Turborepo)
| Dossier | Rôle |
|---|---|
| `apps/web` | React 19, Vite, Tailwind 4, TanStack Query, Zustand, GSAP — mobile-first |
| `apps/backend` | API Fastify 5, TypeScript |
| `packages/shared` | Schémas Zod et types partagés front/back |
| `packages/database` | Schéma Drizzle ORM + migrations SQL versionnées |

Les paquets `providers`, `production-engine`, `media-engine` et `apps/media-worker` seront créés dans leurs phases respectives (pas de dossiers vides).

## Écart avec le cahier des charges : Drizzle au lieu de Prisma
Prisma télécharge ses moteurs natifs depuis `binaries.prisma.sh` au moment de l'installation. Ce domaine est bloqué dans l'environnement de développement cloud utilisé. **Drizzle ORM** remplit le même rôle (schéma typé, migrations versionnées, relations, index, contraintes) en TypeScript pur, sans binaire externe — plus simple aussi sur la VM ARM.

## Sécurité
- Mots de passe : argon2id (m=19 Mio, t=2, p=1). Comparaison à temps constant même si l'email n'existe pas.
- Sessions : jeton aléatoire 256 bits en cookie `httpOnly`, `SameSite=Lax`, `Secure` en production ; seul son SHA-256 est stocké ; déconnexion = suppression côté serveur.
- Inscription : ouverte uniquement pour le 1er compte (sauf `ALLOW_REGISTRATION=true`).
- CSRF : toute requête modifiante venant d'une autre origine que `WEB_ORIGIN` est refusée.
- Limitation de débit : 300 req/min global, 10/min sur inscription et connexion.
- Journaux : cookies, en-têtes d'auth, mots de passe, clés et jetons masqués automatiquement.
- Imports : type détecté sur le contenu réel (magic bytes), limites de taille par type, SVG servi avec `CSP: sandbox`, `nosniff` partout. Les médias ne sont jamais exécutés.
- Stockage : fichiers adressés par SHA-256, jamais réécrits ; chemins validés par expression stricte (aucune sortie du dossier de stockage).
- Aucune suppression définitive : archivage uniquement.

## Références visuelles : un seul module
`apps/backend/src/lib/references.ts` (serveur) et `apps/web/src/components/references.tsx` (interface) portent toute la logique des images versionnées : numérotation sous verrou, confirmation obligatoire avant de remplacer une version validée (409), retour arrière, rejet, archivage. Personnages et décors l'utilisent ; les futurs modules (plans, prompts) le réutiliseront en déclarant leurs tables.

## Contrôles d'accès : double barrière
1. Serveur : chaque route vérifie le propriétaire de chaque identifiant reçu (URL et corps).
2. PostgreSQL : clés étrangères composées (élément du bon décor, personnage de la bonne distribution, version de la bonne référence).
Le test `isolation.test.ts` attaque chaque route protégée avec un second compte et échoue si une nouvelle route n'est pas couverte.

## Sauvegardes
Voir `docs/RECOVERY.md` : base + médias, chiffrées (restic), dépôt local + distant, restauration vérifiée par SHA-256.

## Provider Hub et chiffrement des clés API (phase 4.1)
- Paquet `packages/providers` : contrat commun (`GenerationProvider`, manifeste, erreurs normalisées) et adaptateurs. Phase 4.1 : **seuls deux adaptateurs simulés** existent (`simulated-image`, `simulated-media`) ; ils n'appellent rien, ne génèrent rien de réel et ne coûtent rien. Activés hors production uniquement (`ENABLE_SIMULATED_PROVIDERS`, défaut : `false` en production).
- **Chiffrement** : AES-256-GCM (IV aléatoire 12 octets, tag 16 octets), une clé maîtresse de 32 octets par version (`v1`, `v2`…).
  - Le trousseau vit dans `/etc/drama-studio/credentials.keys` (root:drama, 640), généré une seule fois par `install.sh`, **jamais écrasé**, **jamais** dans PostgreSQL, le dépôt, les journaux ni les sauvegardes.
  - Chaque ligne chiffrée garde sa version de clé et l'**empreinte** de la clé (HMAC-SHA256 tronqué, ne permet pas de la retrouver) : une mauvaise clé sous le même nom est détectée au lieu de produire une erreur obscure.
  - **Données associées (AAD)** = id de la ligne + compte fournisseur + utilisateur + adaptateur : un chiffré recopié ailleurs (autre compte, autre utilisateur) ne se déchiffre pas.
  - Révocation ou remplacement = **effacement cryptographique** : chiffré, IV et tag mis à `null` (contrainte CHECK), seul l'historique (date, 4 derniers caractères, raison) reste.
  - **Rotation** : `drama-credentials new-key` ajoute `vN+1` et la rend active ; les anciennes restent pour déchiffrer ; `rotate` re-chiffre tout (vérification avant validation, ligne par ligne, sous verrou) ; `retire vN` refuse tant qu'une clé l'utilise.
  - **Perte** d'une clé maîtresse : `mark-lost vN --confirm` révoque uniquement les clés API concernées (à ressaisir) ; aucune autre donnée n'est touchée. Procédure : `docs/RECOVERY.md`.
- La clé API déchiffrée n'existe qu'en mémoire le temps d'un appel ; messages d'erreur des fournisseurs remplacés par des messages fixes ; redaction défensive en plus.
- Blocage **par fournisseur** : un compte en erreur, révoqué ou sans clé bloque ce fournisseur seulement (`resolveUsableCredential`).
- Catalogue `provider_models` synchronisé au démarrage depuis les manifestes ; un modèle disparu devient indisponible, jamais supprimé. Prix absent = `null` (« non communiqué »).
- Serveur sans trousseau : le Provider Hub reste lisible, l'enregistrement de clé répond 503, **rien d'autre ne change**.

## Fuites de secrets : ce qui est vérifié (13/12/2026)
| Canal | Protection | Preuve |
|---|---|---|
| En-têtes de réponse | aucune valeur sensible ; `Cache-Control: no-store` sur tout le Provider Hub ; `-Server` côté Caddy | `leaks.test.ts` (vraie socket) + Caddy réel |
| Journal de l'API | aucun en-tête de requête journalisé ; corps masqué ; **valeurs des paramètres d'URL masquées** (`?key=…`) ; erreurs 500 sans les **valeurs des requêtes SQL** (`params: [masqués]`, code PostgreSQL conservé) | `leaks.test.ts` |
| SDK fournisseur qui recopie la clé dans ses erreurs | message fixe, code normalisé, rien en base | adaptateur simulé `fake_throw…` |
| Caddy | aucun journal d'accès (pas de directive `log`) | Caddyfile de production lancé devant l'API : 0 ligne d'accès, 0 secret |
| PostgreSQL | la clé API n'y entre jamais en clair ; `install.sh` fixe `log_parameter_max_length = 0` (et `_on_error`) | journal de la journée : 0 secret ; avec journalisation de toutes les requêtes : 38 requêtes avec valeurs sans le réglage, 0 avec |
| Sauvegardes | uniquement du chiffré, trousseau exclu | voir `docs/RECOVERY.md` |

## Prompt Factory (phase 4.2)
- **Moteur commun** (`packages/shared/src/prompts.ts`), utilisé à l'identique par le serveur et l'écran : analyse `{{ chemin }}`, catalogue des 38 variables, rendu.
  - Uniquement du remplacement de texte : ni condition, ni boucle, ni code. Variables inconnues ou mal formées refusées à l'enregistrement.
  - Rendu en **une passe** : une valeur de fiche contenant `{{…}}` est insérée telle quelle (pas d'injection de variable).
  - Ordre de remplissage : fiche → saisie libre (`input.*`) → valeur par défaut. Facultative vide → rien ; obligatoire vide → `⟦nom⟧` dans l'aperçu et refus du rendu final (422, variables nommées).
- **Sources** (`apps/backend/src/lib/prompts.ts`) : personnage (+ tenue, expression), décor (+ variante, angle), scène (titre, description = action, personnages présents), projet. La scène fixe décor, variante, angle et projet ; un personnage seul dans la scène est choisi automatiquement ; tout identifiant contradictoire est refusé (`context_conflict`, `character_not_in_scene`). Chaque identifiant est vérifié (propriétaire + appartenance : une tenue d'un autre personnage → 404).
  - La scène ne stocke ni « action » ni « dialogue » : l'action = description de la scène ; le dialogue est une saisie libre (`input.dialogue`). Rien n'est inventé.
- **Références visuelles jointes automatiquement** : références prioritaires du personnage et du décor, celles de la tenue / expression / variante / angle choisis, celles épinglées sur la scène — **seulement la version en usage et validée**. Les autres sont comptées et signalées.
- **Compatibilité** : chaque version déclare ses modèles (`fournisseur/modèle`), vérifiés contre le catalogue à l'enregistrement (existant, disponible, même type). Aperçu avec un modèle non déclaré → 409. Si le modèle accepte moins d'images de référence qu'il n'y en a, l'excédent est **signalé**, jamais ignoré en silence.
- **Versions** : mêmes règles que les références (une validée n'est jamais remplacée sans confirmation ; une rejetée ne peut pas être mise en usage ; la version en usage ne peut pas être rejetée ; archiver un modèle validé se confirme). Versions immuables, numérotées sous verrou.
- **Aperçu et rendu n'écrivent rien** et ne contactent aucun fournisseur. Le rendu final est le texte que la phase 4.3 figera dans une demande de génération.

## Moteur de génération (phase 4.3)

### Écart avec le cahier des charges : file dans PostgreSQL au lieu de Redis + BullMQ
Le cahier recommande Redis + BullMQ. La file est faite dans PostgreSQL, pour quatre raisons :
1. **Exactement une fois, prouvable** : changement d'état, résultat, asset et coût réel sont écrits dans **une seule transaction**. Avec BullMQ, l'état de la tâche (Redis) et les données (PostgreSQL) vivent dans deux systèmes : un arrêt entre les deux donne un doublon ou une perte.
2. **Une seule chose à sauvegarder** : la file est déjà dans les sauvegardes chiffrées (restic) ; Redis aurait demandé une persistance AOF et sa propre sauvegarde.
3. **Volume** : quelques dizaines de générations par jour, chacune de plusieurs secondes à minutes ; `FOR UPDATE SKIP LOCKED` suffit largement.
4. **VM de 12 Go** : un service de moins à faire tourner et à surveiller.
Redis reste installé (limitation de débit éventuelle plus tard) mais n'est pas utilisé. Si le volume devait exploser, l'interface `GenerationEngine` permet de changer de file sans toucher aux routes.

### Fonctionnement
```
POST /api/generations ──► generation_requests (queued) + coût estimé       [1 transaction, clé d'idempotence]
travailleur (dans le backend) :
  réclame (bail, SKIP LOCKED) ─► preparing ─► tentative + clé de soumission ENREGISTRÉE ─► envoi au fournisseur
  ─► running ─► interrogations ─► fichier vérifié (format réel) ─► asset + résultat + coût réel + succeeded  [1 transaction]
```
- **Baux** : chaque tâche prise porte `lease_owner` + `lease_expires_at`. Un travailleur mort (arrêt brutal) laisse un bail qui expire ; un autre reprend la tâche. Toute écriture après un appel au fournisseur vérifie d'abord que le bail est toujours le sien (un travailleur « zombie » ne peut rien écrire).
- **Pas de double exécution** : la clé de soumission (`<demande>:<tentative>`) est enregistrée **avant** l'appel. Si la réponse est perdue (arrêt, délai), la reprise renvoie la **même clé** : un fournisseur idempotent renvoie la tâche existante. Un fournisseur sans idempotence → échec « résultat inconnu », jamais de renvoi à l'aveugle (risque de payer deux fois).
- **Pas de double facturation** : un seul coût réel par demande (index unique + déclencheur en ajout seul).
- **Erreurs** : temporaires → nouvelle tentative avec délais progressifs (30 s, 2 min, 10 min, ou le délai demandé par le fournisseur) ; définitives → échec immédiat ; 3 tentatives au plus ; tentative bloquée → abandonnée (et annulée chez le fournisseur) après 15 min ; échéance globale 2 h.
- **Arrêt propre (SIGTERM)** : le travailleur finit son étape, libère ses baux, puis le serveur s'arrête ; au redémarrage la reprise est immédiate.
- **États et historique** : les transitions autorisées sont imposées **par la base** (déclencheur) et chaque transition est écrite automatiquement dans `generation_events` (auteur, motif, tentative). `generation_events` et `cost_records` refusent UPDATE, DELETE et TRUNCATE.
- **Budgets** : plafonds par compte, projet et épisode, mensuels (UTC) ou totaux, de nature *réelle* ou *simulée* (un coût simulé n'est **jamais** compté dans un budget réel). Vérifiés sous verrou au lancement (pas de dépassement par lancements simultanés) puis à nouveau à la préparation. Dépassement ou prix inconnu → refus 409, sauf confirmation explicite tracée dans `budget_overrides`.
- **Fournisseurs** : uniquement les adaptateurs simulés ; ils simulent indisponibilités, délais, erreurs, réponses incomplètes, fichiers corrompus, tâches bloquées, et produisent de vrais fichiers PNG / WAV / MP4 vérifiables (ffprobe). Le contrat commun (`supportsIdempotency`, `supportsCancel`, `cancel`) prépare les vrais fournisseurs.
- **Sécurité** : chaque lecture, annulation et relance vérifie le propriétaire ; les références (personnage, décor, scène, épisode, projet, modèle de prompt) sont revérifiées au moment de la préparation ; aucun identifiant interne (bail, clé de soumission, identifiant chez le fournisseur) n'est exposé par l'API.

### Une seule application
Les écrans de génération (Aperçu → « Lancer la génération… », Production Room, Réglages → coûts et budgets) utilisent les composants existants ; même code pour le téléphone et Chrome PC (une colonne sur téléphone, deux sur écran large). Aucune refonte graphique.

## Vrais fournisseurs (phase 4.4)

### Activation
Aucun vrai fournisseur n'existe sur un serveur tant que `REAL_PROVIDERS` (vide par défaut) ne le liste pas. En phase 4.4, ils n'ont été exécutés **que contre de faux serveurs locaux** (`PROVIDER_ENDPOINT_OVERRIDES`, refusé en production et hors boucle locale).

| Adaptateur | Modèle | Idempotence | Prix | Hôtes contactés |
|---|---|---|---|---|
| `cloudflare` | FLUX.1 schnell (`@cf/black-forest-labs/flux-1-schnell`), JPEG en base64 | non | publié, en USD : 4,80 neurones/tuile + 9,60/étape × 0,011 $/1 000 → 0,0006336 $ (4 étapes, 1024² supposé) | `api.cloudflare.com` |
| `huggingface` | FLUX.1 schnell via le routeur, fournisseur Nscale (`/nscale/v1/images/generations`, b64_json) | non | **non publié** → « non communiqué » | `router.huggingface.co`, `huggingface.co` |
| `pixverse` | PixVerse V6 (texte → vidéo, image → vidéo), MP4 | non | publié en crédits : 5 / 7 / 9 / 18 crédits par seconde (360p / 540p / 720p / 1080p, son coupé), 225 crédits = 1 $ | `app-api.pixverse.ai`, médias sous `*.pixverse.ai` (hypothèse) |

Chaque adaptateur **déclare explicitement** (et un contrôle au démarrage refuse un manifeste incomplet) : capacités (asynchrone, images de référence, progression, coût réel renvoyé, vérification gratuite), limites (prompt, sorties, débit publié, offre gratuite, délai, taille de fichier), hôtes contactés, conditions d'usage, points à reconfirmer, documentation et date de vérification. Les identifiants à plusieurs champs (Account ID + jeton Cloudflare) sont vérifiés contre le manifeste et **chiffrés ensemble**.

### Classement des erreurs et « résultat inconnu »
Chaque erreur d'un vrai adaptateur dit ce que l'on sait de l'exécution : `not_executed` (refus avant traitement, connexion impossible), `executed` (traitée mais inutilisable : coût **présumé** compté, nouvel essai assumé) ou `unknown` (délai, coupure, 5xx). Chez un fournisseur **sans idempotence**, une issue `unknown`, un délai de soumission dépassé ou un arrêt brutal après l'envoi donnent le statut **« résultat inconnu »** : aucun renvoi automatique, le coût estimé reste engagé dans les budgets, et l'utilisateur tranche (`not_executed` → aucun coût · `executed` → coût confirmé · `resubmit` → acceptation explicite du risque de doublon, coût présumé compté, nouvelle tentative avec une nouvelle clé). Le compteur d'envois noté avant l'appel permet de distinguer « jamais envoyé » (renvoi sans risque) de « peut-être reçu ».

### Un seul circuit Asset Vault
`lib/asset-import.ts` est le **seul** chemin d'entrée d'un fichier : import manuel et résultats de génération (simulés ou réels) y passent à l'identique (format réel, tailles maximales, ffprobe, stockage adressé par contenu, doublons). Une génération ne crée que des assets **en brouillon** : elle ne touche jamais aux personnages, décors, références, versions validées ni versions de prompts (instantané avant/après testé).

### Travailleur séparable
`lib/runtime.ts` fabrique le même moteur pour l'API et pour `src/worker.ts` (processus autonome, sans HTTP). Séparer = `GENERATION_WORKER=false` côté API + `drama-worker.service` (modèle fourni, non installé). Testé : API seule ne traite rien ; worker tué net puis relancé → 1 exécution ; arrêt propre code 0.

### Coûts réels / simulés et devises
La base impose que la nature d'un coût soit celle de sa demande (clé étrangère). Budgets et résumés sont séparés par nature **et par devise** : aucune conversion n'est inventée ; une demande dans une autre devise que le budget exige une confirmation. Montants stockés avec 10 décimales (tarifs publiés au millième de cent).

### Garde réseau des tests
`test/network-guard.mjs` verrouille, au niveau des sockets, toute sortie hors boucle locale : `net.Socket#connect`, `dns.*`, `dgram`, et le proxy local de l'environnement (variables `*_PROXY` effacées, ports bloqués). Chargée par vitest et par chaque processus lancé par les tests ou la pile navigateur. Un test vérifie qu'un vrai adaptateur sans faux serveur est bloqué sur place, et qu'aucune autre tentative de sortie n'a eu lieu.

## Vidéo (phase 4.5)

### Options vidéo normalisées
L'application ne parle jamais le vocabulaire d'un fournisseur vidéo. Une demande vidéo porte des options **neutres** : `duration_sec`, `resolution` (360p…1080p), `aspect_ratio` (9:16, 16:9, 1:1…) et `video_mode` (`text` = depuis le prompt seul, `image` = depuis l'image de référence validée prioritaire). Chaque modèle vidéo déclare ce qu'il accepte (`ModelSpec.video` : durées, résolutions, formats, modes, valeurs par défaut, et si le format est imposé par l'image) ; l'API refuse une option hors de cette déclaration **avant** toute tâche (400 `video_duration`, `video_resolution`, `video_aspect`, `video_mode`, `no_start_image`). C'est l'adaptateur qui traduit (`pixverseOptions`) : changer de fournisseur vidéo = écrire un autre adaptateur avec sa déclaration, sans toucher au moteur, à l'API ni à l'interface. Le fournisseur simulé déclare lui aussi des options vidéo, ce qui prouve que le circuit n'est pas propre à PixVerse.

### PixVerse
- **Revérifié le 14/12/2026 (4.5 bis)** : endpoints `app-api.pixverse.ai/openapi/v2/…` confirmés ; **contradiction** dans la doc officielle sur l'`Ai-trace-id` (« Quick Start » : pas une clé d'idempotence ; « llm.txt » : le réutiliser renvoie le résultat précédent) → le studio garde la version prudente (aucune idempotence) ; **hôte des vidéos non documenté par PixVerse** (exemple fictif `media.example.com`) — `media.pixverse.ai` n'apparaît que dans les exemples officiels de **Cloudflare** : c'est une hypothèse, affichée comme telle ; aucune route d'annulation documentée.
- Texte → vidéo : `POST /openapi/v2/video/text/generate`. Image → vidéo : envoi de l'image (`/openapi/v2/image/upload`, multipart) puis `/openapi/v2/video/img/generate` ; le format suit alors l'image (pas d'`aspect_ratio` chez PixVerse).
- L'image envoyée est **l'octet près** la version validée stockée (instantané pris à la création de la demande) ; elle n'est jamais modifiée ni remplacée.
- Suivi : `GET /openapi/v2/video/result/{id}` (5 en cours, 1 terminé, 7 modération, 8 échec). Le moteur respecte un intervalle minimal déclaré par l'adaptateur (`limits.minPollIntervalSec`) ; une tâche longue reste en « En cours » avec ses interrogations, sans bloquer le travailleur.
- `Ai-trace-id` n'est **pas** une clé d'idempotence (confirmé par la documentation) → `supportsIdempotency: false` : toute réponse perdue à l'envoi donne « résultat inconnu ».
- Pas d'annulation côté PixVerse (`supportsCancel: false`) : annuler chez nous arrête le suivi, le fournisseur peut finir et facturer.
- Téléchargement accepté seulement en HTTPS sur un hôte `*.pixverse.ai` (sinon refus définitif, message avec le **nom d'hôte seul**, débit annoncé compté). Une coupure pendant le téléchargement → nouvelle interrogation de la **même** tâche, jamais une nouvelle génération.
- Coût : le coût annoncé par PixVerse à la création (`credits`) est enregistré sur la tentative (`reported_cost`) et devient le coût constaté à la fin ; à défaut, l'estimation publiée.

### Ce que la vidéo ne fait pas en 4.5
Pas de montage, pas de son, pas d'enchaînement de plans : chaque vidéo est un asset brouillon dans l'Asset Vault, comme une image.

## Phase 4.5 bis — téléchargements, annulation, remboursements

### Téléchargement des vidéos en flux, avec reprise
`downloadToFile` (packages/providers/src/http.ts) écrit les octets directement sur disque (`<STORAGE_DIR>/downloads/<fournisseur>-<tâche>.part`) : la mémoire utilisée ne dépend pas de la taille de la vidéo (test : 64 Mo reçus, pic < 40 Mo faux serveur compris). Taille maximale contrôlée pendant la lecture. Coupure → la partie reçue est gardée ; l'essai suivant demande `Range: bytes=N-` avec `If-Range: <ETag>` et n'accepte la reprise que sur une réponse 206 dont le `Content-Range` commence exactement à N et dont l'ETag est inchangé ; sinon tout repart de zéro (jamais deux contenus mélangés ; pas d'ETag = pas de reprise). Fichier complet renommé `.done` (retrouvé après un redémarrage, sans retélécharger). Le moteur l'importe en flux par le circuit Asset Vault puis le supprime ; les fichiers abandonnés de plus de 24 h sont nettoyés au démarrage du travailleur.

### Annulation : issue précise (`generation_requests.cancel_state`)
| État | Sens | Coût |
|---|---|---|
| `before_submit` | annulée avant tout envoi | aucun |
| `remote_cancelled` | annulation **confirmée** par le fournisseur | débit annoncé gardé, remboursement « inconnu » |
| `watching` | suivi arrêté pour l'utilisateur ; le fournisseur ne sait pas annuler (PixVerse) : le moteur **observe** sa tâche en lecture seule jusqu'à `watch_until` | estimation encore engagée |
| `completed_after_cancel` | le fournisseur a terminé malgré l'annulation | coût dû ; vidéo gardée en brouillon (`completedAfterCancel`) |
| `failed_after_cancel` | le fournisseur a échoué après l'annulation | débit annoncé gardé, remboursement « inconnu » |
| `remote_unknown` | issue impossible à connaître | « résultat inconnu » : tranchable (exécutée / non), **jamais relançable** |

Une tâche bloquée chez un fournisseur sans annulation confirmée n'est plus relancée automatiquement au délai : « résultat inconnu » (sinon deux exécutions possibles). Chaque évolution de l'issue est inscrite dans l'historique (ajout seul).

### Remboursements (`refund_records`, ajout seul)
Chaque fournisseur déclare sa facturation (`billing` : débit à l'acceptation, remboursement possible / jamais / sans objet, confirmation manuelle). Débit annoncé + échec après acceptation → coût réel « rapporté » + remboursement **inconnu**. Coût net = coût − remboursement **confirmé** ; un remboursement inconnu n'est jamais déduit (budgets, résumé, fiche). Seul l'utilisateur confirme (« remboursement constaté : montant » ou « aucun ») : aucun fournisseur ne documente de confirmation automatique (le relevé PixVerse ne montre que des débits). La base impose : coût réel chiffré du même compte et de la même génération, même devise, montant ≤ coût, état final définitif, ni modification ni suppression.

## Phase 4.6 — voix (architecture indépendante du moteur)

### Protocole `drama-voice/1`
Le studio ne parle à aucun moteur vocal directement. Il lance un **exécutant** :
- chemin absolu configuré par le serveur (`VOICE_RUNNERS`) ;
- aucun argument variable, **sans shell**, environnement réduit (`PATH`, `LANG`), dossier de travail dédié ;
- délai maximal puis arrêt forcé (SIGKILL), inférieur au délai d'envoi du moteur de production (contrôlé par la configuration).

La requête JSON passe par l'entrée standard : texte, voix, réglages traduits, fichier de sortie imposé. L'exécutant écrit un WAV et répond par une ligne JSON. Le fichier est contrôlé (en-tête WAV, taille), puis importé par le **même circuit Asset Vault** (flux depuis le disque) et supprimé.

Ajouter ou remplacer un moteur = un exécutant + une déclaration (`ModelSpec.voice` : voix, langue, accent, genre, qualité, **licence de chaque voix**, réglages réellement pris en charge, réglages documentés mais non proposés). Rien d'autre ne change.

### Moteurs déclarés (aucun installé)
- **Kokoro-82M** : premier candidat, une voix française (`ff_siwis`), réglage de débit.
- **Piper** : alternative légère, 3 voix françaises à un locuteur, débit et variation.
- Licences et faisabilité ARM : `docs/VOICE_ENGINES.md`.
- Tests : uniquement un **faux exécutable** (`apps/backend/test/fake-voice-runner.mjs`).

### Fiche vocale versionnée (Character Vault)
- `character_voice_versions` : moteur, modèle, voix, langue et accent **recopiés de la déclaration**, réglages vérifiés, licence copiée, échantillon, version d'origine.
- Une version validée ou rejetée est **figée par la base** (ni modification, ni suppression).
- La voix « en service » (`character_voices.current_version_id`) est toujours une version validée. Elle ne change que sur choix explicite (`makeCurrent` obligatoire à la validation, ou `/current`).
- Les générations l'utilisent par défaut, sur **tous les épisodes et toutes les séries**. Chaque génération garde la version utilisée (`params.voice_version_id`).
- Un brouillon ne sert qu'à une écoute d'essai, signalée comme telle.
- Une voix qui a une version validée ne peut plus voir ses anciens champs techniques modifiés (contrôle dans l'API et dans la base).
- Aucun clonage : une voix marquée clonée ne reçoit aucune version.

## Phase 4.7 — mise en scène

### Principe
Les moteurs IA ne sont que des exécutants. La cohérence vit dans le studio, versionnée : bible de série, fiches personnages et décors, voix, plans. Un plan produit une **intention neutre** (recette) que chaque adaptateur traduira.

### Bible artistique (`art_directions`, `art_direction_versions`, `art_direction_references`)
- Plusieurs bibles par projet (multi-styles), une **principale**.
- Même règle que les voix : brouillon modifiable, version validée ou rejetée figée par la base, mise en service explicite.
- Appliquée aux prompts (`series.*`) et aux recettes ; ses références de style passent APRÈS les références d'identité et ne servent jamais d'image de départ vidéo.

### Plans, temps de jeu, répliques
- `shots` sous `scenes` ; `shot_characters` ⊂ `scene_characters` (clé composée) avec tenue, expression, position, accessoires, marques et note de rupture voulue.
- `shot_beats` : suite ordonnée (position + enchaînement après / en même temps), personnages DU plan (clés composées), expression DU personnage.
- `dialogue_lines` : 1 réplique = 1 temps de jeu « line » ; version de voix VALIDÉE du même personnage, figée à l'écriture.
- Minutage : `computeTimeline` partagé (`@drama/shared`) — durée saisie, sinon mesurée, sinon estimée (14 car./s), sinon par défaut.

### Verrouillage et historique
- Verrouiller fige la mise en scène et la version de bible en service (`locked_art_direction_version_id`) ; garde-fous dans la base sur le plan et ses enfants ; déverrouillage explicite.
- `shot_revisions` : instantané complet après chaque modification, ajout seul.

### Recette et préparation des phases suivantes
`GET /api/shots/:id/recipe` : bible appliquée, minutage, prompts image clé / animation, répliques avec voix, et **étapes** avec dépendances : image clé → animation ; voix par réplique ; lip sync par réplique à l'image (4.8) ; jeu facial et corporel (4.8) ; assemblage (4.9). Les étapes sans moteur sont déclarées vides, jamais simulées comme faites. Empreinte SHA-256 de la recette (déterministe).

## Phase 4.8 — lip sync et performance de personnage
- Détails : [docs/LIP_SYNC.md](docs/LIP_SYNC.md), [docs/CHARACTER_PERFORMANCE.md](docs/CHARACTER_PERFORMANCE.md), [docs/LIP_SYNC_PROVIDERS.md](docs/LIP_SYNC_PROVIDERS.md).
- Calculs **partagés et déterministes** dans `@drama/shared` (`buildLipTrack`, `buildPerformance`, `performanceAt`) : mêmes résultats côté serveur et écran.
- Le lip sync de cette phase produit des **données** (piste, rapport), jamais une vidéo. L'aperçu est un schéma explicitement libellé.
- `LipSyncProvider` (`@drama/providers`) : manifeste avec canaux réellement pilotables, licences code / poids séparées, matériel, réseau, faits et hypothèses. Seul le moteur simulé est enregistrable ; les candidats sont un catalogue.
- `LipSyncEngine` (`apps/backend/src/lib/lipsync-engine.ts`) : mêmes garanties que le moteur 4.3, exécuté dans la même boucle (`companions`), file `lipsync_jobs` séparée.
- Versions figées par la base : piste validée, performance verrouillée, historique des tâches en ajout seul.

## Phase 4.9 — worker média
- Détails : [docs/MEDIA_WORKER.md](docs/MEDIA_WORKER.md).
- `@drama/media-engine` : traduction d'une opération validée en arguments FFmpeg, exécution isolée (`prlimit`, délai, taille, environnement réduit), lecture ffprobe, décodage complet.
- `MediaEngine` (`apps/backend/src/lib/media-engine.ts`) : file `media_jobs`, boucle propre démarrée avec le travailleur (option `services` de `GenerationEngine`), résultat contrôlé puis importé par le circuit unique de l'Asset Vault, dans la même transaction que la fin de tâche.
- Remplace l'« agent local Windows » du cahier des charges : tout tourne dans le cloud, aucune commande n'est jamais reçue du navigateur.

## Phase 4.10 — graphe de production
- Détails : [docs/PRODUCTION_GRAPH.md](docs/PRODUCTION_GRAPH.md).
- `ProductionEngine` : boucle propre (service du travailleur), lit l'état dans PostgreSQL à chaque tour (aucun état en mémoire → reprise naturelle après redémarrage), lance les tâches du worker média par `createMediaJob`, enregistre les résultats en candidats.
- Invalidation par dépendances transitives : seules les étapes en aval d'un résultat changé sont à refaire.

## Phase 4.11 — contrôle de cohérence
- Détails : [docs/COHERENCE.md](docs/COHERENCE.md).
- Mesures pures dans `@drama/shared` (testables sans FFmpeg) ; extraction d'images 64 × 64 par FFmpeg (`rgbFrame`) dans le worker média ; résultat `drama-coherence/1` stocké dans la tâche.
- Aucune dépendance à un modèle d'IA : les indicateurs sont explicables et reproductibles.

## Phase 7 — Final Cut et Sound Lab
- Détails : [docs/FINAL_CUT.md](docs/FINAL_CUT.md).
- La timeline est une donnée JSON validée par `timelineDataSchema` ; le placement (`layoutTimeline`) est partagé écran / serveur ; le rendu est l'opération fermée `render_timeline` (graphe FFmpeg construit à partir de nombres validés et de fichiers du serveur).
- Concurrence : enregistrement conditionné à la révision de départ (pas d'écrasement silencieux entre deux onglets).

