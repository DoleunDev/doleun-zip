# 릴리스 수동 점검표

대상: T14 릴리스 자동화

## 실행 전 확인

- [ ] 저장소 공개 전환과 서명 키 발급을 실제로 실행하기 전에 사용자에게 다시 확인했다.
- [ ] GitHub 저장소 비밀값 `TAURI_SIGNING_PRIVATE_KEY`와 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`가 등록되어 있다.
- [ ] `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`에 발급한 공개키(`.key.pub` 내용)가 들어 있고 자리표시자가 아니다.
- [ ] 서명 개인키 파일이 저장소·커밋·워크플로 로그에 없다.

## GitHub Actions와 Releases

- [ ] `v<버전>` 태그 푸시 또는 Release 워크플로 수동 실행으로 Windows NSIS 빌드가 성공한다.
- [ ] GitHub Releases에 `Doleun_Zip_<버전>_x64-setup.exe`, `Doleun_Zip_<버전>_x64-setup.exe.sig`, `latest.json`이 올라간다.
- [ ] `latest.json`의 `version`이 릴리스 버전과 같고, `windows-x86_64`·`windows-x86_64-nsis`에 `url`과 `signature`가 있다.
- [ ] 워크플로의 `Verify release artifacts and latest.json` 단계가 Release에서 산출물을 내려받아 통과한다.
- [ ] 릴리스 자산의 `latest.json` 다운로드 주소를 열면 설치 파일을 받을 수 있다.

## 깨끗한 Windows 환경 설치

- [ ] 이전에 설치한 `Doleun_Zip`이 없는 깨끗한 Windows 10/11 x64 환경에서 Releases의 설치 파일을 내려받아 실행한다.
- [ ] 설치가 끝나고 시작 메뉴·바탕화면 바로 가기와 파일 연결이 정상적으로 만들어진다.
- [ ] 기본 앱 연결과 탐색기 우클릭 메뉴 동작은 [Windows 통합 수동 점검표](windows-integration.md)로 확인한다.

## 앱 내 자동 업데이트 (T15)

전제: 이전 버전(예: `0.1.0`)이 설치되어 있고, 새 버전(예: `0.2.0`) Releases가 GitHub에 올라가 있다.

참고:
- 자동 업데이트 기능이 없는 이전 버전(`0.1.0` 등)은 스스로 업데이트하지 못하므로, 기능이 들어간 버전을 먼저 수동 설치한 뒤 더 높은 버전을 릴리스해서 확인한다.
- 설치된 버전이 최신 버전과 같으면 배너가 뜨지 않는다.
- 실행 파일은 `%LOCALAPPDATA%\Doleun_Zip\doleun-zip.exe`이고(파일명이 `Doleun_Zip.exe`가 아니다), 현재 버전은 이 파일의 속성 → 자세히 또는 Windows 설치 앱 정보에서 확인한다.

- [ ] 브라우저에서 `https://github.com/DoleunDev/doleun-zip/releases/latest/download/latest.json`을 열면 새 버전의 `version`과 `windows-x86_64-nsis` 항목의 `url`·`signature`가 보인다. `url`로 받은 설치 파일과 `signature`의 `.sig` 파일 내용이 같다.
- [ ] 네트워크가 연결된 상태에서 이전 버전 앱을 켜면 별도 입력 없이 상단에 `새 버전 <버전>이 있습니다.`와 `새 버전 설치` 버튼이 보인다.
- [ ] `새 버전 설치`를 누르면 다운로드·서명 검증·설치가 진행되고, 설치가 끝나면 앱이 자동으로 다시 시작된다.
- [ ] 다시 시작된 앱의 `doleun-zip.exe` 파일 버전(속성 → 자세히)이 새 버전과 같고, 설정(테마·완료 동작·파일 연결·자동 업데이트 확인)이 유지된다.
- [ ] 네트워크를 끊은 상태로 앱을 켜면 `새 버전을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.` 한국어 오류가 보이지만 압축 파일 열기·풀기·ZIP으로 압축하기는 계속 동작한다.
- [ ] 서명이 맞지 않거나 설치 파일을 받을 수 없는 상태에서 `새 버전 설치`를 누르면 한국어 오류가 보이고 앱은 종료되지 않으며 다시 시도할 수 있다.
- [ ] 설정 화면의 `자동 업데이트 확인`(기본 켜짐)을 끄고 앱을 다시 켜면 상단 배너가 뜨지 않고 새 버전 확인 요청도 GitHub로 보내지 않는다. (네트워크 모니터링으로 확인)
- [ ] 다시 켜고 앱을 재시작하면 새 버전 확인이 다시 동작한다.
