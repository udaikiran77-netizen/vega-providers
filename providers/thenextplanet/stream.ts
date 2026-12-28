import { ProviderContext, Stream } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  decodeBase64,
  DEFAULT_UA,
  getSetting,
  getSiteUrl,
  qualityScore,
  redactError,
  REQUEST_TIMEOUT_MS,
  unpackPacker,
} from "./config";

interface DoodsResponse {
  status?: number;
  msg?: string;
  data?: {
    LQ?: string;
    HQ?: string;
    FHD?: string;
    HEVC?: string;
  };
}

const VIDHIDE_MIRRORS = [
  "https://minochinos.com",
  "https://callistanise.com",
  "https://peytonepre.com",
  "https://smoothpre.com",
];

function normalizeQualityLabel(bucket: string): string {
  if (bucket === "FHD") return "1080";
  if (bucket === "HQ") return "720";
  if (bucket === "LQ") return "480";
  if (bucket === "HEVC") return "720";
  return "";
}

async function resolveVidHide(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string,
  siteUrl: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const filecode = rawUrl.split("file/").pop()?.split(/[?#&]/)[0]?.trim();
  if (!filecode) return [];

  let html = "";
  let usedOrigin = VIDHIDE_MIRRORS[0];

  for (const origin of VIDHIDE_MIRRORS) {
    try {
      const res = await providerContext.axios.get<string>(`${origin}/embed/${filecode}`, {
        headers: {
          "User-Agent": DEFAULT_UA,
          Referer: `${siteUrl}/`,
          Accept: "text/html,application/xhtml+xml",
        },
        signal,
        timeout: 10000,
      });
      const body = typeof res.data === "string" ? res.data : "";
      if (!body) continue;
      if (/no longer available|expired|deleted/i.test(body)) {
        // File deleted on upstream storage — no need to try other mirrors
        return [];
      }
      if (body.length > 1000) {
        html = body;
        usedOrigin = origin;
        break;
      }
    } catch {
      // try next mirror
    }
  }

  if (!html) return [];

  const texts = [...unpackPacker(html), html];
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};

  for (const t of texts) {
    const lm = /links\s*=\s*(\{[^}]*\})/.exec(t);
    if (!lm?.[1]) continue;
    let obj: Record<string, string> = {};
    try {
      obj = JSON.parse(lm[1]);
    } catch {
      continue;
    }
    // hls4 & hls2 work with or without Referer; hls3 requires Referer (404 without it).
    const keys = ["hls4", "hls2", "hls3"];
    for (const k of keys) {
      const raw = obj[k];
      if (!raw || typeof raw !== "string") continue;
      const full = absolutizeUrl(raw, usedOrigin);
      if (!full || seen[full]) continue;
      seen[full] = true;
      const headers = {
        "User-Agent": DEFAULT_UA,
        Referer: `${usedOrigin}/`,
      };
      try {
        const probe = await providerContext.axios.get<string>(full, {
          headers,
          signal,
          timeout: 8000,
        });
        const body = typeof probe.data === "string" ? probe.data : "";
        if (!body.trim().startsWith("#EXTM3U")) continue;
      } catch {
        continue;
      }
      out.push({
        server: `VidHide (${k.toUpperCase()})`,
        link: full,
        type: "m3u8",
        ...(quality ? { quality } : {}),
        headers,
      });
    }
    if (out.length > 0) break;
  }

  return out;
}

// Pure-JS decoder for VOE's obfuscated <script type="application/json"> blob.
function rot13(s: string): string {
  return s.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

function decodeVoeBlob(raw: string): string {
  try {
    let s = rot13(raw);
    for (const tok of ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]) {
      s = s.split(tok).join("");
    }
    s = decodeBase64(s);
    let shifted = "";
    for (let i = 0; i < s.length; i++) {
      shifted += String.fromCharCode(s.charCodeAt(i) - 3);
    }
    const rev = shifted.split("").reverse().join("");
    const jsonStr = decodeBase64(rev);
    const parsed = JSON.parse(jsonStr);
    const src = parsed?.source || parsed?.direct_access_url || "";
    return typeof src === "string" && /^https?:\/\//i.test(src) ? src : "";
  } catch {
    return "";
  }
}

async function resolveVoe(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const filecode = rawUrl
    .split("voe.sx/")
    .pop()
    ?.split(/[?#&]/)[0]
    ?.replace(/^e\//, "")
    .trim();
  if (!filecode) return [];
  let embedUrl = `https://voe.sx/e/${filecode}`;

  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": DEFAULT_UA,
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  let html = typeof res.data === "string" ? res.data : "";
  if (!html || /ddos-guard|checking your browser/i.test(html)) return [];

  const redir = /window\.location\.href\s*=\s*['"](https?:\/\/[^'"]+)['"]/i.exec(html);
  if (redir?.[1]) {
    embedUrl = redir[1];
    const res2 = await providerContext.axios.get<string>(embedUrl, {
      headers: { "User-Agent": DEFAULT_UA, Referer: "https://voe.sx/" },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    if (typeof res2.data === "string" && res2.data) {
      html = res2.data;
    }
  }

  let origin = "https://voe.sx";
  try {
    origin = new URL(embedUrl).origin;
  } catch {}

  // 1. Modern VOE obfuscated JSON script tag
  const blobMatch = /<script[^>]+type=["']application\/json["'][^>]*>\s*\[\s*"([^"]+)"\s*\]\s*<\/script>/i.exec(
    html
  );
  if (blobMatch?.[1]) {
    const decoded = decodeVoeBlob(blobMatch[1]);
    if (decoded) {
      return [
        {
          server: "VoeStream (HLS)",
          link: decoded,
          type: /\.m3u8/i.test(decoded) ? "m3u8" : "mp4",
          ...(quality ? { quality } : {}),
          headers: { "User-Agent": DEFAULT_UA, Referer: `${origin}/` },
        },
      ];
    }
  }

  // 2. Fallback: plain m3u8/mp4 URL in HTML
  const m3 = /https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/i.exec(html);
  if (m3?.[0]) {
    return [
      {
        server: "VoeStream (HLS)",
        link: m3[0].replace(/\\\//g, "/"),
        type: "m3u8",
        ...(quality ? { quality } : {}),
        headers: { "User-Agent": DEFAULT_UA, Referer: `${origin}/` },
      },
    ];
  }
  return [];
}

function serverBucket(server: string): string {
  const l = server.toLowerCase();
  if (l.includes("vidhide")) return "vidhide";
  if (l.includes("voe")) return "voe";
  return "other";
}

export const getStream = async function ({
  link,
  signal,
  providerContext,
}: {
  link: string;
  type: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<Stream[]> {
  const siteUrl = await getSiteUrl(providerContext);
  let mname = "";
  let mid = "";
  let pageUrl = `${siteUrl}/`;

  try {
    const parsed = JSON.parse(link);
    mname = String(parsed?.mname || "").trim();
    mid = String(parsed?.mid || "").trim();
    if (parsed?.url) pageUrl = absolutizeUrl(String(parsed.url), siteUrl);
  } catch {
    if (/^https?:\/\//i.test(link)) pageUrl = link;
  }

  // Only fetch detail page if mname/mid are missing (/get-doods requires NO CSRF cookie)
  if ((!mname || !mid) && pageUrl) {
    try {
      const pageRes = await providerContext.axios.get<string>(pageUrl, {
        headers: {
          "User-Agent": DEFAULT_UA,
          Accept: "text/html,application/xhtml+xml",
          Referer: `${siteUrl}/`,
        },
        signal,
        timeout: REQUEST_TIMEOUT_MS,
      });
      const html = typeof pageRes.data === "string" ? pageRes.data : "";
      if (!mname) mname = /var\s+movieName\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1] || "";
      if (!mid) mid = /var\s+movieId\s*=\s*['"]?(\d+)['"]?/.exec(html)?.[1] || "";
    } catch (err) {
      throwProviderError("TheNextPlanet", "stream", redactError(err));
    }
  }

  if (!mname || !mid) {
    throwProviderError("TheNextPlanet", "stream", "Missing movie identifier");
  }

  let resp: DoodsResponse = {};
  try {
    const apiRes = await providerContext.axios.post<DoodsResponse>(
      `${siteUrl}/get-doods`,
      { mname, mid },
      {
        headers: {
          "User-Agent": DEFAULT_UA,
          "Content-Type": "application/json",
          Accept: "application/json",
          Referer: pageUrl,
          Origin: siteUrl,
        },
        signal,
        timeout: REQUEST_TIMEOUT_MS,
      }
    );
    resp = apiRes.data || {};
  } catch (err) {
    throwProviderError("TheNextPlanet", "api", redactError(err));
  }

  const d = resp?.data;
  if (!d) {
    throwProviderError(
      "TheNextPlanet",
      "stream",
      "No direct streaming links available for this title (webseries use ad-shortener zip downloads only)."
    );
  }

  const candidates: { url: string; quality: string }[] = [];
  const pushBucket = (bucket: "FHD" | "HQ" | "LQ" | "HEVC") => {
    const raw = d[bucket];
    if (!raw || typeof raw !== "string") return;
    const q = normalizeQualityLabel(bucket);
    for (const part of raw.split(",")) {
      const u = part.trim();
      if (u && /^https?:\/\//i.test(u)) {
        candidates.push({ url: u, quality: q });
      }
    }
  };
  pushBucket("FHD");
  pushBucket("HQ");
  pushBucket("LQ");
  pushBucket("HEVC");

  if (candidates.length === 0) {
    throwProviderError("TheNextPlanet", "stream", "No stream URLs returned by /get-doods");
  }

  const preferredServer = await getSetting<string>(providerContext, "preferredServer", "auto");
  const preferredQuality = await getSetting<string>(providerContext, "preferredQuality", "auto");

  const streams: Stream[] = [];
  const seen: Record<string, boolean> = {};
  const pushAll = (items: Stream[]) => {
    for (const s of items) {
      if (!s.link || seen[s.link]) continue;
      seen[s.link] = true;
      streams.push(s);
    }
  };

  for (const c of candidates.slice(0, 8)) {
    const lower = c.url.toLowerCase();
    try {
      if (lower.includes("vidhide")) {
        pushAll(await resolveVidHide(providerContext, c.url, c.quality, siteUrl, signal));
      } else if (lower.includes("voe.sx")) {
        pushAll(await resolveVoe(providerContext, c.url, c.quality, signal));
      } else if (/\.(m3u8|mp4)(\?|$)/i.test(lower)) {
        pushAll([
          {
            server: "Direct",
            link: c.url,
            type: /\.m3u8/i.test(lower) ? "m3u8" : "mp4",
            ...(c.quality ? { quality: c.quality } : {}),
            headers: { "User-Agent": DEFAULT_UA },
          },
        ]);
      }
    } catch {
      // Skip failing individual mirror
    }
  }

  if (streams.length === 0) {
    throwProviderError(
      "TheNextPlanet",
      "stream",
      "Upstream VidHide file expired/deleted and VoeStream is blocked on this network."
    );
  }

  streams.sort((a, b) => {
    if (preferredServer !== "auto") {
      const aM = serverBucket(a.server) === preferredServer ? 1 : 0;
      const bM = serverBucket(b.server) === preferredServer ? 1 : 0;
      if (aM !== bM) return bM - aM;
    }
    if (preferredQuality !== "auto") {
      const aQ = a.quality === preferredQuality ? 1 : 0;
      const bQ = b.quality === preferredQuality ? 1 : 0;
      if (aQ !== bQ) return bQ - aQ;
    }
    return qualityScore(b.quality) - qualityScore(a.quality);
  });

  return streams;
};
