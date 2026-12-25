# 릴리스와 자동 업데이트 배포

GitHub Actions(`.github/workflows/release.yml`)로 Windows NSIS 설치 파일과 서명된 업데이트 정보(`latest.json`)를 만들어 GitHub Releases에 올리는 절차다.

## 꼭 지킬 것

- 저장소 공개 전환과 서명 키 발급은 실제로 실행하기 전에 사용자에게 한 번 더 확인한다. (ADR 0003)
- 서명 개인키는 GitHub 저장소 비밀값 또는 Doppler에만 둔다. 저장소·코드·커밋·로그에 남기지 않는다.
- 개인키를 잃으면 이미 설치된 앱에 새 업데이트를 보낼 수 없다. 안전한 곳에 따로 백업한다.

## 서명 키 준비 (최초 한 번, 사용자 확인 후)

1. 저장소 밖에 키를 만든다.

   ```powershell
   npm run tauri signer generate -- -w "$HOME/.tauri/doleun_zip.key"
   ```

   비밀번호를 묻는다. `doleun_zip.key`(개인키)와 `doleun_zip.key.pub`(공개키)가 생긴다.
2. GitHub 저장소 `Settings → Secrets and variables → Actions`에 비밀값을 등록한다.
   - `TAURI_SIGNING_PRIVATE_KEY`: `doleun_zip.key` **파일 내용 전체**
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: 키를 만들 때 넣은 비밀번호
   - Doppler에서 관리한다면 같은 이름의 값이 저장소 비밀값으로 들어가게 맞춘다.
3. `doleun_zip.key.pub` 내용을 `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`에 붙여 넣어 `REPLACE_WITH_TAURI_SIGNER_PUBLIC_KEY`를 바꾼다. 공개키는 비밀이 아니므로 커밋해도 되지만, 개인키 파일(`.key`)은 절대 커밋하지 않는다. 워크플로는 공개키가 비어 있거나 자리표시자면 빌드 전에 멈춘다.

## 버전 올리기

릴리스 전에 아래 세 파일의 버전을 같게 올린다.

- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml` (`src-tauri/Cargo.lock`은 cargo가 갱신)

그다음 `npm run check`로 검사를 통과시키고 변경을 커밋한다.

## 릴리스 실행

- **태그 푸시**: `v<버전>` 태그(예: `v0.1.0`)를 푸시하면 워크플로가 실행된다.
- **수동 실행**: GitHub `Actions → Release → Run workflow`에서 태그를 비우면 현재 버전의 `v<버전>`으로 실행한다.
- 워크플로 파일(`.github/workflows/`)을 바꿔 푸시할 때는 GitHub 로그인 토큰에 `workflow` 권한이 필요하다. 없으면 푸시가 거부되며, `gh auth refresh -h github.com -s workflow`로 브라우저 승인을 한 번 받은 뒤 다시 푸시한다.

워크플로가 하는 일:

1. 태그가 `src-tauri/tauri.conf.json`의 버전(`v<버전>`)과 맞는지 확인한다.
2. 서명 비밀값과 공개키(`plugins.updater.pubkey`)가 설정되었는지 확인한다.
3. `npm run typecheck`, `npm run test:unit`, `npm run build`를 실행한다. (`npm run check` 전체 검사는 로컬에서 통과된 상태를 전제로 한다.)
4. `tauri-apps/tauri-action`으로 NSIS 설치 파일을 빌드·서명하고 GitHub Release에 설치 파일, `.exe.sig`, `latest.json`을 올린다.
5. `gh release download`로 Release에 올라간 산출물을 다시 내려받고 `scripts/verify-release.mjs`로 설치 파일·서명·`latest.json` 내용을 확인한다.

`latest.json`에는 `version`, `notes`, `pub_date`, `platforms`가 들어가고, `windows-x86_64`와 `windows-x86_64-nsis`에 각각 설치 파일 주소(`url`)와 서명(`signature`)이 들어간다.

## 릴리스 산출물 자동 점검

`npm run test:unit`에 포함된 `scripts/verify-release.test.mjs`가 검증 스크립트의 동작을 확인한다. 실제 릴리스 산출물은 아래처럼 점검한다.

```powershell
node scripts/verify-release.mjs `
  --latest latest.json `
  --bundle-dir src-tauri/target/release/bundle/nsis `
  --version 0.1.0 `
  --tag v0.1.0 `
  --repo DoleunDev/doleun-zip
```

점검 항목: `latest.json` 형식, 버전·태그 일치, `windows-x86_64` 플랫폼 항목과 다운로드 주소, Tauri 서명 형식, 설치 파일과 `.sig` 존재 및 서명 일치. 여기서 "서명 일치"는 `.sig` 파일 내용과 `latest.json`의 `signature` 문자열이 같은지이며, 실제 서명 검증은 앱이 `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey` 공개키로 수행한다.

## 앱 내 자동 업데이트

- 앱은 `plugins.updater.endpoints`에 설정된 GitHub Releases 최신 `latest.json`(`https://github.com/DoleunDev/doleun-zip/releases/latest/download/latest.json`)을 시작할 때 조용히 확인한다. 설정에서 `자동 업데이트 확인`을 켤 때도 확인한다.
- 새 버전이 있으면 상단에 `새 버전 설치` 버튼을 보여 주고, 누르면 서명을 검증한 뒤 설치하고 다시 시작한다. (Windows NSIS `passive` 모드, 설치 후 자동 재시작)
- 확인·다운로드·설치 실패는 한국어 오류로 안내하며 앱은 계속 사용할 수 있다.
- 설정의 `자동 업데이트 확인`(기본 켜짐)을 끄면 시작할 때 확인 요청을 하지 않는다. 설정값은 `settings.json`의 `autoUpdate`에 저장된다.

실제 설치는 [릴리스 수동 점검표](manual-checks/releases.md)를 따른다.
