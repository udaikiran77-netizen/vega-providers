import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  DEFAULT_SITE_URL,
  getImageUrl,
  parseMediaRef,
  redactError,
  tmdbGet,
} from "./config";

interface TmdbGenre {
  id: number;
  name: string;
}

interface TmdbSeasonSummary {
  season_number: number;
  name?: string;
  episode_count?: number;
}

interface TmdbDetail {
  id: number;
  title?: string;
  name?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  genres?: TmdbGenre[];
  imdb_id?: string | null;
  external_ids?: {
    imdb_id?: string | null;
  };
  seasons?: TmdbSeasonSummary[];
  credits?: {
    cast?: Array<{ name?: string }>;
  };
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const ref = parseMediaRef(link);
  if (!ref) {
    throwProviderError("aethoflix", "getMeta", new Error("Unrecognized link format"));
  }

  try {
    const isTv = ref.mediaType === "tv";
    const path = isTv ? `/tv/${ref.tmdbId}` : `/movie/${ref.tmdbId}`;
    const data = await tmdbGet<TmdbDetail>(providerContext, path, {
      append_to_response: "external_ids,credits",
    });

    const title = (isTv ? data.name || data.title : data.title || data.name) || "";
    const synopsis = data.overview || "";
    const image =
      getImageUrl(data.backdrop_path, true) || getImageUrl(data.poster_path);
    const poster = getImageUrl(data.poster_path) || image;
    const imdbId = data.imdb_id || data.external_ids?.imdb_id || "";
    const tags = Array.isArray(data.genres)
      ? data.genres.map((g) => g.name).filter(Boolean)
      : [];
    const cast = Array.isArray(data.credits?.cast)
      ? data.credits!.cast
          .slice(0, 10)
          .map((c) => c.name || "")
          .filter(Boolean)
      : [];
    const rating =
      typeof data.vote_average === "number" && data.vote_average > 0
        ? data.vote_average.toFixed(1)
        : undefined;

    const linkList: Link[] = [];

    if (!isTv) {
      linkList.push({
        title: title || "Movie",
        quality: "auto",
        episodesLink: "",
        directLinks: [
          {
            title: title || "Watch Movie",
            link: `movie:${ref.tmdbId}`,
            type: "movie",
          },
        ],
      });
    } else if (Array.isArray(data.seasons)) {
      const sortedSeasons = data.seasons
        .filter(
          (s) =>
            s &&
            typeof s.season_number === "number" &&
            s.season_number >= 0 &&
            (s.episode_count === undefined || s.episode_count > 0)
        )
        .slice()
        .sort((a, b) => {
          if (a.season_number === 0 && b.season_number !== 0) return 1;
          if (b.season_number === 0 && a.season_number !== 0) return -1;
          return a.season_number - b.season_number;
        });

      for (const season of sortedSeasons) {
        const sNum = season.season_number;
        const label =
          season.name && season.name.trim()
            ? season.name.trim()
            : sNum === 0
              ? "Specials"
              : `Season ${sNum}`;
        linkList.push({
          title: label,
          episodesLink: `tv:${ref.tmdbId}:${sNum}`,
        });
      }
    }

    return {
      title: String(title),
      synopsis: String(synopsis),
      image,
      poster,
      imdbId: String(imdbId),
      tmdbId: String(ref.tmdbId),
      type: isTv ? "series" : "movie",
      linkList,
      tags,
      rating,
      cast,
      webUrl: `${DEFAULT_SITE_URL}/watch/${isTv ? "tv" : "movie"}/${ref.tmdbId}`,
    };
  } catch (err) {
    throwProviderError("aethoflix", "getMeta", redactError(err));
  }
};
