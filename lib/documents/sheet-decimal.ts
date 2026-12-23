import { simpleNumber } from "./formula-grammar"
import { requireValue } from "./model"

// Decimal operations for a local edit. Do not pass a binary float through
// to the exported cell or silently round to Excel's significant-digit limit.
type Decimal = { units: bigint; places: number }

function decimal(value: string): Decimal {
  requireValue(simpleNumber(value), "invalidValue")
  return { units: BigInt(value.replace(".", "")), places: value.split(".")[1]?.length ?? 0 }
}

function add(a: Decimal, b: Decimal) {
  const places = Math.max(a.places, b.places)
  const align = (number: Decimal) => number.units * BigInt("1" + "0".repeat(places - number.places))
  return { units: align(a) + align(b), places }
}

function multiply(a: Decimal, b: Decimal) {
  return { units: a.units * b.units, places: a.places + b.places }
}

function decimalString({ units, places }: Decimal) {
  const digits = units.toString().replace(/^-/, "").padStart(places + 1, "0")
  const sign = units < BigInt(0) ? "-" : ""
  const result = sign + (places
    ? (digits.slice(0, -places) + "." + digits.slice(-places)).replace(/0+$/, "").replace(/\.$/, "") : digits)
  return result
}

// Exact fixed-point accumulation keeps small remainders when large
// positive and negative amounts cancel. Convert only at the display boundary.
export function decimalTotal(numbers: Iterable<string>) {
  let total = decimal("0")
  for (const value of numbers) total = add(total, decimal(value))
  return Number(decimalString(total))
}

function numericText(value: Decimal) {
  const result = decimalString(value)
  requireValue(simpleNumber(result), "analysisPrecision")
  return result
}

export type Adjustment = "add" | "multiply" | "percent"

export function adjustNumber(source: string, adjustment: Adjustment, operand: string) {
  const a = decimal(source)
  const b = decimal(operand)
  if (adjustment === "add") return numericText(add(a, b))
  if (adjustment === "multiply") return numericText(multiply(a, b))
  requireValue(adjustment === "percent", "invalidValue")
  return numericText(multiply(a, add(decimal("1"), { ...b, places: b.places + 2 })))
}

export function sequenceNumber(start: string, step: string, index: number) {
  requireValue(Number.isSafeInteger(index) && index >= 0, "invalidValue")
  return numericText(add(decimal(start), multiply(decimal(step), decimal(String(index)))))
}
