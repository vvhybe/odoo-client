import { Json2Client } from "../clients/json2.client.js";
import { JsonRpcClient } from "../clients/jsonrpc.client.js";
import { XmlRpcClient } from "../clients/xmlrpc.client.js";
import { OdooConfigError } from "../errors/odoo.errors.js";

import type {
  CallOptions,
  OdooConfig,
  OdooDomain,
  OdooRecord,
  OdooFieldsGet,
  SearchReadOptions,
  ReadOptions,
  SearchOptions,
  WriteValues,
  OdooContext,
  TypedOdooRecord,
} from "../types/index.js";
import type { SearchReadResult } from "../types/rpc.types.js";
import type { XmlRpcValue } from "../utils/xmlrpc.serialiser.js";
import type { AuthService } from "./auth.service.js";

/** A JSON-2 call: the records, the keyword arguments, and how to send it. */
interface Json2Request {
  ids?: number[];
  kwargs?: Record<string, unknown>;
  context?: OdooContext | undefined;
  retry?: boolean | undefined;
}

export class OrmService {
  private readonly defaultContext: OdooContext;
  private readonly version: number;

  constructor(
    private readonly config: OdooConfig,
    private readonly auth: AuthService,
    private readonly jsonRpc: JsonRpcClient,
    private readonly xmlRpc: XmlRpcClient,
    private readonly json2?: Json2Client,
  ) {
    this.defaultContext = config.context ?? {};
    this.version = config.version ?? 20;
  }

  // ─── Read operations ──────────────────────────────────────────────────────

  /**
   * Search and return full records in one RPC call.
   * Equivalent to model.search_read() on the server.
   */
  async searchRead<T extends object = OdooRecord>(
    model: string,
    domain: OdooDomain = [],
    options: SearchReadOptions = {},
  ): Promise<T[]> {
    // JSON-2 takes keywords only; an unset limit means no limit, as in Odoo.
    if (this.isJson2) {
      return this.json2Call<T[]>(model, "search_read", {
        kwargs: {
          domain,
          fields: options.fields,
          offset: options.offset,
          limit: options.limit,
          order: options.order,
        },
        context: options.context,
      });
    }

    if (this.config.protocol === "xmlrpc") {
      return this.xmlRpcExecuteKw<T[]>(model, "search_read", [domain], {
        fields: options.fields ?? [],
        limit: options.limit ?? 0,
        offset: options.offset ?? 0,
        order: options.order ?? "",
        context: this.mergeContext(options.context),
      });
    }

    // Odoo ≤15: use the dedicated /web/dataset/search_read endpoint
    if (this.version < 16) {
      const result = await this.jsonRpc.searchRead<SearchReadResult<T>>({
        model,
        domain,
        fields: options.fields ?? [],
        limit: options.limit ?? 80,
        offset: options.offset ?? 0,
        sort: options.order ?? "",
        context: this.mergeContext(options.context),
      });
      return result.records;
    }

    // Odoo 17+: search_read via call_kw
    return this.callKw<T[]>(model, "search_read", [domain], {
      fields: options.fields ?? [],
      limit: options.limit ?? 80,
      offset: options.offset ?? 0,
      order: options.order ?? "",
      context: this.mergeContext(options.context),
    });
  }

  /**
   * Read specific records by ids.
   */
  async read<T extends object = OdooRecord>(
    model: string,
    ids: number[],
    options: ReadOptions = {},
  ): Promise<T[]> {
    if (this.isJson2) {
      return this.json2Call<T[]>(model, "read", {
        ids,
        kwargs: { fields: options.fields },
        context: options.context,
      });
    }
    return this.callKw<T[]>(model, "read", [ids], {
      fields: options.fields ?? [],
      context: this.mergeContext(options.context),
    });
  }

  /**
   * Search and return a list of ids.
   */
  async search(
    model: string,
    domain: OdooDomain = [],
    options: SearchOptions = {},
  ): Promise<number[]> {
    if (this.isJson2) {
      return this.json2Call<number[]>(model, "search", {
        kwargs: {
          domain,
          offset: options.offset,
          limit: options.limit,
          order: options.order,
        },
        context: options.context,
      });
    }
    return this.callKw<number[]>(model, "search", [domain], {
      limit: options.limit ?? 0,
      offset: options.offset ?? 0,
      order: options.order ?? "",
      context: this.mergeContext(options.context),
    });
  }

  /**
   * Return the number of records matching a domain.
   */
  async searchCount(
    model: string,
    domain: OdooDomain = [],
    context?: OdooContext,
  ): Promise<number> {
    if (this.isJson2) {
      return this.json2Call<number>(model, "search_count", {
        kwargs: { domain },
        context,
      });
    }
    return this.callKw<number>(model, "search_count", [domain], {
      context: this.mergeContext(context),
    });
  }

  /**
   * Returns [(id, display_name)] pairs matching `name`.
   * Useful for autocomplete/select fields.
   */
  async nameSearch(
    model: string,
    name: string,
    domain: OdooDomain = [],
    limit = 8,
    context?: OdooContext,
  ): Promise<[number, string][]> {
    // JSON-2 (Odoo 19+): name_search(name, domain, operator, limit)
    if (this.isJson2) {
      return this.json2Call<[number, string][]>(model, "name_search", {
        kwargs: { name, domain, limit },
        context,
      });
    }

    // Odoo 19+: name_search uses positional args [name, domain]
    if (this.version >= 19) {
      return this.callKw<[number, string][]>(
        model,
        "name_search",
        [name, domain],
        {
          limit,
          context: this.mergeContext(context),
        },
      );
    }

    // Odoo ≤18: name_search uses kwargs {name, args, limit}
    return this.callKw<[number, string][]>(model, "name_search", [], {
      name,
      args: domain,
      limit,
      context: this.mergeContext(context),
    });
  }

  /**
   * Read a single record by id. Throws OdooNotFoundError if missing.
   */
  async readOne<T extends object = OdooRecord>(
    model: string,
    id: number,
    options: ReadOptions = {},
  ): Promise<TypedOdooRecord<T>> {
    const records = await this.read<T>(model, [id], options);
    if (!records.length) {
      const { OdooNotFoundError } = await import("../errors/odoo.errors.js");
      throw new OdooNotFoundError(model, id);
    }
    return records[0]! as TypedOdooRecord<T>;
  }

  // ─── Write operations ─────────────────────────────────────────────────────

  /**
   * Creates a new record and returns its id.
   */
  async create(
    model: string,
    values: WriteValues,
    context?: OdooContext,
  ): Promise<number> {
    if (this.isJson2) {
      // create(vals_list) returns the new records, sent as their ids.
      const [id] = await this.json2Call<number[]>(model, "create", {
        kwargs: { vals_list: [values] },
        context,
      });
      return id!;
    }
    return this.callKw<number>(model, "create", [values], {
      context: this.mergeContext(context),
    });
  }

  /**
   * Creates multiple records at once (Odoo 16+ supports list of dicts).
   * Falls back to sequential creates on older versions; never over JSON-2,
   * where every server takes a list.
   */
  async createMany(
    model: string,
    valuesList: WriteValues[],
    context?: OdooContext,
  ): Promise<number[]> {
    if (this.isJson2) {
      return this.json2Call<number[]>(model, "create", {
        kwargs: { vals_list: valuesList },
        context,
      });
    }
    try {
      const result = await this.callKw<number | number[]>(
        model,
        "create",
        [valuesList],
        { context: this.mergeContext(context) },
      );
      return Array.isArray(result) ? result : [result];
    } catch {
      // Fallback: sequential creates for older Odoo versions
      const ids: number[] = [];
      for (const values of valuesList) {
        ids.push(await this.create(model, values, context));
      }
      return ids;
    }
  }

  /**
   * Updates records matching ids with values.
   */
  async write(
    model: string,
    ids: number[],
    values: WriteValues,
    context?: OdooContext,
  ): Promise<boolean> {
    if (this.isJson2) {
      return this.json2Call<boolean>(model, "write", {
        ids,
        kwargs: { vals: values },
        context,
      });
    }
    return this.callKw<boolean>(model, "write", [ids, values], {
      context: this.mergeContext(context),
    });
  }

  /**
   * Deletes records by ids.
   */
  async unlink(
    model: string,
    ids: number[],
    context?: OdooContext,
  ): Promise<boolean> {
    if (this.isJson2) {
      return this.json2Call<boolean>(model, "unlink", { ids, context });
    }
    return this.callKw<boolean>(model, "unlink", [ids], {
      context: this.mergeContext(context),
    });
  }

  // ─── Meta / misc ──────────────────────────────────────────────────────────

  /**
   * Returns field definitions for a model.
   */
  async fieldsGet(
    model: string,
    attributes?: string[],
    context?: OdooContext,
  ): Promise<OdooFieldsGet> {
    // fields_get(allfields=None, attributes=None): the attributes go by
    // keyword; a positional list would be read as the field names to return.
    if (this.isJson2) {
      return this.json2Call<OdooFieldsGet>(model, "fields_get", {
        kwargs: { attributes },
        context,
      });
    }
    return this.callKw<OdooFieldsGet>(model, "fields_get", [], {
      ...(attributes ? { attributes } : {}),
      context: this.mergeContext(context),
    });
  }

  /**
   * Calls any public model method directly, with positional `args`.
   * Use this for custom methods not covered by the CRUD helpers.
   *
   * JSON-2 has no positional arguments: over `json2`, `args` must be empty
   * (use `call()`, which passes the records and every argument by keyword).
   */
  async callMethod<T = unknown>(
    model: string,
    method: string,
    args: unknown[] = [],
    kwargs: Record<string, unknown> = {},
    context?: OdooContext,
  ): Promise<T> {
    if (this.isJson2) {
      if (args.length) {
        throw new OdooConfigError(
          `JSON-2 takes keyword arguments only: call ${model}.${method} with orm.call(model, method, kwargs, { ids })`,
        );
      }
      return this.json2Call<T>(model, method, { kwargs, context });
    }
    return this.callKw<T>(model, method, args, {
      ...kwargs,
      context: this.mergeContext(context),
    });
  }

  /**
   * Calls any public model method, every argument by keyword: the form
   * JSON-2 requires, and one that works over every protocol.
   *
   * Sent once unless the method is one of the ORM's readers, or
   * `options.idempotent` says it is safe to send twice (an idempotent
   * upsert): then it is retried on network failures and timeouts.
   *
   * @example
   * // A record method: the records go in `ids`
   * await orm.call('sale.order', 'action_confirm', {}, { ids: [42] });
   *
   * // A model method the server makes idempotent: let the library retry it
   * await orm.call('product.template', 'upsert_from_catalog', { rows }, {
   *   idempotent: true,
   * });
   */
  async call<T = unknown>(
    model: string,
    method: string,
    kwargs: Record<string, unknown> = {},
    options: CallOptions = {},
  ): Promise<T> {
    const { ids, context, idempotent } = options;
    if (this.isJson2) {
      return this.json2Call<T>(model, method, {
        ...(ids && { ids }),
        kwargs,
        context,
        retry: idempotent,
      });
    }
    // call_kw takes the records as the first positional argument.
    return this.callKw<T>(
      model,
      method,
      ids ? [ids] : [],
      { ...kwargs, context: this.mergeContext(context) },
      idempotent,
    );
  }

  // ─── Pagination helper ────────────────────────────────────────────────────

  /**
   * Iterates all records matching the domain in pages of `pageSize`.
   * Yields each page as an array. Useful for bulk processing.
   *
   * @example
   * for await (const page of orm.paginate('res.partner', [], { fields: ['name'] })) {
   *   await processPartners(page);
   * }
   */
  async *paginate<T extends object = OdooRecord>(
    model: string,
    domain: OdooDomain = [],
    options: SearchReadOptions & { pageSize?: number } = {},
  ): AsyncGenerator<T[], void, unknown> {
    const pageSize = options.pageSize ?? 100;
    let offset = options.offset ?? 0;

    while (true) {
      const records = await this.searchRead<T>(model, domain, {
        ...options,
        limit: pageSize,
        offset,
      });

      if (records.length === 0) break;
      yield records;
      if (records.length < pageSize) break;
      offset += pageSize;
    }
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private get isJson2(): boolean {
    return this.config.protocol === "json2";
  }

  /** `retry` undefined: decided by the method (reads only). */
  private callKw<T>(
    model: string,
    method: string,
    args: unknown[],
    kwargs: Record<string, unknown> = {},
    retry?: boolean,
  ): Promise<T> {
    if (this.config.protocol === "xmlrpc") {
      return this.xmlRpcExecuteKw<T>(model, method, args, kwargs, retry);
    }
    return retry === undefined
      ? this.jsonRpc.callKw<T>(model, method, args, kwargs)
      : this.jsonRpc.callKw<T>(model, method, args, kwargs, { retry });
  }

  private async xmlRpcExecuteKw<T>(
    model: string,
    method: string,
    args: unknown[],
    kwargs: Record<string, unknown> = {},
    retry?: boolean,
  ): Promise<T> {
    const session = this.auth.requireSession();
    const call = [
      this.config.db,
      session.uid,
      this.config.password ?? this.config.apiKey ?? "",
      model,
      method,
      args as XmlRpcValue[],
      kwargs as Record<string, XmlRpcValue>,
    ] as const;
    return (
      retry === undefined
        ? this.xmlRpc.executeKw<T & XmlRpcValue>(...call)
        : this.xmlRpc.executeKw<T & XmlRpcValue>(...call, { retry })
    ) as Promise<T>;
  }

  /**
   * One JSON-2 call. Keyword arguments left undefined are not sent, so the
   * method's own defaults apply; the context is sent when it has a key.
   * The API key authenticates the call itself: no session is needed.
   */
  private json2Call<T>(
    model: string,
    method: string,
    request: Json2Request,
  ): Promise<T> {
    if (!this.json2) {
      throw new OdooConfigError("protocol 'json2' needs a Json2Client");
    }
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(request.kwargs ?? {})) {
      if (value !== undefined) body[key] = value;
    }
    if (request.ids) body["ids"] = request.ids;
    const context = this.mergeContext(request.context);
    if (Object.keys(context).length) body["context"] = context;

    const options = request.retry === undefined ? {} : { retry: request.retry };
    return this.json2.call<T>(model, method, body, options);
  }

  private mergeContext(ctx?: OdooContext): OdooContext {
    return { ...this.defaultContext, ...ctx };
  }
}
