/**
 * Provider Hub : comptes fournisseurs, identifiants chiffrés et catalogue des modèles.
 * Règle absolue : une clé API déchiffrée n'existe qu'en mémoire, le temps d'un appel au fournisseur.
 * Elle n'est jamais renvoyée, journalisée, ni placée dans un message d'erreur.
 */
import { randomUUID } from "node:crypto";
import {
  and, desc, eq, isNull, providerAccounts, providerCredentials, providerModels, type Database,
} from "@drama/database";
import { providerError, redactSecret, type Credential, type GenerationProvider, type ProviderError } from "@drama/providers";
import type { ProviderAccountInfo, ProviderCredentialInfo } from "@drama/shared";
import { CredentialDecryptError, credentialAad, type Keyring } from "./crypto.js";
import { HttpError, notFound } from "./errors.js";

export interface ProvidersContext { registry: Map<string, GenerationProvider>; keyring: Keyring | null }

type AccountRow = typeof providerAccounts.$inferSelect;
type CredentialRow = typeof providerCredentials.$inferSelect;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const encryptionNotConfigured = () =>
  new HttpError(503, "encryption_not_configured", "Chiffrement des clés non configuré sur ce serveur : aucune clé ne peut être enregistrée");

export function requireKeyring(p: ProvidersContext): Keyring {
  if (!p.keyring) throw encryptionNotConfigured();
  return p.keyring;
}

export function requireAdapter(p: ProvidersContext, adapterId: string): GenerationProvider {
  const a = p.registry.get(adapterId);
  if (!a) throw new HttpError(400, "unknown_adapter", "Fournisseur inconnu ou indisponible sur ce serveur");
  return a;
}

/**
 * Vérifie les champs saisis contre le manifeste de l'adaptateur (format attendu, champ requis).
 * Les messages ne contiennent jamais la valeur saisie.
 */
export function credentialFromInput(adapter: GenerationProvider, input: { apiKey: string; accountId?: string }): Credential {
  const out: Credential = { apiKey: input.apiKey };
  for (const f of adapter.manifest.credentialFields) {
    const v = f.name === "apiKey" ? input.apiKey : input.accountId;
    if (!v) throw new HttpError(400, "credential_field_missing", `Champ requis : ${f.label}`);
    if (!new RegExp(f.pattern).test(v)) throw new HttpError(400, "credential_field_format", `Format inattendu : ${f.label}`);
    if (f.name === "accountId") out.accountId = v;
  }
  if (input.accountId && !adapter.manifest.credentialFields.some((f) => f.name === "accountId")) {
    throw new HttpError(400, "credential_field_unexpected", "Ce fournisseur ne demande pas d'identifiant de compte");
  }
  return out;
}

/** Plusieurs champs → un seul texte chiffré (JSON versionné). Une clé seule reste chiffrée telle quelle (compatibilité 4.1). */
export function encodeCredential(c: Credential): string {
  return c.accountId ? JSON.stringify({ v: 1, apiKey: c.apiKey, accountId: c.accountId }) : c.apiKey;
}
export function decodeCredential(plain: string): Credential {
  if (plain.startsWith('{"v":1,')) {
    const o = JSON.parse(plain) as { apiKey: string; accountId?: string };
    return { apiKey: o.apiKey, ...(o.accountId ? { accountId: o.accountId } : {}) };
  }
  return { apiKey: plain };
}

/** Les 4 derniers caractères suffisent à reconnaître une clé ; pour une clé courte, moins. */
export function last4Of(apiKey: string): string { return apiKey.slice(-(apiKey.length >= 16 ? 4 : 2)); }

export function credentialInfo(c: CredentialRow): ProviderCredentialInfo {
  return {
    id: c.id, last4: c.last4, keyVersion: c.keyVersion, createdAt: c.createdAt.toISOString(),
    revokedAt: c.revokedAt?.toISOString() ?? null, revokeReason: c.revokeReason ?? null,
  };
}

export function accountInfo(a: AccountRow, active: CredentialRow | null): ProviderAccountInfo {
  return {
    id: a.id, adapterId: a.adapterId, status: a.status, lastErrorCode: a.lastErrorCode,
    lastCheckAt: a.lastCheckAt?.toISOString() ?? null, credential: active ? credentialInfo(active) : null,
  };
}

export async function ownedAccount(db: Database | Tx, userId: string, id: string, lock = false): Promise<AccountRow> {
  const q = db.select().from(providerAccounts).where(and(eq(providerAccounts.id, id), eq(providerAccounts.userId, userId))).limit(1);
  const [a] = lock ? await q.for("update") : await q;
  if (!a) throw notFound("Compte fournisseur introuvable");
  return a;
}

export async function activeCredentialRow(db: Database | Tx, accountId: string, userId: string): Promise<CredentialRow | null> {
  const [c] = await db.select().from(providerCredentials)
    .where(and(eq(providerCredentials.accountId, accountId), eq(providerCredentials.userId, userId), isNull(providerCredentials.revokedAt)))
    .limit(1);
  return c ?? null;
}

/** Révocation = effacement du chiffré (effacement cryptographique). L'historique (date, 4 derniers caractères) reste. */
export async function revokeActive(tx: Tx, accountId: string, userId: string, reason: "replaced" | "revoked_by_user" | "master_key_lost") {
  await tx.update(providerCredentials)
    .set({ revokedAt: new Date(), revokeReason: reason, ciphertext: null, iv: null, authTag: null })
    .where(and(eq(providerCredentials.accountId, accountId), eq(providerCredentials.userId, userId), isNull(providerCredentials.revokedAt)));
}

/** Enregistre une nouvelle clé (et révoque l'ancienne) dans la transaction fournie, compte verrouillé. */
export async function storeCredential(tx: Tx, keyring: Keyring, account: AccountRow, cred: Credential): Promise<CredentialRow> {
  await revokeActive(tx, account.id, account.userId, "replaced");
  const id = randomUUID();
  const apiKey = cred.apiKey;
  const sealed = keyring.seal(encodeCredential(cred), credentialAad({ id, accountId: account.id, userId: account.userId, adapterId: account.adapterId }));
  const [row] = await tx.insert(providerCredentials).values({ id, accountId: account.id, userId: account.userId, last4: last4Of(apiKey), ...sealed }).returning();
  await tx.update(providerAccounts).set({ status: "not_configured", lastErrorCode: null, lastCheckAt: null }).where(eq(providerAccounts.id, account.id));
  return row!;
}

/** Déchiffre la clé active d'un compte. Une clé illisible (clé maîtresse absente ou différente) ne fuit jamais. */
export function openCredential(keyring: Keyring, account: AccountRow, c: CredentialRow): Credential {
  if (!c.ciphertext || !c.iv || !c.authTag) throw new HttpError(409, "credential_revoked", "Clé révoquée");
  return decodeCredential(keyring.open(
    { keyVersion: c.keyVersion, keyFingerprint: c.keyFingerprint, ciphertext: c.ciphertext, iv: c.iv, authTag: c.authTag },
    credentialAad({ id: c.id, accountId: account.id, userId: account.userId, adapterId: account.adapterId }),
  ));
}

/** Vérification de connexion (gratuite, sans génération) ; met à jour l'état du compte. */
export async function checkAccount(db: Database, p: ProvidersContext, account: AccountRow): Promise<{ ok: boolean; error?: ProviderError }> {
  const keyring = requireKeyring(p);
  const adapter = p.registry.get(account.adapterId);
  if (!adapter) throw new HttpError(409, "adapter_unavailable", "Ce fournisseur n'est plus disponible sur ce serveur");
  const cred = await activeCredentialRow(db, account.id, account.userId);
  if (!cred) throw new HttpError(409, "no_credential", "Aucune clé enregistrée pour ce fournisseur");

  let credential: Credential;
  try { credential = openCredential(keyring, account, cred); } catch (e) {
    if (!(e instanceof CredentialDecryptError)) throw e;
    await db.update(providerAccounts).set({ status: "error", lastErrorCode: "credential_unreadable", lastCheckAt: new Date() }).where(eq(providerAccounts.id, account.id));
    throw new HttpError(409, "credential_unreadable", "Clé illisible (clé maîtresse absente ou différente) : enregistre la clé à nouveau");
  }

  let result: { ok: boolean; error?: ProviderError };
  try {
    const h = await adapter.checkConnection(credential);
    result = h.ok ? { ok: true } : { ok: false, error: h.error };
  } catch (err) {
    result = { ok: false, error: safeClassify(adapter, err) };
  }
  const status = result.ok ? "active" : result.error!.code === "quota_exhausted" ? "quota_exhausted" : "error";
  await db.update(providerAccounts)
    .set({ status, lastErrorCode: result.ok ? null : result.error!.code, lastCheckAt: new Date() })
    .where(eq(providerAccounts.id, account.id));
  // Défense en profondeur : le message renvoyé ne peut pas contenir la clé.
  if (result.error) result.error = { ...result.error, message: redactSecret(result.error.message, credential.apiKey) };
  return result;
}

function safeClassify(adapter: GenerationProvider, err: unknown): ProviderError {
  try { return adapter.classifyError(err); } catch { return providerError("unknown"); }
}

/**
 * Clé utilisable pour un fournisseur précis (servira au moteur de génération, phase 4.3).
 * Un compte en erreur d'authentification, révoqué ou sans clé bloque CE fournisseur seulement.
 */
export async function resolveUsableCredential(db: Database, p: ProvidersContext, userId: string, adapterId: string): Promise<{ account: AccountRow | null; credential: Credential }> {
  // Phase 4.6 : moteur LOCAL sans authentification (voix) : aucune clé, aucun compte, rien à déchiffrer.
  if (requireAdapter(p, adapterId).manifest.auth === "none") return { account: null, credential: { apiKey: "" } };
  const keyring = requireKeyring(p);
  const [account] = await db.select().from(providerAccounts)
    .where(and(eq(providerAccounts.userId, userId), eq(providerAccounts.adapterId, adapterId))).limit(1);
  if (!account) throw new HttpError(409, "provider_not_configured", "Fournisseur non configuré");
  if (account.status !== "active") throw new HttpError(409, "provider_blocked", "Fournisseur bloqué : clé absente, refusée ou non vérifiée");
  const cred = await activeCredentialRow(db, account.id, userId);
  if (!cred) throw new HttpError(409, "provider_not_configured", "Fournisseur non configuré");
  try { return { account, credential: openCredential(keyring, account, cred) }; } catch (e) {
    if (e instanceof CredentialDecryptError) throw new HttpError(409, "credential_unreadable", "Clé illisible : enregistre la clé à nouveau");
    throw e;
  }
}

/** Synchronise le catalogue avec les manifestes des adaptateurs présents. Rien n'est supprimé : l'absent devient indisponible. */
export async function syncCatalog(db: Database, registry: Map<string, GenerationProvider>): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(providerModels).set({ available: false, syncedAt: new Date() });
    for (const adapter of registry.values()) {
      const m = adapter.manifest;
      for (const model of m.models) {
        const values = {
          adapterId: m.id, modelId: model.id, kind: model.kind, label: model.label,
          capabilities: { inputs: model.inputs, outputs: model.outputs, async: model.async, ...(model.video ? { video: model.video } : {}), ...(model.voice ? { voice: model.voice } : {}) },
          pricing: model.pricing ? { ...model.pricing } : null, available: true, isSimulated: m.simulated,
          docsUrl: m.docsUrl, verifiedAt: m.verifiedAt ? new Date(m.verifiedAt) : null, syncedAt: new Date(),
        };
        await tx.insert(providerModels).values(values).onConflictDoUpdate({ target: [providerModels.adapterId, providerModels.modelId], set: values });
      }
    }
  });
}

export async function credentialHistory(db: Database, account: AccountRow) {
  return db.select().from(providerCredentials)
    .where(and(eq(providerCredentials.accountId, account.id), eq(providerCredentials.userId, account.userId)))
    .orderBy(desc(providerCredentials.createdAt));
}

