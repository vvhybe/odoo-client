import { Json2Client } from "./clients/json2.client.js";
import { JsonRpcClient } from "./clients/jsonrpc.client.js";
import { XmlRpcClient } from "./clients/xmlrpc.client.js";
import { OdooConfigError } from "./errors/odoo.errors.js";
import { AuthService } from "./services/auth.service.js";
import { OrmService } from "./services/orm.service.js";

import type {
  OdooConfig,
  OdooServerVersion,
  OdooSession,
} from "./types/index.js";
import type { RetryOptions } from "./utils/retry.js";

const DEFAULTS = {
  protocol: "jsonrpc",
  timeout: 30_000,
  retries: 3,
  retryDelay: 500,
  version: 20,
} as const;

/**
 * Main entry point for the @vvhybe/odoo-client package.
 *
 * @example
 * ```ts
 * const odoo = new OdooConnect({
 *   url: 'https://mycompany.odoo.com',
 *   db: 'mydb',
 *   username: 'admin@example.com',
 *   password: 'secret',
 * });
 *
 * await odoo.authenticate();
 *
 * const partners = await odoo.orm.searchRead('res.partner', [['is_company', '=', true]], {
 *   fields: ['name', 'email', 'phone'],
 *   limit: 20,
 * });
 * ```
 */
export class OdooConnect {
  /** ORM helpers: searchRead, read, create, write, unlink, paginate… */
  readonly orm: OrmService;

  /** Low-level auth: authenticate, getSession, clearSession */
  readonly auth: AuthService;

  /** Direct JSON-RPC client for custom controller calls */
  readonly jsonRpc: JsonRpcClient;

  /** Direct XML-RPC client */
  readonly xmlRpc: XmlRpcClient;

  /** Direct JSON-2 client (Odoo 19+), authenticated by `config.apiKey` */
  readonly json2: Json2Client;

  private readonly config: Required<
    Pick<
      OdooConfig,
      | "url"
      | "db"
      | "protocol"
      | "timeout"
      | "retries"
      | "retryDelay"
      | "version"
    >
  > &
    OdooConfig;

  constructor(userConfig: OdooConfig) {
    if (!userConfig.url) throw new OdooConfigError("config.url is required");
    if (!userConfig.db) throw new OdooConfigError("config.db is required");
    if (userConfig.protocol === "json2") {
      if (!userConfig.apiKey) {
        throw new OdooConfigError(
          "config.apiKey is required with protocol 'json2'",
        );
      }
      if (userConfig.version !== undefined && userConfig.version < 19) {
        throw new OdooConfigError(
          "protocol 'json2' needs Odoo 19 or later: use 'jsonrpc' or 'xmlrpc'",
        );
      }
    }

    this.config = {
      ...DEFAULTS,
      ...userConfig,
      url: userConfig.url.replace(/\/+$/, ""),
    };

    const retryOptions: RetryOptions = {
      retries: this.config.retries,
      retryDelay: this.config.retryDelay,
    };

    this.jsonRpc = new JsonRpcClient(
      this.config.url,
      this.config.timeout,
      retryOptions,
      this.config.version,
    );

    this.xmlRpc = new XmlRpcClient(
      this.config.url,
      this.config.timeout,
      retryOptions,
    );

    this.json2 = new Json2Client(
      this.config.url,
      this.config.timeout,
      retryOptions,
      {
        ...(this.config.apiKey !== undefined && { apiKey: this.config.apiKey }),
        db: this.config.db,
      },
    );

    this.auth = new AuthService(
      this.config,
      this.jsonRpc,
      this.xmlRpc,
      this.json2,
    );

    this.orm = new OrmService(
      this.config,
      this.auth,
      this.jsonRpc,
      this.xmlRpc,
      this.json2,
    );
  }

  // ─── Auth shortcuts ───────────────────────────────────────────────────────

  /**
   * Authenticate and return the session.
   * Call this once before any ORM operations.
   */
  authenticate(): Promise<OdooSession> {
    return this.auth.authenticate();
  }

  /**
   * Returns the current session, or null if not authenticated.
   */
  getSession(): OdooSession | null {
    return this.auth.getSession();
  }

  /**
   * Returns the `session_id` cookie value held after `authenticate()` (or
   * given in `config.session`), so an app can store it. Null if there is none.
   */
  getSessionId(): string | null {
    return this.jsonRpc.getSessionId();
  }

  /**
   * Clears the session. The next ORM call will require re-authentication.
   * Over JSON-2 every call carries the API key, so ORM calls keep working.
   */
  disconnect(): void {
    this.auth.clearSession();
  }

  /**
   * The server's version, without authentication, over the configured
   * protocol: `GET /web/version` (json2), `/web/webclient/version_info`
   * (jsonrpc) or `common.version` (xmlrpc). Retried on network failures.
   */
  async serverVersion(): Promise<OdooServerVersion> {
    if (this.config.protocol === "json2") return this.json2.serverVersion();
    if (this.config.protocol === "xmlrpc") {
      const info = (await this.xmlRpc.version()) as {
        server_version: string;
        server_version_info: (number | string)[];
      };
      return {
        version: info.server_version,
        versionInfo: info.server_version_info,
      };
    }
    return this.jsonRpc.serverVersion();
  }

  // ─── Factory ──────────────────────────────────────────────────────────────

  /**
   * Creates an OdooConnect instance and immediately authenticates.
   *
   * @example
   * const odoo = await OdooConnect.connect({
   *   url: 'https://mycompany.odoo.com',
   *   db: 'mydb',
   *   username: 'admin@example.com',
   *   password: 'secret',
   * });
   */
  static async connect(config: OdooConfig): Promise<OdooConnect> {
    const client = new OdooConnect(config);
    await client.authenticate();
    return client;
  }
}

// ─── Re-exports ───────────────────────────────────────────────────────────────

export * from "./types/index.js";
export * from "./errors/odoo.errors.js";
export { OrmService } from "./services/orm.service.js";
export { AuthService } from "./services/auth.service.js";
export { JsonRpcClient } from "./clients/jsonrpc.client.js";
export { Json2Client } from "./clients/json2.client.js";
export type {
  Json2CallBody,
  Json2ClientOptions,
} from "./clients/json2.client.js";
export { XmlRpcClient } from "./clients/xmlrpc.client.js";
export {
  generateModelTypes,
  generateTypesFile,
  modelInterfaceName,
  TYPEGEN_HEADER,
} from "./typegen/generate.js";
export { OdooLogin } from "./login/odoo-login.js";
export { OdooFleet } from "./fleet/odoo-fleet.js";
export type {
  FleetPing,
  FleetResult,
  FleetSelection,
  FleetTask,
  OdooFleetOptions,
} from "./fleet/odoo-fleet.js";
export type {
  OdooLoginConfig,
  OdooLoginKeep,
  OdooLoginResult,
} from "./login/odoo-login.js";
export type { OdooLoginClaims } from "./login/jwt.js";
