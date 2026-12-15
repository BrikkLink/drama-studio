# Développement

Prérequis : Node 22+, pnpm 10, PostgreSQL 16, Redis 7, FFmpeg/ffprobe.

```bash
cp .env.example .env                    # puis adapter
docker compose -f docker/docker-compose.dev.yml up -d   # ou Postgres/Redis installés localement
pnpm install
pnpm build                              # shared + database + backend + web
node --env-file=.env packages/database/dist/migrate.js
pnpm --filter @drama/backend dev        # API sur :3001
pnpm --filter @drama/web dev            # front sur :5173 (proxy /api)
```

## Tests backend
Base **dédiée** avec un **rôle dédié** (jamais le rôle de production), vidée à chaque lancement :
```bash
sudo -u postgres psql -c "CREATE ROLE drama_test LOGIN PASSWORD '…'" -c "CREATE DATABASE drama_studio_test OWNER drama_test"
TEST_DATABASE_URL=postgresql://drama_test:…@localhost:5432/drama_studio_test pnpm --filter @drama/backend test
```
Dans l'environnement de travail, l'adresse est gardée hors du dépôt dans `/home/claude/.drama-test.env` (droits 600), lue par `tests/e2e/dev-stack.sh` : `. /home/claude/.drama-test.env` avant de lancer les tests. Si le mot de passe du rôle de test change, mettre à jour ce seul fichier.
Les tests utilisent la vraie base, le vrai stockage disque et le vrai ffprobe (aucun mock).
⚠️ Ne jamais utiliser `REASSIGN OWNED` pour préparer ce rôle : la commande transfère aussi les bases partagées.

## Tests navigateur (Playwright, format téléphone)
Sur une base vide, API lancée avec `SETUP_CODE`, front servi par `vite preview` :
```bash
API_PROXY=http://localhost:3002 pnpm --filter @drama/web preview   # si l'API écoute sur 3002
python3 tests/e2e/mobile_flow.py     http://localhost:4173 <SETUP_CODE> apps/backend/test/fixtures [captures/]
python3 tests/e2e/character_vault.py http://localhost:4173 <SETUP_CODE> apps/backend/test/fixtures [captures/]
python3 tests/e2e/world_builder.py   http://localhost:4173 <SETUP_CODE> apps/backend/test/fixtures [captures/]
python3 tests/e2e/providers.py       http://localhost:4173 <SETUP_CODE> [captures/]
python3 tests/e2e/prompt_factory.py  http://localhost:4173 <SETUP_CODE> apps/backend/test/fixtures [captures/]
```
Chaque script attend une base vide (il crée le premier compte). L'API de test doit recevoir un trousseau jetable :
```bash
CREDENTIALS_KEYRING="v1=$(openssl rand -base64 32)"   # jamais une clé de production
```

## Clés maîtresses en développement
- Tests : trousseau fixe de test dans `apps/backend/test/helpers.ts` (sans valeur ailleurs).
- Développement local : `CREDENTIALS_KEYRING` dans `.env` (non versionné) ou `CREDENTIALS_KEYRING_FILE`.
- Sans trousseau : l'app fonctionne, seul l'enregistrement de clés API est refusé (503).
- Outil : `pnpm --filter @drama/backend exec tsx src/cli/credentials.ts status|verify|new-key|rotate|retire|mark-lost`.

## Règles
- Aucune fausse donnée ni faux bouton : une section non construite affiche « Non disponible — Phase X ».
- Jamais de secret dans le code, les logs ou le front.
- Tenir PROJECT_STATUS.md et CHANGELOG.md à jour à chaque phase.

## Vérifications système (base jetable / root)
```bash
DATABASE_URL=postgresql://…/base_jetable bash tests/system/rotation_interrupt.sh 600   # kill -9 pendant une rotation, puis reprise
sudo bash tests/system/keyring_permissions.sh                                          # droits réels root:drama 640
```

## Moteur de génération : réglages (variables d'environnement)
`GENERATION_WORKER` (true) · `GENERATION_LEASE_MS` (120000) · `GENERATION_POLL_MS` (3000) · `GENERATION_TICK_MS` (1000) · `GENERATION_BACKOFF_MS` ("30000,120000,600000") · `GENERATION_SUBMIT_TIMEOUT_MS` (90000, doit être < bail) · `GENERATION_ATTEMPT_TIMEOUT_MS` (15 min) · `GENERATION_DEADLINE_MS` (2 h) · `GENERATION_MAX_ATTEMPTS` (3) · `GENERATION_RATE_LIMIT_PER_MIN` (30) · `RATE_LIMIT_PER_MIN` (300) · `SIMULATED_PROVIDER_STATE_DIR` (facultatif : état du fournisseur simulé sur disque, pour les tests de redémarrage).
Marqueurs du fournisseur simulé dans un prompt : `[[fail:code]]`, `[[fail:code:N]]`, `[[polls:N]]`, `[[hang]]`, `[[slow:MS]]`, `[[incomplete]]`, `[[corrupt]]`, `[[poll_fail:code]]`, `[[cost:X]]`, `[[async]]`.
Tests : `generations.test.ts` (moteur, arrêts simulés à 7 points), `restart.test.ts` (vrai processus tué par SIGKILL / arrêté par SIGTERM puis relancé), `tests/e2e/generations.py` (téléphone + PC).

## Vrais fournisseurs en développement (phase 4.4)
- `REAL_PROVIDERS` (vide par défaut) · `PROVIDER_ENDPOINT_OVERRIDES` (tests : `cloudflare=http://127.0.0.1:PORT,huggingface=…`, boucle locale uniquement, refusé en production) · `PROVIDER_TIMEOUT_MS` (120000).
- Faux serveurs : `apps/backend/test/fake-provider-servers.ts` (scénarios `#quota`, `#busy[:N]`, `#e400`, `#e500`, `#e408`, `#hangup`, `#slow:MS`, `#noimage`, `#badb64`, `#notimage`, `#huge`, `#html`, `#e402`, `#json`, `#empty`) ; pour le navigateur : `npx tsx tests/e2e/fake_servers.mts 4555 4556`.
- Garde réseau : `apps/backend/test/network-guard.mjs` (vitest `setupFiles` ; `node --import …/network-guard.mjs` pour un processus lancé à la main).
- Travailleur séparé : `pnpm --filter @drama/backend start:worker` (ou `node dist/worker.js`), API avec `GENERATION_WORKER=false`.
- Tests : `real-providers.test.ts` (51), `restart.test.ts` (5, dont travailleur séparé), `migration.test.ts` (5), `tests/e2e/real_providers.py`.

## Vidéo PixVerse en développement (phase 4.5)
- `REAL_PROVIDERS=…,pixverse` · origine de test `pixverse=http://127.0.0.1:PORT` · `PROVIDER_VIDEO_MAX_MB` (500 : taille maximale d'une vidéo téléchargée) · `PROVIDER_MIN_POLL_SEC` (facultatif, tests seulement : abaisse l'intervalle d'interrogation déclaré, pris en compte seulement avec une origine de remplacement).
- Faux PixVerse (`startFakePixverse` dans `apps/backend/test/fake-provider-servers.ts`) — marqueurs dans le prompt : `#err:CODE`, `#http500`, `#hangup`, `#noid`, `#slow:MS`, `#polls:N`, `#moderation`, `#fail8`, `#nourl`, `#badhost`, `#notvideo`, `#hang`, `#pollerr:CODE`. Il rend de vraies vidéos MP4 (ffmpeg) au bon format et à la bonne durée.
- Navigateur : `npx tsx tests/e2e/fake_servers.mts 4555 4556 4557` (ou `E2E_REAL_FAKES=1 bash tests/e2e/dev-stack.sh`), puis `python3 tests/e2e/video.py http://localhost:4173 <code>`.
- Tests : `pixverse.test.ts` (33), `tests/e2e/video.py` (téléphone + PC).

## Phase 4.5 bis
- Téléchargements en cours : `<STORAGE_DIR>/downloads` (créé au besoin, droits 700/600), nettoyé au démarrage du travailleur (fichiers > 24 h).
- Faux PixVerse, marqueurs ajoutés : `#cut:N` (`#cuts:K`) coupe le téléchargement après N octets, `#changed` change le contenu après une coupure, `#noetag`, `#norange`, `#bigvideo` (64 Mo sans Content-Length). `pv.downloads` liste chaque requête (Range, If-Range, statut, octets envoyés).
- Fournisseur simulé, marqueurs ajoutés : `[[charge:X]]` (débit annoncé à l'acceptation), `[[nocancel]]` (annulation non confirmée), `[[after_cancel:failed]]`.
- Tests : `cancel-refunds.test.ts` (12), `pixverse.test.ts` (46), `tests/e2e/video.py` (annulation observée + remboursement, téléphone + PC).

## Phase 4.6 — voix
- `VOICE_RUNNERS="kokoro=/chemin/absolu,piper=/chemin/absolu"` : vide par défaut (aucun moteur vocal).
- `VOICE_TIMEOUT_SEC` : 60 par défaut ; doit rester inférieur à `GENERATION_SUBMIT_TIMEOUT_MS`.
- Faux exécutable : `apps/backend/test/fake-voice-runner.mjs`. Il note chaque requête dans `/tmp/drama-fake-voice/requests.jsonl`. Marqueurs : `#slow`, `#crash`, `#garbage`, `#empty`, `#refuse`, `#noreply`.
- `tests/e2e/dev-stack.sh` le configure pour Kokoro et Piper (`VOICE_TIMEOUT_SEC=1`).
- Tests : `voice.test.ts` (26), `tests/e2e/voice.py` (téléphone + PC). Liste de tous les parcours : `tests/e2e/run_all.sh`.
- **Interdit en 4.6** : télécharger, installer ou exécuter un vrai modèle vocal.

## Phase 4.7 — mise en scène
- Tests : `apps/backend/test/staging.test.ts` (31), `tests/e2e/storyboard.py` (téléphone + PC, téléchargement de l'export JSON vérifié).
- Aucun modèle, aucun réseau : la recette est calculée à blanc ; la seule génération du test passe par l'adaptateur simulé.

## Phase 4.8 — lip sync et performance
- Tests : `apps/backend/test/lipsync.test.ts` (31) ; `tests/e2e/performance.py` (téléphone + PC, import d'un vrai WAV, tâches simulées, aucune requête hors serveur local).
- Banc e2e : `E2E_FAST_RETRY=1 bash tests/e2e/dev-stack.sh` règle `GENERATION_BACKOFF_MS=1500,3000` et `GENERATION_POLL_MS=500` (utilisé seulement par `performance`).
- Aucun modèle, aucun réseau, aucun processus externe : le moteur de lip sync est simulé.

## Phase 4.9 — worker média
- FFmpeg et ffprobe requis (`apt install ffmpeg`), ainsi que `prlimit` (util-linux) et la police DejaVu Sans pour les sous-titres incrustés.
- Tests : `apps/backend/test/media.test.ts` (22, vrai FFmpeg sur `test/fixtures/clip-a.mp4`, `clip-b.mp4`, `broken.mp4`, `corrupt.mp4`) ; `tests/e2e/media.py` (téléphone + PC).
- Réglages : `MEDIA_TIMEOUT_SEC`, `MEDIA_MAX_MEMORY_MB`, `MEDIA_THREADS`.

## Phase 4.10 — graphe de production
- Tests : `apps/backend/test/production.test.ts` (14, vrai worker média) ; `tests/e2e/production.py` (téléphone + PC).

## Phase 4.11 — cohérence
- Tests : `apps/backend/test/coherence.test.ts` (7 ; fixtures `ref-a.png`, `ref-b.png`, `clip-dark.mp4`) ; `tests/e2e/coherence.py`.

## Phase 7 — Final Cut et Sound Lab
- Tests : `apps/backend/test/finalcut.test.ts` (10 ; fixtures `music.wav`, `sfx.wav`, `noisy.wav`) ; `tests/e2e/finalcut.py`.

