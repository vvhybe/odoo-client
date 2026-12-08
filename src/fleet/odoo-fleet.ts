import {
  OdooConfigError,
  OdooSessionExpiredError,
} from "../errors/odoo.errors.js";
import { OdooConnect } from "../index.js";
import { Limiter } from "./limiter.js";

import type { OdooConfig, OdooServerVersion } from "../types/index.js";

export interface OdooFleetOptions {
  /** Most calls running at once across the fleet. Default 6. */
  concurrency?: number;
  /** Most calls running at once on one instance. Default 1. */
  perInstance?: number;
  /** Settings every instance shares; each `add()` overrides them key by key. */
  defaults?: Partial<OdooConfig>;
}

/** Which instances `map()` and `ping()` run on. Default: all of them. */
export interface FleetSelection {
  names?: string[];
}

/**
 * The outcome on one instance. `ms` is the time the instance took, its
 * first authentication included and the wait in the queue excluded (0 when
 * the call never started, such as for an unknown name).
 */
export type FleetResult<T> =
  | { name: string; ok: true; value: T; ms: number }
  | { name: string; ok: false; error: Error; ms: number };

/** What `ping()` learns from an instance that answers. */
export interface FleetPing extends OdooServerVersion {
  /** The user the instance's credentials act as. */
  uid: number;
}

/** Work to run on one instance of the fleet. */
export type FleetTask<T> = (odoo: OdooConnect, name: string) => Promise<T> | T;

interface Member {
  odoo: OdooConnect;
  /** The authentication in flight, shared by the calls that wait on it. */
  login?: Promise<void> | undefined;
}

/**
 * Many named Odoo connections, called under two limits: `concurrency` calls
 * at once across the fleet, and `perInstance` calls at once on any one
 * instance.
 *
 * Calls wait their turn in a queue: those of one instance start in the order
 * they were made, and the instances take turns, so one busy instance cannot
 * hold up the others.
 *
 * Each connection authenticates on its first call. With `json2` the API key
 * goes with every call, so this only checks the key once: there is no
 * session to refresh. With a session (`jsonrpc`), a call that fails with
 * `OdooSessionExpiredError` drops the session, and the next call on that
 * instance authenticates again; the failed call itself is not sent again.
 *
 * @example
 * const fleet = new OdooFleet({
 *   concurrency: 6,
 *   defaults: { protocol: 'json2', timeout: 15_000 },
 * });
 * fleet.add('casablanca', { url: 'https://casa.example.com', db: 'casa', apiKey: keys.casa });
 * fleet.add('rabat', { url: 'https://rabat.example.com', db: 'rabat', apiKey: keys.rabat });
 *
 * const results = await fleet.map((odoo) =>
 *   odoo.orm.searchCount('product.template', [['sale_ok', '=', true]]),
 * );
 * for (const r of results) {
 *   console.log(r.name, r.ok ? r.value : r.error.message, `${r.ms} ms`);
 * }
 */
export class OdooFleet {
  private readonly members = new Map<string, Member>();
  private readonly limiter: Limiter;
  private readonly defaults: Partial<OdooConfig>;

  constructor(options: OdooFleetOptions = {}) {
    const concurrency = options.concurrency ?? 6;
    const perInstance = options.perInstance ?? 1;
    assertLimit("concurrency", concurrency);
    assertLimit("perInstance", perInstance);
    this.limiter = new Limiter(concurrency, perInstance);
    this.defaults = options.defaults ?? {};
  }

  /**
   * Adds an instance. Its settings go over `defaults`; the merged settings
   * must give at least `url` and `db`. Throws an `OdooConfigError` for a
   * name already in the fleet (remove it first) or invalid settings.
   */
  add(name: string, config: Partial<OdooConfig>): this {
    if (!name) throw new OdooConfigError("A fleet instance needs a name");
    if (this.members.has(name)) {
      throw new OdooConfigError(
        `The fleet already has an instance named "${name}"`,
      );
    }
    const odoo = new OdooConnect({ ...this.defaults, ...config } as OdooConfig);
    this.members.set(name, { odoo });
    return this;
  }

  /**
   * Removes an instance; returns whether it was there. Calls already queued
   * or running on it still complete.
   */
  remove(name: string): boolean {
    return this.members.delete(name);
  }

  has(name: string): boolean {
    return this.members.has(name);
  }

  /**
   * The instance's connection, for use outside the fleet's limits. Throws
   * an `OdooConfigError` for an unknown name.
   */
  get(name: string): OdooConnect {
    return this.member(name).odoo;
  }

  /** The instance names, in the order they were added. */
  names(): string[] {
    return [...this.members.keys()];
  }

  get size(): number {
    return this.members.size;
  }

  /**
   * Runs `fn` on one instance once both limits allow it, authenticating the
   * connection first if it has not been. Rejects with what `fn` throws, or
   * with an `OdooConfigError` for an unknown name.
   */
  run<T>(name: string, fn: FleetTask<T>): Promise<T> {
    return this.execute(name, fn);
  }

  /**
   * Runs `fn` on every instance (or those in `names`) under the limits.
   * Never rejects: each instance gets a result, in the order of the names,
   * that says whether `fn` succeeded there.
   */
  map<T>(
    fn: FleetTask<T>,
    selection: FleetSelection = {},
  ): Promise<FleetResult<T>[]> {
    const names = selection.names ?? this.names();
    return Promise.all(names.map((name) => this.settle(name, fn)));
  }

  /**
   * A cheap health check of every instance (or those in `names`): the
   * server's version, and the user its credentials act as, which proves
   * they still work. Never rejects.
   *
   * Over `json2` this is two calls (`GET /web/version` and
   * `res.users.context_get`), three on a connection's first use.
   */
  ping(selection: FleetSelection = {}): Promise<FleetResult<FleetPing>[]> {
    return Promise.all(
      (selection.names ?? this.names()).map((name) =>
        this.settle(name, (odoo, _name, fresh) => check(odoo, fresh)),
      ),
    );
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private member(name: string): Member {
    const member = this.members.get(name);
    if (!member) {
      throw new OdooConfigError(`The fleet has no instance named "${name}"`);
    }
    return member;
  }

  /**
   * Runs `fn` under the limits, after authenticating if needed.
   * @param onStart called when the call leaves the queue.
   */
  private async execute<T>(
    name: string,
    fn: (odoo: OdooConnect, name: string, fresh: boolean) => Promise<T> | T,
    onStart?: () => void,
  ): Promise<T> {
    const member = this.member(name);
    return this.limiter.run(name, async () => {
      onStart?.();
      const fresh = await this.login(member);
      try {
        return await fn(member.odoo, name, fresh);
      } catch (error) {
        // The next call on this instance authenticates again.
        if (error instanceof OdooSessionExpiredError) member.odoo.disconnect();
        throw error;
      }
    });
  }

  private async settle<T>(
    name: string,
    fn: (odoo: OdooConnect, name: string, fresh: boolean) => Promise<T> | T,
  ): Promise<FleetResult<T>> {
    let started: number | undefined;
    const elapsed = () => (started === undefined ? 0 : Date.now() - started);
    try {
      const value = await this.execute(name, fn, () => {
        started = Date.now();
      });
      return { name, ok: true, value, ms: elapsed() };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      return { name, ok: false, error: err, ms: elapsed() };
    }
  }

  /**
   * Authenticates the connection unless it holds a session. Concurrent
   * calls share one attempt; a failed attempt is tried again by the next
   * call. Returns whether this call waited on an authentication.
   */
  private async login(member: Member): Promise<boolean> {
    if (member.odoo.getSession()) return false;
    member.login ??= member.odoo
      .authenticate()
      .then(() => undefined)
      .finally(() => {
        member.login = undefined;
      });
    await member.login;
    return true;
  }
}

/** `ping()` on one instance: its version, and who its credentials act as. */
async function check(odoo: OdooConnect, fresh: boolean): Promise<FleetPing> {
  const version = await odoo.serverVersion();
  // An authentication that just succeeded already proved the credentials.
  const session = odoo.getSession();
  if (fresh && session) return { ...version, uid: session.uid };
  return { ...version, uid: await whoAmI(odoo) };
}

/** The user the credentials act as. A read, so safe to send again. */
async function whoAmI(odoo: OdooConnect): Promise<number> {
  const ask = async () =>
    (
      await odoo.orm.call<{ uid: number }>(
        "res.users",
        "context_get",
        {},
        { idempotent: true },
      )
    ).uid;
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof OdooSessionExpiredError)) throw error;
    // The session expired since the last call: a health check logs in again.
    odoo.disconnect();
    await odoo.authenticate();
    return ask();
  }
}

function assertLimit(label: string, value: number): void {
  if (!(value >= 1) || !(Number.isInteger(value) || value === Infinity)) {
    throw new OdooConfigError(
      `OdooFleet ${label} must be a whole number of at least 1`,
    );
  }
}
