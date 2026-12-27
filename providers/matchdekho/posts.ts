import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  CRICKET_API,
  FANCODE_API,
  fetchJsonSafe,
  FOOTBALL_API,
  getUa,
  pickMatchImage,
  redactError,
  resolveUrl,
  SITE_ICON,
  SITE_URL,
  SONYLIV_API,
  SPORTS_TV_API,
  WORLD_SPORTS_API,
} from "./config";

function statusTag(status: unknown, startTime?: unknown): string | undefined {
  const s = String(status || "").toUpperCase();
  if (s === "LIVE" || status === true) return "LIVE";
  if (s === "UPCOMING") {
    return typeof startTime === "string" && startTime.trim()
      ? startTime.trim().slice(0, 16)
      : "UPCOMING";
  }
  return undefined;
}

async function fetchFeaturedPosts(
  providerContext: ProviderContext,
  providerValue: string,
  signal?: AbortSignal
): Promise<Post[]> {
  const res = await providerContext.axios.get<string>(`${SITE_URL}/`, {
    headers: {
      Accept: "text/html",
      "User-Agent": getUa(providerContext),
      Referer: `${SITE_URL}/`,
    },
    signal,
    timeout: 12000,
  });
  const html = typeof res.data === "string" ? res.data : "";
  if (!html) return [];

  const $ = providerContext.cheerio.load(html);
  const posts: Post[] = [];
  const seen: Record<string, boolean> = {};

  $(".slide").each((_, el) => {
    const node = $(el);
    if (node.hasClass("clone")) return;
    const href = (node.find("a.watch").attr("href") || "").trim();
    if (!href) return;
    const slugMatch = /live\/([a-z0-9._-]+)/i.exec(href);
    const slug = slugMatch ? slugMatch[1] : href.replace(/^\/+/, "");
    if (!slug || seen[slug]) return;
    seen[slug] = true;

    const series = node.find(".series").text().trim();
    const teamsEl = node.find(".teams");
    const teams = teamsEl
      .text()
      .replace(/\s*[\u2228\u02c5]\s*/g, " vs ")
      .replace(/\s+/g, " ")
      .trim();
    const title = teams && series ? `${teams} - ${series}` : series || teams || slug;
    const imgSrc =
      node.find("img.poster").attr("src") ||
      node.find("source").attr("srcset") ||
      SITE_ICON;
    const rawState = (node.attr("data-t") || "").toUpperCase();

    posts.push({
      title,
      link: `featured:${slug}`,
      image: resolveUrl(imgSrc.split(",")[0].trim().split(/\s+/)[0]),
      tag: rawState === "LIVE" ? "LIVE" : rawState || undefined,
      provider: providerValue || "matchdekho",
    });
  });

  return posts;
}

async function fetchAllrounderPosts(
  providerContext: ProviderContext,
  kind: "cricket" | "football",
  providerValue: string,
  signal?: AbortSignal
): Promise<Post[]> {
  const apiUrl = kind === "cricket" ? CRICKET_API : FOOTBALL_API;
  const list = await fetchJsonSafe<any[]>(providerContext, apiUrl, signal);
  if (!Array.isArray(list)) return [];

  const posts: Post[] = [];
  for (const item of list) {
    if (!item || item.id === undefined || !item.title) continue;
    const streamCount = Array.isArray(item.dashStreams)
      ? item.dashStreams.length
      : 0;
    const tag =
      statusTag(item.status, item.event?.startTimeIST) ||
      (streamCount > 0 ? `${streamCount} streams` : undefined);
    posts.push({
      title: String(item.title),
      link: `${kind}:${item.id}`,
      image: pickMatchImage(item),
      tag,
      provider: providerValue || "matchdekho",
    });
  }
  return posts;
}

async function fetchFancodePosts(
  providerContext: ProviderContext,
  providerValue: string,
  signal?: AbortSignal
): Promise<Post[]> {
  const data = await fetchJsonSafe<any>(providerContext, FANCODE_API, signal);
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  const posts: Post[] = [];
  for (const m of matches) {
    if (!m || !m.match_id || !m.title) continue;
    const label = m.tournament && m.tournament !== m.category
      ? `${m.title} (${m.tournament})`
      : String(m.title);
    posts.push({
      title: label,
      link: `fancode:${m.match_id}`,
      image: pickMatchImage(m),
      tag: statusTag(m.status, m.startTime),
      provider: providerValue || "matchdekho",
    });
  }
  return posts;
}

async function fetchSportsTvPosts(
  providerContext: ProviderContext,
  providerValue: string,
  filterTerm?: string,
  signal?: AbortSignal
): Promise<Post[]> {
  const data = await fetchJsonSafe<any>(
    providerContext,
    SPORTS_TV_API,
    signal,
    "https://allrounder3-0.pages.dev/"
  );
  const channels = Array.isArray(data?.channels) ? data.channels : [];
  const terms = filterTerm
    ? filterTerm.toLowerCase().split("|").filter(Boolean)
    : [];
  const posts: Post[] = [];
  for (const ch of channels) {
    if (!ch || !ch.id || !ch.name) continue;
    const lowerName = String(ch.name).toLowerCase();
    if (terms.length > 0 && !terms.some((t) => lowerName.indexOf(t) >= 0)) {
      continue;
    }
    posts.push({
      title: String(ch.name).trim(),
      link: `tv:${ch.id}`,
      image: pickMatchImage(ch),
      tag: "LIVE TV",
      provider: providerValue || "matchdekho",
    });
  }
  return posts;
}

async function fetchSonyLivPosts(
  providerContext: ProviderContext,
  providerValue: string,
  signal?: AbortSignal
): Promise<Post[]> {
  const data = await fetchJsonSafe<any>(providerContext, SONYLIV_API, signal);
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  const posts: Post[] = [];
  for (const m of matches) {
    if (!m || !m.contentId || !m.event_name) continue;
    posts.push({
      title: String(m.event_name),
      link: `sonyliv:${m.contentId}`,
      image: pickMatchImage(m),
      tag: statusTag(m.isLive, m.startTime),
      provider: providerValue || "matchdekho",
    });
  }
  return posts;
}

async function fetchWorldSportsPosts(
  providerContext: ProviderContext,
  providerValue: string,
  signal?: AbortSignal
): Promise<Post[]> {
  const data = await fetchJsonSafe<any>(
    providerContext,
    WORLD_SPORTS_API,
    signal
  );
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  const posts: Post[] = [];
  for (const m of matches) {
    const id = m?.id || m?.match_id || m?.slug;
    const title = m?.title || m?.name;
    if (!id || !title) continue;
    posts.push({
      title: String(title),
      link: `world:${id}`,
      image: pickMatchImage(m),
      tag: statusTag(m.status, m.startTime),
      provider: providerValue || "matchdekho",
    });
  }
  return posts;
}

export const getPosts = async function ({
  filter,
  page = 1,
  providerValue = "matchdekho",
  signal,
  providerContext,
}: {
  filter: string;
  page?: number;
  providerValue?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  // All MatchDekho feeds are single-page live lists
  if (page && page > 1) {
    return [];
  }

  try {
    const f = (filter || "cricket").trim();
    if (f === "featured") {
      return await fetchFeaturedPosts(providerContext, providerValue, signal);
    }
    if (f === "cricket") {
      return await fetchAllrounderPosts(providerContext, "cricket", providerValue, signal);
    }
    if (f === "football") {
      return await fetchAllrounderPosts(providerContext, "football", providerValue, signal);
    }
    if (f === "fancode") {
      return await fetchFancodePosts(providerContext, providerValue, signal);
    }
    if (f === "sports_tv") {
      return await fetchSportsTvPosts(providerContext, providerValue, undefined, signal);
    }
    if (f.startsWith("tv_filter:")) {
      return await fetchSportsTvPosts(
        providerContext,
        providerValue,
        f.slice("tv_filter:".length),
        signal
      );
    }
    if (f === "sonyliv") {
      return await fetchSonyLivPosts(providerContext, providerValue, signal);
    }
    if (f === "world_sports") {
      return await fetchWorldSportsPosts(providerContext, providerValue, signal);
    }
    return await fetchAllrounderPosts(providerContext, "cricket", providerValue, signal);
  } catch (err) {
    if (signal && signal.aborted) return [];
    throwProviderError("matchdekho", "getPosts", redactError(err));
  }
};

export const getSearchPosts = async function ({
  searchQuery,
  page = 1,
  providerValue = "matchdekho",
  signal,
  providerContext,
}: {
  searchQuery: string;
  page?: number;
  providerValue?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  if (page && page > 1) return [];
  const q = (searchQuery || "").trim().toLowerCase();
  if (!q) return [];

  const results = await Promise.allSettled([
    fetchFeaturedPosts(providerContext, providerValue, signal),
    fetchAllrounderPosts(providerContext, "cricket", providerValue, signal),
    fetchAllrounderPosts(providerContext, "football", providerValue, signal),
    fetchFancodePosts(providerContext, providerValue, signal),
    fetchSportsTvPosts(providerContext, providerValue, undefined, signal),
    fetchSonyLivPosts(providerContext, providerValue, signal),
  ]);

  const seen: Record<string, boolean> = {};
  const matched: Post[] = [];
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const post of r.value) {
      if (seen[post.link]) continue;
      if (
        post.title.toLowerCase().indexOf(q) >= 0 ||
        (post.tag && post.tag.toLowerCase().indexOf(q) >= 0)
      ) {
        seen[post.link] = true;
        matched.push(post);
      }
    }
  }
  return matched;
};
