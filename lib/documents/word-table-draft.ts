import { DocumentProblem, type WordTable } from "./model"
import { blankTable, changeTableShape, pasteTable, setTableCell } from "./word-table"

export type Point = { row: number; col: number }
type Step = { table: WordTable; at: Point }
export type Shape = Parameters<typeof changeTableShape>[3]
type Draft = Step & {
  undo: Step[]; redo: Step[]
  target?: Point
  typed?: number
  error?: string
}
type Action = { type: "focus" | "move"; at: Point } |
  { type: "text"; text: string; paste: boolean; at: Point; when: number } |
  { type: "import"; table: WordTable } |
  { type: "row" | "col"; shape: Shape } |
  { type: "style"; patch: Partial<Pick<WordTable, "align" | "theme" | "header">> } |
  { type: "undo" | "redo" }

export function draftTable(existing?: WordTable): Draft {
  return { table: existing ?? blankTable(), at: { row: 0, col: 0 }, undo: [], redo: [] }
}

function inside(table: WordTable, { row, col }: Point) {
  return { row: Math.max(0, Math.min(row, table.rows.length - 1)), col: Math.max(0, Math.min(col, table.align.length - 1)) }
}

function stack({ table, at }: Draft, old: Step[]) {
  return [{ table, at }, ...old.slice(0, 23)]
}

export function tableError(cause: unknown) {
  if (cause instanceof DocumentProblem) {
    if (cause.code === "limit") return "tableLimit"
    if (cause.code === "invalidTable") return "tableInvalid"
    return "error" + cause.code[0].toUpperCase() + cause.code.slice(1)
  }
  return "errorInvalid"
}

export function editTable(draft: Draft, action: Action): Draft {
  const { table, at, undo, redo } = draft
  function next(value: WordTable, active = at, target?: Point, typed?: number): Draft {
    const same = active.row === at.row && active.col === at.col
    const group = typed && draft.typed && typed >= draft.typed && typed - draft.typed < 700 && same
    return { table: value, at: active, target, typed, undo: group ? undo : stack(draft, undo), redo: [] }
  }
  try {
    switch (action.type) {
      case "focus":
        return at.row === action.at.row && at.col === action.at.col ? draft :
          { ...draft, at: action.at, target: undefined, typed: undefined }
      case "move": {
        const point = inside(table, action.at)
        return { ...draft, at: point, target: point, typed: undefined }
      }
      case "style": return next({ ...table, ...action.patch })
      case "undo": case "redo": {
        const [prev, ...tail] = draft[action.type]
        if (!prev) return draft
        return action.type === "undo"
          ? { ...prev, target: prev.at, undo: tail, redo: stack(draft, redo) }
          : { ...prev, target: prev.at, redo: tail, undo: stack(draft, undo) }
      }
      case "text": {
        const { row, col } = action.at
        return action.paste ? next(pasteTable(table, action.text, action.at), action.at) :
          next(setTableCell(table, row, col, action.text), action.at, undefined, action.when)
      }
      case "import": {
        const point = { row: 0, col: 0 }
        return next(action.table, point, point)
      }
      case "col": case "row": {
        const axis = action.type, move = action.shape
        const value = changeTableShape(table, axis, at[axis], move)
        const offset = move === "before" ? -1 : move === "remove" ? 0 : 1
        const point = inside(value, { ...at, [axis]: at[axis] + offset })
        return next(value, point, point)
      }
    }
  } catch (error) { return { ...draft, error: tableError(error) } }
}
