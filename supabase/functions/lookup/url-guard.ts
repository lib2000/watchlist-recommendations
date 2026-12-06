export class UrlGuardError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "UrlGuardError";
    this.status = status;
  }
}

export const ALLOWED_OTT_HOSTS: readonly string[] = [
  "netflix.com",
  "tving.com",
  "watcha.com",
  "crunchyroll.com",
  "disneyplus.com",
  "tv.apple.com",
  "primevideo.com",
  "wavve.com",
  "coupangplay.com",
  "laftel.net",
  "wetv.vip",
  "plex.tv",
  "wowpresentsplus.com",
  "mubi.com",
];

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, "");
}

export function isBlockedHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata"
  ) {
    return true;
  }

  const unbracketed = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  if (unbracketed.includes(":")) return true;
  if (/^0x[0-9a-f]+$/i.test(unbracketed) || /^[0-9.]+$/.test(unbracketed)) return true;

  return false;
}

export function isWikipediaHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  return /^(?:[a-z]{2,3}(?:-[a-z]{2,8})?\.)?wikipedia\.org$/i.test(h);
}

export function wikipediaLang(hostname: string): string | null {
  const h = normalizeHost(hostname);
  if (!isWikipediaHost(h)) return null;
  if (h === "wikipedia.org") return "en";
  return h.slice(0, h.indexOf("."));
}

export function isJustWatchHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  return /(^|\.)justwatch\.com$/i.test(h);
}

export function isAllowedOttHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  if (isBlockedHost(h)) return false;
  return ALLOWED_OTT_HOSTS.some((allowed) => h === allowed || h.endsWith("." + allowed));
}

export function validateOttUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UrlGuardError("올바르지 않은 URL 형식이에요.", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UrlGuardError("지원하지 않는 URL 프로토콜이에요.", 400);
  }
  if (url.username || url.password) {
    throw new UrlGuardError("인증 정보가 포함된 URL은 허용되지 않아요.", 400);
  }
  if (url.port !== "") {
    throw new UrlGuardError("비표준 포트가 지정된 URL은 허용되지 않아요.", 400);
  }
  if (isBlockedHost(url.hostname)) {
    throw new UrlGuardError("허용되지 않은 호스트예요.", 400);
  }
  if (!isAllowedOttHost(url.hostname)) {
    throw new UrlGuardError("지원하지 않는 사이트 링크예요. 제목이나 지원 OTT 링크로 입력해 주세요.", 400);
  }
  return url;
}

export function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export async function safeFetchOtt(
  rawUrl: string,
  {
    fetchImpl = fetch,
    headers = {},
    maxRedirects = 3,
  }: {
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
    maxRedirects?: number;
  } = {},
): Promise<Response> {
  let current = validateOttUrl(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchImpl(current.toString(), { headers, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(res.status)) {
      return res;
    }
    if (hop === maxRedirects) {
      throw new UrlGuardError("리다이렉트 횟수가 너무 많아요.", 400);
    }
    const loc = res.headers.get("location");
    if (!loc) {
      throw new UrlGuardError("리다이렉트 대상이 비어 있어요.", 400);
    }
    let next: URL;
    try {
      next = new URL(loc, current);
    } catch {
      throw new UrlGuardError("올바르지 않은 리다이렉트 URL이에요.", 400);
    }
    current = validateOttUrl(next.toString());
  }

  throw new UrlGuardError("리다이렉트 횟수가 너무 많아요.", 400);
}

export async function verifyBearerUser(
  authHeader: string,
  supabaseUrl: string | undefined,
  anonKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!authHeader.startsWith("Bearer ") || authHeader.slice(7).trim().length === 0) {
    return false;
  }
  if (!supabaseUrl || !anonKey) {
    return false;
  }
  const res = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: authHeader, apikey: anonKey },
  });
  return res.ok;
}
