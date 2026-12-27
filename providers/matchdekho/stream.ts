import { ProviderContext, Stream } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  buildDashStream,
  CRICKET_API,
  FANCODE_API,
  fetchJsonSafe,
  FOOTBALL_API,
  getSetting,
  getUa,
  isPlaceholderOrInvalidUrl,
  parseClearKeys,
  redactError,
  resolveUrl,
  SITE_URL,
  SONYLIV_API,
  SPORTS_TV_API,
  WORLD_SPORTS_API,
} from "./config";

function parseAllrounderStreams(item: any, ua: string): Stream[] {
  const streams: Stream[] = [];
  const seen: Record<string, boolean> = {};
  const lists = [
    item?.dashStreams,
    item?.hlsStreams,
    item?.streams,
    item?.event?.dashStreams,
    item?.event?.hlsStreams,
  ];

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      if (!s || typeof s.url !== "string") continue;
      const url = s.url.trim().replace(/\?$/, "");
      if (isPlaceholderOrInvalidUrl(url) || seen[url]) continue;
      seen[url] = true;

      const label = String(s.title || s.name || "MatchDekho Stream").trim();
      const rawType = String(s.type || "").toLowerCase();
      const isHls =
        rawType === "hls" || rawType === "m3u8" || /\.m3u8(\?|$)/i.test(url);

      if (isHls) {
        const headers: Record<string, string> = {
          "User-Agent": (s.headers && s.headers["User-Agent"]) || ua,
          Referer: (s.headers && s.headers.Referer) || `${SITE_URL}/`,
        };
        if (s.cookie) headers.Cookie = String(s.cookie);
        streams.push({
          server: label,
          link: url,
          type: "m3u8",
          quality: "1080",
          headers,
        });
      } else {
        const built = buildDashStream({
          server: label,
          url,
          rawKey: s.key || s.drm_key || s.keys,
          cookie: s.cookie || (s.headers && s.headers.Cookie),
          referer: s.headers && s.headers.Referer ? s.headers.Referer : undefined,
          ua: (s.headers && s.headers["User-Agent"]) || ua,
        });
        if (built) streams.push(built);
      }
    }
  }

  return streams;
}

async function resolveFeaturedStreams(
  providerContext: ProviderContext,
  slug: string,
  ua: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const streams: Stream[] = [];
  const seenUrls: Record<string, boolean> = {};

  const pageRes = await providerContext.axios.get<string>(
    `${SITE_URL}/live/${encodeURIComponent(slug)}`,
    {
      headers: { Accept: "text/html", "User-Agent": ua, Referer: `${SITE_URL}/` },
      signal,
      timeout: 12000,
    }
  );
  const html = typeof pageRes.data === "string" ? pageRes.data : "";
  if (!html) return [];

  // Collect embed URLs referenced on the MatchDekho live page
  const embedMatches =
    html.match(
      /https:\/\/(?:allrounder3-0\.pages\.dev|allrounder-live12\.pages\.dev)\/[A-Za-z0-9._/?&=-]+/gi
    ) || [];
  const uniqueEmbeds: string[] = [];
  const seenEmbeds: Record<string, boolean> = {};
  for (const e of embedMatches) {
    if (!seenEmbeds[e]) {
      seenEmbeds[e] = true;
      uniqueEmbeds.push(e);
    }
  }

  // Fetch sports.json once in case any embed uses player?id=<channelId>
  const tvData = await fetchJsonSafe<any>(
    providerContext,
    SPORTS_TV_API,
    signal,
    "https://allrounder3-0.pages.dev/"
  );
  const tvChannels: any[] = Array.isArray(tvData?.channels) ? tvData.channels : [];

  const embedResults = await Promise.allSettled(
    uniqueEmbeds.slice(0, 8).map(async (embedUrl) => {
      // Direct player?id=<channelId> lookup in sports.json
      const idMatch = /[?&]id=([A-Za-z0-9_-]+)/i.exec(embedUrl);
      if (idMatch && embedUrl.indexOf("/sports/player") >= 0) {
        const ch = tvChannels.find(
          (c) => String(c?.id || "").toLowerCase() === idMatch[1].toLowerCase()
        );
        if (ch && ch.stream_url) {
          const built = buildDashStream({
            server: String(ch.name || idMatch[1]).trim(),
            url: String(ch.stream_url),
            rawKey: ch.key || ch.key_id,
            cookie: ch.cookie,
            ua,
          });
          return built ? [built] : [];
        }
      }

      const r = await providerContext.axios.get<string>(embedUrl, {
        headers: { Accept: "text/html", "User-Agent": ua, Referer: `${SITE_URL}/` },
        signal,
        timeout: 10000,
      });
      const body = typeof r.data === "string" ? r.data : "";
      if (!body) return [];

      const out: Stream[] = [];
      const baseName = embedUrl
        .replace(/^https?:\/\/[^/]+\//i, "")
        .replace(/[^a-z0-9]+/gi, " ")
        .trim()
        .toUpperCase();

      // Skip proxy-wrapped URLs; keep direct manifest URLs
      const manifestUrls =
        body.match(/https?:\/\/[^"'<>\s]+\.(?:m3u8|mpd)(?:\?[^"'<>\s]*)?/gi) || [];
      const keyPairs =
        body.match(/[0-9a-f]{32}\s*:\s*[0-9a-f]{32}/gi) ||
        (body.match(/"[0-9a-f]{32}"\s*:\s*"[0-9a-f]{32}"/gi) || []).map((p) =>
          p.replace(/"/g, "")
        );

      for (const mUrl of manifestUrls) {
        if (
          mUrl.indexOf("stream-sprout-proxy") >= 0 ||
          isPlaceholderOrInvalidUrl(mUrl)
        ) {
          continue;
        }
        const isMpd = /\.mpd(\?|$)/i.test(mUrl);
        if (isMpd) {
          const built = buildDashStream({
            server: baseName || "Live DASH",
            url: mUrl,
            rawKey: keyPairs,
            ua,
          });
          if (built) out.push(built);
        } else {
          out.push({
            server: baseName || "Live HLS",
            link: mUrl,
            type: "m3u8",
            quality: "1080",
            headers: { "User-Agent": ua, Referer: embedUrl },
          });
        }
      }
      return out;
    })
  );

  for (const res of embedResults) {
    if (res.status !== "fulfilled") continue;
    for (const s of res.value) {
      if (!seenUrls[s.link]) {
        seenUrls[s.link] = true;
        streams.push(s);
      }
    }
  }

  return streams;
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
  const raw = (link || "").trim();
  const sepIdx = raw.indexOf(":");
  if (sepIdx <= 0) return [];

  const kind = raw.slice(0, sepIdx).toLowerCase();
  const id = raw.slice(sepIdx + 1);
  const ua = getUa(providerContext);
  const includeDrm = await getSetting<boolean>(providerContext, "includeDrm", true);

  let streams: Stream[] = [];

  try {
    if (kind === "cricket" || kind === "football") {
      const api = kind === "cricket" ? CRICKET_API : FOOTBALL_API;
      const list = await fetchJsonSafe<any[]>(providerContext, api, signal);
      const item = Array.isArray(list)
        ? list.find((m) => String(m?.id) === id || String(m?.slug) === id)
        : null;
      if (item) {
        streams = parseAllrounderStreams(item, ua);
      }
    } else if (kind === "fancode") {
      const data = await fetchJsonSafe<any>(providerContext, FANCODE_API, signal);
      const m = Array.isArray(data?.matches)
        ? data.matches.find((x: any) => String(x?.match_id) === id)
        : null;
      if (m && m.streams && typeof m.streams === "object") {
        const headers: Record<string, string> = {
          "User-Agent":
            m.headers?.["User-Agent"] ||
            "ReactNativeVideo/9.11.1 (Linux;Android 13) AndroidXMedia3/1.6.1",
          Referer: m.headers?.Referer || "https://fancode.com/",
        };
        const seen: Record<string, boolean> = {};
        const addFanUrl = (label: string, u: unknown) => {
          if (typeof u !== "string" || isPlaceholderOrInvalidUrl(u)) return;
          const clean = u.trim();
          if (seen[clean]) return;
          seen[clean] = true;
          streams.push({
            server: label,
            link: clean,
            type: /\.mpd(\?|$)/i.test(clean) ? "mpd" : "m3u8",
            quality: "1080",
            headers,
          });
        };
        addFanUrl("FanCode - Primary", m.streams.primary);
        addFanUrl("FanCode - CDN", m.streams.fancode_cdn);
        addFanUrl("FanCode - BD CDN", m.streams.fancode_bd_cdn);
        addFanUrl("FanCode - NP CDN", m.streams.fancode_np_cdn);
        addFanUrl("FanCode - LK CDN", m.streams.fancode_lk_cdn);
        if (m.streams.backup && typeof m.streams.backup === "object") {
          for (const bk of Object.keys(m.streams.backup)) {
            addFanUrl(`FanCode - Backup ${bk}`, m.streams.backup[bk]);
          }
        }
      }
    } else if (kind === "tv") {
      // Refresh sports.json on every playback so expiring __hdnea__ cookies stay valid
      const data = await fetchJsonSafe<any>(
        providerContext,
        SPORTS_TV_API,
        signal,
        "https://allrounder3-0.pages.dev/"
      );
      const ch = Array.isArray(data?.channels)
        ? data.channels.find((x: any) => String(x?.id) === id)
        : null;
      if (ch && ch.stream_url) {
        const built = buildDashStream({
          server: String(ch.name || id).trim(),
          url: String(ch.stream_url),
          rawKey: ch.key || ch.key_id,
          cookie: ch.cookie,
          ua,
        });
        if (built) streams.push(built);
      }
    } else if (kind === "featured") {
      streams = await resolveFeaturedStreams(providerContext, id, ua, signal);
    } else if (kind === "sonyliv") {
      const data = await fetchJsonSafe<any>(providerContext, SONYLIV_API, signal);
      const m = Array.isArray(data?.matches)
        ? data.matches.find((x: any) => String(x?.contentId) === id)
        : null;
      if (m) {
        const candidates: Array<[string, unknown]> = [
          ["SonyLIV - DAI", m.dai_url],
          ["SonyLIV - Pub", m.pub_url],
          ["SonyLIV - Live", m.video_url || m.stream_url],
        ];
        for (const [label, u] of candidates) {
          if (typeof u !== "string" || isPlaceholderOrInvalidUrl(u)) continue;
          const clean = resolveUrl(u);
          if (/\.mpd(\?|$)/i.test(clean)) {
            const built = buildDashStream({
              server: label,
              url: clean,
              rawKey: m.key || m.drm_key,
              ua,
            });
            if (built) streams.push(built);
          } else {
            streams.push({
              server: label,
              link: clean,
              type: "m3u8",
              quality: "1080",
              headers: {
                "User-Agent": ua,
                Referer: "https://www.sonyliv.com/",
              },
            });
          }
        }
      }
    } else if (kind === "world") {
      const data = await fetchJsonSafe<any>(providerContext, WORLD_SPORTS_API, signal);
      const m = Array.isArray(data?.matches)
        ? data.matches.find((x: any) => String(x?.id || x?.match_id || x?.slug) === id)
        : null;
      if (m) {
        streams = parseAllrounderStreams(m, ua);
        if (streams.length === 0 && typeof m.url === "string" && !isPlaceholderOrInvalidUrl(m.url)) {
          const clean = m.url.trim();
          const clearKeys = parseClearKeys(m.key || m.drm_key);
          streams.push({
            server: String(m.title || "World Sports"),
            link: clean,
            type: /\.mpd(\?|$)/i.test(clean) ? "mpd" : "m3u8",
            quality: "1080",
            headers: { "User-Agent": ua, Referer: `${SITE_URL}/` },
            drm: Object.keys(clearKeys).length ? { type: "clearkey", clearKeys } : undefined,
          });
        }
      }
    }

    // Per Vega DRM spec: omit DRM streams when downloading or when disabled in settings
    if (isDownload || !includeDrm) {
      streams = streams.filter((s) => !s.drm);
    }

    // Prefer non-DRM HLS streams first when available (widest compatibility)
    return streams.slice().sort((a, b) => {
      const aHls = a.type === "m3u8" && !a.drm ? 1 : 0;
      const bHls = b.type === "m3u8" && !b.drm ? 1 : 0;
      return bHls - aHls;
    });
  } catch (err) {
    if (signal && signal.aborted) return [];
    throwProviderError("matchdekho", "getStream", redactError(err));
  }
};
