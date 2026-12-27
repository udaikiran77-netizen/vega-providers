import { ProviderContext } from "../types";

export const DEFAULT_SITE_URL = "https://aethoflix.live";
export const DEFAULT_EMBED_URL = "https://embed.aethoflix.live";
export const DEFAULT_DOWNLOAD_URL = "https://dl.vidsrc.party";
export const DEFAULT_TMDB_BASES = [
  "https://api.themoviedb.org/3",
  "https://api.tmdb.org/3",
];
export const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w500";
export const TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280";
// Public client-side TMDB key used by aethoflix.live
export const DEFAULT_TMDB_API_KEY = "fca1c3fa675f74cf4aa8d24b72dd4807";

export const REQUEST_TIMEOUT_MS = 15000;
export const PLAYBACK_TIMEOUT_MS = 28000;
export const DOWNLOAD_TIMEOUT_MS = 10000;

export const LANG_LABELS: Record<string, string> = {
  hi: "Hindi",
  en: "English",
  ta: "Tamil",
  te: "Telugu",
  ml: "Malayalam",
  kn: "Kannada",
  ko: "Korean",
  ja: "Japanese",
  zh: "Chinese",
  es: "Spanish",
  fr: "French",
  de: "German",
  ar: "Arabic",
  ru: "Russian",
  pa: "Punjabi",
  bn: "Bengali",
  mr: "Marathi",
  tr: "Turkish",
  it: "Italian",
  pt: "Portuguese",
};

export function sanitizeBaseUrl(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function buildQuery(
  params: Record<string, string | number | boolean | undefined>
): string {
  const parts: string[] = [];
  for (const key of Object.keys(params)) {
    const val = params[key];
    if (val === undefined || val === null || val === "") {
      continue;
    }
    parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(val)));
  }
  return parts.join("&");
}

export function redactError(error: unknown): unknown {
  if (error instanceof Error) {
    const msg = error.message
      .replace(/api_key=[^&\s|]+/gi, "api_key=REDACTED")
      .replace(/token=[^&\s|]+/gi, "token=REDACTED");
    const safe = new Error(msg);
    const resp = (error as any)?.response;
    if (resp) {
      const rawUrl = String(resp?.config?.url || "");
      (safe as any).response = {
        status: resp.status,
        statusText: resp.statusText,
        config: {
          url: rawUrl
            .replace(/api_key=[^&\s]+/gi, "api_key=REDACTED")
            .replace(/token=[^&\s]+/gi, "token=REDACTED"),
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
    const value = await providerContext.kvStore.get<T>(key);
    return value === undefined || value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

export async function getTmdbApiKey(
  providerContext: ProviderContext
): Promise<string> {
  const custom = await getSetting<string>(providerContext, "tmdbApiKey", "");
  return custom && custom.trim() ? custom.trim() : DEFAULT_TMDB_API_KEY;
}

export async function getEmbedBaseUrl(
  providerContext: ProviderContext
): Promise<string> {
  const custom = await getSetting<string>(providerContext, "embedBaseUrl", "");
  return sanitizeBaseUrl(custom, DEFAULT_EMBED_URL);
}

export function getUserAgent(providerContext: ProviderContext): string {
  return (
    providerContext.commonHeaders?.["User-Agent"] ||
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  );
}

export async function tmdbGet<T = any>(
  providerContext: ProviderContext,
  path: string,
  params: Record<string, string | number | boolean | undefined> = {},
  signal?: AbortSignal
): Promise<T> {
  const apiKey = await getTmdbApiKey(providerContext);
  const query = buildQuery({ language: "en-US", ...params, api_key: apiKey });
  const sep = path.indexOf("?") >= 0 ? "&" : "?";
  const normalizedPath = path.startsWith("/") ? path : "/" + path;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": getUserAgent(providerContext),
  };

  let lastError: unknown;
  for (const base of DEFAULT_TMDB_BASES) {
    try {
      const url = `${base}${normalizedPath}${sep}${query}`;
      const res = await providerContext.axios.get<T>(url, {
        headers,
        signal,
        timeout: REQUEST_TIMEOUT_MS,
      });
      if (res && res.data && typeof res.data === "object") {
        return res.data;
      }
      lastError = new Error("Empty TMDB response");
    } catch (err) {
      if (signal && signal.aborted) {
        throw err;
      }
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to fetch data from TMDB");
}

export interface ParsedMediaRef {
  mediaType: "movie" | "tv";
  tmdbId: string;
  season?: number;
  episode?: number;
}

/**
 * Parses internal provider links encoded as:
 * - "movie:550" / "tv:1396" / "tv:1396:1:1"
 * - JSON payloads from older provider versions: {"tmdbId":550,"type":"movie"}
 * - aethoflix.live URLs: "https://aethoflix.live/watch/movie/550"
 */
export function parseMediaRef(input: string): ParsedMediaRef | null {
  if (!input || typeof input !== "string") {
    return null;
  }
  const raw = input.trim();

  const compactMatch = /^(movie|tv|series):(\d+)(?::(\d+):(\d+))?$/i.exec(raw);
  if (compactMatch) {
    const mediaType =
      compactMatch[1].toLowerCase() === "movie" ? "movie" : "tv";
    const tmdbId = compactMatch[2];
    if (compactMatch[3] !== undefined && compactMatch[4] !== undefined) {
      const season = parseInt(compactMatch[3], 10);
      const episode = parseInt(compactMatch[4], 10);
      if (!isNaN(season) && season >= 0 && !isNaN(episode) && episode >= 1) {
        return { mediaType, tmdbId, season, episode };
      }
    }
    return { mediaType, tmdbId };
  }

  if (raw.charAt(0) === "{") {
    try {
      const payload = JSON.parse(raw);
      const id = Number(payload?.tmdbId || payload?.id);
      if (id > 0) {
        const mediaType =
          payload?.type === "tv" || payload?.type === "series" ? "tv" : "movie";
        const season =
          payload?.season !== undefined ? Number(payload.season) : undefined;
        const episode =
          payload?.episode !== undefined ? Number(payload.episode) : undefined;
        if (
          mediaType === "tv" &&
          season !== undefined &&
          !isNaN(season) &&
          season >= 0 &&
          episode !== undefined &&
          !isNaN(episode) &&
          episode >= 1
        ) {
          return { mediaType, tmdbId: String(id), season, episode };
        }
        return { mediaType, tmdbId: String(id) };
      }
    } catch {
      // Fall through to URL pattern
    }
  }

  const urlMatch =
    /\/(?:watch\/)?(movie|tv|title)\/(\d+)(?:\/(\d+)\/(\d+))?/i.exec(raw);
  if (urlMatch) {
    const mediaType = urlMatch[1].toLowerCase() === "tv" ? "tv" : "movie";
    const tmdbId = urlMatch[2];
    const querySeason = /[?&]s=(\d+)/i.exec(raw);
    const queryEpisode = /[?&]e=(\d+)/i.exec(raw);
    const sStr = urlMatch[3] !== undefined ? urlMatch[3] : querySeason?.[1];
    const eStr = urlMatch[4] !== undefined ? urlMatch[4] : queryEpisode?.[1];
    if (sStr !== undefined && eStr !== undefined) {
      const season = parseInt(sStr, 10);
      const episode = parseInt(eStr, 10);
      if (!isNaN(season) && season >= 0 && !isNaN(episode) && episode >= 1) {
        return { mediaType, tmdbId, season, episode };
      }
    }
    return { mediaType, tmdbId };
  }

  return null;
}

export function resolveAbsoluteUrl(url: string, base: string): string {
  const trimmed = (url || "").trim();
  if (!trimmed) {
    return "";
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const cleanBase = base.replace(/\/+$/, "");
  if (trimmed.startsWith("//")) {
    return "https:" + trimmed;
  }
  if (trimmed.startsWith("/")) {
    return cleanBase + trimmed;
  }
  return cleanBase + "/" + trimmed;
}

export function getImageUrl(path: unknown, backdrop = false): string {
  if (typeof path !== "string" || !path.trim()) {
    return "";
  }
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const base = backdrop ? TMDB_BACKDROP_BASE : TMDB_IMAGE_BASE;
  return base + (path.startsWith("/") ? path : "/" + path);
}

export function normalizeQuality(raw: unknown): string {
  if (raw === undefined || raw === null) {
    return "auto";
  }
  const s = String(raw).toLowerCase();
  if (s.indexOf("2160") >= 0 || s.indexOf("4k") >= 0) return "2160";
  if (s.indexOf("1080") >= 0) return "1080";
  if (s.indexOf("720") >= 0) return "720";
  if (s.indexOf("480") >= 0) return "480";
  if (s.indexOf("360") >= 0) return "360";
  const num = parseInt(s.replace(/[^\d]/g, ""), 10);
  if (!isNaN(num) && num >= 240) {
    return String(num);
  }
  return "auto";
}

export function qualityScore(q: string): number {
  const n = parseInt(q, 10);
  if (!isNaN(n)) return n;
  return 0;
}

export function isLikelyHtmlUrl(url: string): boolean {
  const lower = url.toLowerCase();
  if (lower.indexOf("/api/v2/media/") >= 0) return false;
  if (
    lower.indexOf("/download/movie/") >= 0 ||
    lower.indexOf("/download/tv/") >= 0
  ) {
    return false;
  }
  if (/\.(m3u8|mp4|mkv|webm|mpd)(\?|$)/i.test(lower)) return false;
  return /\/embed\//i.test(lower) || /\.html?(\?|$)/i.test(lower);
}
