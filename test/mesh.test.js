'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const mesh = require('../lib/mesh');
const { createMcpServer } = require('../lib/mcp');

const VAULTS = [
  { id: 'work', name: 'Work', notes: [
    { path: '프로젝트/알파.md', mtime: 300, content: '---\naliases: [Alpha]\ntags: [project]\n---\n알파 프로젝트. [[회의록]] 참조. #중요' },
    { path: '회의록.md', mtime: 200, content: '주간 회의. 알파 일정 논의.' },
    { path: '공통.md', mtime: 100, content: '두 볼트에 같은 내용' },
  ] },
  { id: 'personal', name: 'Personal', notes: [
    { path: '일기.md', mtime: 400, content: '오늘 Alpha 생각을 했다. [[알파]] 링크.' },
    { path: '공통.md', mtime: 150, content: '두 볼트에 같은 내용' },
    { path: '메모.md', mtime: 50, content: '알파를 링크 없이 언급만 한다.' },
  ] },
];

test('free: 3 vault limit enforced, search scoped to current vault', () => {
  const four = [...VAULTS, { id: 'c', name: 'C', notes: [] }, { id: 'd', name: 'D', notes: [] }];
  assert.throws(() => mesh.buildIndex(four), /Free plan/);
  const idx = mesh.buildIndex(VAULTS);
  const hits = mesh.search(idx, '알파', { currentVaultId: 'work' });
  assert.ok(hits.length > 0 && hits.every((h) => h.vaultId === 'work'));
  assert.throws(() => mesh.backlinks(idx, '알파'), /Pro feature/);
});

test('pro: cross-vault search ranks title > alias > body', () => {
  const idx = mesh.buildIndex(VAULTS, { pro: true });
  const hits = mesh.search(idx, '알파');
  assert.strictEqual(hits[0].title, '알파');
  assert.ok(hits.some((h) => h.vaultId === 'personal'));
});

test('pro: cross backlinks resolve aliases, unlinked mentions exclude wikilinks', () => {
  const idx = mesh.buildIndex(VAULTS, { pro: true });
  const backs = mesh.backlinks(idx, 'Alpha'); // alias of 알파
  assert.ok(backs.some((b) => b.vaultId === 'personal' && b.title === '일기'));
  const unlinked = mesh.unlinkedMentions(idx, '알파');
  assert.ok(unlinked.some((u) => u.title === '메모'));
  assert.ok(!unlinked.some((u) => u.title === '일기')); // wikilink only
});

test('pro: duplicates by title and content; recent + stats', () => {
  const idx = mesh.buildIndex(VAULTS, { pro: true });
  const dup = mesh.duplicates(idx);
  assert.ok(dup.sameTitle.some((g) => g.title === '공통'));
  assert.strictEqual(dup.sameContent.length, 1);
  assert.strictEqual(mesh.recentFiles(idx, 1)[0].title, '일기');
  assert.strictEqual(mesh.stats(idx).notes, 6);
});

test('offline Ed25519 license verify', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const payload = Buffer.from(JSON.stringify({ product: 'vault-mesh', email: 'a@b.c', issuedAt: '2026-12-15' }));
  const sig = crypto.sign(null, payload, privateKey);
  const key = `${payload.toString('base64url')}.${sig.toString('base64url')}`;
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  assert.deepStrictEqual(mesh.verifyLicenseKey(key, pem), { valid: true, email: 'a@b.c', issuedAt: '2026-12-15' });
  assert.strictEqual(mesh.verifyLicenseKey(key.slice(0, -2) + 'AA', pem).valid, false);
  assert.strictEqual(mesh.verifyLicenseKey('garbage', pem).valid, false);
});

test('local MCP: bearer auth, vault scope, tools/call', async () => {
  const idx = mesh.buildIndex(VAULTS, { pro: true });
  const srv = createMcpServer({ index: idx, token: 'test-token', allowedVaultIds: ['work'] });
  const { port } = await srv.listen(0);
  const rpc = (body, auth) => fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    assert.strictEqual((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'Bearer test-token');
    assert.strictEqual(list.json.result.tools.length, 3);
    const call = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'mesh_search', arguments: { query: '알파' } } }, 'Bearer test-token');
    const hits = JSON.parse(call.json.result.content[0].text);
    assert.ok(hits.length > 0 && hits.every((h) => h.vaultId === 'work')); // personal scoped out
  } finally {
    await srv.close();
  }
});
