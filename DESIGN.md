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

#### 다크 (Linear 원문)
| 토큰 | 값 | 쓰는 곳 |
|---|---|---|
| `--bg` | `#010102` | 전체 배경(canvas) |
| `--surface` | `#0f1011` | 카드·입력창·패널(surface-1) |
| `--surface-2` | `#141516` | 다크 목록 행 hover 배경(surface-2) |
| `--surface-3` | `#18191a` | 표면 3단계(surface-3) |
| `--surface-4` | `#191a1b` | 표면 4단계(surface-4) |
| `--header` | `rgba(1, 1, 2, 0.72)` | 상단바 배경(전역 프로스티드 기준 유지, 기존 0.72 알파 유지) |
| `--ink` | `#f7f8f8` | 기본 글자 |
| `--muted` | `#d0d6e0` | 설명·보조 글자(Linear ink-muted) |
| `--subtle` | `#8a8f98` | 메타·캡션·아이콘(Linear ink-subtle) |
| `--accent` | `#5e6ad2` | 포인트(Linear primary) |
| `--accent-hover` | `#828fff` | primary hover |
| `--accent-pressed` | `#5e69d1` | primary pressed |
| `--danger` | `#f87171` | 오류 표시(기존 유지) |
| `--success` | `#4ade80` | 완료 표시(기존 유지) |
| `--line` | `#23252a` | 1px 구분선·테두리(Linear hairline) |
| `--line-strong` | `#34343a` | 강조 구분선(Linear hairline-strong) |

#### 라이트 (기존 유지)
| 토큰 | 값 | 쓰는 곳 |
|---|---|---|
| `--bg` | `#f6f6f7` | 전체 배경 |
| `--surface` | `#ffffff` | 카드·입력창·패널 |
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
- 다크 E2E 토큰 검증 기대값: `rgb(1, 1, 2)`, `rgb(247, 248, 248)`

### 2.2 타이포그래피
- 공통 1.3 표를 그대로 사용한다: 제목 22px/1.3/700, 섹션 15~16px/1.4/600, 본문 14px/1.55/400, 보조·캡션 12~13px/1.45/400, 코드·숫자 JetBrains Mono 13px/1.55/400
- 버튼 텍스트: 14px / 500 / 1.2
- Linear의 별도 표(Linear Display/Text/Mono)는 쓰지 않는다.

### 2.3 버튼
- 높이 **36px**, 둥글기 **8px**, padding **8px 14px**
- primary: `--accent` 배경 + 흰 글자 (다크 hover `#828fff`, pressed `#5e69d1`; 라이트 hover는 `color-mix` 12% 어둡게)
- secondary: `--surface` 배경 + 1px `var(--line)` 테두리, hover는 `--accent` 테두리
- 화면당 primary 강조 버튼 1개: 목록 화면은 `전체 풀기` primary, `이어서 보기` secondary
- 눌림: `transform: scale(0.98)` + primary pressed 색
- disabled: `opacity: 0.55`, `cursor: default`

### 2.4 레이아웃·목록 밀도
- 상단바 56px, sticky, `backdrop-filter: blur(16px)`
- 패널: 1px `var(--line)`, 안쪽 여백 24px, 둥글기 12px
- 목록 한 줄: **28px** (`min-height: 28px`, 세로 padding 3px, 14px × 1.55 = 21.7px 기준)
- `entry-list` padding **4px**
- `entry-item` 왼쪽 padding **4px**
- `entry-row` 좌우 padding **8px**, 아이콘-글자 간격 **8px**
- 체크박스 **16px** 유지
- 아이콘 **16px**, 24×24 테두리 박스 제거; 파일 아이콘 `--muted`, 폴더 아이콘 `--accent`
- 드래그앤드롭 중 시각 강조는 추가하지 않는다

### 2.5 아이콘
- `lucide-react` 사용, `strokeWidth={1.5}`, 크기 16px
- 기존 텍스트 기호 교체: 파일 `File`, 폴더 `Folder`, 뷰어 이전/다음 `ChevronLeft`/`ChevronRight`, 경로 구분 `ChevronRight`
- 추가 아이콘+글자: 테마 `Sun`/`Moon`, 설정 `Settings`, 폴더 열기 `FolderOpen`
- 아이콘은 `aria-hidden`, 기존 버튼 접근성 이름 유지; 나머지 버튼은 텍스트만 유지

### 2.6 모션
- 원칙: 300ms 미만 ease-out, transform/opacity만 사용, 키보드 반복 이동(뷰어 좌우)과 세로 스크롤 추적에는 모션 없음, `prefers-reduced-motion: reduce` 존중
- 공통 **150ms ease-out**
- 버튼 눌림: `transform: scale(0.98)`
- 대화상자·패널·뷰어 열림: `opacity` + `translateY(4px)` + `scale(0.98)`; 닫힘은 즉시
- 선택(`aria-pressed`) 버튼: `::after` 레이어 `opacity` 150ms ease-out
- 진행 막대: `transform: scaleX(...)` **120ms ease-out**
- 패키지 없이 순수 CSS

### 2.7 상태 표시
- hover: secondary는 `--accent` 테두리, primary는 다크 `#828fff` / 라이트 `color-mix` 12% 어둡게
- focus-visible: 모든 버튼·입력·목록 행에 `2px solid var(--accent)`, `outline-offset: 1px`
- disabled: `opacity: 0.55`, `cursor: default`
- 빈 화면: "이 폴더는 비어 있습니다." 문구 + 16px `FolderOpen` 아이콘
- 로딩/진행: "불러오는 중…"/"준비 중…" 텍스트와 8px 진행 막대 유지, 스피너 추가 없음

### 2.8 doleun-zip 마무리 체크리스트
- [ ] 다크 Linear 토큰과 라이트 기존 토큰이 위 표와 일치하고, 다크 상단바는 `rgba(1, 1, 2, 0.72)` + blur 16px다.
- [ ] 라이트 `--subtle: var(--muted)`와 primary hover `color-mix` 12%가 적용됐다.
- [ ] 버튼 높이 36px·둥글기 8px·padding 8px 14px·눌림 `scale(0.98)`과 화면당 primary 1개 규칙을 지켰다.
- [ ] 목록 행 28px와 가로 수치(padding 4px/4px/8px, 간격 8px, 아이콘 16px 박스 없음)를 지켰다.
- [ ] 타이포그래피는 공통 1.3 표를 유지하고 버튼 텍스트만 14px/500/1.2다.
- [ ] Lucide 16px·1.5px 선 아이콘을 확정된 자리에만 쓰고 나머지 버튼은 텍스트만 유지했다.
- [ ] 모션은 150ms ease-out, 진행 막대 `scaleX` 120ms, 선택 `::after` opacity 150ms이며 reduced-motion에서 꺼진다.
- [ ] hover·focus-visible·disabled·빈 화면·로딩 상태를 확정값대로 적용했다.
- [ ] `e2e/open-archive.spec.ts`(156-157, 171)와 `e2e/settings.spec.ts`(47-48)의 다크 색 기대값만 새 토큰(`rgb(1, 1, 2)`, `rgb(247, 248, 248)`)으로 바뀌었고 나머지 테스트는 그대로다.
- [ ] `npm run check`가 통과했다.
