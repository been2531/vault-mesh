'use strict';
/**
 * Vault Mesh local MCP server (Pro) — 127.0.0.1 only, Bearer token required,
 * per-token vault scope. Minimal JSON-RPC 2.0: initialize, tools/list, tools/call.
 * Never binds a non-loopback interface; no telemetry.
 */
const http = require('node:http');
const mesh = require('./mesh');

const TOOLS = [
  { name: 'mesh_search', description: 'Full-text search across scoped vaults', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'mesh_backlinks', description: 'Cross-vault backlinks to a note title', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
  { name: 'mesh_recent', description: 'Recently modified notes across scoped vaults', inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } },
];

function createMcpServer({ index, token, allowedVaultIds = null }) {
  if (!token) throw new Error('MCP token is required');
  const scoped = allowedVaultIds
    ? { ...index, notes: index.notes.filter((n) => allowedVaultIds.includes(n.vaultId)) }
    : index;

  function callTool(name, args = {}) {
    switch (name) {
      case 'mesh_search': return mesh.search(scoped, args.query);
      case 'mesh_backlinks': return mesh.backlinks(scoped, args.title);
      case 'mesh_recent': return mesh.recentFiles(scoped, args.limit || 20);
      default: throw new Error(`unknown tool: ${name}`);
    }
  }

  const server = http.createServer((req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.headers.authorization !== `Bearer ${token}`) {
      return send(401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized' } });
    }
    if (req.method !== 'POST') return send(405, { error: 'POST only' });
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1_000_000) req.destroy(); });
    req.on('end', () => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return send(400, { error: 'invalid json' }); }
      const { id, method, params } = msg;
      try {
        if (method === 'initialize') {
          return send(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'vault-mesh', version: '0.1.0' }, capabilities: { tools: {} } } });
        }
        if (method === 'tools/list') return send(200, { jsonrpc: '2.0', id, result: { tools: TOOLS } });
        if (method === 'tools/call') {
          const result = callTool(params.name, params.arguments);
          return send(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
        }
        return send(200, { jsonrpc: '2.0', id, error: { code: -32601, message: `unknown method: ${method}` } });
      } catch (err) {
        return send(200, { jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
      }
    });
  });

  return {
    listen(port = 0) {
      return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server.address())));
    },
    close() { return new Promise((resolve) => server.close(resolve)); },
  };
}

module.exports = { createMcpServer, TOOLS };
