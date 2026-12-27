import { ProviderContext, Stream, TextTracks } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  getSetting,
  getSiteUrl,
  getUa,
  isShortenerOrGateUrl,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

interface DgtSource {
  server?: string;
  kind?: string;
  show_embed?: boolean;
  show_download?: boolean;
  embed?: string;
  download?: string;
  rank_embed?: number;
  rank_download?: number;
}

interface WatchResponse {
  gated?: boolean;
  gate?: string;
  hours?: number;
  sources?: DgtSource[];
  message?: string;
}

function detectStreamType(url: string): string {
  const lower = url.toLowerCase();
  if (/\.m3u8(\?|$)/i.test(lower)) return "m3u8";
  if (/\.mpd(\?|$)/i.test(lower)) return "mpd";
  if (/\.mkv(\?|$)/i.test(lower)) return "mkv";
  return "mp4";
}

function isDirectMediaCandidate(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (isShortenerOrGateUrl(url)) return false;
  const lower = url.toLowerCase();
  if (/^https?:\/\/[^/]*hubcloud\.[^/]+\/(?:drive|video)\//i.test(url)) return false;
  if (/^https?:\/\/[^/]*gdflix\.[^/]+\/file\//i.test(url)) return false;
  if (/^https?:\/\/[^/]*filepress\.[^/]+\/file\//i.test(url)) return false;
  if (lower.indexOf("mega.nz/file/") >= 0) return false;
  if (lower.indexOf("/e/") >= 0 && !/\.(m3u8|mp4|mkv|mpd)(\?|$)/i.test(lower)) return false;
  return true;
}

function extractQuality(text: string): string | undefined {
  const m = /\b(2160|1080|720|480|360)p?\b/i.exec(text || "");
  return m ? m[1] : undefined;
}

function qualityScore(q?: string): number {
  const n = parseInt(q || "0", 10);
  return Number.isNaN(n) ? 0 : n;
}

// Pure-string Dean Edwards p,a,c,k,e,d unpacker (zero eval, Hermes-safe).
function unpackPacker(source: string): string | null {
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
      const unpacked = payload.replace(/\b\w+\b/g, (word) => dict[word] ?? word);
      if (
        unpacked.includes("m3u8") ||
        unpacked.includes(".mp4") ||
        unpacked.includes("hls") ||
        unpacked.includes("links") ||
        unpacked.includes("sources")
      ) {
        return unpacked;
      }
    } catch {
      // continue scanning
    }
  }
  return null;
}

function extractSubtitles(text: string, baseUrl: string): TextTracks {
  const out: TextTracks = [];
  const seen: Record<string, boolean> = {};
  const re = /"file"\s*:\s*"([^"]+\.(?:vtt|srt))"(?:[^}]*"label"\s*:\s*"([^"]*)")?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const uri = absolutizeUrl(m[1].replace(/\\\//g, "/"), baseUrl);
    if (!uri || seen[uri]) continue;
    seen[uri] = true;
    const label = m[2] || "Subtitle";
    out.push({
      title: label,
      language: label.slice(0, 2).toLowerCase() || "en",
      type: uri.toLowerCase().includes(".srt") ? "application/x-subrip" : "text/vtt",
      uri,
    });
  }
  return out;
}

function extractStreamsFromText(
  text: string,
  embedUrl: string,
  serverLabel: string,
  ua: string
): Stream[] {
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};
  const origin = (() => {
    try {
      return new URL(embedUrl).origin;
    } catch {
      return embedUrl;
    }
  })();
  const subtitles = extractSubtitles(text, embedUrl);

  const push = (rawUrl: string, suffix?: string) => {
    const clean = absolutizeUrl(rawUrl.replace(/\\\//g, "/").trim(), embedUrl);
    if (!clean || seen[clean] || !isDirectMediaCandidate(clean)) return;
    seen[clean] = true;
    const q = extractQuality(clean) || extractQuality(serverLabel);
    out.push({
      server: suffix ? `${serverLabel} (${suffix})` : serverLabel,
      link: clean,
      type: detectStreamType(clean),
      ...(q ? { quality: q } : {}),
      headers: {
        "User-Agent": ua,
        Referer: `${origin}/`,
        Origin: origin,
      },
      ...(subtitles.length > 0 ? { subtitles } : {}),
    });
  };

  // 1. VidHide/EarnVids links = { hls2, hls3, hls4 }
  const linkMatch = /links\s*=\s*(\{[^}]*\})/.exec(text);
  if (linkMatch) {
    const re = /"(hls\d|mp4\d?)"\s*:\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(linkMatch[1])) !== null) {
      push(m[2], m[1].toUpperCase());
    }
  }

  // 2. JWPlayer / Video.js sources: [{ file: "...", label: "..." }]
  const fileRe = /["']?(?:file|src)["']?\s*:\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4|mkv|txt)(?:\?[^"']*)?)["']/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fileRe.exec(text)) !== null) {
    push(fm[1]);
  }

  // 3. Direct m3u8 / mp4 / mkv URLs anywhere in unpacked script
  if (out.length === 0) {
    const urlRe = /https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4|mkv)(?:\?[^"'\s<>\\]*)?/gi;
    let um: RegExpExecArray | null;
    let count = 0;
    while ((um = urlRe.exec(text)) !== null && count < 4) {
      push(um[0]);
      count++;
    }
  }

  return out;
}

async function resolveHubCloud(
  providerContext: ProviderContext,
  pageUrl: string,
  serverLabel: string,
  ua: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const res = await providerContext.axios.get<string>(pageUrl, {
    headers: { "User-Agent": ua, Referer: pageUrl },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  let targetHtml = html;
  let targetRef = pageUrl;
  const varUrl = /var\s+url\s*=\s*["'](https?:\/\/[^"']+)["']/i.exec(html);
  const btn = /<a[^>]+id=["']download["'][^>]+href=["'](https?:\/\/[^"']+)["']/i.exec(html);
  const nextUrl = varUrl?.[1] || btn?.[1];
  if (nextUrl && nextUrl.indexOf("hubcloud.php") >= 0) {
    const res2 = await providerContext.axios.get<string>(nextUrl, {
      headers: { "User-Agent": ua, Referer: pageUrl },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    if (typeof res2.data === "string" && res2.data) {
      targetHtml = res2.data;
      targetRef = nextUrl;
    }
  }

  const $ = providerContext.cheerio.load(targetHtml);
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const label = $(el).text().replace(/\s+/g, " ").trim();
    if (!href || !/^https?:\/\//i.test(href)) return;
    const pd = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(href);
    const finalUrl = pd ? `https://pixeldrain.dev/api/file/${pd[1]}` : href;
    if (seen[finalUrl] || !isDirectMediaCandidate(finalUrl)) return;
    if (
      /fsl|10gbps|pixeldrain|r2\.dev|workers\.dev|zipdisk|cdn|download|server/i.test(label) ||
      /\.(mp4|mkv|m3u8)(\?|$)/i.test(finalUrl)
    ) {
      seen[finalUrl] = true;
      const q = extractQuality(label) || extractQuality(serverLabel);
      out.push({
        server: `${serverLabel} - ${label || "Direct"}`,
        link: finalUrl,
        type: detectStreamType(finalUrl),
        ...(q ? { quality: q } : {}),
        headers: { "User-Agent": ua, Referer: targetRef },
      });
    }
  });
  return out;
}

async function resolveGdFlix(
  providerContext: ProviderContext,
  pageUrl: string,
  serverLabel: string,
  ua: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const res = await providerContext.axios.get<string>(pageUrl, {
    headers: { "User-Agent": ua, Referer: pageUrl },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  const $ = providerContext.cheerio.load(html);
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const label = $(el).text().replace(/\s+/g, " ").trim();
    if (!href || !/^https?:\/\//i.test(href)) return;
    const pd = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(href);
    const finalUrl = pd ? `https://pixeldrain.dev/api/file/${pd[1]}` : href;
    if (seen[finalUrl] || !isDirectMediaCandidate(finalUrl)) return;
    if (
      /instant|fast|cloud|pixeldrain|direct|r2|download/i.test(label) ||
      /\.(mp4|mkv|m3u8)(\?|$)/i.test(finalUrl)
    ) {
      seen[finalUrl] = true;
      const q = extractQuality(label) || extractQuality(serverLabel);
      out.push({
        server: `${serverLabel} - ${label || "Direct"}`,
        link: finalUrl,
        type: detectStreamType(finalUrl),
        ...(q ? { quality: q } : {}),
        headers: { "User-Agent": ua, Referer: pageUrl },
      });
    }
  });
  return out;
}

async function resolveEmbedOrHost(
  providerContext: ProviderContext,
  rawUrl: string,
  serverLabel: string,
  siteUrl: string,
  ua: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const url = absolutizeUrl(rawUrl, siteUrl);
  if (!url || isShortenerOrGateUrl(url)) return [];

  // Direct pixeldrain file page
  const pd = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(url);
  if (pd) {
    return [
      {
        server: serverLabel,
        link: `https://pixeldrain.dev/api/file/${pd[1]}`,
        type: "mp4",
        headers: { "User-Agent": ua },
      },
    ];
  }

  // Already a direct media URL
  if (/\.(m3u8|mp4|mkv|mpd)(\?|$)/i.test(url)) {
    const q = extractQuality(url) || extractQuality(serverLabel);
    return [
      {
        server: serverLabel,
        link: url,
        type: detectStreamType(url),
        ...(q ? { quality: q } : {}),
        headers: { "User-Agent": ua, Referer: `${siteUrl}/` },
      },
    ];
  }

  if (/hubcloud/i.test(url)) {
    return resolveHubCloud(providerContext, url, serverLabel, ua, signal);
  }
  if (/gdflix/i.test(url)) {
    return resolveGdFlix(providerContext, url, serverLabel, ua, signal);
  }

  // Generic embed page (VidHide / EarnVids / StreamWish / Filelions / ZephyrFlick / AS-CDN)
  const res = await providerContext.axios.get<string>(url, {
    headers: {
      "User-Agent": ua,
      Accept: "text/html,application/xhtml+xml,application/json",
      Referer: `${siteUrl}/`,
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  const unpacked = unpackPacker(html);
  const streams = unpacked
    ? extractStreamsFromText(unpacked, url, serverLabel, ua)
    : [];
  if (streams.length > 0) return streams;

  // Try raw HTML/JS extraction (handles non-packed players like JW/Plyr/HLS)
  return extractStreamsFromText(html, url, serverLabel, ua);
}

async function callWatchApi(
  providerContext: ProviderContext,
  siteUrl: string,
  postId: number,
  episodeId: number,
  pageUrl: string,
  ua: string,
  cookies: string,
  signal?: AbortSignal
): Promise<WatchResponse> {
  const headers: Record<string, string> = {
    "User-Agent": ua,
    "Content-Type": "application/json",
    Accept: "application/json",
    Referer: pageUrl || `${siteUrl}/`,
    Origin: siteUrl,
  };
  if (cookies) headers.Cookie = cookies;

  const res = await providerContext.axios.post<WatchResponse>(
    `${siteUrl}/wp-json/dgt/v1/watch`,
    { post_id: postId, episode_id: episodeId },
    { headers, signal, timeout: REQUEST_TIMEOUT_MS }
  );
  return res.data || {};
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
  const siteUrl = await getSiteUrl(providerContext);
  const defaultUa = getUa(providerContext);

  let postId = 0;
  let episodeId = 0;
  let pageUrl = `${siteUrl}/`;

  try {
    const parsed = JSON.parse(link);
    postId = Number(parsed?.post_id) || 0;
    episodeId = Number(parsed?.episode_id) || 0;
    if (parsed?.url) pageUrl = absolutizeUrl(String(parsed.url), siteUrl);
  } catch {
    if (/^https?:\/\//i.test(link)) {
      pageUrl = link;
      try {
        const res = await providerContext.axios.get<string>(pageUrl, {
          headers: { "User-Agent": defaultUa, Referer: `${siteUrl}/` },
          signal,
          timeout: REQUEST_TIMEOUT_MS,
        });
        const $ = providerContext.cheerio.load(typeof res.data === "string" ? res.data : "");
        postId = parseInt($("#dgt-watch").attr("data-title") || "0", 10) || 0;
        episodeId = parseInt($("#dgt-watch").attr("data-term") || "0", 10) || 0;
      } catch (err) {
        throwProviderError("AnimeDekho", "stream", redactError(err));
      }
    }
  }

  if (!postId) {
    throwProviderError("AnimeDekho", "stream", "Missing title ID for playback");
  }

  let savedCookies = await getSetting<string>(providerContext, "unlockCookies", "");
  let savedUa = await getSetting<string>(providerContext, "unlockUa", defaultUa);
  const savedAt = await getSetting<number>(providerContext, "unlockAt", 0);
  if (savedAt && Date.now() - savedAt > 23.5 * 3600 * 1000) {
    savedCookies = "";
  }

  let watchData: WatchResponse;
  try {
    watchData = await callWatchApi(
      providerContext,
      siteUrl,
      postId,
      episodeId,
      pageUrl,
      savedUa || defaultUa,
      savedCookies,
      signal
    );
  } catch (err) {
    throwProviderError("AnimeDekho", "watch", redactError(err));
  }

  // Handle 24-hour ad-skip gate via single interactive WebView unlock
  if (watchData?.gated && watchData?.gate) {
    if (typeof providerContext.openWebView !== "function") {
      throwProviderError(
        "AnimeDekho",
        "unlock",
        "Requires a 24-hour ad-skip verification in Vega's WebView."
      );
    }

    const gateUrl = absolutizeUrl(watchData.gate, siteUrl);
    let wvResult: any;
    try {
      wvResult = await providerContext.openWebView(gateUrl, {
        title: "Unlock AnimeDekho (24h Access)",
        description:
          "Complete the ad-skip verification once to unlock AnimeDekho streams for 24 hours.",
        headers: { Referer: pageUrl },
        timeoutMs: 120000,
      });
    } catch (err) {
      throwProviderError(
        "AnimeDekho",
        "unlock",
        `Verification cancelled or failed: ${redactError(err)}`
      );
    }

    savedUa = wvResult?.userAgent || defaultUa;
    savedCookies = wvResult?.cookies || "";
    if (savedCookies && providerContext.kvStore) {
      await providerContext.kvStore.set("unlockCookies", savedCookies);
      await providerContext.kvStore.set("unlockUa", savedUa);
      await providerContext.kvStore.set("unlockAt", Date.now());
    }

    try {
      watchData = await callWatchApi(
        providerContext,
        siteUrl,
        postId,
        episodeId,
        pageUrl,
        savedUa,
        savedCookies,
        signal
      );
    } catch (err) {
      throwProviderError("AnimeDekho", "watch", redactError(err));
    }

    if (watchData?.gated) {
      throwProviderError(
        "AnimeDekho",
        "unlock",
        "Still locked. Please finish the 24-hour verification in the browser window and try again."
      );
    }
  }

  const rawSources = Array.isArray(watchData?.sources) ? watchData.sources : [];
  if (rawSources.length === 0) {
    throwProviderError(
      "AnimeDekho",
      "stream",
      "No streaming sources returned for this title."
    );
  }

  const preferredServer = await getSetting<string>(providerContext, "preferredServer", "auto");
  const preferredQuality = await getSetting<string>(providerContext, "preferredQuality", "auto");

  interface Candidate {
    url: string;
    label: string;
    kind: "embed" | "download";
    rank: number;
  }
  const candidates: Candidate[] = [];

  for (const s of rawSources) {
    const label = (s.server || "Server").trim();
    if (s.kind === "embed" && s.show_embed !== false && s.embed) {
      candidates.push({
        url: s.embed,
        label,
        kind: "embed",
        rank: typeof s.rank_embed === "number" ? s.rank_embed : 50,
      });
    }
    if (s.show_download !== false && s.download) {
      candidates.push({
        url: s.download,
        label: `${label} DL`,
        kind: "download",
        rank: typeof s.rank_download === "number" ? s.rank_download : 60,
      });
    }
  }

  candidates.sort((a, b) => {
    const prefKind = isDownload || preferredServer === "download" ? "download" : "embed";
    const aMatch = a.kind === prefKind ? 1 : 0;
    const bMatch = b.kind === prefKind ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return a.rank - b.rank;
  });

  const streams: Stream[] = [];
  const seenLinks: Record<string, boolean> = {};
  const activeUa = savedUa || defaultUa;

  for (const cand of candidates.slice(0, 8)) {
    try {
      const resolved = await resolveEmbedOrHost(
        providerContext,
        cand.url,
        cand.label,
        siteUrl,
        activeUa,
        signal
      );
      for (const st of resolved) {
        if (!st.link || seenLinks[st.link]) continue;
        seenLinks[st.link] = true;
        streams.push(st);
      }
    } catch {
      // Skip failing individual host; continue trying remaining sources
    }
  }

  if (streams.length === 0) {
    throwProviderError(
      "AnimeDekho",
      "stream",
      "Could not extract a direct playable stream from unlocked servers."
    );
  }

  streams.sort((a, b) => {
    if (preferredQuality !== "auto") {
      const aExact = a.quality === preferredQuality ? 1 : 0;
      const bExact = b.quality === preferredQuality ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }
    const aHls = a.type === "m3u8" ? 1 : 0;
    const bHls = b.type === "m3u8" ? 1 : 0;
    if (aHls !== bHls) return bHls - aHls;
    return qualityScore(b.quality) - qualityScore(a.quality);
  });

  return streams;
};
