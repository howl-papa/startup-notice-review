import { z } from 'zod';
import { download, officialUrl, publicLink } from './http.ts';

type Row = Record<string, unknown>;
type Provider = 'kstartup' | 'bizinfo';
type Candidate = { notice_id: string; title: string; agency: string | null; published: string | null; official_url: string; recruitment_status: string | null };
type SourceResult = { source: Provider; status: 'ok' | 'partial' | 'unavailable'; page: number; fetched_at: string; reason?: string; candidates: Candidate[]; has_next: boolean };

export const searchInput = z.object({
  query: z.string().trim().min(1).max(150),
  year: z.number().int().min(2000).max(2100).optional(),
  page_token: z.string().regex(/^[1-9]\d{0,2}$/).optional(),
});

const value = (row: Row, ...keys: string[]): string | null => {
  for (const key of keys) {
    const candidate = row[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
};

function toCandidate(row: Row, source: Provider): Candidate | undefined {
  const title = value(row, 'biz_pbanc_nm', 'pblancNm', 'title');
  const id = value(row, 'pblancId', 'seq');
  const fallback = source === 'bizinfo' && id && /^PBLN_\d+$/.test(id)
    ? 'https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=' + id : null;
  const rawLink = value(row, 'detl_pg_url', 'biz_pbanc_url', 'pblancUrl', 'link') ?? fallback;
  if (!title || !rawLink) return;
  const base = source === 'bizinfo' ? 'https://www.bizinfo.go.kr/' : 'https://www.k-startup.go.kr/';
  let link: string;
  try { link = publicLink(officialUrl(rawLink, base)); } catch { return; }
  return {
    title, official_url: link, notice_id: link,
    agency: value(row, 'supt_biz_prch_dcd_nm', 'excInsttNm', 'jrsdInsttNm', 'author'),
    published: value(row, 'rcrt_prgs_yn_date', 'creat_dt', 'regDate', 'pubDate'),
    recruitment_status: value(row, 'rcrt_prgs_yn'),
  };
}

async function searchSource(source: Provider, input: z.infer<typeof searchInput>, page: number): Promise<SourceResult> {
  const result: SourceResult = { source, status: 'unavailable', page, fetched_at: new Date().toISOString(), candidates: [], has_next: false };
  const key = process.env[source === 'kstartup' ? 'KSTARTUP_API_KEY' : 'BIZINFO_API_KEY']?.trim();
  if (!key) return { ...result, reason: '공식 API 인증키 미설정' };
  const api = source === 'kstartup'
    ? new URL('https://apis.data.go.kr/B552735/kisedKstartupService02/getAnnouncementInformation02')
    : new URL('https://www.bizinfo.go.kr/uss/rss/bizinfoApi.do');
  const size = 20;
  const params = source === 'kstartup'
    ? { serviceKey: key, returnType: 'json', page: String(page), perPage: String(size), 'cond[biz_pbanc_nm::LIKE]': input.query }
    : { crtfcKey: key, dataType: 'json', hashtags: '창업', pageIndex: String(page), pageUnit: String(size), searchCnt: '200' };
  for (const [name, value] of Object.entries(params)) if (value !== undefined) api.searchParams.set(name, value);
  try {
    const reply = await download(api, 3 * 1024 * 1024, undefined, true);
    const json = JSON.parse(reply.bytes.toString('utf8'));
    const payload = source === 'kstartup' ? json.data : Array.isArray(json) ? json : json.jsonArray ?? json.channel?.item;
    if (!Array.isArray(payload)) return { ...result, reason: '공식 API에서 예고된 형식의 목록을 받지 못했습니다.' };
    const rows: Row[] = payload.filter((x: unknown): x is Row => !!x && typeof x === 'object');
    const mapped = rows.map(row => toCandidate(row, source)).filter((candidate): candidate is Candidate => !!candidate);
    result.candidates = mapped.filter(candidate =>
      candidate.title.toLowerCase().includes(input.query.toLowerCase()) &&
      (!input.year || candidate.title.includes(String(input.year)) || candidate.published?.includes(String(input.year))));
    const retrieved = Number(json.matchCount ?? json.totalCount);
    result.has_next = source === 'kstartup' && Number.isFinite(retrieved) ? page * size < retrieved : rows.length >= size;
    result.status = mapped.length < rows.length ? 'partial' : 'ok';
    if (result.status === 'partial') result.reason = '일부 검색 결과에 확인 가능한 공식 공고 링크 또는 제목이 없습니다.';
    return result;
  } catch {
    return { ...result, reason: '공식 API 조회에 실패했습니다.' };
  }
}

export async function searchNotices(input: z.infer<typeof searchInput>) {
  const page = Number(input.page_token ?? '1');
  const sources = await Promise.all([searchSource('kstartup', input, page), searchSource('bizinfo', input, page)]);
  const candidates = new Map(sources.flatMap(source => source.candidates).map(candidate => [candidate.notice_id, candidate]));
  const hasNext = sources.some(source => source.has_next) && page < 999;
  return {
    status: sources.every(source => source.status === 'unavailable') ? 'unavailable'
      : sources.some(source => source.status !== 'ok') ? 'partial' : 'complete',
    candidates: [...candidates.values()],
    source_results: sources.map(({ candidates: found, ...source }) => ({ ...source, matched_count: found.length })),
    coverage: { query: input.query, year: input.year ?? null, page, scope: '선택한 페이지의 검색 결과입니다. 기업마당은 창업 목록 페이지에서 제목·연도를 필터링합니다.' },
    next_page_token: hasNext ? String(page + 1) : null,
  };
}
