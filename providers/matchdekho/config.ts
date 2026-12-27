import { ProviderContext, Stream, StreamDrm } from "../types";

export const SITE_URL = "https://matchdekho.in";
export const SITE_ICON = "https://matchdekho.in/apple-touch-icon.png";

export const CRICKET_API = "https://allrounderlive.live/api/cricket.json";
export const FOOTBALL_API = "https://allrounderlive.live/api/football.json";
export const FANCODE_API = "https://sportlink-fancode10.pages.dev/fan.json";
export const SPORTS_TV_API = "https://allrounder3-0.pages.dev/api/sports.json";
export const SONYLIV_API =
  "https://raw.githubusercontent.com/drmlive/sliv-live-events/refs/heads/main/sonyliv.json";
export const WORLD_SPORTS_API = "https://matchdekho.in/api/world-sports.json";

export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const REQUEST_TIMEOUT_MS = 12000;

export function getUa(providerContext: ProviderContext): string {
  return providerContext.commonHeaders?.["User-Agent"] || DEFAULT_UA;
}

export function apiHeaders(
  providerContext: ProviderContext,
  referer: string = `${SITE_URL}/`
): Record<string, string> {
  return {
    Accept: "application/json, text/plain, */*",
    "User-Agent": getUa(providerContext),
    Referer: referer,
  };
}

export function redactError(error: unknown): unknown {
  if (error instanceof Error) {
    const cleanMsg = error.message
      .replace(/__hdnea__=[^;\s&]+/gi, "__hdnea__=REDACTED")
      .replace(/cookie=[^&\s]+/gi, "cookie=REDACTED")
      .replace(/token=[^&\s]+/gi, "token=REDACTED")
      .replace(/[0-9a-f]{32}:[0-9a-f]{32}/gi, "KEY:REDACTED");
    const safe = new Error(cleanMsg);
    const resp = (error as any)?.response;
    if (resp) {
      (safe as any).response = {
        status: resp.status,
        statusText: resp.statusText,
        config: {
          url: String(resp?.config?.url || "").replace(/\?.*$/, ""),
        },
      };
    }
    return safe;
  }
  return error;
}

export async function getSetting<T>(
  providerContext: ProviderContext,
  key: string,
  fallback: T
): Promise<T> {
  try {
    if (!providerContext.kvStore) {
      return fallback;
    }
    const v = await providerContext.kvStore.get<T>(key);
    return v === undefined || v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

export function isPlaceholderOrInvalidUrl(url: unknown): boolean {
  if (typeof url !== "string") return true;
  const trimmed = url.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (lower.indexOf("demo.unified-streaming.com") >= 0) return true;
  if (lower.indexOf("example.com") >= 0) return true;
  return false;
}

export function resolveUrl(raw: string, base: string = SITE_URL): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("//")) return "https:" + s;
  const cleanBase = base.replace(/\/+$/, "");
  return s.startsWith("/") ? cleanBase + s : cleanBase + "/" + s;
}

/**
 * Parses ClearKey inputs in formats seen across MatchDekho feeds:
 * - "kid:key"
 * - "kid1:key1,kid2:key2"
 * - ["kid1:key1", "kid2:key2"]
 * - { [kid]: key }
 */
export function parseClearKeys(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const hex32 = /^[0-9a-f]{32}$/i;

  const addPair = (kid: string, key: string) => {
    const k1 = kid.trim().toLowerCase();
    const k2 = key.trim().toLowerCase();
    if (hex32.test(k1) && hex32.test(k2)) {
      out[k1] = k2;
    }
  };

  const addString = (s: string) => {
    const parts = s.split(/[,;\n]/);
    for (const part of parts) {
      const idx = part.indexOf(":");
      if (idx > 0) {
        addPair(part.slice(0, idx), part.slice(idx + 1));
      }
    }
  };

  if (typeof raw === "string") {
    addString(raw);
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") {
        addString(item);
      } else if (item && typeof item === "object") {
        const kid = (item as any).kid || (item as any).keyId || (item as any).key_id;
        const key = (item as any).key || (item as any).k;
        if (typeof kid === "string" && typeof key === "string") {
          addPair(kid, key);
        }
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const kid of Object.keys(raw as Record<string, unknown>)) {
      const val = (raw as Record<string, unknown>)[kid];
      if (typeof val === "string") {
        addPair(kid, val);
      }
    }
  }

  return out;
}

export function hasClearKeys(keys: Record<string, string>): boolean {
  return Object.keys(keys).length > 0;
}

export function buildDashStream({
  server,
  url,
  rawKey,
  cookie,
  referer,
  ua,
}: {
  server: string;
  url: string;
  rawKey?: unknown;
  cookie?: string;
  referer?: string;
  ua: string;
}): Stream | null {
  const cleanUrl = url.trim().replace(/\?$/, "");
  if (isPlaceholderOrInvalidUrl(cleanUrl)) return null;

  const isMpd =
    /\.mpd(\?|$)/i.test(cleanUrl) || cleanUrl.toLowerCase().indexOf("/dash/") >= 0;
  const clearKeys = parseClearKeys(rawKey);
  const drm: StreamDrm | undefined = hasClearKeys(clearKeys)
    ? { type: "clearkey", clearKeys }
    : undefined;

  const headers: Record<string, string> = {
    "User-Agent": ua,
  };
  if (referer && referer.trim()) {
    headers.Referer = referer.trim();
  }
  if (cookie && cookie.trim()) headers.Cookie = cookie.trim();

  return {
    server,
    link: cleanUrl,
    type: isMpd ? "mpd" : "m3u8",
    quality: "1080",
    headers,
    drm,
  };
}

export async function fetchJsonSafe<T = any>(
  providerContext: ProviderContext,
  url: string,
  signal?: AbortSignal,
  referer: string = `${SITE_URL}/`
): Promise<T | null> {
  try {
    const res = await providerContext.axios.get<T>(url, {
      headers: apiHeaders(providerContext, referer),
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    if (typeof res.data === "string") {
      try {
        return JSON.parse(res.data) as T;
      } catch {
        return null;
      }
    }
    return res.data ?? null;
  } catch {
    return null;
  }
}

export function pickMatchImage(item: any): string {
  const candidates = [
    item?.image,
    item?.poster,
    item?.cover_image,
    item?.src,
    item?.thumbnail,
    item?.event?.logo,
    item?.event?.teamAFlag,
    item?.logo,
    SITE_ICON,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && /^https?:\/\//i.test(c.trim())) {
      return c.trim();
    }
  }
  return SITE_ICON;
}
