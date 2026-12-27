import { ProviderContext, Stream } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  extractQuality,
  extractWindowProps,
  getArchiveBaseUrl,
  getSetting,
  getUa,
  isShortenerUrl,
  qualityScore,
  redactError,
  REQUEST_TIMEOUT_MS,
  SITE_URL,
} from "./config";

interface ArchiveFile {
  host?: string;
  link?: string;
  short?: string;
}

interface ArchiveEncode {
  resolution?: string;
  codec?: string;
  readable?: { codec?: string; size?: string };
  files?: ArchiveFile[];
}

function detectStreamType(url: string): string {
  const lower = url.toLowerCase();
  if (/\.m3u8(\?|$)/i.test(lower)) return "m3u8";
  if (/\.mpd(\?|$)/i.test(lower)) return "mpd";
  if (/\.mkv(\?|$)/i.test(lower)) return "mkv";
  return "mp4";
}

function isMediaUrl(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (isShortenerUrl(url)) return false;
  const lower = url.toLowerCase();
  if (lower.indexOf("archive.toonworld4all.me/redirect/") >= 0) return false;
  if (/^https?:\/\/[^/]*hubcloud\.[^/]+\/(?:drive|video)\//i.test(url)) return false;
  if (/^https?:\/\/[^/]*gdflix\.[^/]+\/file\//i.test(url)) return false;
  if (/^https?:\/\/[^/]*filepress\.[^/]+\/file\//i.test(url)) return false;
  if (lower.indexOf("mega.nz/file/") >= 0) return false;
  return true;
}

async function resolveHubCloud(
  providerContext: ProviderContext,
  pageUrl: string,
  ua: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  const headers = { "User-Agent": ua, Referer: pageUrl };
  const res = await providerContext.axios.get<string>(pageUrl, {
    headers,
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  let targetHtml = html;
  let targetRef = pageUrl;

  const varUrlMatch = /var\s+url\s*=\s*["'](https?:\/\/[^"']+)["']/i.exec(html);
  const btnMatch = /<a[^>]+id=["']download["'][^>]+href=["'](https?:\/\/[^"']+)["']/i.exec(html);
  const nextUrl = varUrlMatch?.[1] || btnMatch?.[1];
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
    if (!href || !/^https?:\/\//i.test(href) || seen[href]) return;
    if (isMediaUrl(href) && (
      /fsl|10gbps|pixeldrain|r2\.dev|workers\.dev|zipdisk|cdn|download|server/i.test(label) ||
      /\.(mp4|mkv|m3u8)(\?|$)/i.test(href)
    )) {
      let finalUrl = href;
      // Convert pixeldrain /u/<id> page URL to direct /api/file/<id> stream URL
      const pdMatch = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(href);
      if (pdMatch) {
        finalUrl = `https://pixeldrain.dev/api/file/${pdMatch[1]}`;
      }
      if (seen[finalUrl]) return;
      seen[finalUrl] = true;
      out.push({
        server: `HubCloud - ${label || "Direct"}`,
        link: finalUrl,
        type: detectStreamType(finalUrl),
        quality: "1080",
        headers: { "User-Agent": ua, Referer: targetRef },
      });
    }
  });

  return out;
}

async function resolveGdFlix(
  providerContext: ProviderContext,
  pageUrl: string,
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
    const pdMatch = /pixeldrain\.[^/]+\/u\/([A-Za-z0-9]+)/i.exec(href);
    const finalUrl = pdMatch ? `https://pixeldrain.dev/api/file/${pdMatch[1]}` : href;
    if (seen[finalUrl] || !isMediaUrl(finalUrl)) return;
    if (
      /instant|fast|cloud|pixeldrain|direct|r2|download/i.test(label) ||
      /\.(mp4|mkv|m3u8)(\?|$)/i.test(finalUrl)
    ) {
      seen[finalUrl] = true;
      out.push({
        server: `GDFlix - ${label || "Direct"}`,
        link: finalUrl,
        type: detectStreamType(finalUrl),
        quality: "1080",
        headers: { "User-Agent": ua, Referer: pageUrl },
      });
    }
  });

  return out;
}

async function resolveHostPage(
  providerContext: ProviderContext,
  hostUrl: string,
  encodeLabel: string,
  quality: string,
  ua: string,
  signal?: AbortSignal
): Promise<Stream[]> {
  let raw: Stream[] = [];
  if (/hubcloud/i.test(hostUrl)) {
    raw = await resolveHubCloud(providerContext, hostUrl, ua, signal);
  } else if (/gdflix/i.test(hostUrl)) {
    raw = await resolveGdFlix(providerContext, hostUrl, ua, signal);
  } else if (/\.(mp4|mkv|m3u8)(\?|$)/i.test(hostUrl)) {
    raw = [
      {
        server: `Direct`,
        link: hostUrl,
        type: detectStreamType(hostUrl),
        quality,
        headers: { "User-Agent": ua },
      },
    ];
  }
  return raw.map((s) => ({
    ...s,
    server: `${s.server} · ${encodeLabel}`,
    quality,
  }));
}

async function resolveArchiveRedirect(
  providerContext: ProviderContext,
  redirectUrl: string,
  archiveBase: string,
  ua: string,
  allowInteractiveUnlock: boolean,
  signal?: AbortSignal
): Promise<{ unlockedUrl: string; ua: string }> {
  let savedCookies = await getSetting<string>(providerContext, "archiveCookies", "");
  let savedUa = await getSetting<string>(providerContext, "archiveUa", ua);
  const savedAt = await getSetting<number>(providerContext, "archiveCookieAt", 0);
  // Expire cached 24h unlock cookie after 23.5 hours
  if (savedAt && Date.now() - savedAt > 23.5 * 3600 * 1000) {
    savedCookies = "";
  }

  const reqHeaders: Record<string, string> = {
    Accept: "text/html",
    "User-Agent": savedUa || ua,
    Referer: `${archiveBase}/`,
  };
  if (savedCookies) {
    reqHeaders.Cookie = savedCookies;
  }

  const res = await providerContext.axios.get<string>(redirectUrl, {
    headers: reqHeaders,
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const html = typeof res.data === "string" ? res.data : "";
  const props = extractWindowProps(html);

  // If the server already gave a direct non-shortener destination URL (24h unlocked!)
  const dest = typeof props?.destination === "string" ? props.destination.trim() : "";
  if (dest && /^https?:\/\//i.test(dest) && !isShortenerUrl(dest)) {
    return { unlockedUrl: dest, ua: savedUa || ua };
  }

  // Also check meta refresh or direct host redirect if unlocked
  const metaRefresh = /url=(https?:\/\/[^"'>\s]+)/i.exec(html);
  if (metaRefresh && metaRefresh[1] && !isShortenerUrl(metaRefresh[1])) {
    return { unlockedUrl: metaRefresh[1], ua: savedUa || ua };
  }

  // Otherwise the archive 24h ad-shortener gate is active: let the user unlock in Vega WebView
  if (!allowInteractiveUnlock || typeof providerContext.openWebView !== "function") {
    return { unlockedUrl: "", ua: savedUa || ua };
  }

  const wvResult = await providerContext.openWebView(redirectUrl, {
    title: "Unlock ToonWorld4All (24h Access)",
    description:
      "Complete the shortener verification once to unlock direct HubCloud / GDFlix links for 24 hours.",
    headers: { Referer: `${archiveBase}/` },
    timeoutMs: 120000,
  });

  const newUa = wvResult?.userAgent || ua;
  if (wvResult?.cookies && providerContext.kvStore) {
    await providerContext.kvStore.set("archiveCookies", wvResult.cookies);
    await providerContext.kvStore.set("archiveUa", newUa);
    await providerContext.kvStore.set("archiveCookieAt", Date.now());
  }

  if (
    wvResult?.url &&
    /^https?:\/\//i.test(wvResult.url) &&
    !isShortenerUrl(wvResult.url) &&
    wvResult.url.indexOf("archive.toonworld4all.me/redirect/") < 0
  ) {
    return { unlockedUrl: wvResult.url, ua: newUa };
  }

  // Re-fetch the redirect page with the newly unlocked cookies
  const retryRes = await providerContext.axios.get<string>(redirectUrl, {
    headers: {
      Accept: "text/html",
      "User-Agent": newUa,
      Referer: `${archiveBase}/`,
      Cookie: wvResult?.cookies || savedCookies || "",
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const retryProps = extractWindowProps(
    typeof retryRes.data === "string" ? retryRes.data : ""
  );
  const retryDest =
    typeof retryProps?.destination === "string" ? retryProps.destination.trim() : "";
  if (retryDest && /^https?:\/\//i.test(retryDest) && !isShortenerUrl(retryDest)) {
    return { unlockedUrl: retryDest, ua: newUa };
  }

  return { unlockedUrl: "", ua: newUa };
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
  void isDownload;

  const rawLink = (link || "").trim();
  if (!/^https?:\/\/archive\.toonworld4all\.me\//i.test(rawLink)) {
    return [];
  }

  try {
    const [archiveBase, preferredQuality, preferredCodec, preferredHost, savedCookies, savedUa] =
      await Promise.all([
        getArchiveBaseUrl(providerContext),
        getSetting<string>(providerContext, "preferredQuality", "auto"),
        getSetting<string>(providerContext, "preferredCodec", "any"),
        getSetting<string>(providerContext, "preferredHost", "auto"),
        getSetting<string>(providerContext, "archiveCookies", ""),
        getSetting<string>(providerContext, "archiveUa", ""),
      ]);

    const ua = savedUa || getUa(providerContext);
    const pageHeaders: Record<string, string> = {
      Accept: "text/html",
      "User-Agent": ua,
      Referer: `${SITE_URL}/`,
    };
    if (savedCookies) pageHeaders.Cookie = savedCookies;

    const res = await providerContext.axios.get<string>(rawLink, {
      headers: pageHeaders,
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    const html = typeof res.data === "string" ? res.data : "";
    const props = extractWindowProps(html);
    const data = props?.data?.data;
    if (!data) {
      return [];
    }

    const streams: Stream[] = [];

    // 1. If the archive page ever provides inline direct streams, return them immediately
    if (Array.isArray(data.streams) && data.streams.length > 0) {
      for (const s of data.streams) {
        const sUrl = s?.url || s?.link || s?.file;
        if (typeof sUrl === "string" && isMediaUrl(sUrl)) {
          streams.push({
            server: String(s?.name || s?.label || "ToonWorld4All"),
            link: sUrl,
            type: detectStreamType(sUrl),
            quality: extractQuality(s?.quality || s?.resolution),
            headers: { "User-Agent": ua, Referer: `${archiveBase}/` },
          });
        }
      }
      if (streams.length > 0) return streams;
    }

    // 2. Otherwise pick best matching encodes (HubCloud / GDFlix) and resolve through archive redirect
    const encodes: ArchiveEncode[] = Array.isArray(data.encodes) ? data.encodes : [];
    if (encodes.length === 0) return [];

    const rankedEncodes = encodes.slice().sort((a, b) => {
      const qa = qualityScore(extractQuality(a.resolution));
      const qb = qualityScore(extractQuality(b.resolution));
      if (preferredQuality !== "auto") {
        const target = parseInt(preferredQuality, 10);
        const am = qa === target ? 1 : 0;
        const bm = qb === target ? 1 : 0;
        if (am !== bm) return bm - am;
      }
      if (preferredCodec !== "any") {
        const ca = String(a.readable?.codec || a.codec || "").toLowerCase();
        const cb = String(b.readable?.codec || b.codec || "").toLowerCase();
        const wantHevc = preferredCodec === "hevc";
        const ah = (ca.indexOf("hevc") >= 0 || ca.indexOf("265") >= 0) === wantHevc ? 1 : 0;
        const bh = (cb.indexOf("hevc") >= 0 || cb.indexOf("265") >= 0) === wantHevc ? 1 : 0;
        if (ah !== bh) return bh - ah;
      }
      return qb - qa;
    });

    const hostOrder =
      preferredHost === "GDFlix"
        ? ["GDFlix", "HubCloud"]
        : ["HubCloud", "GDFlix"];

    // Pick top 2 encodes to keep unlock prompts minimal and resolution fast
    let promptAllowed = true;
    for (const enc of rankedEncodes.slice(0, 2)) {
      const files = Array.isArray(enc.files) ? enc.files : [];
      const quality = extractQuality(enc.resolution);
      const label = [enc.readable?.codec || enc.resolution, enc.readable?.size]
        .filter(Boolean)
        .join(" ");

      const chosenFiles = files
        .filter((f) => f && f.link && hostOrder.indexOf(String(f.host || "")) >= 0)
        .sort(
          (a, b) =>
            hostOrder.indexOf(String(a.host || "")) -
            hostOrder.indexOf(String(b.host || ""))
        );

      for (const f of chosenFiles) {
        if (signal && signal.aborted) break;
        const redirUrl = absolutizeUrl(String(f.link), archiveBase);
        const { unlockedUrl, ua: activeUa } = await resolveArchiveRedirect(
          providerContext,
          redirUrl,
          archiveBase,
          ua,
          promptAllowed,
          signal
        );
        // Never pop more than one WebView unlock modal per playback tap
        promptAllowed = false;
        if (!unlockedUrl) continue;

        try {
          const resolved = await resolveHostPage(
            providerContext,
            unlockedUrl,
            label,
            quality,
            activeUa,
            signal
          );
          for (const s of resolved) {
            streams.push(s);
          }
        } catch {
          // Try next mirror
        }
      }
      if (streams.length > 0) break;
    }

    return streams;
  } catch (err) {
    if (signal && signal.aborted) return [];
    throwProviderError("toonworld4all", "getStream", redactError(err));
  }
};
