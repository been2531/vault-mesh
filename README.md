# Vault Mesh

여러 Obsidian 볼트를 하나의 작업 공간처럼 쓰는 플러그인입니다.
볼트마다 따로 열어서 검색하던 노트를, 등록한 볼트 전체에서 한 번에 찾고
볼트를 넘나드는 백링크와 중복 노트까지 보여 줍니다.

## 무료 / Pro

- **무료 코어**: 볼트 3개 등록, 통합 탐색기, 최근 파일, 현재 볼트 검색.
- **Pro (₩29,000 / $24 일회성)**: 전 볼트 통합 전문검색, 크로스 백링크,
  unlinked mentions, 중복 탐지, 대시보드, 로컬 MCP 서버(127.0.0.1, Bearer 토큰,
  볼트별 scope). 라이선스 키는 Ed25519 오프라인 검증이라 네트워크가 필요 없습니다.

## Disclosures (Obsidian developer policies)

- **Payment is required for full access.** The free core works without payment;
  Pro features (cross-vault search, cross backlinks, unlinked mentions,
  duplicate detection, dashboard, local MCP) require a one-time license key.
  This plugin is listed as **Optional payments**.
- **Network use**: none by default. The optional local MCP server binds
  `127.0.0.1` only and requires a Bearer token you generate. License
  verification is offline (Ed25519). No telemetry, no ads, no account.
- **File access**: Vault Mesh reads Markdown files in the vault folders you
  explicitly register, including folders outside the current vault. It never
  writes to other vaults.

## 개발

```bash
npm test    # 코어 + MCP + 라이선스 테스트 (node:test, 의존성 없음)
npm run smoke  # 번들 빌드 + Obsidian API 목으로 UI 셸 실행 검증
npm run build  # lib/mesh.js + lib/mcp.js + src/main.js -> main.js (배포 파일)
```

상태: **무료 코어 최초 공개 (2026-12-17)**. 탐색기 뷰(볼트별 목록·최근 파일)·
검색 모달·크로스 백링크/대시보드 모달·볼트 등록 설정·MCP 토글까지 동작하고,
테스트 6/6 + 목 스모크로 검증했다.
Pro 라이선스 발급은 아직 연결되지 않았다 — 공개키가 빌드에 박히기 전까지
Pro 인증은 동작하지 않으며(가짜 인증 방지), 무료 코어만으로 쓴다.
남은 것: 라이선스 키쌍 발급·공개키 탑재, Gumroad 등록, Obsidian Community
디렉터리 제출, 실제 Obsidian 수동 확인.

라이선스: MIT (코어).
