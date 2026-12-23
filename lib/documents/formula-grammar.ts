import { requireValue } from "./model"

// Static validation only. Excel/Calc does the actual recalculation on open.
// There is no dynamic dispatch, reference construction or expression eval.
const numeric = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
export function simpleNumber(value: string): boolean {
  return numeric.test(value) && value.replace(/[-.]/g, "").length <= 15 && Number.isFinite(Number(value))
}

type Reference = {
  row: number
  col: number
  fixedRow: boolean
  fixedCol: boolean
  start: number
  end: number
}
export type FormulaRange = { from: Reference; to?: Reference }
type Area = { type: "area"; width: number; height: number }
type Single = { type: "single"; exact?: boolean; literal?: number; matchSize?: number; cell?: true }
type Arg = Area | Single | { type: "criterion" }
const scalar: Single = { type: "single" }
function area(arg: Arg): Area {
  if (arg.type === "area") return arg
  requireValue(arg.type === "single" && arg.cell, "formula")
  return { type: "area", width: 1, height: 1 }
}

function sameSize(first: Area, other: Arg) {
  const next = area(other)
  requireValue(first.width === next.width && first.height === next.height, "formula")
}

function positiveIndex(index: Arg, limit: number, match = false) {
  requireValue(index.type === "single", "formula")
  if (match && index.matchSize) requireValue(index.matchSize === limit, "formula")
  else requireValue(index.literal !== undefined && Number.isInteger(index.literal) &&
    index.literal >= 1 && index.literal <= limit, "formula")
}

const reductions = new Set(["SUM", "MIN", "MAX", "AVERAGE", "COUNT", "COUNTA", "MEDIAN", "PRODUCT",
  "VAR", "VARP", "STDEV", "STDEVP", "AND", "OR"])
const unary = new Set(["ABS", "INT", "SQRT", "SIGN", "NOT"])
const binary = new Set(["ROUND", "ROUNDUP", "ROUNDDOWN", "MOD", "POWER", "IFERROR"])

function checkFunction(name: string, args: Arg[]): Single {
  const n = args.length
  requireValue(n >= 1 && n <= 30, "formula")
  if (reductions.has(name)) {
    requireValue(args.every(arg => arg.type !== "criterion"), "formula")
  } else if (unary.has(name) || binary.has(name) || name === "IF" || name === "TRUNC") {
    requireValue(args.every(arg => arg.type === "single"), "formula")
    requireValue(unary.has(name) ? n === 1 : binary.has(name) ? n === 2 : name === "IF" ? n === 3 : n <= 2, "formula")
  } else if (name === "COUNTBLANK") {
    requireValue(n === 1, "formula")
    area(args[0])
  } else if (name === "LARGE" || name === "SMALL") {
    requireValue(n === 2, "formula")
    const range = area(args[0])
    positiveIndex(args[1], range.width * range.height)
  } else if (name === "SUMPRODUCT") {
    const shape = area(args[0])
    for (const other of args.slice(1)) sameSize(shape, other)
  } else if (name === "SUMIF" || name === "AVERAGEIF" || name === "COUNTIF") {
    requireValue((n === 2 || n === 3 && name !== "COUNTIF") && args[1].type !== "area", "formula")
    const shape = area(args[0])
    if (args[2]) sameSize(shape, args[2])
  } else if (name === "SUMIFS" || name === "AVERAGEIFS" || name === "COUNTIFS") {
    const offset = name === "COUNTIFS" ? 0 : 1
    requireValue(n > offset && (n - offset) % 2 === 0, "formula")
    const shape = area(args[0])
    for (let i = offset; i < n; i += 2) {
      sameSize(shape, args[i])
      requireValue(args[i + 1].type !== "area", "formula")
    }
  } else if (name === "VLOOKUP" || name === "HLOOKUP") {
    requireValue(n === 4 && args[0].type === "single" &&
      args[3].type === "single" && (args[3].literal === 0 || args[3].exact), "formula")
    const range = area(args[1])
    positiveIndex(args[2], name === "VLOOKUP" ? range.width : range.height)
  } else if (name === "MATCH") {
    requireValue(n === 3 && args[0].type === "single" &&
      args[2].type === "single" && (args[2].literal === 0 || args[2].exact), "formula")
    const range = area(args[1])
    requireValue(range.width === 1 || range.height === 1, "formula")
    return { type: "single", matchSize: range.width * range.height }
  } else if (name === "INDEX") {
    requireValue(n === 3, "formula")
    const range = area(args[0])
    positiveIndex(args[1], range.height, true)
    positiveIndex(args[2], range.width, true)
  } else {
    requireValue(false, "formula")
  }
  return scalar
}

// Only quoted numeric predicates such as ">=1.5" are recognized, and only
// in the criterion slot of an aggregate. Names, text payloads, concatenation,
// other sheets, structured references and dynamic/external functions stay out.
export function parseFormula(input: string): FormulaRange[] {
  requireValue(input.length > 0 && input.length <= 512 && /^[ -~]+$/.test(input), "formula")
  const lexer = /\$?[A-Z]{1,3}\$?\d+|[A-Z]+|\d+(?:\.\d+)?|<>|<=|>=|"[^"]*"|[^ ]/g
  const tokens = [...input.toUpperCase().matchAll(lexer)]
  const refs: FormulaRange[] = []
  let cursor = 0
  const peek = () => tokens[cursor]?.[0] ?? ""
  const take = (value: string) => peek() === value ? (++cursor, true) : false
  function reference(): Reference | null {
    const token = peek()
    const match = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6})$/.exec(token)
    if (!match) return null
    const col = [...match[2]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
    const row = Number(match[4])
    requireValue(col <= 16384 && row <= 1048576, "formula")
    const start = tokens[cursor++].index
    return { col, row, fixedCol: !!match[1], fixedRow: !!match[3], start, end: start + token.length }
  }
  function atom(depth: number): Arg {
    requireValue(depth <= 16, "formula")
    const from = reference()
    if (from) {
      if (!take(":")) {
        refs.push({ from })
        return { type: "single", cell: true }
      }
      const to = reference()
      requireValue(to, "formula")
      refs.push({ from, to })
      return { type: "area", width: Math.abs(from.col - to.col) + 1, height: Math.abs(from.row - to.row) + 1 }
    }
    if (take("(")) {
      const inside = expression(depth + 1)
      requireValue(inside.type === "single" && take(")"), "formula")
      return inside
    }
    const term = peek()
    cursor++
    if (simpleNumber(term)) return { type: "single", literal: Number(term) }
    if (term === "FALSE") return { type: "single", exact: true }
    if (term === "TRUE") return scalar
    if (term.startsWith('"')) {
      const match = /^"(?:<>|<=|>=|[<>=])?(-?\d+(?:\.\d+)?)"$/.exec(term)
      requireValue(match && simpleNumber(match[1]), "formula")
      return { type: "criterion" }
    }
    requireValue(/^[A-Z]+$/.test(term) && take("("), "formula")
    const args = [expression(depth + 1)]
    while (args.length < 30 && take(",")) args.push(expression(depth + 1))
    requireValue(take(")"), "formula")
    return checkFunction(term, args)
  }
  function signed(depth: number) {
    if (!take("-") && !take("+")) return atom(depth)
    requireValue(atom(depth).type === "single", "formula")
    return scalar
  }
  function arithmetic(depth: number) {
    let result = signed(depth)
    while (/^[+\-*/^]$/.test(peek())) {
      cursor++
      requireValue(result.type === "single" && signed(depth).type === "single", "formula")
      result = scalar
    }
    return result
  }
  function expression(depth: number): Arg {
    const left = arithmetic(depth)
    if (!/^(?:<>|<=|>=|[<>=])$/.test(peek())) return left
    cursor++
    requireValue(left.type === "single" && arithmetic(depth).type === "single", "formula")
    return scalar
  }
  requireValue(expression(0).type === "single" && cursor === tokens.length, "formula")
  return refs
}
