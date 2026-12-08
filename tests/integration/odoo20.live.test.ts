// @vitest-environment node
/**
 * Live check of JSON-2 and OdooFleet against a real Odoo 19+ server.
 * Skipped unless ODOO_LIVE_URL, ODOO_LIVE_DB and ODOO_LIVE_API_KEY are set:
 *
 *   ODOO_LIVE_URL=http://localhost:8069 ODOO_LIVE_DB=mydb ODOO_LIVE_API_KEY=… \
 *     npx vitest run tests/integration/odoo20.live.test.ts
 *
 * It creates, changes and deletes one res.partner: use a test database.
 */

import { describe, expect, it } from "vitest";

import {
  OdooRpcError,
  OdooValidationError,
} from "../../src/errors/odoo.errors.js";
import { OdooFleet } from "../../src/fleet/odoo-fleet.js";
import { OdooConnect } from "../../src/index.js";

const url = process.env.ODOO_LIVE_URL;
const db = process.env.ODOO_LIVE_DB;
const apiKey = process.env.ODOO_LIVE_API_KEY;

describe.skipIf(!url || !db || !apiKey)("live Odoo over JSON-2", () => {
  const config = {
    url: url!,
    db: db!,
    apiKey: apiKey!,
    protocol: "json2" as const,
  };

  it("authenticates, reads, creates, writes and deletes", async () => {
    const odoo = await OdooConnect.connect(config);
    expect(odoo.getSession()?.uid).toBeGreaterThan(0);
    expect((await odoo.serverVersion()).versionInfo[0]).toBeGreaterThanOrEqual(
      19,
    );

    const partners = await odoo.orm.searchRead("res.partner", [], {
      fields: ["name"],
      limit: 2,
    });
    expect(partners.length).toBeGreaterThan(0);

    const id = await odoo.orm.create("res.partner", {
      name: "odoo-client live check",
    });
    try {
      expect(
        await odoo.orm.write("res.partner", [id], {
          email: "live@example.com",
        }),
      ).toBe(true);
      const [row] = await odoo.orm.read<{ email: string }>(
        "res.partner",
        [id],
        { fields: ["email"] },
      );
      expect(row?.email).toBe("live@example.com");
      await expect(
        odoo.orm.write("res.partner", [id], { parent_id: id }),
      ).rejects.toBeInstanceOf(OdooValidationError);
    } finally {
      expect(await odoo.orm.unlink("res.partner", [id])).toBe(true);
    }
  });

  it("throws a typed error for an unknown field", async () => {
    const odoo = new OdooConnect(config);
    const error = (await odoo.orm
      .searchRead("res.partner", [], { fields: ["no_such_field"], limit: 1 })
      .catch((e: unknown) => e)) as OdooRpcError;
    expect(error).toBeInstanceOf(OdooRpcError);
    expect(error.status).toBe(500);
    expect(error.exceptionType).toBe("builtins.ValueError");
  });

  it("pings a fleet of two names on the same server", async () => {
    const fleet = new OdooFleet({ defaults: config });
    fleet.add("first", {}).add("second", {});
    const results = await fleet.ping();
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["first", true],
      ["second", true],
    ]);
  });
});
