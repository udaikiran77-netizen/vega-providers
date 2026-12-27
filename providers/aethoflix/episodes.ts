import { EpisodeLink, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import { getImageUrl, redactError, tmdbGet } from "./config";

interface TmdbEpisode {
  episode_number?: number;
  season_number?: number;
  name?: string;
  overview?: string;
  still_path?: string | null;
}

interface TmdbSeasonResponse {
  season_number?: number;
  episodes?: TmdbEpisode[];
}

export const getEpisodes = async function ({
  url,
  providerContext,
}: {
  url: string;
  providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  let tmdbId = "";
  let seasonNumber = -1;

  const raw = (url || "").trim();
  const compact = /^tv:(\d+):(\d+)$/i.exec(raw);
  if (compact) {
    tmdbId = compact[1];
    seasonNumber = parseInt(compact[2], 10);
  } else if (raw.charAt(0) === "{") {
    try {
      const payload = JSON.parse(raw);
      tmdbId = String(payload?.tmdbId || payload?.id || "");
      seasonNumber =
        payload?.season !== undefined ? parseInt(String(payload.season), 10) : -1;
    } catch {
      return [];
    }
  }

  if (!tmdbId || isNaN(seasonNumber) || seasonNumber < 0) {
    return [];
  }

  try {
    const data = await tmdbGet<TmdbSeasonResponse>(
      providerContext,
      `/tv/${tmdbId}/season/${seasonNumber}`
    );
    if (!Array.isArray(data.episodes)) {
      return [];
    }

    const episodes: EpisodeLink[] = [];
    for (const ep of data.episodes) {
      if (!ep || typeof ep.episode_number !== "number" || ep.episode_number < 1) {
        continue;
      }
      const epNum = ep.episode_number;
      const sNum =
        typeof ep.season_number === "number" && ep.season_number >= 0
          ? ep.season_number
          : seasonNumber;
      const epTitle =
        ep.name && ep.name.trim() ? ep.name.trim() : `Episode ${epNum}`;
      const image = getImageUrl(ep.still_path);
      episodes.push({
        title: `Episode ${epNum} - ${epTitle}`,
        link: `tv:${tmdbId}:${sNum}:${epNum}`,
        description: ep.overview || undefined,
        image: image || undefined,
      });
    }

    return episodes;
  } catch (err) {
    throwProviderError("aethoflix", "getEpisodes", redactError(err));
  }
};
