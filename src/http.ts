import { request } from 'node:https';

const officialHosts = new Set([
  'bizinfo.go.kr', 'www.bizinfo.go.kr', 'mss.go.kr', 'www.mss.go.kr',
  'k-startup.go.kr', 'www.k-startup.go.kr', 'kised.or.kr', 'www.kised.or.kr',
  'apis.data.go.kr',
]);

export function officialUrl(input: string, base?: string): URL {
  const url = new URL(input, base);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !officialHosts.has(url.hostname)) {
    throw new Error('지원하는 공식 HTTPS 주소가 아닙니다.');
  }
  url.hash = '';
  return url;
}

export function publicLink(input: URL): string {
  const url = new URL(input);
  for (const key of Array.from(url.searchParams.keys())) {
    if (/^(downloadToken|serviceKey|crtfcKey)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

type Reply = { url: URL; bytes: Buffer; contentType: string; fileName?: string };
type Redirect = { redirect: string };

export async function download(initial: URL, limit: number, referer?: URL, allowApiOrigin = false): Promise<Reply> {
  let url = officialUrl(initial.href);
  if (url.hostname === 'apis.data.go.kr' && !allowApiOrigin) throw new Error('공식 게시 페이지 주소를 입력해 주세요.');
  let cookieHost = '';
  let cookies: string[] = [];
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (url.hostname !== cookieHost) {
      cookieHost = url.hostname;
      cookies = [];
    }
    const result = await new Promise<Reply | Redirect>((resolve, reject) => {
      const req = request(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          ...(referer ? { Referer: publicLink(referer) } : {}),
          ...(cookies.length ? { Cookie: cookies.join('; ') } : {}),
        },
        signal: AbortSignal.timeout(12_000),
      }, response => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location) {
          response.resume();
          cookies.push(...(response.headers['set-cookie'] ?? []).map(value => value.split(';', 1)[0]));
          resolve({ redirect: location });
          return;
        }
        if (status < 200 || status >= 300) {
          response.resume();
          reject(new Error('공식 사이트 응답 HTTP ' + status));
          return;
        }
        let length = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > limit) {
            response.destroy(new Error('문서 크기가 처리 한도를 초과했습니다.'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          const header = response.headers['content-disposition'] ?? '';
          const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
          let fileName = /filename="([^"]+)"/i.exec(header)?.[1];
          if (encoded) {
            try { fileName = decodeURIComponent(encoded); } catch { /* retain header fallback */ }
          }
          resolve({ url, bytes: Buffer.concat(chunks), contentType: response.headers['content-type'] ?? '', fileName });
        });
      });
      req.on('error', reject);
      req.end();
    });
    if (!('redirect' in result)) return result;
    const destination = officialUrl(result.redirect, url.href);
    if (destination.hostname === 'apis.data.go.kr' && (!allowApiOrigin || destination.hostname !== url.hostname)) {
      throw new Error('공고 링크가 지원하지 않는 API 주소로 이동했습니다.');
    }
    url = destination;
  }
  throw new Error('공식 주소가 너무 많이 이동했습니다.');
}
