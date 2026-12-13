# Sauvegardes et récupération

## Ce qui est sauvegardé
| Élément | Comment |
|---|---|
| Base PostgreSQL complète (tous les modules, historique des migrations inclus) | `pg_dump -Fc` |
| **Tous les médias** de l'Asset Vault (images, vidéos, audio) | dossier `storage/blobs`, fichiers immuables nommés par SHA-256 |
| Manifeste d'intégrité | liste de chaque version de média : identifiant, SHA-256, chemin, taille |

Non sauvegardé volontairement : les secrets de `/etc/drama-studio` (mots de passe, jetons). Une nouvelle installation en génère de nouveaux ; les données restaurées ne dépendent pas d'eux.

**Cohérence :** la base est exportée avant les fichiers. Un fichier étant toujours enregistré sur disque avant sa ligne en base, chaque média cité dans l'export est forcément présent dans la sauvegarde. Le script s'arrête s'il manque un fichier sur le disque.

## Fonctionnement automatique
- `drama-backup.timer` : chaque nuit à 3 h (rattrapée au démarrage si la machine était éteinte).
- Outil : **restic** — chiffrement AES-256, sauvegardes incrémentales et dédupliquées.
- Deux dépôts : **local** (`/var/lib/drama-studio/backups/restic`) et **distant** (hors de la machine, `REMOTE_REPO` dans `/etc/drama-studio/backup.env`).
- Rétention : 14 sauvegardes quotidiennes, 8 hebdomadaires, 6 mensuelles.
- Chaque dimanche : vérification des dépôts avec relecture de 10 % des données.
- Résumé du dernier passage : `/var/lib/drama-studio/backups/last-local.json` et `last-distant.json`.

## ⚠️ Trois actions obligatoires du propriétaire
1. **Recopier le mot de passe de sauvegarde** (`/etc/drama-studio/backup.secret`) dans un gestionnaire de mots de passe. Sans lui, aucune sauvegarde n'est lisible — y compris la copie distante.
2. **Recopier le trousseau des clés maîtresses** (`/etc/drama-studio/credentials.keys`) au même endroit, **à chaque nouvelle version de clé**. Il n'est volontairement pas dans les sauvegardes (une sauvegarde volée ne contient que du chiffré).
3. **Configurer la copie distante** (`REMOTE_REPO`). Tant qu'elle est vide, chaque sauvegarde l'écrit en avertissement : si la machine Oracle disparaît, seule la copie distante permet de tout récupérer.

## Restaurer (toujours d'abord dans un environnement isolé)
```bash
# 1. Restauration isolée + vérification automatique
sudo drama-restore --repo "<dépôt>" --target-db drama_restore --target-storage /var/lib/drama-restore/storage --owner drama
#    → crée une NOUVELLE base et un NOUVEAU dossier (refuse s'ils existent),
#      restaure, puis vérifie chaque média (existence, taille, SHA-256) et chaque lien base → média.
#    Code 0 = vérifié ; code 3 = intégrité KO (détail affiché).

# 2. Revérifier à tout moment
sudo drama-restore --verify-only --target-db drama_restore --target-storage /var/lib/drama-restore/storage

# 3. Seulement après vérification : remplacer la production (confirmation tapée obligatoire)
sudo systemctl stop drama-api
sudo drama-restore --repo "<dépôt>" --target-db drama_studio --target-storage /var/lib/drama-studio/storage --owner drama --production
sudo systemctl start drama-api && sudo drama-update --force
```
`<dépôt>` : le dépôt local, ou la valeur de `REMOTE_REPO` si la machine a été perdue. Sur une machine neuve : lancer d'abord `install.sh`, recopier `backup.secret` et `backup.env`, puis restaurer.

Les migrations sont appliquées automatiquement par `drama-update` : une sauvegarde plus ancienne est mise au schéma actuel, seules les migrations manquantes sont rejouées (leur historique fait partie de la sauvegarde).

## Test de restauration réalisé (13/12/2026)
Environnement isolé (base `drama_restore_check`, dossier temporaire), à partir de données réelles créées par le test navigateur du Character Vault :
| Étape | Résultat |
|---|---|
| 2 sauvegardes successives (la 2e après ajout d'une vidéo) vers local + distant (rclone) | ✅ 2 instantanés par dépôt, incrémental |
| Vérification des deux dépôts (`restic check`) | ✅ |
| **Suppression du dépôt local** (perte de la machine simulée) | — |
| Restauration depuis le dépôt **distant seul** | ✅ |
| Contrôle d'intégrité : 6 médias (taille + SHA-256), 8 liens base → médias | ✅ 0 problème |
| Nombre de lignes des 20 tables : source = restauré | ✅ identique |
| Application lancée sur les données restaurées : connexion du compte, fiche personnage complète | ✅ |
| 8 fichiers servis par l'API restaurée comparés à l'original (SHA-256) | ✅ 8/8 |
| Fichier volontairement corrompu / supprimé | ✅ détecté (code 3) |
| Restauration vers la production sans `--production` / vers une base existante | ✅ refusée |

**Reste à prouver sur la vraie machine :** le déclenchement par le minuteur systemd (absent de l'environnement de développement — la même commande a été lancée à la main) et l'envoi vers la vraie destination distante choisie.

## Clés API des fournisseurs (trousseau des clés maîtresses)
Les clés API sont chiffrées en base ; la clé maîtresse est dans `/etc/drama-studio/credentials.keys`. Une sauvegarde de la base **sans** le trousseau ne permet pas de lire les clés API — c'est voulu.

| Situation | Procédure | Conséquence |
|---|---|---|
| Restauration complète sur une nouvelle machine | Restaurer la base et les médias (ci-dessus), recopier `credentials.keys` depuis le gestionnaire de mots de passe (root:drama, 640), redémarrer l'API, puis `sudo drama-credentials verify` | Toutes les clés API redeviennent utilisables |
| Changement de clé maîtresse (rotation, préventif ou après une fuite) | `sudo drama-credentials new-key` → `systemctl restart drama-api` → `sudo drama-credentials rotate` → `verify` → recopier le nouveau fichier en lieu sûr → (plus tard) `retire v<ancienne>` | Aucune interruption : l'ancienne version déchiffre jusqu'à la fin de la rotation |
| Fichier écrasé par une autre clé portant le même nom | L'API refuse ces clés (« empreinte différente », jamais une valeur fausse). Remettre le bon fichier depuis le gestionnaire, redémarrer, `verify` | Aucune perte si la copie existe |
| **Clé maîtresse perdue** (aucune copie) | `sudo drama-credentials mark-lost v<N> --confirm` → les clés API chiffrées avec elle sont révoquées (effacées), les comptes passent « non configuré » avec le motif « clé perdue ». Les ressaisir dans l'app ; par précaution, les révoquer aussi chez chaque fournisseur. Puis `new-key` si la version active était perdue | **Seules** les clés API sont à ressaisir. Projets, personnages, décors, médias : intacts |

`drama-credentials` n'affiche jamais une clé, ne lance aucune génération et n'appelle aucun fournisseur.
Procédures testées le 13/12/2026 (`apps/backend/test/providers.test.ts`) : ajout de v2 sans perte de lisibilité de v1, rotation de 3 clés vérifiées valeur par valeur, redémarrage de l'API sur le nouveau trousseau, mauvaise clé détectée par empreinte, clé perdue → seules les clés API révoquées. Écriture réelle du fichier (droits 640 conservés) vérifiée à la main.

## Conservation externe du trousseau (vérifiée le 13/12/2026)
**Règle** : le trousseau n'est JAMAIS dans les sauvegardes ordinaires (restic local, copie distante B2) ni dans Git (`*.keys` ignoré). Il est conservé à part, en deux endroits :
1. le **gestionnaire de mots de passe** (entrée « DRAMA STUDIO — credentials.keys », contenu complet du fichier) ;
2. une **copie hors ligne** (clé USB chiffrée ou papier), mise à jour à chaque `new-key`.

**Vérifier une copie externe sans afficher de clé** :
```bash
sudo drama-credentials fingerprints                        # empreinte de chaque version en service
sudo drama-credentials fingerprints --compare /chemin/copie.keys   # « complète et à jour » ou « N'EST PAS à jour » (code 4)
```
L'empreinte (HMAC-SHA256 tronqué) identifie une clé sans permettre de la retrouver : elle peut être notée à côté de la copie.
À faire : après chaque `new-key`, et une fois par mois avec le test de restauration.

**Preuves (13/12/2026)** :
- sauvegarde réelle (`backup.sh`) avec 2 clés API chiffrées en base : aucun fichier de trousseau ni `/etc` dans les instantanés local et distant ; export de base restauré depuis la copie distante : 2 lignes chiffrées, 0 occurrence de la clé maîtresse ou des clés API ;
- restauration de la copie distante dans une base isolée : sans trousseau → refus ; avec une mauvaise clé → `fingerprint_mismatch=2`, aucune valeur fausse ; avec la copie externe → 2/2 déchiffrées ;
- `fingerprints --compare` : copie identique → code 0 ; copie différente → code 4.

## Interruption d'une rotation (vérifiée le 13/12/2026)
Chaque clé API est re-chiffrée dans sa propre transaction, sous verrou, avec relecture avant validation. Un arrêt brutal ne peut donc laisser qu'un mélange de lignes v1 et v2, toutes lisibles tant que les deux versions sont dans le trousseau. **Reprise = relancer `rotate`.**
Testé deux fois avec `kill -9` sur 600 clés (`tests/system/rotation_interrupt.sh`, base jetable) : arrêt à 93 puis 62 lignes, aucune ligne à moitié écrite, aucun verrou restant, 600/600 valeurs exactes ; la reprise termine, une 3e exécution ne change rien, lecture finale possible avec la seule v2. Les lignes chiffrées avec une clé absente du trousseau ne sont jamais touchées (signalées en échec).

## Droits du trousseau (vérifiés le 13/12/2026)
`sudo bash tests/system/keyring_permissions.sh` rejoue l'extrait exact d'`install.sh` : fichier `root:drama 640` dans un dossier `root:drama 750`, non écrasé par une réinstallation ; `drama` lit mais ne peut ni écrire, ni créer, ni changer les droits ; `nobody` ne peut ni lire ni lister. L'API lancée sous `drama` fonctionne ; lancée sous un autre compte, elle refuse de démarrer (« Trousseau illisible », aucun secret dans le message). **À rejouer sur la VM Oracle** (le durcissement systemd `ProtectSystem=strict` n'existe pas dans l'environnement de développement).
