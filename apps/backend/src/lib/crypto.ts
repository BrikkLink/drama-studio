/**
 * Chiffrement des identifiants fournisseurs — AES-256-GCM avec trousseau de clés maîtresses versionnées.
 *
 * - Les clés maîtresses (32 octets) vivent dans un fichier hors base et hors dépôt
 *   (production : /etc/drama-studio/credentials.keys, droits root:drama 640), jamais dans PostgreSQL ni les journaux.
 * - Chaque identifiant chiffré garde le nom de version de la clé utilisée (v1, v2…) et son empreinte publique.
 * - Rotation : on ajoute une nouvelle version, on la rend active, puis `drama-credentials rotate` re-chiffre tout.
 *   Les anciennes versions restent utilisables pour déchiffrer tant qu'elles sont dans le trousseau.
 * - IV aléatoire de 12 octets par chiffrement, tag d'authentification de 16 octets,
 *   données associées (AAD) liant le chiffré à sa ligne, son compte, son utilisateur et son adaptateur.
 *
 * Format du trousseau (une entrée par ligne, # = commentaire) :
 *   v1=<32 octets en base64>
 *   v2=<32 octets en base64>
 *   active=v2
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";

const VERSION_RE = /^v[0-9]{1,4}$/;
const FINGERPRINT_LABEL = "drama-studio/credential-master-key/fingerprint/v1";

export class KeyringError extends Error {
  constructor(public code: "invalid_format" | "invalid_key" | "no_active" | "unreadable", message: string) { super(message); }
}
export class CredentialDecryptError extends Error {
  constructor(public code: "unknown_key_version" | "fingerprint_mismatch" | "authentication_failed", message: string) { super(message); }
}

export interface Sealed { keyVersion: string; keyFingerprint: string; ciphertext: Buffer; iv: Buffer; authTag: Buffer }

export function fingerprintOf(key: Buffer): string {
  return createHmac("sha256", key).update(FINGERPRINT_LABEL).digest("hex").slice(0, 16);
}

export class Keyring {
  readonly #keys: Map<string, Buffer>;
  readonly active: string;

  constructor(keys: Map<string, Buffer>, active: string) {
    if (!keys.has(active)) throw new KeyringError("no_active", `Version active « ${active} » absente du trousseau`);
    this.#keys = keys;
    this.active = active;
  }

  get versions(): string[] { return [...this.#keys.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))); }
  has(version: string): boolean { return this.#keys.has(version); }
  fingerprint(version: string): string | null { const k = this.#keys.get(version); return k ? fingerprintOf(k) : null; }

  seal(plaintext: string, aad: string): Sealed {
    const key = this.#keys.get(this.active)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { keyVersion: this.active, keyFingerprint: fingerprintOf(key), ciphertext, iv, authTag: cipher.getAuthTag() };
  }

  open(sealed: Sealed, aad: string): string {
    const key = this.#keys.get(sealed.keyVersion);
    if (!key) throw new CredentialDecryptError("unknown_key_version", `Clé maîtresse ${sealed.keyVersion} absente du trousseau`);
    const fp = Buffer.from(fingerprintOf(key));
    const expected = Buffer.from(sealed.keyFingerprint);
    if (fp.length !== expected.length || !timingSafeEqual(fp, expected)) {
      throw new CredentialDecryptError("fingerprint_mismatch", `La clé maîtresse ${sealed.keyVersion} du trousseau n'est pas celle qui a chiffré cette donnée`);
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, sealed.iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(sealed.authTag);
      return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString("utf8");
    } catch {
      throw new CredentialDecryptError("authentication_failed", "Donnée chiffrée altérée ou déplacée");
    }
  }

  /** Jamais de clé dans un journal, un JSON ou un console.log. */
  toJSON() { return { active: this.active, versions: this.versions }; }
  [inspect.custom]() { return `Keyring(active=${this.active}, versions=${this.versions.join(",")})`; }
}

/** Analyse le texte d'un trousseau. Les messages d'erreur ne contiennent jamais de clé. */
export function parseKeyring(text: string, activeOverride?: string): Keyring {
  const keys = new Map<string, Buffer>();
  let active: string | undefined;
  text.split(/\r?\n|;/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const eq = line.indexOf("=");
    if (eq < 1) throw new KeyringError("invalid_format", `Trousseau : ligne ${i + 1} illisible`);
    const name = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (name === "active") { active = value; return; }
    if (!VERSION_RE.test(name)) throw new KeyringError("invalid_format", `Trousseau : nom de version invalide à la ligne ${i + 1}`);
    if (keys.has(name)) throw new KeyringError("invalid_format", `Trousseau : version ${name} en double`);
    const key = Buffer.from(value, "base64");
    if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, "")) {
      throw new KeyringError("invalid_key", `Trousseau : la clé ${name} doit faire exactement 32 octets en base64`);
    }
    keys.set(name, key);
  });
  const act = activeOverride ?? active ?? [...keys.keys()].at(-1);
  if (!act) throw new KeyringError("no_active", "Trousseau vide");
  return new Keyring(keys, act);
}

export function loadKeyring(opts: { file?: string; inline?: string; active?: string }): Keyring | null {
  if (opts.inline) return parseKeyring(opts.inline, opts.active);
  if (!opts.file) return null;
  let text: string;
  try { text = readFileSync(opts.file, "utf8"); } catch {
    throw new KeyringError("unreadable", `Trousseau illisible : ${opts.file}`);
  }
  return parseKeyring(text, opts.active);
}

/** Nouvelle clé maîtresse aléatoire (base64). */
export function newMasterKey(): string { return randomBytes(32).toString("base64"); }

/** Données associées d'un identifiant : toute copie vers une autre ligne, un autre compte ou un autre adaptateur échoue. */
export function credentialAad(c: { id: string; accountId: string; userId: string; adapterId: string }): string {
  return `drama-studio:provider-credential:v1:${c.id}:${c.accountId}:${c.userId}:${c.adapterId}`;
}
