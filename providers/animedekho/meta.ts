import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  getSiteUrl,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
  stripWatchParam,
} from "./config";

interface DgtSnapshot {
  id?: number;
  type?: string;
  title?: string;
  url?: string;
  poster?: string;
  backdrop?: string;
  year?: number;
  rating?: number;
  audio?: string;
  runtime?: number;
  genres?: string[];
  total?: number;
}

function parseSnapshot(raw?: string): DgtSnapshot | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DgtSnapshot;
  } catch {
    return null;
  }
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  provider: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const siteUrl = await getSiteUrl(providerContext);
  const cleanLink = stripWatchParam(absolutizeUrl(link, siteUrl));
  const isMovieUrl = /\/movie\//i.test(cleanLink);
  const fetchUrl = isMovieUrl ? `${cleanLink}${cleanLink.indexOf("?") >= 0 ? "&" : "?"}watch=1` : cleanLink;

  let html = "";
  try {
    const res = await providerContext.axios.get<string>(fetchUrl, {
      headers: {
        "User-Agent": getUa(providerContext),
        Accept: "text/html,application/xhtml+xml",
        Referer: `${siteUrl}/`,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });
    html = typeof res.data === "string" ? res.data : "";
  } catch (err) {
    throwProviderError("AnimeDekho", "meta", redactError(err));
  }

  if (!html) {
    throwProviderError("AnimeDekho", "meta", "Empty response from title page");
  }

  const $ = providerContext.cheerio.load(html);
  const watchEl = $("#dgt-watch");
  const titleEl = $("#dgt-title");
  const snap =
    parseSnapshot(watchEl.attr("data-snapshot")) ||
    parseSnapshot(titleEl.attr("data-snapshot"));

  const postIdStr =
    (snap?.id ? String(snap.id) : "") ||
    watchEl.attr("data-title") ||
    titleEl.attr("data-series") ||
    "";
  const postId = parseInt(postIdStr, 10);

  if (!postId || Number.isNaN(postId)) {
    // Fallback to body class postid-12345 or shortlink ?p=12345
    const bodyCls = $("body").attr("class") || "";
    const shortlink = $("link[rel='shortlink']").attr("href") || "";
    const m = /postid-(\d+)/.exec(bodyCls) || /[?&]p=(\d+)/.exec(shortlink);
    if (!m) {
      throwProviderError("AnimeDekho", "meta", "Could not locate title ID");
    }
    return buildInfo($, snap, parseInt(m[1], 10), isMovieUrl, cleanLink, fetchUrl);
  }

  return buildInfo($, snap, postId, isMovieUrl || snap?.type === "movie", cleanLink, fetchUrl);
};

function buildInfo(
  $: ReturnType<ProviderContext["cheerio"]["load"]>,
  snap: DgtSnapshot | null,
  postId: number,
  isMovie: boolean,
  cleanLink: string,
  fetchUrl: string
): Info {
  const title =
    (snap?.title || "").trim() ||
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    "Untitled";
  const poster = snap?.poster || $('meta[property="og:image"]').attr("content") || "";
  const backdrop = snap?.backdrop || poster;
  const synopsis =
    $(".dgt-overview").first().text().replace(/\s+/g, " ").trim() ||
    $('meta[name="description"]').attr("content")?.trim() ||
    "";
  const rating =
    typeof snap?.rating === "number" && snap.rating > 0
      ? snap.rating.toFixed(1)
      : undefined;

  const tags: string[] = [];
  if (snap?.audio) tags.push(snap.audio);
  if (snap?.year) tags.push(String(snap.year));
  if (Array.isArray(snap?.genres)) {
    for (const g of snap.genres) {
      if (g && tags.indexOf(g) === -1 && tags.length < 10) tags.push(g);
    }
  }

  const linkList: Link[] = [];
  if (isMovie) {
    const termRaw = $("#dgt-watch").attr("data-term") || "0";
    const episodeId = parseInt(termRaw, 10) || 0;
    linkList.push({
      title,
      directLinks: [
        {
          title: "Watch Movie",
          type: "movie",
          link: JSON.stringify({
            post_id: postId,
            episode_id: episodeId,
            url: fetchUrl,
          }),
        },
      ],
    });
  } else {
    const seenSeasons: Record<string, boolean> = {};
    $("[data-season]").each((_, el) => {
      const seasonVal = ($(el).attr("data-season") ?? "").trim();
      const label = $(el).text().replace(/\s+/g, " ").trim();
      if (seenSeasons[seasonVal]) return;
      seenSeasons[seasonVal] = true;
      linkList.push({
        title: label || (seasonVal ? `Season ${seasonVal}` : "Episodes"),
        episodesLink: JSON.stringify({
          series_id: postId,
          season: seasonVal,
        }),
      });
    });

    if (linkList.length === 0) {
      // Fallback: request default season 1
      linkList.push({
        title: "Season 1",
        episodesLink: JSON.stringify({
          series_id: postId,
          season: "1",
        }),
      });
    }
  }

  return {
    title,
    image: backdrop || poster,
    poster: poster || backdrop,
    synopsis,
    imdbId: "",
    type: isMovie ? "movie" : "series",
    tags,
    rating,
    linkList,
    webUrl: cleanLink,
  };
}
