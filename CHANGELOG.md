# Changelog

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
