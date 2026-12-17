/**
 * Consensus check for the `max` accuracy mode: run the page through a second,
 * differently trained model and compare the results. A large disagreement is
 * strong evidence that at least one pass misread the page — including the
 * dangerous case where the engine is confidently wrong.
 */

/** Normalize text for comparison: lowercase letters/digits only. */
export function normalizeText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Set of normalized tokens. */
function tokenSet(text) {
  return new Set(normalizeText(text).split(' ').filter(Boolean))
}

/** Character bigrams of normalized text (spaces removed for stability). */
function bigrams(text) {
  const compact = normalizeText(text).replace(/\s+/g, '')
  const result = new Map()
  for (let index = 0; index < compact.length - 1; index += 1) {
    const gram = compact.slice(index, index + 2)
    result.set(gram, (result.get(gram) ?? 0) + 1)
  }
  return { grams: result, count: Math.max(0, compact.length - 1) }
}

/**
 * Similarity between two texts (0..1).
 *
 * Character-bigram Dice is used instead of a word-set Jaccard: it tolerates a
 * few wrong characters without collapsing on short pages, which keeps the
 * consensus check meaningful for both long documents and single lines.
 */
export function textSimilarity(first, second) {
  const a = bigrams(first)
  const b = bigrams(second)
  if (a.count === 0 && b.count === 0) return 1
  if (a.count === 0 || b.count === 0) return 0
  let common = 0
  for (const [gram, count] of a.grams) {
    const other = b.grams.get(gram)
    if (other !== undefined) common += Math.min(count, other)
  }
  return (2 * common) / (a.count + b.count)
}

/** Normalized line text used to pair lines between two passes. */
function lineKey(text) {
  return normalizeText(text)
}

/**
 * Find lines of the primary pass that the second pass does not corroborate.
 * @param primaryLines - lines from `linesFromRegions` for the first pass.
 * @param secondText - full text of the second pass.
 * @param limit - maximum reported disagreements.
 * @returns normalized snippets that differ between the two passes.
 */
export function disagreements(primaryLines, secondText, limit = 5) {
  const secondLines = new Set(
    String(secondText ?? '')
      .split(/\r?\n/)
      .map(lineKey)
      .filter(Boolean),
  )
  const secondTokens = tokenSet(secondText)
  const differing = []
  for (const line of primaryLines ?? []) {
    const key = lineKey(line.text)
    if (!key) continue
    if (secondLines.has(key)) continue
    const tokens = key.split(' ')
    const matched = tokens.filter(token => secondTokens.has(token)).length
    const overlap = tokens.length === 0 ? 0 : matched / tokens.length
    if (overlap < 0.6) {
      differing.push(line.text.slice(0, 120))
      if (differing.length >= limit) break
    }
  }
  return differing
}

/** Threshold below which the two passes are considered to disagree. */
export const CONSENSUS_THRESHOLD = 0.75
