import { EpisodeLink, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  getSiteUrl,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

interface DgtEpisode {
  id: number;
  series_id: number;
  season?: number;
  episode?: number;
  label?: string;
  name?: string;
  overview?: string;
  still?: string;
  url?: string;
}

export const getEpisodes = async function ({
  url,
  providerContext,
}: {
  url: string;
  providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  let seriesId = 0;
  let season = "1";
  try {
    const parsed = JSON.parse(url);
    seriesId = Number(parsed?.series_id) || 0;
    season = parsed?.season !== undefined ? String(parsed.season) : "1";
  } catch {
    throwProviderError("AnimeDekho", "episodes", "Invalid season reference");
  }

  if (!seriesId) {
    throwProviderError("AnimeDekho", "episodes", "Missing series ID");
  }

  const siteUrl = await getSiteUrl(providerContext);
  const apiUrl = `${siteUrl}/wp-json/dgt/v1/episodes?series=${encodeURIComponent(
    String(seriesId)
  )}&season=${encodeURIComponent(season)}`;

  let data: any = null;
  try {
    const res = await providerContext.axios.get<any>(apiUrl, {
      headers: {
        "User-Agent": getUa(providerContext),
        Accept: "application/json",
        Referer: `${siteUrl}/`,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });
    data = res.data;
  } catch (err) {
    throwProviderError("AnimeDekho", "episodes", redactError(err));
  }

  const episodes: DgtEpisode[] = Array.isArray(data?.episodes) ? data.episodes : [];
  return episodes.map((ep) => {
    const numLabel =
      ep.label ||
      (ep.episode !== undefined
        ? `S${ep.season ?? (season || 1)} E${ep.episode}`
        : `Episode ${ep.id}`);
    const title = ep.name ? `${numLabel} - ${ep.name}` : numLabel;
    return {
      title,
      link: JSON.stringify({
        post_id: ep.series_id || seriesId,
        episode_id: ep.id,
        url: ep.url || `${siteUrl}/`,
      }),
      ...(ep.overview ? { description: ep.overview } : {}),
      ...(ep.still ? { image: ep.still } : {}),
    };
  });
};
