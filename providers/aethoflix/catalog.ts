import { Catalog } from "../types";

export const catalog: Catalog[] = [
  { title: "Trending Now", filter: "trending:all:week" },
  { title: "Top 10 Today", filter: "trending:all:day" },
  { title: "Popular Movies", filter: "movie:popular" },
  { title: "Popular Series", filter: "tv:popular" },
  { title: "Top Rated", filter: "movie:top_rated" },
  { title: "Bollywood", filter: "discover:movie:lang=hi&region=IN&sort_by=popularity.desc" },
  { title: "Hindi Dubbed", filter: "discover:movie:lang=en&vote_count.gte=300&sort_by=popularity.desc" },
  { title: "South Indian", filter: "discover:movie:lang=te|ta|ml|kn&sort_by=popularity.desc" },
  { title: "K-Drama", filter: "discover:tv:lang=ko&sort_by=popularity.desc" },
  { title: "Korean Movies", filter: "discover:movie:lang=ko&sort_by=popularity.desc" },
  { title: "Anime", filter: "discover:tv:genres=16&lang=ja&sort_by=popularity.desc" },
  { title: "Chinese", filter: "discover:movie:lang=zh&sort_by=popularity.desc" },
  { title: "Japanese", filter: "discover:movie:lang=ja&without_genres=16&sort_by=popularity.desc" },
];

export const genres: Catalog[] = [
  { title: "Action", filter: "discover:movie:genres=28&sort_by=popularity.desc" },
  { title: "Adventure", filter: "discover:movie:genres=12&sort_by=popularity.desc" },
  { title: "Animation", filter: "discover:movie:genres=16&sort_by=popularity.desc" },
  { title: "Comedy", filter: "discover:movie:genres=35&sort_by=popularity.desc" },
  { title: "Crime", filter: "discover:movie:genres=80&sort_by=popularity.desc" },
  { title: "Documentary", filter: "discover:movie:genres=99&sort_by=popularity.desc" },
  { title: "Drama", filter: "discover:movie:genres=18&sort_by=popularity.desc" },
  { title: "Family", filter: "discover:movie:genres=10751&sort_by=popularity.desc" },
  { title: "Fantasy", filter: "discover:movie:genres=14&sort_by=popularity.desc" },
  { title: "History", filter: "discover:movie:genres=36&sort_by=popularity.desc" },
  { title: "Horror", filter: "discover:movie:genres=27&sort_by=popularity.desc" },
  { title: "Music", filter: "discover:movie:genres=10402&sort_by=popularity.desc" },
  { title: "Mystery", filter: "discover:movie:genres=9648&sort_by=popularity.desc" },
  { title: "Romance", filter: "discover:movie:genres=10749&sort_by=popularity.desc" },
  { title: "Sci-Fi", filter: "discover:movie:genres=878&sort_by=popularity.desc" },
  { title: "Thriller", filter: "discover:movie:genres=53&sort_by=popularity.desc" },
  { title: "War", filter: "discover:movie:genres=10752&sort_by=popularity.desc" },
  { title: "Western", filter: "discover:movie:genres=37&sort_by=popularity.desc" },
];
