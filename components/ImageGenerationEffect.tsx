"use client";

import React from "react";
import { ClaudeAsterisk } from "@/components/claude-asterisk";
import { Skeleton } from "@/components/ui/skeleton";
import type { PictureFormat } from "@/lib/chat/cloud-picture";

const DESKTOP_IMAGE_MAX_HEIGHT = 400;
const MOBILE_IMAGE_MAX_HEIGHT = 250;

/** Goes with `imageFrame`: a picture takes the place that its loading card had. */
export const IMAGE_FRAME_WIDTH = "w-[min(100%,var(--image-loader-width-mobile))] sm:w-[min(100%,var(--image-loader-width))]";

/** «Miniatura de YouTube · 1280 × 720», under the card and later under the picture. */
export const IMAGE_CAPTION_CLASS = "mt-1.5 truncate px-0.5 text-xs text-muted-foreground first-letter:uppercase";

export function imageFrame({ width, height }: { width: number; height: number }, widest = Infinity) {
    const wide = (tallest: number) => `${Math.round(Math.min(widest, tallest * width / height))}px`;
    return {
        "--image-loader-width": wide(DESKTOP_IMAGE_MAX_HEIGHT),
        "--image-loader-width-mobile": wide(MOBILE_IMAGE_MAX_HEIGHT),
    } as React.CSSProperties;
}

/** «16:9», or the pixels of the canvas («1280:720»). */
const shapeOf = (aspectRatio: string) => {
    const [width, height] = aspectRatio.split(":").map(Number);
    return width > 0 && height > 0 ? { width, height } : { width: 1, height: 1 };
};

/** The place of the pictures being drawn, each with the shape and the name of its format. */
export default function ImageGenerationEffect({ aspectRatio = "1:1", label, count = 1, formats, sourceUrl }: PictureFormat & {
    count?: number;
    /** Several formats of one request; without them, `count` pictures of the same one. */
    formats?: PictureFormat[];
    /** The picture being edited: the new one takes shape over it. */
    sourceUrl?: string;
}) {
    const frames = formats?.length ? formats
        : Array.from({ length: Math.min(5, Math.max(1, Number(count) || 1)) }, () => ({ aspectRatio, label }));
    const doing = sourceUrl ? "Editando" : "Creando";

    return (
        <div className="mt-3 flex w-full flex-wrap items-start gap-3" aria-label={`${doing} imagen`}>
            {frames.map((frame, index) => {
                const shape = shapeOf(frame.aspectRatio);
                return (
                    <figure key={index} className={IMAGE_FRAME_WIDTH} style={imageFrame(shape)}>
                        <div
                            data-testid="image-generation-frame"
                            className="relative isolate overflow-hidden rounded-xl bg-muted ring-1 ring-inset ring-foreground/10"
                            style={{ aspectRatio: `${shape.width} / ${shape.height}` }}
                        >
                            {sourceUrl && (
                                // eslint-disable-next-line @next/next/no-img-element -- the same file the conversation already shows
                                <img src={sourceUrl} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover blur-lg" />
                            )}
                            <Skeleton className={sourceUrl ? "absolute inset-0 opacity-70" : "absolute inset-0"} />
                            <span className="absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-background px-2.5 py-1 text-xs font-medium shadow-sm">
                                <ClaudeAsterisk size={13} color="hsl(var(--foreground))" className="shrink-0" />
                                {doing}
                            </span>
                            <span className="sr-only">imagen {index + 1} de {frames.length}</span>
                        </div>
                        {frame.label && <figcaption className={IMAGE_CAPTION_CLASS}>{frame.label}</figcaption>}
                    </figure>
                );
            })}
        </div>
    );
}
