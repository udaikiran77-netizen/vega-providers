import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import { getImageUrl, redactError, tmdbGet } from "./config";

interface TmdbListResponse {
  page?: number;
  results?: TmdbItem[];
}

interface TmdbItem {
  id?: number;
  media_type?: string;
  title?: string;
  name?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  adult?: boolean;
}

function mapItems(
  items: TmdbItem[] | undefined,
  fallbackType: "movie" | "tv" | null,
  providerValue: string
): Post[] {
  if (!Array.isArray(items)) {
    return [];
  }
  const posts: Post[] = [];
  for (const item of items) {
    if (!item || typeof item.id !== "number" || item.adult === true) {
      continue;
    }
    const rawType = item.media_type
      ? item.media_type.toLowerCase()
      : fallbackType;
    if (rawType !== "movie" && rawType !== "tv") {
      continue;
    }
    const title =
      (rawType === "tv" ? item.name || item.title : item.title || item.name) ||
      "";
    const image = getImageUrl(item.poster_path || item.backdrop_path);
    if (!title || !image) {
      continue;
    }
    posts.push({
      title: String(title),
      link: `${rawType}:${item.id}`,
      image,
      provider: providerValue || "aethoflix",
    });
  }
  return posts;
}

function parseFilterSpec(filter: string): {
  path: string;
  params: Record<string, string | number | boolean>;
  fallbackType: "movie" | "tv" | null;
} {
  const f = (filter || "trending:all:week").trim();

  if (f.startsWith("trending:")) {
    const parts = f.split(":");
    const media = parts[1] === "movie" || parts[1] === "tv" ? parts[1] : "all";
    const window = parts[2] === "day" ? "day" : "week";
    return {
      path: `/trending/${media}/${window}`,
      params: {},
      fallbackType: media === "all" ? null : media,
    };
  }

  if (f.startsWith("movie:")) {
    const endpoint = f.slice("movie:".length) || "popular";
    return {
      path: `/movie/${endpoint}`,
      params: { include_adult: false },
      fallbackType: "movie",
    };
  }

  if (f.startsWith("tv:")) {
    const endpoint = f.slice("tv:".length) || "popular";
    return {
      path: `/tv/${endpoint}`,
      params: { include_adult: false },
      fallbackType: "tv",
    };
  }

  if (f.startsWith("discover:")) {
    const rest = f.slice("discover:".length);
    const colonIdx = rest.indexOf(":");
    const media =
      (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest) === "tv" ? "tv" : "movie";
    const queryStr = colonIdx >= 0 ? rest.slice(colonIdx + 1) : "";
    const params: Record<string, string | number | boolean> = {
      include_adult: false,
    };
    if (queryStr) {
      for (const pair of queryStr.split("&")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx <= 0) continue;
        const k = pair.slice(0, eqIdx).trim();
        const v = pair.slice(eqIdx + 1).trim();
        if (!k || !v) continue;
        if (k === "lang") {
          params.with_original_language = v;
        } else if (k === "genres") {
          params.with_genres = v;
        } else {
          params[k] = v;
        }
      }
    }
    return {
      path: `/discover/${media}`,
      params,
      fallbackType: media,
    };
  }

  return {
    path: "/trending/all/week",
    params: {},
    fallbackType: null,
  };
}

export const getPosts = async function ({
  filter,
  page = 1,
  providerValue = "aethoflix",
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
    const spec = parseFilterSpec(filter);
    const data = await tmdbGet<TmdbListResponse>(
      providerContext,
      spec.path,
      { ...spec.params, page: page > 0 ? page : 1 },
      signal
    );
    return mapItems(data.results, spec.fallbackType, providerValue);
  } catch (err) {
    if (signal && signal.aborted) {
      return [];
    }
    throwProviderError("aethoflix", "getPosts", redactError(err));
  }
};

export const getSearchPosts = async function ({
  searchQuery,
  page = 1,
  providerValue = "aethoflix",
  signal,
  providerContext,
}: {
  searchQuery: string;
  page?: number;
  providerValue?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const query = (searchQuery || "").trim();
  if (!query) {
    return [];
  }
  try {
    const data = await tmdbGet<TmdbListResponse>(
      providerContext,
      "/search/multi",
      {
        query,
        include_adult: false,
        page: page > 0 ? page : 1,
      },
      signal
    );
    return mapItems(data.results, null, providerValue);
  } catch (err) {
    if (signal && signal.aborted) {
      return [];
    }
    throwProviderError("aethoflix", "getSearchPosts", redactError(err));
  }
};
