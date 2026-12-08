# Changelog

All notable changes to `@vvhybe/odoo-client`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/). Releases before 0.5.0 are described in the [GitHub releases](https://github.com/vvhybe/odoo-client/releases).

## [0.5.0] — 2026-12-08

Odoo 20 support. Odoo 19 deprecated `/xmlrpc`, `/xmlrpc/2` and `/jsonrpc`, scheduled for removal in Odoo 22; Odoo 20 recommends its JSON-2 API.

### Added

- **JSON-2 transport** (`protocol: 'json2'`, Odoo 19+): `POST /json/2/{model}/{method}` with `Authorization: bearer <apiKey>` and `X-Odoo-Database: <db>`. The API key is the only credential and goes with every call; there is no session. Every ORM helper translates to keyword arguments (`search_read` → `{ domain, fields, offset, limit, order }`, `create` → `{ vals_list }`, `write` → `{ ids, vals }`, …). `authenticate()` checks the key with `res.users.context_get` and reads the user's login.
- `Json2Client`, exposed as `odoo.json2`, for direct JSON-2 calls.
- JSON-2 errors map to the typed errors by the exception class in the body's `name`, then by HTTP status (401 → `OdooAuthenticationError`, 403 → `OdooAccessError`); every error built from a JSON-2 answer carries the HTTP status as `error.status`. A write made with an Odoo 20 read-only key (`ro_…`) is an `OdooAccessError`. Answers that are not Odoo's JSON (a proxy's 502, the HTML 404 of an unknown database) become `OdooNetworkError` (408, 429, 502, 503, 504) or `OdooRpcError`.
- `orm.call(model, method, kwargs, { ids, context, idempotent })`: a keyword-only call that works over every protocol. `idempotent: true` lets the library retry a custom method on network failures and timeouts, as it does reads; any other call that may change data is still sent once.
- `OdooFleet`: many named connections called under a global limit (`concurrency`, default 6) and a per-instance limit (`perInstance`, default 1), first in, first out per instance, with the instances taking turns. `run`, `map` and `ping`; `map` and `ping` never reject and return `{ name, ok, value | error, ms }` per instance. Connections authenticate lazily, once.
- `odoo.serverVersion()`: the server's version without authentication (`GET /web/version` over JSON-2, `/web/webclient/version_info` over JSON-RPC, `common.version` over XML-RPC).
- `OdooVersion` accepts 20; `odoo-client typegen` accepts `ODOO_VERSION` up to 20.
- An opt-in live test, `tests/integration/odoo20.live.test.ts`, run when `ODOO_LIVE_URL`, `ODOO_LIVE_DB` and `ODOO_LIVE_API_KEY` are set.

### Changed

- `version` defaults to 20. Odoo 19 and 20 take the same code paths, so nothing changes on the wire.
- `JsonRpcClient.callKw` and `XmlRpcClient.executeKw` take an optional `{ retry }` that overrides the read-only rule.
- An `OdooNotFoundError` built from Odoo's `MissingError` now carries Odoo's message instead of `Record(s) not found: unknown()`.
