import { CatalogList } from "../types";

export const catalog: CatalogList = [
  { title: "Latest Galleries", filter: "/" },
  { title: "Western", filter: "/category/western/" },
  { title: "Doujinshi", filter: "/category/doujinshi/" },
  { title: "Artist CG", filter: "/category/artist-cg/" },
  { title: "Incest", filter: "/tag/incest/" },
  // IMHentai has no single family tag; merge the family-related tags.
  { title: "Family", filter: "multi:/tag/mother/|/tag/sister/|/tag/brother/|/tag/father/" },
  { title: "Popular", filter: "/popular/" },
];

export const genres: CatalogList = catalog;
