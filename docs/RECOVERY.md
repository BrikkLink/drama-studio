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
