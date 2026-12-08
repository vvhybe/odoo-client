import { createOdooError, OdooNetworkError } from "../errors/odoo.errors.js";
import {
  discardBody,
  isReadMethod,
  safeFetch,
  withRetry,
  type RetryOptions,
} from "../utils/retry.js";

import type {
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcParams,
  OdooServerVersion,
} from "../types/index.js";

let _idCounter = 1;

export class JsonRpcClient {
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly retryOptions: RetryOptions;
  private readonly version: number;
  /** Cookie-based session id set after authenticate */
  private sessionCookies: string = "";

  constructor(
    baseUrl: string,
    timeout: number,
    retryOptions: RetryOptions,
    version: number = 20,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.timeout = timeout;
    this.retryOptions = retryOptions;
    this.version = version;
  }

  // ─── Core call ────────────────────────────────────────────────────────────

  /**
   * Posts a JSON-RPC call to `path`.
   * @param options.retry retry on network failures and timeouts. Off by
   *   default: only pass `true` for calls that do not change data.
   */
  async call<T = unknown>(
    path: string,
    params: JsonRpcParams,
    options: { retry?: boolean } = {},
  ): Promise<T> {
    const body: JsonRpcRequest = {
      jsonrpc: "2.0",
      method: "call",
      id: _idCounter++,
      params,
    };

    const url = `${this.baseUrl}${path}`;

    const retryOptions = this.retryOptionsFor(options.retry ?? false);
    return withRetry(async () => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };

      if (this.sessionCookies) {
        headers["Cookie"] = this.sessionCookies;
      }

      const response = await safeFetch(
        url,
        {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          credentials: "include",
        },
        this.timeout,
      );

      if (!response.ok) {
        discardBody(response);
        throw new OdooNetworkError(
          `HTTP ${response.status} ${response.statusText} on ${url}`,
        );
      }

      // Capture set-cookie for Node.js environments
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) {
        this.sessionCookies = setCookie
          .split(",")
          .map((c) => c.split(";")[0]!.trim())
          .join("; ");
      }

      const json = (await response.json()) as JsonRpcResponse<T>;

      if (json.error) {
        throw createOdooError(
          json.error.code,
          json.error.message,
          json.error.data,
        );
      }

      return json.result as T;
    }, retryOptions);
  }

  private retryOptionsFor(retry: boolean): RetryOptions {
    return retry ? this.retryOptions : { ...this.retryOptions, retries: 0 };
  }

  // ─── Convenience wrappers ─────────────────────────────────────────────────

  /** /web/session/authenticate */
  async sessionAuthenticate<T>(params: JsonRpcParams): Promise<T> {
    return this.call<T>("/web/session/authenticate", params, { retry: true });
  }

  /**
   * Standard ORM calls via call_kw.
   * - Odoo ≤16: `/web/dataset/call_kw`
   * - Odoo 17+: `/web/dataset/call_kw/{model}/{method}`
   *
   * @param options.retry retry on network failures and timeouts. Defaults to
   *   whether `method` is one of the ORM's readers.
   */
  async callKw<T>(
    model: string,
    method: string,
    args: unknown[],
    kwargs: Record<string, unknown> = {},
    options: { retry?: boolean } = {},
  ): Promise<T> {
    const path =
      this.version >= 16
        ? `/web/dataset/call_kw/${model}/${method}`
        : "/web/dataset/call_kw";

    return this.call<T>(
      path,
      { model, method, args, kwargs },
      { retry: options.retry ?? isReadMethod(method) },
    );
  }

  /**
   * Dedicated search_read endpoint (Odoo ≤16 only).
   * On Odoo 17+ this endpoint no longer exists; use callKw('search_read') instead.
   */
  async searchRead<T>(params: JsonRpcParams): Promise<T> {
    return this.call<T>("/web/dataset/search_read", params, { retry: true });
  }

  /** The server's version, from `/web/webclient/version_info`. */
  async serverVersion(): Promise<OdooServerVersion> {
    const info = await this.call<{
      server_version: string;
      server_version_info: (number | string)[];
    }>("/web/webclient/version_info", {}, { retry: true });
    return {
      version: info.server_version,
      versionInfo: info.server_version_info,
    };
  }

  /** Generic path — for advanced / custom controller calls. Not retried. */
  async callPath<T>(path: string, params: JsonRpcParams): Promise<T> {
    return this.call<T>(path, params);
  }

  setSessionCookies(cookies: string): void {
    this.sessionCookies = cookies;
  }

  /** The `session_id` cookie value this client holds, or null. */
  getSessionId(): string | null {
    for (const cookie of this.sessionCookies.split(";")) {
      const [name, ...value] = cookie.trim().split("=");
      if (name === "session_id") return value.join("=") || null;
    }
    return null;
  }

  clearSession(): void {
    this.sessionCookies = "";
  }
}
