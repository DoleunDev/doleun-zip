# DESIGN.md — 기본 디자인 기준표

> 이 문서는 두 부분으로 나뉜다.
> - **1. 공통 규칙**: 모든 웹·앱에 적용할 기본값. `opencode-config/template/DESIGN.md`로 올릴 수 있는 공통 부분이다.
> - **2. doleun-zip 전용**: Doleun_Zip에서 실제로 쓰는 확정값. 공통 규칙과 다르면 이 절의 값이 우선한다.

## 1. 공통 규칙

### 1.1 분위기
- 차분하고 여백이 넉넉한 미니멀 워크스페이스 스타일.
- 과한 그라데이션, 굵은 테두리, 진한 그림자는 쓰지 않는다.
- 구분은 1px 반투명 선(`var(--line)`)과 여백으로 한다.

### 1.2 테마 (라이트·다크 둘 다 필수)
- 라이트/다크 모드를 **둘 다 반드시 지원**한다.
- `<html data-theme="light">` 또는 `<html data-theme="dark">`로 전환한다.
- 저장된 선택이 없으면 `prefers-color-scheme`를 따라간다.
- 화면에 수동 전환 버튼(라이트/다크)을 두고, 선택값을 저장해 다음 방문에도 유지한다.
- 첫 화면이 깜빡이지 않게, 화면을 그리기 전에 저장값을 먼저 적용한다.

#### 공통 다크 토큰
| 토큰 | 값 | 쓰는 곳 |
|---|---|---|
| `--bg` | `#0f0f11` | 전체 배경 |
| `--sidebar` | `#141417` | 사이드바 배경 |
| `--surface` | `#1b1b1f` | 카드·입력창·떠 있는 패널 |
| `--header` | `rgba(15, 15, 17, 0.72)` | 상단바 배경 |
| `--ink` | `#f4f4f5` | 기본 글자 |
| `--muted` | `#a1a1aa` | 보조 글자·설명 |
| `--accent` | `#60a5fa` | 포인트(버튼·링크·선택 상태) |
| `--danger` | `#f87171` | 삭제·오류 표시 |
| `--success` | `#4ade80` | 완료 표시 |
| `--line` | `rgba(255, 255, 255, 0.10)` | 1px 구분선·테두리 |

#### 공통 라이트 토큰
| 토큰 | 값 | 쓰는 곳 |
|---|---|---|
| `--bg` | `#f6f6f7` | 전체 배경 |
| `--sidebar` | `#efeff1` | 사이드바 배경 |
| `--surface` | `#ffffff` | 카드·입력창·떠 있는 패널 |
| `--header` | `rgba(246, 246, 247, 0.76)` | 상단바 배경 |
| `--ink` | `#18181b` | 기본 글자 |
| `--muted` | `#52525b` | 보조 글자·설명 |
| `--accent` | `#2563eb` | 포인트(버튼·링크·선택 상태) |
| `--danger` | `#dc2626` | 삭제·오류 표시 |
| `--success` | `#16a34a` | 완료 표시 |
| `--line` | `rgba(24, 24, 27, 0.10)` | 1px 구분선·테두리 |

#### 포인트 컬러 규칙
- 기본 `--accent`는 위 값(다크 `#60a5fa`, 라이트 `#2563eb`)을 쓴다.
- 앱 고유 색이 있을 때만 그 앱의 `--accent` 값 1개만 바꾼다.
- 기본은 `--accent` 1개만 쓰고, 삭제·오류 표시에는 `--danger`, 완료 표시에는 `--success`만 사용한다.
- 그 외 색을 더 늘리지 않는다. 나머지 상태 표현은 `--ink`, `--muted`와 여백·굵기로 해결한다.

#### 공통 토큰 예시
```css
:root,
:root[data-theme="light"] {
  --bg: #f6f6f7;
  --sidebar: #efeff1;
  --surface: #ffffff;
  --header: rgba(246, 246, 247, 0.76);
  --ink: #18181b;
  --muted: #52525b;
  --accent: #2563eb;
  --danger: #dc2626;
  --success: #16a34a;
  --line: rgba(24, 24, 27, 0.10);
  --radius-card: 18px;
  --radius-input: 13px;
  --radius-menu: 10px;
  --radius-pill: 9999px;
  --sidebar-w: 240px;
  --topbar-h: 56px;
}

:root[data-theme="dark"] {
  --bg: #0f0f11;
  --sidebar: #141417;
  --surface: #1b1b1f;
  --header: rgba(15, 15, 17, 0.72);
  --ink: #f4f4f5;
  --muted: #a1a1aa;
  --accent: #60a5fa;
  --danger: #f87171;
  --success: #4ade80;
  --line: rgba(255, 255, 255, 0.10);
}
```

### 1.3 글꼴
- 본문: **Pretendard** (없으면 시스템 고딕으로 대체)
- 코드·숫자: **JetBrains Mono** (숫자는 자리 맞춤 `font-variant-numeric: tabular-nums` 권장)

| 용도 | 글꼴 | 굵기 | 크기 | 줄 간격 |
|---|---|---|---|---|
| 페이지 제목 | Pretendard | Bold(700) | 22px | 1.3 |
| 섹션 제목 | Pretendard | SemiBold(600) | 15~16px | 1.4 |
| 본문 | Pretendard | Regular(400) | 14px | 1.55 |
| 보조·캡션 | Pretendard | Regular(400) | 12~13px | 1.45 |
| 코드·숫자 | JetBrains Mono | Regular(400) | 13px | 1.55 |

### 1.4 레이아웃
- **사이드바 (데스크톱)**: 메뉴·화면이 2개 이상일 때만 사용한다. 너비 `240px`, 오른쪽에 1px 반투명 구분선(`var(--line)`).
  - 메뉴 항목 높이 38~42px, 둥글기 `10px`.
- **단일 화면 앱**: 사이드바를 빼고 상단바 + 가운데 정렬 본문으로 구성한다.
- **모바일 (`<=768px`)**: 사이드바가 있는 화면은 화면에 고정하지 않고 햄버거 버튼으로 여는 드로어로 바꾼다.
- **상단바**: `position: sticky; top: 0;` 높이 `56px`.
  - 배경 `var(--header)` + `backdrop-filter: blur(16px)`(접두어 `-webkit-backdrop-filter` 포함).
  - 스크롤 내용이 은은하게 비치는 프로스티드 글래스 효과. 아래에 1px `var(--line)` 구분선.
- 메인 영역은 여백을 넉넉히 두고, 최대 너비를 정해 가운데 정렬한다.

### 1.5 여백·간격
| 이름 | 값 | 쓰는 곳 |
|---|---|---|
| 기본 단위 | 4px | 모든 간격의 기준 |
| 작은 간격 | 8px | 아이콘과 글자, 촘촘한 항목 |
| 보통 간격 | 12~16px | 카드 안쪽, 메뉴 항목 좌우 |
| 큰 간격 | 24~32px | 섹션 사이, 카드 사이 |
| 화면 좌우 여백 | 16px(모바일) / 24~32px(데스크톱) | 메인 영역 |
| 섹션 간격 | 32px | 페이지 안 큰 구획 |
| 카드 안쪽 여백 | 20~24px | 카드·패널 |

### 1.6 둥글기
| 대상 | 둥글기 |
|---|---|
| 큰 카드·패널 | 16~20px |
| 입력창·작은 카드 | 12~14px |
| 사이드바 메뉴 | 10px |
| 버튼·탭·검색창 | 9999px (알약 모양) |

### 1.7 테두리·그림자
- 굵은 그림자 대신 `1px solid var(--line)` 반투명 구분선을 쓴다.
- 카드·입력창은 `var(--surface)` 배경 + 1px `var(--line)` 테두리로 구분한다.
- 그림자가 꼭 필요한 떠 있는 패널(드로어·팝오버)만 아주 옅게 쓴다.
- 두꺼운 테두리, 과한 그라데이션, 강한 색 그림자는 금지한다.

### 1.8 공통 마무리 체크리스트
- [ ] 라이트·다크 모두에서 글자와 배경 명도 대비가 4.5:1 이상이다. (`--ink`, `--muted` 모두 확인)
- [ ] `data-theme="light|dark"` 전환, `prefers-color-scheme` 연동, 수동 전환 버튼, 선택값 저장이 모두 동작한다.
- [ ] 상단바가 sticky 높이 56px에 반투명 배경 + `backdrop-filter: blur(16px)`로 스크롤 내용이 은은하게 비친다.
- [ ] 사이드바는 메뉴·화면이 2개 이상일 때만 썼고, 단일 화면 앱은 상단바 + 가운데 정렬 본문으로 구성했다. (사이드바가 있으면 모바일 `<=768px`에서 햄버거 드로어로 바뀐다.)
- [ ] 모바일 390px 폭에서 가로 스크롤이 생기지 않는다.
- [ ] 글꼴(Pretendard, JetBrains Mono), 둥글기, 1px `var(--line)` 테두리 기준을 지켰다.
- [ ] 포인트 색은 기본 `--accent` 1개만 쓰거나 앱 고유 색으로 딱 1개만 교체했고, `--danger`·`--success`는 삭제·오류/완료 표시에만 썼다.

## 2. doleun-zip 전용 확정값

UI 마감 티켓(T16)에서 확정한 값이다. 공통 규칙과 다른 부분은 여기 값이 우선한다.

### 2.1 색·테마 토큰

#### 다크 (Linear 원문 + 캔버스 `#08090a`)
| 토큰 | 값 | 쓰는 곳 |
|---|---|---|
| `--bg` | `#08090a` | 전체 배경(canvas) |
| `--surface` | `#0f1011` | 타이틀바·카드·입력창·패널(surface-1) |
| `--surface-2` | `#141516` | 목록 행·타이틀바 메뉴 hover(surface-2) |
| `--surface-3` | `#18191a` | 표면 3단계(surface-3) |
| `--surface-4` | `#191a1b` | 표면 4단계(surface-4) |
| `--header` | `rgba(8, 9, 10, 0.72)` | 상단바 배경(프로스티드 기준, 캔버스 0.72 알파) |
| `--ink` | `#f7f8f8` | 기본 글자 |
| `--muted` | `#d0d6e0` | 설명·보조 글자(Linear ink-muted) |
| `--subtle` | `#8a8f98` | 메타·캡션·아이콘(Linear ink-subtle) |
| `--accent` | `#5e6ad2` | 포인트(Linear primary) |
| `--accent-hover` | `#828fff` | primary hover |
| `--accent-pressed` | `#5e69d1` | primary pressed |
| `--danger` | `#f87171` | 오류 표시(기존 유지) |
| `--success` | `#4ade80` | 완료 표시(기존 유지) |
| `--line` | `#23252a` | 1px 구분선·테두리(Linear hairline) |
| `--line-strong` | `#34343a` | 강조 구분선·창 닫기 hover(Linear hairline-strong) |

#### 라이트 (기존 유지)
| 토큰 | 값 | 쓰는 곳 |
|---|---|---|
| `--bg` | `#f6f6f7` | 전체 배경 |
| `--surface` | `#ffffff` | 타이틀바·카드·입력창·패널 |
| `--header` | `rgba(246, 246, 247, 0.76)` | 상단바 배경 |
| `--ink` | `#18181b` | 기본 글자 |
| `--muted` | `#52525b` | 보조 글자·설명 |
| `--subtle` | `var(--muted)` | 메타·캡션(새 색 없음) |
| `--accent` | `#2563eb` | 포인트 |
| `--danger` | `#dc2626` | 오류 표시 |
| `--success` | `#16a34a` | 완료 표시 |
| `--line` | `rgba(24, 24, 27, 0.10)` | 1px 구분선·테두리 |

- 라이트 primary hover: `color-mix(in srgb, var(--accent) 88%, #000)` (12% 어둡게)
- 선택 상태: `--accent` 테두리 + 글자
- 경고: 새 색을 만들지 않고 neutral 또는 `--danger` 재사용
- 다크 E2E 토큰 검증 기대값: `rgb(8, 9, 10)`, `rgb(247, 248, 248)`

### 2.2 타이포그래피 (컴팩트)
- 화면·카드 제목: `16px / 1.3 / 600`
- 본문: `13px / 1.45 / 400`
- 보조·캡션: `11.5~12.5px / 1.45 / 400`
- 버튼: `12.5px / 1.2 / 500`
- 코드·숫자: JetBrains Mono `12px / 1.45 / 400` (`font-variant-numeric: tabular-nums`)
- 한글 Pretendard, 코드·숫자 JetBrains Mono 유지. Linear의 별도 타이포 표는 쓰지 않는다.

### 2.3 창 크롬: 커스텀 타이틀바
- OS 기본 제목 표시줄을 끈다(`decorations: false`).
- 필요한 창 권한: `core:window:allow-close`, `core:window:allow-minimize`, `core:window:allow-toggle-maximize`, `core:window:allow-start-dragging`
- 높이 **40px**, 3칸 grid `1fr auto 1fr`
  - 왼쪽: ☰(`Menu` 아이콘, 28×28) + `Doleun_Zip` (13px/600)
  - 정중앙: 파일명 1회만 표시 (없으면 빈칸), `max-width: min(360px, 38vw)`, 말줄임
  - 오른쪽: 최소화(`Minus`)·최대화(`Square`)·닫기(`X`) 버튼, 각 폭 36px·높이 40px, 아이콘 14px
- 빈 영역(버튼·메뉴 제외)은 왼쪽 버튼 드래그로 창 이동, 더블클릭으로 최대화 토글
- ☰ 메뉴: `다른 파일 열기`(아카이브를 연 경우), `설정`만 둔다. 테마 전환은 설정 화면의 `시스템 따라가기 / 라이트 / 다크` 항목으로만 한다. 바깥 클릭 또는 Escape로 닫힘
- 뷰어에는 상단바·`목록으로` 버튼·보기 버튼을 두지 않는다. 뷰어 설정은 타이틀바 ☰ 메뉴의 `설정` > `뷰어` 탭에서 바꾼다

### 2.4 버튼
- 높이 **30px**, 둥글기 **6px**, padding **5px 10px**, 글자 `12.5px / 500 / 1.2`
- primary: `--accent` 배경 + 흰 글자 (다크 hover `#828fff`, pressed `#5e69d1`; 라이트 hover는 `color-mix` 12% 어둡게)
- secondary: `--surface` 배경 + 1px `var(--line)` 테두리, hover는 `--accent` 테두리
- 화면당 primary 강조 버튼 1개: 목록 화면은 `전체 풀기` primary, `이어서 보기` secondary
- 눌림: `transform: scale(0.98)` + primary pressed 색
- disabled: `opacity: 0.55`, `cursor: default`

### 2.5 레이아웃·목록 밀도
- `.app`은 `height: 100vh` 세로 flex, 본문 `.main`은 창 폭 전체(`max-width` 없음), padding **12px**, 세로 스크롤. 아카이브 목록 화면(`.main.archive-main`)만 위쪽 padding **0**로 두어 타이틀바 선 아래 간격을 맞춘다
- 카드·대화상자 안쪽 여백 **12~16px**
- 파일명은 타이틀바 정중앙에만 1회 표시하고 콘텐츠 헤딩은 제거. 경로 `⌂ › 하위 폴더`는 하위 폴더에 들어갔을 때만 표시하고 최상위(루트)에서는 숨긴다. 홈 버튼이 루트 이동
- 경로 글자·높이: 글자 `12.5px / 500`, 버튼 높이 **30px**, 홈 아이콘 **16px**로 우측 버튼과 균형을 맞춘다
- 아카이브 액션바: `min-height: 38px`, `padding: 0 12px`, `align-items: center`로 위·아래 간격을 대칭(각 4px)으로 둔다. 목록 머리글 구분선은 `.entry-header`의 `border-top`이 맡는다
- 액션바 기본 구성: 왼쪽 경로(하위 폴더일 때), 오른쪽 `이어서 보기`·`전체 풀기`. `이어서 보기`는 이미지 항목이 있을 때만 표시하고 accent hover 테두리 없는 중립 버튼 톤으로 둔다
- 항목을 1개 이상 체크하면 `선택 항목 풀기`·`다른 폴더에 풀기`가 `이어서 보기` 왼쪽에 나타난다. 숨김 상태에서도 자리를 유지(`display: none` 금지)하고 `opacity`·`visibility` **150ms ease-out**으로 전환해 오른쪽 버튼이 밀리지 않게 한다. 별도 `풀기 ▾` 드롭다운은 두지 않는다
- 좁은 폭(≤560px)에서는 액션바 버튼 padding `5px 6px`, 글자 `11px`, 간격 `4px`로 줄여 한 줄과 무넘침을 유지한다
- 폴더 이동 시 선택 상태를 초기화해 현재 목록의 체크 상태와 상태바 선택 수가 일치하게 한다
- 목록은 가운데 박스 없이 창 폭 전체를 채운다. 한 줄 **24px**, 항목 왼쪽 padding **12px**, 행 오른쪽 padding **12px**, 아이콘-글자 간격 **8px**, 체크박스·아이콘 **14px**
- 열 머리글은 `이름 | 크기 | 종류` 1줄(24px), 바탕 `--surface`, 위·아래 1px `var(--line)`. 열 폭은 `minmax(0,1fr) 84px 108px`, `종류` 열은 왼쪽 padding **12px**로 `크기`와 간격을 더 벌린다(모바일은 `minmax(0,1fr) 68px 88px`)
- 파일 종류 표시: 폴더 `폴더`, 이미지 `이미지`, 그 외 `파일`
- 체크박스는 `appearance: none` 커스텀 스타일로 테두리 `var(--line-strong)`, 선택 시 배경·테두리 `var(--accent)`, 체크 표시 `#ffffff`
- 목록 행 hover: 다크 `--surface-2`, 라이트 `--bg`. 다크 폴더 아이콘은 `--accent-hover`로 밝기를 올린다. 드래그앤드롭 중 시각 강조는 추가하지 않음
- 상태바: 아카이브 목록 화면 맨 아래 **26px**, 왼쪽 `n개 항목 · n개 선택됨`, 오른쪽 `총 <현재 폴더 재귀 합산 용량>` + 선택 시 ` · 선택 <선택 항목 재귀 합산 용량>`
- 패널·카드 둥글기 `12px`, 버튼·타이틀바 메뉴 항목 둥글기 `6px`
- 뷰어 스테이지·스크롤 padding **8px**, 이전/다음 버튼 높이 30px·최소 폭 36px
- 뷰어 하단 상태 표시줄은 항상 보이는 한 줄(약 30px)이고 가운데에 `폴더경로 · 페이지수 · 파일명` 순서로 표시한다. 루트 이미지는 `루트`로 표시하고 마우스 툴팁·추가 정보를 두지 않는다. 좁은 폭에서는 폴더경로와 페이지수를 유지하고 파일명을 먼저 줄임표로 줄인다

### 2.6 아이콘
- `lucide-react` 사용, `strokeWidth={1.5}`, 크기 **14px**
- 기존 텍스트 기호 교체: 파일 `File`, 폴더 `Folder`, 뷰어 이전/다음 `ChevronLeft`/`ChevronRight`, 경로 구분 `ChevronRight`
- 추가 아이콘: 테마 `Sun`/`Moon`, 설정 `Settings`, 폴더 열기 `FolderOpen`, 경로 루트 `Home`
- 창 크롬 아이콘: `Menu`, `Minus`, `Square`, `X`
- 아이콘은 `aria-hidden`, 기존 버튼 접근성 이름 유지; 나머지 버튼은 텍스트만 유지

### 2.7 모션
- 원칙: 300ms 미만 ease-out, transform/opacity만 사용, 키보드 반복 이동(뷰어 좌우)과 세로 스크롤 추적에는 모션 없음, `prefers-reduced-motion: reduce` 존중
- 공통 **150ms ease-out**
- 버튼 눌림: `transform: scale(0.98)`
- 대화상자·패널·뷰어 열림: `opacity` + `translateY(4px)` + `scale(0.98)`; 닫힘은 즉시
- 선택(`aria-pressed`) 버튼: `::after` 레이어 `opacity` 150ms ease-out
- 진행 막대: `transform: scaleX(...)` **120ms ease-out**
- 진행 창은 OS 제목 표시줄이 있는 400×180 크기(항상 위, 크기 조절 불가)로 두고 안쪽은 카드 여백 8px 12px·제목 16px·4px 간격으로 압축해 진행 정보 줄까지 스크롤 없이 표시한다
- 진행 창이 1개면 작업 영역 가운데에 두고, 여러 개면 작업 영역 안에서 서로 겹치지 않게 타일식으로 배열한다. 화면에 다 들어가지 않으면 남는 창은 기존 칸 위에 24px씩 계단식으로 어긋나게 둔다
- 패키지 없이 순수 CSS

### 2.8 상태 표시
- hover: secondary는 `--accent` 테두리, primary는 다크 `#828fff` / 라이트 `color-mix` 12% 어둡게; 타이틀바 메뉴·창 버튼은 `--surface-2`(라이트는 `--bg`), 닫기 버튼은 `--line-strong`
- focus-visible: 모든 버튼·입력·목록 행에 `2px solid var(--accent)`, `outline-offset: 1px`
- disabled: `opacity: 0.55`, `cursor: default`
- 빈 화면: "이 폴더는 비어 있습니다." 문구 + 14px `FolderOpen` 아이콘
- 로딩/진행: "불러오는 중…"/"준비 중…" 텍스트와 8px 진행 막대 유지, 스피너 추가 없음
- 진행 카드·진행 창: 용량 기준 진행률(`% · 처리 용량 / 전체 용량`), 진행 시간(`진행 시간 mm:ss`, 1시간 이상 `h:mm:ss`), 남은 시간(`남은 시간 계산 중…` 또는 `남은 시간 약 N초/분/시간 남음`), 처리 속도(`처리 속도 X/초`)를 같은 형식으로 진행 막대 아래에 표시한다. 남은 시간을 계산할 근거가 없으면 남은 시간 표시를 뺀다

### 2.9 doleun-zip 마무리 체크리스트
- [ ] 다크 캔버스가 `#08090a`이고 나머지 Linear 다크 토큰·라이트 토큰이 위 표와 일치한다.
- [ ] 커스텀 타이틀바가 40px·`1fr auto 1fr` grid이고 파일명이 창 정중앙에 1회 표시되며, ☰·앱 이름·최소화·최대화·닫기 버튼과 창 드래그·더블클릭 최대화가 동작한다.
- [ ] `decorations: false`와 창 권한 4종(`close`, `minimize`, `toggle-maximize`, `start-dragging`)이 설정되어 있다.
- [ ] ☰ 메뉴에 다른 파일 열기·설정만 들어가고, 바깥 클릭·Escape로 닫힌다. 테마는 설정 화면에서만 바꾼다.
- [ ] 뷰어에 상단바·목록으로 버튼·보기 버튼이 없고, 하단 상태 표시줄에 폴더경로·페이지수·파일명이 가운데 한 줄로 표시된다(루트는 `루트`, 좁은 폭은 파일명부터 줄임).
- [ ] 버튼 높이 30px·둥글기 6px·padding 5px 10px·눌림 `scale(0.98)`과 화면당 primary 1개 규칙을 지켰다.
- [ ] 액션바는 기본 `이어서 보기`·`전체 풀기`만 보이고, 선택 시 `선택 항목 풀기`·`다른 폴더에 풀기`가 자리 유지 + opacity/visibility 150ms로 나타나며 우측 버튼이 밀리지 않는다.
- [ ] 경로는 하위 폴더에서만 보이고 30px 높이·12.5px/500·16px 아이콘으로 우측 버튼과 균형이 맞으며, 아카이브 화면 위·아래 간격이 4px로 대칭이다.
- [ ] 목록 행 24px, `이름 | 크기 | 종류` 머리글, 크기·종류 열 간격, 커스텀 accent 체크박스, 다크 폴더 아이콘 `--accent-hover`가 적용됐다.
- [ ] 폴더 이동 시 선택이 초기화되고, 상태바에 현재 폴더 재귀 총 용량과 선택 항목 합산 용량이 정확히 표시된다.
- [ ] 타이포그래피는 2.2 컴팩트 표를 지키고 아이콘은 14px·1.5px 선을 유지한다.
- [ ] 모션은 150ms ease-out, 진행 막대 `scaleX` 120ms, 선택 `::after` opacity 150ms이며 reduced-motion에서 꺼진다.
- [ ] `e2e/open-archive.spec.ts`·`e2e/settings.spec.ts`의 다크 배경 기대값이 `rgb(8, 9, 10)`이고, `e2e/window-chrome.spec.ts`의 타이틀바·메뉴·선택 액션·상태바 테스트가 통과한다.
- [ ] `npm run check`가 통과했다.
