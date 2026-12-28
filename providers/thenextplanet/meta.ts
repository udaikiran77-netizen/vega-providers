import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  absolutizeUrl,
  DEFAULT_UA,
  getSiteUrl,
  redactError,
  REQUEST_TIMEOUT_MS,
} from "./config";

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  provider: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const siteUrl = await getSiteUrl(providerContext);
  const fullUrl = absolutizeUrl(link, siteUrl);

  let html = "";
  try {
    const res = await providerContext.axios.get<string>(fullUrl, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml",
        Referer: `${siteUrl}/`,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });
    html = typeof res.data === "string" ? res.data : "";
  } catch (err) {
    throwProviderError("TheNextPlanet", "meta", redactError(err));
  }

  if (!html) {
    throwProviderError("TheNextPlanet", "meta", "Empty response from detail page");
  }

  const $ = providerContext.cheerio.load(html);
  const h1Text = $("h1").first().text().replace(/\s+/g, " ").trim();
  const title =
    h1Text
      .replace(/\s+(?:Full\s+)?Movie\s+Download.*$/i, "")
      .replace(/\s+Download.*$/i, "")
      .trim() ||
    $("title").text().replace(/\s*-\s*\[Download\].*$/i, "").trim() ||
    "Untitled";
  const image = absolutizeUrl(
    $('meta[property="og:image"]').attr("content") || "",
    siteUrl
  );
  const synopsis =
    $('meta[name="description"]').attr("content")?.trim() || h1Text;

  const mnameMatch = /var\s+movieName\s*=\s*['"]([^'"]+)['"]/.exec(html);
  const midMatch = /var\s+movieId\s*=\s*['"]?(\d+)['"]?/.exec(html);
  const mname = mnameMatch?.[1] || "";
  const mid = midMatch?.[1] || "";

  const isSeries =
    /Season[-\s]*\d+|\bS\d{2}\b|\bEP?\d{2}\b/i.test(`${title} ${mname}`);
  const tags: string[] = [];
  if (/dual/i.test(h1Text)) tags.push("Dual Audio");
  if (/hindi/i.test(h1Text)) tags.push("Hindi");
  if (/telugu/i.test(h1Text)) tags.push("Telugu");
  if (/tamil/i.test(h1Text)) tags.push("Tamil");
  if (/english/i.test(h1Text)) tags.push("English");
  const yr = /\b(19|20)\d{2}\b/.exec(h1Text);
  if (yr?.[0]) tags.push(yr[0]);

  const linkList: Link[] = [];
  if (mname && mid) {
    linkList.push({
      title,
      directLinks: [
        {
          title: isSeries ? "Play / Check Stream" : "Watch Movie",
          type: isSeries ? "series" : "movie",
          link: JSON.stringify({
            mname,
            mid,
            url: fullUrl,
          }),
        },
      ],
    });
  }

  return {
    title,
    image,
    poster: image,
    synopsis,
    imdbId: "",
    type: isSeries ? "series" : "movie",
    tags,
    linkList,
    webUrl: fullUrl,
  };
};
