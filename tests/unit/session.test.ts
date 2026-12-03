import { afterEach, describe, expect, it, vi } from "vitest";

import { JsonRpcClient } from "../../src/clients/jsonrpc.client.js";
import { OdooConfigError } from "../../src/errors/odoo.errors.js";
import { OdooConnect } from "../../src/index.js";

import type { OdooSession } from "../../src/types/index.js";

const session: OdooSession = {
  uid: 7,
  db: "testdb",
  username: "a@test.com",
  sessionId: "abc",
};

/** A plain object: happy-dom's Headers drops `set-cookie`. */
function jsonResponse(result: unknown, setCookie?: string): Response {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "set-cookie" ? (setCookie ?? null) : null,
    },
    json: async () => ({ jsonrpc: "2.0", id: 1, result }),
  } as unknown as Response;
}

afterEach(() => vi.unstubAllGlobals());

describe("starting from an existing session", () => {
  it("a client given a session calls Odoo with it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const odoo = new OdooConnect({
      url: "https://test.odoo.com",
      db: "testdb",
      session,
    });
    await odoo.orm.callMethod("res.partner", "search", [[]]);

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)["Cookie"]).toBe(
      "session_id=abc",
    );
    expect(odoo.getSession()).toEqual(session);
  });

  it("refuses a session combined with the xmlrpc protocol", () => {
    expect(
      () =>
        new OdooConnect({
          url: "https://test.odoo.com",
          db: "testdb",
          protocol: "xmlrpc",
          session,
        }),
    ).toThrow(OdooConfigError);
  });

  it("refuses a session without a sessionId", () => {
    const { sessionId: _omitted, ...bare } = session;
    expect(
      () =>
        new OdooConnect({
          url: "https://test.odoo.com",
          db: "testdb",
          session: bare,
        }),
    ).toThrow(OdooConfigError);
  });
});

describe("JsonRpcClient.getSessionId", () => {
  it("reads the captured cookie", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({}, "session_id=xyz; Path=/")),
    );
    const client = new JsonRpcClient("https://test.odoo.com", 1000, {
      retries: 0,
      retryDelay: 0,
    });

    expect(client.getSessionId()).toBeNull();
    await client.sessionAuthenticate({});
    expect(client.getSessionId()).toBe("xyz");
  });

  it("is null when no cookie is held", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    const client = new JsonRpcClient("https://test.odoo.com", 1000, {
      retries: 0,
      retryDelay: 0,
    });
    await client.sessionAuthenticate({});
    expect(client.getSessionId()).toBeNull();
  });
});
