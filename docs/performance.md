# 성능 측정 결과

속도 개선 작업(첫 화면, ZIP 병렬 처리, 내부 뷰어 미리 읽기, 진행 정보)을 전후 비교한 릴리스 빌드·Rust 릴리스 측정 결과다.

## 측정 환경

- Windows 11 Pro (10.0.26300), AMD Ryzen 7 5700X3D (8코어 / 논리 프로세서 16개), RAM 32GB
- 기준 폴더와 임시 ZIP·풀기 대상은 같은 디스크(`D:`, SOLIDIGM SSD)에 두었다.
- Rust 측정은 `cargo test --release --test extract_benchmark`로 실행했고, 워밍업 1회 뒤 여러 번 실행한 중앙값을 쓴다.
- 첫 화면 측정은 릴리스 실행 파일(`npx tauri build --no-bundle`)로 했다. 계측용 임시 기록(창 생성 시각, 목록 첫 프레임 시각)은 측정 후 되돌렸다.
- 흰 화면 여부는 별도 실행에서 화면을 약 75~79fps로 캡처해 확인했다. 캡처 자체가 시작 시간에 영향을 주므로 시간 측정은 캡처 없이 따로 실행했다.

## 기준 시점

- ZIP **압축하기**·**풀기** 전: `8c772e7` (ZIP 병렬화 작업 전)
- 첫 화면 전: `9874260` (첫 화면 작업 전)
- 후: 속도 개선이 모두 합쳐진 `3681740`
- 기준 시점에는 이번에 확장한 `src-tauri/tests/extract_benchmark.rs` 측정 코드가 없으므로, 같은 공개 함수(`create_zip_with_conflict`, `extract_archive`)를 호출하는 임시 측정 코드를 넣어 같은 릴리스 프로필로 측정한 뒤 되돌렸다. 첫 화면도 같은 방식으로 임시 계측 코드를 넣어 측정하고 되돌렸다.

## 표준 테스트 세트 (ZIP)

작은 파일 300개(64KB)와 큰 파일 3개(48MB)로 만든 ZIP(303개 항목, 162,173,785바이트)을 사용했다. 워밍업 1회 뒤 5회 실행 중앙값이다.

| 항목 | 전 | 후 | 배수 |
|---|---:|---:|---:|
| ZIP 압축하기 | 3.8408초 | 1.1718초 | 3.28배 |
| ZIP 풀기 | 0.8657초 | 0.4249초 | 2.04배 |

- 압축하기 5회: 전 3.8174~3.9419초, 후 1.1669~1.1994초
- 풀기 5회: 전 0.8519~0.9193초, 후 0.4203~0.4299초
- 7z·tar.gz 같은 연속 스트림 형식은 병렬화 대상이 아니어서 이 표에는 ZIP만 기록한다. 형식별 내용·호환성은 `cargo test`의 `formats` 통합 테스트로 확인한다.

## 첫 화면 (릴리스 빌드)

작은 ZIP(5개 항목)을 인자로 실행하고, 다크 테마 설정에서 워밍업 1회 뒤 5회 측정한 평균이다. 시간은 메인 창 생성(`window_built`)부터 목록 첫 프레임(`list_painted`)까지다.

| 항목 | 전 | 후 |
|---|---:|---:|
| 창 표시 후 목록까지 | 평균 145.7ms (137.7~154.1ms) | 평균 147.3ms (137.3~161.0ms) |
| 관찰한 흰 화면 | 3회 모두 10~12프레임 (약 130~160ms) | 3회 모두 0프레임 |
| 첫 앱 프레임 배경 | 흰색 | 테마 배경 `#08090a` |

- 두 시점 모두 창 표시 후 목록까지 200ms 이내다.
- 첫 화면 작업의 효과는 흰 화면 제거와 로딩 표시다. 목록 지연이 있는 경우 가짜 백엔드 E2E(`e2e/first-screen.spec.ts`)로 테마 배경·로딩 표시가 먼저 보이고 목록이 도착하면 바로 바뀌는 것을 확인한다.

## 실제 폴더 `D:\압축8초_풀기4초`

파일 308개, 폴더 26개, 총 2,789,434,803바이트(2.66GB), 가장 큰 파일 1,697,517,808바이트(전체의 약 61%)다. 워밍업 1회 뒤 3회 실행 중앙값이며, 풀기는 후 버전이 만든 같은 ZIP(약 968MB, 308개 항목)으로 전·후를 비교했다.

| 항목 | 전 | 후 | 배수 | 반디집 기준 |
|---|---:|---:|---:|---:|
| ZIP 압축하기 | 34.2555초 | 14.8289초 | 2.31배 | 8초 |
| ZIP 풀기 | 5.8510초 | 3.9486초 | 1.48배 | 4초 |

- 압축하기 3회: 전 34.0971~34.4251초, 후 14.8228~14.9493초
- 풀기 3회: 전 5.8183~6.0703초, 후 3.8986~3.9561초
- 풀기는 반디집 기준(4초)과 거의 같다.

### 압축하기가 반디집 기준(8초)에 못 미치는 이유

후 버전에서 가장 큰 파일 1.62GB 하나만 대상으로 **압축하기**를 실행하면 중앙값 13.5841초가 걸린다. 이는 전체 **압축하기**에 걸린 시간 14.8289초의 91.6%다. 나머지 307개 파일(약 1.1GB)은 다른 코어에서 동시에 처리되며 전체 시간을 약 1.25초만 늘린다.

표준 ZIP은 파일 하나가 하나의 Deflate 스트림이어서 이 구현은 파일 하나의 스트림을 쪼개 여러 코어로 나누지 않는다(ADR 0005). 따라서 1.62GB 파일이 단일 코어로 처리되는 시간이 **압축하기**에 걸리는 시간의 하한이 된다. 8초에 맞추려면 큰 파일의 스트림 자체를 여러 코어로 나누거나 압축률·알고리즘을 바꿔야 하는데, 둘 다 이번 범위 밖이다.

## 내부 뷰어 미리 읽기

- `e2e/viewer-prefetch.spec.ts`: 앞뒤 3장 읽기 요청, 한 장·두 장·세로 스크롤·비밀번호 압축 파일에서 미리 읽은 사진을 넘길 때 `불러오는 중…`이 보이지 않음, 미리 읽기 실패 시 현재 사진 표시·넘김 유지, 빠르게 넘길 때 요청 수 제한을 확인한다.
- `src/viewerCache.test.ts`: 최근 약 5장·100MB 상한, 오래된 항목부터 버림, 100MB 초과 사진은 캐시에 남기지 않음을 확인한다.

## 재현 방법

```powershell
# 표준 테스트 세트
cargo test --release --manifest-path src-tauri/Cargo.toml --test extract_benchmark benchmark_zip_ -- --ignored --nocapture --test-threads=1

# 실제 폴더 압축하기 (같은 디스크의 임시 폴더 사용)
$env:DOLEUN_BENCH_FOLDER = 'D:\압축8초_풀기4초'
$env:DOLEUN_BENCH_OUTPUT = 'D:\doleun-zip-bench-tmp\after.zip'
$env:DOLEUN_BENCH_RUNS = '3'
cargo test --release --manifest-path src-tauri/Cargo.toml --test extract_benchmark benchmark_create_folder -- --ignored --nocapture --test-threads=1

# 실제 폴더 풀기 (위에서 만든 ZIP 사용)
$env:DOLEUN_BENCH_ZIP = 'D:\doleun-zip-bench-tmp\after.zip'
$env:DOLEUN_BENCH_DEST = 'D:\doleun-zip-bench-tmp\extract'
$env:DOLEUN_BENCH_RUNS = '3'
cargo test --release --manifest-path src-tauri/Cargo.toml --test extract_benchmark benchmark_extract_folder -- --ignored --nocapture --test-threads=1

# 가장 큰 파일 하나만 압축하기 (원인 수치 재현, DOLEUN_BENCH_FOLDER에는 파일도 넣을 수 있다)
$env:DOLEUN_BENCH_FOLDER = 'D:\압축8초_풀기4초\PapakatsuPandemics_Data\sharedassets0.assets.resS'
$env:DOLEUN_BENCH_OUTPUT = 'D:\doleun-zip-bench-tmp\big-only.zip'
$env:DOLEUN_BENCH_RUNS = '2'
cargo test --release --manifest-path src-tauri/Cargo.toml --test extract_benchmark benchmark_create_folder -- --ignored --nocapture --test-threads=1
```
