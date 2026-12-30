# 이슈 트래커: GitHub

이 저장소의 이슈와 스펙은 GitHub Issues에 둔다. 모든 작업은 `gh` CLI로 한다.

## 관례

- **이슈 생성**: `gh issue create --title "..." --body-file <path>`
- **이슈 읽기**: `gh issue view <number> --json number,title,body,labels,comments`
- **이슈 목록**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` (`--label`, `--state` 필터를 적절히 사용)
- **본문·댓글 올리기**: 한글·백틱이 들어간 이슈 본문과 댓글은 전역 `AGENTS.md` §3 규칙대로 겹치지 않는 UTF-8 임시 파일에 써서 내용을 한 번 읽어 확인한 뒤 `--body-file <path>`로 전달한다. (`gh issue create --body-file`, `gh issue edit <number> --body-file`, `gh issue comment <number> --body-file`)
- **하위 이슈**: 스펙 이슈를 부모로 두고 티켓을 자식으로 연결한다. `gh issue create --parent <parent> ...` 또는 `gh issue edit <parent> --add-sub-issue <child>` (`gh` 2.94+). 지원하지 않는 `gh` 버전이면 티켓 본문 맨 위에 `Part of #<parent>`를 적는다.
- **라벨**: 새 티켓에는 `ready-for-agent` 라벨을 붙인다. `gh issue create --label ready-for-agent ...`, 이미 만든 이슈는 `gh issue edit <number> --add-label "..."` / `--remove-label "..."`.
- **선행 관계(`blocked_by`)**: 선행 결과가 실제로 꼭 필요할 때만 GitHub 기본 의존성으로 연결한다. `gh issue create --blocked-by <n>,<n> ...` 또는 `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+). 구버전이면 `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`를 쓰고, `<blocker-db-id>`는 blocker의 numeric database id다(`gh api repos/<owner>/<repo>/issues/<n> --jq .id`). 의존성 기능을 쓸 수 없으면 티켓 본문 맨 위에 `Blocked by: #<n>, #<n>`을 적는다. 서로 다른 파일·스킬을 고치는 독립 티켓은 `blocked_by` 없이 병렬로 둔다.
- **열린 선행 개수**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (0이면 시작 가능). `gh issue view <n> --json blockedBy`는 닫힌 선행도 포함하므로 `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`처럼 거른다.
- **댓글**: `gh issue comment <number> --body-file <path>`
- **닫기**: 설명을 `gh issue comment <number> --body-file <path>`로 먼저 남긴 뒤 `gh issue close <number>`. 이미 닫힌 이슈에는 `gh issue close --comment`를 쓰지 않는다. 댓글이 사라지고 종료 코드만 0으로 끝난다.
- **완료 기준 체크·이슈 닫기**: 전역 `AGENTS.md` §3 규칙을 따른다.

`git remote -v`에서 저장소를 추론한다. `gh`는 저장소 안에서 자동으로 처리한다. 이슈는 사용자 본인 저장소에만 등록하고, 포크에서는 첫 생성 전에 `gh repo view --json nameWithOwner`로 대상을 확인한다.

## Windows PowerShell 메모

- 이슈 본문·댓글은 UTF-8 임시 파일을 만든 뒤 `gh issue edit <number> --body-file <path>`, `gh issue comment <number> --body-file <path>`로 전달한다.
- `--jq`의 따옴표·파이프 인용이 깨지면 `cmd /c`나 UTF-8 파일·`node`로 `--json` 결과를 읽는다.
- 콘솔 한글 인코딩이 깨질 때는 화면 출력 대신 UTF-8 임시 파일이나 `node`로 `gh issue view <number> --json ...` 결과를 확인한다.

## 스킬 지침 대응

- "이슈 트래커에 게시" → GitHub 이슈 생성
- "관련 티켓 가져오기" → 위 **이슈 읽기**대로 읽기
