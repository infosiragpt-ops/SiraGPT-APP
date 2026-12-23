import { alignText, type TextDifference } from "../documents/text-difference"
import { MAX_PASSAGES, QUOTE_LIMIT, quotedText, type Passage, type Quotation, type Reading } from "./reader-notebook"

// Check the literal wording independently of the diff. An unchanged sentence
// can be repeated or moved. Never infer a new citation anchor from an alignment.
function occurrences(text: string, passages: readonly Passage[]) {
  let count = 0, first = 0
  for (const passage of passages) {
    for (let i = passage.text.indexOf(text); i >= 0; i = passage.text.indexOf(text, i + 1)) {
      if (!count) first = passage.index + 1
      count++
    }
  }
  return { count, first }
}

export function compareReadings(selected: Reading, tab: Reading, quotes: readonly Quotation[]) {
  // Match both sides of a redirect. Sharing an origin, title or canonical
  // path is not enough to compare documents with different parameters.
  if (selected.requested !== tab.requested || selected.url !== tab.url ||
    selected.passages.length > MAX_PASSAGES || tab.passages.length > MAX_PASSAGES ||
    quotes.length > QUOTE_LIMIT) return null

  const differences: TextDifference<Passage>[] = []
  alignText({ before: selected.passages, after: tab.passages }, { differences, approximate: false }, {
    left: (MAX_PASSAGES + 1) ** 2,
  })
  const checks = quotes.filter(quote => quote.reading === selected).map(quote => {
    const text = quotedText(quote)
    return { text, passage: quote.index + 1, ...occurrences(text, tab.passages) }
  })
  return { differences, checks, partial: selected.partial || tab.partial }
}
