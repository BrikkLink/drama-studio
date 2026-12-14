/**
 * Provider Hub (phase 4.1) : fournisseurs disponibles, comptes, clés API chiffrées, vérification, révocation, catalogue.
 * Aucune route ne renvoie une clé, même partiellement au-delà des 4 derniers caractères.
 * Aucune génération n'existe à ce stade.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, asc, eq, providerAccounts, providerCredentials, providerModels, isNull } from "@drama/database";
import { GENERATION_KINDS, confirmSchema, providerAccountCreateSchema, providerCredentialSchema, type ProviderAdapterInfo, type ProviderModelInfo } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError } from "../lib/errors.js";
import {
  credentialFromInput,
  accountInfo, activeCredentialRow, checkAccount, credentialHistory, credentialInfo, ownedAccount, requireAdapter,
  requireKeyring, revokeActive, storeCredential,
} from "../lib/providers.js";

const idParam = z.object({ id: z.string().uuid() });
const strict = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

export async function providerRoutes(app: FastifyInstance, { db, providers }: AppContext) {
  app.addHook("preHandler", requireUser);
  // Aucune réponse du Provider Hub ne doit être conservée par un cache (navigateur, proxy, CDN).
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); reply.header("pragma", "no-cache"); });
  const log = (req: Parameters<typeof logActivity>[1], action: string, accountId: string, meta: Record<string, unknown>) =>
    logActivity(db, req, `provider.${action}`, { entityType: "provider_account", entityId: accountId, meta });

  app.get("/api/providers", async (req) => {
    const user = currentUser(req);
    const accounts = await db.select().from(providerAccounts).where(eq(providerAccounts.userId, user.id));
    const actives = await db.select().from(providerCredentials)
      .where(and(eq(providerCredentials.userId, user.id), isNull(providerCredentials.revokedAt)));
    const adapters: ProviderAdapterInfo[] = [...providers.registry.values()].map(({ manifest: m }) => {
      const acc = accounts.find((a) => a.adapterId === m.id) ?? null;
      return {
        id: m.id, label: m.label, kinds: m.kinds, simulated: m.simulated, docsUrl: m.docsUrl, verifiedAt: m.verifiedAt, auth: m.auth,
        models: m.models.length, credentialFields: m.credentialFields.map((f) => ({ ...f })),
        supportsIdempotency: m.supportsIdempotency, supportsCancel: m.supportsCancel, capabilities: { ...m.capabilities }, limits: { ...m.limits },
        usageTerms: m.usageTerms, notes: [...m.notes],
        evidence: { confirmed: m.evidence.confirmed.map((c) => ({ ...c })), assumptions: [...m.evidence.assumptions] },
        account: acc ? accountInfo(acc, actives.find((c) => c.accountId === acc.id) ?? null) : null,
      };
    });
    return { encryption: providers.keyring ? "ready" : "not_configured", adapters };
  });

  app.get("/api/providers/models", async (req) => {
    const { kind } = z.object({ kind: z.enum(GENERATION_KINDS).optional() }).parse(req.query);
    const rows = await db.select().from(providerModels)
      .where(and(eq(providerModels.available, true), kind ? eq(providerModels.kind, kind) : undefined))
      .orderBy(asc(providerModels.adapterId), asc(providerModels.modelId));
    const items: ProviderModelInfo[] = rows.map((r) => ({
      adapterId: r.adapterId, modelId: r.modelId, kind: r.kind, label: r.label, simulated: r.isSimulated,
      capabilities: r.capabilities as Record<string, unknown>, pricing: (r.pricing as Record<string, unknown> | null) ?? null,
    }));
    return { items };
  });

  /** Active un fournisseur avec sa première clé. */
  app.post("/api/provider-accounts", strict, async (req, reply) => {
    const user = currentUser(req);
    const keyring = requireKeyring(providers);
    const body = providerAccountCreateSchema.parse(req.body);
    const cred = credentialFromInput(requireAdapter(providers, body.adapterId), body);
    const result = await db.transaction(async (tx) => {
      const [created] = await tx.insert(providerAccounts).values({ userId: user.id, adapterId: body.adapterId })
        .onConflictDoNothing({ target: [providerAccounts.userId, providerAccounts.adapterId] }).returning();
      if (!created) throw new HttpError(409, "account_exists", "Ce fournisseur est déjà configuré : remplace sa clé");
      const stored = await storeCredential(tx, keyring, created, cred);
      return { account: created, cred: stored };
    });
    await log(req, "credential.saved", result.account.id, { adapterId: body.adapterId, keyVersion: result.cred.keyVersion });
    const account = await ownedAccount(db, user.id, result.account.id);
    const check = await checkAccount(db, providers, account);
    const fresh = await ownedAccount(db, user.id, account.id);
    reply.code(201);
    return { account: accountInfo(fresh, await activeCredentialRow(db, fresh.id, user.id)), check };
  });

  app.get("/api/provider-accounts/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const account = await ownedAccount(db, user.id, id);
    const history = await credentialHistory(db, account);
    return {
      account: accountInfo(account, history.find((c) => !c.revokedAt) ?? null),
      history: history.map(credentialInfo),
    };
  });

  /** Remplace la clé : l'ancienne est révoquée (chiffré effacé) dans la même transaction. */
  app.post("/api/provider-accounts/:id/credentials", strict, async (req) => {
    const user = currentUser(req);
    const keyring = requireKeyring(providers);
    const { id } = idParam.parse(req.params);
    const body = providerCredentialSchema.parse(req.body);
    const cred = await db.transaction(async (tx) => {
      const account = await ownedAccount(tx, user.id, id, true);
      return storeCredential(tx, keyring, account, credentialFromInput(requireAdapter(providers, account.adapterId), body));
    });
    const account = await ownedAccount(db, user.id, id);
    await log(req, "credential.replaced", id, { adapterId: account.adapterId, keyVersion: cred.keyVersion });
    const check = await checkAccount(db, providers, account);
    const fresh = await ownedAccount(db, user.id, id);
    return { account: accountInfo(fresh, await activeCredentialRow(db, id, user.id)), check };
  });

  app.post("/api/provider-accounts/:id/check", strict, async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const account = await ownedAccount(db, user.id, id);
    const check = await checkAccount(db, providers, account);
    await log(req, "check", id, { adapterId: account.adapterId, ok: check.ok, code: check.error?.code ?? null });
    const fresh = await ownedAccount(db, user.id, id);
    return { account: accountInfo(fresh, await activeCredentialRow(db, id, user.id)), check };
  });

  app.post("/api/provider-accounts/:id/revoke", strict, async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    confirmSchema.parse(req.body ?? {});
    await db.transaction(async (tx) => {
      const account = await ownedAccount(tx, user.id, id, true);
      await revokeActive(tx, account.id, user.id, "revoked_by_user");
      await tx.update(providerAccounts).set({ status: "not_configured", lastErrorCode: null }).where(eq(providerAccounts.id, account.id));
    });
    const account = await ownedAccount(db, user.id, id);
    await log(req, "credential.revoked", id, { adapterId: account.adapterId });
    return { account: accountInfo(account, null) };
  });
}
