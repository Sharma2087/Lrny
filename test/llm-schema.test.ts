// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Portable JSON-schema conversion and union counting, checked against the real model-output schemas.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { AlignResult, DraftWorkflow, PerceiveResult, SegmentResult, VerifyResult } from '../src/core/schemas.ts';
import { ANTHROPIC_MAX_UNIONS, countUnions, toPortableSchema, type JsonSchema } from '../src/core/llm/schema.ts';

const FORBIDDEN = ['$schema', '$ref', '$defs', 'definitions', 'oneOf', 'const', 'format', 'pattern', 'default', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems', 'multipleOf'];

/** Visits every schema node (not property maps), with a path for messages. */
function walk(node: unknown, path: string, visit: (n: JsonSchema, path: string) => void): void {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return;
  const n = node as JsonSchema;
  visit(n, path);
  if (n.properties) for (const [k, v] of Object.entries(n.properties as JsonSchema)) walk(v, `${path}.${k}`, visit);
  if (n.items) walk(n.items, `${path}[]`, visit);
  for (const key of ['anyOf', 'allOf'] as const) if (Array.isArray(n[key])) (n[key] as unknown[]).forEach((b, i) => walk(b, `${path}|${key}${i}`, visit));
}

function assertPortable(schema: JsonSchema, name: string): void {
  let objects = 0;
  walk(schema, name, (n, path) => {
    for (const k of FORBIDDEN) assert.ok(!(k in n), `${path} still has ${k}`);
    if (n.type === 'object') {
      objects++;
      assert.equal(n.additionalProperties, false, `${path} is not closed`);
      assert.deepEqual(n.required, Object.keys(n.properties as JsonSchema), `${path} does not require every key`);
    }
  });
  assert.ok(objects > 0);
}

for (const [name, schema] of [
  ['PerceiveResult', PerceiveResult],
  ['SegmentResult', SegmentResult],
  ['DraftWorkflow', DraftWorkflow],
  ['VerifyResult', VerifyResult],
  ['AlignResult', AlignResult],
] as const) {
  test(`${name} converts to the portable subset (closed, all required, no limits)`, () => {
    assertPortable(toPortableSchema(schema, name), name);
  });
}

test('nullable fields use type arrays for primitives and anyOf for objects and enums', () => {
  const s = toPortableSchema(PerceiveResult, 'PerceiveResult');
  const frame = ((s.properties as any).frames.items as JsonSchema).properties as any;
  assert.deepEqual(frame.app, { type: ['string', 'null'] });
  assert.deepEqual(frame.texts, { type: 'array', items: { type: 'string' } });
  assert.equal(frame.target.anyOf.length, 2);
  assert.equal(frame.target.anyOf[0].type, 'object');
  assert.deepEqual(frame.target.anyOf[1], { type: 'null' });

  const w = toPortableSchema(DraftWorkflow, 'DraftWorkflow');
  const node = ((w.properties as any).nodes.items as JsonSchema).properties as any;
  assert.deepEqual(node.action.anyOf[1], { type: 'null' });
  assert.ok(Array.isArray(node.action.anyOf[0].enum));
  assert.deepEqual(node.type.enum, ['start', 'action', 'check', 'decision', 'end']);
});

test('optional keys become required and nullable; limits, formats and defaults are stripped; const becomes enum', () => {
  const s = toPortableSchema(
    z.object({
      name: z.string().min(2).max(5).optional(),
      count: z.number().int().min(0).nullable(),
      tags: z.array(z.string()).min(1).max(3),
      email: z.string().email(),
      kind: z.literal('k'),
      size: z.string().default('m'),
      child: z.object({ q: z.string() }).optional(),
      list: z.array(z.number()).optional(),
    }),
    'Sample',
  );
  const p = s.properties as any;
  assert.deepEqual(s.required, ['name', 'count', 'tags', 'email', 'kind', 'size', 'child', 'list']);
  assert.deepEqual(p.name, { type: ['string', 'null'] });
  assert.deepEqual(p.count, { type: ['integer', 'null'] });
  assert.deepEqual(p.tags, { type: 'array', items: { type: 'string' } });
  assert.deepEqual(p.email, { type: 'string' });
  assert.deepEqual(p.kind, { type: 'string', enum: ['k'] });
  assert.deepEqual(p.size, { type: ['string', 'null'] });
  assert.deepEqual(p.child.anyOf[1], { type: 'null' });
  assert.equal(p.child.anyOf[0].additionalProperties, false);
  assert.deepEqual(p.list, { anyOf: [{ type: 'array', items: { type: 'number' } }, { type: 'null' }] });
});

test('shared definitions ($defs / $ref) are inlined; recursion and records are refused', () => {
  const Shared = z.object({ id: z.string() }).meta({ id: 'VlLlmTestShared' });
  const s = toPortableSchema(z.object({ a: Shared, b: z.array(Shared) }), 'WithRefs');
  assert.ok(!JSON.stringify(s).includes('$ref'));
  assert.deepEqual((s.properties as any).a, (s.properties as any).b.items);
  assert.equal((s.properties as any).a.additionalProperties, false);

  type Tree = { name: string; children: Tree[] };
  const TreeS: z.ZodType<Tree> = z.lazy(() => z.object({ name: z.string(), children: z.array(TreeS) }));
  assert.throws(() => toPortableSchema(TreeS, 'Tree'), /recursive/);
  assert.throws(() => toPortableSchema(z.object({ m: z.record(z.string(), z.number()) }), 'Rec'), /record/);
});

test('conversion is memoised but callers get their own copy', () => {
  const a = toPortableSchema(SegmentResult, 'SegmentResult');
  (a as any).mutated = true;
  const b = toPortableSchema(SegmentResult, 'SegmentResult');
  assert.equal((b as any).mutated, undefined);
});

test('countUnions counts anyOf/oneOf nodes and multi-type arrays', () => {
  assert.equal(countUnions({ type: 'string' }), 0);
  assert.equal(countUnions({ type: ['string', 'null'] }), 1);
  assert.equal(countUnions({ anyOf: [{ type: 'string' }, { type: 'null' }] }), 1);
  assert.equal(countUnions({ oneOf: [{ type: 'string' }, { type: 'number' }] }), 1);
  assert.equal(
    countUnions({
      type: 'object',
      // a property literally named "type" must still be visited
      properties: { type: { type: ['string', 'null'] }, list: { type: 'array', items: { anyOf: [{ type: 'object', properties: { x: { type: ['number', 'null'] } } }, { type: 'null' }] } } },
    }),
    3,
  );
  assert.equal(countUnions(toPortableSchema(PerceiveResult, 'PerceiveResult')), 7);
  assert.equal(countUnions(toPortableSchema(AlignResult, 'AlignResult')), 1);
  assert.ok(countUnions(toPortableSchema(SegmentResult, 'SegmentResult')) <= ANTHROPIC_MAX_UNIONS);
  // The graph schema exceeds the strict-mode union limit, so Anthropic gets it in the prompt.
  assert.ok(countUnions(toPortableSchema(DraftWorkflow, 'DraftWorkflow')) > ANTHROPIC_MAX_UNIONS);
});
