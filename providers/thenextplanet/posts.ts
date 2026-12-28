import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  DEFAULT_UA,
  extractCards,
  getSiteUrl,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

function buildPageUrl(siteUrl: string, filter: string, page: number): string {
  const safePage = Math.max(1, Math.floor(page || 1));
  const raw = (filter || "/Bollywood/").trim();

  if (safePage <= 1) {
    return `${siteUrl}${raw.startsWith("/") ? "" : "/"}${raw}`;
  }

  if (/^\/Bollywood\/?$/i.test(raw)) {
    return `${siteUrl}/nextbollywood/?cpage=${safePage}`;
  }
  if (/^\/Hollywood\/?$/i.test(raw)) {
    return `${siteUrl}/nexthollywood/?cpage=${safePage}`;
  }
  if (/^\/Webseries\/?$/i.test(raw)) {
    return `${siteUrl}/nextwebseries/?cpage=${safePage}`;
  }
  if (/^\/trending\/?$/i.test(raw)) {
    return `${siteUrl}/trending/?sort=&cpage=${safePage}`;
  }
  if (/^\/south-movies\/?$/i.test(raw)) {
    return "";
  }

  const base = `${siteUrl}${raw.startsWith("/") ? "" : "/"}${raw}`;
  return base.indexOf("?") >= 0 ? `${base}&cpage=${safePage}` : `${base}?cpage=${safePage}`;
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
  const url = buildPageUrl(siteUrl, filter, page);
  if (!url) return [];

  try {
    const res = await providerContext.axios.get<string>(url, {
      headers: {
        "User-Agent": DEFAULT_UA,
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
    throwProviderError("TheNextPlanet", "catalog", redactError(err));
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
  if (!q || page > 1) return [];

  const siteUrl = await getSiteUrl(providerContext);

  // Primary: fast JSON /qsearch/ API (no CSRF or set-cookie needed — works cleanly in React Native)
  try {
    const res = await providerContext.axios.post<any>(
      `${siteUrl}/qsearch/`,
      { name: q },
      {
        headers: {
          "User-Agent": DEFAULT_UA,
          "Content-Type": "application/json",
          Accept: "application/json",
          Referer: `${siteUrl}/`,
          Origin: siteUrl,
        },
        signal,
        timeout: REQUEST_TIMEOUT_MS,
      }
    );
    const items = Array.isArray(res.data?.results) ? res.data.results : [];
    if (items.length > 0) {
      const out: Post[] = [];
      const seen: Record<string, boolean> = {};
      for (const item of items) {
        const id = item?.id;
        const name = String(item?.NAME || "").trim();
        if (!id || !name) continue;
        const slug = name
          .toLowerCase()
          .replace(/\s+/g, "-")
          .replace(/[^a-z0-9:-]/g, "");
        const link = `${siteUrl}/movie/${id}/${slug}/`;
        if (seen[link]) continue;
        seen[link] = true;
        const imgPath = item?.tophu
          ? String(item.tophu)
          : item?.IMAGE
            ? `/Media/${String(item.IMAGE).replace(/^\/+/, "")}`
            : "";
        const image = imgPath ? absolutizeUrl(imgPath, siteUrl) : "";
        const printStr = String(item?.PRINT || "");
        const yr = /\b(19|20)\d{2}\b/.exec(printStr);
        const lang = String(item?.LANGUAGE || "").trim();
        out.push({
          title: yr ? `${name} ${yr[0]}` : name,
          link,
          image,
          ...(lang ? { tag: /dual/i.test(lang) ? "Dual Audio" : lang.slice(0, 20) } : {}),
          ...(yr ? { cornerTag: yr[0] } : {}),
        });
      }
      if (out.length > 0) return out;
    }
  } catch {
    // Fall through to HTML /searchmovie GET endpoint
  }

  // Fallback: cookie-free GET /searchmovie?name=...
  try {
    const res = await providerContext.axios.get<string>(
      `${siteUrl}/searchmovie?name=${encodeURIComponent(q)}`,
      {
        headers: {
          "User-Agent": DEFAULT_UA,
          Accept: "text/html,application/xhtml+xml",
          Referer: `${siteUrl}/`,
        },
        signal,
        timeout: REQUEST_TIMEOUT_MS,
      }
    );
    const html = typeof res.data === "string" ? res.data : "";
    if (!html) return [];
    const $ = providerContext.cheerio.load(html);
    return extractCards($, siteUrl);
  } catch (err) {
    throwProviderError("TheNextPlanet", "search", redactError(err));
  }
};
