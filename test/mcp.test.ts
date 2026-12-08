import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { calculate } from '../src/calculation.ts';

const server = fileURLToPath(new URL('../src/server.ts', import.meta.url));
const pilotUrl = 'https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=PBLN_000000000119019';

test('date and won calculations preserve source boundaries and rounding uncertainty', () => {
  const context = { notice_id: pilotUrl, evidence: ['test fixture boundary'] };
  assert.equal(calculate({ ...context, operation: 'date_boundary', date: '2026-01-22', boundary: '2026-01-22', relation: 'lte' }).status, 'calculated');
  assert.equal(calculate({ ...context, operation: 'date_boundary', date: '2026-02-30', boundary: '2026-01-22', relation: 'lte' }).status, 'unavailable');
  const money = calculate({ ...context, operation: 'self_contribution', total_project_krw: 100, contribution_basis_points: 2500 }); assert.ok('contribution_krw' in money); assert.equal(money.contribution_krw, 25);
  assert.equal(calculate({ ...context, operation: 'self_contribution', total_project_krw: 101, contribution_basis_points: 2500 }).status, 'unavailable');
});

test('MCP starts, negotiates stdio, lists three read-only tools and checks bad URLs', async () => {
  const client = new Client({ name: 'startup-notice-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [server], stderr: 'inherit' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['calculate_notice_values', 'get_notice', 'search_notices']);
    assert.ok(tools.every(tool => tool.annotations?.readOnlyHint));
    const outcome = await client.callTool({ name: 'get_notice', arguments: { url: 'https://example.com/' } });
    assert.match(JSON.stringify(outcome), /공식 HTTPS/);
    const arithmetic = await client.callTool({ name: 'calculate_notice_values', arguments: {
      notice_id: pilotUrl, evidence: ['test fixture'], operation: 'date_boundary',
      date: '2026-01-22', boundary: '2026-01-22', relation: 'lte',
    } });
    assert.match(JSON.stringify(arithmetic), /matches\\?":true/);
  } finally {
    await client.close();
  }
});

test('live public pilot reads the official correction and its PDF evidence', { skip: process.env.RUN_LIVE !== '1' }, async () => {
  const client = new Client({ name: 'startup-notice-live-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [server], stderr: 'inherit' });
  await client.connect(transport);
  try {
    const response = await client.callTool({ name: 'get_notice', arguments: { url: pilotUrl } }, { timeout: 60_000 });
    const content = 'content' in response ? response.content : undefined;
    const block = Array.isArray(content) ? content.find(item => item.type === 'text') : undefined;
    assert.ok(block && 'text' in block);
    const report = JSON.parse(block.text);
    assert.ok(report.status !== 'unavailable');
    assert.equal(report.notice_number, '2026-207');
    assert.match(report.workflow.skill, /name: startup-notice-review/);
    assert.match(report.workflow.reference, /문의 초안/);
    assert.equal(report.revision.supplied_notice_number, '2026-143');
    assert.equal(report.revision.status, 'later_revision_selected');
    assert.match(report.supplied_page_excerpt, /1357/);
    const pdf = report.documents.find((document: { format: string }) => document.format === 'pdf');
    assert.ok(pdf?.sections.length >= 10, JSON.stringify(report.attachment_inventory));
    const text = pdf.sections.map((section: { text: string }) => section.text).join(' ');
    assert.match(text, /사업자등록|사업자 등록/);
    assert.match(text, /3\s*\.\s*26\s*\./);
    assert.match(text, /0\.4\s*억원/);
    assert.match(text, /자기부담사업비 없음/);
    assert.doesNotMatch(block.text, /downloadToken/);
    console.log('Live:', report.notice_number, report.status,
      report.documents.map((document: { format: string; status: string; sections: unknown[] }) => [document.format, document.status, document.sections.length]));
  } finally {
    await client.close();
  }
});
