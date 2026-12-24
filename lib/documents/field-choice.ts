import { requireValue, type FieldChoice } from "./model"

export function selectedOptionIndices(choice: FieldChoice, text: string) {
  const values = text ? text.split("\n") : []
  requireValue((values.length || choice.canClear) &&
    values.length <= (choice.multiple ? choice.labels.length : 1), "invalidValue")
  const indices = values.map(value => choice.labels.indexOf(value))
  requireValue(indices.every((index, n) => index >= 0 && (!n || index > indices[n - 1])), "invalidValue")
  return indices
}
