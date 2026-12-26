"use client";

import React from "react";
import { ClaudeAsterisk } from "@/components/claude-asterisk";
import { ProgressBar, TimeLeft } from "@/components/chat/time-left";
import { Skeleton } from "@/components/ui/skeleton";
import { MOST_PICTURES, type PictureFrame } from "@/lib/chat/cloud-picture";
import type { Wait } from "@/lib/chat/time-left";

const DESKTOP_IMAGE_MAX_HEIGHT = 400;
// On a phone a picture is as big as it can be with its actions still in sight.
const PHONE_IMAGE_MAX_HEIGHT = "min(27.5rem, 58svh)";
/** Wider than this, one of a few pictures takes the whole row; the others go two in each. */
const WIDE = 1.3;
/** A longer set goes in rows of three, and one of more than nine in rows of four; one less when they are wide or on a phone. */
const A_FEW = 4;
const MANY = 9;
const HALF = "calc(50% - 0.375rem)";
const THIRD = "calc(33.333% - 0.5rem)";
const QUARTER = "calc(25% - 0.5625rem)";

/** Goes with `imageFrame`: a picture takes the place that its loading card had. */
export const IMAGE_FRAME_WIDTH = "w-[min(100%,var(--image-loader-width-mobile))] sm:w-[min(100%,var(--image-loader-width))]";

/** «Miniatura de YouTube · 1280 × 720», under the card and later under the picture. */
export const IMAGE_CAPTION_CLASS = "mt-1.5 truncate px-0.5 text-xs text-muted-foreground first-letter:uppercase";

export function imageFrame({ width, height }: { width: number; height: number }, { widest = Infinity, count = 1 } = {}) {
    const ratio = width / height;
    const alone = `${Math.round(Math.min(widest, DESKTOP_IMAGE_MAX_HEIGHT * ratio))}px`;
    const onPhone = `calc(${PHONE_IMAGE_MAX_HEIGHT} * ${Number(ratio.toFixed(4))})`;
    const inRows = count > A_FEW || (count > 1 && ratio < WIDE);
    const [narrow, wide] = count > MANY ? [QUARTER, THIRD] : count > A_FEW ? [THIRD, HALF] : [HALF, HALF];
    return {
        "--image-loader-width": inRows ? `min(${alone}, ${ratio < WIDE ? narrow : wide})` : alone,
        "--image-loader-width-mobile": inRows ? (count > MANY && ratio < WIDE ? THIRD : HALF) : widest < Infinity ? `min(${widest}px, ${onPhone})` : onPhone,
    } as React.CSSProperties;
}

/** «16:9», or the pixels of the canvas («1280:720»). */
const shapeOf = (aspectRatio: string) => {
    const [width, height] = aspectRatio.split(":").map(Number);
    return width > 0 && height > 0 ? { width, height } : { width: 1, height: 1 };
};

/** The place of the pictures being drawn, each with its shape and its name. One that is ready takes its place while the others are drawn. */
export default function ImageGenerationEffect({ aspectRatio = "1:1", label, count = 1, formats, sourceUrl, url, wait }: PictureFrame & {
    count?: number;
    /** What it takes, once the server knows it. */
    wait?: Wait | null;
    /** Each of a set or of several formats; without them, `count` pictures of the same one. */
    formats?: PictureFrame[];
}) {
    const frames: PictureFrame[] = formats?.length ? formats
        : Array.from({ length: Math.min(MOST_PICTURES, Math.max(1, Number(count) || 1)) }, () => ({ aspectRatio, label, sourceUrl, url }));
    const doing = frames.some((frame) => frame.sourceUrl) ? "Editando" : "Creando";
    const ready = frames.filter((frame) => frame.url).length;

    return (
        <div className="mt-3 flex w-full flex-wrap items-start gap-3" aria-label={`${doing} imagen`}>
            {frames.map((frame, index) => {
                const shape = shapeOf(frame.aspectRatio);
                return (
                    <figure key={index} className={IMAGE_FRAME_WIDTH} style={imageFrame(shape, { count: frames.length })}>
                        <div
                            data-testid="image-generation-frame"
                            className="relative isolate overflow-hidden rounded-xl bg-muted ring-1 ring-inset ring-foreground/10"
                            style={{ aspectRatio: `${shape.width} / ${shape.height}` }}
                        >
                            {frame.url ? (
                                // eslint-disable-next-line @next/next/no-img-element -- the file that the answer will show in this place
                                <img src={frame.url} alt={frame.label || `Imagen ${index + 1}`} className="absolute inset-0 h-full w-full object-cover duration-300 animate-in fade-in" />
                            ) : (
                                <>
                                    {frame.sourceUrl && (
                                        // eslint-disable-next-line @next/next/no-img-element -- the same file the conversation already shows
                                        <img src={frame.sourceUrl} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover blur-lg" />
                                    )}
                                    <Skeleton className={frame.sourceUrl ? "absolute inset-0 opacity-70" : "absolute inset-0"} />
                                    <span className="absolute bottom-2 left-2 inline-flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-background px-2.5 py-1 text-xs font-medium shadow-sm">
                                        <ClaudeAsterisk size={13} color="hsl(var(--foreground))" className="shrink-0" />
                                        {doing}
                                        {wait && frames.length === 1 && <TimeLeft wait={wait} className="truncate font-normal text-muted-foreground" />}
                                    </span>
                                    {wait && frames.length === 1 && <ProgressBar wait={wait} className="absolute inset-x-0 bottom-0 rounded-none" />}
                                    <span className="sr-only">imagen {index + 1} de {frames.length}</span>
                                </>
                            )}
                        </div>
                        {frame.label && <figcaption className={IMAGE_CAPTION_CLASS}>{frame.label}</figcaption>}
                    </figure>
                );
            })}
            {wait && frames.length > 1 && <ProgressBar wait={wait} made={{ ready, count: frames.length }} className="w-full" />}
            {(wait ? frames.length > 1 : frames.length > A_FEW) && (
                <p className="w-full text-xs text-muted-foreground">
                    <span role="status">{ready} de {frames.length} listas</span>
                    {wait && <> · <TimeLeft wait={wait} made={{ ready, count: frames.length }} /></>}
                </p>
            )}
        </div>
    );
}
