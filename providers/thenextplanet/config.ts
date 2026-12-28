import { Post, ProviderContext } from "../types";

export const SITE_URL = "https://www.thenextplanet-official.autos";
export const REQUEST_TIMEOUT_MS = 15000;
export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function getSetting<T>(
  providerContext: ProviderContext,
  key: string,
  fallback: T
): Promise<T> {
  try {
    if (!providerContext.kvStore) return fallback;
    const val = await providerContext.kvStore.get<T>(key);
    if (val === undefined || val === null || val === "") return fallback;
    return val;
  } catch {
    return fallback;
  }
}

export async function getSiteUrl(
  providerContext: ProviderContext
): Promise<string> {
  const custom = await getSetting<string>(providerContext, "customSiteUrl", "");
  const trimmed = typeof custom === "string" ? custom.trim() : "";
  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, "");
  }
  return SITE_URL;
}

export function absolutizeUrl(url: string, baseUrl: string = SITE_URL): string {
  const raw = (url || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("//")) return `https:${raw}`;
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return raw.startsWith("/") ? `${baseUrl.replace(/\/+$/, "")}${raw}` : raw;
  }
}

export function extractCards(
  $: ReturnType<ProviderContext["cheerio"]["load"]>,
  baseUrl: string
): Post[] {
  const out: Post[] = [];
  const seen: Record<string, boolean> = {};

  $('a[href*="/movie/"]').each((_, el) => {
    const $el = $(el);
    const rawHref = ($el.attr("href") || "").trim();
    if (!rawHref) return;
    const cleanPath = rawHref.split("?")[0];
    if (!/\/movie\/\d+\//i.test(cleanPath)) return;
    const href = absolutizeUrl(cleanPath, baseUrl);
    if (seen[href]) return;

    const img = $el.find("img").first();
    const imgSrc =
      img.attr("data-src") || img.attr("data-lazy-src") || img.attr("src") || "";
    if (!imgSrc) return;
    const image = absolutizeUrl(imgSrc, baseUrl);

    let title = (img.attr("alt") || "").replace(/\s+/g, " ").trim();
    if (!title) {
      title = ($el.attr("title") || "")
        .replace(/\s+(?:Dual|Hindi|English|Tamil|Telugu).*$/i, "")
        .replace(/\s+/g, " ")
        .trim();
    }
    if (!title) return;

    const attrTitle = ($el.attr("title") || "").trim();
    const tag = /dual/i.test(attrTitle)
      ? "Dual Audio"
      : /multi/i.test(attrTitle)
        ? "Multi Audio"
        : /hindi/i.test(attrTitle)
          ? "Hindi"
          : undefined;
    const yearMatch = /\b(19|20)\d{2}\b/.exec(title);

    seen[href] = true;
    out.push({
      title,
      link: href,
      image,
      ...(tag ? { tag } : {}),
      ...(yearMatch ? { cornerTag: yearMatch[0] } : {}),
    });
  });

  return out;
}

export function extractCsrfToken(
  headers: Record<string, any> | undefined,
  html?: string
): { csrfCookie: string; csrfHeader: string; csrfForm: string } {
  let csrfHeader = "";
  let cookieParts: string[] = [];
  const rawSetCookie = headers?.["set-cookie"] || headers?.["Set-Cookie"];
  if (rawSetCookie) {
    const arr = Array.isArray(rawSetCookie) ? rawSetCookie : [String(rawSetCookie)];
    for (const c of arr) {
      const part = String(c).split(";")[0].trim();
      if (part) cookieParts.push(part);
      const m = /^csrftoken=([^;]+)/i.exec(part);
      if (m?.[1]) csrfHeader = m[1];
    }
  }
  const formMatch = html
    ? /name=["']csrfmiddlewaretoken["']\s+value=["']([^"']+)["']/i.exec(html)
    : null;
  const csrfForm = formMatch?.[1] || csrfHeader;
  return {
    csrfCookie: cookieParts.join("; "),
    csrfHeader: csrfHeader || csrfForm,
    csrfForm,
  };
}

export function qualityScore(q?: string): number {
  if (!q) return 0;
  if (/hevc/i.test(q)) return 900;
  const n = parseInt(q.replace(/[^\d]/g, ""), 10);
  return Number.isNaN(n) ? 0 : n;
}

// Pure-JS Base64 decoder (zero Buffer / atob dependency — Hermes-safe).
const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function decodeBase64(input: string): string {
  const clean = (input || "").replace(/[\s=]+$/g, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < clean.length; i++) {
    const idx = B64_CHARS.indexOf(clean.charAt(i));
    if (idx < 0) continue;
    value = (value << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((value >>> bits) & 0xff);
    }
  }
  return out;
}

// Pure-string Dean Edwards p,a,c,k,e,d unpacker (zero eval — Hermes-safe).
export function unpackPacker(source: string): string[] {
  const out: string[] = [];
  const re =
    /\}\('((?:[^'\\]|\\.)*)',(\d+),(\d+),'((?:[^'\\]|\\.)*)'\.split\('\|'\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    try {
      const payload = match[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
      const radix = parseInt(match[2], 10);
      const count = parseInt(match[3], 10);
      const words = match[4].replace(/\\'/g, "'").split("|");
      if (!radix || !count || words.length < count) continue;
      const encode = (c: number): string =>
        (c < radix ? "" : encode(Math.floor(c / radix))) +
        (c % radix > 35
          ? String.fromCharCode((c % radix) + 29)
          : (c % radix).toString(36));
      const dict: Record<string, string> = {};
      for (let i = 0; i < count; i++) dict[encode(i)] = words[i] || encode(i);
      out.push(payload.replace(/\b\w+\b/g, (word) => dict[word] ?? word));
    } catch {
      // skip malformed block
    }
  }
  return out;
}

export function redactError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || "Unknown error");
  return msg
    .replace(/([?&](?:token|key|t|s|sig|lockey|cookie|csrfmiddlewaretoken)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(cookie:\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .slice(0, 220);
}
