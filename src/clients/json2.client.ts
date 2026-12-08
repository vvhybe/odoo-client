import {
  createJson2Error,
  OdooNetworkError,
  type Json2ErrorBody,
} from "../errors/odoo.errors.js";
import {
  discardBody,
  isReadMethod,
  safeFetch,
  withRetry,
  type RetryOptions,
} from "../utils/retry.js";

import type { OdooContext, OdooServerVersion } from "../types/index.js";

/**
 * The body of a JSON-2 call: the records in `ids`, the `context`, and every
 * argument of the method by keyword. JSON-2 has no positional arguments.
 */
export interface Json2CallBody {
  /** The records the method runs on. Refused by `@api.model` methods. */
  ids?: number[];
  context?: OdooContext;
  [kwarg: string]: unknown;
}

export interface Json2ClientOptions {
  /** The API key, sent as `Authorization: bearer <key>`. */
  apiKey?: string;
  /** The database, sent as `X-Odoo-Database`. */
  db?: string;
}

/**
 * Client of Odoo's JSON-2 API (Odoo 19+): `POST /json/2/{model}/{method}`,
 * authenticated by an API key on every call. It holds no session: each call
 * stands alone, so there is nothing to refresh or to expire.
 */
export class Json2Client {
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly retryOptions: RetryOptions;
  private readonly apiKey: string | undefined;
  private readonly db: string | undefined;

  constructor(
    baseUrl: string,
    timeout: number,
    retryOptions: RetryOptions,
    options: Json2ClientOptions = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.timeout = timeout;
    this.retryOptions = retryOptions;
    this.apiKey = options.apiKey;
    this.db = options.db;
  }

  /**
   * Calls `model.method` and returns its result (a recordset comes back as
   * its list of ids).
   *
   * @param options.retry retry on network failures and timeouts. Defaults to
   *   whether `method` is one of the ORM's readers: a call that may change
   *   data is sent once. Pass `true` only for a method that is safe to send
   *   twice.
   */
  async call<T = unknown>(
    model: string,
    method: string,
    body: Json2CallBody = {},
    options: { retry?: boolean } = {},
  ): Promise<T> {
    const url = `${this.baseUrl}/json/2/${encodeURIComponent(model)}/${encodeURIComponent(method)}`;
    const retry = options.retry ?? isReadMethod(method);
    const retryOptions = retry
      ? this.retryOptions
      : { ...this.retryOptions, retries: 0 };

    return withRetry(async () => {
      const response = await safeFetch(
        url,
        {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify(body),
          // Stateless: a browser's session cookie must not ride along, as
          // Odoo refuses a session and an X-Odoo-Database that disagree.
          credentials: "omit",
        },
        this.timeout,
      );
      return readAnswer<T>(response, url);
    }, retryOptions);
  }

  /**
   * The server's version, from `GET /web/version` (no authentication).
   * Retried on network failures and timeouts.
   */
  async serverVersion(): Promise<OdooServerVersion> {
    const url = `${this.baseUrl}/web/version`;
    const answer = await withRetry(async () => {
      const response = await safeFetch(
        url,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "omit",
        },
        this.timeout,
      );
      return readAnswer<{ version: string; version_info: (number | string)[] }>(
        response,
        url,
      );
    }, this.retryOptions);
    return { version: answer.version, versionInfo: answer.version_info };
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.apiKey) headers["Authorization"] = `bearer ${this.apiKey}`;
    if (this.db) headers["X-Odoo-Database"] = this.db;
    return headers;
  }
}

/**
 * Reads a JSON-2 answer: the result as JSON on success, a typed error from
 * the status and Odoo's error body otherwise.
 */
async function readAnswer<T>(response: Response, url: string): Promise<T> {
  const where = `HTTP ${response.status} ${response.statusText} on ${url}`;

  if (!response.ok) {
    let body: Json2ErrorBody | undefined;
    if (isJson(response)) body = await readErrorBody(response);
    else discardBody(response);
    // Odoo answers an unknown database with an HTML 404 page.
    const hint =
      !body && response.status === 404
        ? " (check the database name, and that the server runs Odoo 19 or later)"
        : "";
    throw createJson2Error(response.status, body, where + hint);
  }

  if (!isJson(response)) {
    discardBody(response);
    throw new OdooNetworkError(
      `${where}: expected JSON, got ${response.headers.get("content-type") ?? "no content type"}`,
    );
  }
  return (await response.json()) as T;
}

function isJson(response: Response): boolean {
  return /\bjson\b/i.test(response.headers.get("content-type") ?? "");
}

/** Odoo's error body, or undefined when the JSON is something else. */
async function readErrorBody(
  response: Response,
): Promise<Json2ErrorBody | undefined> {
  try {
    const body: unknown = await response.json();
    if (
      body &&
      typeof body === "object" &&
      typeof (body as Json2ErrorBody).name === "string" &&
      typeof (body as Json2ErrorBody).message === "string"
    ) {
      return body as Json2ErrorBody;
    }
  } catch {
    // Not JSON after all: treated as an answer from something other than Odoo.
  }
  return undefined;
}
