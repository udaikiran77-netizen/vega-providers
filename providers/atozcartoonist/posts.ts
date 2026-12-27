import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostTitle,
  decodeEntities,
  extractPostImage,
  extractTagFromTitle,
  getSiteUrl,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

function mapWpPosts(items: any[]): Post[] {
  const out: Post[] = [];
  const seen: Record<string, boolean> = {};
  for (const p of items) {
    const id = p?.id;
    const rawTitle = String(p?.title?.rendered || "");
    const title = cleanPostTitle(rawTitle);
    const linkUrl = String(p?.link || "");
    if (!id || !title || !linkUrl) continue;
    const key = String(id);
    if (seen[key]) continue;
    seen[key] = true;
    const { tag, cornerTag } = extractTagFromTitle(decodeEntities(rawTitle));
    out.push({
      title,
      link: JSON.stringify({ id: Number(id), url: linkUrl }),
      image: extractPostImage(p),
      ...(tag ? { tag } : {}),
      ...(cornerTag ? { cornerTag } : {}),
    });
  }
  return out;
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
  const safePage = Math.max(1, Math.floor(page || 1));
  const catParam =
    filter && filter !== "latest" && /^\d+$/.test(filter.trim())
      ? `&categories=${encodeURIComponent(filter.trim())}`
      : "";
  const url = `${siteUrl}/wp-json/wp/v2/posts?per_page=18&page=${safePage}${catParam}&_embed=wp:featuredmedia&_fields=id,title,link,content,_embedded,_links`;

  try {
    const res = await providerContext.axios.get<any[]>(url, {
      headers: {
        "User-Agent": getUa(providerContext),
        Accept: "application/json",
        Referer: `${siteUrl}/`,
      },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    return Array.isArray(res.data) ? mapWpPosts(res.data) : [];
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 400 && safePage > 1) return [];
    throwProviderError("AtoZCartoonist", "catalog", redactError(err));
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
  const safePage = Math.max(1, Math.floor(page || 1));
  const url = `${siteUrl}/wp-json/wp/v2/posts?search=${encodeURIComponent(
    q
  )}&per_page=18&page=${safePage}&_embed=wp:featuredmedia&_fields=id,title,link,content,_embedded,_links`;

  try {
    const res = await providerContext.axios.get<any[]>(url, {
      headers: {
        "User-Agent": getUa(providerContext),
        Accept: "application/json",
        Referer: `${siteUrl}/`,
      },
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    });
    return Array.isArray(res.data) ? mapWpPosts(res.data) : [];
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 400 && safePage > 1) return [];
    throwProviderError("AtoZCartoonist", "search", redactError(err));
  }
};
