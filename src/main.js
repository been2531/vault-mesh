/* Vault Mesh — Obsidian UI 셸 (seq804 착수 단계).
   lib/mesh.js + lib/mcp.js와 합쳐져 main.js가 된다 (tools/build.js).
   mesh / createMcpServer 는 같은 스코프에 있다.
   원칙: 다른 볼트는 읽기 전용. 네트워크는 사용자가 켠 로컬 MCP(127.0.0.1)뿐.
   라이선스는 Ed25519 오프라인 검증 — 공개키는 출시 빌드에 박는다. */
const { Plugin, PluginSettingTab, Setting, Notice, Modal, ItemView } = require("obsidian");
const fs = require("node:fs");
const path = require("node:path");
const nodeCrypto = require("node:crypto");

const VIEW_TYPE = "vault-mesh-explorer";
/* 발급 키쌍의 공개키 (2026-12-17 발급, 개인키는 저장소 밖 오프라인 보관). */
const LICENSE_PUBLIC_KEY_PEM = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAeXRTaSYdmkxbYQW+Map2ijF3GScYHgnNVMThv+DxGeA=\n-----END PUBLIC KEY-----";

const DEFAULT_SETTINGS = {
  externalVaults: [], // [{id, name, path}] — 현재 볼트 밖 폴더, 읽기 전용
  licenseKey: "",
  proEmail: null,
  mcpEnabled: false,
  mcpPort: 27124,
  mcpToken: "",
};

function slugify(name, fallback) {
  const s = String(name || "").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  return s || fallback;
}

class VaultMeshPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.licensePublicKey = LICENSE_PUBLIC_KEY_PEM;
    this.index = null;
    this.mcpServer = null;

    this.registerView(VIEW_TYPE, (leaf) => new MeshExplorerView(leaf, this));
    this.addRibbonIcon("layers", "Vault Mesh 탐색기", () => this.activateExplorer());
    this.addCommand({ id: "open-explorer", name: "Vault Mesh 탐색기 열기", callback: () => this.activateExplorer() });
    this.addCommand({ id: "search", name: "Vault Mesh 검색", callback: () => this.openSearch() });
    this.addCommand({
      id: "backlinks-active", name: "현재 노트의 크로스 백링크 (Pro)",
      callback: () => this.requirePro(() => this.showBacklinks()),
    });
    this.addCommand({
      id: "dashboard", name: "Vault Mesh 대시보드·중복 탐지 (Pro)",
      callback: () => this.requirePro(() => this.showDashboard()),
    });
    this.addCommand({
      id: "toggle-mcp", name: "로컬 MCP 서버 켜기/끄기 (Pro)",
      callback: () => this.requirePro(() => this.toggleMcp()),
    });
    this.addSettingTab(new VaultMeshSettingTab(this.app, this));

    if (this.settings.mcpEnabled && this.isPro()) {
      this.startMcp().catch((e) => new Notice("Vault Mesh MCP 시작 실패: " + e.message));
    }
  }

  async onunload() {
    await this.stopMcp();
  }

  /* ---- 라이선스 / Pro 게이트 (코어에서도 강제됨) ---- */
  isPro() {
    if (!this.licensePublicKey || !this.settings.licenseKey) return false;
    return mesh.verifyLicenseKey(this.settings.licenseKey, this.licensePublicKey).valid === true;
  }

  requirePro(fn) {
    if (!this.isPro()) {
      new Notice("Pro 기능입니다. 설정에서 라이선스 키를 인증해 주세요. (무료: 볼트 3개·탐색기·최근 파일·현재 볼트 검색)");
      return;
    }
    return fn();
  }

  async verifyLicense() {
    const key = (this.settings.licenseKey || "").trim();
    if (!key) return new Notice("라이선스 키를 입력해 주세요.");
    if (!this.licensePublicKey) return new Notice("아직 라이선스 발급이 연결되지 않았습니다 (출시 준비 중).");
    const res = mesh.verifyLicenseKey(key, this.licensePublicKey);
    this.settings.proEmail = res.valid ? res.email : null;
    await this.saveData(this.settings);
    this.index = null; // Pro 여부 바뀌면 재색인
    new Notice(res.valid ? "Pro 인증 완료" + (res.email ? " (" + res.email + ")" : "") : "라이선스 키가 유효하지 않습니다.");
    return res.valid;
  }

  /* ---- 볼트 스캔: 현재 볼트(Obsidian API) + 등록 폴더(fs, 읽기 전용) ---- */
  currentVault() {
    const adapter = this.app.vault.adapter;
    const basePath = adapter && typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
    const name = (this.app.vault.getName && this.app.vault.getName()) || "현재 볼트";
    return { id: "current", name, path: basePath, isCurrent: true };
  }

  vaultList() {
    return [this.currentVault(), ...(this.settings.externalVaults || [])];
  }

  async scanCurrentVault() {
    const notes = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      notes.push({
        path: file.path,
        content: await this.app.vault.cachedRead(file),
        mtime: (file.stat && file.stat.mtime) || 0,
      });
    }
    return notes;
  }

  scanExternalVault(vault) {
    const notes = [];
    const skip = new Set([".obsidian", ".trash", ".git", "node_modules"]);
    const walk = (dir, rel) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith(".") && e.isDirectory()) continue;
        if (skip.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        const r = rel ? rel + "/" + e.name : e.name;
        if (e.isDirectory()) walk(abs, r);
        else if (e.isFile() && /\.md$/i.test(e.name)) {
          try {
            notes.push({ path: r, content: fs.readFileSync(abs, "utf8"), mtime: fs.statSync(abs).mtimeMs });
          } catch { /* 읽을 수 없는 파일은 건너뛴다 */ }
        }
      }
    };
    walk(vault.path, "");
    return notes;
  }

  async rebuildIndex() {
    const vaults = [];
    for (const v of this.vaultList()) {
      vaults.push({
        id: v.id, name: v.name,
        notes: v.isCurrent ? await this.scanCurrentVault() : this.scanExternalVault(v),
      });
    }
    // 무료 3볼트 한도·Pro 검색 범위는 코어(buildIndex/search)가 강제한다.
    this.index = mesh.buildIndex(vaults, { pro: this.isPro() });
    return this.index;
  }

  async ensureIndex() {
    if (!this.index) {
      try { await this.rebuildIndex(); }
      catch (e) { new Notice("Vault Mesh: " + e.message); throw e; }
    }
    return this.index;
  }

  /* ---- 열기: 현재 볼트는 내부, 다른 볼트는 obsidian:// URI ---- */
  openNote(hit) {
    if (hit.vaultId === "current") {
      this.app.workspace.openLinkText(hit.path.replace(/\.md$/i, ""), "", false);
      return;
    }
    const vault = (this.settings.externalVaults || []).find((v) => v.id === hit.vaultId);
    const vaultName = vault ? vault.name : hit.vaultId;
    const uri = "obsidian://open?vault=" + encodeURIComponent(vaultName) +
      "&file=" + encodeURIComponent(hit.path.replace(/\.md$/i, ""));
    if (typeof window !== "undefined" && window.open) window.open(uri);
    else new Notice(vaultName + " 볼트: " + hit.path);
  }

  async activateExplorer() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  openSearch() {
    new MeshSearchModal(this.app, this).open();
  }

  async showBacklinks() {
    const file = this.app.workspace.getActiveFile();
    if (!file) return new Notice("열려 있는 노트가 없습니다.");
    const title = file.basename || file.path.split("/").pop().replace(/\.md$/i, "");
    const index = await this.ensureIndex();
    const backs = mesh.backlinks(index, title);
    const unlinked = mesh.unlinkedMentions(index, title);
    new MeshListModal(this.app, this, "크로스 백링크: " + title, [
      ...backs.map((b) => ({ ...b, note: "백링크" })),
      ...unlinked.map((u) => ({ ...u, note: "링크 없는 언급" })),
    ]).open();
  }

  async showDashboard() {
    const index = await this.ensureIndex();
    const s = mesh.stats(index);
    const dup = mesh.duplicates(index);
    const lines = [
      "볼트 " + s.vaults + "개 · 노트 " + s.notes + "개 · 링크 " + s.links + "개 · 태그 " + s.tags + "개",
      ...s.perVault.map((v) => "- " + v.name + ": 노트 " + v.notes + "개"),
      "",
      "같은 제목(볼트 간) " + dup.sameTitle.length + "그룹, 같은 내용 " + dup.sameContent.length + "그룹",
      ...dup.sameTitle.map((g) => "- " + g.title + " (" + g.notes.map((n) => n.vaultId).join(", ") + ")"),
    ];
    new MeshTextModal(this.app, "Vault Mesh 대시보드", lines.join("\n")).open();
    return { stats: s, duplicates: dup };
  }

  /* ---- 로컬 MCP (Pro): 127.0.0.1 + Bearer 토큰 ---- */
  async ensureMcpToken() {
    if (!this.settings.mcpToken) {
      this.settings.mcpToken = nodeCrypto.randomBytes(24).toString("base64url");
      await this.saveData(this.settings);
    }
    return this.settings.mcpToken;
  }

  async startMcp() {
    if (this.mcpServer) return this.mcpAddress;
    const index = await this.ensureIndex();
    const token = await this.ensureMcpToken();
    this.mcpServer = createMcpServer({ index, token });
    this.mcpAddress = await this.mcpServer.listen(this.settings.mcpPort === 0 ? 0 : (Number(this.settings.mcpPort) || 27124));
    this.settings.mcpEnabled = true;
    await this.saveData(this.settings);
    new Notice("Vault Mesh MCP 실행 중: http://127.0.0.1:" + this.mcpAddress.port + " (Bearer 토큰은 설정 참조)");
    return this.mcpAddress;
  }

  async stopMcp() {
    if (!this.mcpServer) return;
    await this.mcpServer.close();
    this.mcpServer = null;
    this.mcpAddress = null;
    if (this.settings.mcpEnabled) {
      this.settings.mcpEnabled = false;
      await this.saveData(this.settings);
    }
  }

  async toggleMcp() {
    if (this.mcpServer) { await this.stopMcp(); new Notice("Vault Mesh MCP를 껐습니다."); }
    else await this.startMcp();
  }
}

class MeshExplorerView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "Vault Mesh"; }
  getIcon() { return "layers"; }

  async onOpen() { await this.render(); }

  async render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("vault-mesh-explorer");
    const head = el.createDiv({ cls: "vault-mesh-head" });
    head.createEl("h3", { text: "Vault Mesh" });
    const refresh = head.createEl("button", { text: "새로고침" });
    refresh.addEventListener("click", async () => { this.plugin.index = null; await this.render(); });
    const searchBtn = head.createEl("button", { text: "검색" });
    searchBtn.addEventListener("click", () => this.plugin.openSearch());

    let index;
    try { index = await this.plugin.ensureIndex(); }
    catch (e) { el.createEl("p", { text: e.message }); return; }

    if (!this.plugin.isPro()) {
      el.createEl("p", {
        cls: "vault-mesh-free-note",
        text: "무료 코어: 볼트 " + mesh.FREE_MAX_VAULTS + "개까지, 검색은 현재 볼트만. 전 볼트 검색·크로스 백링크·MCP는 Pro입니다.",
      });
    }
    for (const vault of index.vaults) {
      const notes = index.notes.filter((n) => n.vaultId === vault.id);
      el.createEl("h4", { text: vault.name + " (" + notes.length + ")" });
      const list = el.createEl("ul", { cls: "vault-mesh-list" });
      for (const note of notes.slice(0, 200)) {
        const li = list.createEl("li");
        const a = li.createEl("a", { text: note.title, cls: "vault-mesh-link" });
        a.addEventListener("click", () => this.plugin.openNote(note));
        li.createSpan({ text: " " + note.path, cls: "vault-mesh-path" });
      }
    }
    el.createEl("h4", { text: "최근 파일" });
    const recent = el.createEl("ul", { cls: "vault-mesh-list" });
    for (const r of mesh.recentFiles(index, 20)) {
      const li = recent.createEl("li");
      const a = li.createEl("a", { text: r.title, cls: "vault-mesh-link" });
      a.addEventListener("click", () => this.plugin.openNote(r));
      li.createSpan({ text: " · " + r.vaultId, cls: "vault-mesh-path" });
    }
  }
}

class MeshSearchModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; }
  async onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vault-mesh-search");
    contentEl.createEl("h3", { text: this.plugin.isPro() ? "전 볼트 검색 (Pro)" : "현재 볼트 검색 (무료)" });
    const input = contentEl.createEl("input", { type: "text", placeholder: "검색어…" });
    const results = contentEl.createDiv({ cls: "vault-mesh-results" });
    const index = await this.plugin.ensureIndex();
    const run = () => {
      results.empty();
      const hits = mesh.search(index, input.value, { currentVaultId: "current" });
      if (!hits.length) { results.createEl("p", { text: "결과 없음" }); return; }
      for (const hit of hits.slice(0, 50)) {
        const row = results.createDiv({ cls: "vault-mesh-hit" });
        const a = row.createEl("a", { text: hit.title, cls: "vault-mesh-link" });
        a.addEventListener("click", () => { this.close(); this.plugin.openNote(hit); });
        row.createSpan({ text: " · " + hit.vaultId + " / " + hit.path, cls: "vault-mesh-path" });
        if (hit.snippet) row.createEl("div", { text: hit.snippet, cls: "vault-mesh-snippet" });
      }
    };
    input.addEventListener("input", run);
    input.focus();
  }
  onClose() { this.contentEl.empty(); }
}

class MeshListModal extends Modal {
  constructor(app, plugin, title, items) { super(app); this.plugin = plugin; this.title = title; this.items = items; }
  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.title });
    if (!this.items.length) contentEl.createEl("p", { text: "없습니다." });
    const list = contentEl.createEl("ul", { cls: "vault-mesh-list" });
    for (const item of this.items) {
      const li = list.createEl("li");
      const a = li.createEl("a", { text: item.title, cls: "vault-mesh-link" });
      a.addEventListener("click", () => { this.close(); this.plugin.openNote(item); });
      li.createSpan({ text: " · " + item.vaultId + " (" + (item.note || "") + ")", cls: "vault-mesh-path" });
      if (item.snippet) li.createEl("div", { text: item.snippet, cls: "vault-mesh-snippet" });
    }
  }
  onClose() { this.contentEl.empty(); }
}

class MeshTextModal extends Modal {
  constructor(app, title, text) { super(app); this.title = title; this.text = text; }
  onOpen() {
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: this.title });
    this.contentEl.createEl("pre", { text: this.text, cls: "vault-mesh-pre" });
  }
  onClose() { this.contentEl.empty(); }
}

class VaultMeshSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Vault Mesh 설정" });
    const s = this.plugin.settings;
    const save = async () => { await this.plugin.saveData(s); this.plugin.index = null; };

    containerEl.createEl("h3", { text: "다른 볼트 등록 (읽기 전용)" });
    containerEl.createEl("p", {
      text: "한 줄에 하나씩 「이름 | 폴더 경로」로 적어 주세요. 등록한 폴더의 마크다운만 읽고, 절대 쓰지 않습니다. " +
        (this.plugin.isPro() ? "Pro: 볼트 수 제한 없음." : "무료: 현재 볼트 포함 " + mesh.FREE_MAX_VAULTS + "개까지."),
    });
    new Setting(containerEl).setName("볼트 목록")
      .addTextArea((t) => {
        t.setValue((s.externalVaults || []).map((v) => v.name + " | " + v.path).join("\n"))
          .onChange(async (v) => {
            s.externalVaults = v.split("\n").map((line) => line.trim()).filter(Boolean).map((line, i) => {
              const [name, ...rest] = line.split("|");
              const p = rest.join("|").trim();
              const n = name.trim() || path.basename(p);
              return { id: slugify(n, "vault-" + (i + 1)), name: n, path: p };
            }).filter((v) => v.path);
            await save();
          });
        t.inputEl.rows = 5;
        t.inputEl.addClass("vault-mesh-vaults-input");
      });

    containerEl.createEl("h3", { text: "Pro 라이선스" });
    containerEl.createEl("p", {
      text: this.plugin.isPro()
        ? "Pro 인증됨" + (s.proEmail ? " (" + s.proEmail + ")" : "") + " — 전 볼트 검색·크로스 백링크·중복 탐지·대시보드·로컬 MCP 사용 가능."
        : "무료 코어는 제한 없이 쓸 수 있습니다. Pro(₩29,000 일회성)는 라이선스 키로 잠금 해제하며, 검증은 오프라인입니다.",
    });
    new Setting(containerEl).setName("라이선스 키")
      .addText((t) => t.setValue(s.licenseKey).onChange(async (v) => { s.licenseKey = v.trim(); await save(); }))
      .addButton((b) => b.setButtonText("인증").onClick(async () => { await this.plugin.verifyLicense(); this.display(); }));

    containerEl.createEl("h3", { text: "로컬 MCP 서버 (Pro)" });
    containerEl.createEl("p", {
      text: "127.0.0.1에만 바인딩하고 Bearer 토큰을 요구합니다. 외부 네트워크로 나가지 않으며 텔레메트리가 없습니다.",
    });
    new Setting(containerEl).setName("포트")
      .addText((t) => t.setValue(String(s.mcpPort)).onChange(async (v) => { s.mcpPort = Number(v) || 27124; await save(); }));
    new Setting(containerEl).setName("Bearer 토큰")
      .setDesc(s.mcpToken ? "발급됨 — MCP 클라이언트 Authorization 헤더에 넣으세요." : "서버를 처음 켤 때 자동 발급됩니다.")
      .addText((t) => t.setValue(s.mcpToken).onChange(async (v) => { s.mcpToken = v.trim(); await save(); }))
      .addButton((b) => b.setButtonText(this.plugin.mcpServer ? "끄기" : "켜기")
        .onClick(async () => { await this.plugin.requirePro(() => this.plugin.toggleMcp()); this.display(); }));
  }
}

module.exports = VaultMeshPlugin;
