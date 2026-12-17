'use strict';
/**
 * Vault Mesh core (seq803/804 spec) — pure logic, no Obsidian/Electron deps.
 *
 * Free: up to 3 vaults, unified explorer data, recent files, current-vault search.
 * Pro (₩29,000 / $24 one-time): cross-vault full-text search, cross backlinks,
 * unlinked mentions, duplicate detection, dashboard stats, local MCP.
 * No telemetry, no network in this module.
 */
const crypto = require('node:crypto');

const FREE_MAX_VAULTS = 3;

function parseFrontmatter(content) {
  const meta = {};
  if (!content.startsWith('---')) return { meta, body: content };
  const end = content.indexOf('\n---', 3);
  if (end === -1) return { meta, body: content };
  for (const line of content.slice(3, end).split('\n')) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (!m) continue;
    const [, key, raw] = m;
    meta[key] = raw.startsWith('[')
      ? raw.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
      : raw.trim().replace(/^["']|["']$/g, '');
  }
  return { meta, body: content.slice(end + 4) };
}

function parseNote(vaultId, note) {
  const { meta, body } = parseFrontmatter(note.content || '');
  const title = note.path.split('/').pop().replace(/\.md$/i, '');
  const links = [...body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)]
    .map((m) => m[1].trim());
  const tags = new Set([
    ...[...body.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1]),
    ...(Array.isArray(meta.tags) ? meta.tags : meta.tags ? [meta.tags] : []),
  ]);
  const aliases = Array.isArray(meta.aliases) ? meta.aliases : meta.aliases ? [meta.aliases] : [];
  return {
    vaultId,
    path: note.path,
    title,
    aliases,
    tags: [...tags],
    links,
    body,
    mtime: note.mtime || 0,
    hash: crypto.createHash('sha256').update(body.trim().replace(/\s+/g, ' ')).digest('hex'),
  };
}

/** vaults: [{id, name, notes: [{path, content, mtime}]}] */
function buildIndex(vaults, { pro = false } = {}) {
  if (!pro && vaults.length > FREE_MAX_VAULTS) {
    throw new Error(`Free plan allows up to ${FREE_MAX_VAULTS} vaults (got ${vaults.length}); Pro unlocks unlimited vaults.`);
  }
  const notes = [];
  const byTitle = new Map(); // lowercased title/alias -> notes[]
  for (const vault of vaults) {
    for (const raw of vault.notes || []) {
      const note = parseNote(vault.id, raw);
      notes.push(note);
      for (const key of [note.title, ...note.aliases]) {
        const k = key.toLowerCase();
        if (!byTitle.has(k)) byTitle.set(k, []);
        byTitle.get(k).push(note);
      }
    }
  }
  return { vaults: vaults.map(({ id, name }) => ({ id, name })), notes, byTitle, pro };
}

function snippet(body, idx, len) {
  const start = Math.max(0, idx - 40);
  return (start > 0 ? '…' : '') + body.slice(start, idx + len + 40).replace(/\s+/g, ' ') + '…';
}

/**
 * Full-text search. Free tier searches only `currentVaultId`;
 * cross-vault search requires Pro (enforced here, not just in UI).
 */
function search(index, query, { currentVaultId = null } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const scope = index.pro ? index.notes : index.notes.filter((n) => n.vaultId === currentVaultId);
  const hits = [];
  for (const note of scope) {
    let score = 0;
    if (note.title.toLowerCase().includes(q)) score += 10;
    if (note.aliases.some((a) => a.toLowerCase().includes(q))) score += 6;
    if (note.tags.some((t) => t.toLowerCase() === q.replace(/^#/, ''))) score += 5;
    const idx = note.body.toLowerCase().indexOf(q);
    if (idx !== -1) score += 1;
    if (score > 0) {
      hits.push({
        vaultId: note.vaultId, path: note.path, title: note.title, score,
        snippet: idx !== -1 ? snippet(note.body, idx, q.length) : '',
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score || b.path.localeCompare(a.path));
}

function requirePro(index, feature) {
  if (!index.pro) throw new Error(`${feature} is a Vault Mesh Pro feature.`);
}

/** Notes (any vault) that wikilink to `title`. Pro only. */
function backlinks(index, title) {
  requirePro(index, 'Cross-vault backlinks');
  const targets = new Set([title.toLowerCase(),
    ...(index.byTitle.get(title.toLowerCase()) || [])
      .flatMap((n) => [n.title.toLowerCase(), ...n.aliases.map((a) => a.toLowerCase())])]);
  return index.notes
    .filter((n) => n.links.some((l) => targets.has(l.toLowerCase())))
    .map((n) => ({ vaultId: n.vaultId, path: n.path, title: n.title }));
}

/** Plain-text mentions of `title` that are not wikilinks. Pro only. */
function unlinkedMentions(index, title) {
  requirePro(index, 'Unlinked mentions');
  const needle = title.toLowerCase();
  const out = [];
  for (const note of index.notes) {
    if (note.title.toLowerCase() === needle) continue;
    const stripped = note.body.replace(/\[\[[^\]]*\]\]/g, '');
    const idx = stripped.toLowerCase().indexOf(needle);
    if (idx !== -1) {
      out.push({ vaultId: note.vaultId, path: note.path, title: note.title, snippet: snippet(stripped, idx, title.length) });
    }
  }
  return out;
}

/** Same-title and identical-content groups across vaults. Pro only. */
function duplicates(index) {
  requirePro(index, 'Duplicate detection');
  const byHash = new Map();
  for (const n of index.notes) {
    if (!byHash.has(n.hash)) byHash.set(n.hash, []);
    byHash.get(n.hash).push(n);
  }
  const ref = (n) => ({ vaultId: n.vaultId, path: n.path, title: n.title });
  return {
    sameTitle: [...index.byTitle.entries()]
      .filter(([, ns]) => new Set(ns.map((n) => n.vaultId)).size > 1)
      .map(([title, ns]) => ({ title, notes: ns.map(ref) })),
    sameContent: [...byHash.values()]
      .filter((ns) => ns.length > 1)
      .map((ns) => ({ notes: ns.map(ref) })),
  };
}

function recentFiles(index, limit = 20) {
  return [...index.notes]
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((n) => ({ vaultId: n.vaultId, path: n.path, title: n.title, mtime: n.mtime }));
}

function stats(index) {
  requirePro(index, 'Dashboard');
  return {
    vaults: index.vaults.length,
    notes: index.notes.length,
    links: index.notes.reduce((s, n) => s + n.links.length, 0),
    tags: new Set(index.notes.flatMap((n) => n.tags)).size,
    perVault: index.vaults.map((v) => ({
      ...v, notes: index.notes.filter((n) => n.vaultId === v.id).length,
    })),
  };
}

/**
 * Offline Ed25519 license check (no network, per seq803 spec).
 * Key format: base64url(payloadJson) + '.' + base64url(signature)
 * payload: {product:'vault-mesh', email, issuedAt}
 */
function verifyLicenseKey(key, publicKeyPem) {
  try {
    const [payloadB64, sigB64] = String(key).trim().split('.');
    if (!payloadB64 || !sigB64) return { valid: false, reason: 'format' };
    const payload = Buffer.from(payloadB64, 'base64url');
    const ok = crypto.verify(null, payload, publicKeyPem, Buffer.from(sigB64, 'base64url'));
    if (!ok) return { valid: false, reason: 'signature' };
    const data = JSON.parse(payload.toString('utf8'));
    if (data.product !== 'vault-mesh') return { valid: false, reason: 'product' };
    return { valid: true, email: data.email || null, issuedAt: data.issuedAt || null };
  } catch {
    return { valid: false, reason: 'parse' };
  }
}

module.exports = {
  FREE_MAX_VAULTS, parseNote, buildIndex, search, backlinks,
  unlinkedMentions, duplicates, recentFiles, stats, verifyLicenseKey,
};
