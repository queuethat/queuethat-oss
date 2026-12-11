/**
 * Google's "write a review" page for a business, from its Place ID (Google's Place ID Finder shows
 * it). Null when the text is not a Place ID. The database decides which review links are accepted
 * (`private.review_url_ok`); this only builds the Google one.
 */
export function googleReviewLink(placeId: string): string | null {
  const id = placeId.trim();
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) return null;
  return `https://search.google.com/local/writereview?placeid=${id}`;
}
