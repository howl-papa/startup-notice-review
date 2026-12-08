param(
  [Parameter(Mandatory = $true)][uri]$NoticeUrl,
  [string]$ApplicantContext = '',
  [string]$ReviewDate = ([TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::Now, 'Korea Standard Time').ToString('yyyy-MM-dd'))
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules'))) {
  throw '이 폴더에서 npm.cmd ci를 먼저 실행해 주세요.'
}

$node = (Get-Command node.exe -ErrorAction Stop).Source.Replace('\', '/')
$entry = (Join-Path $PSScriptRoot 'src/server.ts').Replace('\', '/')
$skill = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'skills/startup-notice-review/SKILL.md'))
$rules = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'skills/startup-notice-review/references/review-rules.md'))
if ($node.Contains("'") -or $entry.Contains("'")) { throw '실행 경로에 작은따옴표가 없는 폴더에서 다시 실행해 주세요.' }
$commandConfig = "mcp_servers.startup_notice.command='$node'"
$argsConfig = "mcp_servers.startup_notice.args=['$entry']"
$envConfig = "mcp_servers.startup_notice.env_vars=['KSTARTUP_API_KEY','BIZINFO_API_KEY']"

$prompt = @"
정부 창업지원사업 공고를 검토해 주세요. 아래에는 호스트가 이미 읽은 스킬 본문과 참고자료가 모두 들어 있습니다. 파일을 다시 읽지 말고 startup_notice의 get_notice를 먼저 호출하여 공고와 첨부를 근거로 답변해 주세요. 이미 공식 링크가 주어졌으므로 사업명 검색이나 웹 검색으로 범위를 넓히지 말고, 해당 공고의 MCP 결과로 검토해 주세요. 다른 정정이 확인되지 않았으면 그 범위를 밝혀 주세요. 조회 실패는 사용자에게 알려 주세요. 문의문은 초안만 작성합니다.

<skill>
$skill

$rules
</skill>

공고 URL: $NoticeUrl
한국 기준 검토일: $ReviewDate
<applicant_context>
$ApplicantContext
</applicant_context>

한국어로 응답해 주세요. 여섯 항목의 제목을 유지하고 공식 근거가 확인되지 않은 사항에는 필요한 확인을 표시해 주세요.
"@

$events = @($prompt | & codex.exe exec --skip-git-repo-check --ephemeral --json -s read-only -C $PSScriptRoot -c $commandConfig -c $argsConfig -c $envConfig -c 'mcp_servers.startup_notice.tool_timeout_sec=75' -)
$exitCode = $LASTEXITCODE
$items = @($events | ForEach-Object { try { $_ | ConvertFrom-Json -ErrorAction Stop } catch { } })
if ($exitCode -ne 0) {
  throw 'Codex에서 검토 요청을 완료하지 못했습니다.'
}
$noticeCall = $items | Where-Object { $_.type -eq 'item.completed' -and $_.item.type -eq 'mcp_tool_call' -and $_.item.server -eq 'startup_notice' -and $_.item.tool -eq 'get_notice' -and $_.item.status -eq 'completed' } | Select-Object -First 1
if (!$noticeCall) { throw 'Codex가 로컬 MCP의 get_notice 호출을 완료하지 못했습니다.' }
$answer = $items | Where-Object { $_.type -eq 'item.completed' -and $_.item.type -eq 'agent_message' } | Select-Object -Last 1
if (!$answer.item.text) { throw 'Codex가 검토 응답을 반환하지 않았습니다.' }
$answer.item.text
