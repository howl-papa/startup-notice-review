import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { getNotice } from './notices.ts';
import { searchInput, searchNotices } from './search.ts';
import { calculate, calculationInput } from './calculation.ts';

const result = (value: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});
const workflow = {
  skill: readFileSync(new URL('../skills/startup-notice-review/SKILL.md', import.meta.url), 'utf8'),
  reference: readFileSync(new URL('../skills/startup-notice-review/references/review-rules.md', import.meta.url), 'utf8'),
};
const server = new McpServer({ name: 'startup-notice-review', version: '0.1.0' }, {
  instructions: '사용자가 공식 창업지원사업 공고 URL만 보내면 get_notice로 먼저 조회하고 startup-notice-review 스킬을 적용하세요. 회사·대표자 정보가 없으면 자격은 확인 필요로 표시하고, 공개된 조건과 지원금·자부담, 기간, 서류, 평가를 정리한 뒤 기관에 물을 내용만 문의 초안으로 제공하세요. 링크로 확인한 공식 근거와 정정 확인 범위를 표시하세요. 스킬 파일에 접근하지 못하면 get_notice의 workflow에 포함된 동일한 번들 스킬과 참고자료를 사용하세요.',
});
const readOnly = { readOnlyHint: true, destructiveHint: false };

server.registerTool('get_notice', {
  description: '한국 정부 창업지원사업 공식 공고 한 건의 본문·정정 표시·첨부를 읽고 인용할 위치와 이 도구에 함께 배포된 검토 스킬을 반환합니다.',
  inputSchema: z.object({
    url: z.string().url().max(2048).optional(),
    notice_id: z.string().url().max(2048).optional(),
  }),
  annotations: readOnly,
}, async ({ url, notice_id }) => {
  if (Boolean(url) === Boolean(notice_id)) {
    return result({ status: 'unavailable', reason: 'url 또는 notice_id 중 하나를 제공하세요.' });
  }
  return result({ workflow, ...await getNotice(url ?? notice_id!) });
});

server.registerTool('search_notices', {
  description: '공식 API로 사업명 공고 후보를 조회하고 출처별 결과를 반환합니다. 기업 정보는 입력하지 마세요.',
  inputSchema: searchInput,
  annotations: readOnly,
}, async input => result(await searchNotices(input)));

server.registerTool('calculate_notice_values', {
  description: '공고에 명시된 기준일 또는 총사업비와 자부담율로 날짜·원 단위 금액을 계산합니다. 근거 조항이 필요합니다.',
  inputSchema: calculationInput,
  annotations: readOnly,
}, async input => result(calculate(input)));

await serveStdio(() => server);
