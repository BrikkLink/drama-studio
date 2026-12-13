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

## Tests
Base dédiée, vidée à chaque lancement :
```bash
createdb drama_studio_test
TEST_DATABASE_URL=postgresql://drama:drama@localhost:5432/drama_studio_test pnpm --filter @drama/backend test
```
Les tests utilisent la vraie base, le vrai stockage disque et le vrai ffprobe (aucun mock).

## Règles
- Aucune fausse donnée ni faux bouton : une section non construite affiche « Non disponible — Phase X ».
- Jamais de secret dans le code, les logs ou le front.
- Tenir PROJECT_STATUS.md et CHANGELOG.md à jour à chaque phase.
