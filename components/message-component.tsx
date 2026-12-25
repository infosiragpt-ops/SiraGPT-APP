"use client"

import * as React from "react"
import NextImage from "next/image"
import { RequestBriefLine, extractRequestBrief } from "@/components/chat/request-brief-line";
import { answerSource, type AnswerSource } from "@/lib/chat/answer-source"
import { extractMemory, extractWebSources } from "@/lib/chat/message-sources"
import { RichUserText } from "@/components/chat/rich-user-text";
import { ImageActionMenu } from "@/components/chat/image-action-menu";
import { useState, useEffect, useMemo, useCallback, useRef } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { cn, downloadUrlAsFile } from "@/lib/utils"
import { notifyDownloadFailure } from "@/components/doc/version-notice"
import { collapseStackedLetters } from "@/lib/chat-input-normalize"
import dynamic from "next/dynamic"
import type { AttachmentLike } from "@/components/viewers/UnifiedDocumentViewer"
const UnifiedDocumentViewer = dynamic(
    () => import("@/components/viewers/UnifiedDocumentViewer"),
    { ssr: false, loading: () => null }
)
let __unifiedViewerModulePromise: Promise<typeof import("@/components/viewers/UnifiedDocumentViewer")> | null = null
function prewarmUnifiedDocumentPreview(attachment: AttachmentLike): void {
    if (typeof window === "undefined") return
    if (!__unifiedViewerModulePromise) {
        __unifiedViewerModulePromise = import("@/components/viewers/UnifiedDocumentViewer")
    }
    __unifiedViewerModulePromise.then(mod => {
        try { mod.prewarmUnifiedDocumentPreview(attachment) } catch { /* noop */ }
    }).catch(() => { /* noop */ })
}
import { FileProcessingBadge } from "@/components/file-processing-badge"
import { InteractiveArtifact, extractArtifact } from "@/components/artifact/InteractiveArtifact"
import { AgenticStepsRenderer } from "@/components/agentic-steps"
import { taskFailure } from "@/lib/agent-task-outcome"
import { recordedTaskActivity } from "@/lib/agent-task-activity"
import type { AgentTaskState } from "@/lib/agent-task-service"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"

import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import GmailConnectionCard from "./GmailConnectionCard"
import GoogleServicesConnectionCard from "./GoogleServicesConnectionCard"
import {
    Copy, Clipboard, Pencil, FileText, Check, Volume2, VolumeX,
    ThumbsUp, ThumbsDown, Share2, Play, Pause, Download,
    Video, AlertCircle, CheckCircle, RefreshCw, Wand2, Video as VideoIcon,
    Sparkles, Eye, Presentation as PresentationIcon,
    ExternalLink, Mail, X, Brush, Maximize2, CircleStop
} from "lucide-react"
import { isStopPlaceholder, stoppedReply } from "@/lib/chat/stopped-reply"
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogClose,
    DialogTrigger,
} from "@/components/ui/dialog"
import { toast } from "sonner"
import { apiClient } from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"
import { useVoiceControls } from './voice-controls';
import { getNaturalSpeechEngine, isSpeechSupported } from '@/lib/speech/natural-speech-engine';
import { buildSpokenResponseSummary } from '@/lib/voice/spoken-response-summary';
import ReactMarkdown, { markdownRehypePlugins, markdownRemarkPlugins } from '@/components/markdown/chat-markdown'
import { PerformanceOptimizer } from "@/lib/performance-optimizer"
import { normalizeMathDelimiters } from '@/lib/markdown/normalize-math'
import MemoMarkdownBlock from '@/components/markdown/memo-markdown-block'
import { streamingMarkdownBlocks } from '@/lib/markdown-block-split'
import { repairStreamingTail } from '@/lib/markdown/repair-streaming-tail'
import { DownloadButtons } from './download-buttons';
import TableControls from './TableControls';
import ImageGenerationEffect, { IMAGE_FRAME_WIDTH, imageFrame } from './ImageGenerationEffect';
// import CodePreview from './code-preview';
import { parseCodeFromContent, hasWebDevelopmentCode, combineWebCode, detectCodeType } from '@/lib/code-detection';
const ChartComponent = dynamic(() => import('./chart-component'), {
  ssr: false,
  loading: () => <div className="h-64 w-full animate-pulse bg-muted/30 rounded" aria-hidden="true" />,
});
import { FigmaDiagramDisplay } from './figma-diagram-component';
import { PlanArtifactDisplay } from './plan/plan-artifact-display';
import { VizArtifactDisplay } from './viz/viz-artifact-display';
import { DocArtifactDisplay } from './doc/doc-artifact-display';
import { InteractiveArtifactDisplay } from './artifact/interactive-artifact-display';
import { PresentationView } from './presentation-view';
import { CustomCodeBlock } from "./ui/custom-code-block"
import { PapersResultCard } from "./papers-result-card"
import { shouldUnwrapInteractiveFence } from "@/lib/interactive-message-blocks"
import { ArtifactCard, isExecutableArtifact } from "./chat/ArtifactCard"
import ProcessingGmailCard from "./ProcessingGmailCard"
import ExtractedDataDownload from "./ExtractedDataDownload"
import ThesisProgressComponent from "./ThesisProgressComponent"
import ThesisProgressDisplay from "./ThesisProgressDisplay"
import ProcessingGoogleServicesCard from "./ProcessingGoogleServicesCard"
import SpotifyConnectionCard from "./SpotifyConnectionCard"
import SpotifyResults from "./spotify-results"
import { ThinkingPlaceholder } from "./thinking-placeholder"
import type { MediaDeliveryProgress } from "@/hooks/use-media-delivery-progress"
import { activityDurationMs, activitySignature, activityToPlaceholderSteps, extractActivityTraceMeta, hasPairedActivity } from "@/lib/chat/activity-log";
import { OWNED_ELSEWHERE_PHASES } from "@/lib/chat/live-progress";
import ActivityRail from "./activity-rail"
import ThinkingTrace from "./thinking-trace"
import AgentTrace from "./agent-trace"
import { extractAgentTrace } from "@/lib/chat/agent-trace-events"
import MessageActionRail, { formatRelativeTimeEs } from "./MessageActionRail"
import SourcesChip from "./SourcesChip"
import ComputerUseReasoning from "./ComputerUseReasoning"
import type { DocumentPreviewTarget } from "./document-preview"
import { appendUploadAuthToken, resolveImageAttachmentCandidates, resolveImageAttachmentUrl } from "@/lib/attachment-url"
import { getAttachmentLocalFile, toDocumentViewerAttachment } from "@/lib/document-viewer-attachment"
import { OfficeFileIcon, officeKindForMime, officeKindForName, officeKindLabel } from "@/components/office-file-icon"
import { isImageOnlyMessageForRender } from "@/lib/message-render-policy"
import { ExcerptAnswer } from "@/components/chat/excerpt-answer"
import { ReaderQuestionMessage } from "@/components/chat/reader-question-message"
import { quoteSource, splitQuoteMessage } from "@/lib/agentes-coding/quote-message"
import { documentRevision, isDocumentReply, type RevisionDispatch } from "@/lib/document-revisions"
import { contentWithoutHiddenImages, parseMessageFilesForRender } from "@/lib/chat/message-rendering"
import { pictureInProgress } from "@/lib/chat/cloud-picture"
import { imageAssetForRenderedFile, imageAssetsFromMessages, type WorkspaceImage } from "@/lib/image-workspace"
const ImageWorkspace = dynamic(() => import('./images/ImageWorkspace'), { ssr: false })
import { getAudioMediaMeta, isAudioComposerFile, isVideoComposerFile, resolveComposerMediaSrc } from "@/lib/chat/composer-files"
import { ChatAudioPlayer, ChatVideoPlayer } from "@/components/chat/media-preview-players"
import { ThinkingStatusLoader } from "@/components/thinking-status-loader"
import { resolveReplyBadgeLabel } from "@/lib/chat/reply-badge-model"
import {
    copyMarkdownToWordClipboard,
    createWordClipboardPayloadFromSelection,
    setClipboardDataForWord,
    stripNonCopyableArtifactBlocks,
} from "@/lib/rich-clipboard"

// Adjusted truncateUrl function to ensure links are not overly shortened.
// Guards against non-string inputs — the renderer is fed citation/source
// objects from the backend whose `url` field is occasionally null,
// undefined or wrapped in an object during streaming. Without this
// guard the whole message bubble crashes with
// "url.split is not a function" and shows the red "no se pudo
// renderizar" error.
const truncateUrl = (url: unknown, maxLength: number = 30) => {
    if (typeof url !== 'string' || url.length === 0) return '';
    if (url.length <= maxLength) return url;
    const parts = url.split('/');
    const domain = parts[2] ?? url;
    const path = parts.slice(3).join('/');
    const truncatedPath = path.length > 25 ? `${path.slice(0, 25)}...` : path;
    return path ? `${domain}/${truncatedPath}` : domain;
};

// Claude-style extended thinking. Live turns accumulate `message.reasoning`
// (+ `reasoningStreaming` / `reasoningToolCalls`) from the typed SSE frames;
// reloaded turns carry `reasoning` as a first-class column on the Message row
// and the thinking duration inside the persisted metadata JSON
// (`reasoningDurationMs`).
const extractReasoning = (message: any): {
    reasoning: string;
    reasoningStreaming: boolean;
    reasoningDurationMs: number | null;
    reasoningToolCalls: any[];
} => {
    const reasoning = typeof message?.reasoning === 'string' ? message.reasoning : '';
    let reasoningDurationMs = typeof message?.reasoningDurationMs === 'number' ? message.reasoningDurationMs : null;
    if (reasoningDurationMs == null) {
        try {
            const meta = typeof message?.metadata === 'string'
                ? JSON.parse(message.metadata)
                : (message?.metadata && typeof message.metadata === 'object' ? message.metadata : {});
            if (typeof meta?.reasoningDurationMs === 'number') reasoningDurationMs = meta.reasoningDurationMs;
        } catch { /* malformed metadata — ignore */ }
    }
    return {
        reasoning,
        reasoningStreaming: !!message?.reasoningStreaming,
        reasoningDurationMs,
        reasoningToolCalls: Array.isArray(message?.reasoningToolCalls) ? message.reasoningToolCalls : [],
    };
};

const NON_IMAGE_EXTENSIONS = new Set([
    'doc', 'docx', 'pdf', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'txt', 'md', 'rtf',
]);

const IMAGE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic', 'heif',
]);

const getAttachmentName = (file: any) =>
    String(file?.originalName || file?.name || file?.filename || '').trim();

const getAttachmentExtension = (file: any) => {
    const name = getAttachmentName(file).toLowerCase();
    return name.includes('.') ? name.split('.').pop() || '' : '';
};

const getAttachmentMime = (file: any) =>
    String(file?.mimeType || file?.contentType || '').toLowerCase();

const isRenderableImageAttachment = (file: any) => {
    const mimeType = getAttachmentMime(file);
    const extension = getAttachmentExtension(file);

    if (NON_IMAGE_EXTENSIONS.has(extension)) return false;
    if (mimeType.startsWith('image/')) return true;
    if (IMAGE_EXTENSIONS.has(extension)) return true;

    // Generated assistant images often use type="image" without a MIME.
    return file?.type === 'image' && !!(file?.url || file?.base64 || file?.path || file?.imageUrl);
};

const isDocumentLikeAttachment = (file: any) => {
    if (!file) return false;
    if (isRenderableImageAttachment(file)) return false;
    if (isAudioComposerFile(file)) return false;
    if (isVideoComposerFile(file)) return false;
    if (['gmail_emails', 'gmail_search_results', 'chart'].includes(file?.type)) return false;
    return !!(getAttachmentName(file) || file?.id || file?.attachmentId);
};

const formatUserAudioDuration = (seconds: number | null | undefined): string => {
    if (!Number.isFinite(seconds as number) || (seconds as number) <= 0) return "";
    const total = Math.round(seconds as number);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0
        ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
        : `${m}:${String(s).padStart(2, "0")}`;
};

const UserAudioWaveform = ({ peaks }: { peaks: number[] }) => (
    <span aria-hidden className="flex h-[16px] items-end gap-[1.5px]">
        {peaks.slice(0, 36).map((p, i) => (
            <span
                key={i}
                className="w-[2px] rounded-full bg-zinc-900/70 dark:bg-zinc-100/70"
                style={{ height: `${Math.max(2, Math.round(p * 16))}px` }}
            />
        ))}
    </span>
);

const resolveSameOriginUploadUrl = (pathOrUrl: string) => {
    const raw = String(pathOrUrl || "").trim();
    if (!raw) return "";
    if (/^(data:|blob:)/i.test(raw)) return raw;
    try {
        const parsed = /^(https?:|\/\/)/i.test(raw)
            ? new URL(raw, "https://siragpt.com")
            : new URL(raw, "https://siragpt.com");
        if (parsed.pathname.startsWith("/uploads/")) {
            return `${parsed.pathname}${parsed.search || ""}`;
        }
    } catch {
        /* fall through */
    }
    return raw;
};

// Every source the bubble can try, local preview first, server copy next.
const resolveUserImageAttachmentUrls = (file: any): string[] => {
    const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null;
    const out: string[] = [];
    for (const candidate of resolveImageAttachmentCandidates(file, process.env.NEXT_PUBLIC_IMAGE_URL)) {
        const sameOrigin = resolveSameOriginUploadUrl(candidate) || candidate;
        const url = appendUploadAuthToken(sameOrigin, token);
        if (url && !out.includes(url)) out.push(url);
    }
    return out;
};

const formatAgentTaskUserContent = (content: string) => {
    return collapseStackedLetters(String(content || "").replace(/^🤖\s*Tarea:\s*/i, "").trim());
};

const extractRenderableAgentTaskContent = (content: string) => {
    const raw = String(content || "");
    const match = raw.match(/^```agent-task-state\s*\n([\s\S]*?)\n```\s*/);
    if (!match) return raw;

    // A completed run with deliverables must KEEP the state block: it is
    // what mounts AgenticStepsRenderer -> the artifact cards (Word/PDF
    // download). Collapsing to plain text alone made every finished
    // document edit lose its file card.
    let state: Partial<AgentTaskState> | null = null;
    try {
        state = JSON.parse(match[1]);
    } catch {
        state = null;
    }
    const hasArtifacts = Array.isArray(state?.artifacts) && state.artifacts.length > 0;

    const trailing = raw.slice(match[0].length).trim();
    const failed = Boolean(state?.error || taskFailure(state));
    // Keep the controls of interrupted tasks and the public activity
    // summary of a finished task, including a text-only research result.
    const keepCard = hasArtifacts || failed || recordedTaskActivity(state).length > 0;
    if (trailing) return keepCard ? `${trailing}\n\n${match[0].trim()}` : trailing;

    const finalText = typeof state?.finalText === "string" ? state.finalText.trim() : "";
    if (state?.done && !failed && finalText) {
        return keepCard ? `${finalText}\n\n${match[0].trim()}` : finalText;
    }

    return raw;
};

const getDocumentChipIcon = (name: string, mime?: string, size: 32 | 40 = 32) => {
    const kind = officeKindForName(name) || officeKindForMime(mime);
    const box = size === 40 ? "h-10 w-10" : "h-8 w-8";
    if (kind) {
        return <OfficeFileIcon kind={kind} size={size} className={`${box} shrink-0`} />;
    }
    return (
        <span className={`flex ${box} shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground`}>
            <FileText className="h-4 w-4" />
        </span>
    );
};

// Sent-document chip subtitle: "PDF 515.26KB" (type + size), like a mail attachment.
const sentDocumentKindLabel = (name: string, mime?: string) => {
    const kind = officeKindForName(name) || officeKindForMime(mime);
    if (kind === "pdf") return "PDF";
    const ext = String(name || "").split(".").pop() || "";
    if (ext && ext !== name && ext.length <= 5) return ext.toUpperCase();
    return kind ? officeKindLabel(kind) : "Archivo";
};

const formatSentDocumentSize = (bytes: unknown) => {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return `${Math.round(n)}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)}KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)}MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)}GB`;
};

function escapePreviewHtml(value: unknown) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function cleanPresentationFilename(value: unknown) {
    const raw = String(value || "").trim();
    if (!raw) return "presentation.pptx";
    try {
        const parsed = new URL(raw);
        return decodeURIComponent(parsed.pathname.split("/").pop() || "presentation.pptx");
    } catch {
        return decodeURIComponent(raw.split(/[\\/]/).pop() || "presentation.pptx");
    }
}

function backendUrl(pathOrUrl: string) {
    if (/^(https?:|data:|blob:)/i.test(pathOrUrl)) return pathOrUrl;
    const baseUrl = process.env.NEXT_PUBLIC_IMAGE_URL || "http://localhost:5000";
    return `${baseUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/** Same-origin /uploads path so <img> can send the HttpOnly cookie.
 *  Stored video cards often have http://localhost:5000/uploads/... or an
 *  api-host absolute URL that the browser cannot load (mixed content / no cookie).
 */
function resolveVideoCardImageUrl(pathOrUrl: string) {
    const rewritten = resolveSameOriginUploadUrl(pathOrUrl);
    if (!rewritten) return "";
    if (/^(data:|blob:)/i.test(rewritten)) return rewritten;
    if (/^https?:/i.test(rewritten)) return rewritten;
    return rewritten.startsWith("/") ? rewritten : `/${rewritten}`;
}

function VideoCardFilmPlaceholder({ variant }: { variant: "poster" | "thumb" }) {
    return (
        <span
            className={variant === "poster" ? "video-liquid-poster-ph" : "video-liquid-thumb video-liquid-thumb-ph"}
            aria-hidden="true"
        >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round">
                <rect x="3.4" y="5.4" width="17.2" height="13.2" rx="1.7" />
                <path d="M3.4 9.2h17.2M8.1 5.4v3.8M15.9 5.4v3.8M8.1 14.8v3.8M15.9 14.8v3.8" />
                <circle cx="12" cy="13.15" r="2.05" />
            </svg>
        </span>
    );
}

function VideoCardStill({ url, variant }: { url: string; variant: "poster" | "thumb" }) {
    const [failed, setFailed] = React.useState(false);
    const src = resolveVideoCardImageUrl(url);
    if (!src || failed) {
        return <VideoCardFilmPlaceholder variant={variant} />;
    }
    return (
        <NextImage unoptimized width={variant === "poster" ? 640 : 32} height={variant === "poster" ? 360 : 32}
            src={src}
            alt=""
            className={variant === "poster" ? "video-liquid-poster" : "video-liquid-thumb"}
            loading="lazy"
            onError={(event) => {
                event.currentTarget.removeAttribute("src");
                setFailed(true);
            }}
        />
    );
}

function UserChatImage({ file, chatId, messageId, onOpen }: { file: any; chatId?: string; messageId?: string; onOpen: (url: string) => void }) {
    const [failed, setFailed] = React.useState(false);
    // A revoked composer blob or a stale path falls through to the server copy
    // before the grey placeholder is shown.
    const [attempt, setAttempt] = React.useState(0);
    const [naturalWidth, setNaturalWidth] = React.useState<number | null>(
        Number.isFinite(Number(file?.width)) ? Number(file.width) : null,
    );
    const candidates = React.useMemo(() => resolveUserImageAttachmentUrls(file), [file]);
    const imageUrl = candidates[attempt] || "";
    if (!imageUrl || failed) {
        return (
            <span
                className="inline-flex h-[220px] w-[220px] max-w-full items-center justify-center rounded-lg bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500"
                aria-hidden="true"
            >
                <svg viewBox="0 0 24 24" className="h-10 w-10" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round">
                    <rect x="3.4" y="5.4" width="17.2" height="13.2" rx="1.7" />
                    <path d="M3.4 9.2h17.2M8.1 5.4v3.8M15.9 5.4v3.8M8.1 14.8v3.8M15.9 14.8v3.8" />
                    <circle cx="12" cy="13.15" r="2.05" />
                </svg>
            </span>
        );
    }
    const artifact = imageUrl.match(/\/api\/agent\/artifact\/([a-f0-9]{6,64})(?:[/?#]|$)/i)?.[1];
    const resolvedFileId = file.fileId || (artifact ? `artifact:${artifact}` : file.id);
    // A real button so keyboard / screen-reader users can open the image
    // workspace too (an <img onClick> is neither focusable nor activatable).
    return (
        <div className="group/image relative inline-block max-w-full">
            <button
                type="button"
                onClick={() => onOpen(imageUrl)}
                aria-label={`Ampliar imagen ${file.name || file.originalName || ""}`.trim()}
                className="block max-w-full p-0 rounded-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
                <NextImage unoptimized width={960} height={720}
                    src={imageUrl}
                    alt={file.name || file.originalName || "Image"}
                    className="chat-user-image max-h-[350px] rounded-lg hover:opacity-90 transition-opacity"
                    style={naturalWidth ? { ["--img-natural-width" as string]: `${naturalWidth}px` } : undefined}
                    onLoad={(event) => {
                        const width = event.currentTarget.naturalWidth;
                        if (width > 0) setNaturalWidth(width);
                    }}
                    onError={(event) => {
                        if (attempt + 1 < candidates.length) {
                            setAttempt(attempt + 1);
                            return;
                        }
                        event.currentTarget.removeAttribute("src");
                        setFailed(true);
                    }}
                />
            </button>
            <ImageActionMenu
                className="[@media(hover:hover)]:group-hover/image:opacity-100 focus-within:opacity-100"
                image={{
                    id: String(resolvedFileId || `${messageId || "user-image"}:${imageUrl}`),
                    fileId: resolvedFileId ? String(resolvedFileId) : undefined,
                    url: imageUrl,
                    name: file.originalName || file.name || file.filename || "Imagen.png",
                    prompt: file.prompt,
                    aspectRatio: file.aspectRatio || file.aspect_ratio,
                    chatId: chatId || file.chatId,
                    messageId: messageId || file.messageId,
                    width: file.width,
                    height: file.height,
                    model: file.model,
                    provider: file.provider,
                    quality: file.quality,
                }}
                onOpen={() => onOpen(imageUrl)}
            />
        </div>
    );
}


function escapeHtml(value: unknown) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function textLines(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.flatMap(textLines).filter(Boolean);
    }
    if (value && typeof value === "object") {
        const obj = value as Record<string, unknown>;
        return textLines(obj.text || obj.body || obj.content || obj.title || JSON.stringify(obj));
    }
    return String(value ?? "")
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
}

function buildPresentationPreviewHtml(entry: any, filename: string) {
    const slides = Array.isArray(entry?.structure?.slides) ? entry.structure.slides : [];
    const title = entry?.title || entry?.structure?.title || "Presentación";
    const category = entry?.category || "business";
    const palette = entry?.colorScheme || entry?.style || "professional";
    const safeTitle = escapePreviewHtml(title);
    const safeFilename = escapePreviewHtml(filename);
    const slideHtml = slides.map((slide: any, index: number) => {
        const slideTitle = escapePreviewHtml(slide?.title || `Slide ${index + 1}`);
        const lines = textLines(slide?.content || slide?.bullets || slide?.body);
        const bullets = lines.length
            ? `<ul>${lines.slice(0, 8).map((line) => `<li>${escapePreviewHtml(line)}</li>`).join("")}</ul>`
            : `<p class="muted">Sin contenido textual. Descarga el PPTX para ver todos los elementos vectoriales.</p>`;
        return `
          <section class="slide-card">
            <div class="slide-number">${String(index + 1).padStart(2, "0")}</div>
            <div>
              <h2>${slideTitle}</h2>
              ${bullets}
            </div>
          </section>`;
    }).join("");

    return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: light; --ink:#0f172a; --muted:#64748b; --line:rgba(15,23,42,.10); --accent:#2563eb; --cyan:#06b6d4; --pink:#ec4899; }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100vh; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:var(--ink); background:
      radial-gradient(circle at 18% 8%, rgba(37,99,235,.18), transparent 32%),
      radial-gradient(circle at 88% 20%, rgba(236,72,153,.14), transparent 28%),
      linear-gradient(135deg, #f8fbff 0%, #eef4ff 45%, #ffffff 100%); }
    .wrap { max-width:1180px; margin:0 auto; padding:34px 26px 48px; }
    .hero { position:relative; overflow:hidden; border:1px solid rgba(255,255,255,.7); border-radius:28px; padding:30px; background:rgba(255,255,255,.72); box-shadow:0 30px 90px rgba(15,23,42,.12); backdrop-filter: blur(24px); }
    .hero:after { content:""; position:absolute; inset:-60% -10% auto; height:180px; background:linear-gradient(90deg, transparent, rgba(255,255,255,.85), transparent); transform:rotate(-8deg); animation:sheen 4.8s ease-in-out infinite; }
    @keyframes sheen { 0%, 45% { translate:-70% 0; opacity:0; } 55% { opacity:.9; } 100% { translate:70% 0; opacity:0; } }
    .kicker { display:inline-flex; align-items:center; gap:8px; margin-bottom:16px; border:1px solid rgba(37,99,235,.18); border-radius:999px; padding:7px 12px; color:#1d4ed8; background:rgba(219,234,254,.72); font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; }
    h1 { max-width:920px; margin:0; font-size:clamp(32px,5vw,64px); line-height:.98; letter-spacing:-.055em; }
    .meta { display:flex; flex-wrap:wrap; gap:10px; margin-top:22px; color:var(--muted); font-size:13px; }
    .pill { border:1px solid var(--line); border-radius:999px; padding:8px 12px; background:rgba(255,255,255,.75); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:18px; margin-top:24px; }
    .slide-card { position:relative; min-height:250px; display:flex; flex-direction:column; justify-content:space-between; gap:22px; overflow:hidden; border:1px solid rgba(15,23,42,.08); border-radius:26px; padding:24px; background:linear-gradient(145deg,rgba(255,255,255,.86),rgba(248,250,252,.68)); box-shadow:0 24px 70px rgba(15,23,42,.10); }
    .slide-card:before { content:""; position:absolute; width:180px; height:180px; right:-70px; top:-70px; border-radius:999px; background:radial-gradient(circle, rgba(6,182,212,.25), transparent 70%); }
    .slide-number { width:max-content; border-radius:14px; padding:8px 10px; background:#0f172a; color:white; font-weight:900; letter-spacing:.08em; font-size:12px; }
    h2 { margin:0 0 14px; font-size:24px; line-height:1.05; letter-spacing:-.035em; }
    ul { margin:0; padding-left:18px; color:#334155; line-height:1.55; }
    li { margin:7px 0; }
    .muted { color:var(--muted); line-height:1.55; }
    @media (max-width: 720px) { .wrap { padding:18px 12px 32px; } .hero { padding:22px; border-radius:22px; } .slide-card { min-height:auto; } }
  </style>
</head>
<body>
  <main class="wrap">
    <section class="hero">
      <div class="kicker">siraGPT deck preview</div>
      <h1>${safeTitle}</h1>
      <div class="meta">
        <span class="pill">${slides.length} slides</span>
        <span class="pill">Archivo: ${safeFilename}</span>
        <span class="pill">Estilo: ${escapePreviewHtml(palette)}</span>
        <span class="pill">Categoría: ${escapePreviewHtml(category)}</span>
      </div>
    </section>
    <section class="grid">${slideHtml || `<section class="slide-card"><h2>No hay slides para mostrar</h2><p class="muted">Descarga el archivo para abrirlo en PowerPoint.</p></section>`}</section>
  </main>
</body>
</html>`;
}

// Chart Display Component
const ChartDisplay = ({ files, fullResponse, onImageClick }: { files: any[], fullResponse?: any[], onImageClick?: (imageUrl: string) => void }) => {
    const tDocuments = useTranslations("documents")
    const chartFile = files.find(f => f.type === 'chart');
    if (!chartFile) return null;

    const { imageUrl, pythonCode } = chartFile;

    const handleDownloadChart = async () => {
        if (!imageUrl) return;
        try {
            const response = await fetch(imageUrl);
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'chart.png';
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
            toast.success('Chart downloaded successfully!');
        } catch (error) {
            console.error('Error downloading chart:', error);
            toast.error('Failed to download chart.');
        }
    };

    // If there's an image, show only the chart with hover download/edit controls
    if (imageUrl) {
        return (
            <div className="mt-3 relative inline-block w-full group/chart">
                <NextImage unoptimized width={960} height={720}
                    src={imageUrl}
                    alt="Generated chart"
                    className="w-auto max-w-full h-auto rounded-lg cursor-pointer hover:opacity-90 transition-opacity"
                    onClick={() => onImageClick?.(imageUrl)}
                />

                {/* Hover controls */}
                {/* Named group so hovering the message text no longer reveals
                    it; always visible on touch (no hover), revealed on hover
                    or keyboard focus on pointer devices. */}
                <div className="absolute top-3 right-3 z-20 flex flex-col gap-2 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/chart:opacity-100 focus-within:opacity-100 transition-all duration-300 [@media(hover:hover)]:translate-x-2 [@media(hover:hover)]:group-hover/chart:translate-x-0 focus-within:translate-x-0 pointer-events-none">
                    <Button
                        variant="secondary"
                        size="icon"
                        onClick={(e) => {
                            e.stopPropagation();
                            handleDownloadChart();
                        }}
                        aria-label={tDocuments("download")}
                        className="h-9 w-9 rounded-full bg-white/90 dark:bg-zinc-800/90 hover:bg-white dark:hover:bg-zinc-700 text-gray-800 dark:text-zinc-200 shadow-lg hover:scale-105 transition-transform pointer-events-auto"
                        title={tDocuments("download")}
                    >
                        <Download className="h-4 w-4" />
                    </Button>
                </div>

                {pythonCode && (
                    <details className="mt-2">
                        <summary className="text-xs text-muted-foreground cursor-pointer">View Python Code</summary>
                        <pre className="text-xs bg-gray-800 text-white p-2 rounded-md mt-1 overflow-x-auto">
                            <code>{pythonCode}</code>
                        </pre>
                    </details>
                )}
            </div>
        );
    }

    // If no image, but there is a fullResponse, show the message from it.
    const responseText = fullResponse?.[0]?.content?.[0]?.text;
    if (responseText) {
        return (
            <div className="mt-3 p-3 rounded-lg border border-border/20 bg-muted/20">
                <div className="prose prose-sm dark:prose-invert max-w-none text-current leading-relaxed">
                    <p>{responseText}</p>
                </div>
            </div>
        );
    }

    // Fallback if there's no image and no valid fullResponse.
    return null;
};


// Enhanced Message Component with Video Support
/**
 * Document chips under a user message. Click opens UnifiedDocumentViewer
 * — the SAME viewer the composer uses. Skips images (they render inline
 * via FileDisplay) and Gmail-payload entries.
 */
const MessageDocChipsInner = ({
    parsedFiles,
    onAttachmentPreview,
}: {
    parsedFiles: any[];
    onAttachmentPreview?: (attachment: AttachmentLike, siblings: AttachmentLike[], index: number) => void;
}) => {
    const [idx, setIdx] = React.useState<number | null>(null);
    const audioFiles = React.useMemo(() => {
        if (!Array.isArray(parsedFiles)) return [];
        return parsedFiles.filter(isAudioComposerFile);
    }, [parsedFiles]);
    const videoFiles = React.useMemo(() => {
        if (!Array.isArray(parsedFiles)) return [];
        return parsedFiles.filter(isVideoComposerFile);
    }, [parsedFiles]);
    const chips = React.useMemo(() => {
        if (!Array.isArray(parsedFiles)) return [];
        return parsedFiles.filter(isDocumentLikeAttachment);
    }, [parsedFiles]);

    const attachments: AttachmentLike[] = React.useMemo(
        () => chips.map(f => toDocumentViewerAttachment(f)),
        [chips],
    );

    React.useEffect(() => {
        if (typeof window === "undefined") return;
        const readyAttachments = attachments.filter((attachment) =>
            Boolean(attachment?.file || attachment?.url || attachment?.extractedText)
        );
        if (readyAttachments.length === 0) return;

        let cancelled = false;
        const prewarm = () => {
            if (cancelled) return;
            readyAttachments.forEach((attachment) => prewarmUnifiedDocumentPreview(attachment));
        };
        const requestIdle = (window as any).requestIdleCallback;
        const cancelIdle = (window as any).cancelIdleCallback;
        const handle = typeof requestIdle === "function"
            ? requestIdle(prewarm, { timeout: 1500 })
            : window.setTimeout(prewarm, 120);

        return () => {
            cancelled = true;
            if (typeof cancelIdle === "function") cancelIdle(handle);
            else window.clearTimeout(handle);
        };
    }, [attachments]);

    if (chips.length === 0 && audioFiles.length === 0 && videoFiles.length === 0) return null;

    return (
        <div className="mb-2 flex w-full max-w-[min(92vw,36rem)] flex-wrap justify-end gap-2">
            {videoFiles.map((file: any, i: number) => {
                const meta = getAudioMediaMeta(file);
                const name = getAttachmentName(file) || file?.name || "video";
                return (
                    <ChatVideoPlayer
                        key={file.id || file.tempId || `video-${i}`}
                        src={resolveComposerMediaSrc(file)}
                        file={getAttachmentLocalFile(file)}
                        poster={meta?.thumbnailDataUrl || file?.thumbnailUrl || null}
                        title={name}
                        durationSeconds={meta?.durationSeconds}
                        variant="bubble"
                    />
                );
            })}
            {audioFiles.map((file: any, i: number) => {
                const meta = getAudioMediaMeta(file);
                const name = getAttachmentName(file) || file?.name || "audio";
                return (
                    <ChatAudioPlayer
                        key={file.id || file.tempId || `audio-${i}`}
                        src={resolveComposerMediaSrc(file)}
                        file={getAttachmentLocalFile(file)}
                        title={name}
                        durationSeconds={meta?.durationSeconds}
                        peaks={Array.isArray(meta?.peaks) ? meta.peaks : []}
                        variant="bubble"
                    />
                );
            })}
            {(() => {
                const folderPaths = attachments
                    .map((a) => (typeof a.relativePath === "string" && a.relativePath.includes("/") ? a.relativePath : null))
                    .filter((p): p is string => Boolean(p));
                if (folderPaths.length < 2) return null;
                const roots = Array.from(new Set(folderPaths.map((p) => p.split("/")[0])));
                const subdirs = new Set(
                    folderPaths
                        .map((p) => p.split("/").slice(0, -1).join("/"))
                        .filter((d) => d.includes("/")),
                );
                const rootLabel = roots.length === 1 ? roots[0] : `${roots.length} carpetas`;
                return (
                    <div
                        data-testid="sent-folder-summary"
                        className="flex w-full items-center justify-end gap-1.5 text-[12px] font-medium text-muted-foreground"
                    >
                        <span>Carpeta {rootLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span>{folderPaths.length} archivos{subdirs.size > 0 ? ` · ${subdirs.size} subcarpetas` : ""}</span>
                    </div>
                );
            })()}
            {attachments.map((att, i) => {
                const mime = (att as any)?.mimeType || (att as any)?.type;
                const kindLabel = sentDocumentKindLabel(att.name, mime);
                const sizeLabel = formatSentDocumentSize((att as any)?.size);
                const relDir = typeof att.relativePath === "string" && att.relativePath.includes("/")
                    ? att.relativePath.split("/").slice(0, -1).join("/")
                    : "";
                return (
                <button
                    key={att.id || i}
                    type="button"
                    onClick={() => {
                        if (onAttachmentPreview) {
                            onAttachmentPreview(att, attachments, i);
                        } else {
                            setIdx(i);
                        }
                    }}
                    data-testid="sent-document-chip"
                    className={cn(
                        "group/chip inline-flex w-full max-w-full items-center gap-3 rounded-2xl border border-gray-200 bg-background px-3.5 py-3 text-left",
                        "shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all hover:border-gray-300 hover:shadow-sm",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        "dark:border-border/60 sm:w-auto sm:min-w-[15rem] sm:max-w-[22rem]",
                    )}
                    aria-label={`Abrir ${att.name}`}
                    title={att.relativePath || att.name}
                >
                    <span className="shrink-0">
                        {getDocumentChipIcon(att.name, mime, 40)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-[15px] font-medium leading-snug text-foreground">{att.name}</span>
                        <span className="flex items-center gap-1.5 truncate text-[13px] leading-tight text-muted-foreground">
                            <span className="truncate">{relDir ? `${relDir} · ` : ""}{kindLabel}{sizeLabel ? ` ${sizeLabel}` : ""}</span>
                            <FileProcessingBadge fileId={att.id ? String(att.id) : null} compact />
                        </span>
                    </span>
                </button>
                );
            })}
            {!onAttachmentPreview && (
                <UnifiedDocumentViewer
                    open={idx !== null}
                    onClose={() => setIdx(null)}
                    attachment={idx !== null ? attachments[idx] : null}
                    siblings={attachments}
                    onNavigate={(next) => {
                        const j = attachments.findIndex(s => s === next);
                        if (j >= 0) setIdx(j);
                    }}
                />
            )}
        </div>
    );
};

// Memoized so a parent re-render triggered only by streaming token
// updates doesn't reach into the chips and re-walk every attachment.
const MessageDocChips = React.memo(MessageDocChipsInner);

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

const GeneratedImageCard = ({
    file,
    src,
    index,
    chatId,
    messageId,
    onOpen,
    onDownload,
    onLoad,
    onError,
}: {
    file: any;
    src: string;
    index: number;
    chatId?: string;
    messageId?: string;
    onOpen: (src: string) => void;
    onDownload?: () => void | Promise<void>;
    onLoad?: () => void;
    onError?: () => void;
}) => {
    const frameRef = React.useRef<HTMLDivElement | null>(null);
    const [editMode, setEditMode] = React.useState(false);
    const [dragStart, setDragStart] = React.useState<{ x: number; y: number } | null>(null);
    const [selection, setSelection] = React.useState<{ x: number; y: number; width: number; height: number } | null>(null);
    const artifact = src.match(/\/api\/agent\/artifact\/([a-f0-9]{6,64})(?:[/?#]|$)/i)?.[1];
    const resolvedFileId = file.fileId || (artifact ? `artifact:${artifact}` : file.id);
    const sized = file.width > 0 && file.height > 0;

    const pointFromEvent = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        const rect = frameRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        return {
            x: clampPercent(((event.clientX - rect.left) / rect.width) * 100),
            y: clampPercent(((event.clientY - rect.top) / rect.height) * 100),
        };
    }, []);

    const updateSelection = React.useCallback((start: { x: number; y: number }, current: { x: number; y: number }) => {
        const x = Math.min(start.x, current.x);
        const y = Math.min(start.y, current.y);
        const width = Math.abs(current.x - start.x);
        const height = Math.abs(current.y - start.y);
        setSelection({ x, y, width, height });
    }, []);

    const beginSelection = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!editMode) return;
        // Taps on the action buttons (Ampliar / pincel) must reach their
        // onClick: capturing the pointer on the frame retargets the click.
        if ((event.target as HTMLElement | null)?.closest?.("button")) return;
        event.preventDefault();
        event.stopPropagation();
        const point = pointFromEvent(event);
        if (!point) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragStart(point);
        setSelection({ x: point.x, y: point.y, width: 0, height: 0 });
    };

    const moveSelection = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!editMode || !dragStart) return;
        const point = pointFromEvent(event);
        if (!point) return;
        updateSelection(dragStart, point);
    };

    const finishSelection = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!editMode || !dragStart) return;
        const point = pointFromEvent(event);
        setDragStart(null);
        if (point) updateSelection(dragStart, point);

        const region = point
            ? {
                x: Math.min(dragStart.x, point.x),
                y: Math.min(dragStart.y, point.y),
                width: Math.abs(point.x - dragStart.x),
                height: Math.abs(point.y - dragStart.y),
            }
            : selection;

        if (!region || region.width < 2 || region.height < 2) {
            toast.error("Marca un área más grande de la imagen.");
            return;
        }

        window.dispatchEvent(new CustomEvent("siragpt:image-region-edit", {
            detail: {
                imageUrl: src,
                fileId: file.fileId || file.id,
                prompt: file.prompt,
                aspectRatio: file.aspectRatio,
                region,
            },
        }));
        setEditMode(false);
        toast.success("Zona marcada. Escribe qué quieres cambiar y envía el mensaje.");
    };

    return (
        <div
            ref={frameRef}
            className={cn(
                "group/image relative rounded-xl bg-muted/30 shadow-sm",
                sized ? "block" : "inline-block",
                editMode && "cursor-crosshair touch-none ring-2 ring-sky-500/70"
            )}
            onPointerDown={beginSelection}
            onPointerMove={moveSelection}
            onPointerUp={finishSelection}
            onPointerCancel={() => setDragStart(null)}
        >
            <div className="relative overflow-hidden rounded-xl">
                <NextImage unoptimized width={file.width || 1024} height={file.height || 1024}
                    src={src}
                    alt={file.formatLabel || `Imagen ${index + 1}`}
                    className={cn(
                        "block h-auto transition duration-200",
                        sized ? "w-full" : "w-auto max-w-full max-h-[250px] sm:max-h-[400px] object-contain",
                        editMode ? "select-none opacity-90" : "cursor-pointer hover:opacity-95"
                    )}
                    loading="lazy"
                    draggable={false}
                    onLoad={onLoad}
                    onError={onError}
                    onClick={() => {
                        if (!editMode) onOpen(src);
                    }}
                />

                {selection && (
                    <div
                        className="pointer-events-none absolute border-2 border-sky-400 bg-sky-400/20 shadow-[0_0_0_9999px_rgba(15,23,42,0.18)]"
                        style={{
                            left: `${selection.x}%`,
                            top: `${selection.y}%`,
                            width: `${selection.width}%`,
                            height: `${selection.height}%`,
                        }}
                    />
                )}

                {editMode && (
                    <div className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/70 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur">
                        Arrastra para marcar la zona
                    </div>
                )}
            </div>

            <ImageActionMenu
                className="[@media(hover:hover)]:group-hover/image:opacity-100 focus-within:opacity-100"
                image={{
                    id: String(resolvedFileId || `${messageId || "image"}:${src}`),
                    fileId: resolvedFileId ? String(resolvedFileId) : undefined,
                    url: src,
                    name: file.originalName || file.name || file.filename || `Imagen-${index + 1}.png`,
                    prompt: file.prompt,
                    aspectRatio: file.aspectRatio || file.aspect_ratio,
                    chatId: chatId || file.chatId,
                    messageId: messageId || file.messageId,
                    width: file.width,
                    height: file.height,
                    model: file.model,
                    provider: file.provider,
                    quality: file.quality,
                }}
                onOpen={() => onOpen(src)}
                onDownload={onDownload}
            />
        </div>
    );
};

// Plain text of a hast node (table titles / cells for the expand + export
// controls).
const getNodeText = (node: any): string => {
    if (node.type === 'text') {
        return node.value;
    }
    if (node.children) {
        return node.children.map(getNodeText).join('');
    }
    return '';
};

type ExpandedTablePayload = { headers: string[]; rows: string[][]; title: string };

type MessageMarkdownProps = {
    chatId?: string | null;
    content: string;
    /** Full message content (TableControls export) — not the displayed slice. */
    fullContent: string;
    messageId: string;
    role: string;
    isStreaming: boolean;
    hasAgentTrace: boolean;
    onDocumentPreview?: (target: DocumentPreviewTarget) => void;
    canPreview: boolean;
    onPreview: () => void;
    onExpandTable: (table: ExpandedTablePayload) => void;
};

// Optimized message content rendering with performance safeguards.
// Lives at module scope (not inside MessageComponent) so its identity is
// stable: an inner component got a new type on every parent render, which
// remounted the whole markdown tree per streaming frame, per read-aloud
// tick and per copy/feedback click — defeating MemoMarkdownBlock, dropping
// Shiki highlighting back to plain <pre>, and clearing text selections.
const MessageMarkdown = React.memo(function MessageMarkdown({
    content: rawContent,
    chatId,
    fullContent,
    messageId,
    role,
    isStreaming,
    hasAgentTrace,
    onDocumentPreview,
    canPreview,
    onPreview,
    onExpandTable,
}: MessageMarkdownProps) {
    // Normalize `\( \)` / `\[ \]` TeX bracket delimiters (commonly emitted
    // by LLMs) to `$ $` / `$$ $$` once, up front, so every downstream
    // branch — direct ReactMarkdown, the streaming head/tail split, and the
    // memoized block — renders math via KaTeX. Code spans/blocks are left
    // untouched and the helper is a no-op when no brackets are present.
    const content = React.useMemo(() => normalizeMathDelimiters(rawContent), [rawContent]);

    // Messages always render at full height — the old "Ver más / Ver
    // menos" clamp was removed by user request (having to expand every
    // long answer was friction, not comfort).
    const contentRef = useRef<HTMLDivElement>(null);

    // Optimized CodeBlock component with performance improvements.
    // Meta-AI-style artifact routing: when the code is executable
    // (html with DOCTYPE/html/canvas/svg, or svg/mermaid), mount
    // the ArtifactCard (inline iframe preview + 4-button rail) in
    // place of the plain syntax-highlighted block.
    const CodeBlock = useCallback(({ node, inline, className, children, ...props }: any) => {
        const match = /language-([\w-]+)/.exec(className || '');
        // react-markdown v10 no longer sends a reliable `inline` flag (it is
        // `undefined` for both inline spans and fenced blocks). A fenced
        // block without language (```\nsiragpt.com\n``` — típico de la
        // transcripción de imágenes) llegaba aquí sin `match` y caía al
        // pill inline `bg-muted` dentro de un <pre> oscuro de prose:
        // texto claro sobre pill claro = invisible en ambos temas.
        // Heurística: es bloque si trae lenguaje, si react-markdown lo
        // marcó explícito (inline === false), o si el contenido trae
        // salto de línea (los fences siempre terminan en \n; el código
        // inline nunca).
        const codeTextForKind = Array.isArray(children) ? children.join('') : String(children ?? '');
        const isBlock = inline === false || match != null || (inline == null && /\n/.test(codeTextForKind));
        if (isBlock) {
            const language = match ? match[1] : 'text';
            const blockClassName = className || 'language-text';
            const codeString = String(children).replace(/\n$/, '');
            if (language === 'agent-task-state') {
                try {
                    const state = JSON.parse(codeString);
                    // When the typed AgentTrace timeline is active for this
                    // message, the sentinel contributes only its artifacts —
                    // one timeline, not two. Never mount on the user bubble.
                    if (role !== "ASSISTANT") return null;
                    return <AgenticStepsRenderer chatId={chatId} state={state} hideSteps={hasAgentTrace} onDocumentPreview={onDocumentPreview} role={role} messageId={messageId} />;
                } catch {
                    return null;
                }
            }
            if (language === 'scientific-papers') {
                try {
                    return <PapersResultCard data={JSON.parse(codeString)} />;
                } catch {
                    return null;
                }
            }
            if (isExecutableArtifact(language, codeString)) {
                return <ArtifactCard code={codeString} language={language} />;
            }
            return (
                <CustomCodeBlock className={blockClassName} {...props} canPreview={canPreview} onPreview={onPreview}>
                    {children}
                </CustomCodeBlock>
            );
        }
        return (
            <code className="text-sm font-mono bg-muted px-[0.4rem] py-[0.2rem] rounded-sm" {...props} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {children}
            </code>
        );
    }, [role, chatId, messageId, hasAgentTrace, onDocumentPreview, canPreview, onPreview]);

    // Tag-renderers that don't depend on streaming/final mode. Kept
    // as a single useMemo so both maps reuse the same references and
    // MemoMarkdownBlock can rely on components identity for memoing.
    const baseComponents = useMemo(() => ({
        pre: ({ children }: any) => {
            const child = React.Children.toArray(children)[0]
            const childProps = React.isValidElement(child) ? (child.props as any) : null
            // A fenced block's <code> renders its own framed card
            // (CustomCodeBlock / ArtifactCard / streaming card). Wrapping it
            // in a prose <pre> painted a second dark padded frame around it
            // (and nested a <div> inside <pre>). Keep the <pre> only for raw
            // single-line <pre><code> that stays an inline code span.
            const childText = Array.isArray(childProps?.children) ? childProps.children.join('') : String(childProps?.children ?? '')
            const isFencedCode = childProps?.node?.tagName === 'code'
                && (/(?:^|\s)language-/.test(String(childProps?.className || '')) || /\n/.test(childText))
            if (isFencedCode || shouldUnwrapInteractiveFence(childProps?.className)) {
                return <>{children}</>
            }
            return <pre>{children}</pre>
        },
        p: ({ children }: any) => <p className="text-[17px] leading-[1.65] mb-4">{children}</p>,
        // Lists and cells pass markdown attributes through: `start` keeps an
        // interrupted numbered list counting (1. … 2. … instead of 1. … 1.),
        // GFM column alignment arrives as style.textAlign, and task lists
        // carry `contains-task-list` / `task-list-item` classes.
        ul: ({ node, children, className, ...rest }: any) => <ul {...rest} className={cn('mb-4 pl-6 text-[17px] leading-[1.65] [&.contains-task-list]:list-none [&.contains-task-list]:pl-0', className)}>{children}</ul>,
        ol: ({ node, children, className, ...rest }: any) => <ol {...rest} className={cn('mb-4 pl-6 text-[17px] leading-[1.65]', className)}>{children}</ol>,
        li: ({ node, children, className, ...rest }: any) => <li {...rest} className={cn('mb-1.5 text-[17px] leading-[1.65]', className)}>{children}</li>,
        h1: ({ children }: any) => <h1 className="mb-4 font-serif text-2xl font-semibold leading-8">{children}</h1>,
        h2: ({ children }: any) => <h2 className="mb-3 font-serif text-xl font-semibold leading-7">{children}</h2>,
        h3: ({ children }: any) => <h3 className="mb-2 font-serif text-lg font-semibold leading-7">{children}</h3>,
        h4: ({ children }: any) => <h4 className="mb-2 font-serif text-base font-semibold leading-7">{children}</h4>,
        hr: () => <hr className="my-4 border-muted" />,
        blockquote: ({ children }: any) => <blockquote className="border-l-4 border-muted pl-4 mb-3 italic">{children}</blockquote>,
        th: ({ node, children, style, ...rest }: any) => <th {...rest} style={style} className="border border-muted px-3 py-2 bg-muted/50 text-left font-sans font-medium text-sm whitespace-nowrap">{children}</th>,
        td: ({ node, children, style, ...rest }: any) => <td {...rest} className="border border-muted px-3 py-2 font-sans text-sm align-top" style={{ ...style, overflowWrap: 'break-word', maxWidth: '28rem' }}>{children}</td>,
        strong: ({ children }: any) => <strong className="font-semibold">{children}</strong>,
        em: ({ children }: any) => <em className="italic">{children}</em>,
        a: ({ href, children, ...props }: any) => {
            // Only bare-URL link text goes through truncateUrl. Passing
            // React children blindly broke two cases: nested markdown in
            // the label ([**SiraGPT** docs](url) → children is an array →
            // typeof guard returned '' → INVISIBLE link) and long prose
            // labels with slashes got mangled by the domain/path logic.
            const single = Array.isArray(children) && children.length === 1 ? children[0] : children;
            const isBareUrl = typeof single === 'string' && /^(https?:\/\/|www\.)/i.test(single.trim());
            return (
                <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sky-600 hover:text-sky-800 underline decoration-sky-400 hover:decoration-sky-600"
                    title={href}
                    {...props}
                >
                    {isBareUrl ? truncateUrl(single) : children}
                </a>
            );
        },
    }), []);

    // Streaming-only map: stable as long as the message id doesn't
    // change. Crucially does NOT close over `message.content`, so it
    // survives every token without invalidating MemoMarkdownBlock.
    const streamingComponents = useMemo(() => ({
        ...baseComponents,
        table: ({ children }: any) => (
            <div className="group relative mt-3">
                <div className="overflow-x-auto w-full min-w-0 scrollbar-thin scrollbar-thumb-gray-400 scrollbar-track-transparent hover:scrollbar-thumb-gray-600" style={{ WebkitOverflowScrolling: 'touch', maxWidth: '100vw' }}>
                    <table className="font-sans border-collapse border border-muted mb-3 w-full" style={{ minWidth: "520px" }}>{children}</table>
                </div>
                <div className="block md:hidden mt-1 text-xs text-muted-foreground text-center select-none">Desliza para ver la tabla completa</div>
            </div>
        ),
        code: ({ node, inline, className, children, ...props }: any) => {
            const match = /language-([\w-]+)/.exec(className || '');
            // Misma heurística que CodeBlock (ver comentario ahí):
            // en react-markdown v10 `inline` no es fiable y un fence
            // sin lenguaje debe renderizar como bloque oscuro legible,
            // nunca como pill inline dentro de un <pre>.
            const codeTextForKind = Array.isArray(children) ? children.join('') : String(children ?? '');
            const isBlock = inline === false || match != null || (inline == null && /\n/.test(codeTextForKind));
            if (isBlock) {
                const lang = ((match && match[1]) || 'text').toLowerCase();
                const codeString = String(children).replace(/\n$/, '');
                if (lang === 'agent-task-state') {
                    try {
                        const state = JSON.parse(codeString);
                        if (role !== "ASSISTANT") return null;
                        return <AgenticStepsRenderer chatId={chatId} state={state} hideSteps={hasAgentTrace} onDocumentPreview={onDocumentPreview} role={role} messageId={messageId} />;
                    } catch {
                        return null;
                    }
                }
                if (lang === 'scientific-papers') {
                    try {
                        return <PapersResultCard data={JSON.parse(codeString)} />;
                    } catch {
                        return null;
                    }
                }
                const willBeArtifact = isExecutableArtifact(lang, codeString)
                    || (lang === 'html' && /<!doctype|<html[\s>]/i.test(codeString.slice(0, 200)))
                    || (lang === 'mermaid')
                    || (lang === 'svg');
                if (willBeArtifact) {
                    return (
                        <div className="my-4 overflow-hidden rounded-lg border border-black/[0.06] dark:border-white/[0.06] bg-zinc-950/70">
                            <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-white/[0.04]">
                                <span className="text-[11px] font-sans tracking-wide text-zinc-500">{lang}</span>
                                <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-400/90">
                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                    Generando artefacto…
                                </span>
                            </div>
                            <div className="relative">
                                <pre className="text-[12.5px] leading-[1.55] whitespace-pre-wrap p-3.5 font-mono text-zinc-200 max-h-[280px] overflow-auto"><code>{codeString}</code></pre>
                                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-zinc-950/90 to-transparent" />
                            </div>
                        </div>
                    );
                }
                return (
                    <div className="my-4 overflow-hidden rounded-lg border border-black/[0.06] dark:border-white/[0.06] bg-zinc-950/60">
                        <div className="px-3.5 py-1.5 border-b border-white/[0.04] text-[11px] font-sans tracking-wide text-zinc-500">{lang}</div>
                        <pre className="text-[12.5px] leading-[1.55] whitespace-pre-wrap p-3.5 font-mono text-zinc-100 max-h-[280px] overflow-auto"><code>{codeString}</code></pre>
                    </div>
                );
            }
            return (
                <code className="text-sm font-mono bg-muted px-[0.4rem] py-[0.2rem] rounded-sm" {...props}>{children}</code>
            );
        },
    // onDocumentPreview is typically stable (callback from parent);
    // baseComponents is stable. hasAgentTrace flips once when the first
    // typed tool frame lands — the map must recompute then so the live
    // sentinel hands the timeline over to AgentTrace.
    }), [baseComponents, onDocumentPreview, hasAgentTrace, role, messageId, chatId]);

    // Final (post-streaming) map: enriches the table with controls
    // tied to the now-stable full message content. Recomputed only when
    // streaming ends or the user edits a stored message.
    const finalComponents = useMemo(() => ({
        ...baseComponents,
        table: ({ node, children, ...props }: any) => {
            let title = '';
            const parent = node.parent;
            if (parent) {
                const tableIndex = parent.children.indexOf(node);
                for (let i = tableIndex - 1; i >= 0; i--) {
                    const sibling = parent.children[i];
                    if (sibling.tagName === 'h1' || sibling.tagName === 'h2' || sibling.tagName === 'h3') {
                        title = getNodeText(sibling);
                        break;
                    }
                    if (sibling.type !== 'text' || sibling.value.trim() !== '') {
                        break;
                    }
                }
            }

            const handleExpand = () => {
                const tHead = node.children.find((child: any) => child.tagName === 'thead');
                const tBody = node.children.find((child: any) => child.tagName === 'tbody');
                const headers = tHead?.children?.[0]?.children?.map(getNodeText).filter((e: string) => e != "\n") ?? [];
                const data = tBody?.children?.map((tr: any) => tr.children?.map(getNodeText).filter((e: string) => e !== "\n") ?? []) ?? [];
                onExpandTable({ headers, rows: data, title });
            };
            const tHead = node.children.find((child: any) => child.tagName === 'thead');
            const tBody = node.children.find((child: any) => child.tagName === 'tbody');
            const headers = tHead?.children?.[0]?.children?.map(getNodeText).filter((e: string) => e !== "\n") ?? [];
            const rows = tBody?.children?.map((tr: any) => tr.children?.map(getNodeText).filter((e: string) => e !== "\n") ?? []) ?? [];
            const selectedTableData = headers.length > 0
                ? { headers, rows }
                : null;

            return (
                <div className="group relative mt-3">
                    <TableControls
                        content={fullContent}
                        messageId={messageId}
                        tableData={selectedTableData}
                        onExpand={handleExpand}
                        title={title}
                    />
                    <div className="overflow-x-auto w-full min-w-0 scrollbar-thin scrollbar-thumb-gray-400 scrollbar-track-transparent hover:scrollbar-thumb-gray-600" style={{ WebkitOverflowScrolling: 'touch', maxWidth: '100vw' }}>
                        <table className="font-sans border-collapse border border-muted mb-3 w-full" style={{ minWidth: "520px" }}>{children}</table>
                    </div>
                    <div className="block md:hidden mt-1 text-xs text-muted-foreground text-center select-none">Desliza para ver la tabla completa</div>
                </div>
            );
        },
        code: CodeBlock,
    }), [baseComponents, CodeBlock, messageId, fullContent, onExpandTable]);

    const components = isStreaming ? streamingComponents : finalComponents;

    if (role === 'ASSISTANT' && (content === '[PROCESSING_GMAIL]' || content === '[PROCESSING_CALENDAR_ACTION]' || content === '[PROCESSING_DRIVE_ACTION]' || content === '[GENERATING_PPT]' || content === '[GENERATING_VECTOR_PPT]' || content === '[THESIS_GENERATING]' || content.startsWith('[THESIS_GENERATING]'))) {
        return null;
    }
    // Image-only / video messages skip markdown entirely: the caller
    // does not mount this component for them.

    const handleRenderedCopy = (event: React.ClipboardEvent<HTMLDivElement>) => {
        const payload = createWordClipboardPayloadFromSelection(event.currentTarget, content);
        if (!payload) return;

        setClipboardDataForWord(event.clipboardData, payload);
        event.preventDefault();
        toast.success("Selección copiada con formato para Word");
    };

    return (
        // [&_p:last-child]:!mb-0 trims the trailing 1em margin that
        // `prose-sm` adds to the final paragraph — that margin was
        // pushing the action rail visually too far from the message.
        // We keep all other prose typography intact. (The class name is a
        // stable DOM hook; the expand/collapse it once hosted was removed.)
        <div className="sgpt-message-collapsible">
          <div className="relative">
            <div
                ref={contentRef}
                className={cn(
                    "prose prose-base dark:prose-invert max-w-none text-current font-serif text-[17px] leading-[1.65] tracking-[0.005em]",
                    "[&_p:last-child]:!mb-0 [&_p:first-child]:!mt-0",
                    "[&_ul:last-child]:!mb-0 [&_ol:last-child]:!mb-0 [&_pre:last-child]:!mb-0",
                )}
                data-sgpt-rich-copy-root=""
                onCopyCapture={handleRenderedCopy}
            >
            {(() => {
                if (!isStreaming || role !== 'ASSISTANT') {
                    return (
                        <ReactMarkdown
                            remarkPlugins={markdownRemarkPlugins}
                            rehypePlugins={markdownRehypePlugins}
                            components={components}
                        >
                            {content}
                        </ReactMarkdown>
                    );
                }
                const blocks = streamingMarkdownBlocks(content);
                return blocks.map((block, index) => {
                    const text = index === blocks.length - 1 ? repairStreamingTail(block) : block;
                    if (!text) return null;
                    return (
                        <React.Fragment key={index}>
                            {index > 0 ? "\n" : null}
                            <MemoMarkdownBlock content={text} components={components} />
                        </React.Fragment>
                    );
                });
            })()}
            {isStreaming && role === 'ASSISTANT' ? (
                <span
                    aria-hidden="true"
                    className="premium-caret ml-0.5 inline-block w-[0.5ch] h-[1em] -mb-[0.15em] bg-current align-baseline rounded-[1px]"
                />
            ) : null}
            </div>
          </div>
        </div>
    );
});

// The on-device NaturalSpeechEngine is a page-wide singleton. Track which
// message started the current read-aloud so only that message stops it on
// unmount (Virtuoso unmounts off-screen rows, streaming bubbles unmount at
// the end of each stream) instead of every unmount cutting the speech off.
let speechEngineOwner: symbol | null = null;

// Explicit thesis-flow markers only. The old list (19 regexes compiled per
// call, twice per render) also matched ordinary answers that merely
// mentioned "Thesis_final.docx" or "Total Sources Found:", which then hid
// their whole Markdown body behind the thesis card.
const THESIS_MARKER_RE = /Initializing Thesis Generation|\*\*Searching Academic Sources\*\*|\*\*Generating Thesis Document\*\*|Thesis Generation Completed|\*\*Thesis Generation Error\*\*|Your comprehensive thesis has been generated/i;

const MessageComponent = ({ message, user, onRegenerate, onBranch, reviewPromptId, readingPrompt, onReviewPrompt, onRevisionFocused, updateMessageInChat, isStreaming, readonlyQueued = false, cloudProgress, onToggleSplitView, onDocumentPreview, onAttachmentPreview, onImagePreview, onOpenSources, onCreateDocument, children }: {
    message: any;
    user: any;
    onRegenerate: (messageId: string) => void;
    reviewPromptId?: string;
    readingPrompt?: string;
    onReviewPrompt?: (id: string) => void;
    onRevisionFocused?: () => void;
    /** Fork the conversation from this message into a new branch. Optional —
     *  the Branch action only renders when this is supplied. */
    onBranch?: (messageId: string) => void | Promise<void>;
    updateMessageInChat: (messageId: string, newContent: string, files?: any[]) => RevisionDispatch;
    isStreaming?: boolean;
    /** Unaccepted turns use the existing queue edit controls, not server message edits. */
    readonlyQueued?: boolean;
    cloudProgress?: MediaDeliveryProgress;
    onToggleSplitView?: (content: any) => void;
    onDocumentPreview?: (target: DocumentPreviewTarget) => void;
    onAttachmentPreview?: (attachment: AttachmentLike, siblings: AttachmentLike[], index: number) => void;
    onImagePreview?: (asset: WorkspaceImage) => void;
    onCreateDocument?: (answer: AnswerSource) => void;
    onOpenSources?: (payload: { sources: any[]; activity: any; memory?: any[]; memoryMeta?: any; messageId?: string }) => void;
    children?: React.ReactNode;
}) => {
    const tCommon = useTranslations("common")
    const tMessageActions = useTranslations("messageActions")
    // Performance monitoring disabled to prevent overhead
    // const renderStartTime = performance.now()
    // const performanceOptimizer = PerformanceOptimizer.getInstance()
    const [isCopied, setIsCopied] = useState(false);
    const [isSpeaking, setIsSpeaking] = useState(false);
    const [currentAudio, setCurrentAudio] = useState<HTMLAudioElement | null>(null);
    const speechOwnerIdRef = useRef<symbol>(Symbol('msg-tts'));
    const currentAudioRef = useRef<HTMLAudioElement | null>(null);
    useEffect(() => { currentAudioRef.current = currentAudio; }, [currentAudio]);
    const [isLoadingAudio, setIsLoadingAudio] = useState(false);
    const [feedbackSent, setFeedbackSent] = useState(message.feedback || null);
    const [isEditing, setIsEditing] = useState(false);
    const [editedContent, setEditedContent] = useState(message.content);
    const documentReply = isDocumentReply(message)
    const tQuote = useTranslations("codingQuote")
    const quoteTurn = quoteSource(message)
    const quote = quoteTurn === "coding.quote" && message.role === "USER" ? splitQuoteMessage(message.content) : null
    const revisionInput = useRef<HTMLTextAreaElement>(null)
    const editTrigger = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        if (readonlyQueued || quoteTurn || message.role !== "USER") return
        if (onRevisionFocused && !isEditing) {
            setEditedContent(message.content)
            setIsEditing(true)
            return
        }
        if (!isEditing || !revisionInput.current) return
        revisionInput.current.scrollIntoView?.({ block: "center", behavior: "auto" })
        revisionInput.current.focus({ preventScroll: true })
        onRevisionFocused?.()
    }, [isEditing, message.role, message.content, onRevisionFocused, readonlyQueued, quoteTurn])
    const closeRevision = () => {
        setIsEditing(false)
        requestAnimationFrame(() => editTrigger.current?.focus({ preventScroll: true }))
    }
    const revision = isEditing ? documentRevision(message, editedContent) : null;
    const editNotice = !isEditing ? "" : revision?.kind === "attached"
      ? revision.names.length === 1 ? tMessageActions("revisionAttached", { name: revision.names[0] })
        : tMessageActions("revisionMany", { count: revision.names.length })
      : revision?.kind === "create" ? tMessageActions("revisionCreate")
        : revision?.kind === "draft"
          ? tMessageActions(revision.reason === "sources" ? "revisionSources" : revision.reason === "selection"
            ? "revisionSelect" : revision.reason === "context" ? "revisionContext" : "revisionClarify")
          : tMessageActions("reviseWarning");
    const [imageLoading, setImageLoading] = useState<{ [key: string]: boolean }>({});
    const [imageError, setImageError] = useState<{ [key: string]: boolean }>({});
    const [selectedImage, setSelectedImage] = useState<string | null>(null);
    const [selectedFile, setSelectedFile] = useState<any>(null);
    const [fileContent, setFileContent] = useState<string>("");
    const [isContentLoading, setIsContentLoading] = useState(false);
    const [isTableExpanded, setIsTableExpanded] = useState(false);
    const [tableData, setTableData] = useState<string[][]>([]);
    const [tableHeaders, setTableHeaders] = useState<string[]>([]);

    const [tableTitle, setTableTitle] = useState<string>('');

    // Code preview states (now memoized for performance)



    const { handleTextToSpeech } = useVoiceControls();

    const handleViewFile = async (file: any) => {
        if (!file.id) {
            toast.error("Falta el ID del archivo. No se puede obtener el contenido.");
            return;
        }
        setSelectedFile(file);
        setIsContentLoading(true);
        setFileContent("");
        try {
            // This function will need to be created in lib/api.ts
            const content = await apiClient.getFileContent(file.id);
            setFileContent(content);
        } catch (error) {
            console.error("Failed to fetch file content:", error);
            toast.error("No se pudo cargar el contenido del archivo.");
            setFileContent("Error: Could not load file content.");
        } finally {
            setIsContentLoading(false);
        }
    };

    // Handle ESC key to close image modal
    useEffect(() => {
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && selectedImage) {
                setSelectedImage(null);
            }
        };
        window.addEventListener('keydown', handleEscape);
        return () => window.removeEventListener('keydown', handleEscape);
    }, [selectedImage]);

    // Optimized code detection with memoization to prevent repeated parsing
    const parsedCode = useMemo(() => {
        if (message.content && (message.role === 'assistant' || message.role === 'ASSISTANT')) {
            return parseCodeFromContent(message.content);
        }
        return null;
    }, [message.content, message.role]);

    const canPreviewMessage = useMemo(() => {
        if (!parsedCode) return false;
        if (!parsedCode.hasWebCode) return false;
        if (parsedCode.hasNonWebCode && !parsedCode.combinedCode) return false;
        return !!(parsedCode.combinedCode || parsedCode.html);
    }, [parsedCode]);

    const handlePreview = () => {
        if (!parsedCode || !onToggleSplitView) return;

        const content = {
            htmlCode: parsedCode.html || '',
            cssCode: parsedCode.css || '',
            jsCode: parsedCode.js || '',
            combinedCode: parsedCode.combinedCode || '',
            title: 'Code Preview'
        };

        onToggleSplitView(content);
    };

    // Cleanup audio when component unmounts. Pauses this message's
    // ElevenLabs <audio> element and, only when this message is the one
    // that started the browser TTS, cancels the shared speech engine so
    // navigating away mid-playback doesn't leave the tab talking. Other
    // messages unmounting (scroll virtualisation, end of a stream) no
    // longer cut off a read-aloud started elsewhere.
    useEffect(() => () => {
        currentAudioRef.current?.pause();
        if (speechEngineOwner === speechOwnerIdRef.current) {
            speechEngineOwner = null;
            if (isSpeechSupported()) {
                try { getNaturalSpeechEngine().cancel() } catch { /* ignore */ }
            }
        }
    }, []);

    const downloadVideo = async (filenameOverride?: string) => {
        const targetFilename = filenameOverride || message.videoData?.filename;
        if (targetFilename) {
            try {
                // apiClient.downloadVideo returns a URL string, not a blob. We need to fetch the file as a blob.
                // const downloadUrl = apiClient.downloadVideo(message.videoData.filename);
                // const response = await fetch(downloadUrl);
                // if (!response.ok) throw new Error('Network response was not ok');
                // const blob = await response.blob();
                const blob = await apiClient.downloadVideo(targetFilename);
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = targetFilename;
                document.body.appendChild(a);
                a.click();
                window.URL.revokeObjectURL(url);
                document.body.removeChild(a);
                toast.success('Video downloaded successfully!');
            } catch (error) {
                console.error('Download failed:', error);
                toast.error('Failed to download video');
            }
        }
    };

    const ErrorMessage = ({ onRegenerate }: { onRegenerate: (messageId: string) => void }) => {
        const lookup = message.turnReview?.mode === "history"
        // The persisted error string (set by chat-context after a failed
        // generation) is now produced by normalizeAgentTaskErrorMessage,
        // so it's already user-friendly and Spanish. Display it inline
        // when present; fall back to a generic line otherwise.
        const friendly =
            typeof (message as any).error === "string" && (message as any).error.trim()
                ? (message as any).error.trim()
                : "Ocurrió un error al generar la respuesta."
        return (
            <div
                role="alert"
                className="flex flex-wrap items-center gap-2 rounded-md border border-red-300/50 bg-red-500/10 px-4 py-2 text-red-600 dark:border-red-700/40 dark:text-red-300"
            >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <p className="text-sm font-medium">{friendly}</p>
                {!documentReply && (!quoteTurn || lookup) && (!message.turnReview || lookup) && <Button
                    onClick={() => onRegenerate(message.id)}
                    variant="ghost"
                    size="sm"
                    className="ml-auto hover:bg-red-500/15"
                    aria-label={lookup ? "Comprobar historial" : "Reintentar generación"}
                >
                    <RefreshCw className="h-4 w-4 mr-1" />
                    {lookup ? "Comprobar historial" : "Reintentar"}
                </Button>}
            </div>
        )
    };


    const isAssistant = message.role === "ASSISTANT";
    const isUser = message.role === "USER";
    const stopped = useMemo(() => stoppedReply({ role: message.role, metadata: message.metadata }), [message.role, message.metadata])
    const unconfirmedStop = (message.metadata as { stopUnconfirmed?: boolean } | undefined)?.stopUnconfirmed === true
    const emptyStop = stopped === "empty" || (stopped === "legacy" && isStopPlaceholder(message.content))

    // Ahem Condition: Kya yeh ek khali AI message hai?
    // Also treat messages that carry explicit SSE-driven progress
    // metadata (progressStage / progressPct set by the plan / math /
    // viz dispatchers) as "thinking" so the unified placeholder with
    // the animated SVG bars stays visible for the whole activity.
    // Claude-style thinking trace: live reasoning replaces the generic
    // placeholder — the trace itself carries the "Pensando…" header, so
    // showing both would duplicate the affordance.
    const reasoningView = extractReasoning(message);
    const agentTraceView = extractAgentTrace(message);
    const hasAgentTrace = isAssistant && (agentTraceView.steps.length > 0 || Boolean(agentTraceView.permission) || Boolean(agentTraceView.run?.history)
        || ["failed", "interrupted", "cancelled"].includes(agentTraceView.run?.status || ""));
    const hasLiveReasoning = isAssistant && (reasoningView.reasoningStreaming || (isStreaming && !!reasoningView.reasoning));
    // Claude-style activity timeline (backend `stage` frames). Live turns
    // carry it on the message; a reloaded AgentRunner turn replays the
    // stage events persisted in agent_metadata.activityTrace.
    const liveActivity: any[] = Array.isArray((message as any).activityLog) ? (message as any).activityLog : [];
    // «Entendí: …» (request-brief): live on the message, persisted in metadata.
    const requestBriefView = isAssistant ? extractRequestBrief(message) : null;
    const persistedTrace = isAssistant && !liveActivity.length ? (message as any).agentMetadata : null;
    const hydratedTraceMeta = useMemo(() => extractActivityTraceMeta(persistedTrace), [persistedTrace]);
    const hydratedActivity = hydratedTraceMeta.steps;
    const activityLog: any[] = liveActivity.length ? liveActivity : hydratedActivity;
    const documentEditMeta = isAssistant ? ((message as any).documentEditMeta || null) : null;
    const activityOmittedCount: number = (typeof documentEditMeta?.omitted === 'number' && documentEditMeta.omitted > 0)
        ? documentEditMeta.omitted
        : hydratedTraceMeta.omitted;
    // The rail (AgentRunner / document editor) never draws the agent-loop
    // phases: AgenticSteps / AgentTrace own them.
    const railActivity: any[] = useMemo(
        () => activityLog.filter((step: any) => !OWNED_ELSEWHERE_PHASES.has(String(step?.phase || ''))),
        [activityLog],
    );
    // Tool-call steps (AgentRunner, document editor): one timeline on the
    // rail, with thumbnails. The document editor flags its turn from the first
    // frame (activityRail) so the rail never swaps renderer mid-turn.
    const hasRunnerTrace = isAssistant && (hasPairedActivity(activityLog)
        || ((message as any).activityRail === true && activityLog.length > 0));
    const activityLive = Boolean(isStreaming) || activityLog.some((step: any) => step && step.status === 'active');
    const persistedTraceDuration = liveActivity.length ? null : hydratedTraceMeta.durationMs;
    const activityDuration = reasoningView.reasoningDurationMs
        ?? persistedTraceDuration
        ?? activityDurationMs(activityLog, (message as any).thinkingEndedAt);
    // Agent-loop phases (agent_step / agent_model) belong to AgenticSteps /
    // AgentTrace; the thinking trace only shows the pipeline phases.
    const hasActivityTrace = isAssistant && activityLog.some((step: any) => step
        && !/^pensando/i.test(String(step.label || ''))
        && !OWNED_ELSEWHERE_PHASES.has(String(step.phase || '')));
    // What the model is doing between agent tool calls (latest live
    // `agent_model` phase), for AgentTrace's live row.
    const agentLiveStage = (() => {
        for (let i = activityLog.length - 1; i >= 0; i -= 1) {
            const step = activityLog[i];
            if (step && step.phase === 'agent_model' && step.status === 'active') {
                return { label: String(step.label || ''), detail: step.detail ? String(step.detail) : undefined, at: Number(step.at) || Date.now() };
            }
        }
        return null;
    })();
    const picture = isAssistant ? pictureInProgress(message) : null;
    const isThinking = isAssistant && !stopped && !message.error && !hasLiveReasoning && !message.content && (
      isStreaming || !!(message as any).progressStage
    );
    // const isThinking = isAssistant && message.content === null;

    // For Share Functionality - Individual Message
    const handleShare = async () => {
        try {
            if (!message.id || !message.chatId) {
                throw new Error("Mensaje sin id de chat — no se puede compartir.");
            }
            const response = await apiClient.shareMessage(message.id, message.chatId);
            const shareId = response?.shareableLink;
            if (!shareId) throw new Error("La respuesta del servidor no incluyó el shareableLink.");
            const baseUrl = (typeof window !== "undefined" && window.location?.origin)
                || process.env.NEXT_PUBLIC_URL
                || `http://localhost:${process.env.PORT || 3000}`;
            const url = `${baseUrl}/share/message/${shareId}`;
            // Best-effort copy; if clipboard fails we still show the URL in the toast.
            try {
                if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(url);
                    toast.success("Enlace copiado al portapapeles.");
                } else {
                    toast.success(`Enlace: ${url}`);
                }
            } catch {
                toast.success(`Enlace: ${url}`);
            }
        } catch (err: any) {
            const status = err?.status || err?.statusCode;
            const detail = err?.errorData?.error || err?.message || "error desconocido";
            console.error("[share] failed:", { status, detail, messageId: message.id, chatId: message.chatId });
            if (status === 401) toast.error("Tu sesión expiró. Inicia sesión de nuevo.");
            else if (status === 404) toast.error("Chat o mensaje no encontrado (¿es tuyo?).");
            else toast.error(`No se pudo crear el enlace: ${detail}`);
            throw err;
        }
    };

    const handleEditSave = async () => {
        if (readonlyQueued) return;
        if (editedContent.trim() === message.content || editedContent.trim() === "") {
            setIsEditing(false);
            return;
        }
        try {
            const action = updateMessageInChat(message.id, editedContent, message.files);
            if (action === "keep") return;
            if (!action) toast.info("Regenerando respuesta…");
            setIsEditing(false);
        } catch (error) {
            toast.error("No se pudo actualizar el mensaje.");
        }
    };

    // Word-grade copy: write a rich clipboard payload (HTML + plain
    // text, with RTF when the browser allows it) from the markdown
    // source, so pasting into Word keeps headings, lists, tables and
    // emphasis without carrying chat UI borders or buttons.
    const handleGlobalCopy = async () => {
        const source = stripNonCopyableArtifactBlocks(extractRenderableAgentTaskContent(String(message.content || "")));
        if (!source) {
            toast.error("Nada que copiar.");
            throw new Error("empty_content");
        }
        try {
            await copyMarkdownToWordClipboard(source);
            setIsCopied(true);
            setTimeout(() => setIsCopied(false), 2000);
            toast.success("Copiado con formato profesional para Word");
        } catch (err: any) {
            toast.error(`No se pudo copiar: ${err?.message || "error desconocido"}`);
            throw err;
        }
    };

    const handleFeedback = async (feedbackType: 'liked' | 'disliked') => {
        if (feedbackSent === feedbackType) {
            // Toggling off — for now we keep the local pulse but skip the API
            // call (backend has no DELETE endpoint for feedback).
            return;
        }
        try {
            await apiClient.handleFeedbackLikeDislike(message.id, feedbackType);
            setFeedbackSent(feedbackType);
            toast.success(feedbackType === "liked" ? "¡Gracias por tu feedback!" : "Feedback registrado");
        } catch (err: any) {
            const status = err?.status || err?.statusCode;
            const detail = err?.errorData?.error || err?.message || "error desconocido";
            console.error("[feedback] failed:", { status, detail, messageId: message.id });
            if (status === 401) toast.error("Tu sesión expiró. Inicia sesión de nuevo.");
            else if (status === 404) toast.error("Mensaje no encontrado o no es tuyo.");
            else toast.error(`No se pudo enviar feedback: ${detail}`);
            throw err;
        }
    };

    const handleSpeak = async () => {
        // Toggle path 1 — ElevenLabs audio is already loaded.
        // First click kicks playback. A second click pauses but
        // KEEPS the audio object so a third click resumes from
        // exactly where we left off, no re-fetch (the round-trip
        // is what made the toggle feel sluggish before).
        if (currentAudio) {
            if (isSpeaking) {
                currentAudio.pause();
                // onpause handler clears isSpeaking — leave the
                // audio in place so the next click resumes.
            } else {
                try {
                    await currentAudio.play();
                } catch (err) {
                    console.warn("[tts] resume failed:", err);
                    setCurrentAudio(null);
                    setIsSpeaking(false);
                }
            }
            return;
        }

        // Toggle path 2 — the NaturalSpeechEngine fallback is active.
        // The engine owns play/pause/resume across sentence chunks, so a
        // click while it's talking pauses, and a click while paused
        // resumes — no re-fetch, no utterances stacking on top of each
        // other (the old naive SpeechSynthesisUtterance path did both).
        if (isSpeechSupported()) {
            const engine = getNaturalSpeechEngine();
            if (engine.isActive) {
                if (engine.state === "speaking") {
                    engine.pause();
                    setIsSpeaking(false);
                } else if (engine.state === "paused") {
                    engine.resume();
                    setIsSpeaking(true);
                } else {
                    engine.cancel();
                    setIsSpeaking(false);
                }
                return;
            }
        }

        const textToSpeak = buildSpokenResponseSummary(String(message.content || ""));

        try {
            setIsLoadingAudio(true);
            // Try ElevenLabs TTS first
            const audio = await handleTextToSpeech(textToSpeak);
            setIsLoadingAudio(false);
            if (audio) {
                setCurrentAudio(audio);

                // Set up audio event listeners. No progress/duration state:
                // nothing renders it, and a `timeupdate` setter re-rendered
                // the whole message ~4×/s while reading aloud.
                audio.onended = () => {
                    setIsSpeaking(false);
                    setCurrentAudio(null);
                };

                audio.onerror = () => {
                    setIsSpeaking(false);
                    setCurrentAudio(null);
                    setIsLoadingAudio(false);
                    toast.error("Falló la reproducción del audio");
                };

                audio.onpause = () => {
                    setIsSpeaking(false);
                };

                audio.onplay = () => {
                    setIsSpeaking(true);
                };
            }
        } catch (error) {
            // ElevenLabs TTS unavailable → fall back to the on-device
            // NaturalSpeechEngine. Unlike the old naive
            // `new SpeechSynthesisUtterance(text)` call, this engine
            // auto-detects the language, scores + picks the highest-quality
            // voice the platform exposes (neural/natural/premium), tunes
            // prosody, and streams the answer sentence-by-sentence with a
            // watchdog + keep-alive so long replies don't get cut off after
            // ~15s on Chrome. Pure client-side voice engineering — no API
            // key, no country-locked cloud provider.
            void error;
            setIsLoadingAudio(false);

            if (!isSpeechSupported()) {
                setIsSpeaking(false);
                toast.error("Tu navegador no soporta lectura en voz alta");
                return;
            }

            const engine = getNaturalSpeechEngine();
            // Subscribe once per run; listeners are replaced (not stacked)
            // because speak() bumps an internal run token that invalidates
            // stale callbacks, and we unsubscribe on terminal states below.
            const offState = engine.on("state", (next) => {
                if (next === "speaking") setIsSpeaking(true);
                else if (next === "paused" || next === "stopped" || next === "idle") setIsSpeaking(false);
            });
            const cleanup = () => {
                offState();
                offEnd();
                offError();
            };
            const releaseOwnership = () => {
                if (speechEngineOwner === speechOwnerIdRef.current) speechEngineOwner = null;
            };
            const offEnd = engine.on("end", () => {
                releaseOwnership();
                setIsSpeaking(false);
                setCurrentAudio(null);
                cleanup();
            });
            const offError = engine.on("error", () => {
                releaseOwnership();
                setIsSpeaking(false);
                setCurrentAudio(null);
                cleanup();
                toast.error("Falló la lectura en voz alta");
            });

            // Optimistically flip the visual state — onstart can be slow on
            // Safari and the user expects immediate feedback on click.
            setIsSpeaking(true);
            speechEngineOwner = speechOwnerIdRef.current;
            engine.speak(textToSpeak).catch(() => {
                releaseOwnership();
                setIsSpeaking(false);
                cleanup();
            });
        }
    };

    const stopAudio = () => {
        if (currentAudio) {
            currentAudio.pause();
            currentAudio.currentTime = 0;
        }
        // Stop the on-device speech engine too, in case the browser-TTS
        // fallback is what's currently reading.
        if (isSpeechSupported()) {
            try { getNaturalSpeechEngine().cancel() } catch { /* ignore */ }
            if (speechEngineOwner === speechOwnerIdRef.current) speechEngineOwner = null;
        }
        setIsSpeaking(false);
        setCurrentAudio(null);
        setIsLoadingAudio(false);
    };

    const parsedFiles: any[] = useMemo(() => {
        return parseMessageFilesForRender(message.files)
    }, [message.files])
    const visibleMessageContent = useMemo(() => contentWithoutHiddenImages(message.content, message.files), [message.content, message.files])
    const viewerImages = useMemo(() => imageAssetsFromMessages([message]), [message])
    const openImage = (url: string, file?: any) => {
        const asset = file
            ? imageAssetForRenderedFile(file, viewerImages, message.chatId, message.id)
            : viewerImages.find(item => item.url === url)
        if (asset && onImagePreview) onImagePreview(asset)
        else setSelectedImage(asset?.url || url)
    }

    const hasRenderableUserFiles = useMemo(() => {
        return Array.isArray(parsedFiles) && parsedFiles.some(isRenderableImageAttachment);
    }, [parsedFiles]);
    const hasContent = visibleMessageContent.trim() !== "";

    // Detect if this assistant message includes a structured Gmail payload to avoid duplicate markdown
    const hasGmailEntry = useMemo(() => {
        return Array.isArray(parsedFiles) && parsedFiles.some((f: any) => f?.type === 'gmail_emails' || f?.type === 'gmail_search_results')
    }, [parsedFiles])

    // Stable callbacks for the hoisted MessageMarkdown so its memo holds.
    const handleExpandTable = useCallback(({ headers, rows, title }: ExpandedTablePayload) => {
        setTableHeaders(headers);
        setTableData(rows);
        setTableTitle(title);
        setIsTableExpanded(true);
    }, []);
    // handlePreview closes over parsedCode/onToggleSplitView; route through a
    // ref so the callback identity never changes.
    const previewRef = useRef(handlePreview);
    previewRef.current = handlePreview;
    const stablePreview = useCallback(() => previewRef.current(), []);

    const videoEntry = useMemo(
        () => Array.isArray(parsedFiles) ? parsedFiles.find((f: any) => f?.type === 'video') : null,
        [parsedFiles]
    )
    const isVideoMessage = !!videoEntry

    const pptEntry = useMemo(
        () => Array.isArray(parsedFiles) ? parsedFiles.find((f: any) => f?.type === 'presentation' || f?.type === 'ppt') : null,
        [parsedFiles]
    )
    const isPPTMessage = !!pptEntry

    const displayedContent = useMemo(() => {
        if (emptyStop) return ""
        if (quoteTurn) return typeof message.content === "string" ? message.content : ""
        let content = extractRenderableAgentTaskContent(message.content);

        // Check if there's a figma file (diagram)
        const hasFigmaFile = Array.isArray(parsedFiles) && parsedFiles.some((f: any) => f.type === 'figma');

        if (isPPTMessage && pptEntry.structure?.slides?.length > 0) {
            const presentationContent = pptEntry.structure.slides.map((slide: any, index: number) => {
                const title = slide.title || `Slide ${index + 1}`;
                const contentInput = slide.content;
                let content = '';

                // Ensure content is a string before processing
                if (typeof contentInput === 'string') {
                    content = contentInput;
                } else if (Array.isArray(contentInput)) {
                    content = contentInput.join('\n');
                }

                // Check if content is already a list to avoid double-bulleting
                const isAlreadyList = content.trim().startsWith('* ') || content.trim().startsWith('- ') || /^\d+\.\s/.test(content.trim());

                if (content && !isAlreadyList) {
                    content = content
                        .split('\n')
                        .filter((line: string) => line.trim() !== '')
                        .map((line: string) => `* ${line.trim()}`)
                        .join('\n');
                }

                return `### ${title}\n${content}`;
            }).join('\n\n');

            // Replace the placeholder text with the formatted presentation content
            if (message.content && typeof message.content === 'string') {
                const placeholderRegex = /generated presentation.*$/i;
                if (placeholderRegex.test(message.content)) {
                    content = message.content.replace(placeholderRegex, presentationContent);
                }
            } else {
                // Fallback: append if no placeholder is found
                content = `${message.content}\n\n${presentationContent}`;
            }
        }

        // Remove mermaid code blocks if there's a figma diagram file
        if (hasFigmaFile && content && typeof content === 'string') {
            // Remove mermaid code blocks using regex
            content = content.replace(/```mermaid[\s\S]*?```/g, '').trim();
        }

        return contentWithoutHiddenImages(content, message.files);
    }, [message.content, message.files, isPPTMessage, pptEntry, parsedFiles, emptyStop, quoteTurn]);

    const hasFigmaDiagram = useMemo(() => {
        return Array.isArray(parsedFiles) && parsedFiles.some((f: any) => f.type === 'figma');
    }, [parsedFiles]);

    const regenerationAttempt = useMemo(() => {
        try {
            const metadata = message.metadata
                ? (typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata)
                : {};
            const raw = metadata?.regeneration?.attempt ?? metadata?.regenerationAttempt ?? metadata?.regenerateAttempt;
            const value = Number(raw);
            return Number.isFinite(value) && value > 0 ? Math.min(999, Math.floor(value)) : 0;
        } catch {
            return 0;
        }
    }, [message.metadata]);

    // Check for Gmail connection requirement
    const isGmailConnectionRequired = useMemo(() => {
        try {
            if (message.metadata) {
                const metadata = typeof message.metadata === 'string'
                    ? JSON.parse(message.metadata)
                    : message.metadata;
                return metadata?.type === 'gmail_connection_required' && metadata?.showConnectionCard;
            }
            return false;
        } catch {
            return false;
        }
    }, [message.metadata]);

    // Check for Google Services connection requirement
    const isGoogleServicesConnectionRequired = useMemo(() => {
        try {
            if (message.metadata) {
                const metadata = typeof message.metadata === 'string'
                    ? JSON.parse(message.metadata)
                    : message.metadata;
                return metadata?.type === 'google_services_connection_required' && metadata?.showConnectionCard;
            }
            return false;
        } catch {
            return false;
        }
    }, [message.metadata]);

    const isSpotifyConnectionRequired = useMemo(() => {
        try {
            if (message.metadata) {
                const metadata = typeof message.metadata === 'string'
                    ? JSON.parse(message.metadata)
                    : message.metadata;
                return metadata?.type === 'spotify_connection_required' && metadata?.showConnectionCard;
            }
            return false;
        } catch {
            return false;
        }
    }, [message.metadata]);

    // Gmail Connection Component
    const GmailConnectionDisplay = () => {
        if (!isGmailConnectionRequired) return null;

        return (
            <div className="mt-4">
                <GmailConnectionCard
                    onConnect={() => {
                        // Optional: Add any additional handling after connection
                        // Gmail connection initiated — UI proceeds on the next event
                    }}
                />
            </div>
        );
    };

    // Google Services Connection Component
    const GoogleServicesConnectionDisplay = () => {
        if (!isGoogleServicesConnectionRequired) return null;

        return (
            <div className="mt-4">
                <GoogleServicesConnectionCard
                    onConnectionChange={(isConnected) => {
                        if (isConnected) {
                            // Google Services connected — UI proceeds on the next event
                        }
                    }}
                />
            </div>
        );
    };

    const SpotifyConnectionDisplay = () => {
        if (!isSpotifyConnectionRequired) return null;

        return (
            <div className="mt-4">
                <SpotifyConnectionCard />
            </div>
        );
    };

    const SpotifyResultsDisplay = () => {
        try {
            if (message.metadata) {
                const metadata = typeof message.metadata === 'string'
                    ? JSON.parse(message.metadata)
                    : message.metadata;
                if (metadata?.type === 'spotify_results') {
                    return <SpotifyResults data={metadata.data} />;
                }
            }
            return null;
        } catch {
            return null;
        }
    };

    // Computer Use Reasoning Display
    const ComputerUseReasoningDisplay = () => {
        try {
            if (message.metadata) {
                const metadata = typeof message.metadata === 'string'
                    ? JSON.parse(message.metadata)
                    : message.metadata;
                if (metadata?.type === 'computer_use_reasoning') {
                    const step = {
                        text: message.content,
                        timestamp: Date.now(),
                        action: metadata?.action
                    };
                    return <ComputerUseReasoning step={step} stepNumber={metadata?.stepNumber || 1} />;
                }
            }
            return null;
        } catch {
            return null;
        }
    };

    // Check if this is an image-only message
    const isImageOnlyMessage = () => {
        return isImageOnlyMessageForRender({ ...message, content: visibleMessageContent }, parsedFiles);
    };

    // Check if this message contains computer use extracted data
    const getComputerUseData = () => {
        if (!parsedFiles || !Array.isArray(parsedFiles)) return null;

        const computerUseFile = parsedFiles.find((f: any) => f.type === 'computer_use_extraction');
        return computerUseFile || null;
    };

    const getThesisData = () => {
        try {
            // First try to get from metadata
            if (message.metadata) {
                const parsed = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata;
                if (parsed.thesisData) return parsed.thesisData;
            }
            
            // Then try direct thesisData field
            if (message.thesisData) return message.thesisData;
            
            // Fallback: detect thesis content by pattern matching
            if (typeof message.content === 'string' && message.role === 'ASSISTANT') {
                const content = message.content;
                
                const isThesisMessage = THESIS_MARKER_RE.test(content);
                
                if (isThesisMessage) {
                    // Extract thesis data from content patterns
                    let status: 'initializing' | 'searching' | 'generating' | 'completed' | 'error' = 'initializing';
                    let progress = 0;
                    let documentFilename = '';
                    let sourcesCount = 0;
                    let topics: string[] = [];
                    
                    // Determine status and extract comprehensive data
                    if (content.includes('Initializing Thesis Generation') || 
                        content.includes('Preparing to research and analyze') ||
                        content.includes('Starting academic source search')) {
                        status = 'initializing';
                        progress = 10;
                    } else if (content.includes('**Searching Academic Sources**') || 
                               content.includes('Found') && content.includes('sources for topic') ||
                               content.includes('Google Scholar:') ||
                               content.includes('ResearchGate:') ||
                               content.includes('PubMed:')) {
                        status = 'searching';
                        progress = 40;
                    } else if (content.includes('**Generating Thesis Document**') ||
                               content.includes('Generating Literature Review') ||
                               content.includes('Generating Introduction') ||
                               content.includes('Generating Methodology') ||
                               content.includes('Generating Analysis') ||
                               content.includes('Generating Conclusion')) {
                        status = 'generating';
                        // Extract progress from backend message like "76.25"
                        const progressMatch = content.match(/(\d+(?:\.\d+)?)%/);
                        if (progressMatch) {
                            progress = Math.round(parseFloat(progressMatch[1]));
                        } else {
                            progress = 70;
                        }
                    } else if (content.includes('Research Materials Saved') ||
                               content.includes('Total Sources Found:')) {
                        status = 'generating';
                        progress = 60;
                    } else if (content.includes('**Thesis Generation Completed**') || 
                               content.includes('Your comprehensive thesis has been generated') ||
                               content.includes('Thesis_') ||
                               (content.includes('Word Document') && content.includes('Download') && content.includes('Preview'))) {
                        status = 'completed';
                        progress = 100;
                    } else if (content.includes('**Thesis Generation Error**')) {
                        status = 'error';
                        progress = 0;
                    }
                    
                    // For completed status, show full summary including sources from previous steps
                    if (status === 'completed') {
                        // Extract comprehensive data for completed state
                        const topicsMatch = content.match(/Topics Covered:\s*(\d+)/);
                        if (topicsMatch) {
                            const topicCount = parseInt(topicsMatch[1]);
                            // Add common research topics as fallback
                            topics = ['Artificial Intelligence in Healthcare']; // This should ideally come from the actual topic
                        }
                        
                        const sourcesMatch = content.match(/Research Sources:\s*(\d+)/);
                        if (sourcesMatch) {
                            sourcesCount = parseInt(sourcesMatch[1]);
                        }
                    }
                    
                    // Extract document filename
                    const docMatch = content.match(/Thesis_[^.\s]+\.docx/);
                    if (docMatch) {
                        documentFilename = docMatch[0];
                    } else {
                        // Also check for Word Document line format
                        const wordDocMatch = content.match(/Word\s+Document[^\n]*\n([^\n]+\.docx)/i);
                        if (wordDocMatch) {
                            documentFilename = wordDocMatch[1].trim();
                        }
                    }
                    
                    // Extract sources count
                    const sourcesMatch = content.match(/Research Sources:\s*(\d+)/);
                    if (sourcesMatch) {
                        sourcesCount = parseInt(sourcesMatch[1]);
                    } else {
                        const foundMatch = content.match(/Found (\d+) sources/);
                        if (foundMatch) {
                            sourcesCount = parseInt(foundMatch[1]);
                        } else {
                            const totalMatch = content.match(/Total Sources Found:\s*(\d+)/);
                            if (totalMatch) {
                                sourcesCount = parseInt(totalMatch[1]);
                            }
                        }
                    }
                    
                    // Extract topics
                    const topicsMatch = content.match(/Topics Covered:\s*(\d+)/);
                    if (topicsMatch) {
                        // Try to extract actual topic names
                        const topicLines = content.match(/(\w+):\s*\d+\s*sources/g);
                        if (topicLines) {
                            topics = topicLines.map((line: string) => line.split(':')[0].trim());
                        }
                    } else {
                        // Look for "for topic: xxx" pattern
                        const forTopicMatch = content.match(/for topic:\s*["""]([^"""]+)["""]/);
                        if (forTopicMatch) {
                            topics = [forTopicMatch[1].trim()];
                        } else if (content.toLowerCase().includes('robotics')) {
                            topics = ['robotics'];
                        }
                    }
                    
                    return {
                        sessionId: '', // Unknown from content
                        status,
                        progress,
                        message: content, // Use full content as message - the UI will extract what it needs
                        topics,
                        sourcesCount: sourcesCount || undefined,
                        documentFilename: documentFilename || undefined,
                        documentPath: documentFilename ? `/uploads/documents/${documentFilename}` : undefined
                    };
                }
            }
            
            return null;
        } catch (error) {
            console.error('Error parsing thesis data:', error);
            return null;
        }
    };
    // Computed once per render input: ThesisDisplay and the markdown gate
    // below both read it (it used to run twice per render, per frame).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const thesisData = useMemo(() => getThesisData(), [message.metadata, (message as any).thesisData, message.content, message.role]);
    const getWatchUrl = (filename: string) => apiClient.getVideoFile(filename)

    const PPTDisplay = () => {
        if (!isPPTMessage) return null;

        const filename = cleanPresentationFilename(pptEntry.filename || pptEntry.path || pptEntry.downloadUrl);
        const presentationData = {
            title: pptEntry.title || 'AI Presentation',
            slides: pptEntry.structure?.slides || [],
            filename,
        };

        const getPPTUrl = () => {
            if (pptEntry.downloadUrl) return backendUrl(String(pptEntry.downloadUrl));
            return backendUrl(`/uploads/presentations/${encodeURIComponent(presentationData.filename)}`);
        };

        const getPPTDownloadUrl = () => {
            return backendUrl(`/uploads/presentations/${encodeURIComponent(presentationData.filename)}/download`);
        };

        const previewPPT = () => {
            if (!onDocumentPreview) return;
            const html = buildPresentationPreviewHtml(pptEntry, presentationData.filename);
            onDocumentPreview({
                url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
                downloadUrl: getPPTDownloadUrl(),
                filename: presentationData.filename,
                artifactId: pptEntry.artifactId,
                fileId: pptEntry.fileId,
            });
        };

        const downloadPPT = async () => {
            try {
                const url = getPPTDownloadUrl();
                const response = await authenticatedFetch(url);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const blob = await response.blob();
                const objectUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = objectUrl;
                a.download = presentationData.filename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
                toast.success('Descarga iniciada');
            } catch (error) {
                console.error('Download failed:', error);
                try {
                    const a = document.createElement('a');
                    a.href = getPPTUrl();
                    a.download = presentationData.filename;
                    a.target = '_blank';
                    a.rel = 'noopener';
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                } catch {
                    toast.error('No se pudo descargar la presentación');
                }
            }
        };

        return (
            <div className="flex gap-2 mt-4">
                <Button size="sm" variant="default" onClick={previewPPT} className="bg-blue-600 hover:bg-blue-700">
                    <Eye className="h-4 w-4 mr-2" />
                    Preview
                </Button>
                <Button size="sm" variant="outline" onClick={downloadPPT}>
                    <Download className="h-4 w-4 mr-2" />
                    Download
                </Button>
            </div>
        );
    };

    const VideoDisplay = () => {
        if (!isVideoMessage) return null

        const status = String(videoEntry.status || '').toLowerCase()
        const filename = videoEntry.filename
        const sourceImageUrls = [
            ...(Array.isArray(videoEntry.sourceImageUrls) ? videoEntry.sourceImageUrls : []),
            videoEntry.sourceImageUrl,
        ]
            .map((url: unknown) => String(url || '').trim())
            .filter(Boolean)
            .filter((url: string, index: number, urls: string[]) => urls.indexOf(url) === index)
        const imageCount = Number(videoEntry.imageCount || sourceImageUrls.length || 0)
        const durationValue = String(videoEntry.requestedDuration || videoEntry.duration || '').replace(/s$/i, '')
        const durationLabel = durationValue ? `${durationValue}s` : null
        const requestedAspect = String(videoEntry.aspect_ratio || videoEntry.aspectRatio || 'auto').trim()
        const previewAspect = ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(requestedAspect)
            ? requestedAspect
            : '16:9'
        const metaLine = [
            videoEntry.generationType === 'reference-to-video'
                ? 'Referencias'
                : videoEntry.generationType === 'image-to-video'
                    ? 'Imagen a video'
                    : 'Texto a video',
            videoEntry.resolution,
            durationLabel,
            requestedAspect,
        ].filter(Boolean).join(' / ')
        const modelLabel = videoEntry.modelDisplayName || videoEntry.model || 'SiraGPT Video'
        const isProcessing = status === 'processing' || status === 'in_progress' || status === 'queued'
        const isCancelled = status === 'cancelled'
        const terminalError = typeof videoEntry.error === 'string' && videoEntry.error.trim()
            ? videoEntry.error.trim()
            : isCancelled
                ? 'Generación de video detenida por el usuario.'
                : 'No se pudo crear el video. Prueba con un prompt más corto o cambia de modelo.'

        return (
            <div className="video-liquid-card mt-3" data-status={status || 'processing'}>
                <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="video-liquid-icon">
                            <VideoIcon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                            <div className="truncate text-[13px] font-semibold text-zinc-950 dark:text-zinc-50">
                                {isProcessing ? 'Creando video' : status === 'completed' ? 'Video listo' : isCancelled ? 'Video detenido' : 'Video'}
                            </div>
                            <div className="truncate text-[11px] font-medium text-zinc-600 dark:text-zinc-300/80">
                                {modelLabel}
                            </div>
                        </div>
                    </div>
                    {imageCount > 0 ? (
                        <span className="rounded-full border border-zinc-900/12 bg-zinc-900/5 px-2 py-1 text-[10.5px] font-semibold text-zinc-800 dark:border-white/15 dark:bg-white/8 dark:text-zinc-100">
                            {imageCount} img
                        </span>
                    ) : null}
                </div>

                <div className="mt-2 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    {metaLine}
                </div>

                {isProcessing ? (
                    <div className="video-liquid-stage mt-3">
                        <div className="video-liquid-preview" data-aspect={previewAspect} aria-hidden="true">
                            {sourceImageUrls[0] ? (
                                <VideoCardStill url={sourceImageUrls[0]} variant="poster" />
                            ) : null}
                            <span className="video-liquid-scan" />
                            <span className="video-liquid-contour video-liquid-contour-a" />
                            <span className="video-liquid-contour video-liquid-contour-b" />
                            <span className="video-liquid-frame-line video-liquid-frame-line-a" />
                            <span className="video-liquid-frame-line video-liquid-frame-line-b" />
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold text-zinc-950 dark:text-zinc-50">Render en progreso</div>
                                <div className="mt-0.5 truncate text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                                    {sourceImageUrls.length > 1 ? 'Componiendo referencias e indicaciones' : sourceImageUrls.length === 1 ? 'Animando la imagen y el prompt' : 'Interpretando el prompt'}
                                </div>
                            </div>
                            <span className="video-liquid-pulse" aria-hidden="true" />
                        </div>
                        <div className="video-liquid-progress mt-3" aria-hidden="true">
                            <span />
                        </div>
                        {sourceImageUrls.length > 0 ? (
                            <div className="mt-3 flex items-center gap-1.5">
                                {sourceImageUrls.slice(0, 4).map((url: string, index: number) => (
                                    <VideoCardStill
                                        key={`${url}-${index}`}
                                        url={url}
                                        variant="thumb"
                                    />
                                ))}
                                {sourceImageUrls.length > 4 ? (
                                    <span className="video-liquid-thumb-more">+{sourceImageUrls.length - 4}</span>
                                ) : null}
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {status === 'failed' || isCancelled ? (
                    <div className="mt-3 rounded-md border border-red-300/45 bg-red-500/8 px-3 py-2 text-[12px] font-medium text-red-600 dark:border-red-400/25 dark:text-red-200">
                        {terminalError}
                    </div>
                ) : null}

                {status === 'completed' && filename ? (
                    <div className="mt-3 space-y-2">
                        <ChatVideoPlayer
                            key={filename}
                            src={getWatchUrl(filename)}
                            poster={sourceImageUrls[0] || null}
                            title={filename}
                            aspect={previewAspect}
                            variant="generated"
                            className="video-liquid-player max-w-none"
                        />
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="outline" onClick={() => downloadVideo(filename)} className="video-liquid-action">
                                <Download className="h-4 w-4 mr-1" />
                                Descargar
                            </Button>
                            <Button size="sm" variant="outline" asChild className="video-liquid-action">
                                <a href={getWatchUrl(filename)} target="_blank" rel="noopener noreferrer">
                                    Abrir
                                </a>
                            </Button>
                        </div>
                    </div>
                ) : null}
            </div>
        )
    }

    const ThesisDisplay = () => {
        if (!thesisData) return null;

        return (
            <div className="mt-3">
                <ThesisProgressDisplay 
                    thesisData={thesisData}
                    onPreview={(documentUrl) => {
                        // Use existing document preview system
                        if (onDocumentPreview) {
                            onDocumentPreview(documentUrl);
                        }
                    }}
                />
            </div>
        );
    };

    const GmailSummary = ({ message }: { message: any }) => {
        try {
            const rawContent: string = typeof message.content === 'string' ? message.content : '';
            // Remove the embedded JSON block
            const withoutJson = rawContent.replace(/<EMAILS_JSON>[\s\S]*?<\/EMAILS_JSON>/g, '').trim();

            if (!withoutJson) return null;

            // If we also have a structured emails payload, trim out detailed per-email bullets/links
            const hasStructuredEmails = Array.isArray(parsedFiles) && parsedFiles.some((f: any) => f?.type === 'gmail_emails' || f?.type === 'gmail_search_results')
                || /https:\/\/mail\.google\.com\/mail\//i.test(rawContent);

            let cleaned = withoutJson;
            if (hasStructuredEmails) {
                // Strategy: keep narrative paragraphs and totals; drop paragraphs that look like
                // per-email bullets or contain direct Gmail links (to avoid duplication with the list below)
                const paras = withoutJson.split(/\n\n+/);
                const keep: string[] = [];
                for (const p of paras) {
                    const pTrim = p.trim();
                    const hasGmailLink = /https:\/\/mail\.google\.com\/mail\//i.test(pTrim) || /\bOpen in Gmail\b/i.test(pTrim) || /\bView:\b/i.test(pTrim);
                    const looksLikeEmailBullet = /^[-•]/.test(pTrim) && (/(From:|To:|Ref:|Consumer:|Amount|PKR|USD|View:)/i.test(pTrim));
                    const isNumberedList = /^\d+\s*[\.)]/.test(pTrim);
                    if (hasGmailLink || looksLikeEmailBullet || isNumberedList) {
                        continue; // drop
                    }
                    keep.push(pTrim);
                }
                // Ensure we don't return empty; if everything was dropped, fall back to the first few lines
                cleaned = keep.join('\n\n').trim() || withoutJson.split('\n').slice(0, 6).join('\n');
            }

            return (
                <div className="mb-2 text-md text-foreground/90 prose prose-sm dark:prose-invert max-w-none">
                    <ReactMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins}>
                        {cleaned}
                    </ReactMarkdown>
                </div>
            );
        } catch {
            return null;
        }
    };

    // Gmail emails/search display with inline actions
    const GmailEmailsDisplay = () => {
        // Find gmail emails or search results payload
        const gmailEntry = Array.isArray(parsedFiles)
            ? parsedFiles.find((f: any) => f?.type === 'gmail_emails' || f?.type === 'gmail_search_results')
            : null;
        const initialEmails: any[] = gmailEntry?.emails || [];
        const [emails, setEmails] = useState<any[]>(initialEmails);
        const [replyForId, setReplyForId] = useState<string | null>(null);
        const [replyBody, setReplyBody] = useState<string>("");
        const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});

        // Sync local state when payload changes
        useEffect(() => {
            setEmails(initialEmails);
            // initialEmails is derived from gmailEntry above; including
            // it in deps would re-fire on every parent render with the
            // same data (array identity changes per render).
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [gmailEntry, gmailEntry?.emails?.length]);

        if (!gmailEntry) return null;

        const extractEmailsJsonBlock = (text: string) => {
            const m = text.match(/<EMAILS_JSON>([\s\S]*?)<\/EMAILS_JSON>/);
            if (!m) return { jsonText: null as string | null, start: -1, end: -1 };
            return { jsonText: m[1], start: m.index ?? -1, end: (m.index ?? 0) + m[0].length };
        };

        const { jsonText } = extractEmailsJsonBlock(typeof message.content === 'string' ? message.content : '');

        const updateLabelIds = (labelIds: any, label: string, present: boolean) => {
            const base: string[] = Array.isArray(labelIds) ? labelIds : [];
            if (present) {
                return base.includes(label) ? base : [...base, label];
            }
            return base.filter((l) => l !== label);
        };

        const title = gmailEntry.type === 'gmail_search_results' && gmailEntry.query
            ? `Search: ${gmailEntry.query}`
            : (gmailEntry.filters?.unreadOnly ? 'Unread emails' : (gmailEntry.filters?.readOnly ? 'Read emails' : 'Latest emails'));

        const toggleRead = async (em: any) => {
            const id = em.id || em.messageId;
            if (!id) return;
            try {
                setBusyMap((m) => ({ ...m, [id]: true }));
                // markGmailEmail(messageId, read: boolean)
                await apiClient.markGmailEmail(id, em.isUnread ? true : false);
                setEmails((prev) => prev.map((e) => e.id === id ? { ...e, isUnread: !em.isUnread } : e));
                toast.success(em.isUnread ? 'Marked as read' : 'Marked as unread');
            } catch (e) {
                console.error(e);
                toast.error('Failed to update read state');
            } finally {
                setBusyMap((m) => ({ ...m, [id]: false }));
            }
        };

        const toggleStar = async (em: any) => {
            const id = em.id || em.messageId;
            if (!id) return;
            const isStarred = !!(em.isStarred ?? (em.labelIds?.includes?.('STARRED')));
            try {
                setBusyMap((m) => ({ ...m, [id]: true }));
                await apiClient.starGmailEmail(id, !isStarred);
                setEmails((prev) => prev.map((e) => e.id === id ? { ...e, isStarred: !isStarred, labelIds: updateLabelIds(e.labelIds, 'STARRED', !isStarred) } : e));
                toast.success(!isStarred ? 'Starred' : 'Unstarred');
            } catch (e) {
                console.error(e);
                toast.error('Failed to update star');
            } finally {
                setBusyMap((m) => ({ ...m, [id]: false }));
            }
        };

        const toggleArchive = async (em: any) => {
            const id = em.id || em.messageId;
            if (!id) return;
            const inInbox = !!(em.labelIds?.includes?.('INBOX'));
            try {
                setBusyMap((m) => ({ ...m, [id]: true }));
                // archive = true removes INBOX
                await apiClient.archiveGmailEmail(id, inInbox);
                setEmails((prev) => prev.map((e) => e.id === id ? { ...e, labelIds: updateLabelIds(e.labelIds, 'INBOX', !inInbox) } : e));
                toast.success(inInbox ? 'Archived' : 'Moved to inbox');
            } catch (e) {
                console.error(e);
                toast.error('Failed to update archive state');
            } finally {
                setBusyMap((m) => ({ ...m, [id]: false }));
            }
        };

        const deleteEmail = async (em: any) => {
            const id = em.id || em.messageId;
            if (!id) return;
            try {
                setBusyMap((m) => ({ ...m, [id]: true }));
                await apiClient.deleteGmailEmail(id);
                setEmails((prev) => prev.filter((e) => (e.id || e.messageId) !== id));
                toast.success('Deleted');
            } catch (e) {
                console.error(e);
                toast.error('Failed to delete');
            } finally {
                setBusyMap((m) => ({ ...m, [id]: false }));
            }
        };

        const openReply = (em: any) => {
            setReplyForId(em.id || em.messageId);
            setReplyBody("");
        };

        const sendReply = async () => {
            const id = replyForId;
            if (!id) return;
            const em = emails.find((e) => (e.id || e.messageId) === id);
            if (!em) return;
            try {
                setBusyMap((m) => ({ ...m, [id]: true }));
                await apiClient.replyGmail({ threadId: em.threadId, messageId: id, body: replyBody });
                toast.success('Reply sent');
                setReplyForId(null);
                setReplyBody("");
            } catch (e) {
                console.error(e);
                toast.error('Failed to send reply');
            } finally {
                setBusyMap((m) => ({ ...m, [id]: false }));
            }
        };

        // Detect a Gmail compose link in assistant content
        const rawContent: string = typeof message.content === 'string' ? message.content : '';
        const composeMatch = rawContent.match(/https:\/\/mail\.google\.com\/mail\/?[^\s)]+view=cm[^\s)]+/i);
        const composeUrl = composeMatch ? composeMatch[0] : null;

        return (
            <div className="mt-3 p-4 rounded-lg border border-border/40 bg-muted/10">
                <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2 text-sm font-medium">
                        <Mail className="h-4 w-4" />
                        <span>Gmail • {title} ({emails.length})</span>
                    </div>
                    {/* {composeUrl && (
                        <a
                            href={composeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs px-2 py-1 rounded-md bg-primary text-primary-foreground hover:opacity-90"
                        >
                            Compose in Gmail
                        </a>
                    )} */}
                </div>

                <div className="space-y-3">
                    {emails.map((em, idx) => {
                        const dt = em.date ? new Date(em.date) : null;
                        const dateStr = dt ? `${dt.toLocaleDateString()} ${dt.toLocaleTimeString()}` : '';
                        const threadLink = em.threadId ? `https://mail.google.com/mail/u/0/#inbox/${em.threadId}` : em.link;
                        const preview = em.body?.trim()?.slice(0, 220) || em.snippet || '';
                        const id = em.id || em.messageId;
                        const busy = !!busyMap[id];
                        const isUnread = (typeof em.isUnread === 'boolean')
                            ? em.isUnread
                            : (Array.isArray(em.labelIds) ? em.labelIds.includes('UNREAD') : false);
                        const isStarred = (typeof em.isStarred === 'boolean') ? em.isStarred : (Array.isArray(em.labelIds) ? em.labelIds.includes('STARRED') : false);
                        const inInbox = Array.isArray(em.labelIds) ? em.labelIds.includes('INBOX') : true;
                        const senderInitial = (em.from || '?').trim().charAt(0).toUpperCase();
                        return (
                            <div key={`${id}-${idx}`} className="p-3 rounded-md border border-border/30 bg-background/40">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                            <Avatar className="h-6 w-6">
                                                <AvatarFallback className="text-[10px]">{senderInitial || 'S'}</AvatarFallback>
                                            </Avatar>
                                            <div className="font-semibold text-sm line-clamp-1">{em.subject || '(No subject)'}</div>
                                            {isUnread && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">Unread</span>}
                                            {isStarred && <span className="text-xs px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-200">Starred</span>}
                                        </div>
                                        <div className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{em.from || 'Unknown sender'} • {dateStr}</div>
                                        {preview && <div className="text-sm mt-1 text-foreground/80 line-clamp-2">{preview}</div>}
                                        <div className="mt-2 flex items-center gap-3 flex-wrap">
                                            {threadLink && (
                                                <a
                                                    className="text-xs underline text-primary hover:opacity-80"
                                                    href={threadLink}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    onClick={(e) => {
                                                        e.preventDefault();
                                                        const isMobile = /Mobi|Android/i.test(navigator.userAgent);
                                                        if (isMobile) {
                                                            window.location.href = `mailto:?body=${encodeURIComponent(threadLink)}`;
                                                        } else {
                                                            window.open(threadLink, '_blank');
                                                        }
                                                    }}
                                                >
                                                    Open in Gmail
                                                </a>
                                            )}
                                            <button
                                                disabled={busy}
                                                onClick={() => toggleRead({ ...em, isUnread })}
                                                className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                                            >
                                                {isUnread ? 'Mark as read' : 'Mark as unread'}
                                            </button>
                                            {/* <button
                                                disabled={busy}
                                                onClick={() => toggleStar({ ...em, isStarred })}
                                                className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                                            >
                                                {isStarred ? 'Unstar' : 'Star'}
                                            </button>
                                            <button
                                                disabled={busy}
                                                onClick={() => toggleArchive({ ...em })}
                                                className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                                            >
                                                {inInbox ? 'Archive' : 'Move to inbox'}
                                            </button>
                                            <button
                                                disabled={busy}
                                                onClick={() => deleteEmail({ ...em })}
                                                className="text-xs text-red-500 hover:text-red-600 disabled:opacity-50"
                                            >
                                                Delete
                                            </button> */}
                                            {/* <button
                                                disabled={busy}
                                                onClick={() => openReply(em)}
                                                className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                                            >
                                                Reply
                                            </button> */}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>

                <Dialog open={!!replyForId} onOpenChange={(isOpen) => { if (!isOpen) setReplyForId(null) }}>
                    <DialogContent className="max-w-lg">
                        <DialogHeader>
                            <DialogTitle>Reply to email</DialogTitle>
                        </DialogHeader>
                        <Textarea
                            value={replyBody}
                            onChange={(e) => setReplyBody(e.target.value)}
                            placeholder="Write your reply..."
                            className="min-h-[120px]"
                        />
                        <DialogFooter>
                            <DialogClose asChild>
                                <Button variant="outline">Cancelar</Button>
                            </DialogClose>
                            <Button onClick={sendReply} disabled={!replyBody.trim()}>Enviar respuesta</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        );
    }
    // File display logic - optimized for images
    const FileDisplay = () => {
        if (picture) {
            return <ImageGenerationEffect aspectRatio={picture.aspectRatio} label={picture.label} formats={picture.formats} count={picture.imageCount} sourceUrl={picture.sourceUrl} />;
        }

        if (message.role === 'ASSISTANT' && (message.content === '[GENERATING_PPT]' || message.content === '[GENERATING_VECTOR_PPT]')) {
            return (
                <div className="mt-3 p-3 rounded-lg border border-border/20 bg-muted/20">
                    <div className="flex items-center gap-2 text-sm">
                        <ThinkingStatusLoader state="generando-ppt" compact label="Generando presentación…" />
                    </div>
                    <div className="mt-2 text-xs text-muted-foreground">
                        Your presentation is being created. This may take a moment.
                    </div>
                </div>
            );
        }

        if (message.role === "ASSISTANT" && message.content === "[PROCESSING_GMAIL]") {
            return <ProcessingGmailCard />;
        }

        if (message.role === "ASSISTANT" && message.content === "[PROCESSING_CALENDAR_ACTION]") {
            return <ProcessingGoogleServicesCard action="calendar" />;
        }

        if (message.role === "ASSISTANT" && message.content === "[PROCESSING_DRIVE_ACTION]") {
            return <ProcessingGoogleServicesCard action="drive" />;
        }


        const documentCards = (
                Array.isArray(parsedFiles) && parsedFiles.length > 0 && message.role === "ASSISTANT" &&
                    parsedFiles.some(f => f.type === 'document' && !(f.name && f.name.match(/Thesis_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.docx/))) && (
                    <div className="mt-3 space-y-3">
                        {parsedFiles
                            .filter((file: any) => {
                                // Filter out thesis files - they're handled by ThesisDisplay
                                if (file.type === 'document' && file.name && file.name.match(/Thesis_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.docx/)) {
                                    return false;
                                }
                                return file.type === 'document';
                            })
                            .map((file: any, index: number) => {
                                const fileName = String(file.name || file.filename || 'documento');
                                const fileNameLower = fileName.toLowerCase();
                                const extension = fileNameLower.split('.').pop() || '';
                                const isPowerPoint = extension === 'pptx' || extension === 'ppt' || file.format === 'pptx';
                                const rawDownloadUrl = String(file.dataUrl || file.downloadUrl || file.url || '');
                                const resolvedDownloadUrl = rawDownloadUrl ? backendUrl(rawDownloadUrl) : '';
                                const fallbackPresentationPreview = isPowerPoint
                                    ? `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(fileName)}</title><style>body{margin:0;background:linear-gradient(135deg,#fff7ed,#f8fafc);font-family:Aptos,Inter,system-ui,sans-serif;color:#111827}.wrap{max-width:980px;margin:auto;padding:32px}.card{border:1px solid #e5e7eb;background:white;border-radius:24px;padding:28px;box-shadow:0 20px 60px rgba(15,23,42,.1)}.eyebrow{color:#ea580c;font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:800}h1{font-size:42px;line-height:1;margin:10px 0}.muted{color:#6b7280;line-height:1.6}.content{white-space:pre-wrap;margin-top:20px;border-top:1px solid #e5e7eb;padding-top:18px}</style></head><body><main class="wrap"><section class="card"><span class="eyebrow">siraGPT Rendering Agent</span><h1>${escapeHtml(fileName)}</h1><p class="muted">Preview reconstruido para abrir el panel dividido. Las nuevas presentaciones se renderizan desde código con preview HTML estructurado y descarga PPTX nativa.</p><div class="content">${escapeHtml(String(message.content || '').slice(0, 1800))}</div></section></main></body></html>`
                                    : null;
                                const htmlPreview = typeof file.htmlPreview === 'string' && file.htmlPreview.length > 0
                                    ? file.htmlPreview
                                    : fallbackPresentationPreview;
                                const previewUrl = htmlPreview
                                    ? `data:text/html;charset=utf-8,${encodeURIComponent(htmlPreview)}`
                                    : resolvedDownloadUrl;
                                // Every generated office document is previewable now that
                                // DocumentPreview renders xlsx/pptx/csv too (server-side
                                // soffice→PDF for agent artifacts, client fallback otherwise).
                                // The old allowlist left Excel/PowerPoint download-only.
                                const canPreviewFile = !!onDocumentPreview && !!previewUrl && (
                                    Boolean(htmlPreview) ||
                                    ['docx', 'doc', 'pdf', 'html', 'htm', 'xlsx', 'xls', 'pptx', 'ppt', 'csv', 'odt', 'ods', 'odp', 'rtf'].includes(extension)
                                );
                                const getFileIcon = () => {
                                    const officeKind = officeKindForName(fileNameLower) || (isPowerPoint ? 'powerpoint' : null);
                                    if (officeKind) {
                                        return <OfficeFileIcon kind={officeKind} size={40} className="h-10 w-10" title={officeKindLabel(officeKind)} />;
                                    }
                                    return <FileText className="h-10 w-10 text-primary" />;
                                };

                                const getFileTypeLabel = () => {
                                    if (fileNameLower.endsWith('.pdf')) return 'PDF';
                                    if (fileNameLower.endsWith('.docx') || fileNameLower.endsWith('.doc')) return 'Word';
                                    if (isPowerPoint) return 'PowerPoint';
                                    return sentDocumentKindLabel(fileName, file.mimeType);
                                };

                                const formatFileSize = (bytes: number) => {
                                    if (!bytes) return '';
                                    const kb = bytes / 1024;
                                    if (kb < 1024) return `${kb.toFixed(1)} KB`;
                                    return `${(kb / 1024).toFixed(1)} MB`;
                                };

                                return (
                                    <Card key={index} className="p-5 hover:shadow-lg transition-all duration-200 border-2 border-border/50 hover:border-primary/30 bg-gradient-to-br from-card to-card/50">
                                        <div className="flex items-start gap-4">
                                            <div className="flex-shrink-0 p-3 rounded-xl bg-primary/5">
                                                {getFileIcon()}
                                            </div>
                                            <div className="flex-1 min-w-0 space-y-3">
                                                <div>
                                                    <div className="flex items-center gap-2 mb-1">
                                                        <h4 className="font-semibold text-base truncate">{fileName}</h4>
                                                        <Badge variant="secondary" className="text-xs font-medium">
                                                            {getFileTypeLabel()}
                                                        </Badge>
                                                    </div>
                                                    {file.size && (
                                                        <p className="text-xs text-muted-foreground font-medium">
                                                            {formatFileSize(file.size)}
                                                        </p>
                                                    )}
                                                </div>

                                                <div className="flex flex-wrap gap-2">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={async () => {
                                                            try {
                                                                if (!resolvedDownloadUrl) throw new Error('Missing download URL');
                                                                await downloadUrlAsFile(resolvedDownloadUrl, fileName);
                                                                toast.success('Descarga iniciada');
                                                            } catch (error) {
                                                                notifyDownloadFailure(error, "No se pudo descargar");
                                                            }
                                                        }}
                                                        className="h-9 px-4 font-medium hover:bg-primary/10"
                                                    >
                                                        <Download className="h-4 w-4 mr-2" />
                                                        Descargar
                                                    </Button>

                                                    {canPreviewFile && (
                                                        <Button
                                                            variant="default"
                                                            size="sm"
                                                            onClick={() => onDocumentPreview && onDocumentPreview({
                                                                url: previewUrl,
                                                                downloadUrl: resolvedDownloadUrl || undefined,
                                                                filename: fileName,
                                                                fileId: file.id,
                                                                artifactId: file.artifactId,
                                                                // High-fidelity: for file-backed generated docs
                                                                // (esp. xlsx/pptx) render the real soffice→PDF
                                                                // instead of a client HTML table. The /render
                                                                // endpoint converts any office format and the
                                                                // viewer falls back to the client renderer on 4xx.
                                                                previewPdfUrl: file.id && !htmlPreview && extension !== 'html' && extension !== 'htm'
                                                                    ? `/api/files/${file.id}/render?target=pdf`
                                                                    : undefined,
                                                            })}
                                                            className="h-9 px-4 font-medium shadow-sm hover:shadow-md"
                                                        >
                                                            <Eye className="h-4 w-4 mr-2" />
                                                            Previsualizar
                                                        </Button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>
                                );
                            })
                        }
                    </div>
                )
        );
        // Image gallery - ASSISTANT-only. USER messages render their image
        // attachments via the dedicated block below (which already handles
        // file.path -> backend URL).
        const pictures = (
                ((message.role === "ASSISTANT" && Array.isArray(parsedFiles) && parsedFiles.length > 0 && parsedFiles.some(isRenderableImageAttachment)) ||
                    (message.role === "ASSISTANT" && visibleMessageContent.startsWith('http') &&
                        (visibleMessageContent.includes('oaidalleapiprodscus') || visibleMessageContent.includes('dalle') || visibleMessageContent.includes('/api/images/')))) && (
                        <div className="mt-4 flex flex-wrap items-start gap-3">
                            {Array.isArray(parsedFiles) && parsedFiles.filter(isRenderableImageAttachment).map((file: any, index: number) => {
                                const src = resolveImageAttachmentUrl(file, process.env.NEXT_PUBLIC_IMAGE_URL);

                                const handleDownloadImage = async () => {
                                    try {
                                        const response = await authenticatedFetch(src, { credentials: 'include' });
                                        if (!response.ok) throw new Error('download failed');
                                        const { downloadBlob } = await import('@/lib/utils');
                                        downloadBlob(await response.blob(), file.name || `imagen-${index + 1}.png`);
                                        toast.success('Descarga iniciada');
                                    } catch (error) {
                                        toast.error('No se pudo descargar la imagen');
                                    }
                                };

                                const sized = file.width > 0 && file.height > 0;
                                return (
                                    <figure key={index} className={sized ? IMAGE_FRAME_WIDTH : "max-w-full"} style={sized ? imageFrame(file, file.width) : undefined}>
                                    <div className="relative group/img">
                                        {imageLoading[`file-${index}`] && (
                                            <div className="absolute inset-0 flex items-center justify-center bg-gray-100 dark:bg-gray-800 rounded-lg">
                                                <ThinkingStatusLoader state="generando-imagen" hideLabel compact density="glyph" announce={false} />
                                            </div>
                                        )}
                                        {imageError[`file-${index}`] ? (
                                            <div className="bg-gray-100 dark:bg-gray-800 rounded-lg p-4 text-center">
                                                <p className="text-sm text-gray-500">No se pudo cargar la imagen</p>
                                            </div>
                                        ) : (
                                            <>
                                                <GeneratedImageCard
                                                    file={file}
                                                    src={src}
                                                    index={index}
                                                    chatId={message.chatId}
                                                    messageId={message.id}
                                                    onOpen={(url) => openImage(url, file)}
                                                    onDownload={handleDownloadImage}
                                                    onError={() => {
                                                        const imgKey = `file-${index}`;
                                                        setImageLoading(prev => ({ ...prev, [imgKey]: false }));
                                                        setImageError(prev => ({ ...prev, [imgKey]: true }));
                                                    }}
                                                />

                                                {/* Download button: hover/focus reveal on pointer devices, always visible on touch */}
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        handleDownloadImage();
                                                    }}
                                                    className="absolute bottom-3 right-3 z-20 h-9 w-9 rounded-full bg-white/90 dark:bg-zinc-800/90 text-gray-800 dark:text-zinc-200 shadow-lg flex items-center justify-center opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/img:opacity-100 focus-visible:opacity-100 transition-all duration-300 [@media(hover:hover)]:translate-x-2 [@media(hover:hover)]:group-hover/img:translate-x-0 focus-visible:translate-x-0 hover:bg-white dark:hover:bg-zinc-700 hover:scale-105"
                                                    aria-label="Descargar imagen"
                                                    title="Descargar imagen"
                                                >
                                                    <Download className="h-4 w-4" />
                                                </button>
                                            </>
                                        )}
                                    </div>
                                    {file.formatLabel && <figcaption className="mt-1.5 truncate px-0.5 text-xs text-muted-foreground">{file.formatLabel}</figcaption>}
                                    </figure>
                                );
                            })}
                            {/* Handle direct image URLs in content - don't show base64 or long URLs */}
                            {message.role === "ASSISTANT" && visibleMessageContent.startsWith('http') &&
                                (visibleMessageContent.includes('oaidalleapiprodscus') || visibleMessageContent.includes('dalle') || visibleMessageContent.includes('/api/images/')) && (
                                    <div className="relative inline-block group">
                                        {imageLoading['content-image'] && (
                                            <div className="absolute inset-0 flex items-center justify-center bg-gray-100 dark:bg-gray-800 rounded-lg">
                                                <ThinkingStatusLoader state="generando-imagen" hideLabel compact density="glyph" announce={false} />
                                            </div>
                                        )}
                                        {imageError['content-image'] ? (
                                            <div className="bg-gray-100 dark:bg-gray-800 rounded-lg p-4 text-center">
                                                <p className="text-sm text-gray-500">No se pudo cargar la imagen</p>
                                            </div>
                                        ) : (
                                            <NextImage unoptimized width={1024} height={1024}
                                                src={visibleMessageContent}
                                                alt="Generated image"
                                                className="w-auto max-w-full h-auto rounded-lg max-h-[250px] sm:max-h-[400px] object-contain cursor-pointer hover:opacity-90 transition-opacity"
                                                loading="lazy"
                                                onClick={() => setSelectedImage(visibleMessageContent)}
                                                onError={() => {
                                                    setImageLoading(prev => ({ ...prev, 'content-image': false }));
                                                    setImageError(prev => ({ ...prev, 'content-image': true }));
                                                }}
                                            />
                                        )}
                                    </div>
                                )}
                        </div>
                    )
        );

        return (
            <>
                {/* The PDF of a picture comes after the picture. */}
                {Array.isArray(parsedFiles) && parsedFiles[0] && isRenderableImageAttachment(parsedFiles[0])
                    ? <>{pictures}{documentCards}</>
                    : <>{documentCards}{pictures}</>}
                {/*
                  * USER-side attachment rendering.
                  *   Images  → rendered inline here (they are visual content,
                  *             not a clickable chip).
                  *   Non-images (docs, spreadsheets, PDFs, etc.) → rendered
                  *             by <MessageDocChips /> below (clickable chip
                  *             that opens UnifiedDocumentViewer).
                  *
                  * Previously this block ALSO rendered a non-image chip
                  * with a Word/PDF/Excel icon, which visually duplicated
                  * the MessageDocChips output — every uploaded .docx
                  * appeared twice in the user bubble. Removed.
                  */}
                {Array.isArray(parsedFiles) && parsedFiles.length > 0 && message.role === "USER" && (
                    <div className="msg-user-attachments">
                        {parsedFiles
                            .filter(isRenderableImageAttachment)
                            .map((file: any, index: number) => (
                                <UserChatImage
                                    key={`img-${index}`}
                                    file={file}
                                    chatId={message.chatId}
                                    messageId={message.id}
                                    // Same path as generated images: the chat host opens
                                    // a plain lightbox (or the editor when the image tool
                                    // is active) instead of this component's fallback.
                                    onOpen={(url) => openImage(url, file)}
                                />
                            ))}
                    </div>
                )}

            </>
        )
    };


    // «hace 1 min» under the user bubble, like claude.ai; null hides the label.
    const userRelativeTime = message.role === 'USER'
        ? formatRelativeTimeEs((message as any).timestamp || (message as any).createdAt || null)
        : null;

    return (
        <article
            className={cn("flex", message.role === "USER" ? "msg--user" : "msg--assistant")}
            data-message-id={message.id}
            tabIndex={-1}
            aria-label={message.role === 'USER' ? tMessageActions("userMessage") : tMessageActions("assistantResponse")}
        >
            {/* {message.role === "ASSISTANT" && (
                <Avatar className="h-8 w-8 flex-shrink-0">
                    <AvatarFallback className="bg-primary text-primary-foreground text-xs">AI</AvatarFallback>
                </Avatar>
            )} */}

            <div className={`group flex w-full min-w-0 flex-col ${message.role === 'USER' ? 'items-end' : 'items-start'}`}>
                {message.role === 'USER' && (
                    <div className="msg-user-stack">
                        {/* Called as plain render helpers, not <X />: these are
                            defined inside MessageComponent, so as elements they
                            got a new type every render and remounted (images,
                            video player, connection cards re-fetching). They
                            use no hooks, so a direct call is safe. */}
                        {hasRenderableUserFiles && FileDisplay()}
                        {/* Document chips — clickable, open the same
                            UnifiedDocumentViewer as the composer. Filters
                            out images (FileDisplay renders them inline). */}
                        <MessageDocChips
                            parsedFiles={parsedFiles}
                            onAttachmentPreview={onAttachmentPreview}
                        />

                        {hasContent && (
                            // User bubble: max-content + min 44px. Never
                            // w-min / width:auto / break-all — that stacks
                            // "hola" as h/o/l/a. Long lines wrap at words.
                            <Card
                                data-testid="user-message"
                                className={cn(
                                "chat-user-bubble relative rounded-[18px] rounded-br-[8px]",
                                "px-[14px] py-2.5",
                                "bg-[#EDF2FD] text-foreground dark:bg-[hsl(var(--surface-elevated))] dark:text-foreground",
                                "border border-transparent shadow-none",
                                "text-[15px] leading-[1.45] tracking-[-0.005em]",
                                "transition-colors duration-base ease-smooth",
                                isEditing && "!w-full !max-w-full",
                            )}>
                                {isEditing ? (
                                    <div className="space-y-2 w-full min-w-0 sm:min-w-[300px] md:min-w-[500px]">
                                        <Textarea
                                            ref={revisionInput}
                                            aria-label={tMessageActions("reviseMessage")}
                                            onKeyDown={event => {
                                                if (event.key !== "Escape" || event.nativeEvent.isComposing) return
                                                event.preventDefault()
                                                event.stopPropagation()
                                                closeRevision()
                                            }}
                                            aria-describedby={"revision-" + message.id}
                                            value={editedContent}
                                            onChange={(e) => setEditedContent(e.target.value)}
                                            className="min-h-[80px]"
                                        />
                                        <p className="break-words text-xs leading-relaxed text-muted-foreground" id={"revision-" + message.id} aria-live="polite">
                                            {editNotice}
                                        </p>
                                        <div className="flex gap-2 justify-end">
                                            <Button size="sm" variant="ghost" onClick={closeRevision}>{tCommon("cancel")}</Button>
                                            <Button
                                                size="sm"
                                                onClick={handleEditSave}
                                                disabled={!editedContent.trim() || editedContent.trim() === message.content}
                                                className="liquid-send-btn"
                                            >
                                                <Sparkles size={13} strokeWidth={2} className="opacity-90" />
                                                {revision?.kind === "attached" ? tMessageActions("reviseFile")
                                                    : revision?.kind === "draft" ? tMessageActions("revisionDraft")
                                                    : revision?.kind === "create" ? tMessageActions("reviseRequest") : "Enviar"}
                                            </Button>
                                        </div>
                                    </div>
                                ) : (
                                    quoteTurn === "reader.quotes" ? <ReaderQuestionMessage content={message.content} /> :
                                    quoteTurn ? <div className="chat-user-bubble-inner" data-testid="quote-message">
                                        <p>{quote?.question ?? message.content}</p>
                                        {quote && <details className="mt-2 max-w-full text-[13px] leading-relaxed">
                                            <summary className="cursor-pointer select-none break-all text-muted-foreground" title={tQuote("reselect")}>
                                                <bdi dir="ltr" className="font-mono">{quote.location}</bdi> · {tQuote("readOnly")}
                                            </summary>
                                            <p className="mt-2 text-muted-foreground">{quote.instruction}</p>
                                            <p className="mt-1">{quote.origin} <bdi dir="ltr" className="font-mono">{quote.location}</bdi></p>
                                            <pre dir="ltr" tabIndex={0} className="mt-1 max-h-72 max-w-full overflow-auto whitespace-pre-wrap rounded-lg bg-black/5 p-3 text-left font-mono [overflow-wrap:anywhere] dark:bg-white/5"><code>{quote.text}</code></pre>
                                        </details>}
                                    </div> : <p className="chat-user-bubble-inner"><RichUserText text={formatAgentTaskUserContent(message.content)} /></p>
                                )}
                            </Card>
                        )}
                        {hasContent && !isEditing && (
                            // Devices without hover (phones, tablets) always
                            // show the row; pointer devices keep the hover
                            // reveal, and keyboard focus reveals it too.
                            <div className="msg-user-actions mt-1.5 flex items-center gap-0.5 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                {/* claude.ai: a quiet relative time leads the row. */}
                                {userRelativeTime ? (
                                    <span className="mr-1 select-none text-[11px] tabular-nums text-muted-foreground/60">
                                        {userRelativeTime}
                                    </span>
                                ) : null}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                    aria-label={isCopied ? tMessageActions("copied") : tMessageActions("copy")}
                                    onClick={() => {
                                        copyMarkdownToWordClipboard(formatAgentTaskUserContent(message.content))
                                            .then(() => {
                                                setIsCopied(true);
                                                setTimeout(() => setIsCopied(false), 2000);
                                                toast.success("Copiado con formato para Word");
                                            })
                                            .catch((err) => {
                                                toast.error(`No se pudo copiar: ${err?.message || "error desconocido"}`)
                                            })
                                    }}
                                    title={isCopied ? tMessageActions("copied") : tMessageActions("copy")}
                                >
                                    {isCopied
                                        ? <Check size={14} strokeWidth={2.5} className="text-emerald-500 animate-in zoom-in-50 duration-200" />
                                        : <Copy size={14} />}
                                </Button>
                                {!readonlyQueued && !quoteTurn && (
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                    ref={editTrigger}
                                    aria-label={tCommon("edit")}
                                    onClick={() => {
                                        // Seed the draft on entry instead of syncing it on
                                        // every content change (that doubled each streaming frame).
                                        setEditedContent(message.content);
                                        setIsEditing(true);
                                    }}
                                    title={tCommon("edit")}
                                >
                                    <Pencil size={14} />
                                </Button>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {message.role === 'ASSISTANT' && (
                    <div className="chat-assistant-message w-full max-w-full md:max-w-3xl">
                        {hasAgentTrace ? (
                            // AgentTrace = ThinkingTrace evolved: same shimmer
                            // header + reasoning markdown, plus the typed
                            // tool-call timeline and inline permission card.
                            <AgentTrace
                                messageId={message.id}
                                chatId={message.chatId}
                                reasoning={reasoningView.reasoning}
                                reasoningStreaming={reasoningView.reasoningStreaming}
                                reasoningDurationMs={reasoningView.reasoningDurationMs}
                                steps={agentTraceView.steps}
                                run={agentTraceView.run}
                                permission={agentTraceView.permission}
                                liveStage={agentLiveStage}
                            />
                        ) : (!message.error || message.turnReview) && hasRunnerTrace && !isThinking ? (
                            // AgentRunner turn: every tool call is one row on the
                            // rail (phrase, icon, thumbnail, what ran / came back).
                            <ActivityRail
                                steps={railActivity}
                                live={activityLive}
                                durationMs={activityLive ? null : activityDuration}
                                startedAt={documentEditMeta?.startedAt ?? null}
                                budgetMs={documentEditMeta?.budgetMs ?? null}
                                stopping={Boolean(documentEditMeta?.stopping)}
                                recovered={Boolean(documentEditMeta?.recovered)}
                                creates={Boolean(documentEditMeta?.creates)}
                                omittedCount={activityOmittedCount}
                                samplesMs={documentEditMeta?.samplesMs}
                            />
                        ) : !message.error && (reasoningView.reasoning || reasoningView.reasoningStreaming || (hasActivityTrace && !isThinking)) ? (
                            <ThinkingTrace
                                reasoning={reasoningView.reasoning}
                                streaming={reasoningView.reasoningStreaming}
                                durationMs={activityDuration}
                                toolCalls={reasoningView.reasoningToolCalls}
                                activity={activityLog}
                                answer={{ streaming: Boolean(isStreaming), text: message.content || "" }}
                            />
                        ) : null}
                        {cloudProgress && !isStreaming && !message.error ? (
                            <div role="status" aria-live="polite" className="flex items-center gap-2 py-2 text-sm text-muted-foreground" data-cloud-task-status>
                                <ThinkingStatusLoader state="cargando-general" hideLabel density="glyph" announce={false} silent as="span" />
                                <span>{cloudProgress.label}</span>
                            </div>
                        ) : null}
                        {requestBriefView && !isThinking && !message.error ? (
                            <RequestBriefLine brief={requestBriefView} live={Boolean(isStreaming)} />
                        ) : null}
                        {message.error ? (
                            <>
                                {message.turnReview && displayedContent.trim() && (
                                    <div className="mb-3 whitespace-pre-wrap text-pretty [overflow-wrap:anywhere]">{displayedContent}</div>
                                )}
                                <ErrorMessage onRegenerate={onRegenerate} />
                            </>
                        ) : isThinking && !hasAgentTrace && hasRunnerTrace ? (
                            <ActivityRail
                                steps={railActivity}
                                live
                                durationMs={null}
                                startedAt={documentEditMeta?.startedAt ?? null}
                                budgetMs={documentEditMeta?.budgetMs ?? null}
                                stopping={Boolean(documentEditMeta?.stopping)}
                                recovered={Boolean(documentEditMeta?.recovered)}
                                creates={Boolean(documentEditMeta?.creates)}
                                omittedCount={activityOmittedCount}
                                samplesMs={documentEditMeta?.samplesMs}
                            />
                        ) : isThinking && !hasAgentTrace ? (
                            <ThinkingPlaceholder
                                stage={(message as any).progressStage || null}
                                pct={(message as any).progressPct ?? null}
                                steps={(Array.isArray((message as any).agentSteps) && (message as any).agentSteps.length > 0 ? (message as any).agentSteps : null)
                                    || (activityLog.length > 0 ? activityToPlaceholderSteps(activityLog) : null)
                                    || (message as any).reasoningToolCalls
                                    || []}
                                tokens={(message as any).generationUsage || null}
                                live={Boolean(isStreaming)}
                            />
                        ) : (
                            <>
                                {quoteTurn ? (
                                    <ExcerptAnswer content={displayedContent} reading={quoteTurn === "reader.quotes"}
                                        prompt={readingPrompt} complete={!isStreaming && !stopped} />
                                ) : hasGmailEntry ? (
                                    <>
                                        <GmailSummary message={message} />
                                        <GmailEmailsDisplay />
                                    </>
                                ) : (
                                    // For diagram (figma) responses, only show the diagram block, no text
                                    // For thesis responses, only show the thesis display, no text
                                    !hasFigmaDiagram && !thesisData && (() => {
                                        // If the content carries an artifact block, render the
                                        // "before" prose, then the interactive viewer, then the
                                        // "after" prose. Otherwise fall back to plain text.
                                        // Image-only / video messages don't render markdown, nor does a
                                        // picture being drawn: its card is the new picture taking shape.
                                        if (picture || isImageOnlyMessage() || isVideoMessage) return null;
                                        const renderMarkdown = (content: string, slot = 0) => (
                                            <MessageMarkdown
                                                key={JSON.stringify([user?.id, message.chatId, message.id, slot])}
                                                content={content}
                                                fullContent={message.content}
                                                chatId={message.chatId}
                                                messageId={message.id}
                                                role={message.role}
                                                isStreaming={Boolean(isStreaming)}
                                                hasAgentTrace={hasAgentTrace}
                                                onDocumentPreview={onDocumentPreview}
                                                canPreview={canPreviewMessage}
                                                onPreview={stablePreview}
                                                onExpandTable={handleExpandTable}
                                            />
                                        );
                                        const parsed = extractArtifact(displayedContent || '');
                                        if (!parsed) return renderMarkdown(displayedContent);
                                        return (
                                            <>
                                                {parsed.before && renderMarkdown(parsed.before)}
                                                <InteractiveArtifact
                                                    html={parsed.artifact.html}
                                                    title={parsed.artifact.title}
                                                    description={parsed.artifact.description}
                                                />
                                                {parsed.after && renderMarkdown(parsed.after, 1)}
                                            </>
                                        );
                                    })()
                                )}
                                {stopped && <div data-testid="turn-stopped" role="status"
                                    className="my-2 flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
                                    <CircleStop aria-hidden className="size-4 shrink-0" />
                                    {tMessageActions(unconfirmedStop ? "stopUnconfirmed" : "turnStopped")}
                                </div>}
                                {!quoteTurn && <>
                                    {PPTDisplay()}
                                    {VideoDisplay()}
                                    {ThesisDisplay()}
                                    {FileDisplay()}
                                    <ChartDisplay files={Array.isArray(parsedFiles) ? parsedFiles : []} fullResponse={message.fullResponse} onImageClick={(url) => setSelectedImage(url)} />
                                    <FigmaDiagramDisplay files={Array.isArray(parsedFiles) ? parsedFiles : []} />
                                    <PlanArtifactDisplay files={Array.isArray(parsedFiles) ? parsedFiles : []} />
                                    <VizArtifactDisplay files={Array.isArray(parsedFiles) ? parsedFiles : []} />
                                    <DocArtifactDisplay
                                        chatId={message.chatId}
                                        files={Array.isArray(parsedFiles) ? parsedFiles : []}
                                        onDocumentPreview={onDocumentPreview}
                                    />
                                    <InteractiveArtifactDisplay files={Array.isArray(parsedFiles) ? parsedFiles : []} />
                                    {GmailConnectionDisplay()}
                                    {GoogleServicesConnectionDisplay()}
                                    {SpotifyConnectionDisplay()}
                                    {/* Computer Use Extracted Data Display */}
                                    {getComputerUseData() && (
                                        <ExtractedDataDownload
                                            extractedData={getComputerUseData()}
                                            finalUrl={getComputerUseData()?.url}
                                        />
                                    )}
                                    {SpotifyResultsDisplay()}
                                    {ComputerUseReasoningDisplay()}
                                </>}
                                {children}
                            </>
                        )}


                        {/* Premium message action rail — every button is
                            a real, instrumented action. Visibility is
                            contextual (Copy hides on empty; Speak hides
                            on pure-code; everything hides during
                            streaming-only state). See MessageActionRail
                            for telemetry contract. */}
                        {!isVideoMessage && (
                            <div className="msg-actions-row flex flex-wrap items-center gap-2">
                                <MessageActionRail
                                    messageId={message.id}
                                    chatId={message.chatId}
                                    model={resolveReplyBadgeLabel(message) || undefined}
                                    content={emptyStop ? "" : stripNonCopyableArtifactBlocks(extractRenderableAgentTaskContent(message.content || ""))}
                                    hasError={!!message.error}
                                    regenerationAttempt={regenerationAttempt}
                                    isStreaming={isStreaming || Boolean(picture)}
                                    createdAt={message.createdAt}
                                    feedback={feedbackSent}
                                    isSpeaking={isSpeaking}
                                    isLoadingAudio={isLoadingAudio}
                                    onCopy={handleGlobalCopy}
                                    onSpeak={handleSpeak}
                                    onFeedback={async (kind) => { await handleFeedback(kind) }}
                                    canRegenerate={!documentReply && !quoteTurn && !message.error}
                                    reviewDocument={documentReply && reviewPromptId && onReviewPrompt ? {
                                        label: tMessageActions("reviewDocument"),
                                        open: () => onReviewPrompt(reviewPromptId),
                                    } : undefined}
                                    onRegenerate={() => onRegenerate(message.id)}
                                    onShare={handleShare}
                                    createDocument={!emptyStop && onCreateDocument && message.role === "ASSISTANT" && !isStreaming ? {
                                        label: tMessageActions("createDocument"),
                                        open: text => {
                                            const answer = answerSource(text, extractWebSources(message).sources)
                                            if (answer) onCreateDocument(answer)
                                            else toast.error(tMessageActions("noDocumentText"))
                                        },
                                    } : undefined}
                                    onBranch={onBranch ? () => onBranch(message.id) : undefined}
                                />
                                {message.role === 'ASSISTANT' && !isStreaming ? (() => {
                                    const { sources, activity } = extractWebSources(message)
                                    const { memory, memoryMeta } = extractMemory(message)
                                    return (sources.length > 0 || memory.length > 0 || activity?.readerCoverage) ? (
                                        <SourcesChip
                                            sources={sources}
                                            activity={activity}
                                            memory={memory}
                                            memoryMeta={memoryMeta}
                                            onOpenSources={onOpenSources
                                                ? (payload) => onOpenSources({ ...payload, memory, memoryMeta, messageId: message.id })
                                                : undefined}
                                        />
                                    ) : null
                                })() : null}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* {message.role === "USER" && !isImageOnlyMessage() && !isVideoMessage && (
                <Avatar className="h-8 w-8 flex-shrink-0">
                    <AvatarFallback className="bg-muted text-muted-foreground text-xs">
                        {user?.name?.[0]?.toUpperCase() || 'U'}
                    </AvatarFallback>
                </Avatar>
            )} */}

            <Dialog open={!!selectedFile} onOpenChange={(isOpen) => { if (!isOpen) setSelectedFile(null) }}>
                <DialogContent className="max-w-3xl h-[80vh] flex flex-col">
                    <DialogHeader>
                        <DialogTitle>{selectedFile?.originalName || 'File Content'}</DialogTitle>
                    </DialogHeader>
                    <div className="flex-grow overflow-y-auto p-1">
                        {isContentLoading ? (
                            <div className="flex items-center justify-center h-full">
                                <ThinkingStatusLoader state="cargando-general" hideLabel compact announce={false} />
                            </div>
                        ) : (
                            <pre className="text-sm whitespace-pre-wrap bg-muted p-4 rounded-md"><code>{fileContent}</code></pre>
                        )}
                    </div>
                    <DialogFooter>
                        <DialogClose asChild>
                            <Button variant="outline">Close</Button>
                        </DialogClose>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={!!selectedFile} onOpenChange={(isOpen) => { if (!isOpen) setSelectedFile(null) }}>
                <DialogContent className="max-w-3xl h-[80vh] flex flex-col">
                    <DialogHeader>
                        <DialogTitle>{selectedFile?.originalName || 'File Content'}</DialogTitle>
                    </DialogHeader>
                    <div className="flex-grow overflow-y-auto p-1">
                        {isContentLoading ? (
                            <div className="flex items-center justify-center h-full">
                                <ThinkingStatusLoader state="cargando-general" hideLabel compact announce={false} />
                            </div>
                        ) : (
                            <pre className="text-sm whitespace-pre-wrap bg-muted p-4 rounded-md"><code>{fileContent}</code></pre>
                        )}
                    </div>
                    <DialogFooter>
                        <DialogClose asChild>
                            <Button variant="outline">Close</Button>
                        </DialogClose>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {isTableExpanded && (
                <div className="fixed inset-0 bg-background z-50 p-4 flex flex-col">
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-lg font-bold">{tableTitle || 'Expanded Table View'}</h2>
                        <Button variant="outline" onClick={() => setIsTableExpanded(false)}>Close</Button>
                    </div>
                    <div className="flex-grow overflow-auto border rounded-md">
                        <div className="overflow-x-auto overflow-y-auto h-full">
                            <table className="w-full border-collapse border border-muted" style={{ minWidth: 'max-content' }}>
                                <thead className="sticky top-0 bg-background">
                                    <tr>
                                        {tableHeaders.map((header, index) => (
                                            <th key={index} className="border border-muted px-4 py-3 bg-muted/50 text-left font-medium text-sm whitespace-nowrap min-w-[120px]">{header}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {tableData.map((row, rowIndex) => (
                                        <tr key={rowIndex} className="hover:bg-muted/20">
                                            {row.map((cell, cellIndex) => (
                                                <td key={cellIndex} className="border border-muted px-4 py-3 text-sm whitespace-nowrap min-w-[120px]">{cell}</td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* Fallback for message surfaces outside the canonical chat host. */}
            {selectedImage && (
                <ImageWorkspace
                    assets={viewerImages.length ? viewerImages : [{ id: selectedImage, url: selectedImage, name: 'Imagen.png' }]}
                    initialAssetId={viewerImages.find(item => item.url === selectedImage)?.id || selectedImage}
                    // Outside the chat host there is no image tool: a picture
                    // opens as a plain lightbox, never with the edit toolbar.
                    viewOnly
                    onClose={() => setSelectedImage(null)}
                />
            )}
        </article>
    );
};
// agentMetadata is re-created by every post-turn chat merge (the merge
// spreads each row), so a reference check alone re-rendered every settled
// agent bubble (trace hydration, artifact extraction) after each turn. Compare
// by value when the references differ; the blob is small and this runs once
// per bubble per merge, not per frame.
const agentMetadataKey = (value: unknown): string => {
    if (value == null) return ""
    if (typeof value === "string") return value
    try { return JSON.stringify(value) } catch { return String(value) }
}

export const areMessagePropsEqual = (prev: any, next: any) => {
    if (prev.readingPrompt !== next.readingPrompt) return false
    if (prev.reviewPromptId !== next.reviewPromptId || prev.onReviewPrompt !== next.onReviewPrompt ||
        prev.onRevisionFocused !== next.onRevisionFocused) return false
    if (Boolean(prev.readonlyQueued) !== Boolean(next.readonlyQueued)) return false
    if (prev.cloudProgress?.label !== next.cloudProgress?.label) return false
    if (prev.cloudProgress?.stage !== next.cloudProgress?.stage) return false
    if (prev.cloudProgress?.percent !== next.cloudProgress?.percent) return false
    const a = prev.message
    const b = next.message
    if (prev.user?.id !== next.user?.id || a.chatId !== b.chatId || a.role !== b.role) return false
    if (prev.onCreateDocument !== next.onCreateDocument || prev.onOpenSources !== next.onOpenSources) return false
    // Same row object and same live flag: nothing below can differ. This is
    // the common case for every settled bubble on every stream flush.
    if (a === b && Boolean(prev.isStreaming) === Boolean(next.isStreaming)) return true
    if (a.id !== b.id) return false
    if (a.content !== b.content || a.error !== b.error || a.contextRetry !== b.contextRetry) return false
    // References can arrive after the last text delta. Keep the actions in
    // sync with what the person sees, also after reloading persisted links.
    if (a.sources !== b.sources || a.metadata !== b.metadata || a.searchActivity !== b.searchActivity ||
        a.memory !== b.memory || a.memoryMeta !== b.memoryMeta) return false
    // The live timeline changes while content is still empty: new stages,
    // a tool result settling its row, a thumbnail, the stream closing.
    if (Boolean(prev.isStreaming) !== Boolean(next.isStreaming)) return false
    if (a.progressStage !== b.progressStage) return false
    if (a.requestBrief !== b.requestBrief) return false
    if (activitySignature(a.activityLog) !== activitySignature(b.activityLog)) return false
    if (a.agentMetadata !== b.agentMetadata && agentMetadataKey(a.agentMetadata) !== agentMetadataKey(b.agentMetadata)) return false
    const docMetaKey = (m: any) => m ? `${m.startedAt ?? ""}|${m.budgetMs ?? ""}|${m.stopping ? 1 : 0}|${m.recovered ? 1 : 0}|${m.omitted ?? 0}|${m.code ?? ""}|${Array.isArray(m.samplesMs) ? m.samplesMs.length : 0}` : ""
    if (docMetaKey(a.documentEditMeta) !== docMetaKey(b.documentEditMeta)) return false
    // Live reasoning and the agent harness also stream while content is empty.
    if (a.reasoning !== b.reasoning || a.reasoningDurationMs !== b.reasoningDurationMs) return false
    if (Boolean(a.reasoningStreaming) !== Boolean(b.reasoningStreaming)) return false
    if (a.reasoningToolCalls !== b.reasoningToolCalls) {
        const left = Array.isArray(a.reasoningToolCalls) ? a.reasoningToolCalls : []
        const right = Array.isArray(b.reasoningToolCalls) ? b.reasoningToolCalls : []
        if (left.length !== right.length || left.some((call: any, i: number) =>
            call?.index !== right[i]?.index || call?.name !== right[i]?.name || call?.args !== right[i]?.args)) return false
    }
    const agentStepsKey = (steps: unknown) => Array.isArray(steps)
        ? steps.map((step: any) => `${step?.id}:${step?.status}:${step?.seq}`).join(",")
        : ""
    if (agentStepsKey(a.agentSteps) !== agentStepsKey(b.agentSteps)) return false
    if (a.agentRun?.status !== b.agentRun?.status) return false
    if (a.agentPermission?.permissionId !== b.agentPermission?.permissionId) return false

    const fileKey = (files: unknown) => {
        if (!files) return ""
        if (typeof files === "string") return files
        try {
            return JSON.stringify(files, (key, value) => {
                if (key === "file" || key === "originalFile" || key === "blob" || key === "nativeFile") return undefined
                return value
            })
        } catch {
            return Array.isArray(files) ? String(files.length) : "1"
        }
    }
    if (fileKey(a.files) !== fileKey(b.files)) return false

    // Ignore unrelated changes to the same user profile and stable callbacks
    return true
}

export default React.memo(MessageComponent, areMessagePropsEqual)
