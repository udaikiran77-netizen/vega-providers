import { Post, ProviderContext } from "../types";

export const SITE_URL = "https://animedekho.tv";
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

export function stripWatchParam(url: string): string {
  return url.replace(/\?watch=1$/i, "").replace(/&watch=1$/i, "");
}

export function isShortenerOrGateUrl(url: string): boolean {
  const lower = (url || "").toLowerCase();
  return /dgt_gate=|dgt_verify=|\/skip\/|shrinkme|shrinkearn|gplinks|exeio|exe\.io|cuty|ouo\.io|droplink|linkvertise|modijiurl|arolinks/.test(
    lower
  );
}

export function extractCards(
  $: ReturnType<ProviderContext["cheerio"]["load"]>,
  baseUrl: string
): Post[] {
  const out: Post[] = [];
  const seen: Record<string, boolean> = {};

  $("a.dgt-card").each((_, el) => {
    const $el = $(el);
    let href = ($el.attr("href") || "").trim();
    if (!href) return;
    href = stripWatchParam(absolutizeUrl(href, baseUrl));
    if (!/\/(?:series|movie)\//i.test(href)) return;
    if (seen[href]) return;

    const imgEl = $el.find("img").first();
    let image =
      imgEl.attr("data-src") ||
      imgEl.attr("data-lazy-src") ||
      imgEl.attr("src") ||
      "";
    if (!image || image.startsWith("data:")) {
      image = "";
    } else {
      image = absolutizeUrl(image, baseUrl);
    }

    let title = $el.find(".dgt-card__title").first().text().replace(/\s+/g, " ").trim();
    if (!title) {
      const clone = $el.clone();
      clone.find(".dgt-badge, .dgt-card__meta, .dgt-card__sub").remove();
      title = clone.text().replace(/\s+/g, " ").trim();
    }
    if (!title) return;

    const epTag = $el.find(".dgt-badge--ep").first().text().trim();
    const audioTag = $el.find(".dgt-badge--audio").first().text().trim();

    seen[href] = true;
    out.push({
      title,
      link: href,
      image,
      ...(epTag ? { cornerTag: epTag } : {}),
      ...(audioTag ? { tag: audioTag } : {}),
    });
  });

  return out;
}

export function redactError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || "Unknown error");
  return msg
    .replace(/([?&](?:token|key|t|sig|cookie|auth|nonce)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(cookie:\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .slice(0, 220);
}
