import { OdooNetworkError, OdooTimeoutError } from "../errors/odoo.errors.js";

export interface RetryOptions {
  retries: number;
  retryDelay: number;
  /** Called before each retry attempt */
  onRetry?: (attempt: number, error: Error) => void;
}

/**
 * ORM methods that only read. Only these are retried: a call that may change
 * data is sent once, because after a lost response Odoo may already have
 * applied it, and sending it again would apply it twice.
 */
const READ_METHODS = new Set([
  "search_read",
  "search",
  "search_count",
  "read",
  "read_group",
  "formatted_read_group",
  "name_search",
  "name_get",
  "fields_get",
  "default_get",
  "web_search_read",
  "web_read",
  "web_read_group",
]);

/** Whether `method` only reads, so a call to it is safe to send again. */
export function isReadMethod(method: string): boolean {
  return READ_METHODS.has(method);
}

/**
 * Whether `error` is a transport failure (the request may not have reached
 * Odoo). An error Odoo returned is its answer: sending again gives the same.
 */
function isTransportFailure(error: Error): boolean {
  return error instanceof OdooNetworkError || error instanceof OdooTimeoutError;
}

/**
 * Runs `fn` with exponential backoff retries on transport failures only.
 * Errors returned by Odoo (access, validation, authentication…) are thrown
 * at once. Callers pass `retries: 0` for calls that may change data.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions,
): Promise<T> {
  let lastError: Error = new Error("Unknown error");

  for (let attempt = 0; attempt <= opts.retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (!isTransportFailure(lastError)) {
        throw lastError;
      }

      if (attempt < opts.retries) {
        const delay = opts.retryDelay * 2 ** attempt;
        opts.onRetry?.(attempt + 1, lastError);
        await sleep(delay);
      }
    }
  }

  throw lastError;
}

/**
 * Wraps a promise with a timeout.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timeoutHandle: ReturnType<typeof setTimeout>;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(
      () => reject(new OdooTimeoutError(timeoutMs)),
      timeoutMs,
    );
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutHandle!);
  }
}

/**
 * A signal that aborts when any of `signals` does: `AbortSignal.any` where
 * the runtime has it (Node 18.17 and 20.3 on), else the same by hand.
 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), {
      once: true,
      signal: controller.signal,
    });
  }
  return controller.signal;
}

/**
 * Wraps fetch calls to convert network errors into OdooNetworkError.
 *
 * Calls ask for `cache: "no-store"` unless `options` names a cache mode:
 * they carry a user's Odoo session, so their answers must never land in a
 * framework's shared fetch cache (Next.js's Data Cache persists to disk).
 *
 * The timeout covers reaching the answer's headers, not reading its body.
 * When it fires, the request is aborted rather than only given up on, so a
 * late answer is never left unread. Every call carries an abort signal (the
 * caller's one too, when given), which also keeps Next.js's fetch from
 * de-duplicating it: that de-duplication tees GET answers.
 */
export async function safeFetch(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const signal = options.signal
    ? anySignal([options.signal, controller.signal])
    : controller.signal;
  try {
    return await withTimeout(
      fetch(url, { cache: "no-store", ...options, signal }),
      timeoutMs,
    );
  } catch (error) {
    if (error instanceof OdooTimeoutError) {
      controller.abort(error);
      throw error;
    }
    const cause = error instanceof Error ? error : undefined;
    throw new OdooNetworkError(
      `Network request failed: ${hideUrlCredentials(cause?.message ?? String(error))}`,
      cause,
    );
  }
}

/**
 * Lets go of the body of an answer that will not be read, without waiting.
 * Never await the cancel: when the body is one branch of a tee (Next.js keeps
 * the other for its fetch de-duplication), cancelling settles only once the
 * other branch is read or cancelled too, which may be minutes away.
 */
export function discardBody(response: Response): void {
  try {
    response.body?.cancel().catch(() => {});
  } catch {
    // Not a stream: nothing to free.
  }
}

/** Replaces `user:password@` in any URL of `text` with `***@`. */
function hideUrlCredentials(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
