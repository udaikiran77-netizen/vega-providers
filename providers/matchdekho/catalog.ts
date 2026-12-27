import { Catalog } from "../types";

export const catalog: Catalog[] = [
  { title: "Featured Live", filter: "featured" },
  { title: "Cricket Live & Upcoming", filter: "cricket" },
  { title: "Football Live & Upcoming", filter: "football" },
  { title: "FanCode Live", filter: "fancode" },
  { title: "Sports TV Channels", filter: "sports_tv" },
  { title: "SonyLIV Events", filter: "sonyliv" },
  { title: "World Sports", filter: "world_sports" },
];

export const genres: Catalog[] = [
  { title: "Cricket", filter: "cricket" },
  { title: "Football", filter: "football" },
  { title: "Sony Sports", filter: "tv_filter:sony" },
  { title: "Star Sports", filter: "tv_filter:star" },
  { title: "Hindi Channels", filter: "tv_filter:hindi" },
  { title: "Tamil & Telugu", filter: "tv_filter:tamil|telugu" },
];
