import { ProviderContext } from "../types";

export const SITE_URL = "https://www.atozcartoonist.com";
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

export function getUa(providerContext: ProviderContext): string {
  const ua =
    providerContext.commonHeaders?.["User-Agent"] ||
    providerContext.commonHeaders?.["user-agent"];
  return ua || DEFAULT_UA;
}

export function decodeEntities(input: string): string {
  return (input || "")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(parseInt(num, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\u2019/g, "'")
    .replace(/\u2013|\u2014/g, "-")
    .trim();
}

export function cleanPostTitle(raw: string): string {
  let t = decodeEntities(raw).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  t = t
    .replace(/\s+(?:Multi Audio|Dual Audio|Hindi[\s\-–+]*Tamil[\s\-–+]*Telugu[^([]*|Episodes?|Download|Full\s+Series).*$/i, "")
    .replace(/\s*\([^)]*(?:1080p|720p|576p|480p|360p|FHD|HDTV|SDTV|WEB-DL|HEVC|x265|x264)[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t || decodeEntities(raw).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

export function extractQuality(text: string): string | undefined {
  const m = /\b(2160|1080|720|576|480|360)p?\b/i.exec(text || "");
  return m ? m[1] : undefined;
}

export function qualityScore(q?: string): number {
  const n = parseInt(q || "0", 10);
  return Number.isNaN(n) ? 0 : n;
}

export function extractPostImage(post: any): string {
  const fm = post?._embedded?.["wp:featuredmedia"]?.[0];
  if (fm?.source_url && /^https?:\/\//i.test(fm.source_url)) {
    return fm.source_url;
  }
  const html = typeof post?.content?.rendered === "string" ? post.content.rendered : "";
  const m = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(html);
  if (m?.[1] && !/icon|emoji|badge|telegram|logo/i.test(m[1])) {
    return m[1];
  }
  return "";
}

export function extractTagFromTitle(raw: string): { tag?: string; cornerTag?: string } {
  const q = extractQuality(raw);
  const tag = /multi[\s-]*audio/i.test(raw)
    ? "Multi Audio"
    : /dual[\s-]*audio/i.test(raw)
      ? "Dual Audio"
      : /hindi/i.test(raw)
        ? "Hindi"
        : undefined;
  return {
    ...(tag ? { tag } : {}),
    ...(q ? { cornerTag: `${q}p` } : {}),
  };
}

export function redactError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || "Unknown error");
  return msg
    .replace(/([?&](?:token|key|t|sig|cookie|auth|nonce)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(cookie:\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .slice(0, 220);
}
