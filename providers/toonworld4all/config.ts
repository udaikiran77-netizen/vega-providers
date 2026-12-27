import { ProviderContext } from "../types";

export const SITE_URL = "https://toonworld4all.me";
export const WP_API = `${SITE_URL}/wp-json/wp/v2`;
export const DEFAULT_ARCHIVE_URL = "https://archive.toonworld4all.me";
export const SITE_ICON =
  "https://toonworld4all.me/wp-content/uploads/2025/08/cropped-Toon-World-New-Logo-Image-Aug-15-2025-12_52_45-AM-192x192.png";

export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const REQUEST_TIMEOUT_MS = 15000;

export const SHORTENER_HOSTS = [
  "shrinkme.",
  "exe.io",
  "gplinks.",
  "cuty.io",
  "adrinolinks.",
  "shareus.",
  "ouo.io",
  "ouo.press",
  "droplink.",
  "tnlink.",
  "mdiskshortner.",
];

export function getUa(providerContext: ProviderContext): string {
  return providerContext.commonHeaders?.["User-Agent"] || DEFAULT_UA;
}

export function sanitizeBaseUrl(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return fallback;
  return trimmed;
}

export async function getSetting<T>(
  providerContext: ProviderContext,
  key: string,
  fallback: T
): Promise<T> {
  try {
    if (!providerContext.kvStore) return fallback;
    const v = await providerContext.kvStore.get<T>(key);
    return v === undefined || v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

export async function getArchiveBaseUrl(
  providerContext: ProviderContext
): Promise<string> {
  const custom = await getSetting<string>(providerContext, "archiveBaseUrl", "");
  return sanitizeBaseUrl(custom, DEFAULT_ARCHIVE_URL);
}

export function decodeEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&#(\d+);/g, (_, num) => {
      const code = parseInt(num, 10);
      return !isNaN(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return !isNaN(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripHtml(html: string): string {
  if (!html) return "";
  return decodeEntities(html.replace(/<[^>]+>/g, " "));
}

export function redactError(error: unknown): unknown {
  if (error instanceof Error) {
    const cleanMsg = error.message
      .replace(/cookie=[^&\s;]+/gi, "cookie=REDACTED")
      .replace(/token=[^&\s]+/gi, "token=REDACTED")
      .replace(/api=[^&\s]+/gi, "api=REDACTED");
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

export function isShortenerUrl(url: string): boolean {
  const lower = (url || "").toLowerCase();
  for (const host of SHORTENER_HOSTS) {
    if (lower.indexOf(host) >= 0) return true;
  }
  return false;
}

export function extractWindowProps(html: string): any | null {
  if (!html) return null;
  const marker = "window.__PROPS__";
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const eqIdx = html.indexOf("=", idx + marker.length);
  if (eqIdx < 0) return null;
  const start = html.indexOf("{", eqIdx);
  if (start < 0) return null;

  // Balanced brace scan so nested scripts / semicolons never break JSON parsing
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function absolutizeUrl(raw: string, base: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("//")) return "https:" + s;
  const cleanBase = base.replace(/\/+$/, "");
  return s.startsWith("/") ? cleanBase + s : cleanBase + "/" + s;
}

export function extractQuality(raw: unknown): string {
  const s = String(raw || "").toLowerCase();
  if (s.indexOf("2160") >= 0 || s.indexOf("4k") >= 0) return "2160";
  if (s.indexOf("1080") >= 0) return "1080";
  if (s.indexOf("720") >= 0) return "720";
  if (s.indexOf("480") >= 0) return "480";
  if (s.indexOf("360") >= 0) return "360";
  return "720";
}

export function qualityScore(q: string): number {
  const n = parseInt(q, 10);
  return isNaN(n) ? 0 : n;
}

export function cleanPostTitle(raw: string): string {
  return decodeEntities(raw || "")
    .replace(/\s*[\[\(]?\s*(?:480p|720p|1080p|2160p|4K|HD|WEB-DL|BluRay|BDRip|10bit|HEVC|x264|x265|DDP?\d\.\d|DD\d\.\d|ESub|MSubs).*$/i, "")
    .replace(/\s*\|\s*$/, "")
    .trim() || decodeEntities(raw || "");
}
