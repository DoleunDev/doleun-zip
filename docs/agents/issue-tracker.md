# 이슈 트래커: GitHub

이 저장소의 이슈와 스펙은 GitHub Issues에 둔다. 모든 작업은 `gh` CLI로 한다.

## 관례

- **이슈 생성**: `gh issue create --title "..." --body "..."` (여러 줄 본문은 heredoc 사용)
- **이슈 읽기**: `gh issue view <number> --json number,title,body,labels,comments`
- **이슈 목록**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` (`--label`, `--state` 필터 적절히 사용)
- **하위 이슈로 연결**: `gh issue create --parent <parent> ...` 또는 `gh issue edit <parent> --add-sub-issue <child>` (`gh` 2.94+). 구버전: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`. 하위 이슈가 없으면 본문 맨 위에 `Part of #<parent>`.
- **의존 관계(Blocking)**: GitHub 기본 의존성 기능 사용. `gh issue create --blocked-by <n>,<n> ...` 또는 `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+). 구버전: `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>` (database id 사용). 불가하면 본문 맨 위에 `Blocked by: #<n>, #<n>`. 모든 blocker가 닫히면 시작 가능.
- **열린 blocker 개수**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`
- **댓글**: `gh issue comment <number> --body "..."`
- **라벨 추가/제거**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **닫기**: 설명을 `gh issue comment`로 먼저 남긴 뒤 `gh issue close <number>`
- **완료 기준 체크**: 코드·자동 테스트로 확실히 검증된 기준만 UTF-8 임시 파일 + `--body-file`로 `[x]` 표시한다. 실제 화면 확인·설치·주관적 판단이 필요한 기준은 체크하지 않고, 이슈 닫기는 사용자 요청 시에만 한다.
- **Windows PowerShell**: 이슈 본문·댓글은 UTF-8 임시 파일을 만든 뒤 `gh issue edit <number> --body-file <path>`, `gh issue comment <number> --body-file <path>`로 전달한다.
- PowerShell에서 `--jq`의 따옴표·파이프 인용이 깨지면 `cmd /c`나 UTF-8 파일·`node`로 `--json` 결과를 읽는다.
- 콘솔 한글 인코딩이 깨질 때는 화면 출력 대신 UTF-8 임시 파일이나 `node`로 `gh issue view <number> --json ...` 결과를 확인한다.

`git remote -v`에서 저장소를 추론한다. `gh`는 저장소 안에서 자동으로 처리한다.

이슈는 사용자 본인 저장소에만 등록한다. 포크에서는 `gh repo view --json nameWithOwner`로 대상 저장소를 먼저 확인한다.

## 트리아지 대상 PR

**PR을 요청 창구로 사용: 아니오.** (`yes`로 바꾸면 `/triage`가 외부 PR도 이슈처럼 다룬다.)

## 스킬 지침 대응

- "이슈 트래커에 게시" → GitHub 이슈 생성
- "관련 티켓 가져오기" → 위 **이슈 읽기**대로 읽기

## 웨이파인딩 작업

- **지도(Map)**: `wayfinder:map` 라벨이 붙은 단일 이슈. 본문에 Notes / Decisions-so-far / Fog를 담는다.
- **하위 티켓**: 지도 이슈의 GitHub sub-issue. 라벨 `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). sub-issue 미지원 시 지도 본문의 작업 목록 + 본문 맨 위 `Part of #<map>`.
- **Frontier 조회**: `gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`
- **담당 지정**: `gh issue edit <n> --add-assignee @me`
- **해결**: `gh issue comment <n> --body "<answer>"`, `gh issue close <n>`, 지도 이슈 `## Decisions so far` 아래에 요약+링크 추가
