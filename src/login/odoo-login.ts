import { codeChallenge, randomToken } from "./encoding.js";

import type { OdooVersion } from "../types/index.js";

const DEFAULT_SCOPE = ["openid", "profile", "odoo_session"];
const AUTHORIZE_PATH = "/bbg_auth_provider/authorize";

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

/**
 * Log a user in through Odoo with OpenID Connect and PKCE.
 * `start` builds the address to send the browser to.
 */
export class OdooLogin {
  private readonly config: OdooLoginConfig;

  constructor(config: OdooLoginConfig) {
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
    const origin = (options.browserUrl ?? this.config.url).replace(/\/+$/, "");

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
}
