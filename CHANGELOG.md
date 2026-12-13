# Changelog

## 0.1.0 — 13/12/2026 — Phase 1 : Fondation
- Monorepo pnpm + Turborepo, TypeScript strict
- Base PostgreSQL (Drizzle) : users, sessions, user_settings, projects, assets, asset_versions, activity_logs
- API Fastify : auth par session (argon2id), CSRF, limitation de débit, journaux masqués
- Asset Vault : import avec détection réelle du format, SHA-256, doublons, ffprobe, archivage
- Front mobile-first (PWA) : connexion, dashboard réel, projets, Asset Vault, réglages, 11 sections
- 18 tests d'intégration + test navigateur mobile de bout en bout
