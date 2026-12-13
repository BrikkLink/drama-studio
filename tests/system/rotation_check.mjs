// Contrôle de rotation (tests/system) : crée N clés chiffrées « rot<i>@example.com » ou vérifie chaque valeur. Base JETABLE uniquement.
import { createRequire } from "node:module";
const pg = createRequire(new URL("../../apps/backend/package.json", import.meta.url))("pg");
import { randomUUID } from "node:crypto";
import { parseKeyring, credentialAad } from "../../apps/backend/dist/lib/crypto.js";
const [mode, n] = process.argv.slice(2);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const k = parseKeyring(process.env.KR);
const secretOf = (i) => `fake_ok_rotation-${i}-SECRET-${"x".repeat(i % 7)}`;
if (mode === "seed") {
  for (let i = 0; i < Number(n); i++) {
    const u = (await pool.query("insert into users (email, display_name, password_hash) values ($1,'r','x') returning id", [`rot${i}@example.com`])).rows[0].id;
    const a = (await pool.query("insert into provider_accounts (user_id, adapter_id, status) values ($1,'simulated-image','active') returning id", [u])).rows[0].id;
    const id = randomUUID();
    const s = k.seal(secretOf(i), credentialAad({ id, accountId: a, userId: u, adapterId: "simulated-image" }));
    await pool.query("insert into provider_credentials (id, account_id, user_id, key_version, key_fingerprint, ciphertext, iv, auth_tag, last4) values ($1,$2,$3,$4,$5,$6,$7,$8,'xxxx')",
      [id, a, u, s.keyVersion, s.keyFingerprint, s.ciphertext, s.iv, s.authTag]);
  }
  console.log("créées", n);
} else {
  const rows = (await pool.query(`select c.*, a.adapter_id, u.email from provider_credentials c join provider_accounts a on a.id=c.account_id join users u on u.id=c.user_id where u.email like 'rot%' and c.revoked_at is null`)).rows;
  let ok = 0, bad = 0; const byV = {};
  for (const r of rows) {
    byV[r.key_version] = (byV[r.key_version] ?? 0) + 1;
    const i = Number(r.email.slice(3).split("@")[0]);
    try {
      const v = k.open({ keyVersion: r.key_version, keyFingerprint: r.key_fingerprint, ciphertext: r.ciphertext, iv: r.iv, authTag: r.auth_tag },
        credentialAad({ id: r.id, accountId: r.account_id, userId: r.user_id, adapterId: r.adapter_id }));
      v === secretOf(i) ? ok++ : bad++;
    } catch { bad++; }
  }
  console.log(`lignes ${rows.length} · par version ${JSON.stringify(byV)} · valeur exacte ${ok} · erreurs ${bad}`);
}
await pool.end();
