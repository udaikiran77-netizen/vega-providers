import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostTitle,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
  SITE_ICON,
  SITE_URL,
  WP_API,
} from "./config";

interface WpPost {
  id?: number;
  link?: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
  _embedded?: {
    "wp:featuredmedia"?: Array<{ source_url?: string }>;
  };
}

function extractImage(post: WpPost): string {
  const featured = post._embedded?.["wp:featuredmedia"]?.[0]?.source_url;
  if (featured && /^https?:\/\//i.test(featured)) {
    return featured;
  }
  const html = post.content?.rendered || "";
  const match = /<img[^>]+src="(https?:\/\/[^"]+)"/i.exec(html);
  if (match && match[1]) {
    return match[1];
  }
  return SITE_ICON;
}

function mapWpPosts(items: WpPost[], providerValue: string): Post[] {
  if (!Array.isArray(items)) return [];
  const posts: Post[] = [];
  for (const p of items) {
    if (!p || !p.id) continue;
    const rawTitle = p.title?.rendered || "";
    const title = cleanPostTitle(rawTitle);
    if (!title) continue;
    posts.push({
      title,
      link: `post:${p.id}`,
      image: extractImage(p),
      provider: providerValue || "toonworld4all",
    });
  }
  return posts;
}

async function fetchWpPosts(
  providerContext: ProviderContext,
  queryParts: string[],
  signal?: AbortSignal
): Promise<WpPost[]> {
  const url = `${WP_API}/posts?${queryParts.join("&")}&_embed`;
  const res = await providerContext.axios.get<WpPost[]>(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": getUa(providerContext),
      Referer: `${SITE_URL}/`,
    },
    signal,
    timeout: REQUEST_TIMEOUT_MS,
  });
  return Array.isArray(res.data) ? res.data : [];
}

export const getPosts = async function ({
  filter,
  page = 1,
  providerValue = "toonworld4all",
  signal,
  providerContext,
}: {
  filter: string;
  page?: number;
  providerValue?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  try {
    const safePage = page > 0 ? page : 1;
    const parts = [`per_page=20`, `page=${safePage}`];
    const f = (filter || "latest").trim();
    if (f.startsWith("cat:")) {
      const catId = f.slice("cat:".length).replace(/[^\d,]/g, "");
      if (catId) {
        parts.push(`categories=${catId}`);
      }
    }
    const items = await fetchWpPosts(providerContext, parts, signal);
    return mapWpPosts(items, providerValue);
  } catch (err: any) {
    if (signal && signal.aborted) return [];
    // WordPress returns 400 when requesting a page past total pages
    if (err?.response?.status === 400) return [];
    throwProviderError("toonworld4all", "getPosts", redactError(err));
  }
};

export const getSearchPosts = async function ({
  searchQuery,
  page = 1,
  providerValue = "toonworld4all",
  signal,
  providerContext,
}: {
  searchQuery: string;
  page?: number;
  providerValue?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const q = (searchQuery || "").trim();
  if (!q) return [];
  try {
    const safePage = page > 0 ? page : 1;
    const parts = [
      `per_page=20`,
      `page=${safePage}`,
      `search=${encodeURIComponent(q)}`,
    ];
    const items = await fetchWpPosts(providerContext, parts, signal);
    return mapWpPosts(items, providerValue);
  } catch (err: any) {
    if (signal && signal.aborted) return [];
    if (err?.response?.status === 400) return [];
    throwProviderError("toonworld4all", "getSearchPosts", redactError(err));
  }
};
