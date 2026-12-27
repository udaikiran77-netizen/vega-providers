import { ProviderContext, Stream, TextTracks } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  buildQuery,
  DEFAULT_DOWNLOAD_URL,
  DEFAULT_SITE_URL,
  DOWNLOAD_TIMEOUT_MS,
  getEmbedBaseUrl,
  getSetting,
  getUserAgent,
  isLikelyHtmlUrl,
  LANG_LABELS,
  normalizeQuality,
  parseMediaRef,
  PLAYBACK_TIMEOUT_MS,
  qualityScore,
  redactError,
  resolveAbsoluteUrl,
} from "./config";

interface EmbedSubtitle {
  url?: string;
  lang?: string;
  label?: string;
  format?: string;
}

interface EmbedSource {
  id?: string;
  label?: string;
  provider?: string;
  type?: string;
  url?: string;
  quality?: string;
  height?: number;
  availableAudioLangs?: string[];
  subtitles?: EmbedSubtitle[];
}

interface EmbedPlaybackResponse {
  ok?: boolean;
  primary?: EmbedSource;
  sources?: EmbedSource[];
}

interface VidsrcDownloadItem {
  quality?: string;
  sizeLabel?: string;
  mp4?: string;
}

interface VidsrcSubtitleItem {
  label?: string;
  lang?: string;
  vtt?: string;
  srt?: string;
}

interface VidsrcDownloadResponse {
  media?: { tmdbId?: number };
  downloads?: VidsrcDownloadItem[];
  subtitles?: VidsrcSubtitleItem[];
}

function mapEmbedSubtitles(
  subs: EmbedSubtitle[] | undefined,
  embedBase: string
): TextTracks {
  if (!Array.isArray(subs)) {
    return [];
  }
  const seen: Record<string, boolean> = {};
  const result: TextTracks = [];
  for (const sub of subs) {
    if (!sub || !sub.url) continue;
    const uri = resolveAbsoluteUrl(sub.url, embedBase);
    if (!uri || seen[uri]) continue;
    seen[uri] = true;
    const fmt = (sub.format || "").toLowerCase();
    const trackType: TextTracks[number]["type"] =
      fmt === "srt" ? "application/x-subrip" : "text/vtt";
    result.push({
      title:
        sub.label ||
        (sub.lang ? LANG_LABELS[sub.lang] || sub.lang.toUpperCase() : "Subtitle"),
      language: sub.lang || "und",
      type: trackType,
      uri,
    });
  }
  return result;
}

function mapDownloadSubtitles(
  subs: VidsrcSubtitleItem[] | undefined
): TextTracks {
  if (!Array.isArray(subs)) {
    return [];
  }
  const seen: Record<string, boolean> = {};
  const result: TextTracks = [];
  for (const sub of subs) {
    if (!sub) continue;
    const rawUrl = sub.vtt || sub.srt || "";
    if (!rawUrl || seen[rawUrl]) continue;
    seen[rawUrl] = true;
    result.push({
      title:
        sub.label ||
        (sub.lang ? LANG_LABELS[sub.lang] || sub.lang.toUpperCase() : "Subtitle"),
      language: sub.lang || "und",
      type: sub.vtt ? "text/vtt" : "application/x-subrip",
      uri: rawUrl,
    });
  }
  return result;
}

function buildServerName(source: EmbedSource, quality: string): string {
  const baseLabel = source.label
    ? source.label.replace(/\s*·\s*\d+p/i, "").trim()
    : source.provider || "AethoFlix";
  const langs = Array.isArray(source.availableAudioLangs)
    ? source.availableAudioLangs
        .map((code) => LANG_LABELS[code.toLowerCase()] || code.toUpperCase())
        .filter(Boolean)
    : [];
  const parts = [baseLabel];
  if (langs.length > 0) {
    parts.push(langs.slice(0, 2).join("/"));
  }
  if (quality && quality !== "auto") {
    parts.push(`${quality}p`);
  }
  return parts.join(" · ");
}

async function fetchEmbedStreams(
  providerContext: ProviderContext,
  embedBase: string,
  ref: {
    mediaType: "movie" | "tv";
    tmdbId: string;
    season?: number;
    episode?: number;
  },
  preferredLanguage: string,
  scanAll: boolean,
  signal?: AbortSignal
): Promise<Stream[]> {
  const query = buildQuery({
    type: ref.mediaType,
    tmdb: ref.tmdbId,
    s: ref.mediaType === "tv" ? ref.season : undefined,
    e: ref.mediaType === "tv" ? ref.episode : undefined,
    lang:
      preferredLanguage && preferredLanguage !== "auto"
        ? preferredLanguage
        : undefined,
    scan: scanAll ? "all" : undefined,
  });

  const url = `${embedBase}/api/v1/playback?${query}`;
  const ua = getUserAgent(providerContext);
  const headers: Record<string, string> = {
    Accept: "application/json",
    Referer: `${embedBase}/`,
    Origin: embedBase,
    "User-Agent": ua,
  };

  const res = await providerContext.axios.get<EmbedPlaybackResponse>(url, {
    headers,
    signal,
    timeout: PLAYBACK_TIMEOUT_MS,
  });

  const data = res?.data;
  if (!data || !data.ok) {
    return [];
  }

  const rawSources: EmbedSource[] = [];
  if (data.primary && data.primary.url) {
    rawSources.push(data.primary);
  }
  if (Array.isArray(data.sources)) {
    for (const s of data.sources) {
      if (s && s.url) {
        rawSources.push(s);
      }
    }
  }

  const mediaHeaders: Record<string, string> = {
    Referer: `${embedBase}/`,
    Origin: embedBase,
    "User-Agent": ua,
  };

  const seenUrls: Record<string, boolean> = {};
  const streams: Stream[] = [];

  for (const src of rawSources) {
    const absUrl = resolveAbsoluteUrl(src.url || "", embedBase);
    if (!absUrl || seenUrls[absUrl] || isLikelyHtmlUrl(absUrl)) {
      continue;
    }
    seenUrls[absUrl] = true;

    const rawType = (src.type || "").toLowerCase();
    const streamType =
      rawType === "mp4" || /\.mp4(\?|$)/i.test(absUrl)
        ? "mp4"
        : rawType === "mkv" || /\.mkv(\?|$)/i.test(absUrl)
          ? "mkv"
          : "m3u8";

    const quality = normalizeQuality(src.height || src.quality);
    const subtitles = mapEmbedSubtitles(src.subtitles, embedBase);

    streams.push({
      server: buildServerName(src, quality),
      link: absUrl,
      type: streamType,
      quality,
      headers: mediaHeaders,
      subtitles: subtitles.length > 0 ? subtitles : undefined,
    });
  }

  return streams;
}

async function fetchDownloadStreams(
  providerContext: ProviderContext,
  ref: {
    mediaType: "movie" | "tv";
    tmdbId: string;
    season?: number;
    episode?: number;
  },
  signal?: AbortSignal
): Promise<Stream[]> {
  const path =
    ref.mediaType === "tv"
      ? `/api/download/tv/${ref.tmdbId}/${ref.season}/${ref.episode}?json=1`
      : `/api/download/movie/${ref.tmdbId}?json=1`;

  const res = await providerContext.axios.get<VidsrcDownloadResponse>(
    `${DEFAULT_DOWNLOAD_URL}${path}`,
    {
      headers: {
        Accept: "application/json",
        Referer: `${DEFAULT_SITE_URL}/`,
        "User-Agent": getUserAgent(providerContext),
      },
      signal,
      timeout: DOWNLOAD_TIMEOUT_MS,
    }
  );

  const data = res?.data;
  if (!data || !Array.isArray(data.downloads)) {
    return [];
  }
  if (data.media?.tmdbId && String(data.media.tmdbId) !== ref.tmdbId) {
    return [];
  }

  const subtitles = mapDownloadSubtitles(data.subtitles);
  const streams: Stream[] = [];
  const seen: Record<string, boolean> = {};

  for (const item of data.downloads) {
    if (!item || typeof item.mp4 !== "string") continue;
    const dlUrl = item.mp4.trim();
    if (!/^https:\/\/dl\.(vidsrc\.party|braflix\.dev)\//i.test(dlUrl)) continue;
    if (seen[dlUrl] || isLikelyHtmlUrl(dlUrl)) continue;
    seen[dlUrl] = true;

    const quality = normalizeQuality(item.quality);
    const sizeText = item.sizeLabel ? ` · ${item.sizeLabel}` : "";
    streams.push({
      server: `Direct Download · ${quality === "auto" ? "MP4" : quality + "p"}${sizeText}`,
      link: dlUrl,
      type: "mp4",
      quality,
      headers: {
        Referer: `${DEFAULT_SITE_URL}/`,
      },
      subtitles: subtitles.length > 0 ? subtitles : undefined,
    });
  }

  return streams;
}

function sortStreams(
  streams: Stream[],
  preferredLanguage: string,
  preferredQuality: string,
  isDownload: boolean
): Stream[] {
  const prefLangLabel =
    preferredLanguage && preferredLanguage !== "auto"
      ? (LANG_LABELS[preferredLanguage] || preferredLanguage).toLowerCase()
      : "";
  const prefQ =
    preferredQuality && preferredQuality !== "auto"
      ? parseInt(preferredQuality, 10)
      : 0;

  return streams.slice().sort((a, b) => {
    if (isDownload) {
      const aDirect = a.type === "mp4" || a.type === "mkv" ? 1 : 0;
      const bDirect = b.type === "mp4" || b.type === "mkv" ? 1 : 0;
      if (aDirect !== bDirect) return bDirect - aDirect;
    } else {
      const aHls = a.type === "m3u8" ? 1 : 0;
      const bHls = b.type === "m3u8" ? 1 : 0;
      if (aHls !== bHls) return bHls - aHls;
    }

    if (prefLangLabel) {
      const aLang = a.server.toLowerCase().indexOf(prefLangLabel) >= 0 ? 1 : 0;
      const bLang = b.server.toLowerCase().indexOf(prefLangLabel) >= 0 ? 1 : 0;
      if (aLang !== bLang) return bLang - aLang;
    }

    const aQ = qualityScore(a.quality || "auto");
    const bQ = qualityScore(b.quality || "auto");
    if (prefQ > 0) {
      const aExact = aQ === prefQ ? 1 : 0;
      const bExact = bQ === prefQ ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }
    return bQ - aQ;
  });
}

export const getStream = async function ({
  link,
  type,
  signal,
  providerContext,
  isDownload = false,
}: {
  link: string;
  type: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<Stream[]> {
  void type;
  const ref = parseMediaRef(link);
  if (!ref) {
    return [];
  }
  if (
    ref.mediaType === "tv" &&
    (ref.season === undefined || ref.episode === undefined)
  ) {
    return [];
  }

  const [
    embedBase,
    preferredLanguage,
    preferredQuality,
    deepScan,
    includeDownloads,
    allowedResolutions,
  ] = await Promise.all([
    getEmbedBaseUrl(providerContext),
    getSetting<string>(providerContext, "preferredLanguage", "auto"),
    getSetting<string>(providerContext, "preferredQuality", "auto"),
    getSetting<boolean>(providerContext, "deepScan", false),
    getSetting<boolean>(providerContext, "includeDownloads", true),
    getSetting<string[]>(providerContext, "allowedResolutions", [
      "2160",
      "1080",
      "720",
      "480",
      "360",
    ]),
  ]);

  const shouldFetchDownloads = includeDownloads || isDownload;

  const [embedResult, downloadResult] = await Promise.allSettled([
    fetchEmbedStreams(
      providerContext,
      embedBase,
      ref,
      preferredLanguage,
      deepScan,
      signal
    ),
    shouldFetchDownloads
      ? fetchDownloadStreams(providerContext, ref, signal)
      : Promise.resolve<Stream[]>([]),
  ]);

  let streams: Stream[] = [];
  if (embedResult.status === "fulfilled") {
    streams = streams.concat(embedResult.value);
  }

  if (streams.length === 0 && !deepScan && !(signal && signal.aborted)) {
    try {
      const scanned = await fetchEmbedStreams(
        providerContext,
        embedBase,
        ref,
        preferredLanguage,
        true,
        signal
      );
      streams = streams.concat(scanned);
    } catch {
      // Keep any download streams if available
    }
  }

  if (downloadResult.status === "fulfilled") {
    streams = streams.concat(downloadResult.value);
  }

  if (
    streams.length === 0 &&
    embedResult.status === "rejected" &&
    !(signal && signal.aborted)
  ) {
    throwProviderError("aethoflix", "getStream", redactError(embedResult.reason));
  }

  if (Array.isArray(allowedResolutions) && allowedResolutions.length > 0) {
    const filtered = streams.filter((s) => {
      const q = s.quality || "auto";
      return q === "auto" || allowedResolutions.indexOf(q) >= 0;
    });
    if (filtered.length > 0) {
      streams = filtered;
    }
  }

  return sortStreams(
    streams,
    preferredLanguage,
    preferredQuality,
    Boolean(isDownload)
  );
};
