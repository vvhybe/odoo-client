import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OdooAuthenticationError,
  OdooConfigError,
  OdooSessionExpiredError,
} from "../../src/errors/odoo.errors.js";
import { OdooFleet } from "../../src/fleet/odoo-fleet.js";
import { OdooConnect } from "../../src/index.js";

import type { FleetResult } from "../../src/fleet/odoo-fleet.js";
import type { OdooConfig, OdooSession } from "../../src/types/index.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Settles every pending promise callback and zero-delay timer. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A connection that is already logged in, so a fleet call needs no request:
 * the tests below only measure the scheduling.
 */
const LOGGED_IN: Partial<OdooConfig> = {
  url: "https://odoo.example.com",
  db: "d",
  session: { uid: 2, db: "d", username: "u", sessionId: "s" },
};

function fleetOf(names: string[], options = {}) {
  const fleet = new OdooFleet({ ...options, defaults: LOGGED_IN });
  for (const name of names) fleet.add(name, {});
  return fleet;
}

/** A task the test finishes by hand, recording when it starts. */
function gate(log: string[], label: string) {
  let open!: () => void;
  const done = new Promise<void>((resolve) => (open = resolve));
  return {
    label,
    open: () => open(),
    task: async () => {
      log.push(label);
      await done;
      return label;
    },
  };
}

/**
 * With one call running at a time: finishes the running call, then the
 * next one, until every call has run.
 */
async function finishInTurn(gates: ReturnType<typeof gate>[], log: string[]) {
  const byLabel = new Map(gates.map((g) => [g.label, g]));
  for (let i = 0; i < gates.length; i++) {
    await flush();
    expect(log).toHaveLength(i + 1); // one at a time
    byLabel.get(log[i]!)!.open();
  }
}

const JSON2: Partial<OdooConfig> = {
  url: "https://odoo.example.com",
  db: "d",
  protocol: "json2",
  retries: 0,
};

function json2Answer(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    headers: { get: () => "application/json" },
    json: async () => structuredClone(body),
  };
}

/**
 * A fake Odoo 20 behind fetch: one admin (uid 2) reachable with key "good".
 * Counts the calls per path.
 */
function fakeOdoo20() {
  const calls: Record<string, number> = {};
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls[path] = (calls[path] ?? 0) + 1;
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (path === "/web/version") {
      return json2Answer(200, {
        version: "20.0",
        version_info: [20, 0, 0, "final", 0, ""],
      });
    }
    if (headers["Authorization"] !== "bearer good") {
      return json2Answer(401, {
        name: "werkzeug.exceptions.Unauthorized",
        message: "Invalid apikey",
        arguments: ["Invalid apikey", 401],
        context: {},
        debug: "",
      });
    }
    switch (path) {
      case "/json/2/res.users/context_get":
        return json2Answer(200, { lang: "en_US", tz: false, uid: 2 });
      case "/json/2/res.users/read":
        return json2Answer(200, [
          { id: 2, login: "admin", partner_id: [3, "Administrator"] },
        ]);
      case "/json/2/res.partner/search_count":
        return json2Answer(200, 8);
      default:
        return json2Answer(404, {
          name: "werkzeug.exceptions.NotFound",
          message: `no ${path}`,
          arguments: [],
          context: {},
          debug: "",
        });
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── Registry ────────────────────────────────────────────────────────────────

describe("OdooFleet registry", () => {
  it("adds, lists, gets and removes instances", () => {
    const fleet = new OdooFleet();
    fleet
      .add("casa", { url: "https://casa.example.com", db: "casa" })
      .add("rabat", { url: "https://rabat.example.com", db: "rabat" });

    expect(fleet.size).toBe(2);
    expect(fleet.names()).toEqual(["casa", "rabat"]);
    expect(fleet.has("casa")).toBe(true);
    expect(fleet.get("casa")).toBeInstanceOf(OdooConnect);

    expect(fleet.remove("casa")).toBe(true);
    expect(fleet.remove("casa")).toBe(false);
    expect(fleet.has("casa")).toBe(false);
    expect(fleet.names()).toEqual(["rabat"]);
    expect(() => fleet.get("casa")).toThrow(OdooConfigError);
  });

  it("merges defaults under each instance's settings", async () => {
    const { fetchMock } = fakeOdoo20();
    const fleet = new OdooFleet({ defaults: { ...JSON2, apiKey: "good" } });
    fleet.add("a", { url: "https://a.example.com", db: "a" });
    await fleet.run("a", (odoo) => odoo.orm.searchCount("res.partner"));
    const [url, init] = fetchMock.mock.calls.at(-1)! as [string, RequestInit];
    expect(url).toBe("https://a.example.com/json/2/res.partner/search_count");
    expect((init.headers as Record<string, string>)["X-Odoo-Database"]).toBe(
      "a",
    );
  });

  it("refuses a duplicate name, an empty name and incomplete settings", () => {
    const fleet = fleetOf(["a"]);
    expect(() => fleet.add("a", {})).toThrow(OdooConfigError);
    expect(() => fleet.add("", {})).toThrow(OdooConfigError);
    expect(() => new OdooFleet().add("b", { db: "b" })).toThrow(
      OdooConfigError,
    );
    expect(() =>
      new OdooFleet().add("c", { ...JSON2, apiKey: undefined } as never),
    ).toThrow(OdooConfigError);
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses a limit of %s", (limit) => {
    expect(() => new OdooFleet({ concurrency: limit })).toThrow(
      OdooConfigError,
    );
    expect(() => new OdooFleet({ perInstance: limit })).toThrow(
      OdooConfigError,
    );
  });

  it("accepts Infinity as no limit", () => {
    expect(() => new OdooFleet({ concurrency: Infinity })).not.toThrow();
  });
});

// ─── Limits and order ────────────────────────────────────────────────────────

describe("OdooFleet limits", () => {
  it("never exceeds the global or the per-instance limit under load", async () => {
    const names = ["a", "b", "c", "d", "e"];
    const fleet = fleetOf(names, { concurrency: 4, perInstance: 2 });
    let running = 0;
    let maxRunning = 0;
    const runningBy = new Map<string, number>();
    const maxBy = new Map<string, number>();
    const startOrder = new Map<string, number[]>();

    // Skewed: most calls go to "a", so its limit is what holds them back.
    const jobs = Array.from({ length: 200 }, (_, i) => {
      const name = i % 3 === 0 ? names[i % names.length]! : "a";
      return fleet.run(name, async (_odoo, n) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        runningBy.set(n, (runningBy.get(n) ?? 0) + 1);
        maxBy.set(n, Math.max(maxBy.get(n) ?? 0, runningBy.get(n)!));
        startOrder.set(n, [...(startOrder.get(n) ?? []), i]);
        await new Promise((resolve) => setTimeout(resolve, i % 3));
        runningBy.set(n, runningBy.get(n)! - 1);
        running--;
        return i;
      });
    });

    expect(await Promise.all(jobs)).toEqual(jobs.map((_, i) => i));
    expect(maxRunning).toBe(4); // reached, never passed
    expect(maxBy.get("a")).toBe(2); // reached, never passed
    for (const name of names) {
      expect(maxBy.get(name)).toBeLessThanOrEqual(2);
      // Each instance's calls start in the order they were made.
      const order = startOrder.get(name)!;
      expect(order).toEqual([...order].sort((x, y) => x - y));
    }
  });

  it("runs one call at a time per instance by default, and 6 overall", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `shop-${i}`);
    const fleet = fleetOf(names);
    let running = 0;
    let maxRunning = 0;
    const runningBy = new Map<string, number>();
    let maxPerInstance = 0;
    const task = async (_odoo: OdooConnect, name: string) => {
      running++;
      runningBy.set(name, (runningBy.get(name) ?? 0) + 1);
      maxRunning = Math.max(maxRunning, running);
      maxPerInstance = Math.max(maxPerInstance, runningBy.get(name)!);
      await new Promise((resolve) => setTimeout(resolve, 1));
      runningBy.set(name, runningBy.get(name)! - 1);
      running--;
    };
    await Promise.all([fleet.map(task), fleet.map(task), fleet.map(task)]);
    expect(maxRunning).toBe(6);
    expect(maxPerInstance).toBe(1);
  });

  it("starts queued calls first in, first out", async () => {
    const fleet = fleetOf(["a", "b", "c"], { concurrency: 1, perInstance: 5 });
    const log: string[] = [];
    const work = [
      ["a", "a1"],
      ["b", "b1"],
      ["c", "c1"],
      ["a", "a2"],
      ["b", "b2"],
    ].map(([name, label]) => ({ name: name!, ...gate(log, label!) }));
    const runs = work.map((w) => fleet.run(w.name, w.task));
    await finishInTurn(work, log);
    expect(await Promise.all(runs)).toEqual(["a1", "b1", "c1", "a2", "b2"]);
    expect(log).toEqual(["a1", "b1", "c1", "a2", "b2"]);
  });

  it("takes turns across instances: a busy one does not hold up the others", async () => {
    const fleet = fleetOf(["a", "b"], { concurrency: 1 });
    const log: string[] = [];
    const work = [
      ["a", "a1"],
      ["a", "a2"],
      ["a", "a3"],
      ["a", "a4"],
      ["a", "a5"],
      ["b", "b1"],
    ].map(([name, label]) => ({ name: name!, ...gate(log, label!) }));
    const runs = work.map((w) => fleet.run(w.name, w.task));
    await finishInTurn(work, log);
    await Promise.all(runs);
    // b1 waits for the a call queued before it, not for every a call.
    expect(log).toEqual(["a1", "a2", "b1", "a3", "a4", "a5"]);
  });

  it("holds a call while its instance is busy, but lets other instances run", async () => {
    const fleet = fleetOf(["a", "b"], { concurrency: 3, perInstance: 1 });
    const log: string[] = [];
    const a1 = gate(log, "a1");
    const a2 = gate(log, "a2");
    const b1 = gate(log, "b1");
    const runs = [
      fleet.run("a", a1.task),
      fleet.run("a", a2.task),
      fleet.run("b", b1.task),
    ];
    await flush();
    expect(log).toEqual(["a1", "b1"]);
    a1.open();
    await flush();
    expect(log).toEqual(["a1", "b1", "a2"]);
    a2.open();
    b1.open();
    expect(await Promise.all(runs)).toEqual(["a1", "a2", "b1"]);
  });

  it("frees the place of a call that throws", async () => {
    const fleet = fleetOf(["a"], { concurrency: 1 });
    await expect(
      fleet.run("a", () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await fleet.run("a", () => "next")).toBe("next");
  });

  it("rejects run() for an unknown name", async () => {
    await expect(fleetOf([]).run("nope", () => 1)).rejects.toThrow(
      OdooConfigError,
    );
  });

  it("lets a call queued on a removed instance complete", async () => {
    const fleet = fleetOf(["a"], { concurrency: 1 });
    const log: string[] = [];
    const first = gate(log, "first");
    const running = fleet.run("a", first.task);
    const queued = fleet.run("a", () => "queued");
    fleet.remove("a");
    first.open();
    expect(await Promise.all([running, queued])).toEqual(["first", "queued"]);
  });
});

// ─── map ─────────────────────────────────────────────────────────────────────

describe("OdooFleet.map", () => {
  it("returns one settled result per name, in order, and never rejects", async () => {
    const fleet = fleetOf(["a", "b", "c"]);
    const results = await fleet.map(
      async (_odoo, name) => {
        if (name === "b") throw new OdooAuthenticationError("bad key");
        if (name === "c") throw "a string";
        return name.toUpperCase();
      },
      { names: ["c", "a", "b", "nope"] },
    );

    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["c", false],
      ["a", true],
      ["b", false],
      ["nope", false],
    ]);
    const [c, a, b, nope] = results as [
      FleetResult<string> & { ok: false },
      FleetResult<string> & { ok: true },
      FleetResult<string> & { ok: false },
      FleetResult<string> & { ok: false },
    ];
    expect(a.value).toBe("A");
    expect(b.error).toBeInstanceOf(OdooAuthenticationError);
    expect(c.error).toBeInstanceOf(Error);
    expect(c.error.message).toBe("a string");
    expect(nope.error).toBeInstanceOf(OdooConfigError);
    expect(nope.ms).toBe(0);
    for (const r of results) expect(r.ms).toBeGreaterThanOrEqual(0);
  });

  it("runs on every instance by default", async () => {
    const fleet = fleetOf(["a", "b"]);
    const results = await fleet.map((_odoo, name) => name);
    expect(results.map((r) => r.ok && r.value)).toEqual(["a", "b"]);
  });

  it("measures the time on the instance, not the wait in the queue", async () => {
    vi.useFakeTimers();
    try {
      const fleet = fleetOf(["a"], { concurrency: 1 });
      const both = fleet.map(
        () => new Promise((resolve) => setTimeout(resolve, 100)),
        { names: ["a", "a"] },
      );
      await vi.advanceTimersByTimeAsync(250);
      const [first, second] = await both;
      expect(first!.ms).toBe(100);
      expect(second!.ms).toBe(100);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── Authentication ──────────────────────────────────────────────────────────

describe("OdooFleet authentication", () => {
  it("json2: checks the key once, on first use, even with calls in parallel", async () => {
    const { calls } = fakeOdoo20();
    const fleet = new OdooFleet({ perInstance: 3, defaults: JSON2 });
    fleet.add("a", { apiKey: "good" });

    const counts = await Promise.all(
      Array.from({ length: 5 }, () =>
        fleet.run("a", (odoo) => odoo.orm.searchCount("res.partner")),
      ),
    );
    expect(counts).toEqual([8, 8, 8, 8, 8]);
    expect(calls["/json/2/res.users/context_get"]).toBe(1);
    expect(calls["/json/2/res.users/read"]).toBe(1);
    expect(fleet.get("a").getSession()).toMatchObject({
      uid: 2,
      username: "admin",
    });
  });

  it("json2: a failed check is tried again by the next call", async () => {
    const { calls } = fakeOdoo20();
    const fleet = new OdooFleet({ defaults: JSON2 });
    fleet.add("a", { apiKey: "bad" });
    const task = vi.fn();
    await expect(fleet.run("a", task)).rejects.toBeInstanceOf(
      OdooAuthenticationError,
    );
    await expect(fleet.run("a", task)).rejects.toBeInstanceOf(
      OdooAuthenticationError,
    );
    expect(task).not.toHaveBeenCalled();
    expect(calls["/json/2/res.users/context_get"]).toBe(2);
  });

  it("jsonrpc: an expired session is dropped, the call is not repeated, and the next call logs in again", async () => {
    let logins = 0;
    let calls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      const ok = (result: unknown) => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ jsonrpc: "2.0", id: 1, result }),
      });
      if (url.endsWith("/web/session/authenticate")) {
        logins++;
        return ok({
          uid: 2,
          session_id: `s${logins}`,
          db: "d",
          username: "admin",
          partner_display_name: "Admin",
          is_admin: true,
        });
      }
      calls++;
      if (calls === 1) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            jsonrpc: "2.0",
            id: 1,
            error: {
              code: 100,
              message: "Odoo Session Expired",
              data: {
                name: "odoo.http.SessionExpiredException",
                message: "Session expired",
                arguments: [],
                debug: "",
              },
            },
          }),
        };
      }
      return ok(8);
    });
    vi.stubGlobal("fetch", fetchMock);

    const fleet = new OdooFleet({
      defaults: {
        url: "https://o",
        db: "d",
        username: "admin",
        password: "pw",
      },
    });
    fleet.add("a", {});
    const count = (odoo: OdooConnect) => odoo.orm.searchCount("res.partner");

    await expect(fleet.run("a", count)).rejects.toBeInstanceOf(
      OdooSessionExpiredError,
    );
    expect(fleet.get("a").getSession()).toBeNull();
    expect(await fleet.run("a", count)).toBe(8);
    expect(logins).toBe(2);
    expect(calls).toBe(2);
  });

  it("does not log in a connection that starts from a session", async () => {
    const fleet = fleetOf(["a"]);
    const authenticate = vi.spyOn(fleet.get("a"), "authenticate");
    await fleet.run("a", () => 1);
    expect(authenticate).not.toHaveBeenCalled();
  });
});

// ─── ping ────────────────────────────────────────────────────────────────────

describe("OdooFleet.ping", () => {
  it("reports each instance's version and user, and never rejects", async () => {
    fakeOdoo20();
    const fleet = new OdooFleet({ defaults: JSON2 });
    fleet.add("good", { apiKey: "good" }).add("revoked", { apiKey: "bad" });

    const results = await fleet.ping({ names: ["good", "revoked", "nope"] });
    expect(results[0]).toMatchObject({
      name: "good",
      ok: true,
      value: {
        version: "20.0",
        versionInfo: [20, 0, 0, "final", 0, ""],
        uid: 2,
      },
    });
    expect(results[1]).toMatchObject({ name: "revoked", ok: false });
    expect((results[1] as { error: Error }).error).toBeInstanceOf(
      OdooAuthenticationError,
    );
    expect((results[2] as { error: Error }).error).toBeInstanceOf(
      OdooConfigError,
    );
  });

  it("json2: costs three calls on first use, then two", async () => {
    const { fetchMock, calls } = fakeOdoo20();
    const fleet = new OdooFleet({ defaults: JSON2 });
    fleet.add("a", { apiKey: "good" });

    await fleet.ping();
    expect(fetchMock).toHaveBeenCalledTimes(3); // context_get, read, version
    await fleet.ping();
    expect(fetchMock).toHaveBeenCalledTimes(5); // version, context_get
    expect(calls["/web/version"]).toBe(2);
    expect(calls["/json/2/res.users/context_get"]).toBe(2);
  });

  it("reports a network failure as a failed result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    const fleet = new OdooFleet({ defaults: { ...JSON2, apiKey: "good" } });
    fleet.add("down", {});
    const [result] = await fleet.ping();
    expect(result).toMatchObject({ name: "down", ok: false });
    expect((result as { error: Error }).error.name).toBe("OdooNetworkError");
  });

  it("jsonrpc: logs in again when the session expired since the last call", async () => {
    let logins = 0;
    let contextCalls = 0;
    const rpc = (result: unknown, error?: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ jsonrpc: "2.0", id: 1, result, error }),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/web/session/authenticate")) {
          logins++;
          return rpc({ uid: 2, session_id: "s", db: "d", username: "admin" });
        }
        if (url.endsWith("/web/webclient/version_info")) {
          return rpc({
            server_version: "18.0",
            server_version_info: [18, 0, 0, "final", 0, ""],
          });
        }
        contextCalls++;
        return contextCalls === 1
          ? rpc(undefined, {
              code: 100,
              message: "Odoo Session Expired",
              data: { name: "odoo.http.SessionExpiredException" },
            })
          : rpc({ uid: 2, lang: "en_US" });
      }),
    );
    const session: OdooSession = {
      uid: 2,
      db: "d",
      username: "admin",
      sessionId: "old",
    };
    const fleet = new OdooFleet();
    fleet.add("a", {
      url: "https://o",
      db: "d",
      session,
      username: "admin",
      password: "pw",
    });

    const [result] = await fleet.ping();
    expect(result).toMatchObject({
      ok: true,
      value: { version: "18.0", uid: 2 },
    });
    expect(logins).toBe(1);
    expect(contextCalls).toBe(2);
  });
});
