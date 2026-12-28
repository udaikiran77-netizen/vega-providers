import { ProviderContext, Stream } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  DEFAULT_UA,
  extractCsrfToken,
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
  const embedUrl = `https://minochinos.com/embed/${filecode}`;

  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": DEFAULT_UA,
      Referer: `${siteUrl}/`,
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html || /no longer available|expired|deleted/i.test(html)) return [];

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
    const keys = ["hls3", "hls4", "hls2"];
    for (const k of keys) {
      const raw = obj[k];
      if (!raw || typeof raw !== "string") continue;
      const full = absolutizeUrl(raw, "https://minochinos.com");
      if (!full || seen[full]) continue;
      seen[full] = true;
      const headers = {
        "User-Agent": DEFAULT_UA,
        Referer: "https://minochinos.com/",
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

async function resolveVoe(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const filecode = rawUrl.split("voe.sx/").pop()?.split(/[?#&]/)[0]?.replace(/^e\//, "").trim();
  if (!filecode) return [];
  const embedUrl = `https://voe.sx/e/${filecode}`;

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
    const res2 = await providerContext.axios.get<string>(redir[1], {
      headers: { "User-Agent": DEFAULT_UA, Referer: embedUrl },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    if (typeof res2.data === "string" && res2.data) {
      html = res2.data;
    }
  }
  const m3 = /https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/i.exec(html);
  if (m3?.[0]) {
    return [
      {
        server: "VoeStream (HLS)",
        link: m3[0].replace(/\\\//g, "/"),
        type: "m3u8",
        ...(quality ? { quality } : {}),
        headers: { "User-Agent": DEFAULT_UA, Referer: embedUrl },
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

  let csrfCookie = "";
  let csrfHeader = "";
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
    const tok = extractCsrfToken(pageRes.headers as Record<string, any>, html);
    csrfCookie = tok.csrfCookie;
    csrfHeader = tok.csrfHeader;
    if (!mname) mname = /var\s+movieName\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1] || "";
    if (!mid) mid = /var\s+movieId\s*=\s*['"]?(\d+)['"]?/.exec(html)?.[1] || "";
  } catch (err) {
    throwProviderError("TheNextPlanet", "stream", redactError(err));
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
          ...(csrfHeader ? { "X-CSRFToken": csrfHeader } : {}),
          ...(csrfCookie ? { Cookie: csrfCookie } : {}),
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
      "Could not resolve a live stream (upstream files may be expired or removed)."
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
