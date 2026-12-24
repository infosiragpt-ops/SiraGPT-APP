export const EDITOR_MAX_LINES = 25_000

// Repeated lines cannot anchor a move or identify a particular edit.
export function uniqueIndexes(lines: string[]) {
  const positions = new Map<string, number>()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    positions.set(line, positions.has(line) ? -1 : i)
  }
  return positions
}
