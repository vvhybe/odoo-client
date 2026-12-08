<!-- markdownlint-disable MD033 -->
<h1>
  <img src=".github/assets/logo.svg" alt="@vvhybe/odoo-client logo" width="35" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Odoo Client</span>
</h1>

<p align="center">
  <img src=".github/assets/banner.svg" alt="@vvhybe/odoo-client banner" width="100%"/>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@vvhybe/odoo-client"><img src="https://img.shields.io/npm/v/@vvhybe/odoo-client?color=1D9E75&labelColor=0D1117" alt="npm version"/></a>
  <a href="https://github.com/vvhybe/odoo-client/actions/workflows/ci.yml"><img src="https://github.com/vvhybe/odoo-client/actions/workflows/ci.yml/badge.svg" alt="CI"/></a>
  <a href="https://doi.org/10.5281/zenodo.23422737"><img src="https://zenodo.org/badge/1191739572.svg" alt="DOI"></a>
  <a href="https://codecov.io/gh/vvhybe/odoo-client"><img src="https://img.shields.io/codecov/c/github/vvhybe/odoo-client?color=7F77DD&labelColor=0D1117" alt="coverage"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow?labelColor=0D1117" alt="license"/></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D18-339933?labelColor=0D1117" alt="Node.js"/>
  <img src="https://img.shields.io/badge/Odoo-14--20-714B67?labelColor=0D1117" alt="Odoo"/>
</p>

> Type-safe JSON-2, JSON-RPC and XML-RPC client for Odoo — works with Node.js, Next.js, React and any modern JS runtime.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Features</span>
</h2>

- **Three protocols** — JSON-2 (`/json/2/{model}/{method}`, Odoo 19+), JSON-RPC (`/web/dataset/call_kw`) and XML-RPC (`/xmlrpc/2/object`) in one package
- **JSON-2** — the API Odoo 20 recommends: an API key per call, no session, errors as HTTP statuses
- **Fleets** — `OdooFleet` calls many Odoo instances with bounded concurrency, and reports per instance instead of failing all
- **Full TypeScript** — typed domains, field values, ORM options, and error classes
- **Auth strategies** — session/password auth or API key (Odoo 14+)
- **Retry & timeout** — reads are retried with exponential backoff on network failures and timeouts; errors returned by Odoo and calls that change data are never retried, unless you mark a method idempotent
- **Async pagination** — `orm.paginate()` async generator for bulk record processing
- **Zero dependencies** — uses native `fetch` (Node 18+, all browsers)
- **Login with Odoo** — OpenID Connect with PKCE through `OdooLogin`, returning an Odoo session
- **Typed errors** — `OdooAuthenticationError`, `OdooAccessError`, `OdooValidationError`, etc.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Architecture</span>
</h2>

<p align="center">
  <img src=".github/assets/architecture.svg" alt="@vvhybe/odoo-client architecture diagram" width="860"/>
</p>

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">How it works</span>
</h3>

`OdooConnect` is the single entry point. It wires together three layers:

**Services** sit in the middle and own all business logic — `AuthService` handles the auth paths (session, XML-RPC password, API key, JSON-2 bearer key), `OrmService` translates your method calls into the correct RPC payloads and handles version-specific API differences between Odoo 14 and 20.

**Clients** at the bottom do exactly one thing: fire an HTTP request and deserialise the response. `JsonRpcClient` owns the session cookie across calls in Node.js environments. `XmlRpcClient` includes a zero-dependency XML serialiser/deserialiser. `Json2Client` sends the API key with every call and holds no state.

**Shared infra** (retry, typed errors) is used by both clients. Errors returned by Odoo are never retried — they surface immediately. Network failures and timeouts back off exponentially, for reads only: a call that may change data is sent once, so a lost response never applies it twice.

The protocol is hot-swappable — set `protocol: 'xmlrpc'` or `protocol: 'json2'` and the same ORM API routes through that protocol. The service layer never knows the difference.

`OdooFleet` sits above `OdooConnect`: it holds one connection per Odoo instance and queues calls under a global and a per-instance limit.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Requirements</span>
</h2>

- Node.js ≥ 18 (for native `fetch` and `DOMParser`)
- Odoo 14, 15, 16, 17, 18, 19, 20 (JSON-2 needs Odoo 19 or later)

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Installation</span>
</h2>

```bash
npm install @vvhybe/odoo-client
# or
pnpm add @vvhybe/odoo-client
# or
yarn add @vvhybe/odoo-client
```

**From GitHub Packages.** Each release is also published to GitHub Packages. npmjs.com needs no setup; GitHub Packages needs an `.npmrc` next to your `package.json` and a personal access token (classic) with the `read:packages` scope:

```ini
@vvhybe:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Then `npm install @vvhybe/odoo-client` as above, with `GITHUB_TOKEN` set in your environment.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Quick start</span>
</h2>

```ts
import { OdooConnect } from '@vvhybe/odoo-client';

// Option A: factory method (authenticates immediately)
const odoo = await OdooConnect.connect({
  url: 'https://mycompany.odoo.com',
  db: 'mydb',
  username: 'admin@example.com',
  password: 'secret',
});

// Option B: manual
const odoo = new OdooConnect({ url, db, username, password });
await odoo.authenticate();

// CRUD
const partners = await odoo.orm.searchRead('res.partner', [['is_company', '=', true]], {
  fields: ['name', 'email', 'phone'],
  limit: 50,
  order: 'name asc',
});

const id = await odoo.orm.create('res.partner', { name: 'Acme Corp', is_company: true });
await odoo.orm.write('res.partner', [id], { phone: '+1 555 0100' });
await odoo.orm.unlink('res.partner', [id]);
```

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Configuration</span>
</h2>

```ts
interface OdooConfig {
  url: string;           // Base URL — e.g. https://mycompany.odoo.com
  db: string;            // Database name (sent as X-Odoo-Database over JSON-2)
  username?: string;     // Required for password/apiKey auth; not used by json2
  password?: string;     // Required for password auth
  apiKey?: string;       // Alternative to password (Odoo 14+); the only credential of json2
  protocol?: 'jsonrpc' | 'xmlrpc' | 'json2';  // Default: 'jsonrpc'
  timeout?: number;      // ms. Default: 30000
  retries?: number;      // Retries of a read after a network failure or timeout. Default: 3
  retryDelay?: number;   // Base backoff ms. Default: 500
  context?: OdooContext; // Merged into every RPC call
  session?: OdooSession; // Start logged in with an existing session (JSON-RPC only; needs sessionId)
  version?: OdooVersion; // 14–20. Default: 20. json2 needs 19 or later
}
```

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">API reference</span>
</h2>

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;"><code>OdooConnect</code></span>
</h3>

| Method | Description |
| --- | --- |
| `new OdooConnect(config)` | Create instance (does not authenticate) |
| `OdooConnect.connect(config)` | Create + authenticate in one step |
| `odoo.authenticate()` | Authenticate and return the session |
| `odoo.getSession()` | Returns current `OdooSession` or `null` |
| `odoo.getSessionId()` | Returns the session id the client holds (so an app can store it), or `null` |
| `odoo.disconnect()` | Clears the session |
| `odoo.serverVersion()` | The server's version (`{ version, versionInfo }`), without authentication |
| `odoo.orm` | `OrmService` — see below |
| `odoo.auth` | `AuthService` — low-level auth access |
| `odoo.jsonRpc` | `JsonRpcClient` — direct RPC access |
| `odoo.xmlRpc` | `XmlRpcClient` — direct RPC access |
| `odoo.json2` | `Json2Client` — direct JSON-2 access |

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;"><code>OrmService</code> (<code>odoo.orm</code>)</span>
</h3>

<h4>
  <img src=".github/assets/logo.svg" alt="logo" width="18" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Read</span>
</h4>

```ts
// Search + read in one call
orm.searchRead<T>(model, domain?, options?): Promise<T[]>

// Read by ids
orm.read<T>(model, ids, options?): Promise<T[]>

// Read one record — throws OdooNotFoundError if missing
orm.readOne<T>(model, id, options?): Promise<T>

// Search and return ids
orm.search(model, domain?, options?): Promise<number[]>

// Count matching records
orm.searchCount(model, domain?, context?): Promise<number>

// Autocomplete helper: returns [(id, display_name), ...]
orm.nameSearch(model, name, domain?, limit?, context?): Promise<[number, string][]>

// Async generator — yields pages of records
orm.paginate<T>(model, domain?, options?): AsyncGenerator<T[]>
```

<h4>
  <img src=".github/assets/logo.svg" alt="logo" width="18" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Write</span>
</h4>

```ts
// Create one record — returns new id
orm.create(model, values, context?): Promise<number>

// Create multiple records — returns list of ids
orm.createMany(model, valuesList, context?): Promise<number[]>

// Update records
orm.write(model, ids, values, context?): Promise<boolean>

// Delete records
orm.unlink(model, ids, context?): Promise<boolean>
```

<h4>
  <img src=".github/assets/logo.svg" alt="logo" width="18" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Metadata / advanced</span>
</h4>

```ts
// Get field definitions
orm.fieldsGet(model, attributes?, context?): Promise<OdooFieldsGet>

// Call any model method, every argument by keyword (works over every protocol)
orm.call<T>(model, method, kwargs?, { ids?, context?, idempotent? }?): Promise<T>

// Call any model method with positional args (not over json2)
orm.callMethod<T>(model, method, args?, kwargs?, context?): Promise<T>
```

```ts
// A record method: the records go in `ids`
await odoo.orm.call('sale.order', 'action_confirm', {}, { ids: [42] });

// A method your module makes idempotent (an upsert): let the library retry it
await odoo.orm.call('product.template', 'upsert_from_catalog', { rows }, { idempotent: true });
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Domain syntax</span>
</h3>

Domains follow Odoo's standard domain format:

```ts
import type { OdooDomain } from '@vvhybe/odoo-client';

const domain: OdooDomain = [
  ['is_company', '=', true],
  ['country_id.code', '=', 'MA'],
];

// Logical operators
const complex: OdooDomain = [
  '|',
  ['email', 'ilike', '@gmail.com'],
  ['email', 'ilike', '@yahoo.com'],
];
```

Supported leaf operators: `=`, `!=`, `>`, `>=`, `<`, `<=`, `like`, `ilike`, `not like`, `not ilike`, `in`, `not in`, `child_of`, `parent_of`, `=like`, `=ilike`.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Typed records</span>
</h3>

```ts
import type { TypedOdooRecord } from '@vvhybe/odoo-client';

interface ResPartner {
  name: string;
  email: string;
  phone: string | false;
  is_company: boolean;
  country_id: [number, string] | false;
}

const partners = await odoo.orm.searchRead<TypedOdooRecord<ResPartner>>(
  'res.partner',
  [['is_company', '=', true]],
  { fields: ['name', 'email', 'phone', 'country_id'] },
);

// partners[0].name is string ✓
// partners[0].id is number ✓
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Model types</span>
</h3>

Instead of writing model interfaces by hand, generate them from the server's own field definitions (`fields_get`):

```bash
ODOO_URL=https://mycompany.odoo.com ODOO_DB=mydb ODOO_USERNAME=admin@example.com ODOO_PASSWORD=secret \
  npx @vvhybe/odoo-client typegen res.partner sale.order --out src/odoo-types.ts
```

- Credentials come only from `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, and `ODOO_PASSWORD` or `ODOO_API_KEY`. With an API key, the command uses XML-RPC. Set `ODOO_VERSION` (14–20) for servers older than 20.
- Without `--out`, the file is printed. `--out` creates missing folders.
- Each model becomes one interface named in PascalCase (`sale.order` → `SaleOrder`), typed the way `searchRead` returns values: many2one `[number, string] | false`, x2many `number[]`, selection a union of its keys, text and date fields `string | false`. Each field keeps its label as a doc comment.
- The output has no timestamp or server details, so regenerating gives clean diffs.
- Exit codes: `0` success, `1` usage, environment or file-writing error, `2` Odoo error. An `ODOO_URL` with a user name or password is refused, so it never appears in an error message. Two models that would get the same interface name (`res.partner` and `res_partner`) are refused too.

Every field is declared. For a `searchRead` that asks for some fields only, pick them:

```ts
import type { TypedOdooRecord } from '@vvhybe/odoo-client';
import type { ResPartner } from './odoo-types';

type PartnerRow = TypedOdooRecord<Pick<ResPartner, 'name' | 'email' | 'company_type'>>;

const partners = await odoo.orm.searchRead<PartnerRow>('res.partner', [], {
  fields: ['name', 'email', 'company_type'],
});
// partners[0].company_type is "person" | "company" | false ✓
```

The same generator is available as functions: `generateModelTypes(model, fieldsGet)` and `generateTypesFile([{ model, fields }])`.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Pagination</span>
</h3>

```ts
// Process all active products in pages of 200
for await (const page of odoo.orm.paginate('product.product', [['active', '=', true]], {
  fields: ['name', 'default_code', 'list_price'],
  pageSize: 200,
})) {
  await syncToDatabase(page);
  console.log(`Synced ${page.length} products`);
}
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Using API keys (Odoo 14+)</span>
</h3>

```ts
const odoo = await OdooConnect.connect({
  url: 'https://mycompany.odoo.com',
  db: 'mydb',
  username: 'admin@example.com',
  apiKey: process.env.ODOO_API_KEY,
});
```

Generate API keys in Odoo under **Settings → Users → your user → API Keys**.

With `protocol` `'jsonrpc'` or `'xmlrpc'`, an API key is checked through XML-RPC (`/xmlrpc/2/common`), which Odoo deprecated in 19. On Odoo 19 or later, use JSON-2 instead.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">JSON-2 (Odoo 19+)</span>
</h3>

Odoo 19 deprecated its external RPC endpoints (`/xmlrpc`, `/xmlrpc/2` and `/jsonrpc`) and scheduled their removal for **Odoo 22**; Odoo 20 recommends the JSON-2 API instead. Set `protocol: 'json2'` and give an API key: the ORM API stays the same.

```ts
const odoo = new OdooConnect({
  url: 'https://mycompany.odoo.com',
  db: 'mydb',                     // sent as X-Odoo-Database
  apiKey: process.env.ODOO_API_KEY,
  protocol: 'json2',
  context: { lang: 'fr_FR' },     // see "Context" below
});

const session = await odoo.authenticate(); // optional: checks the key, returns { uid, db, username, partnerDisplayName }
const products = await odoo.orm.searchRead('product.template', [['sale_ok', '=', true]], {
  fields: ['name', 'list_price'],
  limit: 50,
});
```

**How it authenticates.** Every call is `POST {url}/json/2/{model}/{method}` with `Authorization: bearer <apiKey>` and `X-Odoo-Database: <db>`. There is no session and nothing to refresh: ORM calls work without `authenticate()`, and keep working after `disconnect()`. `authenticate()` only checks the key and learns who it acts as: `res.users.context_get` for the `uid`, then `res.users.read` for the login (both retried on network failures). A wrong key is answered 401 and thrown as `OdooAuthenticationError`. Calls are sent with `credentials: 'omit'`, so a browser's Odoo session cookie never rides along (Odoo refuses a session cookie and an `X-Odoo-Database` that disagree). `config.session` cannot be combined with `json2`.

The key needs the `rpc` scope, which is what Odoo's **API Keys** dialog creates. Odoo 20 can also make read-only keys (they start with `ro_`): reads work, and a write fails in the database (HTTP 500, `psycopg2.errors.ReadOnlySqlTransaction`), thrown as `OdooAccessError`.

**Keyword arguments only.** JSON-2 has no positional arguments: the records go in `ids`, everything else by name. The helpers translate:

| Helper | JSON-2 body |
| --- | --- |
| `searchRead(model, domain, { fields, offset, limit, order })` | `{ domain, fields, offset, limit, order }` |
| `search(model, domain, { offset, limit, order })` | `{ domain, offset, limit, order }` |
| `searchCount(model, domain)` | `{ domain }` |
| `read(model, ids, { fields })` | `{ ids, fields }` |
| `nameSearch(model, name, domain, limit)` | `{ name, domain, limit }` |
| `create(model, values)` / `createMany(model, list)` | `{ vals_list: [...] }` (returns the new ids) |
| `write(model, ids, values)` | `{ ids, vals }` |
| `unlink(model, ids)` | `{ ids }` |
| `fieldsGet(model, attributes)` | `{ attributes }` |
| `call(model, method, kwargs, { ids, context })` | `{ ids, ...kwargs, context }` |

Options you leave out are not sent, so Odoo's own defaults apply: unlike over JSON-RPC (80), a `searchRead` without `limit` returns every match, as over XML-RPC. `callMethod` with positional `args` throws an `OdooConfigError` over JSON-2; use `orm.call`. `createMany` never falls back to one `create` per record. Methods that take no records (`@api.model`, such as `search_read` or `create`) refuse `ids` with a 422.

**Context.** Odoo runs a JSON-2 call with the `context` sent with it and nothing else: not the user's language or time zone. Put `lang` (and `tz`, `allowed_company_ids`…) in `config.context` or in the call's context when it matters, for example before writing a translatable field.

**Errors.** Odoo answers an error with an HTTP status and a JSON body: `{ name, message, arguments, context, debug, timestamp }`, where `name` is the exception class. The library maps it like a JSON-RPC error and keeps the status on the error as `error.status` (see the table under "Error handling"). An answer that is not Odoo's JSON, such as a proxy's 502 or the HTML 404 Odoo sends for an unknown database, becomes an `OdooNetworkError` (408, 429, 502, 503, 504: retried for reads) or an `OdooRpcError`.

**Server version.** `odoo.serverVersion()` reads `GET /web/version` (no key needed): `{ version: '20.0', versionInfo: [20, 0, 0, 'final', 0, ''] }`.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">XML-RPC protocol</span>
</h3>

```ts
const odoo = await OdooConnect.connect({
  url: 'https://mycompany.odoo.com',
  db: 'mydb',
  username: 'admin@example.com',
  password: 'secret',
  protocol: 'xmlrpc',           // ← switch here; the rest of the API is identical
});

const ids = await odoo.orm.search('sale.order', [['state', '=', 'sale']]);
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Error handling</span>
</h3>

```ts
import {
  OdooAuthenticationError,
  OdooAccessError,
  OdooValidationError,
  OdooNotFoundError,
  OdooNetworkError,
  OdooTimeoutError,
  OdooRpcError,
} from '@vvhybe/odoo-client';

try {
  await odoo.orm.create('res.partner', { name: '' });
} catch (error) {
  if (error instanceof OdooValidationError) {
    console.error('Validation failed:', error.message);
  } else if (error instanceof OdooAccessError) {
    console.error('Permission denied:', error.message);
  } else if (error instanceof OdooNetworkError) {
    console.error('Network issue:', error.message, error.cause);
  } else if (error instanceof OdooTimeoutError) {
    console.error('Timed out after', error.timeoutMs, 'ms');
  }
}
```

Odoo's exceptions map to these classes. JSON-RPC and JSON-2 use the exception class in the error's `name`, and XML-RPC uses the fault code. Over JSON-2 the HTTP status is kept as `error.status`:

| Odoo raises | JSON-RPC / JSON-2 `name` | JSON-2 status | XML-RPC `faultCode` | Thrown as |
| --- | --- | --- | --- | --- |
| Wrong login or API key | `odoo.exceptions.AccessDenied`, or `werkzeug.exceptions.Unauthorized` over JSON-2 | 403, 401 | 3 | `OdooAuthenticationError` |
| Expired session | `odoo.http.SessionExpiredException` (code 100) | — | — | `OdooSessionExpiredError`, a subclass of `OdooAuthenticationError` |
| No access right | `odoo.exceptions.AccessError` (JSON-2 also: a write with a read-only key, `psycopg2.errors.ReadOnlySqlTransaction`) | 403 (500) | 4 | `OdooAccessError` |
| Business rule or constraint | `odoo.exceptions.UserError`, `ValidationError`, `RedirectWarning` | 422 (`RedirectWarning`: 500) | 2 | `OdooValidationError` |
| Deleted record | `odoo.exceptions.MissingError` | 404 | — | `OdooNotFoundError` |
| Unknown model or method, bad arguments | `werkzeug.exceptions.NotFound`, `UnprocessableEntity` | 404, 422 | 1 | `OdooRpcError` |
| Anything else | any other (e.g. `builtins.ValueError` for an unknown field) | 500 | 1 | `OdooRpcError` (`exceptionType`, `debug`) |

None of these is retried: Odoo already answered, and sending the call again gives the same answer.

**Retries.** Only network failures and timeouts are retried, and only for calls that read: `search_read`, `read`, `search`, `search_count`, `name_search`, `fields_get`, the `web_*` readers, `read_group` and authentication. `create`, `write`, `unlink`, custom methods (`call`, `callMethod`) and custom paths (`callPath`) are sent once. If the response to one of them is lost, Odoo may already have applied it, so read the data again before you retry.

When your own server method is safe to send twice (an idempotent upsert, for example one keyed on an external reference), say so and the library retries it like a read, over every protocol:

```ts
await odoo.orm.call('product.template', 'upsert_from_catalog', { rows }, { idempotent: true });
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Next.js App Router</span>
</h3>

```ts
// lib/odoo.ts (server-only)
import { OdooConnect } from '@vvhybe/odoo-client';

let _client: OdooConnect | null = null;

export async function getOdoo() {
  if (_client?.getSession()) return _client;
  _client = await OdooConnect.connect({
    url: process.env.ODOO_URL!,
    db: process.env.ODOO_DB!,
    username: process.env.ODOO_USERNAME!,
    password: process.env.ODOO_PASSWORD!,
  });
  return _client;
}
```

```ts
// app/api/partners/route.ts
import { NextResponse } from 'next/server';
import { getOdoo } from '@/lib/odoo';

export async function GET() {
  const odoo = await getOdoo();
  const partners = await odoo.orm.searchRead('res.partner', [], {
    fields: ['name', 'email'],
    limit: 100,
  });
  return NextResponse.json(partners);
}
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Custom controller calls</span>
</h3>

```ts
// JSON-RPC — call a custom Odoo controller
const result = await odoo.jsonRpc.callPath('/my_module/custom_endpoint', {
  model: 'my.model',
  record_id: 42,
});

// XML-RPC — call a non-standard method directly
const result = await odoo.xmlRpc.executeKw(
  'mydb', uid, 'password',
  'my.model', 'my_custom_method',
  [[42]], { option: true },
);
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">ORM commands (One2many / Many2many)</span>
</h3>

```ts
import type { OdooCommand } from '@vvhybe/odoo-client';

await odoo.orm.write('sale.order', [orderId], {
  order_line: [
    [0, 0, { product_id: 7, product_uom_qty: 3, price_unit: 99.99 }], // CREATE
    [1, 55, { product_uom_qty: 5 }],                                   // UPDATE
    [2, 60, 0],                                                        // DELETE
  ] satisfies OdooCommand[],
});
```

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Many instances: <code>OdooFleet</code></span>
</h2>

`OdooFleet` holds one `OdooConnect` per Odoo instance, by name, and runs your calls under two limits: `concurrency` calls at once across the fleet (default 6) and `perInstance` calls at once on one instance (default 1). It is plain TypeScript, with no dependency.

```ts
import { OdooFleet } from '@vvhybe/odoo-client';

const fleet = new OdooFleet({
  concurrency: 6,
  perInstance: 1,
  defaults: { protocol: 'json2', timeout: 15_000 }, // shared by every instance
});

fleet.add('casablanca', { url: 'https://casa.example.com', db: 'casa', apiKey: keys.casa });
fleet.add('rabat', { url: 'https://rabat.example.com', db: 'rabat', apiKey: keys.rabat });

// One instance
const count = await fleet.run('rabat', (odoo) => odoo.orm.searchCount('product.template'));

// Every instance (or { names: [...] }): never rejects, one result per instance
const results = await fleet.map((odoo, name) =>
  odoo.orm.call('product.template', 'upsert_from_catalog', { rows }, { idempotent: true }),
);
for (const r of results) {
  if (r.ok) console.log(r.name, 'done in', r.ms, 'ms');
  else console.error(r.name, r.error.name, r.error.message);
}

// Health check: server version and the user the credentials act as
const health = await fleet.ping();
// [{ name: 'casablanca', ok: true, value: { version: '20.0', versionInfo: [...], uid: 2 }, ms: 38 }, …]
```

| Member | Description |
| --- | --- |
| `new OdooFleet({ concurrency?, perInstance?, defaults? })` | Limits are whole numbers of at least 1 (`Infinity` for none). Each instance's settings go over `defaults`, key by key |
| `fleet.add(name, config)` | Adds an instance (returns the fleet). Throws `OdooConfigError` for a name already there or invalid settings |
| `fleet.remove(name)` | Removes it; returns whether it was there. Calls already queued or running on it still complete |
| `fleet.has(name)`, `fleet.names()`, `fleet.size` | The registry |
| `fleet.get(name)` | The instance's `OdooConnect`, for use outside the limits |
| `fleet.run(name, fn)` | Runs `fn(odoo, name)` under the limits; resolves or rejects with its outcome |
| `fleet.map(fn, { names? })` | Runs `fn` on every (or each named) instance; resolves with `FleetResult[]` in the order of the names, and never rejects |
| `fleet.ping({ names? })` | `map` with a health check: `{ version, versionInfo, uid }` per instance; never rejects |

A `FleetResult<T>` is `{ name, ok: true, value, ms }` or `{ name, ok: false, error, ms }`. `ms` is the time spent on the instance (its first authentication included, the wait in the queue excluded); an unknown name gives `ok: false` with an `OdooConfigError` and `ms: 0`.

**Order.** Calls wait in a queue. Those of one instance start in the order they were made. Across instances, the instances take turns in the order they began waiting, so one instance with a long backlog does not hold up the others.

**Authentication.** Each connection authenticates on its first call, once, even when several calls start together; if that fails, the next call tries again. With `json2` the key goes with every call, so this only checks it: there is nothing to refresh. With a session (`jsonrpc`), a call that fails with `OdooSessionExpiredError` drops the session and the next call logs in again; the failed call is not sent again (it may have changed data), but `ping()` logs in again and repeats its read. Over `json2`, `ping()` costs two calls (`GET /web/version` and `res.users.context_get`), three on a connection's first use.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Login with Odoo</span>
</h2>

`OdooLogin` lets a user sign in to your app with their Odoo account, through OpenID Connect with PKCE (`S256`). The user never types a password in your app, and your app can receive a ready-to-use Odoo session.

It needs the Odoo module `bbg_auth_provider` on the Odoo side. Register your app there (Settings → Users & Companies → Connected Apps): you give it the return address (`redirectUri`), and Odoo gives you a client id and a client secret. Keep both on the server, for example in environment variables.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">The trip</span>
</h3>

1. Your server calls `login.start()`. It returns the Odoo address to send the browser to (`url`) and the values to remember (`keep`).
2. The user signs in to Odoo, if they are not already, and allows your app.
3. Odoo redirects the browser to your `redirectUri` with `?code=…&state=…`, or with `?error=…`.
4. Your server calls `login.finish()` with those query parameters and the `keep` from step 1. It checks the `state`, swaps the code for tokens, verifies the ID token, and returns the claims and, when Odoo allows it, an Odoo session.

```ts
import { OdooLogin } from '@vvhybe/odoo-client';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const login = new OdooLogin({
  url: required('ODOO_URL'),
  clientId: required('ODOO_CLIENT_ID'),
  clientSecret: required('ODOO_CLIENT_SECRET'),
  redirectUri: 'https://app.example.com/auth/callback',
});

const { url, keep } = await login.start();
// Store `keep`, then redirect the browser to `url`.
```

```ts
import {
  OdooLoginError,
  OdooNetworkError,
  OdooTimeoutError,
} from '@vvhybe/odoo-client';

// In the handler of `redirectUri`, with `query` its URLSearchParams
// and `keep` the value stored at the start:
try {
  const { claims, session, odoo } = await login.finish({
    code: query.get('code'),
    state: query.get('state'),
    error: query.get('error'),
    expected: keep,
  });
  console.log(claims.sub, claims.name, claims.email);
  if (session && odoo) {
    const partners = await odoo.orm.searchRead('res.partner', [], {
      fields: ['name'],
      limit: 5,
    });
    console.log(session.uid, odoo.getSessionId(), partners.length);
  }
} catch (error) {
  if (error instanceof OdooLoginError) {
    console.error('Login refused:', error.reason);
  } else if (error instanceof OdooNetworkError || error instanceof OdooTimeoutError) {
    console.error('Odoo could not be reached');
  } else {
    throw error;
  }
}
```

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;"><code>OdooLogin</code></span>
</h3>

```ts
interface OdooLoginConfig {
  url: string;           // Odoo address your server reaches (token and key calls)
  db?: string;           // Needed when the Odoo serves several databases
  clientId: string;
  clientSecret: string;
  redirectUri: string;   // The return address registered for the app in Odoo
  scope?: string[];      // Default: ['openid', 'profile', 'odoo_session']
  timeout?: number;      // ms. Default: 30000
  version?: OdooVersion; // Passed to the OdooConnect that finish() returns
}
```

| Method | Description |
| --- | --- |
| `login.start({ browserUrl? })` | Returns `{ url, keep }`. `url` is where to send the browser. Pass `browserUrl` when the browser reaches Odoo at a different address than your server does (for example a public host against an internal one). It becomes the address the browser is sent to, so take it from your configuration or an allow-list, never from the request. |
| `login.finish({ code, state, error?, expected })` | Checks the callback and returns `{ claims, accessToken, session, odoo }`. `expected` is the `keep` from `start()`. Throws `OdooLoginError` for every refusal, and `OdooNetworkError` or `OdooTimeoutError` when Odoo cannot be reached. |

`new OdooLogin()` throws an `OdooConfigError` when `url` or `redirectUri` is not an absolute `http` or `https` address, or when `clientId`, `clientSecret` or `redirectUri` is empty.

**`keep`** holds the `state`, the `nonce` and the PKCE `codeVerifier`. The callback is only safe if it comes back unchanged, so your app must seal it between the two requests, and nothing in the browser must be able to read or edit it. Use an httpOnly cookie, encrypted or signed, with `SameSite=Lax` (so the browser sends it back on Odoo's redirect; `Strict` would drop it), `Secure` in production, and a short life of about 10 minutes. Delete it once the callback is handled.

**The result.**

- `claims` are the verified ID token claims: `sub`, `name`, `preferred_username`, `email` and so on, depending on the scopes.
- `accessToken` is the access token, for Odoo's `userinfo` endpoint, which your app calls itself. On an Odoo with several databases, that call also needs the database's `session_id` cookie (see "Several databases"), which the library does not expose; on a one-database Odoo it works as is.
- `session` and `odoo` come from the `odoo_session` scope. `session` is an `OdooSession` (`uid`, `db`, `username`, `sessionId`), and `odoo` is an `OdooConnect` already logged in with it (JSON-RPC). Both are `null` when Odoo did not grant that scope, for example if you left it out of `scope`.

**What is checked in the ID token.** The algorithm must be `RS256`; the signature must match a key of Odoo's JWKS (fetched on demand, and once more if the `kid` is new); `iss` must be the origin of `url`; `aud` must be `clientId`; `exp` must not be past (60 seconds of leeway); `nonce` must be the one from `start()`; and the required claims (`sub`, `iat`) must be present.

**What is checked in `odoo_session`.** It is not signed, so its `uid` must be the ID token's `sub`, its `db` must be `db` when you set one, and its `id` must be cookie-safe.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Login errors</span>
</h3>

`finish()` throws an `OdooLoginError`. Its `reason` (also its `code`) says what happened:

| `reason` | When |
| --- | --- |
| `state_mismatch` | The `state` in the callback is missing or is not the one from `start()` (expired or forged request), or `expected` is missing or incomplete. It is checked first, so a forged `?error=…` link is a `state_mismatch` too. |
| `access_denied` | The user refused, or is not allowed to use the app (`?error=access_denied`, with the right `state`). |
| `odoo_error` | Odoo sent another `error`, sent no code or no tokens, its token call failed, or its signing keys could not be fetched. |
| `invalid_client` | Odoo refused the client id or secret. |
| `invalid_grant` | Odoo refused the code or the request (400): for example the code expired or was already used, or the PKCE check failed. |
| `invalid_id_token` | The ID token failed one of the checks above. |
| `no_session` | Odoo sent an `odoo_session` the client cannot use: malformed, for another database than `db`, or for another user than the ID token's. |

When Odoo cannot be reached, `finish()` throws an `OdooNetworkError` or an `OdooTimeoutError` instead. These are not login refusals, and trying again may work. Handle all three.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Several databases</span>
</h3>

When the Odoo serves several databases, set `db`. `start()` then sends the browser through `/web/login?db=…`, so the user signs in to that database, and `finish()` names the same database when it calls Odoo. Without `db`, the address goes straight to `/bbg_auth_provider/authorize`.

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Next.js App Router example</span>
</h3>

Two route handlers: `/api/auth/odoo` starts the login, `/api/auth/odoo/callback` finishes it. The example seals `keep` with [iron-session](https://github.com/vvo/iron-session)'s `sealData` / `unsealData`; that is one choice, any authenticated encryption works. `APP_SECRET` must be a random string of at least 32 characters.

`getLogin()` makes the `OdooLogin` on first use rather than when the module loads, because `next build` imports route modules without the runtime environment variables. It keeps that one instance, so Odoo's keys stay cached between logins.

```ts
// lib/odoo-login.ts
import { OdooLogin } from '@vvhybe/odoo-client';

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const COOKIE = 'odoo_login';
export const COOKIE_TTL = 600; // seconds

let login: OdooLogin | undefined;

/** The app's one OdooLogin, made on first use. */
export function getLogin(): OdooLogin {
  login ??= new OdooLogin({
    url: required('ODOO_URL'),
    clientId: required('ODOO_CLIENT_ID'),
    clientSecret: required('ODOO_CLIENT_SECRET'),
    redirectUri: `${required('APP_PUBLIC_URL')}/api/auth/odoo/callback`,
  });
  return login;
}

const BASE = 'http://app.invalid'; // a fixed placeholder origin

/**
 * Only a path of this app ("/orders?x=1"), never another site and never the
 * login page itself. Control characters are refused because URL parsing drops
 * tabs and line breaks ("/\t/evil.test" would otherwise become another site).
 * A path that resolves to "//…" is refused because parsing also resolves dot
 * segments: "/..//evil.test" becomes "//evil.test", another site.
 */
export function safePath(next: string | null): string {
  if (!next || !next.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(next)) {
    return '/';
  }
  try {
    const url = new URL(next, BASE);
    if (
      url.origin !== BASE ||
      url.pathname.startsWith('//') ||
      url.pathname === '/login' ||
      url.pathname.startsWith('/login/')
    ) {
      return '/';
    }
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}
```

```ts
// app/api/auth/odoo/route.ts
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { sealData } from 'iron-session';
import { COOKIE, COOKIE_TTL, getLogin, required, safePath } from '@/lib/odoo-login';

export async function GET(request: Request) {
  const next = safePath(new URL(request.url).searchParams.get('next'));
  const { url, keep } = await getLogin().start();

  const sealed = await sealData(
    { keep, next },
    { password: required('APP_SECRET'), ttl: COOKIE_TTL },
  );
  (await cookies()).set(COOKIE, sealed, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax', // sent back on Odoo's redirect
    path: '/api/auth/odoo',
    maxAge: COOKIE_TTL,
  });
  return NextResponse.redirect(url);
}
```

```ts
// app/api/auth/odoo/callback/route.ts
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { unsealData } from 'iron-session';
import {
  OdooLoginError,
  OdooNetworkError,
  OdooTimeoutError,
} from '@vvhybe/odoo-client';
import type { OdooLoginKeep } from '@vvhybe/odoo-client';
import { COOKIE, COOKIE_TTL, getLogin, required, safePath } from '@/lib/odoo-login';

function failure(reason: string): NextResponse {
  const target = new URL('/login', required('APP_PUBLIC_URL'));
  target.searchParams.set('error', reason);
  return NextResponse.redirect(target);
}

export async function GET(request: Request) {
  const jar = await cookies();
  const sealed = jar.get(COOKIE)?.value;
  jar.delete({ name: COOKIE, path: '/api/auth/odoo' }); // single use
  if (!sealed) return failure('state_mismatch');

  // unsealData does not throw for a tampered, expired or wrongly keyed seal:
  // it returns {}.
  const stored = await unsealData<{ keep?: OdooLoginKeep; next?: string }>(
    sealed,
    { password: required('APP_SECRET'), ttl: COOKIE_TTL },
  );
  if (!stored.keep) return failure('state_mismatch');

  const query = new URL(request.url).searchParams;
  try {
    const { claims, session } = await getLogin().finish({
      code: query.get('code'),
      state: query.get('state'),
      error: query.get('error'),
      expected: stored.keep,
    });

    // Open your own session here: claims.sub is the stable user id, and
    // session?.sessionId is the Odoo session if you need to call Odoo later.
    void claims;
    void session;

    return NextResponse.redirect(
      new URL(safePath(stored.next ?? null), required('APP_PUBLIC_URL')),
    );
  } catch (error) {
    if (error instanceof OdooLoginError) return failure(error.reason);
    if (error instanceof OdooNetworkError || error instanceof OdooTimeoutError) {
      return failure('unreachable');
    }
    throw error;
  }
}
```

`/login` reads the `error` parameter and shows a message for it. Do not put the Odoo session id in a URL or in a cookie that scripts can read: store it server-side, or in a sealed httpOnly cookie, and rebuild the client later with `new OdooConnect({ ..., session })` (see "Starting from an existing session").

<h3>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Starting from an existing session</span>
</h3>

An `OdooConnect` can start already logged in, without calling `authenticate()`. Give it the `session` (with its `sessionId`) that you stored after the login. `odoo.getSessionId()` returns the session id the client holds, so you can store it.

```ts
const odoo = new OdooConnect({
  url: required('ODOO_URL'), // the helper from the first example
  db: session.db,
  session, // { uid, db, username, sessionId }
});
```

A session is an HTTP cookie, so this works over JSON-RPC only. `OdooConnect` throws an `OdooConfigError` if `session` has no `sessionId`, or if `protocol` is `'xmlrpc'`.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Environment variables</span>
</h2>

```bash
ODOO_URL=https://mycompany.odoo.com
ODOO_DB=mydb
ODOO_USERNAME=admin@example.com
ODOO_PASSWORD=secret
# or
ODOO_API_KEY=your-api-key
```

`tests/integration/odoo20.live.test.ts` runs against a real Odoo 19 or later when `ODOO_LIVE_URL`, `ODOO_LIVE_DB` and `ODOO_LIVE_API_KEY` are set (it is skipped otherwise). It creates, changes and deletes one partner, so point it at a test database.

Please see [CONTRIBUTING.md](CONTRIBUTING.md) for details on how to get started.

Please follow the [Conventional Commits](https://www.conventionalcommits.org/) format.

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Community Standards</span>
</h2>

To ensure a healthy and welcoming community, we adhere to the following standards:

- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [Contributing Guidelines](CONTRIBUTING.md)

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">Roadmap</span>
</h2>

- [ ] `ReportService` — render and download PDF/XLSX reports
- [ ] `WebsocketService` — Odoo bus real-time subscriptions
- [ ] Batch request support (single HTTP round-trip for multiple calls)
- [ ] React hooks package (`@vvhybe/odoo-client-react`)
- [x] Model type generator from `fields_get` output

<h2>
  <img src=".github/assets/logo.svg" alt="logo" width="24" style="vertical-align: middle;"/>
  <span style="vertical-align: middle;">License</span>
</h2>

MIT © [whybe](LICENSE)
