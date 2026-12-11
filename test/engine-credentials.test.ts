// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { API_ORIGIN, apiOrigin, engine, providerConnections, withApiEndpoint } from '../src/shared/engine-config.ts';
import { requestKey, storedKeyName } from '../src/core/engine-credentials.ts';
import { keysFor, storedFor, writeKey } from '../src/core/engine-key-store.ts';
import { applyStoredKeys, withoutStoredKeys } from '../src/core/util/env.ts';
import { createProvider, testEngine } from '../src/core/llm/index.ts';

test('API credentials are selected by provider, scheme, host and port, with an explicit per-endpoint environment override', () => {
  const a = 'https://one.example', b = 'https://two.example';
  for (const provider of ['openai','anthropic'] as const) {
    const env = { OPENAI_API_KEY: 'canonical', ANTHROPIC_API_KEY: 'canonical', MY_TEAM_KEY: 'dedicated', [storedKeyName(provider,a)]: 'one' };
    assert.equal(requestKey(provider, API_ORIGIN[provider] + '/v1', null, env), 'canonical');
    assert.equal(requestKey(provider, a + '/other/path', null, env), 'one');
    assert.equal(requestKey(provider, a + ':8443/v1', null, env), undefined);
    assert.equal(requestKey(provider, b, storedKeyName(provider, a), env), undefined);
    assert.equal(requestKey(provider, b, 'OPENAI_API_KEY', env), undefined);
    assert.equal(requestKey(provider, 'http://localhost:11434/v1', null, env), undefined);
    assert.equal(requestKey(provider, b, 'MY_TEAM_KEY', env), 'dedicated');
    assert.equal(requestKey(provider, b, 'MY_TEAM_KEY', {}), undefined);
    for (const invalid of ['http://example.com','file:///tmp/x','https://username:password@host','https://host/?token=x']) {
      assert.throws(() => requestKey(provider, invalid, 'MY_TEAM_KEY', env), /secure URL/);
    }
    const cfg = engine(provider,'model',{baseUrl:a + '/v1', apiKeyEnv:'MY_TEAM_KEY'});
    assert.equal(withApiEndpoint(cfg,b).apiKeyEnv,null);
    assert.equal(withApiEndpoint(cfg,a + '/v2').apiKeyEnv,'MY_TEAM_KEY');
    assert.equal(apiOrigin(provider,'https://One.Example:443/test'),a);
  }
});

test('legacy keys stay canonical; two origins save concurrently and removal affects one origin', async () => {
  const file = join(await mkdtemp(join(tmpdir(),'vl-origin-keys-')), 'keys.json');
  await writeFile(file,JSON.stringify({openai:'legacy',anthropic:'legacy-ant'}));
  const a = 'https://one.example', b = 'https://two.example';
  assert.equal(await storedFor(file,'openai',a),false);
  assert.equal(await storedFor(file,'openai',API_ORIGIN.openai),true);
  await Promise.all([writeKey(file,'openai',a,'one'), writeKey(file,'openai',b,'two')]);
  const cfgA=engine('openai','vision',{baseUrl:a + '/v1'}), cfgB=engine('openai','reason',{baseUrl:b + '/v1'});
  assert.equal(providerConnections('openai',{perception:cfgA,reasoning:cfgB}).length,2);
  const passed=await keysFor(file,[cfgA],blob=>blob);
  assert.deepEqual(Object.values(passed),['one']);
  const worker: NodeJS.ProcessEnv={};applyStoredKeys(passed,worker);
  assert.equal(requestKey('openai',a,null,worker),'one');
  assert.equal(requestKey('openai',b,null,worker),undefined);
  assert.deepEqual(withoutStoredKeys(worker),{});
  await writeKey(file,'openai',a,null);
  assert.equal(await storedFor(file,'openai',b),true);
  assert.equal(await storedFor(file,'openai',a),false);
  assert.equal(JSON.parse(await readFile(file,'utf8')).openai,'legacy');
  assert.deepEqual(await keysFor(file,[engine('openai')],blob=>blob),{VL_OPENAI_API_KEY:'legacy'});
});

test('discovery, test calls and redirects send credentials only to the selected origin', async () => {
  const headers: IncomingHttpHeaders[][] = [[],[]];
  let redirectTo = '';
  const servers = headers.map((seen,i)=>createServer((req,res)=>{
    seen.push(req.headers);
    if (req.url?.includes('/redirect/')) { res.writeHead(307,{location:redirectTo});res.end();return; }
    res.setHeader('content-type','application/json');
    if (req.url?.endsWith('/models')) res.end(JSON.stringify({data:[{id:'fixture',type:'model',display_name:'fixture',created_at:'2026-01-01'}],has_more:false}));
    else res.end(JSON.stringify({model:'fixture',choices:[{message:{content:'{"ok":true,"word":"ready"}'},finish_reason:'stop'}]}));
  }));
  try {
    await Promise.all(servers.map(s=>{s.listen(0,'127.0.0.1');return once(s,'listening');}));
    const [a,b]=servers.map(s=>'http://127.0.0.1:'+(s.address() as AddressInfo).port) as [string,string];
    const cfg = (url:string) => engine('openai','fixture',{baseUrl:url+'/v1'});
    const env = { OPENAI_API_KEY:'canonical', VL_OPENAI_API_KEY:'legacy', ANTHROPIC_API_KEY:'canonical-ant', [storedKeyName('openai',a)]:'one', [storedKeyName('openai',b)]:'two', [storedKeyName('anthropic',a)]:'ant-one' };
    for (const origin of [a,b]) {
      const client=createProvider(cfg(origin),{env});assert.ok((await client.status()).ok);assert.ok((await testEngine(client)).ok);
    }
    assert.deepEqual(headers.map(row=>row.map(h=>h.authorization)),[['Bearer one','Bearer one'],['Bearer two','Bearer two']]);
    const anonymous=createProvider(cfg(b),{env:{OPENAI_API_KEY:'canonical', VL_OPENAI_API_KEY:'legacy', [storedKeyName('openai',a)]:'one'}});
    assert.ok((await anonymous.status()).ok);assert.equal(headers[1]!.at(-1)?.authorization,undefined);
    const anth=createProvider(engine('anthropic','fixture',{baseUrl:a}),{env});
    assert.ok((await anth.status()).ok);assert.equal(headers[0]!.at(-1)?.['x-api-key'],'ant-one');
    const other=createProvider(engine('anthropic','fixture',{baseUrl:b}),{env});
    const before=headers[1]!.length;assert.equal((await other.status()).ok,false);assert.equal(headers[1]!.length,before);
    redirectTo=b+'/v1/models';
    for (const provider of ['anthropic','openai'] as const) {
      const redirect=createProvider(engine(provider,'fixture',{baseUrl:a+'/redirect'}),{env});
      assert.equal((await redirect.status()).ok,false);assert.equal(headers[1]!.length,before);
    }
  } finally {await Promise.all(servers.map(s=>{s.closeAllConnections();return new Promise<void>(r=>s.close(()=>r()));}));}
});
