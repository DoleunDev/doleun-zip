# 실제 Tauri 창 디버깅 (WebView2)

실제 앱(WebView2)에서만 나는 문제를 조사할 때 쓰는 방법.

## 준비

- `npm run dev:e2e`로 가짜 백엔드(`VITE_FAKE_BACKEND=1`) 개발 서버를 5173 포트에 띄운다.
- 다른 터미널에서 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`를 설정하고 `cargo run --manifest-path src-tauri/Cargo.toml --no-default-features`로 앱을 띄운다.
  ```powershell
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
  cargo run --manifest-path src-tauri/Cargo.toml --no-default-features
  ```
- `http://127.0.0.1:9222/json/list`에서 WebView2 페이지를 확인하고, Playwright에서는 `chromium.connectOverCDP('http://127.0.0.1:9222')`로 붙는다.

## 가짜 백엔드 설정 주입

페이지를 새로 그리기 전에 `window.__DOLEUN_FAKE__`를 넣어야 한다. Playwright로 붙었다면 `page.addInitScript`로 설정을 주입한 뒤 `page.reload()`한다.

```js
await page.addInitScript((value) => {
  window.__DOLEUN_FAKE__ = value;
}, {
  pick: 'C:\\Users\\tester\\Downloads\\comic.zip',
  archives: {
    'C:\\Users\\tester\\Downloads\\comic.zip': { entries, images },
  },
});
await page.reload({ waitUntil: 'load' });
```

로딩 중 상태를 재현할 때는 가짜 설정의 `readDelays`(예: `{ 'pages/1.png': 500 }`), `listDelayMs`(압축 파일 목록 응답 지연), `settingsDelayMs`(설정 읽기 지연)를 쓴다.

## 포트·프로세스 정리

```powershell
Get-Process -Name 'doleun-zip' -ErrorAction SilentlyContinue | Stop-Process -Force
Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
```

정리 후 `Get-Process -Name 'doleun-zip'`와 `Get-NetTCPConnection -LocalPort 5173 -State Listen`로 남은 것이 없는지 확인한다.

## Tauri 창 위치·모니터 API 확인

Tauri v2 Rust의 창 위치·모니터 작업 영역 API(`WebviewWindowBuilder::position`, `Monitor::work_area`, `LogicalPosition`)는 추측하지 말고 로컬 crate 소스에서 정확한 시그니처를 확인한다.

- `%USERPROFILE%\.cargo\registry\src\index.crates.io-*\tauri-2.*\src\window\mod.rs` — `Monitor::work_area`, `position`, `inner_size`
- 같은 폴더의 `src\webview\webview_window.rs` — `WebviewWindowBuilder::position`, `WebviewWindow::set_position`

## WebView2 하위 프로세스 충돌 흔적

앱이 첫 실행에서 멈추거나 바로 꺼졌는데 Windows 이벤트 로그에 `doleun-zip` 오류가 없으면 WebView2 하위 프로세스(`msedgewebview2.exe`)가 따로 죽었을 수 있다. 이때는 아래를 확인한다.

- `%LOCALAPPDATA%\dev.doleun.zip\EBWebView\Crashpad\reports\*.dmp`
- 같은 폴더의 `..\watson_metadata`에서 `ModuleName`, `SubCode`, `WV` 확인 (예: `ModuleName=RTSSHooks64.dll`, `WV=doleun-zip.exe`)
- 실제 사례: `RTSSHooks64.dll`(RivaTuner Statistics Server 오버레이 훅)에서 `0xc0000005` 접근 위반으로 WebView2가 충돌해 첫 실행이 멈췄고, RTSS `Global`의 Application detection level을 `None`으로 바꿔 해결했다.
