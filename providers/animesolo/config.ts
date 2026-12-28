import { Post, ProviderContext } from "../types";

export const SITE_URL = "https://animesolo.net";
export const STREAMS_BASE = "https://streams.theneozen.com";
export const PRO_BASE = "https://pro.theneozen.com";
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

export function normalizePosterUrl(url: string, baseUrl: string): string {
  const raw = (url || "").trim();
  if (!raw || raw.indexOf("loading.svg") >= 0 || raw.startsWith("data:")) return "";
  // Fix double slashes TMDB paths like /w300//abc.jpg -> /w300/abc.jpg
  return absolutizeUrl(raw, baseUrl).replace(/(\/t\/p\/[^/]+)\/\//g, "$1/");
}

export function extractCards(
  $: ReturnType<ProviderContext["cheerio"]["load"]>,
  baseUrl: string
): Post[] {
  const out: Post[] = [];
  const seen: Record<string, boolean> = {};

  $('a[href*="/series/"], a[href*="/movie/"]').each((_, el) => {
    const $el = $(el);
    const rawHref = ($el.attr("href") || "").trim();
    if (!rawHref) return;
    const href = absolutizeUrl(rawHref, baseUrl);
    if (!/\/(?:series|movie)\/[^/?#]+\.html/i.test(href)) return;
    if (seen[href]) return;

    const img = $el.find("img").first();
    const image = normalizePosterUrl(
      img.attr("data-src") || img.attr("data-lazy-src") || img.attr("src") || "",
      baseUrl
    );
    let title = $el.find(".file-title").first().text().replace(/\s+/g, " ").trim();
    if (!title) {
      title = (img.attr("alt") || "").replace(/\s+poster$/i, "").trim();
    }
    if (!title) {
      title = $el.text().replace(/\s+/g, " ").trim();
    }
    if (!title) return;
    title = title
      .replace(/&amp;/g, "&")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");

    const lang = $el.find(".lang").first().text().replace(/\s+/g, " ").trim();
    const tpanSpans = $el
      .find(".tpan span")
      .map((__, sp) => $(sp).text().replace(/\s+/g, " ").trim())
      .get()
      .filter(Boolean);
    const cornerTag = tpanSpans.length >= 2 ? tpanSpans[1] : tpanSpans[0] || "";

    seen[href] = true;
    out.push({
      title,
      link: href,
      image,
      ...(lang ? { tag: lang } : {}),
      ...(cornerTag ? { cornerTag } : {}),
    });
  });

  return out;
}

export function extractQuality(text: string): string | undefined {
  const m = /\b(2160|1080|720|576|480|360)p?\b/i.exec(text || "");
  return m ? m[1] : undefined;
}

export function qualityScore(q?: string): number {
  const n = parseInt(q || "0", 10);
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
    .replace(/([?&](?:key|token|t|s|sig|cookie|csrf_token)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(cookie:\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .slice(0, 220);
}
