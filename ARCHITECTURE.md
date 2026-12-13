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
