# 데스크톱 앱 틀로 Tauri를 쓴다

Windows용 압축 해제·ZIP 압축·내부 이미지 뷰어 앱을 만들기 위해 화면은 웹 기술(HTML/CSS)로, 압축 처리는 Rust로 하는 Tauri를 선택한다. `DESIGN.md`의 라이트/다크·Pretendard 기준을 그대로 따르면서도 Electron보다 설치 파일이 작고, 이미 Rust로 작성된 압축 처리 코드와 잘 맞기 때문이다.

## Considered Options

- Electron: 익숙하지만 설치 파일이 크고(100MB+) 메모리 사용이 많다.
- Rust 네이티브 GUI: 가장 가볍지만 `DESIGN.md` 스타일 구현이 번거롭다.
- Tauri (선택): 설치 파일이 작고 빠르며, 웹 화면으로 디자인 기준을 그대로 적용할 수 있다.

## Consequences

- Rust 압축 라이브러리(ZIP, 7Z, RAR, TAR/GZ)와 웹 뷰어의 연동 방법을 정해야 한다.
- Windows 설치 파일과 탐색기 우클릭 메뉴 등록은 Tauri의 Windows 설치 도구 흐름을 따른다.
