# Doleun_Zip 작업 규칙

## 한 줄 설명
- 광고와 불필요한 기능 없이 압축을 풀고, ZIP으로 묶고, 압축 안의 이미지를 만화로 보는 Windows 10/11 데스크톱 앱 (Tauri v2).

## 실행·테스트 명령
- 설치: `npm install` (Rust 의존성은 첫 빌드/테스트 때 cargo가 자동 설치)
- 실행: `npm run tauri dev`
- 전체 검사: `npm run check` (Playwright 390px/1280px·라이트/다크 포함)
- 빌드: `npm run tauri build`
- 테스트·앱 실행 전후로 `doleun-zip` 프로세스와 5173 포트를 확인해 정리한다. 백그라운드로 실행한 `npm run tauri dev`는 완료 알림이 와도 `doleun-zip` 프로세스와 5173 포트가 남을 수 있으니 실제 종료 여부는 프로세스·포트로 확인한다.

## 주요 폴더
- `./src/` — React/TypeScript 화면, Tauri 계약(게이트웨이)과 가짜 백엔드
- `./src-tauri/` — Rust 백엔드(압축 처리, Tauri 명령), 통합 테스트
- `./e2e/` — Playwright UI 테스트 (가짜 백엔드 사용)
- `./docs/` — ADR, 에이전트용 이슈 트래커·도메인 문서, 릴리스 절차(`docs/releases.md`), 성능 측정 결과(`docs/performance.md`), Windows 통합 수동 점검표(`docs/manual-checks/windows-integration.md`)
- 파일 검색 시 `src-tauri/target/`와 `node_modules/`는 제외하고 `src`, `e2e`, `src-tauri/src`, `src-tauri/tests`처럼 범위를 좁혀 찾는다.

## 함께 확인할 파일
- 압축 형식·비밀번호·충돌 정책: `src-tauri/src/archive.rs`, `src-tauri/src/extract.rs`, `src/contract.ts`, `src/tauriGateway.ts`, `src/fakeGateway.ts`, `src/App.tsx`
- 게이트웨이·설정·테마: `src/contract.ts`, `src/tauriGateway.ts`, `src/fakeGateway.ts`, `src/App.tsx`, `src/main.tsx`, `index.html`, `src/settings.ts`, `src/theme.ts`, `src/styles.css`, `src-tauri/src/commands.rs`, `src-tauri/src/settings.rs`, `src-tauri/src/lib.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tests/settings.rs`
- 업데이트·릴리스: `src-tauri/src/update.rs`, `src-tauri/src/commands.rs`, `src-tauri/tauri.conf.json`, `src/contract.ts`, `src/tauriGateway.ts`, `src/fakeGateway.ts`, `src/App.tsx`, `docs/releases.md`, `docs/manual-checks/releases.md`, `.github/workflows/release.yml`
- 내부 뷰어·전역 키보드·진행 창: `src/Viewer.tsx`, `src/format.ts`, `src/styles.css`, `src/App.tsx`, `src-tauri/src/launch.rs`, `src/ProgressWindow.tsx`, `e2e/viewer*.spec.ts`, `e2e/keyboard.spec.ts`, `e2e/progress-window.spec.ts`

## 구현 규칙
- 화면·스타일을 바꿀 때는 `src/styles.css`, `DESIGN.md`의 토큰·타입 규칙과 9번 마무리 체크리스트를 확인한다.
- 형식별 오류 분류는 `src-tauri/src/archive.rs`의 `map_*` 함수 하나만 쓴다.
- 로딩·전환이 있는 화면은 가짜 백엔드 지연 옵션으로 중간 상태까지 검증한다.
- WebView2 창 문제 조사 방법: `docs/agents/debugging.md`
- Tauri capability/permission(`src-tauri/capabilities/`) 추가·변경은 실행 전 사용자 확인을 받는다.

## 건드리지 말 것
- `auth.json`, `.env`, `*.key`, `*.pem` 등 비밀 파일 (비밀 값은 Doppler로만 관리)
- `package-lock.json`, `src-tauri/Cargo.lock`, `src-tauri/gen/` 등 자동 생성·잠금 파일은 직접 고치지 않는다.
- `src-tauri/icons/`는 직접 고치지 말고 `app-icon.png`에서 `npx tauri icon`으로 만든다.

## Done 기준
- [ ] 요청한 기능·수정이 실제로 동작한다.
- [ ] 위 실행·테스트 명령이 통과한다.
- [ ] 관련 문서(`DESIGN.md`, `GLOSSARY.md`, `docs/`)가 바뀐 동작과 맞다.
- [ ] 비밀 값이 코드·커밋에 들어가지 않았다.
- [ ] 현재 상태, 바꾼 파일, 남은 할 일을 10줄 이내로 요약했다.

## Agent skills

### Issue tracker

GitHub Issues에 이슈를 기록한다. See `docs/agents/issue-tracker.md`.

### Triage labels

기본 트리아지 라벨 5개를 그대로 사용한다. See `docs/agents/triage-labels.md`.

### Domain docs

단일 영역(single-context) 구성. See `docs/agents/domain.md`.
