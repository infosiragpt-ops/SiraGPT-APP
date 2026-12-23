"use client"

/**
 * Side-by-side / unified Monaco diff for the /agentes coding IDE.
 * Uses the existing @monaco-editor/react package (already in package.json).
 */

import { loader, DiffEditor } from "@monaco-editor/react"
import { useTheme } from "next-themes"

loader.config({ paths: { vs: "/code-editor/vs" } })

type Props = {
  original: string
  modified: string
  language: string
  path?: string
  sideBySide: boolean
}

export function CodingMonacoDiff({ original, modified, language, sideBySide }: Props) {
  const { resolvedTheme } = useTheme()
  return (
    <DiffEditor
      height="100%"
      // The wrapper otherwise destroys both models while the diff widget is
      // still subscribed. Release our two private models after it detaches.
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={editor => {
        const models = editor.getModel()
        editor.onDidDispose(() => queueMicrotask(() => {
          for (const model of [models?.original, models?.modified]) {
            if (model && !model.isDisposed() && !model.isAttachedToEditor()) model.dispose()
          }
        }))
      }}
      original={original}
      modified={modified}
      language={language}
      theme={resolvedTheme === "dark" ? "vs-dark" : "vs"}
      options={{
        readOnly: true,
        originalEditable: false,
        ignoreTrimWhitespace: false,
        renderControlCharacters: true,
        renderWhitespace: "boundary",
        renderSideBySide: sideBySide,
        useInlineViewWhenSpaceIsLimited: false,
        padding: { top: 12, bottom: 12 },
        lineHeight: 23,
        minimap: { enabled: false },
        wordWrap: "on",
        fontSize: 14,
        scrollBeyondLastLine: false,
      }}
    />
  )
}

export default CodingMonacoDiff
