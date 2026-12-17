"use strict";
/* Obsidian API 목으로 번들 main.js를 실제 실행해 UI 셸을 검증한다.
   현재 볼트(목) + 외부 볼트(임시 폴더 2개) 스캔, 무료/Pro 게이트,
   라이선스 인증, 로컬 MCP 기동까지 확인한다. */
const Module = require("module");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// 외부 볼트 픽스처
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vault-mesh-smoke-"));
const workDir = path.join(tmp, "Work");
const personalDir = path.join(tmp, "Personal");
fs.mkdirSync(path.join(workDir, "프로젝트"), { recursive: true });
fs.mkdirSync(path.join(workDir, ".obsidian"), { recursive: true });
fs.mkdirSync(personalDir, { recursive: true });
fs.writeFileSync(path.join(workDir, "프로젝트", "알파.md"),
  "---\naliases: [Alpha]\n---\n알파 프로젝트. [[회의록]] 참조.");
fs.writeFileSync(path.join(workDir, ".obsidian", "숨김.md"), "색인되면 안 됨");
fs.writeFileSync(path.join(personalDir, "일기.md"), "오늘 Alpha 생각을 했다. [[알파]] 링크.");
fs.writeFileSync(path.join(personalDir, "공통.md"), "두 볼트에 같은 내용");

// 현재 볼트 픽스처 (목)
const currentFiles = new Map([
  ["회의록.md", { path: "회의록.md", basename: "회의록", content: "주간 회의. 알파 일정 논의.", stat: { mtime: 200 } }],
  ["공통.md", { path: "공통.md", basename: "공통", content: "두 볼트에 같은 내용", stat: { mtime: 100 } }],
]);

const notices = [];
const commands = new Map();
class FakePlugin {
  constructor() {
    this.app = {
      vault: {
        adapter: { getBasePath: () => "/fake/current" },
        getName: () => "Current",
        getMarkdownFiles: () => [...currentFiles.values()],
        cachedRead: async (f) => currentFiles.get(f.path).content,
      },
      workspace: {
        getActiveFile: () => currentFiles.get("회의록.md"),
        openLinkText: async () => {},
        getLeavesOfType: () => [],
        getRightLeaf: () => ({ setViewState: async () => {} }),
        revealLeaf: () => {},
      },
    };
  }
  registerView() {}
  addRibbonIcon() {}
  addCommand(c) { commands.set(c.id, c); }
  addSettingTab() {}
  async loadData() { return this._data || null; }
  async saveData(d) { this._data = JSON.parse(JSON.stringify(d)); }
}
class FakeModal {
  constructor(app) { this.app = app; this.contentEl = { empty() {}, addClass() {}, createEl: () => ({ addEventListener() {} }), createDiv: () => ({}) }; }
  open() { this.opened = true; }
  close() {}
}
const origLoad = Module._load;
Module._load = function (request, ...args) {
  if (request === "obsidian") {
    return {
      Plugin: FakePlugin,
      PluginSettingTab: class {},
      Setting: class {},
      Notice: class { constructor(msg) { notices.push(msg); console.log("[Notice]", msg); } },
      Modal: FakeModal,
      ItemView: class {},
    };
  }
  return origLoad.call(this, request, ...args);
};

(async () => {
  const VaultMeshPlugin = require("../main.js");
  const plugin = new VaultMeshPlugin();
  plugin._data = {
    externalVaults: [
      { id: "work", name: "Work", path: workDir },
      { id: "personal", name: "Personal", path: personalDir },
    ],
    licenseKey: "", mcpPort: 0, mcpToken: "",
  };
  await plugin.onload();
  assert.deepEqual([...commands.keys()].sort(),
    ["backlinks-active", "dashboard", "open-explorer", "search", "toggle-mcp"], "명령 5개 등록");

  // 무료: 볼트 3개(현재+2) 색인 OK, .obsidian 제외, 검색은 현재 볼트만
  assert.equal(plugin.isPro(), false, "공개키 없으면 Pro 아님");
  const freeIndex = await plugin.ensureIndex();
  assert.equal(freeIndex.notes.length, 5, "현재 2 + Work 1 + Personal 2 (.obsidian 제외)");
  const meshFreeHits = freeIndex.notes.filter((n) => n.title === "숨김");
  assert.equal(meshFreeHits.length, 0);

  // 무료에서 Pro 명령은 막힌다
  let ran = false;
  plugin.requirePro(() => { ran = true; });
  assert.equal(ran, false);
  assert.ok(notices.some((n) => n.includes("Pro 기능")));

  // 라이선스: 테스트 키쌍으로 발급 -> 인증 -> Pro
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const payload = Buffer.from(JSON.stringify({ product: "vault-mesh", email: "a@b.c", issuedAt: "2026-12-15" }));
  const sig = crypto.sign(null, payload, privateKey);
  plugin.licensePublicKey = publicKey.export({ type: "spki", format: "pem" });
  plugin.settings.licenseKey = payload.toString("base64url") + "." + sig.toString("base64url");
  assert.equal(await plugin.verifyLicense(), true, "오프라인 라이선스 인증");
  assert.equal(plugin.isPro(), true);
  assert.equal(plugin.settings.proEmail, "a@b.c");

  // Pro: 전 볼트 색인 + 대시보드/중복
  const proIndex = await plugin.ensureIndex();
  assert.equal(proIndex.pro, true);
  const dash = await plugin.showDashboard();
  assert.equal(dash.stats.notes, 5);
  assert.equal(dash.duplicates.sameContent.length, 1, "공통.md 동일 내용 탐지");

  // Pro MCP: 토큰 자동 발급, 401/200, 전 볼트 검색
  const addr = await plugin.startMcp();
  assert.ok(plugin.settings.mcpToken.length >= 20, "토큰 자동 발급·저장");
  const rpc = (body, auth) => fetch("http://127.0.0.1:" + addr.port + "/", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  const call = await rpc(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "mesh_search", arguments: { query: "알파" } } },
    "Bearer " + plugin.settings.mcpToken);
  const hits = JSON.parse(call.json.result.content[0].text);
  assert.ok(hits.some((h) => h.vaultId === "work") && hits.some((h) => h.vaultId === "current"),
    "MCP 전 볼트 검색: " + JSON.stringify(hits.map((h) => h.vaultId)));
  await plugin.stopMcp();
  assert.equal(plugin.mcpServer, null);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("SMOKE PASS: 명령 등록, 무료/Pro 게이트, 외부 볼트 스캔(.obsidian 제외), 라이선스, 대시보드·중복, MCP 401/전볼트검색");
})().catch((e) => { console.error(e); process.exit(1); });
