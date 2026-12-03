let webCryptoPromise: Promise<Crypto> | undefined;

/**
 * Not a literal in `import()`, so no bundler tries to resolve it: esbuild
 * ignores the webpack and vite comments and fails on a literal `node:crypto`.
 */
const NODE_CRYPTO = "node:crypto";

/**
 * WebCrypto from `globalThis.crypto`, or from `node:crypto` where the global
 * has no `subtle`: Node 18 has no global `crypto`, and jsdom's has no
 * `subtle`. A browser or React build never resolves `node:crypto`. Resolved
 * once.
 */
export function getWebCrypto(): Promise<Crypto> {
  webCryptoPromise ??= globalThis.crypto?.subtle
    ? Promise.resolve(globalThis.crypto)
    : (
        import(
          /* webpackIgnore: true */ /* @vite-ignore */ NODE_CRYPTO
        ) as Promise<{ webcrypto: Crypto }>
      ).then((m) => m.webcrypto);
  return webCryptoPromise;
}

/** Base64url without padding (RFC 4648 section 5). */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** `bytes` random bytes as base64url: 43 characters for the default 32. */
export async function randomToken(bytes = 32): Promise<string> {
  const crypto = await getWebCrypto();
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** PKCE `S256` challenge: base64url(SHA-256(verifier)). */
export async function codeChallenge(verifier: string): Promise<string> {
  const crypto = await getWebCrypto();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64UrlEncode(new Uint8Array(digest));
}
