// Pure URL builders for the cat21-indexer REST API. Extracted from
// `Cat21ApiService` so they're testable without a service harness
// — a typo in `buildCatSvgUrl` ships broken `<img>` tags everywhere
// it's bound.

export function buildStatusUrl(baseUrl: string): string {
  return `${baseUrl}/api/status`;
}

export function buildLatestCatNumbersUrl(baseUrl: string, itemsPerPage: number): string {
  return `${baseUrl}/api/cats/numbers/${itemsPerPage}/1`;
}

/** The cat's picture as ordpool-parser draws it. */
export function buildCatSvgUrl(baseUrl: string, catNumber: number): string {
  return `${baseUrl}/api/cat/${catNumber}/image.svg`;
}

/** @deprecated A raster the backend renders from the picture; a page shows the parser's own, `buildCatSvgUrl`. */
export function buildCatImageUrl(baseUrl: string, catNumber: number): string {
  return `${baseUrl}/api/cat/${catNumber}/image.webp`;
}
