import { ProviderContext, Stream } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  decodeBase64,
  DEFAULT_UA,
  extractQuality,
  getSetting,
  PRO_BASE,
  qualityScore,
  redactError,
  REQUEST_TIMEOUT_MS,
  STREAMS_BASE,
  unpackPacker,
} from "./config";

interface NeozenFile {
  filename?: string;
  fileslug?: string;
  fsize?: string;
}

interface NeozenSourceMeta {
  siteUrl?: string;
  friendlyName?: string;
}

function urlOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

async function fetchStreamKeyFromWatch(
  providerContext: ProviderContext,
  watchUrl: string,
  signal?: AbortSignal
): Promise<string> {
  if (!watchUrl) return "";
  try {
    const res = await providerContext.axios.get<string>(watchUrl, {
      headers: { "User-Agent": DEFAULT_UA, Referer: "https://animesolo.net/" },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    const html = typeof res.data === "string" ? res.data : "";
    const m = /const\s+STREAM_KEY\s*=\s*["']([a-f0-9]+)["']/i.exec(html);
    return m?.[1] || "";
  } catch {
    return "";
  }
}

async function resolveMixDrop(
  providerContext: ProviderContext,
  embedUrl: string,
  quality: string | undefined,
  labelSuffix: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": DEFAULT_UA,
      Referer: "https://stm.theneozen.com/",
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  const texts = [...unpackPacker(html), html];
  const origin = urlOrigin(embedUrl) || "https://mixdrop.ag";
  for (const t of texts) {
    const m = /MDCore\.wurl\s*=\s*["']([^"']+)["']/.exec(t);
    if (!m?.[1]) continue;
    let videoUrl = m[1].trim();
    if (!videoUrl) continue;
    if (videoUrl.startsWith("//")) videoUrl = `https:${videoUrl}`;
    if (!/^https?:\/\//i.test(videoUrl)) continue;

    const headers = {
      "User-Agent": DEFAULT_UA,
      Referer: `${origin}/`,
    };
    try {
      const probe = await providerContext.axios.get(videoUrl, {
        headers: { ...headers, Range: "bytes=0-15" },
        responseType: "arraybuffer",
        signal,
        timeout: 8000,
      });
      const ct = String(probe.headers?.["content-type"] || "");
      if (/text\/html/i.test(ct)) continue;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 403 || status === 404 || status === 410) continue;
    }

    return [
      {
        server: labelSuffix ? `MixDrop · ${labelSuffix}` : "MixDrop (MP4)",
        link: videoUrl,
        type: "mp4",
        ...(quality ? { quality } : {}),
        headers,
      },
    ];
  }
  return [];
}

async function resolveStreamHg(
  providerContext: ProviderContext,
  embedUrl: string,
  quality: string | undefined,
  labelSuffix: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": DEFAULT_UA,
      Referer: "https://stm.theneozen.com/",
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html || /no longer available|deleted|expired/i.test(html)) return [];

  const origin = urlOrigin(embedUrl) || "https://hanerix.com";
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
      const full = raw.startsWith("http")
        ? raw
        : raw.startsWith("//")
          ? `https:${raw}`
          : `${origin}${raw.startsWith("/") ? "" : "/"}${raw}`;
      if (seen[full]) continue;
      seen[full] = true;
      const headers = {
        "User-Agent": DEFAULT_UA,
        Referer: `${origin}/`,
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
        server: labelSuffix
          ? `StreamHG (${k.toUpperCase()}) · ${labelSuffix}`
          : `StreamHG (${k.toUpperCase()})`,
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

async function resolveLuluStream(
  providerContext: ProviderContext,
  embedUrl: string,
  quality: string | undefined,
  labelSuffix: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const res = await providerContext.axios.get<string>(embedUrl, {
    headers: {
      "User-Agent": DEFAULT_UA,
      Referer: "https://stm.theneozen.com/",
      Accept: "text/html,application/xhtml+xml",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html || /no longer available|deleted|expired/i.test(html)) return [];

  const origin = urlOrigin(embedUrl) || "https://luplaylu.com";
  const texts = [html, ...unpackPacker(html)];
  const playHeaders = {
    "User-Agent": DEFAULT_UA,
    // Omit Origin header: LuluStream CDNs return 403 when Origin is sent.
    Referer: `${origin}/`,
  };
  const out: Stream[] = [];
  const seen: Record<string, boolean> = {};

  for (const t of texts) {
    const matches =
      t.match(/https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/gi) || [];
    for (const raw of matches) {
      const m3u8 = raw.replace(/\\\//g, "/");
      if (seen[m3u8]) continue;
      seen[m3u8] = true;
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
        server: labelSuffix
          ? `LuluStream (HLS) · ${labelSuffix}`
          : "LuluStream (HLS)",
        link: m3u8,
        type: "m3u8",
        ...(quality ? { quality } : {}),
        headers: playHeaders,
      });
    }
    if (out.length > 0) break;
  }
  return out;
}

async function resolveVoe(
  providerContext: ProviderContext,
  embedUrl: string,
  quality: string | undefined,
  labelSuffix: string,
  signal?: AbortSignal
): Promise<Stream[]> {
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
      embedUrl = redir[1];
    }
  }
  const m3 = /https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/i.exec(html);
  if (m3?.[0]) {
    return [
      {
        server: labelSuffix ? `VoeStream · ${labelSuffix}` : "VoeStream (HLS)",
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
  if (l.includes("mixdrop")) return "mixdrop";
  if (l.includes("streamhg")) return "streamhg";
  if (l.includes("lulustream")) return "lulustream";
  if (l.includes("voestream")) return "voestream";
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
  let payload: any = null;
  try {
    payload = JSON.parse(link);
  } catch {
    throwProviderError("AnimeSolo", "stream", "Invalid media reference");
  }

  const kind = payload?.kind === "movie" ? "movie" : "tv";
  const tmdbId = String(payload?.tmdbId || "").trim();
  const season = payload?.season ?? 1;
  const episode = payload?.episode ?? 1;
  let key = String(payload?.key || "").trim();

  if (!tmdbId) {
    throwProviderError("AnimeSolo", "stream", "Missing TMDB ID");
  }

  if (!key) {
    key = await fetchStreamKeyFromWatch(providerContext, String(payload?.watchUrl || ""), signal);
  }
  if (!key) {
    throwProviderError("AnimeSolo", "stream", "Could not obtain stream key from AnimeSolo");
  }

  const apiUrl =
    kind === "movie"
      ? `${STREAMS_BASE}/mymovieapi?tmdbid=${encodeURIComponent(tmdbId)}&key=${encodeURIComponent(key)}`
      : `${STREAMS_BASE}/myseriesapi?tmdbid=${encodeURIComponent(tmdbId)}&season=${encodeURIComponent(
          String(season)
        )}&epname=${encodeURIComponent(String(episode))}&key=${encodeURIComponent(key)}`;

  let files: NeozenFile[] = [];
  try {
    const res = await providerContext.axios.get<any>(apiUrl, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "application/json",
        Referer: `${STREAMS_BASE}/`,
      },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    if (res.data?.success && Array.isArray(res.data?.data)) {
      files = res.data.data;
    }
  } catch (err) {
    throwProviderError("AnimeSolo", "api", redactError(err));
  }

  if (files.length === 0) {
    throwProviderError("AnimeSolo", "stream", "No files found on AnimeSolo for this title");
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

  for (const file of files.slice(0, 3)) {
    const sid = (file?.fileslug || "").trim();
    if (!sid) continue;
    const quality = extractQuality(file?.filename || "");
    const labelSuffix = [quality ? `${quality}p` : "", file?.fsize || ""]
      .filter(Boolean)
      .join(" ");

    let helperData: any = null;
    try {
      const formBody = `sid=${encodeURIComponent(sid)}&UserFavSite=&currentDomain=${encodeURIComponent(
        '["streams.theneozen.com","stm.theneozen.com"]'
      )}`;
      const hRes = await providerContext.axios.post<any>(
        `${PRO_BASE}/embedhelper2.php`,
        formBody,
        {
          headers: {
            "User-Agent": DEFAULT_UA,
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            Referer: "https://stm.theneozen.com/",
            Origin: "https://stm.theneozen.com",
          },
          signal,
          timeout: REQUEST_TIMEOUT_MS,
        }
      );
      helperData = hRes.data;
    } catch {
      continue;
    }

    if (!helperData?.mresult || !helperData?.sources) continue;
    let slugMap: Record<string, string> = {};
    try {
      slugMap = JSON.parse(decodeBase64(String(helperData.mresult)));
    } catch {
      continue;
    }
    const sourcesMeta = helperData.sources as Record<string, NeozenSourceMeta>;

    const buildEmbed = (code: string): string => {
      const base = sourcesMeta?.[code]?.siteUrl || "";
      const fslug = slugMap?.[code] || "";
      if (!base || !fslug) return "";
      return `${base}${fslug}`;
    };

    const tasks: { code: string; url: string }[] = [
      { code: "smwh", url: buildEmbed("smwh") },
      { code: "llstm", url: buildEmbed("llstm") },
      { code: "mxdp", url: buildEmbed("mxdp") },
      { code: "vosx", url: buildEmbed("vosx") },
    ].filter((t) => Boolean(t.url));

    for (const t of tasks) {
      try {
        if (t.code === "mxdp") {
          pushAll(await resolveMixDrop(providerContext, t.url, quality, labelSuffix, signal));
        } else if (t.code === "smwh") {
          pushAll(await resolveStreamHg(providerContext, t.url, quality, labelSuffix, signal));
        } else if (t.code === "llstm") {
          pushAll(await resolveLuluStream(providerContext, t.url, quality, labelSuffix, signal));
        } else if (t.code === "vosx") {
          pushAll(await resolveVoe(providerContext, t.url, quality, labelSuffix, signal));
        }
      } catch {
        // Skip broken host and continue to remaining mirrors
      }
    }
  }

  if (streams.length === 0) {
    throwProviderError(
      "AnimeSolo",
      "stream",
      "Could not extract a playable stream from AnimeSolo's servers."
    );
  }

  const orderScore = (s: Stream): number => {
    const b = serverBucket(s.server);
    if (preferredServer !== "auto" && b === preferredServer) return 100;
    if (b === "streamhg") return 95;
    if (b === "lulustream") return 90;
    if (b === "mixdrop") return 85;
    if (b === "voestream") return 70;
    return 40;
  };

  streams.sort((a, b) => {
    if (preferredQuality !== "auto") {
      const aExact = a.quality === preferredQuality ? 1 : 0;
      const bExact = b.quality === preferredQuality ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }
    const os = orderScore(b) - orderScore(a);
    if (os !== 0) return os;
    return qualityScore(b.quality) - qualityScore(a.quality);
  });

  return streams;
};
