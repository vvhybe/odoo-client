import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OdooLoginError } from "../../src/errors/odoo.errors.js";
import { base64UrlDecode, base64UrlEncode } from "../../src/login/encoding.js";
import { verifyIdToken } from "../../src/login/jwt.js";
import { OdooLogin } from "../../src/login/odoo-login.js";

import type { OdooLoginKeep } from "../../src/login/odoo-login.js";

const URL_ = "https://odoo.test";
const config = {
  url: URL_,
  db: "testdb",
  clientId: "cid",
  clientSecret: "secret",
  redirectUri: "https://app.test/api/auth/odoo/callback",
};
const { db: _db, ...withoutDb } = config;
const keep: OdooLoginKeep = {
  state: "state-1",
  nonce: "nonce-1",
  codeVerifier: "verifier-1",
};

let signing: CryptoKeyPair;
let otherSigning: CryptoKeyPair;
let jwk: JsonWebKey;

const subtle = globalThis.crypto.subtle;
const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
} as const;

beforeAll(async () => {
  signing = (await subtle.generateKey(RSA, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  otherSigning = (await subtle.generateKey(RSA, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  jwk = {
    ...(await subtle.exportKey("jwk", signing.publicKey)),
    kid: "k1",
  } as JsonWebKey;
});

afterEach(() => vi.unstubAllGlobals());

const text = (value: unknown) =>
  base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));

async function sign(
  claims: Record<string, unknown>,
  options: {
    key?: CryptoKeyPair;
    kid?: string;
    header?: Record<string, unknown>;
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: "RS256",
    typ: "JWT",
    kid: options.kid ?? "k1",
    ...options.header,
  };
  const payload = {
    iss: URL_,
    sub: "131",
    aud: "cid",
    iat: now,
    exp: now + 600,
    nonce: keep.nonce,
    name: "Équipe Dépôt",
    preferred_username: "depot@akses.ma",
    ...claims,
  };
  const input = `${text(header)}.${text(payload)}`;
  const signature = await subtle.sign(
    "RSASSA-PKCS1-v1_5",
    (options.key ?? signing).privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** A plain object: happy-dom's Headers drops `set-cookie`. */
function reply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    json: async () => {
      if (body === undefined) throw new SyntaxError("no JSON");
      return body;
    },
  } as unknown as Response;
}

interface Setup {
  idToken?: string;
  tokenStatus?: number;
  tokenBody?: Record<string, unknown>;
  /** The key list; `undefined` answers a body that is not JSON. */
  jwks?: unknown;
  jwksStatus?: number;
  session?: unknown;
  loginCookie?: string | null;
}

async function mockOdoo(setup: Setup = {}) {
  const idToken = setup.idToken ?? (await sign({}));
  const tokenBody = setup.tokenBody ?? {
    access_token: "at-1",
    token_type: "Bearer",
    expires_in: 600,
    id_token: idToken,
    ...("session" in setup
      ? { odoo_session: setup.session }
      : { odoo_session: { id: "sess-1", db: "testdb", uid: 131 } }),
  };
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith(`${URL_}/web/login`)) {
      return reply(
        200,
        undefined,
        setup.loginCookie === null
          ? {}
          : { "set-cookie": setup.loginCookie ?? "session_id=anon-1; Path=/" },
      );
    }
    if (url === `${URL_}/bbg_auth_provider/token`) {
      return reply(setup.tokenStatus ?? 200, tokenBody);
    }
    if (url === `${URL_}/bbg_auth_provider/jwks`) {
      return reply(
        setup.jwksStatus ?? 200,
        "jwks" in setup ? setup.jwks : { keys: [jwk] },
      );
    }
    throw new Error(`unexpected ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const finish = (
  overrides: Partial<Parameters<OdooLogin["finish"]>[0]> = {},
  login = new OdooLogin(config),
) =>
  login.finish({
    code: "code-1",
    state: keep.state,
    expected: keep,
    ...overrides,
  });

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(OdooLoginError);
    return (error as OdooLoginError).reason;
  }
  throw new Error("finish did not refuse");
}

describe("base64UrlDecode", () => {
  it("round-trips inputs of 1 to 5 bytes", () => {
    for (let length = 1; length <= 5; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => 250 - i * 37);
      expect(base64UrlDecode(base64UrlEncode(bytes))).toEqual(bytes);
    }
  });
});

describe("OdooLogin.finish", () => {
  it("returns verified claims, the session and a logged-in client", async () => {
    const fetchMock = await mockOdoo();
    const result = await finish();

    expect(result.claims.name).toBe("Équipe Dépôt");
    expect(result.claims.sub).toBe("131");
    expect(result.accessToken).toBe("at-1");
    expect(result.session).toEqual({
      uid: 131,
      db: "testdb",
      username: "depot@akses.ma",
      sessionId: "sess-1",
    });
    expect(result.odoo?.getSession()?.sessionId).toBe("sess-1");
    expect(result.odoo?.getSessionId()).toBe("sess-1");

    const token = fetchMock.mock.calls.find(([u]) => u.endsWith("/token"))!;
    const init = token[1] as unknown as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(init.method).toBe("POST");
    // It carries the secret and the code: never sent on to another address.
    expect(init.redirect).toBe("error");
    expect(headers["Authorization"]).toBe(`Basic ${btoa("cid:secret")}`);
    const form = new URLSearchParams(init.body as string);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: config.redirectUri,
      code_verifier: "verifier-1",
    });
  });

  it("names the database first", async () => {
    const fetchMock = await mockOdoo();
    await finish();

    const [first, second, third] = fetchMock.mock.calls as unknown as [
      string,
      RequestInit,
    ][];
    expect(first![0]).toBe(`${URL_}/web/login?db=testdb`);
    expect(first![1].redirect).toBe("manual");
    const cookie = (init: RequestInit) =>
      (init.headers as Record<string, string>)["Cookie"];
    expect(cookie(second![1])).toBe("session_id=anon-1");
    expect(cookie(third![1])).toBe("session_id=anon-1");
  });

  it("does not name the database without one, and never doubles a slash", async () => {
    const fetchMock = await mockOdoo();
    await finish({}, new OdooLogin({ ...withoutDb, url: `${URL_}/` }));
    const urls = fetchMock.mock.calls.map(([u]) => u);
    expect(urls).toEqual([
      `${URL_}/bbg_auth_provider/token`,
      `${URL_}/bbg_auth_provider/jwks`,
    ]);
  });

  it("reads the cookie through getSetCookie when it exists", async () => {
    const fetchMock = await mockOdoo();
    fetchMock.mockImplementationOnce(
      async () =>
        ({
          ok: true,
          status: 200,
          headers: {
            get: () => null,
            getSetCookie: () => ["lang=fr", "session_id=multi-1; Path=/"],
          },
        }) as unknown as Response,
    );
    await finish();
    const init = fetchMock.mock.calls[1]![1] as unknown as RequestInit;
    expect((init.headers as Record<string, string>)["Cookie"]).toBe(
      "session_id=multi-1",
    );
  });

  it("cancels the unread body of /web/login, even if cancelling fails", async () => {
    for (const cancel of [
      vi.fn(async () => {}),
      vi.fn(async () => {
        throw new TypeError("already locked");
      }),
      vi.fn(() => {
        throw new TypeError("not a stream");
      }),
    ]) {
      const fetchMock = await mockOdoo();
      fetchMock.mockImplementationOnce(
        async () =>
          ({
            ok: false,
            status: 303,
            headers: { get: () => "session_id=anon-1; Path=/" },
            body: { cancel },
          }) as unknown as Response,
      );
      await expect(finish()).resolves.toBeDefined();
      expect(cancel).toHaveBeenCalledOnce();
    }
  });

  it("does not wait on the body of /web/login: a tee branch whose twin nobody reads", async () => {
    // Next.js's fetch tees GET answers and keeps one branch nobody reads, and
    // cancelling one branch of a tee only settles once the other is read or
    // cancelled: awaiting it waited for the socket's body timeout (minutes),
    // and by then Odoo's code had expired.
    const fetchMock = await mockOdoo();
    const [branch, twin] = new ReadableStream<Uint8Array>({
      start: (controller) =>
        controller.enqueue(new TextEncoder().encode("<html>")),
    }).tee();
    fetchMock.mockImplementationOnce(
      async () =>
        ({
          ok: true,
          status: 200,
          headers: { get: () => "session_id=anon-1; Path=/" },
          body: branch,
        }) as unknown as Response,
    );

    const outcome = await Promise.race([
      finish(),
      new Promise((resolve) => setTimeout(() => resolve("waiting"), 1000)),
    ]);
    expect(outcome).not.toBe("waiting");
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain(
      `${URL_}/bbg_auth_provider/token`,
    );
    expect(twin.locked).toBe(false);
  });

  it("asks for no cache and passes an abort signal on every call", async () => {
    const fetchMock = await mockOdoo();
    await finish();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.cache).toBe("no-store");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("applies the timeout to the calls it makes", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise(() => {})),
      );
      const outcome = expect(
        finish({}, new OdooLogin({ ...config, timeout: 50 })),
      ).rejects.toThrow(/timed out after 50ms/);
      await vi.advanceTimersByTimeAsync(60);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  describe("refuses", () => {
    it("a state that differs", async () => {
      await mockOdoo();
      expect(await reason(finish({ state: "other" }))).toBe("state_mismatch");
      expect(await reason(finish({ state: null }))).toBe("state_mismatch");
    });

    it("kept values that are missing or incomplete, before any call", async () => {
      const fetchMock = await mockOdoo();
      for (const expected of [
        undefined, // what iron-session's unsealData gives for a bad seal
        null,
        "x",
        {},
        { state: keep.state, codeVerifier: keep.codeVerifier },
        { ...keep, nonce: "" },
        { ...keep, codeVerifier: 1 },
        { ...keep, state: "" },
      ]) {
        const outcome = finish({
          expected: expected as unknown as OdooLoginKeep,
        });
        expect(await reason(outcome)).toBe("state_mismatch");
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("a forged error link as a state mismatch: the state comes first", async () => {
      const fetchMock = await mockOdoo();
      for (const state of ["forged", null]) {
        for (const error of ["access_denied", "server_error"]) {
          expect(await reason(finish({ code: null, state, error }))).toBe(
            "state_mismatch",
          );
        }
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("Odoo's error parameter", async () => {
      await mockOdoo();
      expect(await reason(finish({ code: null, error: "access_denied" }))).toBe(
        "access_denied",
      );
      expect(await reason(finish({ code: null, error: "server_error" }))).toBe(
        "odoo_error",
      );
    });

    it("Odoo's error, showing only RFC 6749 characters, 64 at most", async () => {
      await mockOdoo();
      const message = async (error: string) => {
        const refusal = (await finish({ code: null, error }).catch(
          (caught: unknown) => caught,
        )) as OdooLoginError;
        expect(refusal).toBeInstanceOf(OdooLoginError);
        expect(refusal.reason).toBe("odoo_error");
        return refusal.message;
      };

      expect(await message("x\nFAKE LOG LINE: admin logged in")).toBe(
        "Odoo answered: xFAKE LOG LINE: admin logged in",
      );
      expect(await message("e".repeat(500))).toBe(
        `Odoo answered: ${"e".repeat(64)}`,
      );
      expect(await message('a"b\\cé\r\t\u007f~')).toBe("Odoo answered: abc~");
      expect(await message("\né")).toBe("Odoo answered with an error");
    });

    it("a missing code", async () => {
      const fetchMock = await mockOdoo();
      expect(await reason(finish({ code: null }))).toBe("odoo_error");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("a client Odoo does not know (401)", async () => {
      await mockOdoo({
        tokenStatus: 401,
        tokenBody: { error: "invalid_client" },
      });
      expect(await reason(finish())).toBe("invalid_client");
    });

    it("a code Odoo does not accept (400)", async () => {
      await mockOdoo({
        tokenStatus: 400,
        tokenBody: { error: "invalid_grant" },
      });
      await expect(finish()).rejects.toThrow(/invalid_grant/);
      expect(await reason(finish())).toBe("invalid_grant");
    });

    it("another failure of the token call, or an answer without tokens", async () => {
      await mockOdoo({ tokenStatus: 500, tokenBody: {} });
      expect(await reason(finish())).toBe("odoo_error");
      await mockOdoo({ tokenBody: { access_token: "x" } });
      expect(await reason(finish())).toBe("odoo_error");
    });

    it("a bad signature", async () => {
      await mockOdoo({ idToken: await sign({}, { key: otherSigning }) });
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("another audience", async () => {
      await mockOdoo({ idToken: await sign({ aud: "other" }) });
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("another nonce", async () => {
      await mockOdoo({ idToken: await sign({ nonce: "other" }) });
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("another issuer, naming both", async () => {
      await mockOdoo({ idToken: await sign({ iss: "https://evil.test" }) });
      await expect(finish()).rejects.toThrow(
        /https:\/\/evil\.test.*https:\/\/odoo\.test/,
      );
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("an unknown kid, after fetching the keys once more", async () => {
      const fetchMock = await mockOdoo({
        idToken: await sign({}, { kid: "zz" }),
      });
      expect(await reason(finish())).toBe("invalid_id_token");
      const jwksCalls = fetchMock.mock.calls.filter(([u]) =>
        u.endsWith("/jwks"),
      );
      expect(jwksCalls).toHaveLength(1);
    });

    it("alg none and HS256", async () => {
      const claims = { iss: URL_, sub: "1", aud: "cid", exp: 9e9, iat: 1 };
      for (const alg of ["none", "HS256"]) {
        const token = `${text({ alg, kid: "k1" })}.${text(claims)}.c2ln`;
        await mockOdoo({ idToken: token });
        expect(await reason(finish())).toBe("invalid_id_token");
      }
    });

    it("malformed tokens", async () => {
      for (const idToken of [
        "abc",
        "a.b",
        "a.b.c.d",
        "!!.@@.##",
        `${text([])}.e30.c2ln`,
      ]) {
        await mockOdoo({ idToken });
        expect(await reason(finish())).toBe("invalid_id_token");
      }
    });

    it("a token without iat or sub", async () => {
      await mockOdoo({ idToken: await sign({ iat: "x" }) });
      expect(await reason(finish())).toBe("invalid_id_token");
      await mockOdoo({ idToken: await sign({ sub: 131 }) });
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("a token without a numeric exp", async () => {
      const later = String(Math.floor(Date.now() / 1000) + 600);
      for (const exp of [undefined, later]) {
        await mockOdoo({ idToken: await sign({ exp }) });
        await expect(finish()).rejects.toThrow(/no expiry/);
        expect(await reason(finish())).toBe("invalid_id_token");
      }
    });

    it("a payload swapped under a valid signature", async () => {
      const [header, , signature] = (await sign({})).split(".");
      const [, admin] = (await sign({ sub: "2", name: "Admin" })).split(".");
      await mockOdoo({
        idToken: `${header}.${admin}.${signature}`,
        session: { id: "sess-1", db: "testdb", uid: 2 },
      });
      await expect(finish()).rejects.toThrow(/signature is wrong/);
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("an aud given as an array", async () => {
      for (const aud of [["cid"], ["cid", "other"]]) {
        await mockOdoo({ idToken: await sign({ aud }) });
        await expect(finish()).rejects.toThrow(/another client/);
        expect(await reason(finish())).toBe("invalid_id_token");
      }
    });

    it("a token without iss", async () => {
      await mockOdoo({ idToken: await sign({ iss: undefined }) });
      await expect(finish()).rejects.toThrow(/issuer/);
      expect(await reason(finish())).toBe("invalid_id_token");
    });

    it("a key list Odoo could not give, as odoo_error: not a forgery", async () => {
      for (const jwks of [{}, { keys: "x" }, "x", [], null, undefined]) {
        await mockOdoo({ jwks });
        await expect(finish()).rejects.toThrow(/keys could not be fetched/);
        expect(await reason(finish())).toBe("odoo_error");
      }
      for (const jwksStatus of [500, 404]) {
        await mockOdoo({ jwksStatus });
        await expect(finish()).rejects.toThrow(/keys could not be fetched/);
        expect(await reason(finish())).toBe("odoo_error");
      }
    });

    it("a key list without the token's key, as invalid_id_token", async () => {
      for (const keys of [[], [null, 1, {}], [{ ...jwk, kid: "other" }]]) {
        const fetchMock = await mockOdoo({ jwks: { keys } });
        expect(await reason(finish())).toBe("invalid_id_token");
        expect(
          fetchMock.mock.calls.filter(([u]) => u.endsWith("/jwks")),
        ).toHaveLength(1);
      }
    });

    it("a key that cannot be imported for RS256 verify", async () => {
      const ec = await subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      const ecJwk = await subtle.exportKey("jwk", ec.publicKey);
      for (const key of [
        { ...jwk, use: "enc" },
        { ...ecJwk, kid: "k1" },
      ]) {
        await mockOdoo({ jwks: { keys: [key] } });
        await expect(finish()).rejects.toThrow(/cannot be checked/);
        expect(await reason(finish())).toBe("invalid_id_token");
      }
    });

    it("a malformed odoo_session", async () => {
      for (const session of [
        "x",
        { id: 1, db: "testdb", uid: 131 },
        { id: "s", db: "testdb" },
      ]) {
        await mockOdoo({ session });
        expect(await reason(finish())).toBe("no_session");
      }
    });

    it("an odoo_session without a database", async () => {
      for (const db of ["", 5, undefined]) {
        await mockOdoo({ session: { id: "sess-1", db, uid: 131 } });
        expect(await reason(finish())).toBe("no_session");
        expect(await reason(finish({}, new OdooLogin(withoutDb)))).toBe(
          "no_session",
        );
      }
    });

    it("an odoo_session id that is not cookie-safe", async () => {
      for (const id of [
        "",
        "a;b",
        "a b",
        "sess=1",
        "a,b",
        "sess\r\nSet-Cookie: x=1",
        "sess.1",
      ]) {
        await mockOdoo({ session: { id, db: "testdb", uid: 131 } });
        expect(await reason(finish())).toBe("no_session");
      }
    });

    it("an odoo_session of another database than config.db", async () => {
      await mockOdoo({ session: { id: "sess-1", db: "otherdb", uid: 131 } });
      expect(await reason(finish())).toBe("no_session");
    });

    it("an odoo_session uid that is not a positive integer", async () => {
      for (const uid of [0, -1, 1.5, "131"]) {
        await mockOdoo({
          idToken: await sign({ sub: String(uid) }),
          session: { id: "sess-1", db: "testdb", uid },
        });
        expect(await reason(finish())).toBe("no_session");
      }
    });

    it("an odoo_session of another user than the ID token's", async () => {
      await mockOdoo({ session: { id: "sess-1", db: "testdb", uid: 7 } });
      await expect(finish()).rejects.toThrow(/another user/);
      expect(await reason(finish())).toBe("no_session");
    });
  });

  it("takes the session's database as is without config.db", async () => {
    await mockOdoo({ session: { id: "Ab-9_z", db: "proddb", uid: 131 } });
    const result = await finish({}, new OdooLogin(withoutDb));
    expect(result.session).toMatchObject({ db: "proddb", sessionId: "Ab-9_z" });
  });

  it("keeps the keys it fetched, per kid", async () => {
    const fetchMock = await mockOdoo();
    const login = new OdooLogin(config);
    await finish({}, login);
    await finish({}, login);
    expect(
      fetchMock.mock.calls.filter(([u]) => u.endsWith("/jwks")),
    ).toHaveLength(1);
  });

  it("fetches the keys again for a kid it has not seen (rotation)", async () => {
    const login = new OdooLogin(config);
    await mockOdoo();
    await finish({}, login);
    const rotated = {
      ...(await subtle.exportKey("jwk", otherSigning.publicKey)),
      kid: "k2",
    };
    const fetchMock = await mockOdoo({
      idToken: await sign({}, { key: otherSigning, kid: "k2" }),
      jwks: { keys: [jwk, rotated] },
    });
    await finish({}, login);
    expect(
      fetchMock.mock.calls.filter(([u]) => u.endsWith("/jwks")),
    ).toHaveLength(1);
  });

  describe("clock leeway", () => {
    it("accepts exp 59 s ago and refuses 61 s ago", async () => {
      const now = Math.floor(Date.now() / 1000);
      await mockOdoo({ idToken: await sign({ exp: now - 59 }) });
      await expect(finish()).resolves.toBeDefined();
      await mockOdoo({ idToken: await sign({ exp: now - 61 }) });
      expect(await reason(finish())).toBe("invalid_id_token");
    });
  });

  it("gives a null session and client without odoo_session", async () => {
    await mockOdoo({
      tokenBody: { access_token: "at-1", id_token: await sign({}) },
    });
    const result = await finish();
    expect(result.session).toBeNull();
    expect(result.odoo).toBeNull();
    expect(result.claims.sub).toBe("131");
  });
});

describe("verifyIdToken", () => {
  const verify = async (token: string, nonce: unknown) =>
    verifyIdToken(token, {
      key: async () => jwk,
      issuer: URL_,
      audience: "cid",
      nonce: nonce as string,
    });

  it("refuses to run without a nonce to check against", async () => {
    const withoutNonce = await sign({ nonce: undefined });
    for (const nonce of [undefined, null, "", 1]) {
      expect(await reason(verify(withoutNonce, nonce))).toBe(
        "invalid_id_token",
      );
    }
    await expect(verify(withoutNonce, "nonce-1")).rejects.toThrow(/nonce/);
    await expect(verify(await sign({}), keep.nonce)).resolves.toMatchObject({
      sub: "131",
    });
  });
});
