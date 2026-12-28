import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  DEFAULT_UA,
  getSiteUrl,
  normalizePosterUrl,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

function parseJsonLd($: ReturnType<ProviderContext["cheerio"]["load"]>): any {
  let found: any = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (found) return;
    try {
      const parsed = JSON.parse($(el).text().trim());
      if (parsed && (parsed["@type"] === "TVSeries" || parsed["@type"] === "Movie")) {
        found = parsed;
      }
    } catch {
      // ignore invalid JSON-LD blocks
    }
  });
  return found;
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
  const fullUrl = absolutizeUrl(link, siteUrl);
  const isMovieUrl = /\/movie\//i.test(fullUrl);

  let html = "";
  try {
    const res = await providerContext.axios.get<string>(fullUrl, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml",
        Referer: `${siteUrl}/`,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });
    html = typeof res.data === "string" ? res.data : "";
  } catch (err) {
    throwProviderError("AnimeSolo", "meta", redactError(err));
  }

  if (!html) {
    throwProviderError("AnimeSolo", "meta", "Empty response from title page");
  }

  const $ = providerContext.cheerio.load(html);
  const ld = parseJsonLd($);

  const title =
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    String(ld?.name || "").trim() ||
    "Untitled";
  const poster = normalizePosterUrl(
    $('meta[property="og:image"]').attr("content") || String(ld?.image || ""),
    siteUrl
  );
  const synopsis =
    String(ld?.description || "").trim() ||
    $('meta[name="description"]').attr("content")?.trim() ||
    "";
  const ratingVal = ld?.aggregateRating?.ratingValue;
  const rating = ratingVal ? String(ratingVal) : undefined;
  const tags: string[] = [];
  if (Array.isArray(ld?.genre)) {
    for (const g of ld.genre) {
      if (g && tags.length < 8) tags.push(String(g));
    }
  } else if (typeof ld?.genre === "string" && ld.genre) {
    tags.push(ld.genre);
  }

  // Extract TMDB ID from watch links or inline JS
  let tmdbId = "";
  const watchTv = /\/watch\/tv\/(\d+)\//i.exec(html);
  const watchMov = /\/watch\/movie\/(\d+)/i.exec(html);
  const tmdbConst = /const\s+TMDB_ID\s*=\s*["']?(\d+)["']?/i.exec(html);
  if (watchTv?.[1]) tmdbId = watchTv[1];
  else if (watchMov?.[1]) tmdbId = watchMov[1];
  else if (tmdbConst?.[1]) tmdbId = tmdbConst[1];

  const keyMatch = /const\s+STREAM_KEY\s*=\s*["']([a-f0-9]+)["']/i.exec(html);
  const streamKey = keyMatch?.[1] || "";

  if (!tmdbId) {
    throwProviderError("AnimeSolo", "meta", "Could not locate title TMDB ID");
  }

  const linkList: Link[] = [];
  const isMovie = isMovieUrl || ld?.["@type"] === "Movie";

  if (isMovie) {
    linkList.push({
      title,
      directLinks: [
        {
          title: "Watch Movie",
          type: "movie",
          link: JSON.stringify({
            kind: "movie",
            tmdbId,
            key: streamKey,
            watchUrl: `${siteUrl}/watch/movie/${tmdbId}`,
          }),
        },
      ],
    });
  } else {
    let seasonMap: Record<string, number[]> = {};
    let seasons: number[] = [];
    const smMatch = /const\s+SEASON_EPISODES\s*=\s*(\{[^;]+\})\s*;/i.exec(html);
    if (smMatch?.[1]) {
      try {
        seasonMap = JSON.parse(smMatch[1]);
      } catch {
        seasonMap = {};
      }
    }
    const avMatch = /const\s+AVAILABLE_SEASONS\s*=\s*(\[[^\]]*\])\s*;/i.exec(html);
    if (avMatch?.[1]) {
      try {
        seasons = JSON.parse(avMatch[1]);
      } catch {
        seasons = [];
      }
    }
    if (seasons.length === 0) {
      seasons = Object.keys(seasonMap)
        .map((k) => parseInt(k, 10))
        .filter((n) => !Number.isNaN(n))
        .sort((a, b) => a - b);
    }

    for (const sNum of seasons) {
      const eps = Array.isArray(seasonMap[String(sNum)])
        ? seasonMap[String(sNum)]
        : [];
      if (eps.length === 0) continue;
      linkList.push({
        title: `Season ${sNum}`,
        directLinks: eps.map((epNum) => ({
          title: `Episode ${epNum}`,
          type: "series",
          link: JSON.stringify({
            kind: "tv",
            tmdbId,
            season: sNum,
            episode: epNum,
            key: streamKey,
            watchUrl: `${siteUrl}/watch/tv/${tmdbId}/${sNum}/${epNum}`,
          }),
        })),
      });
    }

    if (linkList.length === 0) {
      linkList.push({
        title: "Season 1",
        directLinks: [
          {
            title: "Episode 1",
            type: "series",
            link: JSON.stringify({
              kind: "tv",
              tmdbId,
              season: 1,
              episode: 1,
              key: streamKey,
              watchUrl: `${siteUrl}/watch/tv/${tmdbId}/1/1`,
            }),
          },
        ],
      });
    }
  }

  return {
    title,
    image: poster,
    poster,
    synopsis,
    imdbId: "",
    tmdbId,
    type: isMovie ? "movie" : "series",
    tags,
    rating,
    linkList,
    webUrl: fullUrl,
  };
};
