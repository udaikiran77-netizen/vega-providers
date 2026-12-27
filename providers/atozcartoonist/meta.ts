import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostTitle,
  decodeEntities,
  extractPostImage,
  extractQuality,
  getSiteUrl,
  getUa,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

interface SourceEntry {
  url: string;
  label: string;
  quality?: string;
}

interface ParsedUnit {
  title: string;
  sources: SourceEntry[];
}

function isSupportedSourceUrl(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  return /gdflix\.|links\.atozcartoonist\.com\/(?:lulustream|voestream|gdrive|streamwish)|lulustream\.|luluvid\.|voe\.sx|swhoi\.|streamwish\.|drive\.google\.com|pixeldrain\./i.test(
    url
  );
}

function inferServerName(url: string, headingText: string, anchorText: string): string {
  const combined = `${headingText} ${anchorText}`.toLowerCase();
  const lower = url.toLowerCase();
  if (lower.includes("lulustream") || lower.includes("luluvid") || combined.includes("lulu")) {
    return "LuluStream";
  }
  if (lower.includes("streamwish") || lower.includes("swhoi") || combined.includes("streamwish")) {
    return "StreamWish";
  }
  if (lower.includes("voestream") || lower.includes("voe.sx") || combined.includes("voe")) {
    return "VoeStream";
  }
  if (lower.includes("gdrive") || lower.includes("drive.google.com") || combined.includes("googledrive")) {
    return "GoogleDrive";
  }
  if (lower.includes("gdflix") || combined.includes("gdflix")) {
    return "GDFlix";
  }
  if (lower.includes("pixeldrain")) {
    return "PixelDrain";
  }
  return decodeEntities(anchorText) || "Server";
}

function isServerOnlyHeading(text: string): boolean {
  const t = text.replace(/^[➥➤▶•\-–—\s]+/, "").trim();
  if (!t) return true;
  if (/^(?:watch online|download links|all episodes|movie info|series info|mini series|anime series|synopsis|note:|give credits|new episode|season\s+\d+\s+completed)/i.test(t)) {
    return true;
  }
  if (/\b(?:gdflix|googledrive|google drive|voestream|lulustream|pixeldrain|mega|gofile|hubcloud)\b/i.test(t)) {
    return true;
  }
  return false;
}

function parseUnitsFromContent(
  $: ReturnType<ProviderContext["cheerio"]["load"]>,
  defaultQuality?: string
): ParsedUnit[] {
  const units: ParsedUnit[] = [];

  // Strategy 1: Accordion items whose heading is an episode label (e.g. "S18E01 - Team 7, Assemble!")
  const episodeAccordions: ParsedUnit[] = [];
  $(".mks_accordion_item").each((_, el) => {
    const $item = $(el);
    const heading = $item.find(".mks_accordion_heading").first().text().replace(/\s+/g, " ").trim();
    if (!heading || isServerOnlyHeading(heading)) return;
    if (!/(?:S\d+\s*E\d+|E(?:p(?:isode)?)?\s*\.?\s*\d+|Part\s*\d+|Special|OVA|Movie)/i.test(heading)) {
      return;
    }
    const sources: SourceEntry[] = [];
    const seen: Record<string, boolean> = {};
    $item.find("a[href]").each((__, a) => {
      const href = ($(a).attr("href") || "").trim();
      if (!isSupportedSourceUrl(href) || seen[href]) return;
      seen[href] = true;
      const aText = $(a).text().replace(/\s+/g, " ").trim();
      const q = extractQuality(heading) || extractQuality(aText) || defaultQuality;
      sources.push({
        url: href,
        label: inferServerName(href, heading, aText),
        ...(q ? { quality: q } : {}),
      });
    });
    if (sources.length > 0) {
      episodeAccordions.push({ title: heading, sources });
    }
  });

  if (episodeAccordions.length >= 2) {
    return episodeAccordions;
  }

  // Strategy 2: Walk DOM in order and split on Part / Episode headings (e.g. "Part 1", "Part 2", "Part 3")
  let currentTitle = "Full Video";
  let currentSources: SourceEntry[] = [];
  const seenInUnit: Record<string, boolean> = {};

  const flush = () => {
    if (currentSources.length > 0) {
      units.push({ title: currentTitle, sources: currentSources });
    }
    currentSources = [];
    for (const k of Object.keys(seenInUnit)) delete seenInUnit[k];
  };

  $("h2, h3, h4, .mks_accordion_item, a[href]").each((_, el) => {
    const tag = ("tagName" in el ? String(el.tagName || "") : "").toLowerCase();
    const $el = $(el);

    if (tag === "h2" || tag === "h3" || tag === "h4") {
      const txt = $el.text().replace(/\s+/g, " ").trim();
      if (/^(?:part|episode|ep\.?)\s*\d+/i.test(txt) && txt.length < 80) {
        flush();
        currentTitle = txt;
      }
      return;
    }

    if ($el.hasClass("mks_accordion_item")) {
      const heading = $el.find(".mks_accordion_heading").first().text().replace(/\s+/g, " ").trim();
      $el.find("a[href]").each((__, a) => {
        const href = ($(a).attr("href") || "").trim();
        if (!isSupportedSourceUrl(href) || seenInUnit[href]) return;
        seenInUnit[href] = true;
        const aText = $(a).text().replace(/\s+/g, " ").trim();
        const q = extractQuality(heading) || extractQuality(aText) || defaultQuality;
        currentSources.push({
          url: href,
          label: inferServerName(href, heading, aText),
          ...(q ? { quality: q } : {}),
        });
      });
      return;
    }

    if (tag === "a" && $el.closest(".mks_accordion_item").length === 0) {
      const href = ($el.attr("href") || "").trim();
      if (!isSupportedSourceUrl(href) || seenInUnit[href]) return;
      seenInUnit[href] = true;
      const aText = $el.text().replace(/\s+/g, " ").trim();
      const q = extractQuality(aText) || defaultQuality;
      currentSources.push({
        url: href,
        label: inferServerName(href, "", aText),
        ...(q ? { quality: q } : {}),
      });
    }
  });
  flush();

  return units;
}

function extractInfoField(text: string, labels: string[]): string {
  for (const label of labels) {
    const re = new RegExp(`${label}\\s*:\\s*([^\\n]+)`, "i");
    const m = re.exec(text);
    if (m?.[1]) {
      const val = m[1].replace(/\s+/g, " ").trim();
      if (val) return val;
    }
  }
  return "";
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  provider: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const siteUrl = await getSiteUrl(providerContext);
  const ua = getUa(providerContext);

  let postId = 0;
  let webUrl = `${siteUrl}/`;
  try {
    const parsed = JSON.parse(link);
    postId = Number(parsed?.id) || 0;
    if (parsed?.url) webUrl = String(parsed.url);
  } catch {
    if (/^https?:\/\//i.test(link)) {
      webUrl = link;
    }
  }

  let post: any = null;
  if (postId > 0) {
    try {
      const apiUrl = `${siteUrl}/wp-json/wp/v2/posts/${postId}?_embed=wp:featuredmedia&_fields=id,title,link,content,_embedded,_links`;
      const res = await providerContext.axios.get<any>(apiUrl, {
        headers: { "User-Agent": ua, Accept: "application/json", Referer: `${siteUrl}/` },
        timeout: REQUEST_TIMEOUT_MS,
      });
      post = res.data;
    } catch (err) {
      throwProviderError("AtoZCartoonist", "meta", redactError(err));
    }
  } else {
    // Fallback: look up by slug extracted from URL
    const slugMatch = /\/([^/?#]+?)(?:\.html)?\/?$/i.exec(webUrl);
    const slug = slugMatch?.[1] || "";
    if (!slug) {
      throwProviderError("AtoZCartoonist", "meta", "Missing post ID or URL slug");
    }
    try {
      const res = await providerContext.axios.get<any[]>(
        `${siteUrl}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}&_embed=wp:featuredmedia&_fields=id,title,link,content,_embedded,_links`,
        {
          headers: { "User-Agent": ua, Accept: "application/json", Referer: `${siteUrl}/` },
          timeout: REQUEST_TIMEOUT_MS,
        }
      );
      post = Array.isArray(res.data) ? res.data[0] : null;
    } catch (err) {
      throwProviderError("AtoZCartoonist", "meta", redactError(err));
    }
  }

  if (!post?.content?.rendered) {
    throwProviderError("AtoZCartoonist", "meta", "Post content not found");
  }

  const rawTitle = decodeEntities(String(post?.title?.rendered || ""));
  const title = cleanPostTitle(rawTitle);
  const image = extractPostImage(post);
  const defaultQuality = extractQuality(rawTitle);
  const $ = providerContext.cheerio.load(String(post.content.rendered));
  const plainText = $.root()
    .text()
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ");

  const synopsis =
    extractInfoField(plainText, ["Synopsis", "Story", "Plot"]) ||
    decodeEntities(rawTitle);
  const language = extractInfoField(plainText, ["Language", "Audio"]);
  const genreStr = extractInfoField(plainText, ["Genre", "Genres"]);
  const qualityStr = extractInfoField(plainText, ["Quality"]);

  const tags: string[] = [];
  if (language) tags.push(language.slice(0, 60));
  if (qualityStr) tags.push(qualityStr.slice(0, 40));
  if (genreStr) {
    for (const g of genreStr.split(/[|,]/)) {
      const t = g.trim();
      if (t && tags.indexOf(t) === -1 && tags.length < 8) tags.push(t);
    }
  }

  const units = parseUnitsFromContent($, defaultQuality);
  const isMovie =
    units.length <= 1 &&
    (/movie/i.test(rawTitle) || units[0]?.title === "Full Video");

  const linkList: Link[] = [];
  if (units.length > 0) {
    linkList.push({
      title: isMovie ? title : `Episodes (${units.length})`,
      directLinks: units.map((u) => ({
        title: isMovie && units.length === 1 ? "Watch Movie" : u.title,
        type: isMovie ? "movie" : "series",
        link: JSON.stringify({ sources: u.sources, title: u.title }),
      })),
    });
  }

  return {
    title,
    image,
    poster: image,
    synopsis,
    imdbId: "",
    type: isMovie ? "movie" : "series",
    tags,
    linkList,
    webUrl: String(post?.link || webUrl),
  };
};
