import { browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnError } from "@simplewebauthn/browser";
import type { PublicUser } from "@drama/shared";
import { api, ApiError } from "./api";

export const passkeySupported = () => browserSupportsWebAuthn();

function explain(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof WebAuthnError || err instanceof Error) {
    if (err.name === "NotAllowedError" || err.name === "AbortError") throw new ApiError(0, "cancelled", "Opération annulée");
    if (err.name === "InvalidStateError") throw new ApiError(0, "exists", "Ce téléphone est déjà enregistré");
  }
  throw new ApiError(0, "passkey", "L'empreinte n'a pas fonctionné sur cet appareil");
}

/** Ajoute l'empreinte de cet appareil au compte connecté. */
export async function addPasskey(name: string) {
  try {
    const optionsJSON = await api.post<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/auth/passkeys/register/options");
    const response = await startRegistration({ optionsJSON });
    await api.post("/api/auth/passkeys/register/verify", { response, name });
  } catch (e) {
    explain(e);
  }
}

/** Connexion par empreinte, sans email ni mot de passe. */
export async function loginWithPasskey(): Promise<PublicUser> {
  try {
    const optionsJSON = await api.post<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/auth/passkeys/login/options");
    const response = await startAuthentication({ optionsJSON });
    return (await api.post<{ user: PublicUser }>("/api/auth/passkeys/login/verify", { response })).user;
  } catch (e) {
    explain(e);
  }
}

export function deviceName() {
  const ua = navigator.userAgent;
  const m = ua.match(/;\s*(SM-[A-Z0-9]+|Pixel [^;)]+|iPhone|iPad)/);
  return m?.[1] ? `Téléphone ${m[1]}` : /Android/.test(ua) ? "Téléphone Android" : "Cet appareil";
}
