import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  extractCards,
  getSiteUrl,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
  stripWatchParam,
} from "./config";

function buildFilterUrl(siteUrl: string, filter: string, page: number): string {
  const safePage = Math.max(1, Math.floor(page || 1));
  const raw = (filter || "/browse/?type=series&sort=latest").trim();

  if (raw.indexOf("/browse/") >= 0) {
    const full = absolutizeUrl(raw, siteUrl);
    if (safePage <= 1) return full;
    return full.indexOf("?") >= 0 ? `${full}&pg=${safePage}` : `${full}?pg=${safePage}`;
  }

  if (raw.indexOf("/category/") >= 0) {
    const base = absolutizeUrl(raw, siteUrl).replace(/\/+$/, "");
    return safePage <= 1 ? `${base}/` : `${base}/page/${safePage}/`;
  }

  const full = absolutizeUrl(raw, siteUrl);
  if (safePage <= 1) return full;
  return full.indexOf("?") >= 0 ? `${full}&pg=${safePage}` : `${full}?pg=${safePage}`;
}

export const getPosts = async function ({
  filter,
  page,
  signal,
  providerContext,
}: {
  filter: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const siteUrl = await getSiteUrl(providerContext);
  const url = buildFilterUrl(siteUrl, filter, page);

  try {
    const res = await providerContext.axios.get<string>(url, {
      headers: {
        "User-Agent": getUa(providerContext),
        Accept: "text/html,application/xhtml+xml",
        Referer: `${siteUrl}/`,
      },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    const html = typeof res.data === "string" ? res.data : "";
    if (!html) return [];
    const $ = providerContext.cheerio.load(html);
    return extractCards($, siteUrl);
  } catch (err) {
    throwProviderError("AnimeDekho", "catalog", redactError(err));
  }
};

export const getSearchPosts = async function ({
  searchQuery,
  page,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const q = (searchQuery || "").trim();
  if (!q) return [];
  const siteUrl = await getSiteUrl(providerContext);
  const ua = getUa(providerContext);
  const safePage = Math.max(1, Math.floor(page || 1));

  // Page 1: try the fast open JSON suggest endpoint first
  if (safePage === 1) {
    try {
      const apiUrl = `${siteUrl}/wp-json/dgt/v1/suggest?q=${encodeURIComponent(q)}`;
      const res = await providerContext.axios.get<any>(apiUrl, {
        headers: {
          "User-Agent": ua,
          Accept: "application/json",
          Referer: `${siteUrl}/`,
        },
        signal,
        timeout: REQUEST_TIMEOUT_MS,
      });
      const items = Array.isArray(res.data?.items) ? res.data.items : [];
      if (items.length > 0) {
        const out: Post[] = [];
        const seen: Record<string, boolean> = {};
        for (const item of items) {
          const link = stripWatchParam(absolutizeUrl(String(item?.url || ""), siteUrl));
          const title = String(item?.title || "").trim();
          if (!link || !title || seen[link]) continue;
          seen[link] = true;
          out.push({
            title,
            link,
            image: item?.poster ? absolutizeUrl(String(item.poster), siteUrl) : "",
            ...(item?.type ? { tag: item.type === "movie" ? "Movie" : "Series" } : {}),
            ...(item?.year ? { cornerTag: String(item.year) } : {}),
          });
        }
        if (out.length > 0) return out;
      }
    } catch {
      // Fall through to HTML browse search below
    }
  }

  try {
    const browseUrl =
      safePage <= 1
        ? `${siteUrl}/browse/?q=${encodeURIComponent(q)}`
        : `${siteUrl}/browse/?q=${encodeURIComponent(q)}&pg=${safePage}`;
    const res = await providerContext.axios.get<string>(browseUrl, {
      headers: {
        "User-Agent": ua,
        Accept: "text/html,application/xhtml+xml",
        Referer: `${siteUrl}/`,
      },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    const html = typeof res.data === "string" ? res.data : "";
    if (!html) return [];
    const $ = providerContext.cheerio.load(html);
    return extractCards($, siteUrl);
  } catch (err) {
    throwProviderError("AnimeDekho", "search", redactError(err));
  }
};
