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

## 앱 내 자동 업데이트 (T15 #16 구현 후)

- [ ] 이전 버전이 설치된 상태에서 새 버전 Releases를 올리면 앱 상단에 `새 버전 설치` 배너가 보인다.
- [ ] 배너를 누르면 서명을 검증하고 설치·재시작된다.
