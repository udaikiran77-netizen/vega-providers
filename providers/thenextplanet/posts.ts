import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  DEFAULT_UA,
  extractCards,
  extractCsrfToken,
  getSiteUrl,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

function buildPageUrl(siteUrl: string, filter: string, page: number): string {
  const safePage = Math.max(1, Math.floor(page || 1));
  const raw = (filter || "/trending").trim();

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
    // South Movies page has no cpage endpoint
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
  try {
    const homeRes = await providerContext.axios.get<string>(`${siteUrl}/`, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml",
      },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    const homeHtml = typeof homeRes.data === "string" ? homeRes.data : "";
    const { csrfCookie, csrfForm } = extractCsrfToken(
      homeRes.headers as Record<string, any>,
      homeHtml
    );

    const body = `csrfmiddlewaretoken=${encodeURIComponent(
      csrfForm
    )}&name=${encodeURIComponent(q)}`;
    const res = await providerContext.axios.post<string>(
      `${siteUrl}/searchmovie`,
      body,
      {
        headers: {
          "User-Agent": DEFAULT_UA,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html,application/xhtml+xml",
          Referer: `${siteUrl}/`,
          Origin: siteUrl,
          ...(csrfCookie ? { Cookie: csrfCookie } : {}),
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
