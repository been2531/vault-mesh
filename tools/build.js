"use strict";
/* 의존성 없는 번들: lib/mesh.js + lib/mcp.js + src/main.js -> main.js
   Obsidian 커뮤니티 플러그인은 main.js/manifest.json/styles.css만 배포되므로
   코어를 IIFE 모듈로 감싸 한 파일로 합친다. */
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");

function wrap(name, file, transform) {
  let code = fs.readFileSync(path.join(root, file), "utf8");
  if (transform) code = transform(code);
  return "const " + name + " = (() => {\nconst module = { exports: {} };\nconst exports = module.exports;\n" +
    code + "\nreturn module.exports;\n})();\n";
}

const banner = "/* Vault Mesh — built by tools/build.js from lib/mesh.js + lib/mcp.js + src/main.js. Do not edit. */\n";
const meshPart = wrap("mesh", "lib/mesh.js");
// mcp.js의 require('./mesh')는 위에서 만든 mesh 상수를 그대로 쓴다.
const mcpPart = wrap("mcpModule", "lib/mcp.js", (code) =>
  code.replace("const mesh = require('./mesh');", "/* mesh: bundled above */"));
const mainPart = "const { createMcpServer } = mcpModule;\n" +
  fs.readFileSync(path.join(root, "src/main.js"), "utf8");

const out = banner + meshPart + mcpPart + mainPart;
fs.writeFileSync(path.join(root, "main.js"), out);
console.log("built main.js", Buffer.byteLength(out), "bytes");
