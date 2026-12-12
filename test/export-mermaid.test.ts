// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// workflow.mmd: shapes per node type, labelled edges, safe ids and escaping.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mermaidIds, mermaidText, renderMermaid } from '../src/core/export/mermaid.ts';
import { triageWorkflow } from './export-fixture.test.ts';

test('flowchart TD with a shape per node type', () => {
  const mmd = renderMermaid(triageWorkflow());
  const lines = mmd.trim().split('\n');
  assert.equal(lines[0], 'flowchart TD');
  assert.ok(lines.some(line => /^  class [\w,]*n_d1[\w,]* decisionNode$/.test(line)));
  assert.ok(lines.some(line => /^  class [\w,]*n_n6[\w,]* checkNode$/.test(line)));
  assert.ok(lines.includes('  n_start(["Start"])'), 'stadium start');
  assert.ok(lines.includes('  n_end(["Done"])'), 'stadium end');
  assert.ok(lines.includes('  n_d1{"What does the log show?"}'), 'rhombus decision');
  assert.ok(lines.includes('  n_n6{{"Whether the test is flaky"}}'), 'hexagon check');
  assert.ok(lines.includes('  n_n1["Open the failed build"]'), 'rectangle action');
});

test('edges are labelled where the graph labels them', () => {
  const lines = renderMermaid(triageWorkflow()).split('\n');
  assert.ok(lines.includes('  n_d1 -->|"OOMKilled"| n_n3'));
  assert.ok(lines.includes('  n_d1 -->|"A test timed out"| n_n5'));
  assert.ok(lines.includes('  n_n1 --> n_n2'));
  assert.ok(lines.includes('  class n_n5 low'), 'low-confidence steps are dashed');
});

test('ids never collide or use keywords', () => {
  const wf = triageWorkflow();
  const ids = mermaidIds([...wf.nodes, { ...wf.nodes[1]!, id: 'n-1' }, { ...wf.nodes[1]!, id: 'n_1' }]);
  const values = [...ids.values()];
  assert.equal(new Set(values).size, values.length);
  for (const v of values) assert.match(v, /^n_[A-Za-z0-9_]+$/);
  assert.equal(ids.get('end'), 'n_end');
});

test('labels escape quotes, brackets, braces, pipes and other syntax', () => {
  const raw = 'Click "Save" [now] {x} (y) | z <b> #1 `code` a;b $1 !`id` 100%';
  const safe = mermaidText(raw, 500);
  assert.ok(!/["[\]{}()|<>`;$!%]/.test(safe.replace(/#\w+;/g, '')), safe);
  assert.ok(safe.includes('#quot;Save#quot;'));
  assert.ok(safe.includes('#124;'));
  assert.ok(safe.includes('#35;1'));
  const wf = triageWorkflow();
  wf.nodes[1]!.title = raw;
  wf.edges[3]!.label = 'a | b "c"\nnext line';
  const mmd = renderMermaid(wf);
  const n1 = mmd.split('\n').find((l) => l.startsWith('  n_n1['));
  assert.ok(n1);
  assert.match(n1, /^ {2}n_n1\["[^"[\]|]*"\]$/);
  const edge = mmd.split('\n').find((l) => l.startsWith('  n_d1 -->|') && l.endsWith('n_n3'));
  assert.equal(edge, '  n_d1 -->|"a #124; b #quot;c#quot; next line"| n_n3');
});

test('long labels are shortened on a word boundary', () => {
  const s = mermaidText('word '.repeat(50), 40);
  assert.ok(s.length <= 40);
  assert.ok(s.endsWith('…'));
});

test('portable graph preserves the distinguishing end of long conditional labels', () => {
  const wf = triageWorkflow();
  const prefix = 'When the external billing reference matches the invoice and the limit is ';
  wf.edges[0]!.label = prefix + '< 100';
  wf.edges[1]!.label = prefix + '>= 100';
  const md = renderMermaid(wf);
  assert.ok(md.includes(prefix + '#lt; 100'));
  assert.ok(md.includes(prefix + '#gt;= 100'));
});
