// The default Heading1…6 names in docx supply fonts but no outline
// levels. Write the levels on the style so later headings inherit them
// and PDF exporters can build the full hierarchy. Imported styles stay
// in their original part and never pass through this factory.
export function wordHeadingStyles() {
  const heading = (outlineLevel: number) => ({
    paragraph: { outlineLevel, keepNext: true, keepLines: true },
  })
  return {
    heading1: heading(0), heading2: heading(1), heading3: heading(2),
    heading4: heading(3), heading5: heading(4), heading6: heading(5),
  }
}
