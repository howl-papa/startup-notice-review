import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { download, officialUrl, publicLink } from './http.ts';

type Section = { location: string; text: string };
type Document = {
  document_id: string;
  title: string;
  official_url: string;
  version: string;
  format: string;
  status: 'read' | 'partial' | 'unavailable';
  sections: Section[];
  reason?: string;
};
type Attachment = { url: URL; title: string; display: string };

const FILE_LIMIT = 20 * 1024 * 1024;
const PAGE_LIMIT = 4 * 1024 * 1024;
const TEXT_LIMIT = 46_000;
const clean = (value: string) => value.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
const fingerprint = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

function parsePage(bytes: Buffer, url: URL) {
  const $ = load(bytes.toString('utf8'));
  const title = clean($('meta[property="og:title"]').attr('content') ?? '');
  const heads = $('h1,h2,h3,h4').toArray().map(node => clean($(node).text()));
  const noticeTitle = heads.find(text => /모집|수정 공고|정정 공고|지원사업/.test(text) &&
    !/^(지원사업 공고|사업공고|지원사업|중소기업 지원사업)$/.test(text));
  const headings = noticeTitle || title || clean($('title').text());

  const attachments = new Map<string, Attachment>();
  const related = new Map<string, { title: string; url: string }>();
  $('a[href]').each((_i, a) => {
    const raw = $(a).attr('href') ?? '';
    if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return;
    let target: URL;
    try { target = officialUrl(raw, url.href); } catch { return; }
    const label = clean($(a).text());
    const parent = $(a).closest('li, tr, dd');
    const context = clean(parent.text() || $(a).parent().text());
    if (/\/(?:fileDown|Download)\.do$|\.(?:pdf|hwpx?|docx)$/i.test(target.pathname)) {
      const named = context.match(/[^<>]{4,240}\.(?:pdf|hwpx?|docx)/i)?.[0];
      const display = clean(named ?? label) || '첨부문서';
      attachments.set(publicLink(target), { url: target, title: label, display });
    } else if (/출처\s*바로가기/.test(label)) {
      related.set(target.href, { title: label, url: publicLink(target) });
    }
  });

  $('script,style,nav,header,footer,button,iframe').remove();
  const content = $('#content, #contents, main, [role="main"]').first();
  const area = content.length ? content : $('body');
  const text = clean(area.find('p,dt,dd,th,td,h2,h3,h4,li').toArray().map(el => clean($(el).text())).filter(Boolean).join('\n'))
    .slice(0, 9000);
  const number = text.match(/(?:제\s*)?(20\d{2})\s*[-–]\s*(\d{1,4})\s*호/)?.slice(1, 3).join('-') ??
    [...attachments.values()].map(a => a.display.match(/(20\d{2})-(\d{1,4})호/)?.slice(1, 3).join('-')).find(Boolean);
  return { title: headings, attachments: [...attachments.values()], text, number, related: [...related.values()] };
}

async function readPdf(bytes: Buffer): Promise<Section[]> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false,
  });
  try {
    const pdf = await task.promise;
    const sections: Section[] = [];
    for (let page = 1; page <= Math.min(pdf.numPages, 80); page++) {
      const raw = await (await pdf.getPage(page)).getTextContent();
      let y: number | undefined;
      let text = '';
      for (const item of raw.items) {
        if (!('str' in item)) continue;
        const nextY = item.transform[5];
        if (text && y !== undefined && Math.abs(y - nextY) > 2 && !text.endsWith('\n')) text += '\n';
        text += item.str + (item.hasEOL ? '\n' : ' ');
        y = nextY;
      }
      sections.push({ location: 'PDF ' + page + '쪽', text: clean(text) });
    }
    if (pdf.numPages > sections.length) sections.push({ location: '나머지 쪽', text: '' });
    return sections;
  } finally {
    await task.destroy();
  }
}

async function readHangul(bytes: Buffer): Promise<Section[]> {
  const { parse } = await import('kordoc');

  const result = await parse(bytes);
  if (!result.success) throw new Error('한글 문서 내용을 추출하지 못했습니다.');
  return result.markdown.split(/\n(?=#{1,6} )/).filter(part => part.trim()).map((part, i) => ({
    location: part.match(/^#{1,6}\s+([^\n]{1,140})/)?.[1] ?? '본문 구간 ' + (i + 1),
    text: part.trim(),
  }));
}

async function readDocument(attachment: Attachment, parent: URL): Promise<Document> {
  const document: Document = {
    document_id: fingerprint(Buffer.from(publicLink(attachment.url))),
    title: attachment.display, official_url: publicLink(parent), version: 'unverified',
    format: 'unknown', status: 'unavailable', sections: [],
  };
  try {
    const file = await download(attachment.url, FILE_LIMIT, parent);
    document.version = fingerprint(file.bytes);
    document.title = file.fileName ?? document.title;
    const head = file.bytes.subarray(0, 8);
    if (head.toString().startsWith('%PDF')) {
      document.format = 'pdf';
      document.sections = await readPdf(file.bytes);
    } else if ((head.subarray(0, 2).toString() === 'PK' && /\.hwpx\b/i.test(document.title + ' ' + attachment.display)) || head.toString('hex') === 'd0cf11e0a1b11ae1') {
      document.format = head.subarray(0, 2).toString() === 'PK' ? 'hwpx' : 'hwp';
      document.sections = await readHangul(file.bytes);
    } else {
      document.reason = '인식할 수 없는 문서 형식 또는 첨부 접속 제한입니다.';
      return document;
    }
    if (!document.sections.some(section => section.text.length > 20)) {
      document.reason = '본문 텍스트를 읽지 못했습니다. 원본 또는 OCR 확인이 필요합니다.';
      return document;
    }
    document.status = document.sections.every(section => section.text.length > 20) ? 'read' : 'partial';
    if (document.status === 'partial') document.reason = '텍스트가 확인되지 않은 구간의 원본 확인이 필요합니다.';
  } catch {
    document.reason = '첨부 다운로드 또는 본문 추출에 실패했습니다.';
  }
  return document;
}

function limitEvidence(documents: Document[]): void {
  let remaining = TEXT_LIMIT;
  for (const doc of documents) {
    const available = doc.sections.reduce((total, section) => total + section.text.length, 0);
    if (available <= remaining) {
      remaining -= available;
      continue;
    }
    const selected: Section[] = [];
    for (const section of doc.sections) {
      if (section.text.length > remaining) break;
      selected.push(section);
      remaining -= section.text.length;
    }
    doc.sections = selected;
    if (doc.status === 'read') doc.status = 'partial';
    doc.reason = '응답 길이 한도에 맞춰 일부 구간만 표시했습니다.';
  }
}


function noticeFamily(title: string): string {
  return title
    .replace(/(20\d{2})년도?/g, '$1년')
    .replace(/\(\s*(?:수정|정정|변경|\d+\s*차)\s*\)/g, '')
    .replace(/(?:수정|정정|변경)\s*(?=(?:모집\s*)?공고)/g, '')
    .replace(/\s+/g, '')
    .trim();
}

type Bulletin = { title: string; notice_number: string; url: string; sequence: number };
async function findLaterRevision(page: ReturnType<typeof parsePage>) {
  if (!page.number || !/(?:모집|공고)/.test(page.title)) return { status: 'not_checked' as const };
  const family = noticeFamily(page.title);
  const query = family.replace(/^20\d{2}년/, '').replace(/공고$/, '');
  if (query.length < 7) return { status: 'not_checked' as const };
  const listing = new URL('https://www.mss.go.kr/site/smba/ex/bbs/List.do?cbIdx=310&tgtTypeCd=SUB_CONT');
  // The board performs phrase matching, so preserve spaces from the original title.
  listing.searchParams.set('searchKey', clean(page.title
    .replace(/^20\d{2}년도?\s*/, '')
    .replace(/\(\s*(?:수정|정정|변경|\d+\s*차)\s*\)/g, '')
    .replace(/(?:수정|정정|변경)\s*(?=(?:모집\s*)?공고)/g, '')
    .replace(/\s*공고\s*$/, '')));
  try {
    const { bytes } = await download(listing, PAGE_LIMIT);
    const $ = load(bytes.toString('utf8'));
    const rows: Bulletin[] = [];
    $('tbody tr').each((_index, row) => {
      const title = clean($(row).find('a.pc-detail').first().text());
      if (!title || noticeFamily(title) !== family) return;
      const match = clean($(row).text()).match(/공고번호\s*(?:제\s*)?(20\d{2})\s*[-–]\s*(\d{1,4})\s*호/);
      if (!match) return;
      const file = $(row).find('[data-href*="bcIdx="]').first().attr('data-href');
      const id = file ? new URL(file, listing.href).searchParams.get('bcIdx') : null;
      if (!id || !/^\d+$/.test(id)) return;
      const link = new URL('View.do', listing.href);
      link.searchParams.set('bcIdx', id);
      link.searchParams.set('cbIdx', '310');
      rows.push({ title, notice_number: match.slice(1, 3).join('-'), url: link.href, sequence: Number(match[2]) });
    });
    const seed = rows.find(row => row.notice_number === page.number);
    if (!seed) return { status: 'source_unmatched' as const };
    const later = rows
      .filter(row => row.sequence > seed.sequence && row.notice_number.slice(0, 4) === seed.notice_number.slice(0, 4) &&
        /수정|정정|변경/.test(row.title))
      .sort((a, b) => b.sequence - a.sequence);
    return { status: 'board_checked' as const, candidate: later[0], query_url: publicLink(listing) };
  } catch {
    return { status: 'board_unavailable' as const };
  }
}

function orderAttachments(attachments: Attachment[]): Attachment[] {
  return [...attachments].sort((a, b) => attachmentPriority(b.display) - attachmentPriority(a.display));
}

function attachmentPriority(name: string): number {
  const appendix = /\b(?:manual|guide)\b|별첨/.test(name);
  return (appendix ? 0 : 2) + (/\.pdf\b/i.test(name) ? 1 : 0);
}

export async function getNotice(input: string) {
  let url: URL;
  try {
    url = officialUrl(input);
  } catch {
    return { status: 'unavailable', reason: 'K-Startup·기업마당·중소벤처기업부·창업진흥원의 공식 HTTPS 공고 링크가 필요합니다.' };
  }
  try {
    const inputFile = await download(url, PAGE_LIMIT);
    url = inputFile.url;
    const inputPage = parsePage(inputFile.bytes, url);
    const discovered = await findLaterRevision(inputPage);
    let pageFile = inputFile;
    let page = inputPage;
    let appliedRevision = false;
    if (discovered.candidate) {
      try {
        const revisionFile = await download(officialUrl(discovered.candidate.url), PAGE_LIMIT);
        const revisionPage = parsePage(revisionFile.bytes, revisionFile.url);
        if (revisionPage.number === discovered.candidate.notice_number && revisionPage.attachments.length > 0) {
          page = revisionPage;
          pageFile = revisionFile;
          appliedRevision = true;
        }
      } catch { /* keep the supplied page and surface the unresolved amendment */ }
    }
    const selected = orderAttachments(page.attachments);
    const currentDocuments = await Promise.all(selected.slice(0, 4).map(attachment => readDocument(attachment, pageFile.url)));
    const originalAttachment = appliedRevision ? orderAttachments(inputPage.attachments)[0] : undefined;
    const original = originalAttachment ? await readDocument(originalAttachment, inputFile.url) : undefined;
    const selectedRevision = /(?:수정|정정|변경)\s*(?:모집\s*)?공고/.test(page.title + ' ' + selected.map(a => a.display).join(' '));
    limitEvidence(original ? [...currentDocuments, original] : currentDocuments);
    const fullyRead = currentDocuments.length > 0 && currentDocuments.every(file => file.status === 'read') &&
      selected.length === currentDocuments.length && (!discovered.candidate || appliedRevision);
    return {
      status: fullyRead ? 'complete' : 'partial',
      notice_id: publicLink(pageFile.url),
      official_url: publicLink(pageFile.url),
      title: page.title,
      notice_number: page.number ?? null,
      fetched_at: new Date().toISOString(),
      page_version: fingerprint(pageFile.bytes),
      revision: {
        status: appliedRevision ? 'later_revision_selected'
          : discovered.candidate ? 'later_revision_unread'
          : selectedRevision ? 'selected_revision' : 'not_verified',
        supplied_notice_number: inputPage.number ?? null,
        supplied_url: publicLink(inputFile.url),
        discovery: discovered.status,
        candidate: discovered.candidate ? {
          title: discovered.candidate.title, notice_number: discovered.candidate.notice_number, official_url: discovered.candidate.url,
        } : null,
        query_url: discovered.query_url ?? null,
        detail: appliedRevision
          ? '입력 공고와 동일한 제목 계열 및 공고번호를 중기부 공개 목록에서 대조하고 확인한 후속 정정입니다. 적용 범위는 정정 본문에서 확인하세요.'
          : discovered.candidate ? '후속 정정 원문을 읽지 못했습니다. 영향을 받는 조건은 확정하지 마세요.'
          : '선택한 공고를 읽었습니다. 정정 확인 범위는 중기부 공개 목록 조회 상태를 참고하세요.',
        published_source_links: page.related,
      },
      page_excerpt: page.text,
      supplied_page_excerpt: appliedRevision ? inputPage.text.slice(0, 3500) : undefined,
      attachment_inventory: selected.map(attachment => attachment.display),
      documents: currentDocuments,
      supplied_document_for_comparison: original,
      omitted_attachments: Math.max(0, selected.length - currentDocuments.length),
      evidence_policy: '적용된 공식 게시 페이지와 원본 첨부 이름·쪽·절 위치로 인용하세요. 이전 버전은 별도 비교용입니다.',
    };
  } catch {
    return { status: 'unavailable', official_url: publicLink(url), reason: '공식 공고 페이지를 읽지 못했습니다. 링크 또는 공식 첨부를 확인해 주세요.' };
  }
}
