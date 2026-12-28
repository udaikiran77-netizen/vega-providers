import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  DEFAULT_UA,
  extractCards,
  getSiteUrl,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

function buildPageUrl(siteUrl: string, filter: string, page: number): string {
  const safePage = Math.max(1, Math.floor(page || 1));
  const clean = (filter || "/anime-series.html").trim().replace(/\/+$/, "");
  if (safePage <= 1) return `${siteUrl}${clean.startsWith("/") ? "" : "/"}${clean}`;
  return `${siteUrl}${clean.startsWith("/") ? "" : "/"}${clean}/page/${safePage}`;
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
    throwProviderError("AnimeSolo", "catalog", redactError(err));
  }
};

function extractSessionCookies(headers: Record<string, any> | undefined): string {
  const raw = headers?.["set-cookie"] || headers?.["Set-Cookie"];
  if (!raw) return "";
  const arr = Array.isArray(raw) ? raw : [String(raw)];
  return arr
    .map((c) => String(c).split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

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
  if (page > 1) return []; // searchqq3.php returns full results in one page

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
    const csrfMatch = /name=["']csrf_token["']\s+value=["']([^"']+)["']/i.exec(homeHtml);
    const csrf = csrfMatch?.[1] || "";
    const cookies = extractSessionCookies(homeRes.headers as Record<string, any>);

    const body = `csrf_token=${encodeURIComponent(csrf)}&search=${encodeURIComponent(q)}`;
    const res = await providerContext.axios.post<string>(
      `${siteUrl}/searchqq3.php`,
      body,
      {
        headers: {
          "User-Agent": DEFAULT_UA,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html,application/xhtml+xml",
          Referer: `${siteUrl}/`,
          Origin: siteUrl,
          ...(cookies ? { Cookie: cookies } : {}),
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
    throwProviderError("AnimeSolo", "search", redactError(err));
  }
};
