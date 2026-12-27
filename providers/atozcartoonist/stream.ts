import { ProviderContext, Stream } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  DEFAULT_UA,
  extractQuality,
  getSetting,
  qualityScore,
  REQUEST_TIMEOUT_MS,
} from "./config";

interface SourceEntry {
  url: string;
  label?: string;
  quality?: string;
}

function detectStreamType(url: string): string {
  const lower = url.toLowerCase();
  if (/\.m3u8(\?|$)/i.test(lower)) return "m3u8";
  if (/\.mpd(\?|$)/i.test(lower)) return "mpd";
  // Vega/ExoPlayer expects "mp4" for progressive containers (including MKV sniffed from headers).
  return "mp4";
}

function extractIdParam(url: string): string {
  const m = /[?&]id=([A-Za-z0-9_-]+)/.exec(url);
  return m?.[1] || "";
}

// Pure-string Dean Edwards p,a,c,k,e,d unpacker (zero eval, Hermes-safe).
function unpackPacker(source: string): string[] {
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

async function resolveLuluStream(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string | undefined,
  signal?: AbortSignal
): Promise<Stream[]> {
  let embedUrl = rawUrl;
  const wrapperId = extractIdParam(rawUrl);
  if (rawUrl.toLowerCase().includes("links.atozcartoonist.com") && wrapperId) {
    embedUrl = `https://lulustream.com/e/${wrapperId}`;
  } else if (rawUrl.toLowerCase().includes("luluvid.com")) {
    embedUrl = rawUrl.replace(/luluvid\.com/i, "lulustream.com");
  }

  // Always use the exact same DEFAULT_UA on both embed fetch and CDN playback headers:
  // tnmr.org binds the HLS token to User-Agent and returns 403 if ExoPlayer/OkHttp UA differs.
  const ua = DEFAULT_UA;
  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": ua,
      Referer: "https://links.atozcartoonist.com/",
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html || /no longer available|deleted|expired/i.test(html)) return [];

  const texts = [html, ...unpackPacker(html)];
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};
  const playHeaders = {
    "User-Agent": ua,
    // Do NOT send Origin header: tnmr.org rejects requests containing Origin with HTTP 403.
    Referer: "https://lulustream.com/",
  };

  for (const t of texts) {
    const matches =
      t.match(/https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/gi) || [];
    for (const raw of matches) {
      const m3u8 = raw.replace(/\\\//g, "/");
      if (seen[m3u8]) continue;
      seen[m3u8] = true;

      // Verify playlist actually serves #EXTM3U with the exact playback headers
      try {
        const probe = await providerContext.axios.get<string>(m3u8, {
          headers: playHeaders,
          signal,
          timeout: 8000,
        });
        const body = typeof probe.data === "string" ? probe.data : "";
        if (!body.trim().startsWith("#EXTM3U")) continue;
      } catch {
        continue;
      }

      out.push({
        server: "LuluStream (Multi-Audio HLS)",
        link: m3u8,
        type: "m3u8",
        ...(quality ? { quality } : { quality: "720" }),
        headers: playHeaders,
      });
    }
    if (out.length > 0) break;
  }
  return out;
}

async function resolveStreamWish(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string | undefined,
  signal?: AbortSignal
): Promise<Stream[]> {
  let embedUrl = rawUrl;
  const wrapperId = extractIdParam(rawUrl);
  if (rawUrl.toLowerCase().includes("links.atozcartoonist.com") && wrapperId) {
    embedUrl = `https://swhoi.com/e/${wrapperId}`;
  }

  const ua = DEFAULT_UA;
  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": ua,
      Referer: "https://links.atozcartoonist.com/",
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html || /no longer available|deleted|expired/i.test(html)) return [];

  const texts = [...unpackPacker(html), html];
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};
  let origin = "https://swhoi.com";
  try {
    origin = new URL(embedUrl).origin;
  } catch {}

  for (const t of texts) {
    const matches =
      t.match(/https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/gi) || [];
    for (const raw of matches) {
      const m3u8 = raw.replace(/\\\//g, "/");
      if (seen[m3u8]) continue;
      seen[m3u8] = true;
      out.push({
        server: "StreamWish (HLS)",
        link: m3u8,
        type: "m3u8",
        ...(quality ? { quality } : {}),
        headers: {
          "User-Agent": ua,
          Referer: `${origin}/`,
        },
      });
    }
    if (out.length > 0) break;
  }
  return out;
}

async function resolveGoogleDrive(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string | undefined,
  signal?: AbortSignal
): Promise<Stream[]> {
  let fileId = extractIdParam(rawUrl);
  if (!fileId) {
    const m = /drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/i.exec(rawUrl);
    fileId = m?.[1] || "";
  }
  if (!fileId) return [];
  const dlUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
    fileId
  )}&export=download&confirm=t`;
  const headers = { "User-Agent": DEFAULT_UA };

  // Quick range check to drop quota/HTML error pages before sending to player
  try {
    const probe = await providerContext.axios.get(dlUrl, {
      headers: { ...headers, Range: "bytes=0-15" },
      responseType: "arraybuffer",
      signal,
      timeout: 8000,
    });
    const ct = String(probe.headers?.["content-type"] || "");
    if (/text\/html/i.test(ct)) return [];
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 403 || status === 404 || status === 410 || status === 429) {
      return [];
    }
  }

  return [
    {
      server: "GoogleDrive (Direct)",
      link: dlUrl,
      // Use "mp4" instead of "mkv" so ExoPlayer/Vega uses ProgressiveMediaSource
      // and sniffs the Matroska/MP4 container bytes automatically.
      type: "mp4",
      ...(quality ? { quality } : {}),
      headers,
    },
  ];
}

async function resolveGdFlix(
  providerContext: ProviderContext,
  pageUrl: string,
  quality: string | undefined,
  signal?: AbortSignal
): Promise<Stream[]> {
  const ua = DEFAULT_UA;
  const res = await providerContext.axios.get<string>(pageUrl, {
    headers: {
      "User-Agent": ua,
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  const $ = providerContext.cheerio.load(html);
  const titleText = $("title").text() || "";
  const resolvedQ = quality || extractQuality(titleText);
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};

  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const label = $(el).text().replace(/\s+/g, " ").trim();
    if (!href || !/^https?:\/\//i.test(href)) return;

    // PixelDrain /u/<id> -> direct /api/file/<id>
    const pdMatch = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(href);
    if (pdMatch) {
      const apiUrl = `https://pixeldrain.dev/api/file/${pdMatch[1]}`;
      if (seen[apiUrl]) return;
      seen[apiUrl] = true;
      out.push({
        server: "GDFlix - PixelDrain",
        link: apiUrl,
        type: "mp4",
        ...(resolvedQ ? { quality: resolvedQ } : {}),
        headers: { "User-Agent": ua },
      });
      return;
    }

    if (
      /\.(mp4|mkv|m3u8)(\?|$)/i.test(href) &&
      !/gdflix\.|goflix\.|telegram|t\.me|filesgram/i.test(href)
    ) {
      if (seen[href]) return;
      seen[href] = true;
      out.push({
        server: `GDFlix - ${label || "Direct"}`,
        link: href,
        type: detectStreamType(href),
        ...(resolvedQ ? { quality: resolvedQ } : {}),
        headers: { "User-Agent": ua },
      });
    }
  });

  return out;
}

async function resolveVoeStream(
  providerContext: ProviderContext,
  rawUrl: string,
  quality: string | undefined,
  signal?: AbortSignal
): Promise<Stream[]> {
  let embedUrl = rawUrl;
  const wrapperId = extractIdParam(rawUrl);
  if (rawUrl.toLowerCase().includes("links.atozcartoonist.com") && wrapperId) {
    embedUrl = `https://voe.sx/e/${wrapperId}`;
  }

  const ua = DEFAULT_UA;
  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": ua,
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
      headers: { "User-Agent": ua, Referer: embedUrl },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    if (typeof res2.data === "string" && res2.data) {
      html = res2.data;
      embedUrl = redir[1];
    }
  }

  const m3u8Match =
    /https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/i.exec(html);
  if (m3u8Match?.[0]) {
    const url = m3u8Match[0].replace(/\\\//g, "/");
    return [
      {
        server: "VoeStream (HLS)",
        link: url,
        type: "m3u8",
        ...(quality ? { quality } : {}),
        headers: { "User-Agent": ua, Referer: embedUrl },
      },
    ];
  }
  return [];
}

function serverBucket(server: string): string {
  const l = server.toLowerCase();
  if (l.includes("lulu")) return "lulustream";
  if (l.includes("streamwish")) return "streamwish";
  if (l.includes("pixeldrain")) return "pixeldrain";
  if (l.includes("googledrive") || l.includes("gdrive")) return "gdrive";
  if (l.includes("voe")) return "voestream";
  return "other";
}

export const getStream = async function ({
  link,
  signal,
  providerContext,
  isDownload,
}: {
  link: string;
  type: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<Stream[]> {
  let sources: SourceEntry[] = [];

  try {
    const parsed = JSON.parse(link);
    if (Array.isArray(parsed?.sources)) {
      sources = parsed.sources;
    }
  } catch {
    if (/^https?:\/\//i.test(link)) {
      sources = [{ url: link }];
    }
  }

  if (sources.length === 0) {
    throwProviderError("AtoZCartoonist", "stream", "No source links found for this item");
  }

  const preferredServer = await getSetting<string>(providerContext, "preferredServer", "auto");
  const preferredQuality = await getSetting<string>(providerContext, "preferredQuality", "auto");

  const streams: Stream[] = [];
  const seenLinks: Record<string, boolean> = {};

  const pushAll = (items: Stream[]) => {
    for (const s of items) {
      if (!s.link || seenLinks[s.link]) continue;
      seenLinks[s.link] = true;
      streams.push(s);
    }
  };

  for (const src of sources.slice(0, 10)) {
    const url = (src?.url || "").trim();
    if (!url) continue;
    const lower = url.toLowerCase();
    const q = src.quality || extractQuality(url);

    try {
      if (lower.includes("lulustream") || lower.includes("luluvid")) {
        pushAll(await resolveLuluStream(providerContext, url, q, signal));
      } else if (lower.includes("streamwish") || lower.includes("swhoi")) {
        pushAll(await resolveStreamWish(providerContext, url, q, signal));
      } else if (lower.includes("gdflix")) {
        pushAll(await resolveGdFlix(providerContext, url, q, signal));
      } else if (lower.includes("gdrive") || lower.includes("drive.google.com")) {
        pushAll(await resolveGoogleDrive(providerContext, url, q, signal));
      } else if (lower.includes("voestream") || lower.includes("voe.sx")) {
        pushAll(await resolveVoeStream(providerContext, url, q, signal));
      } else if (/pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.test(url)) {
        const pd = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(url);
        if (pd?.[1]) {
          pushAll([
            {
              server: "PixelDrain",
              link: `https://pixeldrain.dev/api/file/${pd[1]}`,
              type: "mp4",
              ...(q ? { quality: q } : {}),
              headers: { "User-Agent": DEFAULT_UA },
            },
          ]);
        }
      }
    } catch {
      // Continue trying remaining hosts if one mirror fails
    }
  }

  if (streams.length === 0) {
    throwProviderError(
      "AtoZCartoonist",
      "stream",
      "Could not resolve a playable stream (files may have expired or been removed on upstream hosts)."
    );
  }

  const orderScore = (s: Stream): number => {
    const b = serverBucket(s.server);
    if (preferredServer !== "auto" && b === preferredServer) return 100;
    if (isDownload) {
      if (b === "gdrive") return 95;
      if (b === "pixeldrain") return 90;
      if (b === "lulustream") return 60;
      return 50;
    }
    // Prefer verified H.264 LuluStream HLS first, then GoogleDrive (works on all Indian ISPs),
    // then StreamWish/VoeStream, then PixelDrain (which some Indian ISPs throttle/block).
    if (b === "lulustream") return 95;
    if (b === "gdrive") return 90;
    if (b === "streamwish") return 80;
    if (b === "voestream") return 75;
    if (b === "pixeldrain") return 65;
    return 40;
  };

  streams.sort((a, b) => {
    const os = orderScore(b) - orderScore(a);
    if (os !== 0) return os;
    if (preferredQuality !== "auto") {
      const aExact = a.quality === preferredQuality ? 1 : 0;
      const bExact = b.quality === preferredQuality ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }
    return qualityScore(b.quality) - qualityScore(a.quality);
  });

  return streams;
};
