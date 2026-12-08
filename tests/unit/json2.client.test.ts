import { afterEach, describe, expect, it, vi } from "vitest";

import { Json2Client } from "../../src/clients/json2.client.js";
import {
  createJson2Error,
  OdooAccessError,
  OdooAuthenticationError,
  OdooError,
  OdooNetworkError,
  OdooNotFoundError,
  OdooRpcError,
  OdooSessionExpiredError,
  OdooTimeoutError,
  OdooValidationError,
} from "../../src/errors/odoo.errors.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const BASE_URL = "https://shop.example.com";
const JSON_TYPE = "application/json; charset=utf-8";

/** An answer as Odoo 20 sends it; a plain object, like the other tests. */
function answer(
  status: number,
  body: unknown,
  contentType: string | null = JSON_TYPE,
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERROR",
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? contentType : null,
    },
    json: async () =>
      typeof body === "string" ? JSON.parse(body) : structuredClone(body),
    body: { cancel: vi.fn(() => Promise.resolve()) },
  };
}

/** An error body as Odoo's serialize_exception writes it (seen on Odoo 20). */
function odooError(name: string, message: string, status?: number) {
  return {
    name,
    message,
    arguments: status ? [message, status] : [message],
    timestamp: 1796726561,
    context: {},
    debug: "Traceback (most recent call last):\n…",
  };
}

function stubFetch(...answers: unknown[]) {
  const fetchMock = vi.fn();
  for (const a of answers) fetchMock.mockResolvedValueOnce(a);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function makeClient(options = { apiKey: "secret-key", db: "shop" }) {
  return new Json2Client(
    BASE_URL,
    5000,
    { retries: 2, retryDelay: 1 },
    options,
  );
}

afterEach(() => vi.unstubAllGlobals());

// ─── Request shape ───────────────────────────────────────────────────────────

describe("Json2Client.call", () => {
  it("posts to /json/2/{model}/{method} with the key, the database and the body", async () => {
    const fetchMock = stubFetch(answer(200, [{ id: 3, name: "Admin" }]));

    const result = await makeClient().call("res.partner", "search_read", {
      domain: [["id", "<", 4]],
      fields: ["name"],
      context: { lang: "fr_FR" },
    });

    expect(result).toEqual([{ id: 3, name: "Admin" }]);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://shop.example.com/json/2/res.partner/search_read");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: "bearer secret-key",
      "X-Odoo-Database": "shop",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      domain: [["id", "<", 4]],
      fields: ["name"],
      context: { lang: "fr_FR" },
    });
    // Stateless: a browser's session cookie must not ride along.
    expect(init.credentials).toBe("omit");
    expect(init.cache).toBe("no-store");
  });

  it("sends no Authorization or X-Odoo-Database header when not configured", async () => {
    const fetchMock = stubFetch(answer(200, 1));
    await makeClient({} as never).call("res.partner", "search_count", {});
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "application/json",
    });
  });

  it("encodes the model and method into the path", async () => {
    const fetchMock = stubFetch(answer(200, null));
    await makeClient().call("x/y", "a b");
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://shop.example.com/json/2/x%2Fy/a%20b",
    );
  });

  it("returns a null result as null", async () => {
    stubFetch(answer(200, null));
    expect(await makeClient().call("res.partner", "action_x")).toBeNull();
  });
});

describe("Json2Client.serverVersion", () => {
  it("reads GET /web/version", async () => {
    const fetchMock = stubFetch(
      answer(200, {
        version_info: [20, 0, 0, "final", 0, ""],
        version: "20.0-20261203",
      }),
    );
    expect(await makeClient().serverVersion()).toEqual({
      version: "20.0-20261203",
      versionInfo: [20, 0, 0, "final", 0, ""],
    });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://shop.example.com/web/version");
    expect(init.method).toBe("GET");
  });
});

// ─── Errors ──────────────────────────────────────────────────────────────────

describe("Json2Client errors", () => {
  it.each([
    [
      "an invalid key",
      401,
      odooError("werkzeug.exceptions.Unauthorized", "Invalid apikey", 401),
      OdooAuthenticationError,
    ],
    [
      "AccessDenied",
      403,
      odooError("odoo.exceptions.AccessDenied", "Access Denied"),
      OdooAuthenticationError,
    ],
    [
      "AccessError",
      403,
      odooError(
        "odoo.exceptions.AccessError",
        "You are not allowed to create 'Country' (res.country) records.",
      ),
      OdooAccessError,
    ],
    [
      "MissingError",
      404,
      odooError(
        "odoo.exceptions.MissingError",
        "Record does not exist or has been deleted.",
      ),
      OdooNotFoundError,
    ],
    [
      "ValidationError",
      422,
      odooError(
        "odoo.exceptions.ValidationError",
        "You cannot create recursive Partner hierarchies.",
      ),
      OdooValidationError,
    ],
    [
      "UserError",
      422,
      odooError("odoo.exceptions.UserError", "Refused"),
      OdooValidationError,
    ],
    [
      "RedirectWarning (500 in Odoo 20)",
      500,
      odooError(
        "odoo.exceptions.RedirectWarning",
        "You cannot delete contacts linked to an active user.",
      ),
      OdooValidationError,
    ],
    [
      "an unknown model",
      404,
      odooError(
        "werkzeug.exceptions.NotFound",
        "the model 'res.nomodel' does not exist",
        404,
      ),
      OdooRpcError,
    ],
    [
      "ids sent to an @api.model method",
      422,
      odooError(
        "werkzeug.exceptions.UnprocessableEntity",
        "cannot call res.partner.search_count with ids",
        422,
      ),
      OdooRpcError,
    ],
    [
      "a server exception (bad field)",
      500,
      odooError(
        "builtins.ValueError",
        "Invalid field 'nope_field' on 'res.partner'",
      ),
      OdooRpcError,
    ],
    [
      "an unnamed 403",
      403,
      odooError("werkzeug.exceptions.Forbidden", "Forbidden", 403),
      OdooAccessError,
    ],
  ])(
    "maps %s (HTTP %i) to its typed error, keeping the status",
    async (_label, status, body, Cls) => {
      stubFetch(answer(status, body));
      const error = (await makeClient()
        .call("res.partner", "write", { ids: [1], vals: {} })
        .catch((e: unknown) => e)) as OdooError;
      expect(error).toBeInstanceOf(Cls);
      expect(error.status).toBe(status);
      expect(error.message).toBe(body.message);
    },
  );

  it("keeps the exception class and traceback on OdooRpcError", async () => {
    stubFetch(answer(500, odooError("builtins.ValueError", "Invalid field")));
    const error = (await makeClient()
      .call("res.partner", "search_read", {})
      .catch((e: unknown) => e)) as OdooRpcError;
    expect(error.exceptionType).toBe("builtins.ValueError");
    expect(error.debug).toContain("Traceback");
    expect(error.rpcCode).toBe(500);
  });

  it("explains Odoo's HTML 404 for an unknown database", async () => {
    stubFetch(
      answer(404, "<!DOCTYPE html><title>Not Found</title>", "text/html"),
    );
    const error = (await makeClient()
      .call("res.partner", "search_count", {})
      .catch((e: unknown) => e)) as OdooRpcError;
    expect(error).toBeInstanceOf(OdooRpcError);
    expect(error.status).toBe(404);
    expect(error.message).toContain("HTTP 404");
    expect(error.message).toContain("check the database name");
  });

  it("treats a JSON answer that is not Odoo's error as not Odoo's", async () => {
    stubFetch(answer(404, { error: "nope" }));
    const error = (await makeClient()
      .call("res.partner", "search_count", {}, { retry: false })
      .catch((e: unknown) => e)) as OdooRpcError;
    expect(error).toBeInstanceOf(OdooRpcError);
    expect(error.message).toContain("HTTP 404 ERROR on");
  });

  it("throws OdooNetworkError for a 200 that is not JSON", async () => {
    stubFetch(answer(200, "<html>", "text/html"));
    await expect(
      makeClient().call("res.partner", "create", { vals_list: [{}] }),
    ).rejects.toBeInstanceOf(OdooNetworkError);
  });
});

describe("createJson2Error", () => {
  it.each([408, 429, 502, 503, 504])(
    "makes a non-Odoo %i an OdooNetworkError (worth another try)",
    (status) => {
      const error = createJson2Error(status, undefined, `HTTP ${status}`);
      expect(error).toBeInstanceOf(OdooNetworkError);
      expect(error.status).toBe(status);
    },
  );

  it("maps a non-Odoo 401 to OdooAuthenticationError", () => {
    expect(createJson2Error(401, undefined, "HTTP 401")).toBeInstanceOf(
      OdooAuthenticationError,
    );
  });

  it("maps an Odoo 503 by its name, not as a network error", () => {
    const error = createJson2Error(
      503,
      odooError("odoo.exceptions.ConcurrencyError", "Try again"),
      "HTTP 503",
    );
    expect(error).toBeInstanceOf(OdooRpcError);
  });

  it("maps a write made with a read-only key (Odoo 20) to OdooAccessError", () => {
    const error = createJson2Error(
      500,
      odooError(
        "psycopg2.errors.ReadOnlySqlTransaction",
        "cannot execute INSERT in a read-only transaction\n",
      ),
      "HTTP 500",
    );
    expect(error).toBeInstanceOf(OdooAccessError);
    expect(error.message).toBe(
      "cannot execute INSERT in a read-only transaction (a read-only API key cannot change data)",
    );
    expect(error.status).toBe(500);
  });

  it("maps an expired session by its name", () => {
    const error = createJson2Error(
      403,
      odooError("odoo.http.SessionExpiredException", "Session expired"),
      "HTTP 403",
    );
    expect(error).toBeInstanceOf(OdooSessionExpiredError);
  });

  it("leaves status unset on errors that do not come from JSON-2", () => {
    expect(new OdooRpcError("x", 200).status).toBeUndefined();
    expect(Object.keys(new OdooRpcError("x", 200))).not.toContain("status");
  });
});

// ─── Retries ─────────────────────────────────────────────────────────────────

describe("Json2Client retries", () => {
  const down = () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it.each(["search_read", "read", "search_count", "fields_get", "name_search"])(
    "retries %s after a network failure",
    async (method) => {
      const fetchMock = down();
      await expect(makeClient().call("res.partner", method)).rejects.toThrow(
        OdooNetworkError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(3); // 1 + 2 retries
    },
  );

  it.each(["create", "write", "unlink", "copy", "my_upsert"])(
    "sends %s only once after a network failure",
    async (method) => {
      const fetchMock = down();
      await expect(makeClient().call("res.partner", method)).rejects.toThrow(
        OdooNetworkError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("retries a custom method when the caller says it is safe (retry: true)", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(answer(200, [7]));
    vi.stubGlobal("fetch", fetchMock);
    const result = await makeClient().call(
      "product.template",
      "my_upsert",
      { rows: [] },
      { retry: true },
    );
    expect(result).toEqual([7]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a read when told not to (retry: false)", async () => {
    const fetchMock = down();
    await expect(
      makeClient().call("res.partner", "search_read", {}, { retry: false }),
    ).rejects.toThrow(OdooNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a read on a gateway error, not on an Odoo error", async () => {
    const fetchMock = stubFetch(
      answer(502, "<html>Bad Gateway</html>", "text/html"),
      answer(500, odooError("builtins.ValueError", "Boom")),
    );
    await expect(
      makeClient().call("res.partner", "search_read", {}),
    ).rejects.toBeInstanceOf(OdooRpcError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a read after a timeout", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValueOnce(answer(200, 4));
      vi.stubGlobal("fetch", fetchMock);
      const client = new Json2Client(
        BASE_URL,
        50,
        { retries: 1, retryDelay: 1 },
        { apiKey: "k", db: "d" },
      );
      const result = client.call("res.partner", "search_count", {});
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBe(4);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a write once after a timeout", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(() => new Promise(() => {}));
      vi.stubGlobal("fetch", fetchMock);
      const client = new Json2Client(
        BASE_URL,
        50,
        { retries: 3, retryDelay: 1 },
        { apiKey: "k", db: "d" },
      );
      const outcome = expect(
        client.call("res.partner", "write", { ids: [1], vals: {} }),
      ).rejects.toBeInstanceOf(OdooTimeoutError);
      await vi.advanceTimersByTimeAsync(100);
      await outcome;
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
