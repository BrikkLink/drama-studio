/**
 * drama-credentials — administration du trousseau des clés maîtresses (aucune clé n'est jamais affichée).
 *
 *   fingerprints [--compare <fichier>]
 *                       empreinte publique de chaque version (ne permet pas de retrouver la clé) ;
 *                       --compare vérifie qu'une copie externe (gestionnaire de mots de passe, clé USB) est identique
 *   status              versions du trousseau, version active, nombre de clés API par version, versions manquantes
 *   verify              déchiffre chaque clé API active en mémoire et compte les échecs (sans rien afficher d'autre)
 *   new-key             ajoute une nouvelle version au fichier du trousseau et la rend active (ancienne gardée)
 *   rotate              re-chiffre toutes les clés API actives avec la version active (vérification avant validation)
 *   retire <vN>         retire une version du fichier, uniquement si plus aucune clé API ne l'utilise
 *   mark-lost <vN> --confirm
 *                       clé maîtresse perdue : révoque les clés API chiffrées avec elle (à ressaisir dans l'app)
 *
 * Variables : DATABASE_URL, CREDENTIALS_KEYRING_FILE (ou CREDENTIALS_KEYRING), CREDENTIALS_ACTIVE_KEY (facultatif).
 */
import { chmodSync, chownSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import {
  and, createDatabase, eq, isNull, ne, providerAccounts, providerCredentials, sql,
} from "@drama/database";
import { CredentialDecryptError, KeyringError, credentialAad, loadKeyring, newMasterKey, parseKeyring } from "../lib/crypto.js";

const [cmd, arg, flag] = process.argv.slice(2);
const out = (s: string) => process.stdout.write(s + "\n");
const fail = (s: string): never => { process.stderr.write("ERREUR : " + s + "\n"); process.exit(1); };

const env = process.env;
const file = env.CREDENTIALS_KEYRING_FILE;

function keyring() {
  const k = loadKeyring({ file, inline: env.CREDENTIALS_KEYRING, active: env.CREDENTIALS_ACTIVE_KEY });
  return k ?? fail("aucun trousseau configuré (CREDENTIALS_KEYRING_FILE)");
}

/** Réécrit le fichier du trousseau de façon atomique, en gardant propriétaire et droits. */
function writeKeyringFile(text: string) {
  if (!file) fail("CREDENTIALS_KEYRING_FILE requis pour modifier le trousseau");
  const st = statSync(file!);
  parseKeyring(text); // refuse d'écrire un trousseau invalide
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, st.mode & 0o777); // indépendant du umask : le service doit garder son droit de lecture
  try { chownSync(tmp, st.uid, st.gid); } catch { /* utilisateur non root : droits conservés par le mode */ }
  renameSync(tmp, file!);
}

function db() {
  if (!env.DATABASE_URL) fail("DATABASE_URL manquant");
  return createDatabase(env.DATABASE_URL!);
}

async function activeRows(d: ReturnType<typeof db>["db"]) {
  return d.select({ c: providerCredentials, adapterId: providerAccounts.adapterId })
    .from(providerCredentials).innerJoin(providerAccounts, eq(providerAccounts.id, providerCredentials.accountId))
    .where(isNull(providerCredentials.revokedAt));
}

async function main() {
  switch (cmd) {
    case "fingerprints": {
      const k = keyring();
      for (const v of k.versions) out(`${v}${v === k.active ? " (active)" : ""} : ${k.fingerprint(v)}`);
      if (arg === "--compare") {
        if (!flag) fail("usage : fingerprints --compare <fichier>");
        let copy;
        try { copy = parseKeyring(readFileSync(flag!, "utf8")); } catch { fail("copie externe illisible ou invalide"); }
        let bad = 0;
        for (const v of k.versions) {
          const same = copy!.fingerprint(v) === k.fingerprint(v);
          if (!same) bad++;
          out(`  copie ${v} : ${copy!.has(v) ? (same ? "identique" : "DIFFÉRENTE") : "ABSENTE"}`);
        }
        if (copy!.active !== k.active) { bad++; out(`  copie : version active ${copy!.active} au lieu de ${k.active}`); }
        out(bad ? "La copie externe N'EST PAS à jour." : "La copie externe est complète et à jour.");
        process.exit(bad ? 4 : 0);
      }
      return;
    }
    case "status": {
      const k = keyring();
      const { db: d, pool } = db();
      const rows = await d.execute<{ key_version: string; n: number }>(sql`select key_version, count(*)::int as n from provider_credentials where revoked_at is null group by key_version order by key_version`);
      out(`Trousseau : versions ${k.versions.join(", ")} — active ${k.active}`);
      for (const r of rows.rows) out(`  ${r.key_version} : ${r.n} clé(s) API active(s)${k.has(r.key_version) ? "" : "  ← VERSION ABSENTE DU TROUSSEAU (illisibles)"}`);
      if (!rows.rows.length) out("  aucune clé API active");
      await pool.end();
      return;
    }
    case "verify": {
      const k = keyring();
      const { db: d, pool } = db();
      let ok = 0; const errors: Record<string, number> = {};
      for (const { c, adapterId } of await activeRows(d)) {
        try {
          k.open({ keyVersion: c.keyVersion, keyFingerprint: c.keyFingerprint, ciphertext: c.ciphertext!, iv: c.iv!, authTag: c.authTag! },
            credentialAad({ id: c.id, accountId: c.accountId, userId: c.userId, adapterId }));
          ok++;
        } catch (e) {
          const code = e instanceof CredentialDecryptError ? e.code : "error";
          errors[code] = (errors[code] ?? 0) + 1;
        }
      }
      out(`Déchiffrables : ${ok}. Échecs : ${Object.entries(errors).map(([c, n]) => `${c}=${n}`).join(", ") || "0"}`);
      await pool.end();
      process.exit(Object.keys(errors).length ? 3 : 0);
    }
    case "new-key": {
      if (!file) fail("CREDENTIALS_KEYRING_FILE requis");
      const text = readFileSync(file!, "utf8");
      const k = parseKeyring(text);
      const next = `v${Math.max(0, ...k.versions.map((v) => Number(v.slice(1)))) + 1}`;
      const lines = text.split(/\r?\n/).filter((l) => !/^\s*active\s*=/.test(l) && l.trim() !== "");
      writeKeyringFile([...lines, `${next}=${newMasterKey()}`, `active=${next}`].join("\n") + "\n");
      out(`Nouvelle clé maîtresse ${next} ajoutée et rendue active (les anciennes restent pour déchiffrer).`);
      out("Étapes suivantes : redémarrer l'API, lancer « rotate », recopier le fichier du trousseau en lieu sûr.");
      return;
    }
    case "rotate": {
      const k = keyring();
      const { db: d, pool } = db();
      const todo = await d.select({ id: providerCredentials.id }).from(providerCredentials)
        .where(and(isNull(providerCredentials.revokedAt), ne(providerCredentials.keyVersion, k.active)));
      let done = 0; let failed = 0;
      for (const { id } of todo) {
        try {
          await d.transaction(async (tx) => {
            const [row] = await tx.select({ c: providerCredentials, adapterId: providerAccounts.adapterId })
              .from(providerCredentials).innerJoin(providerAccounts, eq(providerAccounts.id, providerCredentials.accountId))
              .where(and(eq(providerCredentials.id, id), isNull(providerCredentials.revokedAt))).for("update");
            if (!row || row.c.keyVersion === k.active) return;
            const aad = credentialAad({ id: row.c.id, accountId: row.c.accountId, userId: row.c.userId, adapterId: row.adapterId });
            const plain = k.open({ keyVersion: row.c.keyVersion, keyFingerprint: row.c.keyFingerprint, ciphertext: row.c.ciphertext!, iv: row.c.iv!, authTag: row.c.authTag! }, aad);
            const sealed = k.seal(plain, aad);
            if (k.open(sealed, aad) !== plain) throw new Error("vérification");
            await tx.update(providerCredentials).set({ ...sealed, reencryptedAt: new Date() }).where(eq(providerCredentials.id, id));
          });
          done++;
        } catch { failed++; }
      }
      out(`Rotation vers ${k.active} : ${done} re-chiffrée(s), ${failed} échec(s), ${todo.length - done - failed} déjà à jour.`);
      await pool.end();
      process.exit(failed ? 3 : 0);
    }
    case "retire": {
      if (!arg || !/^v[0-9]{1,4}$/.test(arg)) fail("usage : retire <vN>");
      if (!file) fail("CREDENTIALS_KEYRING_FILE requis");
      const text = readFileSync(file!, "utf8");
      const k = parseKeyring(text);
      if (k.active === arg) fail(`${arg} est la version active`);
      const { db: d, pool } = db();
      const [{ n }] = (await d.execute<{ n: number }>(sql`select count(*)::int as n from provider_credentials where revoked_at is null and key_version = ${arg}`)).rows as [{ n: number }];
      await pool.end();
      if (n > 0) fail(`${n} clé(s) API utilisent encore ${arg} : lance « rotate » d'abord`);
      writeKeyringFile(text.split(/\r?\n/).filter((l) => !l.trim().startsWith(`${arg}=`)).join("\n"));
      out(`Version ${arg} retirée du trousseau.`);
      return;
    }
    case "mark-lost": {
      if (!arg || !/^v[0-9]{1,4}$/.test(arg) || flag !== "--confirm") fail("usage : mark-lost <vN> --confirm");
      const { db: d, pool } = db();
      const n = await d.transaction(async (tx) => {
        const rows = await tx.update(providerCredentials)
          .set({ revokedAt: new Date(), revokeReason: "master_key_lost", ciphertext: null, iv: null, authTag: null })
          .where(and(isNull(providerCredentials.revokedAt), eq(providerCredentials.keyVersion, arg!)))
          .returning({ accountId: providerCredentials.accountId });
        for (const r of rows) {
          await tx.update(providerAccounts).set({ status: "not_configured", lastErrorCode: "master_key_lost" }).where(eq(providerAccounts.id, r.accountId));
        }
        return rows.length;
      });
      out(`${n} clé(s) API chiffrée(s) avec ${arg} révoquée(s) : à ressaisir dans l'app (pense à les révoquer aussi chez les fournisseurs).`);
      await pool.end();
      return;
    }
    default:
      out("usage : drama-credentials fingerprints [--compare <fichier>] | status | verify | new-key | rotate | retire <vN> | mark-lost <vN> --confirm");
      process.exit(cmd ? 1 : 0);
  }
}

try {
  await main();
} catch (e) {
  // Jamais de pile d'exécution brute : un message court, sans valeur secrète (les erreurs du trousseau n'en contiennent pas).
  const code = (e as { code?: string }).code;
  const msg = e instanceof KeyringError ? e.message
    : code === "EACCES" || code === "EPERM" ? "droits insuffisants sur le trousseau (lancer avec sudo)"
    : code === "ECONNREFUSED" ? "base de données injoignable"
    : "erreur inattendue";
  fail(msg);
}
