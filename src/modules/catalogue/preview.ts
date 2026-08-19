/**
 * Preview derivation — the shop window.
 *
 * `previewText` is what a guest is allowed to read of a prompt they have not
 * bought. It is written once at insert time and stored as a column, never
 * computed per request: it is part of the search vector, and a teaser that
 * varied with a request parameter would be a teaser an attacker could widen.
 *
 * Truncation is at a word boundary so the cut does not itself leak the shape of
 * the next word.
 */
export const PREVIEW_MAX_LENGTH = 140;

export function toPreviewText(promptText: string): string {
  const collapsed = promptText.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= PREVIEW_MAX_LENGTH) return collapsed;

  const cut = collapsed.slice(0, PREVIEW_MAX_LENGTH);
  const boundary = cut.lastIndexOf(' ');
  const kept = boundary > 0 ? cut.slice(0, boundary) : cut;
  return `${kept.trimEnd()}…`;
}
