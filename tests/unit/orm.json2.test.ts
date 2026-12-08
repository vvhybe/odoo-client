import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OdooAuthenticationError,
  OdooConfigError,
  OdooNetworkError,
  OdooValidationError,
} from "../../src/errors/odoo.errors.js";
import { OdooConnect } from "../../src/index.js";

import type { OdooConfig } from "../../src/types/index.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const CONFIG: OdooConfig = {
  url: "https://shop.example.com/",
  db: "shop",
  protocol: "json2",
  apiKey: "secret-key",
  retries: 2,
  retryDelay: 1,
};

function answer(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERROR",
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    json: async () => structuredClone(body),
  };
}

/** Answers each call with the next result; records path and body. */
function serve(...results: unknown[]) {
  const fetchMock = vi.fn();
  for (const result of results)
    fetchMock.mockResolvedValueOnce(answer(200, result));
  vi.stubGlobal("fetch", fetchMock);
  return {
    fetchMock,
    request(n = 0) {
      const [url, init] = fetchMock.mock.calls[n]! as [string, RequestInit];
      return {
        path: url.replace("https://shop.example.com", ""),
        body: init.body ? JSON.parse(init.body as string) : undefined,
      };
    },
  };
}

const connect = (config: Partial<OdooConfig> = {}) =>
  new OdooConnect({ ...CONFIG, ...config });

afterEach(() => vi.unstubAllGlobals());

// ─── ORM helpers → JSON-2 keyword arguments ──────────────────────────────────

describe("OrmService over json2", () => {
  it("searchRead sends domain, fields, offset, limit and order by keyword", async () => {
    const odoo = connect();
    const wire = serve([{ id: 1, name: "Acme" }]);
    const rows = await odoo.orm.searchRead(
      "res.partner",
      [["is_company", "=", true]],
      { fields: ["name"], offset: 10, limit: 5, order: "name asc" },
    );
    expect(rows).toEqual([{ id: 1, name: "Acme" }]);
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/search_read",
      body: {
        domain: [["is_company", "=", true]],
        fields: ["name"],
        offset: 10,
        limit: 5,
        order: "name asc",
      },
    });
  });

  it("searchRead leaves out what is not set, so Odoo's defaults apply (no limit)", async () => {
    const odoo = connect();
    const wire = serve([]);
    await odoo.orm.searchRead("res.partner");
    expect(wire.request().body).toEqual({ domain: [] });
  });

  it("read sends the ids apart from the fields", async () => {
    const odoo = connect();
    const wire = serve([{ id: 1, name: "Acme" }]);
    await odoo.orm.read("res.partner", [1, 2], { fields: ["name"] });
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/read",
      body: { ids: [1, 2], fields: ["name"] },
    });
  });

  it("readOne reads one id and throws OdooNotFoundError when it is gone", async () => {
    const odoo = connect();
    const wire = serve([{ id: 5, name: "Umbrella" }], []);
    expect(await odoo.orm.readOne("res.partner", 5)).toEqual({
      id: 5,
      name: "Umbrella",
    });
    expect(wire.request().body).toEqual({ ids: [5] });
    await expect(odoo.orm.readOne("res.partner", 6)).rejects.toMatchObject({
      name: "OdooNotFoundError",
    });
  });

  it("search sends domain, offset, limit and order", async () => {
    const odoo = connect();
    const wire = serve([3, 2, 1]);
    expect(
      await odoo.orm.search("res.partner", [["active", "=", true]], {
        limit: 3,
        order: "id desc",
      }),
    ).toEqual([3, 2, 1]);
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/search",
      body: { domain: [["active", "=", true]], limit: 3, order: "id desc" },
    });
  });

  it("searchCount sends the domain", async () => {
    const odoo = connect();
    const wire = serve(42);
    expect(await odoo.orm.searchCount("res.partner", [["id", ">", 1]])).toBe(
      42,
    );
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/search_count",
      body: { domain: [["id", ">", 1]] },
    });
  });

  it("nameSearch sends name, domain and limit (Odoo 19+ names)", async () => {
    const odoo = connect();
    const wire = serve([[3, "Administrator"]]);
    expect(await odoo.orm.nameSearch("res.partner", "Admin", [], 5)).toEqual([
      [3, "Administrator"],
    ]);
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/name_search",
      body: { name: "Admin", domain: [], limit: 5 },
    });
  });

  it("create sends vals_list and returns the one new id", async () => {
    const odoo = connect();
    const wire = serve([10]);
    expect(await odoo.orm.create("res.partner", { name: "New" })).toBe(10);
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/create",
      body: { vals_list: [{ name: "New" }] },
    });
  });

  it("createMany sends one vals_list and returns the new ids", async () => {
    const odoo = connect();
    const wire = serve([11, 12]);
    expect(
      await odoo.orm.createMany("res.partner", [{ name: "A" }, { name: "B" }]),
    ).toEqual([11, 12]);
    expect(wire.request().body).toEqual({
      vals_list: [{ name: "A" }, { name: "B" }],
    });
  });

  it("createMany does not fall back to one create per record when Odoo refuses", async () => {
    const odoo = connect();
    const fetchMock = vi.fn().mockResolvedValue(
      answer(422, {
        name: "odoo.exceptions.ValidationError",
        message: "Refused",
        arguments: ["Refused"],
        context: {},
        debug: "",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      odoo.orm.createMany("res.partner", [{ name: "A" }, { name: "B" }]),
    ).rejects.toBeInstanceOf(OdooValidationError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("write sends the ids and vals", async () => {
    const odoo = connect();
    const wire = serve(true);
    expect(await odoo.orm.write("res.partner", [1, 2], { active: false })).toBe(
      true,
    );
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/write",
      body: { ids: [1, 2], vals: { active: false } },
    });
  });

  it("unlink sends the ids", async () => {
    const odoo = connect();
    const wire = serve(true);
    expect(await odoo.orm.unlink("res.partner", [7])).toBe(true);
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/unlink",
      body: { ids: [7] },
    });
  });

  it("fieldsGet sends attributes by keyword, or nothing for all", async () => {
    const odoo = connect();
    const wire = serve({ name: { type: "char" } }, {});
    await odoo.orm.fieldsGet("res.partner", ["type", "string"]);
    await odoo.orm.fieldsGet("res.partner");
    expect(wire.request(0)).toEqual({
      path: "/json/2/res.partner/fields_get",
      body: { attributes: ["type", "string"] },
    });
    expect(wire.request(1).body).toEqual({});
  });

  it("paginate walks the offsets", async () => {
    const odoo = connect();
    const wire = serve([{ id: 1 }, { id: 2 }], [{ id: 3 }]);
    const pages: unknown[][] = [];
    for await (const page of odoo.orm.paginate("res.partner", [], {
      fields: ["name"],
      pageSize: 2,
    })) {
      pages.push(page);
    }
    expect(pages).toEqual([[{ id: 1 }, { id: 2 }], [{ id: 3 }]]);
    expect(wire.request(0).body).toEqual({
      domain: [],
      fields: ["name"],
      offset: 0,
      limit: 2,
    });
    expect(wire.request(1).body).toMatchObject({ offset: 2, limit: 2 });
  });

  it("merges config.context with the call's context, and sends none when empty", async () => {
    const odoo = connect({
      context: { lang: "fr_FR", tz: "Africa/Casablanca" },
    });
    const wire = serve(1, 1);
    await odoo.orm.searchCount("res.partner", [], { lang: "ar_001" });
    expect(wire.request().body.context).toEqual({
      lang: "ar_001",
      tz: "Africa/Casablanca",
    });

    const plain = connect();
    await plain.orm.searchCount("res.partner");
    expect(wire.request(1).body).not.toHaveProperty("context");
  });

  it("callMethod passes kwargs, and refuses positional args (JSON-2 has none)", async () => {
    const odoo = connect();
    const wire = serve(3);
    await odoo.orm.callMethod("res.partner", "search_count", [], {
      domain: [],
    });
    expect(wire.request().body).toEqual({ domain: [] });

    await expect(
      odoo.orm.callMethod("sale.order", "action_confirm", [[5]]),
    ).rejects.toThrow(OdooConfigError);
    expect(wire.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("call sends the ids, the kwargs and the context", async () => {
    const odoo = connect();
    const wire = serve([13]);
    expect(
      await odoo.orm.call(
        "res.partner",
        "copy",
        { default: { name: "Copy" } },
        { ids: [10], context: { lang: "fr_FR" } },
      ),
    ).toEqual([13]);
    expect(wire.request()).toEqual({
      path: "/json/2/res.partner/copy",
      body: {
        default: { name: "Copy" },
        ids: [10],
        context: { lang: "fr_FR" },
      },
    });
  });

  it("works without authenticate(): the key goes with every call", async () => {
    const odoo = connect();
    serve(1);
    expect(odoo.getSession()).toBeNull();
    expect(await odoo.orm.searchCount("res.partner")).toBe(1);
  });
});

// ─── Retry policy of orm.call() ──────────────────────────────────────────────

describe("orm.call() retry policy", () => {
  const down = () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  const session = { uid: 2, db: "shop", username: "admin", sessionId: "s" };
  const protocols: [string, Partial<OdooConfig>][] = [
    ["json2", {}],
    ["jsonrpc", { protocol: "jsonrpc", apiKey: undefined, session } as never],
    ["xmlrpc", { protocol: "xmlrpc", username: "admin", password: "pw" }],
  ];

  it.each(protocols)(
    "%s: sends a custom method once after a network failure",
    async (_label, config) => {
      const odoo = connect(config);
      if (config.protocol === "xmlrpc") {
        (odoo.auth as unknown as { session: unknown }).session = session;
      }
      const fetchMock = down();
      await expect(
        odoo.orm.call("product.template", "my_upsert", { rows: [] }),
      ).rejects.toBeInstanceOf(OdooNetworkError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(protocols)(
    "%s: retries a custom method marked idempotent",
    async (_label, config) => {
      const odoo = connect(config);
      if (config.protocol === "xmlrpc") {
        (odoo.auth as unknown as { session: unknown }).session = session;
      }
      const fetchMock = down();
      await expect(
        odoo.orm.call(
          "product.template",
          "my_upsert",
          { rows: [] },
          { idempotent: true },
        ),
      ).rejects.toBeInstanceOf(OdooNetworkError);
      expect(fetchMock).toHaveBeenCalledTimes(3); // 1 + 2 retries
    },
  );

  it("retries an ORM read called through call(), and not with idempotent: false", async () => {
    const odoo = connect();
    const fetchMock = down();
    await expect(
      odoo.orm.call("res.partner", "search_read", {}),
    ).rejects.toBeInstanceOf(OdooNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockClear();
    await expect(
      odoo.orm.call("res.partner", "search_read", {}, { idempotent: false }),
    ).rejects.toBeInstanceOf(OdooNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["create", (o: OdooConnect) => o.orm.create("res.partner", { name: "x" })],
    [
      "write",
      (o: OdooConnect) => o.orm.write("res.partner", [1], { name: "x" }),
    ],
    ["unlink", (o: OdooConnect) => o.orm.unlink("res.partner", [1])],
  ])("json2: sends %s once", async (_label, run) => {
    const fetchMock = down();
    await expect(run(connect())).rejects.toBeInstanceOf(OdooNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("jsonrpc: call() puts the ids first in args and the rest in kwargs", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ jsonrpc: "2.0", id: 1, result: true }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const odoo = connect({ protocol: "jsonrpc", session } as never);
    await odoo.orm.call(
      "sale.order",
      "action_confirm",
      { force: true },
      { ids: [5] },
    );
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(
      "https://shop.example.com/web/dataset/call_kw/sale.order/action_confirm",
    );
    expect(JSON.parse(init.body as string).params).toEqual({
      model: "sale.order",
      method: "action_confirm",
      args: [[5]],
      kwargs: { force: true, context: {} },
    });
  });
});

// ─── Authentication and configuration ────────────────────────────────────────

describe("authenticate over json2", () => {
  it("checks the key with context_get, then reads the user's login", async () => {
    const odoo = connect({ username: "ignored@example.com" });
    const wire = serve({ lang: "en_US", tz: false, uid: 2 }, [
      { id: 2, login: "admin", partner_id: [3, "Administrator"] },
    ]);
    const session = await odoo.authenticate();
    expect(session).toEqual({
      uid: 2,
      db: "shop",
      username: "admin",
      partnerDisplayName: "Administrator",
    });
    expect(wire.request(0)).toEqual({
      path: "/json/2/res.users/context_get",
      body: {},
    });
    expect(wire.request(1)).toEqual({
      path: "/json/2/res.users/read",
      body: { ids: [2], fields: ["login", "partner_id"] },
    });
    expect(odoo.getSession()).toEqual(session);
    expect(odoo.getSessionId()).toBeNull();
  });

  it("throws OdooAuthenticationError for an invalid key (401)", async () => {
    const odoo = connect();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        answer(401, {
          name: "werkzeug.exceptions.Unauthorized",
          message: "Invalid apikey",
          arguments: ["Invalid apikey", 401],
          context: {},
          debug: "",
        }),
      ),
    );
    const error = await odoo.authenticate().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OdooAuthenticationError);
    expect((error as OdooAuthenticationError).status).toBe(401);
    expect(odoo.getSession()).toBeNull();
  });

  it("throws OdooAuthenticationError when Odoo names no user", async () => {
    const odoo = connect();
    serve({});
    await expect(odoo.authenticate()).rejects.toBeInstanceOf(
      OdooAuthenticationError,
    );
  });

  it("needs no username or password", async () => {
    const odoo = connect();
    serve({ uid: 7 }, [{ id: 7, login: "bot", partner_id: false }]);
    expect(await odoo.authenticate()).toEqual({
      uid: 7,
      db: "shop",
      username: "bot",
    });
  });

  it("disconnect() clears the session; ORM calls keep working", async () => {
    const odoo = connect();
    serve({ uid: 7 }, [{ id: 7, login: "bot" }], 0);
    await odoo.authenticate();
    odoo.disconnect();
    expect(odoo.getSession()).toBeNull();
    expect(await odoo.orm.searchCount("res.partner")).toBe(0);
  });
});

describe("json2 configuration", () => {
  it("requires an API key", () => {
    expect(() => connect({ apiKey: undefined } as never)).toThrow(
      OdooConfigError,
    );
    expect(() => connect({ apiKey: "" })).toThrow(OdooConfigError);
  });

  it("refuses an Odoo older than 19", () => {
    expect(() => connect({ version: 18 })).toThrow(OdooConfigError);
    expect(() => connect({ version: 19 })).not.toThrow();
  });

  it("refuses a session cookie", () => {
    expect(() =>
      connect({
        session: { uid: 2, db: "shop", username: "a", sessionId: "s" },
      }),
    ).toThrow(OdooConfigError);
  });

  it("serverVersion() reads /web/version", async () => {
    const odoo = connect();
    const wire = serve({
      version: "20.0",
      version_info: [20, 0, 0, "final", 0, ""],
    });
    expect(await odoo.serverVersion()).toEqual({
      version: "20.0",
      versionInfo: [20, 0, 0, "final", 0, ""],
    });
    expect(wire.request().path).toBe("/web/version");
  });
});

describe("serverVersion() over the older protocols", () => {
  it("jsonrpc reads /web/webclient/version_info", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        jsonrpc: "2.0",
        id: 1,
        result: {
          server_version: "18.0",
          server_version_info: [18, 0, 0, "final", 0, ""],
          server_serie: "18.0",
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const odoo = new OdooConnect({ url: "https://o", db: "d" });
    expect(await odoo.serverVersion()).toEqual({
      version: "18.0",
      versionInfo: [18, 0, 0, "final", 0, ""],
    });
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://o/web/webclient/version_info",
    );
  });

  it("xmlrpc calls common.version", async () => {
    const odoo = new OdooConnect({
      url: "https://o",
      db: "d",
      protocol: "xmlrpc",
    });
    const version = vi.spyOn(odoo.xmlRpc, "version").mockResolvedValue({
      server_version: "17.0",
      server_version_info: [17, 0, 0, "final", 0, ""],
    });
    expect(await odoo.serverVersion()).toEqual({
      version: "17.0",
      versionInfo: [17, 0, 0, "final", 0, ""],
    });
    expect(version).toHaveBeenCalledOnce();
  });
});
