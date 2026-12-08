import type { JsonRpcErrorData } from "../types/index.js";

// ─── Base ─────────────────────────────────────────────────────────────────────

export class OdooError extends Error {
  /**
   * HTTP status of the answer that carried the error. Set for JSON-2 calls,
   * where the status is how Odoo reports an error (401, 403, 404, 422, 500…).
   */
  declare readonly status?: number;

  constructor(
    message: string,
    public readonly code?: number | string,
  ) {
    super(message);
    this.name = "OdooError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ─── RPC / Network ───────────────────────────────────────────────────────────

export class OdooRpcError extends OdooError {
  constructor(
    message: string,
    public readonly rpcCode: number,
    public readonly data?: JsonRpcErrorData,
  ) {
    super(message, rpcCode);
    this.name = "OdooRpcError";
  }

  /** Odoo server-side exception class, e.g. "odoo.exceptions.AccessDenied" */
  get exceptionType(): string | undefined {
    return this.data?.name || this.data?.exception_type;
  }

  /** Server-side debug traceback */
  get debug(): string | undefined {
    return this.data?.debug;
  }
}

export class OdooNetworkError extends OdooError {
  constructor(
    message: string,
    public override readonly cause?: Error,
  ) {
    super(message);
    this.name = "OdooNetworkError";
  }
}

export class OdooTimeoutError extends OdooError {
  constructor(public readonly timeoutMs: number) {
    super(`Request timed out after ${timeoutMs}ms`);
    this.name = "OdooTimeoutError";
  }
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export class OdooAuthenticationError extends OdooError {
  constructor(
    message = "Authentication failed — check credentials or API key",
  ) {
    super(message, "AUTH_FAILED");
    this.name = "OdooAuthenticationError";
  }
}

/** The session cookie is no longer valid: authenticate again. */
export class OdooSessionExpiredError extends OdooAuthenticationError {
  constructor() {
    super("Session expired — re-authenticate");
    this.name = "OdooSessionExpiredError";
  }
}

// ─── ORM ──────────────────────────────────────────────────────────────────────

export class OdooAccessError extends OdooError {
  constructor(
    message: string,
    public readonly model?: string,
  ) {
    super(message, "ACCESS_ERROR");
    this.name = "OdooAccessError";
  }
}

export class OdooValidationError extends OdooError {
  constructor(
    message: string,
    public readonly fields?: string[],
  ) {
    super(message, "VALIDATION_ERROR");
    this.name = "OdooValidationError";
  }
}

export class OdooNotFoundError extends OdooError {
  /** @param message Odoo's own message, when it sent one. */
  constructor(model: string, id: number | number[], message?: string) {
    const ids = Array.isArray(id) ? id.join(", ") : id;
    super(message || `Record(s) not found: ${model}(${ids})`, "NOT_FOUND");
    this.name = "OdooNotFoundError";
  }
}

export class OdooConfigError extends OdooError {
  constructor(message: string) {
    super(message, "CONFIG_ERROR");
    this.name = "OdooConfigError";
  }
}

// ─── Login (OpenID Connect) ──────────────────────────────────────────────────

export type OdooLoginErrorReason =
  | "state_mismatch"
  | "access_denied"
  | "odoo_error"
  | "invalid_client"
  | "invalid_grant"
  | "invalid_id_token"
  | "no_session";

export class OdooLoginError extends OdooError {
  constructor(
    public readonly reason: OdooLoginErrorReason,
    message: string,
  ) {
    super(message, reason);
    this.name = "OdooLoginError";
  }
}

// ─── Factory ─────────────────────────────────────────────────────────────────

/** JSON-RPC error code Odoo uses for an expired or invalid session. */
const SESSION_EXPIRED_CODE = 100;

/**
 * Maps a raw JSON-RPC error to the most specific typed OdooError subclass.
 *
 * Odoo 14+ identifies the exception by its class in `data.name`
 * (e.g. "odoo.exceptions.UserError"); `exception_type` is only read as a
 * fallback, since no supported Odoo version sends it.
 */
export function createOdooError(
  rpcCode: number,
  message: string,
  data?: JsonRpcErrorData,
): OdooError {
  const kind = `${data?.name ?? ""} ${data?.exception_type ?? ""}`;
  const serverMessage = data?.message || message;

  if (/AccessDenied|access_denied/.test(kind)) {
    return new OdooAuthenticationError(serverMessage);
  }

  if (rpcCode === SESSION_EXPIRED_CODE || /SessionExpired/.test(kind)) {
    return new OdooSessionExpiredError();
  }

  if (/AccessError|access_error/.test(kind)) {
    return new OdooAccessError(serverMessage);
  }

  if (/MissingError|missing_error/.test(kind)) {
    return new OdooNotFoundError(
      (data?.context?.["model"] as string) ?? "unknown",
      [],
      data?.message,
    );
  }

  if (
    /UserError|ValidationError|RedirectWarning|user_error|validation_error/.test(
      kind,
    )
  ) {
    return new OdooValidationError(serverMessage);
  }

  return new OdooRpcError(serverMessage, rpcCode, data);
}

/** XML-RPC fault codes of Odoo's `/xmlrpc/2/*` endpoints. */
const FAULT_USER_ERROR = 2;
const FAULT_ACCESS_DENIED = 3;
const FAULT_ACCESS_ERROR = 4;

/**
 * Maps an XML-RPC fault to the most specific typed OdooError subclass.
 *
 * Odoo answers `UserError` (and its `ValidationError` / `RedirectWarning`
 * subclasses) with fault code 2, `AccessDenied` with 3, `AccessError` with 4,
 * and anything else with 1 and the traceback as the fault string.
 */
export function createOdooFaultError(
  faultCode: number | string,
  faultString: string,
): OdooError {
  switch (faultCode) {
    case FAULT_ACCESS_DENIED:
      return new OdooAuthenticationError(faultString);
    case FAULT_ACCESS_ERROR:
      return new OdooAccessError(faultString);
    case FAULT_USER_ERROR:
      return new OdooValidationError(faultString);
  }
  // The traceback's last line reads "<ExceptionClass>: <message>".
  const lastLine = faultString.trim().split("\n").pop()?.trim() ?? "";
  const exceptionClass = /^([\w.]+):/.exec(lastLine)?.[1] ?? "";
  return new OdooRpcError(
    lastLine || "XML-RPC fault",
    typeof faultCode === "number" ? faultCode : -1,
    {
      name: exceptionClass,
      debug: faultString,
      message: lastLine,
      arguments: [],
    },
  );
}

// ─── JSON-2 ──────────────────────────────────────────────────────────────────

/**
 * The body of a JSON-2 error answer, as Odoo's `serialize_exception` writes
 * it: the same fields as JSON-RPC's `error.data`, plus a `timestamp`.
 */
export interface Json2ErrorBody extends JsonRpcErrorData {
  timestamp?: number;
}

/** Statuses a proxy or an overloaded server answers: worth another try. */
const TRANSIENT_STATUSES = new Set([408, 429, 502, 503, 504]);

/**
 * Maps a JSON-2 error answer to the most specific typed OdooError subclass,
 * and sets its `status`.
 *
 * - An Odoo exception the library knows is mapped by its class in
 *   `body.name`, as over JSON-RPC: `AccessDenied` (403) and an invalid key
 *   (401) give `OdooAuthenticationError`, `AccessError` (403)
 *   `OdooAccessError`, `MissingError` (404) `OdooNotFoundError`, `UserError`
 *   and `ValidationError` (422) `OdooValidationError`.
 * - A write made with a read-only API key (Odoo 20, `ro_…`) fails in the
 *   database (500, `ReadOnlySqlTransaction`): `OdooAccessError`.
 * - Otherwise 401 gives `OdooAuthenticationError` and 403 `OdooAccessError`;
 *   an unknown model or method (404), bad arguments (422) and server
 *   exceptions (500) give `OdooRpcError`, with the body as its `data`.
 * - An answer that is not Odoo's JSON (`body` undefined) came from a proxy or
 *   a server without JSON-2: 408, 429, 502, 503 and 504 give
 *   `OdooNetworkError`, which reads retry; any other status `OdooRpcError`.
 */
export function createJson2Error(
  status: number,
  body: Json2ErrorBody | undefined,
  fallbackMessage: string,
): OdooError {
  const message = body?.message || fallbackMessage;
  const named = body ? createOdooError(status, message, body) : undefined;

  let error: OdooError;
  if (named && !(named instanceof OdooRpcError)) {
    error = named;
  } else if (/ReadOnlySqlTransaction/.test(body?.name ?? "")) {
    error = new OdooAccessError(
      `${message.trim()} (a read-only API key cannot change data)`,
    );
  } else if (status === 401) {
    error = new OdooAuthenticationError(message);
  } else if (status === 403) {
    error = new OdooAccessError(message);
  } else if (!body && TRANSIENT_STATUSES.has(status)) {
    error = new OdooNetworkError(message);
  } else {
    error = named ?? new OdooRpcError(message, status);
  }
  (error as { status?: number }).status = status;
  return error;
}
