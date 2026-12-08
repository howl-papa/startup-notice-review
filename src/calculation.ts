import { z } from 'zod';

const plainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const evidence = z.array(z.string().min(1).max(250)).min(1).max(8);
const boundary = z.object({
  notice_id: z.string(), evidence, operation: z.literal('date_boundary'),
  date: plainDate, boundary: plainDate, relation: z.enum(['lt', 'lte', 'gt', 'gte', 'eq']),
});
const ratio = z.object({
  notice_id: z.string(), evidence, operation: z.literal('self_contribution'),
  total_project_krw: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  contribution_basis_points: z.number().int().min(0).max(10_000),
  rounding: z.enum(['floor', 'ceil', 'half_up']).optional(),
});
export const calculationInput = z.discriminatedUnion('operation', [boundary, ratio]);

function validDate(value: string): boolean {
  const time = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(time.valueOf()) && time.toISOString().slice(0, 10) === value;
}

export function calculate(input: z.infer<typeof calculationInput>) {
  const context = { notice_id: input.notice_id, evidence: input.evidence };
  if (input.operation === 'date_boundary') {
    if (!validDate(input.date) || !validDate(input.boundary)) return { ...context, status: 'unavailable', reason: '유효한 날짜가 필요합니다.' };
    const compare = input.date < input.boundary ? -1 : input.date > input.boundary ? 1 : 0;
    const matches = { lt: compare < 0, lte: compare <= 0, gt: compare > 0, gte: compare >= 0, eq: compare === 0 }[input.relation];
    return { ...context, status: 'calculated', date: input.date, boundary: input.boundary, relation: input.relation, matches };
  }
  const numerator = BigInt(input.total_project_krw) * BigInt(input.contribution_basis_points);
  const denominator = 10_000n;
  const remainder = numerator % denominator;
  const formula = input.total_project_krw + ' × ' + input.contribution_basis_points + ' ÷ 10,000';
  if (remainder && !input.rounding) {
    return { ...context, status: 'unavailable', formula, reason: '원 단위 정수 금액을 확정하려면 공식 반올림·절사 규칙이 필요합니다.' };
  }
  const increase = remainder > 0n && (input.rounding === 'ceil' || (input.rounding === 'half_up' && remainder >= 5000n));
  return {
    ...context, status: 'calculated', formula, unit: 'KRW',
    contribution_krw: Number(numerator / denominator + (increase ? 1n : 0n)),
    rounding: input.rounding ?? null,
  };
}
