import { Info, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  CRICKET_API,
  FANCODE_API,
  fetchJsonSafe,
  FOOTBALL_API,
  pickMatchImage,
  redactError,
  SITE_ICON,
  SITE_URL,
  SONYLIV_API,
  SPORTS_TV_API,
  WORLD_SPORTS_API,
} from "./config";

function buildMeta(
  title: string,
  synopsis: string,
  image: string,
  link: string,
  tags: string[],
  webUrl: string
): Info {
  const safeImg = image || SITE_ICON;
  return {
    title,
    synopsis,
    image: safeImg,
    poster: safeImg,
    imdbId: "",
    type: "movie",
    tags,
    webUrl,
    linkList: [
      {
        title: "Watch Live",
        directLinks: [
          {
            title: title || "Live Stream",
            link,
            type: "movie",
          },
        ],
      },
    ],
  };
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const raw = (link || "").trim();
  const sepIdx = raw.indexOf(":");
  if (sepIdx <= 0) {
    throwProviderError("matchdekho", "getMeta", new Error("Unrecognized link format"));
  }
  const kind = raw.slice(0, sepIdx).toLowerCase();
  const id = raw.slice(sepIdx + 1);

  try {
    if (kind === "cricket" || kind === "football") {
      const api = kind === "cricket" ? CRICKET_API : FOOTBALL_API;
      const list = await fetchJsonSafe<any[]>(providerContext, api);
      const item = Array.isArray(list)
        ? list.find((m) => String(m?.id) === id || String(m?.slug) === id)
        : null;
      if (item) {
        const start = item.event?.startTimeIST ? `Start: ${item.event.startTimeIST}` : "";
        const teams =
          item.event?.teamA && item.event?.teamB
            ? `${item.event.teamA} vs ${item.event.teamB}`
            : item.title;
        const count = Array.isArray(item.dashStreams) ? item.dashStreams.length : 0;
        const synopsis = [teams, start, count > 0 ? `${count} stream source(s) listed` : "Stream links appear near match start time"]
          .filter(Boolean)
          .join(" • ");
        const slug = item.slug || id;
        return buildMeta(
          String(item.title || teams),
          synopsis,
          pickMatchImage(item),
          `${kind}:${item.id}`,
          [kind === "cricket" ? "Cricket" : "Football", String(item.status || "Live").toUpperCase()],
          `${SITE_URL}/${kind}?slug=${encodeURIComponent(String(slug))}`
        );
      }
    }

    if (kind === "fancode") {
      const data = await fetchJsonSafe<any>(providerContext, FANCODE_API);
      const m = Array.isArray(data?.matches)
        ? data.matches.find((x: any) => String(x?.match_id) === id)
        : null;
      if (m) {
        const synopsis = [m.tournament, m.category, m.language, m.status]
          .filter(Boolean)
          .join(" • ");
        return buildMeta(
          String(m.title),
          synopsis || "FanCode Live Match",
          pickMatchImage(m),
          `fancode:${m.match_id}`,
          [String(m.category || "Sports"), "FanCode"],
          `${SITE_URL}/`
        );
      }
    }

    if (kind === "tv") {
      const data = await fetchJsonSafe<any>(
        providerContext,
        SPORTS_TV_API,
        undefined,
        "https://allrounder3-0.pages.dev/"
      );
      const ch = Array.isArray(data?.channels)
        ? data.channels.find((x: any) => String(x?.id) === id)
        : null;
      if (ch) {
        return buildMeta(
          String(ch.name).trim(),
          `24x7 Live Sports TV Channel on MatchDekho (DASH ClearKey).`,
          pickMatchImage(ch),
          `tv:${ch.id}`,
          ["Live TV", "Sports"],
          `${SITE_URL}/`
        );
      }
    }

    if (kind === "sonyliv") {
      const data = await fetchJsonSafe<any>(providerContext, SONYLIV_API);
      const m = Array.isArray(data?.matches)
        ? data.matches.find((x: any) => String(x?.contentId) === id)
        : null;
      if (m) {
        const synopsis = [m.event_category, m.broadcast_channel, m.audioLanguageName, m.isLive ? "LIVE" : "UPCOMING"]
          .filter(Boolean)
          .join(" • ");
        return buildMeta(
          String(m.event_name),
          synopsis,
          pickMatchImage(m),
          `sonyliv:${m.contentId}`,
          ["SonyLIV", String(m.event_category || "Sports")],
          `${SITE_URL}/sonyliv-player.html?id=${encodeURIComponent(id)}`
        );
      }
    }

    if (kind === "featured") {
      const title = id.replace(/-/g, " ").toUpperCase();
      return buildMeta(
        title,
        `Featured Live Event on MatchDekho (${id}).`,
        SITE_ICON,
        `featured:${id}`,
        ["Featured", "Live Sports"],
        `${SITE_URL}/live/${encodeURIComponent(id)}`
      );
    }

    if (kind === "world") {
      const data = await fetchJsonSafe<any>(providerContext, WORLD_SPORTS_API);
      const m = Array.isArray(data?.matches)
        ? data.matches.find((x: any) => String(x?.id || x?.match_id || x?.slug) === id)
        : null;
      if (m) {
        return buildMeta(
          String(m.title || m.name || id),
          String(m.tournament || m.category || "World Sports Live"),
          pickMatchImage(m),
          `world:${id}`,
          ["World Sports"],
          `${SITE_URL}/`
        );
      }
    }

    return buildMeta(
      id.replace(/[-_]/g, " "),
      "MatchDekho Live Sports Stream",
      SITE_ICON,
      raw,
      ["Sports", "Live"],
      `${SITE_URL}/`
    );
  } catch (err) {
    throwProviderError("matchdekho", "getMeta", redactError(err));
  }
};
