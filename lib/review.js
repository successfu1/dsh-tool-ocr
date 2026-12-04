/**
 * Review guidance: what a human should verify after OCR.
 *
 * Lists amounts, dates, numbers, quantities and uncertain regions, plus one
 * aggregate `needsReview` flag. Patterns cover Russian, English and the common
 * Chinese/Japanese currency and unit tokens, because the engine reads all of
 * them.
 */

/** Cap for one review list. */
const MAX_REVIEW_ITEMS = 30

/** Currency and amount markers. */
const CURRENCY = /(?:₽|руб\.?|рублей|рубля|р\.|€|£|¥|￥|元|人民币|美元|\$|usd|eur|jpy|gbp|cny|rmb|hkd)/i
/** Context words that turn a number into an amount. */
const AMOUNT_CONTEXT = /(?:сумм|итог|стоимост|цена|цен[аы]|оплат|счёт|счет|total|amount|subtotal|price|fee|cost|balance|payable)/i
const AMOUNT_PATTERN = /[-+]?\d[\d\s.,]*\s?(?:₽|руб\.?|рублей|рубля|€|£|¥|￥|\$|usd|eur|jpy|gbp|cny|rmb|hkd|元)/gi
const DATE_PATTERN = new RegExp(
  [
    '\\b\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4}\\b',
    '\\b\\d{4}-\\d{2}-\\d{2}\\b',
    '\\b\\d{1,2}\\s+(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр)\\w*\\s+\\d{2,4}',
    '\\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\s+\\d{1,2},?\\s+\\d{2,4}\\b',
    '\\b\\d{1,2}\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\s+\\d{2,4}\\b',
  ].join('|'),
  'gi',
)
const NUMBER_PATTERN = /[-+]?\d+(?:[.,]\d+)*/g
/** A number followed by a unit of measure or count. */
const QUANTITY_PATTERN = new RegExp(
  '\\d+(?:[.,]\\d+)?\\s*(?:шт\\.?|кг|мг|г|км|см|мм|м\\b|л|мл|час|ч\\b|мин|сек|дн|сут|%|°c|gb|mb|tb|kb|pcs\\.?|pieces?|items?|个|件|台|套|页)',
  'gi',
)
/** A short numeric token, used to decide whether a line carries an amount. */
function numericTokens(text) {
  return String(text ?? '').match(NUMBER_PATTERN) ?? []
}

/** Collect unique, non-empty, capped values in input order. */
function unique(values) {
  return [...new Set(values.map(value => String(value).trim()).filter(Boolean))].slice(0, MAX_REVIEW_ITEMS)
}

/**
 * Build the review section from the line model.
 * @param lines - lines produced by `linesFromRegions`.
 * @param text - full recognized text, used as an amount fallback.
 * @returns lists of values to verify and one aggregate flag.
 */
export function reviewFromLines(lines, text = '') {
  const amounts = []
  const dates = []
  const numbers = []
  const quantities = []
  const uncertain = []
  for (const line of lines ?? []) {
    const source = line.text ?? ''
    const matchedAmounts = source.match(AMOUNT_PATTERN) ?? []
    if (matchedAmounts.length > 0) {
      amounts.push(...matchedAmounts)
    } else if ((CURRENCY.test(source) || AMOUNT_CONTEXT.test(source)) && numericTokens(source).length > 0) {
      amounts.push(source)
    }
    dates.push(...(source.match(DATE_PATTERN) ?? []))
    numbers.push(...(source.match(NUMBER_PATTERN) ?? []))
    quantities.push(...(source.match(QUANTITY_PATTERN) ?? []))
    uncertain.push(...(line.uncertain ?? []))
  }
  if (amounts.length === 0 && text) {
    amounts.push(...(text.match(AMOUNT_PATTERN) ?? []))
  }
  const review = {
    amounts: unique(amounts.map(value => value.replace(/^\[\[|\]\]$/g, ''))),
    dates: unique(dates),
    numbers: unique(numbers),
    quantities: unique(quantities),
    uncertain: unique(uncertain.filter(value => /[\p{L}\p{N}]/u.test(value))),
  }
  return {
    ...review,
    needsReview: review.amounts.length > 0
      || review.dates.length > 0
      || review.quantities.length > 0
      || review.uncertain.length > 0,
  }
}
