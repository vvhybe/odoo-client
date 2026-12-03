import { OdooLoginError } from "../errors/odoo.errors.js";
import { base64UrlDecode, getWebCrypto } from "./encoding.js";

export interface OdooLoginClaims {
  iss: string;
  sub: string;
  aud: string;
  exp: number;
  iat: number;
  nonce?: string;
  name?: string;
  preferred_username?: string;
  locale?: string;
  zoneinfo?: string;
  email?: string;
  email_verified?: boolean;
  updated_at?: number;
}

export interface VerifyIdTokenOptions {
  /** The public key for a `kid`, or null when there is none. */
  key: (kid: string) => Promise<JsonWebKey | null>;
  issuer: string;
  audience: string;
  nonce: string;
  /** Seconds since the epoch. Default: now. */
  now?: number;
  /** Clock leeway in seconds. Default: 60. */
  leeway?: number;
}

const DEFAULT_LEEWAY = 60;
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

function refuse(message: string): never {
  throw new OdooLoginError("invalid_id_token", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeJson(part: string, what: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(base64UrlDecode(part)));
  } catch {
    return refuse(`ID token ${what} is not valid`);
  }
  if (!isRecord(value)) return refuse(`ID token ${what} is not an object`);
  return value;
}

/**
 * Checks an RS256 ID token: signature, `iss`, `aud`, `exp` and `nonce`.
 * Throws `OdooLoginError("invalid_id_token")` on any failure, and when
 * `options.nonce` is not a non-empty string.
 */
export async function verifyIdToken(
  token: string,
  options: VerifyIdTokenOptions,
): Promise<OdooLoginClaims> {
  // Without it, a token without `nonce` would match an undefined one.
  if (typeof options.nonce !== "string" || options.nonce === "") {
    return refuse("No nonce to check the ID token against");
  }
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3 || parts.some((part) => part === "")) {
    return refuse("ID token is not a JWT");
  }
  const [headerPart, payloadPart, signaturePart] = parts as [
    string,
    string,
    string,
  ];

  const header = decodeJson(headerPart, "header");
  if (header["alg"] !== "RS256") {
    return refuse("ID token is not signed with RS256");
  }
  const kid = header["kid"];
  if (typeof kid !== "string" || kid === "") {
    return refuse("ID token has no key id");
  }

  const jwk = await options.key(kid);
  if (!jwk) return refuse("ID token is signed with an unknown key");

  let valid: boolean;
  try {
    const crypto = await getWebCrypto();
    const key = await crypto.subtle.importKey("jwk", jwk, ALGORITHM, false, [
      "verify",
    ]);
    valid = await crypto.subtle.verify(
      ALGORITHM,
      key,
      base64UrlDecode(signaturePart),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
  } catch {
    return refuse("ID token signature cannot be checked");
  }
  if (!valid) return refuse("ID token signature is wrong");

  const claims = decodeJson(payloadPart, "payload");
  const { iss, sub, aud, exp, iat, nonce } = claims;
  if (typeof iss !== "string" || iss !== options.issuer) {
    return refuse(
      `ID token issuer is ${JSON.stringify(iss)}, expected ${JSON.stringify(options.issuer)}`,
    );
  }
  if (typeof sub !== "string" || sub === "") {
    return refuse("ID token has no subject");
  }
  if (aud !== options.audience) {
    return refuse("ID token is for another client");
  }
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return refuse("ID token has no expiry");
  }
  if (typeof iat !== "number" || !Number.isFinite(iat)) {
    return refuse("ID token has no issue time");
  }
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (exp + (options.leeway ?? DEFAULT_LEEWAY) < now) {
    return refuse("ID token has expired");
  }
  if (nonce !== options.nonce) {
    return refuse("ID token nonce does not match");
  }

  return claims as unknown as OdooLoginClaims;
}
