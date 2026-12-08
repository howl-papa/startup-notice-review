# 정부 창업지원사업 공고 검토

한 건의 공식 공고를 대상으로 신청 자격·제외 판단부터 담당기관 문의 초안까지 검토합니다. 스킬은 `skills/startup-notice-review/`에 있고, 로컬 MCP는 표준 입출력을 사용합니다.

## Windows에서 공고 한 건 검토

이 폴더에서 Node.js 24와 로그인된 Codex CLI를 사용합니다.

```powershell
npm.cmd ci
.\Invoke-NoticeReview.ps1 -NoticeUrl 'https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=PBLN_000000000119019'
```

회사 정보를 알고 있다면 `-ApplicantContext '공고 기준일의 창업 여부와 확인할 조건'`을 추가합니다. 생략하면 에이전트가 부족한 사실을 확인 항목으로 알려줍니다. 실행 스크립트는 해당 실행에만 MCP를 연결하고 스킬 지침을 읽어 전달합니다. 회사 정보는 공고 검색 API로 보내지 않습니다.

## 데스크톱 Codex 자동 연결

1. 프로젝트 폴더에서 `npm.cmd ci`를 실행합니다.
2. 개인 Codex 스킬 폴더 `%USERPROFILE%\.agents\skills\startup-notice-review`에 이 프로젝트의 `skills\startup-notice-review` 폴더를 연결하거나 복사합니다.
3. PowerShell에서 로컬 MCP를 등록합니다.

```powershell
$entry = (Resolve-Path -LiteralPath '.\src\server.ts').Path
codex mcp add startup_notice -- (Get-Command node.exe).Source $entry
```

Codex에 설정 새로고침 안내가 나타나면 적용하고 새 채팅에 공식 공고 링크만 입력합니다. 신청자 정보가 없으면 자격은 확인 필요로 표시하고, 공개된 검토 항목과 기관 문의 초안을 정리합니다. 데스크톱 설정과 API 키는 이 저장소에 포함되지 않습니다.

## 도구와 확인 범위

- `get_notice`는 공식 상세 페이지와 연결된 PDF·HWP·HWPX를 읽습니다. 공고번호와 제목이 일치하는 중기부 공개 목록에서 후속 정정을 확인하고, 찾은 정정과 입력한 원문을 구분해 제공합니다. 이미지 전용 페이지, 판독하지 못한 첨부, 확인되지 않은 추가 정정은 상태에 표시합니다.
- `calculate_notice_values`는 확인된 날짜·자부담 비율에 대한 계산을 제공합니다.
- `search_notices`에는 선택적으로 `KSTARTUP_API_KEY`와 `BIZINFO_API_KEY`를 로컬 환경변수로 제공합니다. 링크 검토에는 검색 키가 필요하지 않습니다. 두 API의 인증된 실호출 및 구형 HWP와 스캔 OCR 검수는 별도로 진행해야 합니다.

```powershell
npm.cmd run typecheck
$env:RUN_LIVE = '1'
npm.cmd test
```
