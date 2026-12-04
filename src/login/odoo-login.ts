import { OdooConfigError, OdooLoginError } from "../errors/odoo.errors.js";
import { OdooConnect } from "../index.js";
import { discardBody, safeFetch } from "../utils/retry.js";
import { codeChallenge, randomToken } from "./encoding.js";
import { verifyIdToken } from "./jwt.js";

import type { OdooSession, OdooVersion } from "../types/index.js";
import type { OdooLoginClaims } from "./jwt.js";

const DEFAULT_SCOPE = ["openid", "profile", "odoo_session"];
const AUTHORIZE_PATH = "/bbg_auth_provider/authorize";
const TOKEN_PATH = "/bbg_auth_provider/token";
const JWKS_PATH = "/bbg_auth_provider/jwks";
const DEFAULT_TIMEOUT = 30_000;
/**
 * The login's answers belong to one login: a framework's fetch cache
 * (Next.js) must never keep them, or one user's `/web/login` session cookie
 * could go to another.
 */
const NO_STORE: RequestCache = "no-store";

/** An Odoo address without its trailing slash(es). */
function trimUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export interface OdooLoginConfig {
  /** Odoo address the server reaches (token and JWKS calls). */
  url: string;
  /** Needed when the Odoo serves several databases. */
  db?: string;
  clientId: string;
  clientSecret: string;
  /** Return address registered for the app in Odoo. */
  redirectUri: string;
  /** Default: `["openid", "profile", "odoo_session"]`. */
  scope?: string[];
  timeout?: number;
  version?: OdooVersion;
}

/** Values the app keeps between `start` and the callback. */
export interface OdooLoginKeep {
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** What `finish` gives back once Odoo's answer is checked. */
export interface OdooLoginResult {
  claims: OdooLoginClaims;
  /** The access token, for `userinfo`. */
  accessToken: string;
  /** The Odoo session, when the `odoo_session` scope was granted. */
  session: OdooSession | null;
  /** A client already logged in with `session`, or null. */
  odoo: OdooConnect | null;
}

/** The `session_id` Odoo sets in its `Set-Cookie` headers, if any. */
function readSessionCookie(headers: Headers): string | null {
  const lines =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie") ?? ""];
  for (const line of lines) {
    const match = /(?:^|[\s,;])session_id=([^;,\s]+)/.exec(line);
    if (match) return match[1]!;
  }
  return null;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Odoo's session ids are url-safe base64: nothing else goes in a cookie. */
const SESSION_ID = /^[A-Za-z0-9_-]+$/;

/**
 * The `odoo_session` of the token answer as an `OdooSession`. It is not
 * signed, so it must name the database the app expects and the user the
 * signed ID token names.
 */
function readOdooSession(
  granted: unknown,
  claims: OdooLoginClaims,
  db: string | undefined,
): OdooSession {
  const odooSession = asRecord(granted);
  const id = odooSession?.["id"];
  const sessionDb = odooSession?.["db"];
  const uid = odooSession?.["uid"];
  if (
    typeof id !== "string" ||
    !SESSION_ID.test(id) ||
    !isFilledString(sessionDb) ||
    typeof uid !== "number" ||
    !Number.isInteger(uid) ||
    uid <= 0
  ) {
    throw new OdooLoginError("no_session", "Odoo's session is malformed");
  }
  if (db && sessionDb !== db) {
    throw new OdooLoginError(
      "no_session",
      "Odoo's session is for another database",
    );
  }
  if (uid !== Number(claims.sub)) {
    throw new OdooLoginError(
      "no_session",
      "Odoo's session is for another user than the ID token's",
    );
  }
  return {
    uid,
    db: sessionDb,
    username: claims.preferred_username ?? "",
    sessionId: id,
  };
}

/** Longest part of the `error` parameter put in a message. */
const ERROR_SHOWN_MAX = 64;

/**
 * The `error` parameter as it may go in a message: anyone can set it, so
 * only the characters RFC 6749 allows in an error code (%x20-21 / %x23-5B /
 * %x5D-7E) are kept, which also keeps line breaks out of logs.
 */
function showableError(error: string): string {
  return error
    .replace(/[^\x20\x21\x23-\x5b\x5d-\x7e]/g, "")
    .slice(0, ERROR_SHOWN_MAX);
}

function isFilledString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Whether `value` is an absolute `http:` or `https:` URL. */
function isHttpUrl(value: unknown): boolean {
  if (!isFilledString(value)) return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Whether `value` is a `keep` from `start()`: three non-empty strings. */
function isKeep(value: unknown): value is OdooLoginKeep {
  const keep = asRecord(value);
  return (
    keep !== null &&
    isFilledString(keep["state"]) &&
    isFilledString(keep["nonce"]) &&
    isFilledString(keep["codeVerifier"])
  );
}

/**
 * Log a user in through Odoo with OpenID Connect and PKCE.
 * `start` builds the address to send the browser to; `finish` checks what
 * comes back and gives the claims and, when allowed, an Odoo session.
 */
export class OdooLogin {
  private readonly config: OdooLoginConfig;
  /** Public keys already fetched, by `kid`. */
  private readonly keys = new Map<string, JsonWebKey>();

  /** Throws `OdooConfigError` for a config it cannot use. */
  constructor(config: OdooLoginConfig) {
    if (!isHttpUrl(config.url)) {
      throw new OdooConfigError(
        "config.url must be an absolute http or https URL",
      );
    }
    for (const name of ["clientId", "clientSecret", "redirectUri"] as const) {
      if (!isFilledString(config[name])) {
        throw new OdooConfigError(`config.${name} is required`);
      }
    }
    if (!isHttpUrl(config.redirectUri)) {
      throw new OdooConfigError(
        "config.redirectUri must be an absolute http or https URL",
      );
    }
    this.config = config;
  }

  /**
   * @param options.browserUrl Odoo address the user's browser reaches, when
   *   it differs from `config.url`.
   */
  async start(
    options: { browserUrl?: string } = {},
  ): Promise<{ url: string; keep: OdooLoginKeep }> {
    const keep: OdooLoginKeep = {
      state: await randomToken(32),
      nonce: await randomToken(32),
      codeVerifier: await randomToken(32),
    };

    const authorize = new URLSearchParams({
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: (this.config.scope ?? DEFAULT_SCOPE).join(" "),
      state: keep.state,
      nonce: keep.nonce,
      code_challenge: await codeChallenge(keep.codeVerifier),
      code_challenge_method: "S256",
    });
    const authorizeTarget = `${AUTHORIZE_PATH}?${authorize.toString()}`;
    const origin = trimUrl(options.browserUrl ?? this.config.url);

    if (!this.config.db) {
      return { url: `${origin}${authorizeTarget}`, keep };
    }
    // Odoo's /web/login only follows local redirects, so pass a path.
    const login = new URLSearchParams({
      db: this.config.db,
      redirect: authorizeTarget,
    });
    return { url: `${origin}/web/login?${login.toString()}`, keep };
  }

  /**
   * Handle the callback: check `expected` and `state` first, then Odoo's
   * `error`; swap the code; check the ID token.
   * Throws `OdooLoginError` for every refusal, and `OdooNetworkError` or
   * `OdooTimeoutError` when Odoo cannot be reached.
   */
  async finish(input: {
    code: string | null;
    state: string | null;
    error?: string | null;
    expected: OdooLoginKeep;
  }): Promise<OdooLoginResult> {
    const { expected } = input;
    if (!isKeep(expected)) {
      // For example a seal that failed to open: iron-session gives `{}`.
      throw new OdooLoginError(
        "state_mismatch",
        "The values kept from start() are missing",
      );
    }
    // The state before the error: a forged `?error=` link must not read as
    // Odoo's answer.
    if (!input.state || input.state !== expected.state) {
      throw new OdooLoginError("state_mismatch", "The state does not match");
    }
    if (input.error === "access_denied") {
      throw new OdooLoginError("access_denied", "The user was not let in");
    }
    if (input.error) {
      const shown = showableError(input.error);
      throw new OdooLoginError(
        "odoo_error",
        shown ? `Odoo answered: ${shown}` : "Odoo answered with an error",
      );
    }
    if (!input.code) {
      throw new OdooLoginError("odoo_error", "Odoo sent no code");
    }

    const { config } = this;
    const url = trimUrl(config.url);
    const timeout = config.timeout ?? DEFAULT_TIMEOUT;
    const cookie = await this.openDatabase(url, timeout);
    const cookieHeader: Record<string, string> = cookie
      ? { Cookie: `session_id=${cookie}` }
      : {};

    const tokens = await this.exchange(
      url,
      timeout,
      input.code,
      expected,
      cookieHeader,
    );
    const idToken = tokens["id_token"];
    const accessToken = tokens["access_token"];
    if (typeof idToken !== "string" || typeof accessToken !== "string") {
      throw new OdooLoginError("odoo_error", "Odoo sent no tokens");
    }

    let refetched = false;
    const claims = await verifyIdToken(idToken, {
      issuer: new URL(url).origin,
      audience: config.clientId,
      nonce: expected.nonce,
      key: async (kid) => {
        if (!this.keys.has(kid) && !refetched) {
          // An unseen kid: Odoo may have rotated its key. Ask once.
          refetched = true;
          await this.fetchKeys(url, timeout, cookieHeader);
        }
        return this.keys.get(kid) ?? null;
      },
    });

    const granted = tokens["odoo_session"];
    if (granted === undefined || granted === null) {
      return { claims, accessToken, session: null, odoo: null };
    }
    const session = readOdooSession(granted, claims, config.db);
    const odoo = new OdooConnect({
      url,
      db: session.db,
      session,
      ...(config.timeout !== undefined && { timeout: config.timeout }),
      ...(config.version !== undefined && { version: config.version }),
    });
    return { claims, accessToken, session, odoo };
  }

  /** Names the database, so Odoo's cookie is the one of that database. */
  private async openDatabase(
    url: string,
    timeout: number,
  ): Promise<string | null> {
    if (!this.config.db) return null;
    const response = await safeFetch(
      `${url}/web/login?${new URLSearchParams({ db: this.config.db }).toString()}`,
      { method: "GET", redirect: "manual", cache: NO_STORE },
      timeout,
    );
    // Only the cookie counts: let the body go, without waiting on it.
    discardBody(response);
    return readSessionCookie(response.headers);
  }

  private async exchange(
    url: string,
    timeout: number,
    code: string,
    expected: OdooLoginKeep,
    cookie: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const { clientId, clientSecret, redirectUri } = this.config;
    const response = await safeFetch(
      `${url}${TOKEN_PATH}`,
      {
        method: "POST",
        // It carries the secret and the code: never send them on elsewhere.
        redirect: "error",
        cache: NO_STORE,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`,
          ...cookie,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: expected.codeVerifier,
        }).toString(),
      },
      timeout,
    );
    const body = asRecord(await readJson(response));
    if (response.status === 401) {
      throw new OdooLoginError("invalid_client", "Odoo refused the client");
    }
    if (response.status === 400 && typeof body?.["error"] === "string") {
      throw new OdooLoginError(
        "invalid_grant",
        `Odoo refused the code: ${body["error"]}`,
      );
    }
    if (!response.ok || !body) {
      throw new OdooLoginError(
        "odoo_error",
        `Odoo's token call failed (${response.status})`,
      );
    }
    return body;
  }

  /**
   * Fetches Odoo's public keys. An answer that is not a key list is an
   * outage, not a forgery: it is `odoo_error`. A list without the token's
   * `kid` stays the ID token's fault (`invalid_id_token`).
   */
  private async fetchKeys(
    url: string,
    timeout: number,
    cookie: Record<string, string>,
  ): Promise<void> {
    const response = await safeFetch(
      `${url}${JWKS_PATH}`,
      { method: "GET", headers: cookie, cache: NO_STORE },
      timeout,
    );
    const keys = asRecord(await readJson(response))?.["keys"];
    if (!response.ok || !Array.isArray(keys)) {
      throw new OdooLoginError(
        "odoo_error",
        `Odoo's signing keys could not be fetched (${response.status})`,
      );
    }
    for (const entry of keys) {
      const key = asRecord(entry);
      if (key && typeof key["kid"] === "string") {
        this.keys.set(key["kid"], key as JsonWebKey);
      }
    }
  }
}
