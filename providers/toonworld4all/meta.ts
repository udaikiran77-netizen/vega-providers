import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostTitle,
  decodeEntities,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
  SITE_ICON,
  SITE_URL,
  stripHtml,
  WP_API,
} from "./config";

interface WpPost {
  id: number;
  link?: string;
  title?: { rendered?: string };
  excerpt?: { rendered?: string };
  content?: { rendered?: string };
  _embedded?: {
    "wp:featuredmedia"?: Array<{ source_url?: string }>;
    "wp:term"?: Array<Array<{ name?: string; slug?: string }>>;
  };
}

function labelFromArchiveUrl(url: string, index: number): string {
  const epMatch = /\/episode\/[^/?#]+?-(\d+)x(\d+)/i.exec(url);
  if (epMatch) {
    return `Episode ${parseInt(epMatch[2], 10)}`;
  }
  const epNumMatch = /(?:episode|ep)-?(\d+)/i.exec(url);
  if (epNumMatch) {
    return `Episode ${parseInt(epNumMatch[1], 10)}`;
  }
  if (/\/movie\//i.test(url)) {
    return "Watch / Download Movie";
  }
  return `Episode ${index + 1}`;
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const raw = (link || "").trim();
  const idMatch = /^post:(\d+)$/i.exec(raw);
  const directArchiveMatch = /^https?:\/\/archive\.toonworld4all\.me\/(episode|movie)\/([^/?#]+)/i.exec(raw);

  if (directArchiveMatch) {
    const isMovie = directArchiveMatch[1].toLowerCase() === "movie";
    const slug = directArchiveMatch[2];
    const title = slug.replace(/[-_]+/g, " ");
    return {
      title,
      synopsis: "ToonWorld4All archive release (HubCloud / GDFlix).",
      image: SITE_ICON,
      poster: SITE_ICON,
      imdbId: "",
      type: isMovie ? "movie" : "series",
      webUrl: raw,
      linkList: [
        {
          title: isMovie ? "Movie" : "Episodes",
          directLinks: [
            {
              title: isMovie ? title : labelFromArchiveUrl(raw, 0),
              link: raw,
              type: isMovie ? "movie" : "series",
            },
          ],
        },
      ],
    };
  }

  if (!idMatch) {
    throwProviderError("toonworld4all", "getMeta", new Error("Unrecognized link format"));
  }

  try {
    const postId = idMatch[1];
    const res = await providerContext.axios.get<WpPost>(
      `${WP_API}/posts/${postId}?_embed`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": getUa(providerContext),
          Referer: `${SITE_URL}/`,
        },
        timeout: REQUEST_TIMEOUT_MS,
      }
    );

    const post = res.data;
    if (!post || !post.id) {
      throw new Error("Empty WordPress post response");
    }

    const fullTitle = decodeEntities(post.title?.rendered || "");
    const title = cleanPostTitle(fullTitle);
    const html = post.content?.rendered || "";
    const $ = providerContext.cheerio.load(html);

    const featured = post._embedded?.["wp:featuredmedia"]?.[0]?.source_url || "";
    const contentImg = $("img").first().attr("src") || "";
    const image = /^https?:\/\//i.test(featured)
      ? featured
      : /^https?:\/\//i.test(contentImg)
        ? contentImg
        : SITE_ICON;

    const tags: string[] = [];
    const seenTags: Record<string, boolean> = {};
    for (const grp of post._embedded?.["wp:term"] || []) {
      if (!Array.isArray(grp)) continue;
      for (const term of grp) {
        const name = term?.name ? decodeEntities(term.name) : "";
        if (name && !seenTags[name] && tags.length < 10) {
          seenTags[name] = true;
          tags.push(name);
        }
      }
    }

    const archiveLinks: Array<{ url: string; label: string; isMovie: boolean }> = [];
    const seenUrls: Record<string, boolean> = {};
    $("a[href]").each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const match = /^https?:\/\/archive\.toonworld4all\.me\/(episode|movie)\/[^"'\s#?]+/i.exec(href);
      if (!match || seenUrls[href]) return;
      seenUrls[href] = true;
      const isMovie = match[1].toLowerCase() === "movie";
      archiveLinks.push({
        url: href,
        label: labelFromArchiveUrl(href, archiveLinks.length),
        isMovie,
      });
    });

    const hasEpisodes = archiveLinks.some((a) => !a.isMovie);
    const isMovie = archiveLinks.length > 0 ? !hasEpisodes : /movie/i.test(fullTitle);

    const excerpt = stripHtml(post.excerpt?.rendered || "");
    const synopsis =
      excerpt ||
      `${fullTitle}. Links resolve via ToonWorld4All archive (24h WebView unlock required once per day).`;

    const linkList: Link[] = [];
    if (isMovie && archiveLinks.length > 0) {
      linkList.push({
        title: title || "Movie",
        directLinks: archiveLinks.map((a, idx) => ({
          title: archiveLinks.length > 1 ? `Movie Link ${idx + 1}` : title || "Watch Movie",
          link: a.url,
          type: "movie",
        })),
      });
    } else if (archiveLinks.length > 0) {
      const seasonMatch = /season\s*(\d+)/i.exec(fullTitle);
      const groupTitle = seasonMatch ? `Season ${seasonMatch[1]}` : "Episodes";
      linkList.push({
        title: groupTitle,
        directLinks: archiveLinks.map((a) => ({
          title: a.label,
          link: a.url,
          type: "series",
        })),
      });
    }

    return {
      title,
      synopsis,
      image,
      poster: image,
      imdbId: "",
      type: isMovie ? "movie" : "series",
      tags,
      webUrl: post.link || `${SITE_URL}/?p=${postId}`,
      linkList,
    };
  } catch (err) {
    throwProviderError("toonworld4all", "getMeta", redactError(err));
  }
};
