"use client"

import { useCallback, useEffect, useState, type MutableRefObject } from "react"

export function useTextareaSelection(editor: MutableRefObject<HTMLTextAreaElement | null>, immutable = false) {
  const [selection, setSelection] = useState({ start: 0, end: 0 })
  const [node, setNode] = useState<HTMLTextAreaElement | null>(null)
  // A dialog portal can mount after its parent's effects. Subscribe to the
  // mounted field itself and still expose it for focus and range commands.
  const bind = useCallback((field: HTMLTextAreaElement | null) => {
    editor.current = field
    setNode(field)
  }, [editor])
  const selected = useCallback((field: HTMLTextAreaElement) => {
    const start = field.selectionStart, end = field.selectionEnd
    setSelection(prev => prev.start === start && prev.end === end ? prev : { start, end })
  }, [])
  // React's synthetic onSelect misses select() and asynchronous range
  // changes in some browsers, including search navigation by keyboard.
  useEffect(() => {
    if (!node) return
    const update = () => selected(node)
    // A footnote jump can select text during layout, before we subscribe.
    update()
    // Chromium won't extend a collapsed selection with Shift+Arrow in a
    // native readonly field. Keep caret movement but cancel mutations.
    const preventEdit = (event: InputEvent) => event.preventDefault()
    if (immutable) node.addEventListener("beforeinput", preventEdit)
    node.addEventListener("select", update)
    node.addEventListener("selectionchange", update)
    return () => {
      if (immutable) node.removeEventListener("beforeinput", preventEdit)
      node.removeEventListener("select", update)
      node.removeEventListener("selectionchange", update)
    }
  }, [node, selected, immutable])
  return { bind, selection, selected }
}
