import { webcrypto } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { OdooConfigError } from "../../src/errors/odoo.errors.js";
import { codeChallenge } from "../../src/login/encoding.js";
import { OdooLogin } from "../../src/login/odoo-login.js";

import type { OdooLoginConfig } from "../../src/login/odoo-login.js";

const base = {
  url: "https://odoo.test",
  clientId: "cid",
  clientSecret: "secret",
  redirectUri: "https://app.test/api/auth/odoo/callback",
};

/** RFC 7636, appendix B. */
const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("codeChallenge", () => {
  it("matches RFC 7636's example", async () => {
    expect(await codeChallenge(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
  });
});

describe("getWebCrypto", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** encoding.ts afresh, so its memoised WebCrypto is looked up again. */
  async function freshEncoding() {
    vi.resetModules();
    return import("../../src/login/encoding.js");
  }

  it("falls back to node:crypto without a global crypto (Node 18)", async () => {
    vi.stubGlobal("crypto", undefined);
    const encoding = await freshEncoding();
    expect(await encoding.getWebCrypto()).toBe(webcrypto);
    expect(await encoding.codeChallenge(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
    expect(await encoding.randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("falls back to node:crypto when the global crypto has no subtle (jsdom)", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    });
    const encoding = await freshEncoding();
    expect(await encoding.getWebCrypto()).toBe(webcrypto);
    expect(await encoding.codeChallenge(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
  });
});

describe("OdooLogin.start", () => {
  it("builds the authorize URL", async () => {
    const { url, keep } = await new OdooLogin(base).start();
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      "https://odoo.test/bbg_auth_provider/authorize",
    );
    const q = parsed.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe("cid");
    expect(q.get("redirect_uri")).toBe(base.redirectUri);
    expect(q.get("scope")).toBe("openid profile odoo_session");
    expect(q.get("state")).toBe(keep.state);
    expect(q.get("nonce")).toBe(keep.nonce);
    expect(q.get("code_challenge")).toBe(
      await codeChallenge(keep.codeVerifier),
    );
    expect(q.get("code_challenge_method")).toBe("S256");
    for (const v of [keep.state, keep.nonce, keep.codeVerifier]) {
      expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
    expect(new Set([keep.state, keep.nonce, keep.codeVerifier]).size).toBe(3);
  });

  it("uses a custom scope", async () => {
    const { url } = await new OdooLogin({
      ...base,
      scope: ["openid", "email"],
    }).start();
    expect(new URL(url).searchParams.get("scope")).toBe("openid email");
  });

  it("goes through /web/login when db is set", async () => {
    const { url } = await new OdooLogin({ ...base, db: "mydb" }).start({
      browserUrl: "https://public.test/",
    });
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      "https://public.test/web/login",
    );
    expect(parsed.searchParams.get("db")).toBe("mydb");
    const redirect = parsed.searchParams.get("redirect") ?? "";
    expect(redirect.startsWith("/bbg_auth_provider/authorize?")).toBe(true);
    expect(new URLSearchParams(redirect.split("?")[1]).get("client_id")).toBe(
      "cid",
    );
  });

  it("defaults browserUrl to url, without a double slash", async () => {
    const { url } = await new OdooLogin({
      ...base,
      url: "https://odoo.test/",
    }).start();
    expect(
      url.startsWith("https://odoo.test/bbg_auth_provider/authorize?"),
    ).toBe(true);
  });
});

describe("new OdooLogin", () => {
  it("refuses a config it cannot use, with OdooConfigError", () => {
    for (const [name, value] of [
      ["url", ""],
      ["url", undefined],
      ["url", "odoo.test"],
      ["url", "/odoo"],
      ["url", "ftp://odoo.test"],
      ["url", "javascript:alert(1)"],
      ["clientId", ""],
      ["clientId", undefined],
      ["clientSecret", ""],
      ["clientSecret", undefined],
      ["redirectUri", ""],
      ["redirectUri", undefined],
      ["redirectUri", "/api/auth/odoo/callback"],
      ["redirectUri", "ftp://app.test/callback"],
    ] as const) {
      const config = { ...base, [name]: value } as unknown as OdooLoginConfig;
      expect(() => new OdooLogin(config), `${name}: ${value}`).toThrow(
        OdooConfigError,
      );
    }
  });

  it("accepts http and https addresses", () => {
    expect(
      () =>
        new OdooLogin({
          ...base,
          url: "http://192.168.212.11:10000/",
          redirectUri: "http://localhost:3000/api/auth/odoo/callback",
        }),
    ).not.toThrow();
  });
});
