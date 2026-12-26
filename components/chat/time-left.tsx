"use client"

import * as React from "react"
import { howFar, type Wait } from "@/lib/chat/time-left"
import { cn } from "@/lib/utils"

type Props = { wait: Wait; made?: { ready: number; count: number }; className?: string }

/** Told again twice a second. Only the piece that shows it is drawn again. */
function useHowFar({ wait, made }: Props) {
  const [, tell] = React.useReducer((times: number) => times + 1, 0)
  React.useEffect(() => {
    const timer = setInterval(tell, 500)
    return () => clearInterval(timer)
  }, [])
  // A turn that takes longer moves the end away: the bar waits there, it does not go back.
  const furthest = React.useRef({ job: 0, percent: 0 })
  const { percent, left } = howFar(wait, { made })
  if (furthest.current.job !== wait.startedAt || percent > furthest.current.percent) furthest.current = { job: wait.startedAt, percent }
  return { percent: furthest.current.percent, left }
}

/** «42 % · faltan 18 s» */
export function TimeLeft(props: Props) {
  const { percent, left } = useHowFar(props)
  return <span className={cn("tabular-nums", props.className)}>{percent} % · {left}</span>
}

/** The same as a bar, thin and in the colour of the text. */
export function ProgressBar(props: Props) {
  const { percent, left } = useHowFar(props)
  return (
    <span
      role="progressbar" aria-label="Avance" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent} %, ${left}`}
      className={cn("block h-1 overflow-hidden rounded-full bg-foreground/10", props.className)}
    >
      <span className="block h-full rounded-full bg-foreground transition-[width] duration-500 ease-linear motion-reduce:transition-none" style={{ width: `${percent}%` }} />
    </span>
  )
}
