// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// zod → the portable JSON-schema subset every engine accepts (OpenAI strict mode, Codex --output-schema, Anthropic
// strict output): closed objects, every key required, null instead of optional, no numeric/length/format limits, no $refs.
import { z } from 'zod';

export type JsonSchema = { [key: string]: unknown };

/** Keywords that strict modes reject or that only restrict values; zod re-checks them after the answer arrives. */
const DROP = new Set([
  '$schema',
  '$id',
  '$comment',
  '$defs',
  'definitions',
  'id',
  'title',
  'default',
  'examples',
  'format',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minContains',
  'maxContains',
  'minProperties',
  'maxProperties',
  'contentEncoding',
  'contentMediaType',
  'readOnly',
  'writeOnly',
  'deprecated',
  'propertyNames',
  'patternProperties',
  'unevaluatedProperties',
]);

const memo = new WeakMap<object, JsonSchema>();

/** Converts a zod schema to the portable subset. `name` only appears in error messages. Results are memoised per schema. */
export function toPortableSchema(schema: z.ZodType, name: string): JsonSchema {
  const hit = memo.get(schema);
  if (hit) return structuredClone(hit);
  let raw: JsonSchema;
  try {
    raw = z.toJSONSchema(schema, { io: 'input', reused: 'inline', cycles: 'ref', unrepresentable: 'any' }) as JsonSchema;
  } catch (err) {
    throw new Error(`Schema ${name} cannot be converted to JSON Schema: ${(err as Error).message}`);
  }
  const defs = { ...((raw.definitions as Record<string, unknown>) ?? {}), ...((raw.$defs as Record<string, unknown>) ?? {}) };
  const out = normalise(raw, { name, defs, stack: [] });
  memo.set(schema, out);
  return structuredClone(out);
}

interface Ctx {
  name: string;
  defs: Record<string, unknown>;
  stack: string[];
}

function isObj(v: unknown): v is JsonSchema {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function resolveRef(ref: string, ctx: Ctx): unknown {
  const m = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref);
  if (ref === '#') throw new Error(`Schema ${ctx.name} is recursive; recursive schemas are not portable.`);
  if (!m) throw new Error(`Schema ${ctx.name} has an unsupported $ref ${ref}.`);
  const key = decodeURIComponent(m[1]!.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (!(key in ctx.defs)) throw new Error(`Schema ${ctx.name} refers to a missing definition ${key}.`);
  return ctx.defs[key];
}

function normalise(node: unknown, ctx: Ctx): JsonSchema {
  if (node === true || node === undefined) return {};
  if (!isObj(node)) return {};
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (ctx.stack.includes(ref)) throw new Error(`Schema ${ctx.name} is recursive (${ref}); recursive schemas are not portable.`);
    const { $ref: _drop, ...rest } = node;
    const target = resolveRef(ref, ctx);
    const inner = normalise(target, { ...ctx, stack: [...ctx.stack, ref] });
    // Sibling keywords next to a $ref (zod puts descriptions there) win over the definition's own.
    return Object.keys(rest).length ? { ...inner, ...normalise(rest, ctx) } : inner;
  }

  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROP.has(key)) continue;
    switch (key) {
      case 'const':
        out.enum = [value];
        break;
      case 'properties': {
        const props: JsonSchema = {};
        for (const [k, v] of Object.entries((value as JsonSchema) ?? {})) props[k] = normalise(v, ctx);
        out.properties = props;
        break;
      }
      case 'items':
        out.items = Array.isArray(value) ? value.map((v) => normalise(v, ctx)) : normalise(value, ctx);
        break;
      case 'prefixItems':
        out.prefixItems = (value as unknown[]).map((v) => normalise(v, ctx));
        break;
      case 'anyOf':
      case 'oneOf': {
        // oneOf is not accepted by OpenAI strict mode; for model answers anyOf means the same thing.
        const branches: JsonSchema[] = [];
        for (const b of value as unknown[]) {
          const n = normalise(b, ctx);
          if (Array.isArray(n.anyOf) && Object.keys(n).length === 1) branches.push(...(n.anyOf as JsonSchema[]));
          else branches.push(n);
        }
        out.anyOf = dedupeBranches([...((out.anyOf as JsonSchema[]) ?? []), ...branches]);
        break;
      }
      case 'allOf': {
        const parts = (value as unknown[]).map((v) => normalise(v, ctx)).filter((p) => Object.keys(p).length > 0);
        if (parts.length === 1) Object.assign(out, parts[0]);
        else if (parts.length > 1) out.allOf = parts;
        break;
      }
      case 'additionalProperties':
        if (isObj(value) && Object.keys(value).length > 0 && !node.properties) {
          throw new Error(`Schema ${ctx.name} uses a record/map (z.record); use an array of objects instead — open maps are not portable.`);
        }
        break;
      case 'not':
      case 'if':
      case 'then':
      case 'else':
      case 'dependentSchemas':
      case 'dependentRequired':
        break;
      default:
        out[key] = value;
    }
  }

  const isObject = out.type === 'object' || (Array.isArray(out.type) && out.type.includes('object')) || isObj(out.properties);
  if (isObject && !out.anyOf) {
    const props = (out.properties as JsonSchema | undefined) ?? {};
    const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
    for (const k of Object.keys(props)) if (!required.has(k)) props[k] = nullable(props[k] as JsonSchema);
    out.type = out.type ?? 'object';
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  } else {
    delete out.required;
  }
  if (Array.isArray(out.anyOf)) {
    const branches = out.anyOf as JsonSchema[];
    const rest = Object.keys(out).filter((k) => k !== 'anyOf' && k !== 'description');
    if (rest.length === 0 && branches.length === 1) return { ...branches[0]!, ...(out.description ? { description: out.description } : {}) };
    // anyOf [primitive, null] → type: [primitive, "null"], the form every strict mode documents for nullable scalars.
    if (rest.length === 0 && branches.length === 2 && isNullSchema(branches[1]!)) {
      const b = branches[0]!;
      if (typeof b.type === 'string' && PRIMITIVES.has(b.type) && !('enum' in b)) {
        return { ...b, type: [b.type, 'null'], ...(out.description ? { description: out.description } : {}) };
      }
    }
  }
  return out;
}

const PRIMITIVES = new Set(['string', 'number', 'integer', 'boolean']);

function isNullSchema(s: JsonSchema): boolean {
  return s.type === 'null' && Object.keys(s).length === 1;
}

function dedupeBranches(branches: JsonSchema[]): JsonSchema[] {
  const seen = new Set<string>();
  const out: JsonSchema[] = [];
  for (const b of branches) {
    const k = JSON.stringify(b);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(b);
  }
  // Keep the null branch last; it reads better and some servers expect it there.
  return [...out.filter((b) => !isNullSchema(b)), ...out.filter(isNullSchema)];
}

/** Makes a schema accept null: type arrays for plain primitives, anyOf for objects, arrays and enums. */
function nullable(s: JsonSchema): JsonSchema {
  if (Object.keys(s).length === 0) return s;
  if (Array.isArray(s.anyOf)) {
    const branches = s.anyOf as JsonSchema[];
    return branches.some(isNullSchema) ? s : { ...s, anyOf: [...branches, { type: 'null' }] };
  }
  if (Array.isArray(s.enum)) return s.enum.includes(null) ? s : { anyOf: [s, { type: 'null' }] };
  const t = s.type;
  if (typeof t === 'string') {
    if (t === 'null') return s;
    if (t === 'object' || t === 'array') return { anyOf: [s, { type: 'null' }] };
    return { ...s, type: [t, 'null'] };
  }
  if (Array.isArray(t)) return t.includes('null') ? s : { ...s, type: [...t, 'null'] };
  return { anyOf: [s, { type: 'null' }] };
}

/**
 * Counts union-typed spots in a JSON schema: every anyOf / oneOf node and every multi-type `type` array (a nullable
 * string counts) is one union. Anthropic's strict output rejects schemas with too many, so above 16 the schema goes in the prompt.
 */
export function countUnions(schema: unknown): number {
  let n = 0;
  const visitAll = (list: unknown): void => {
    if (Array.isArray(list)) for (const v of list) visit(v);
  };
  const visitMap = (map: unknown): void => {
    if (isObj(map)) for (const v of Object.values(map)) visit(v);
  };
  const visit = (node: unknown): void => {
    if (!isObj(node)) return;
    if (Array.isArray(node.anyOf) || Array.isArray(node.oneOf)) n++;
    if (Array.isArray(node.type) && node.type.length > 1) n++;
    visitAll(node.anyOf);
    visitAll(node.oneOf);
    visitAll(node.allOf);
    visitAll(node.prefixItems);
    if (Array.isArray(node.items)) visitAll(node.items);
    else visit(node.items);
    visit(node.additionalProperties);
    visitMap(node.properties);
    visitMap(node.$defs);
    visitMap(node.definitions);
  };
  visit(schema);
  return n;
}

/** Anthropic's strict output_config accepts at most this many unions (per the brief; not independently verified). */
export const ANTHROPIC_MAX_UNIONS = 16;
