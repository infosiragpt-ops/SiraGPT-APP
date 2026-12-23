import type { ReactElement, ReactNode } from "react"
import { render as mount } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import messages from "@/messages/es.json"

function Spanish({ children }: { children: ReactNode }) {
  return <NextIntlClientProvider locale="es" timeZone="America/Lima" messages={messages}>{children}</NextIntlClientProvider>
}

// Wrapping the test root preserves the translation context on rerender.
export function render(element: ReactElement) {
  return mount(element, { wrapper: Spanish })
}
