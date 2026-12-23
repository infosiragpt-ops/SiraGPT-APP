"use client"

import { collectLatestVideoReferenceUrls } from "@/lib/chat/video-references"
import { deriveSmartChatTitle } from "@/lib/chat/smart-chat-title"
import { detectCodingIntent } from "@/lib/software-build-intent"
import { useChatGithubConnect } from "@/hooks/use-chat-github-connect"
import { GITHUB_CONNECTION_CANCEL_EVENT, GITHUB_RESUME_TEXT, isExplicitGithubConnectRequest } from "@/lib/chat/github-connect-handoff"
import type { OriginalSource, CopyAction } from "@/lib/documents/original"
import type { ReadingDraft } from "@/lib/documents/reader-report"
import type { AnswerSource } from "@/lib/chat/answer-source"
import { WorkspaceActions, WorkspaceMemory, WorkspaceModes, WorkspaceWelcome } from "@/components/chat/workspace-controls"
import { CodingControlBar } from "@/components/chat/coding-control-bar"
import { publishWorkspaceMode, WORKSPACE_MODE_REQUEST_EVENT } from "@/lib/chat/workspace-mode-sync"
import { useWorkspaceMode } from "@/lib/chat/use-workspace-mode"
import { useSourcesPanel } from "@/components/chat/use-sources-panel"
import { QuoteChip } from "@/components/agentes/coding-quote"
import { useReaderBrowserSession, useReviewedReadings } from "@/hooks/use-reviewed-readings"
import { sendReadingQuestion } from "@/lib/chat/send-reading-question"
import type { AskAboutReading } from "@/components/chat/reader-excerpts"
import { useCodingQuote } from "@/hooks/use-coding-quote"
import { useComposerUploads } from "@/hooks/use-composer-uploads"
import { UploadCopyConfirmation, type UploadCopyChoice } from "@/components/chat/upload-copy-confirmation"
import { useImageForward } from "@/hooks/use-image-forward"
import { quoteQuestion } from "@/lib/agentes-coding/editor-quote"
import { useChatCodingWorkspace, useChatCodingPreview } from "@/hooks/use-chat-coding-workspace"
import { useEditorDraftBuffer } from "@/hooks/use-editor-draft-buffer"
import { OfficeFileIcon } from "@/components/office-file-icon"
import * as React from "react"
import NextImage from "next/image"
import dynamic from "next/dynamic"
import {
  Paperclip,
  Code2,
  Mic,
  Clapperboard,
  Square,
  FileText,
  Video,
  Globe,
  Bot,
  ChevronDown,
  ChevronRight,
  X,
  Upload,
  Palette,
  Plus,
  Music,
  Brain,
  File as FileIcon,
  FolderOpen,
  FolderPlus,
  Chrome,
  AppWindow,
  Network,
  Monitor,
  Share,
  Search,
  AudioLines,
  RefreshCw,
  Check,
  Info,
  Lock,
  Pin,
  Link2,
  MessageCircle,
  Flag,
  Settings,
  PenSquare,
  MessageSquare,
  Star,
  Disc3,
  BriefcaseBusiness,
  Maximize2,
  Minimize2,
  MoreHorizontal,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import {
  LOGIN_HANDOFF_WINDOW_EVENT,
  emitLoginHandoff,
  isLiveComputerUsePrompt,
  requestsInteractiveComputer,
  chatMessageFromDetail,
  shouldPostHandoffChatMessage,
  buildHandoffAssistantMessage,
  type LoginHandoffDetail,
} from "@/lib/computer-login-handoff"
import {
  COMPUTER_NAVIGATE_WINDOW_EVENT,
  type ComputerNavigateDetail,
} from "@/lib/computer-navigate"
import { browserUrlFromPrompt } from "@/lib/computer-navigate-client"
import {
  getSpeechRecognitionCtor,
  isIgnorableSpeechError,
  isSpeechPermissionError,
  resolveDictationLanguage,
  shouldRestartNativeDictation,
} from "@/lib/chat/composer-dictation"
import { openSettingsSection } from "@/lib/chat/open-settings"
import { motion, AnimatePresence } from "framer-motion"
import { dedupeMessages, mergeChatPreservingUserMessages } from "@/lib/message-preservation"
import { ScrollArea } from "@/components/ui/scroll-area"
import { CredentialWarning } from "@/components/credential-warning"
import { ComposerCharCounter } from "@/components/composer-char-counter"
import { Input } from "@/components/ui/input"
import { useChat, useModelsAndFiles } from "@/lib/chat-context-integrated"
import { ChatTitleMenu, SKILL_CREATOR } from "@/components/chat/chat-title-menu"
import { ChatComputerBadge } from "@/components/chat/chat-computer-badge"
import { SkillsMenu } from "@/components/chat/skills-menu"
import { SkillChips } from "@/components/chat/skill-chips"
import { useComposerSkills, type ComposerSkills } from "@/lib/chat/use-composer-skills"
import { useAuth } from "@/lib/auth-context-integrated"
import WhatsAppButton from "@/components/WhatsAppButton"
import { PremiumCardIcon } from "@/components/icons/premium-card-icon"
import { SidebarOvalIcon } from "@/components/icons/sidebar-oval-icon"
// Visor de documentos: pesado (PDF.js, mammoth, xlsx, etc.). Solo se
// monta cuando el usuario abre un adjunto, así que lo cargamos por
// demanda. SSR desactivado porque el visor depende de APIs del
// navegador. El prefetch se dispara al pasar el ratón por encima de
// los chips que lo abren.
const UnifiedDocumentViewer = dynamic(
  () => import("@/components/viewers/UnifiedDocumentViewer"),
  { ssr: false, loading: () => null },
)
import type { AttachmentLike } from "@/components/viewers/UnifiedDocumentViewer"
// Wrapper perezoso: importa el módulo solo la primera vez que un
// chip pide precalentar. Mantiene la firma sync-fire-and-forget que
// los callers (useEffect en chips) ya usan.
let __unifiedViewerModulePromise: Promise<typeof import("@/components/viewers/UnifiedDocumentViewer")> | null = null
function loadUnifiedViewerModule() {
  if (!__unifiedViewerModulePromise) {
    __unifiedViewerModulePromise = import("@/components/viewers/UnifiedDocumentViewer")
  }
  return __unifiedViewerModulePromise
}
function prewarmUnifiedDocumentPreview(a: AttachmentLike): void {
  if (typeof window === "undefined") return
  void loadUnifiedViewerModule()
    .then(mod => mod.prewarmUnifiedDocumentPreview(a))
    .catch(() => null)
}
import { getAttachmentLocalFile, toDocumentViewerAttachmentWithProgress } from "@/lib/document-viewer-attachment"
import { canOpenComposerPreview } from "@/lib/document-preview-gate"
import { SlashCommandMenu, detectSlashFilter, parseSlashPrefix } from "@/components/SlashCommandMenu"
import { AppsMentionPicker } from "@/components/AppsMentionPicker"
import { PinnedAppRail, type PinnedChipView } from "@/components/PinnedAppRail"
import { useAppPins } from "@/lib/use-app-pins"
import {
  MENTION_COPY,
  REGISTRY_APP_IDS,
  buildPickerApps,
  detectAtMention,
  filterPickerApps,
  groupPickerApps,
  resolveMentionedApps,
  type MentionPickerApp,
  type MentionTrigger,
} from "@/lib/apps-mentions"
import {
  connectGptStoreApp,
  resolveConnectPlan,
} from "@/lib/gpts-apps-connect"
import { getNormalizedApiBaseUrl, getSameOriginApiBaseUrl } from "@/lib/api-base-url"
import {
  ImageAspectRatioMark,
  SelectedTextDisplay,
  ComposerDocumentRow,
} from "@/components/chat/ComposerInlineDisplays"
import {
  ImageReplyBanner,
  PinnedImagesBar,
  type ComposerImageReplyTarget,
} from "@/components/chat/image-action-menu"
import { ImageForwardDialog } from "@/components/chat/ImageForwardDialog"
import {
  IMAGE_PRECISION_EDIT_EVENT,
  IMAGE_REPLY_EVENT,
  IMAGE_TO_VIDEO_EVENT,
  formatVideoDurationEs,
  type ChatImageActionPayload,
  type ImageToVideoEventDetail,
} from "@/lib/chat/image-actions"
import {
  PINNED_IMAGES_EVENT,
  getPinnedImages,
  removePinnedImage,
  type PinnedChatImage,
} from "@/lib/chat/pinned-images"
import {
  ChatComposerPrimaryAction,
  ChatComposerSurface,
} from "@/components/chat/ChatComposerSurface"
import { ComposerContextMenu } from "@/components/chat/composer-context-menu"
import { ComposerEffortSubmenu } from "@/components/chat/composer-effort-submenu"
import { ComposerFastModeToggle } from "@/components/chat/composer-fast-mode-toggle"
import { modelSupportsComposerEffort } from "@/lib/chat/composer-effort"
import { getModelTagline } from "@/lib/chat/model-tagline"
import { ComposerPermissionMenu } from "@/components/chat/composer-permission-menu"
import {
  COMPOSER_TEXTAREA_EXPANDED_MIN_PX,
  COMPOSER_TEXTAREA_MIN_PX,
  measureComposerTextarea,
  shouldShowComposerExpandControl,
} from "@/lib/composer-layout"
import { FileUploadProgress } from "@/components/file-upload-progress"
import { FileProcessingStatusSync } from "@/components/file-processing-status-sync"
import type { FileProcessingStatus } from "@/hooks/use-file-processing-status"
import { describeComposerDocumentThumb, isActiveProcessingStage } from "@/lib/file-processing-vocab"
import {
  extractFilesFromDataTransfer,
  extractFilesFromDataTransferAsync,
  extractFromClipboardEvent,
  validateBatch,
  isMediaUpload,
  filesToFileList,
  logIngest,
} from "@/lib/attachment-ingest"
import { describeAttachmentKind, type AttachmentFamily } from "@/lib/attachment-kinds"
import { Badge } from "@/components/ui/badge"
import {
  apiClient,
  isTerminalAgentTaskRecoveryHttpStatus,
  resolveChatAgentTaskForRecovery,
  shouldDetachAgentTaskRecovery,
} from "@/lib/api"
import { serializeBranchedMessageMetadata } from "@/lib/chat/branch-metadata"
import { authenticatedFetch, authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { planCommand, researchQueryIssue } from "@/lib/chat/composer-command"
import { shouldRecoverImageGenerationViaPolling } from "@/lib/image-generation-recovery"
import { track } from "@/lib/analytics"
import { aiService, buildProfessionalCapabilityPrompt, classifyIntentFastPath, extractRequestedVideoAspectRatio, extractRequestedVideoAudio, extractRequestedVideoDurationSeconds, extractRequestedVideoResolution, isComputerRequestPrompt, isImageAnalysisPrompt, isImageOnlyAttachmentTurn, PROFESSIONAL_CAPABILITY_CONTRACTS, shouldQueueAttachmentAgentTask, shouldAutoActivateVideoGeneration, shouldRouteTextPromptThroughAgenticRuntime, shouldRouteThroughAgenticRuntime, shouldRouteWorkModePromptThroughAgentTask, type ChatIntent } from "@/lib/ai-service"
import { resolveImageAttachmentUrl } from "@/lib/attachment-url"
import { describeGenerateFailure, friendlyGenerateError } from "@/lib/generate-retry-policy"
import { toast } from "sonner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuPortal,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { Slider } from "@/components/ui/slider"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import MessageComponent from "./message-component"
import { useMediaDeliveryProgress } from "@/hooks/use-media-delivery-progress"
import { pendingMediaDeliveries, pendingHandoffKey as handoffKeyOf } from "@/lib/media-delivery-refresh"
import { isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerImage } from '@/lib/chat/image-followup'
import { imageAssetsFromMessages, type WorkspaceImage } from '@/lib/image-workspace'
const ImageWorkspace = dynamic(() => import('./images/ImageWorkspace'), { ssr: false })
import { ErrorBoundary } from "./error-boundary"
import { Virtuoso } from "react-virtuoso"
// Optional media studios are several large client bundles. They are loaded
// only after the user opens the corresponding tool, keeping the default chat
// route responsive on first visit.
const TextToSpeechComponent = dynamic(
  () => import("./text-to-speech-component"),
  { ssr: false, loading: () => <ChatToolPanelLoading label="Cargando estudio de voz…" /> },
)
const MusicGenerationComponent = dynamic(
  () => import("./MusicGenerationComponent"),
  { ssr: false, loading: () => <ChatToolPanelLoading label="Cargando estudio de música…" /> },
)
const VoiceCatalogModal = dynamic(
  () => import("./voice/voice-catalog-modal"),
  { ssr: false, loading: () => null },
)
// Sira Voz — Estudio de voz (VoiceStudio, open source, local, gratis).
const VoiceStudioModal = dynamic(
  () => import("./voice/voice-studio-modal"),
  { ssr: false, loading: () => null },
)
import { useAcademicSearch } from "@/lib/chat/use-academic-search"
import type { ResearchBadge, ResearchDetail } from "@/lib/chat/academic-history"
import { ResearchProgress } from "@/components/chat/research-progress"
import { shouldUseDedicatedAcademicSearch } from "@/lib/academic-search-intent"
import type { ResearchResultSource } from "@/lib/research-results"
import { researchArtifactLabel, researchArtifactIssue, type ResearchArtifactRequest } from "@/lib/research-artifacts"
import { ResearchActions } from "@/lib/chat/research-actions"
import { withTaskOutcome } from "@/lib/agent-task-outcome"
import { TaskRetryContext, type TaskRetryHost, type FollowTask } from "@/components/task-retry-controls"
import { agentTaskService, normalizeAgentTaskErrorMessage, reduceEvent, initialAgentState, type AgentTaskState } from "@/lib/agent-task-service"
import { abortAttachedTask, findRecoveredAgentAssistantIndex } from "@/lib/agent-task-message-recovery"
import { pickLastArtifactId } from "@/lib/document-chat-request"
import { parseDocumentJobPointer, DocumentSandboxClientError, collectDocumentEditReferences, documentEditReference, snapshotDocumentEditTargets } from "@/lib/document-sandbox-client"
import { isQuoteTurn } from "@/lib/agentes-coding/quote-message"
import { readingPromptLinks } from "@/lib/chat/citation-review"
import { documentPromptLinks, documentRevision, type RevisionDispatch } from "@/lib/document-revisions"
import { isActiveCatalogSelection } from "@/lib/chat/catalog-model"
import { historyDocumentAttachments, resolveDocumentSandboxAdmission } from "@/lib/document-sandbox-routing"
import { useDocumentEditorChat } from "@/lib/use-document-editor-chat"
import { resolveUpdatedWordPreviewTarget } from "@/lib/word-preview-transition"
import { devLog } from "@/lib/dev-log"
import { MAX_CHAT_INPUT_CHARS, normalizeChatInput, shouldWarnUser } from "@/lib/chat-input-normalize"
import {
  agentsHomeHref,
  conversationIdFromLocation,
  isAgentsHomePath,
  isPersistableConversationId,
  markAgentsNewChatHistoryState,
  resolveAgentsBaseRouteDecision,
  syncAgentsConversationUrl,
} from "@/lib/agents-home-path"
import { safeUUID } from "@/lib/safe-uuid"
import { resolveGptIconImageUrl } from "@/lib/gpt-icon-url"
const VideoGenerationComponent = dynamic(
  () => import("./VideoGenerationComponent"),
  { ssr: false, loading: () => <ChatToolPanelLoading label="Cargando estudio de video…" /> },
)
import UpgradeModal from "./UpgradeModal"
import KeyboardShortcutsModal from "./KeyboardShortcutsModal"
import { IconProvider } from "./icon-provider"
import { useSidebar } from "@/components/ui/sidebar"
import { useTranslations } from "next-intl"
import { useArtifactPanel } from "@/lib/artifact-panel-context"
import type { DocumentPreviewTarget } from "./document-preview"
import { useDocumentPreviewOverlay } from "@/hooks/use-mobile"
// Paneles condicionales (artefacto, fuentes, voz, vista previa de
// documento y de código): ninguno es visible al abrir /agentes, así que
// salen del bundle inicial y se cargan al abrirse.
const SidePanelLoading = () => <div className="h-full border-l border-border/40 bg-background" />
const ArtifactPanel = dynamic(
  () => import("@/components/chat/ArtifactPanel").then(m => m.ArtifactPanel),
  { ssr: false, loading: SidePanelLoading },
)
const SourcesPanel = dynamic(
  () => import("@/components/sources-panel").then(m => m.SourcesPanel),
  { ssr: false, loading: SidePanelLoading },
)
const GrokVoicePanel = dynamic(
  () => import("@/components/chat/grok-voice-panel").then(m => m.GrokVoicePanel),
  { ssr: false, loading: SidePanelLoading },
)
const DocumentPreview = dynamic(
  () => import("./document-preview").then(m => m.DocumentPreview),
  { ssr: false, loading: () => null },
)
const CodePreview = dynamic(
  () => import("./code-preview").then(m => m.CodePreview),
  { ssr: false, loading: () => null },
)
// Panel "Computer Use": solo aparece cuando el usuario activa esa
// herramienta. Lo bajamos a dynamic para sacarlo del bundle inicial.
const ComputerUseInterface = dynamic(
  () => import("./ComputerUseInterface"),
  { ssr: false, loading: () => null },
)
const CoworkPanel = dynamic(
  () => import("@/components/chat/cowork-panel"),
  { ssr: false, loading: () => <div className="h-full border-l border-border/40 bg-background" /> },
)
const SearchActivityPanel = dynamic(() => import("@/components/chat/search-activity-panel"), { ssr: false, loading: SidePanelLoading })
const DocumentStudio = dynamic(() => import("@/components/chat/document-studio"), { ssr: false })
const WorkspaceBrowser = dynamic(() => import("@/components/chat/workspace-browser"), { ssr: false })
const ChatCodingPanel = dynamic(() => import("@/components/chat/chat-coding-panel"), {
  ssr: false,
  loading: () => <ChatToolPanelLoading label="Abriendo el editor de código…" />,
});
const ChatAgentComputerPanel = dynamic(
  () => import("@/components/chat/chat-agent-computer-panel"),
  { ssr: false, loading: () => <div className="h-full border-l border-border/40 bg-background" data-testid="chat-agent-computer-loading" /> },
)
import { useComputerUse } from "@/hooks/use-computer-use"
// Conector de Word: forwardRef pesado (TipTap/ProseMirror). Igual que
// Excel: React.lazy (reenvía refs) + Suspense en el callsite, con prefetch
// al pasar por el interruptor del menú.
const WordConnector = React.lazy(() =>
  import("./WordConnector").then(m => ({ default: m.WordConnector })),
)
// Conector de Excel: forwardRef pesado. next/dynamic no propaga refs,
// así que usamos React.lazy + Suspense en el callsite. La carga se
// dispara cuando el usuario activa la herramienta o pasa el ratón
// por el botón del menú (prefetch).
const ExcelConnector = React.lazy(() =>
  import("./ExcelConnector").then(m => ({ default: m.ExcelConnector })),
)
import type { ExcelConnectorRef } from "./ExcelConnector"
import {
  compareModelProviders,
  resolveModelAttributionName,
  resolveModelIconName,
  resolveModelProviderName,
} from "@/lib/model-icons"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"

import {
  buildFileOnlyPrompt,
  createLongPasteDocumentFile,
  getLongPasteMetadata,
} from "@/lib/long-paste"
import { usePasteCapture } from "@/components/paste-preview-overlay"
import { analyzePastedContent, type PasteCaptureResult, type PasteCaptureAction } from "@/lib/paste-capture"
// Universal ingest modules — typed registry + pure paste routing + helpers.
import { routePaste } from "@/lib/attachments/paste-router"
import { htmlToMarkdown } from "@/lib/attachments/html-to-markdown"
import { dedupeFiles } from "@/lib/attachments/file-hash"
import { getAttachmentRelativePath, prepareFolderSelection } from "@/lib/attachments/folder-selection"
import { extractAudioMeta, extractVideoMeta, scheduleMediaMetadata } from "@/lib/attachments/media-meta"
import { defaultAttachmentRegistry } from "@/lib/attachments/registry"
import { recoverLegacyProjectDraft, useChatDraft } from "@/hooks/use-chat-draft"
import { requestNavigation } from "@/lib/chat/chat-actions"
import { useComposerPrefill } from "@/hooks/use-composer-prefill"
import { hasUserTurnForGoal } from "@/lib/chat/agent-task-turn"
import { useMemoryStatus } from "@/lib/chat/use-memory-status"
import { useSettings } from "@/lib/settings-context"
import { buildReaderDraft, readSourceLines, READER_SELECTION_MAX } from "@/lib/chat/reader-sources"
import { publicLink } from "@/lib/chat/browser-reader"
import { useVisualViewportCssVars } from "@/hooks/use-visual-viewport-css-vars"
import { buildComposerUploadChunks, COMPOSER_UPLOAD_BATCH_LIMITS } from "@/lib/composer/upload-batching"
import { DEFAULT_PARALLEL_UPLOADS, runUploadQueue, uploadConcurrencyFor } from "@/lib/composer/upload-scheduler"
import { EXTRACTION_PROGRESS_SHARE, prepareMediaForUpload } from "@/lib/media/prepare-upload-media"
import { mediaKindOf } from "@/lib/media/client-audio-extract"
import { extractedSourceMemory } from "@/lib/media/extracted-source-memory"
import { shouldUseChunkedUpload } from "@/lib/composer/chunked-upload"
import {
  isAssistantMessage,
  parseMessageFilesForRender,
  shouldRenderChatMessage,
} from "@/lib/chat/message-rendering"
import {
  attachmentHasPreviewSource,
  attachmentsBesideImagesAreMedia,
  buildAgentFileMetadata,
  collectUploadFileIds,
  describeMediaTranscriptionProgress,
  getAudioMediaMeta,
  getFileProcessingStage,
  isAudioComposerFile,
  composerFileHold,
  collectProcessingFileIds,
  isVideoComposerFile,
  isMediaFollowupPrompt,
  isMediaUnderstandingTurn,
  resolveComposerMediaSrc,
  resolveMediaFollowupFiles,
  mayReachMediaBatch,
  resolveUploadFileId,
  shouldCreateLocalMediaPreview,
  snapshotComposerFilesForMessage,
} from "@/lib/chat/composer-files"
import { collectImageUploadFileIds } from "@/lib/chat/image-references"
import { ChatAudioPlayer, ChatVideoPlayer } from "@/components/chat/media-preview-players"
import {
  adoptUnboundComposerQueueItems,
  isUnboundComposerQueueChatId,
  type QueuedTurnChoices,
  createPersistedComposerQueueItem,
  createUnboundComposerQueueChatId,
  projectQueuedComposerMessages,
  isComposerQueueChatPaused,
  editableQueueIndex,
  type QueuedComposerMessage,
  type PersistedComposerQueueItem,
} from "@/lib/chat/composer-queue"
import { QueueConfirmation } from "@/components/chat/queue-confirmation"
import { installQueueDelivery, type Delivery } from "@/lib/chat/queue-confirmation"
import type { SaveQueuedLaunch } from "@/lib/chat/queued-launch"
import { openComposerQueueSession, type ComposerQueueSession } from "@/lib/chat/composer-queue-session"
import { extractChatDecisionRequestFromMessages } from "@/lib/chat-work-status"
import { ChatDecisionPanel } from "@/components/chat/decision-panel"
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VIDEO_DURATION,
  DEFAULT_VIDEO_MODEL,
  IMAGE_ASPECT_RATIO_OPTIONS,
  IMAGE_COUNT_OPTIONS,
  IMAGE_QUALITY_OPTIONS,
  MUSIC_EFFECT_OPTIONS,
  MUSIC_MOOD_OPTIONS,
  MUSIC_STYLE_OPTIONS,
  MUSIC_STYLE_PROFILES,
  VIDEO_ASPECT_RATIO_OPTIONS,
  VIDEO_RESOLUTION_OPTIONS,
  VOICE_ACCENT_OPTIONS,
  VOICE_COMPOSER_PLACEHOLDER,
  VOICE_EFFECT_OPTIONS,
  VOICE_LANGUAGE_OPTIONS,
  filterAdminVisibleVideoModels,
  isAdminVisibleVideoModel,
  isImageModelEntry,
  isVideoModelEntry,
  providerForMediaModel,
  readStoredVoiceSetting,
  writeStoredVoiceSettings,
  isSiraVozModel,
  readStoredVoiceStudioVoice,
  writeStoredVoiceStudioVoice,
  type ImageAspectRatio,
  type ImageGenerationCount,
  type ImageQuality,
  type MusicEffect,
  type MusicModel,
  type MusicMood,
  type MusicStyle,
  type VideoAspectRatio,
  type VideoDuration,
  type VideoResolution,
  type VoiceAccent,
  type VoiceEffect,
  type VoiceLanguage,
  type VoiceModel,
} from "@/lib/chat/media-composer-config"
import { composerBlocksTools, composerDisablesAgentic, composerRevision, readComposerPermission, sameComposerRevision, supportsBackgroundTask } from "@/lib/chat/composer-session"
import { detectComposerAutoMode, type ComposerAutoMode } from "@/lib/chat/composer-auto-mode"
import { currentPageFind, declinesWebSearch } from "@/backend/src/services/computer/web-search-directive"
import type { FindInReader } from "@/components/chat/workspace-browser"
import {
  MEDIA_MENU_DOT_CLASS,
  MEDIA_MENU_ICON_GLYPH_CLASS,
  MEDIA_MENU_ICON_WRAP_CLASS,
  MEDIA_MODE_CHIP_CLOSE_CLASS,
  VOICE_STABILITY_SLIDER_CLASS,
  mediaModeChipChrome,
  type MediaMode,
} from "@/lib/chat/media-mode-chips"
import { consumeMediaModeLaunch, isMediaMode, MEDIA_MODE_LAUNCH_EVENT } from "@/lib/chat/media-mode-launch"
import { clampVideoDuration, resolveVideoDurationSpec, stepVideoDuration } from "@/lib/chat/video-duration"
// Never-throwing clipboard (Capacitor → navigator.clipboard → execCommand fallback).
// Direct navigator.clipboard.writeText() throws NotAllowedError in restrictive
// contexts (preview iframes, denied permission, insecure origin) and, when not
// awaited/caught, surfaces as an unhandled rejection in the dev overlay.
import { writeText as copyTextSafe } from "@/lib/native/clipboard"
import { brandModelLabel, brandProviderLabel } from "@/lib/chat/brand-label"
import {
  clearPinnedModel,
  getPinnedModel,
  isPinnedModel,
  setLastModel,
  setPinnedModel,
} from "@/lib/chat/model-preference"
import {
  enrichImageFilesWithClientOcr,
  isWeakOcrText,
  looksLikeTranscriptionRequest,
  recognizeImageWithRetry,
} from "@/lib/chat/ocr-preprocess"

type ComputerUseAppMode = "browser" | "chrome" | "computer"

function ChatToolPanelLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-28 items-center justify-center gap-3 rounded-xl border border-border/50 bg-muted/20 p-6 text-sm text-muted-foreground"
    >
      <span className="h-2.5 w-2.5 rounded-full bg-primary motion-safe:animate-pulse" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

const GPT_RATING_OPTIONS = [
  { value: 1, label: "Muy malo" },
  { value: 2, label: "Regular" },
  { value: 3, label: "Bueno" },
  { value: 4, label: "Muy bueno" },
  { value: 5, label: "Excelente" },
] as const

const getGptRatingLabel = (rating: number): string =>
  GPT_RATING_OPTIONS.find((option) => option.value === rating)?.label || ""

// Universal ingest: pasted plain text longer than this becomes a "PEGADO"
// (.txt) chip next to the input — expandable/removable — so the bar stays
// clean. Shorter pastes insert inline at the caret. Configurable per
// deployment via NEXT_PUBLIC_COMPOSER_PASTE_CHIP_THRESHOLD.
const LONG_PASTE_CHIP_THRESHOLD = (() => {
  const n = Number(process.env.NEXT_PUBLIC_COMPOSER_PASTE_CHIP_THRESHOLD)
  return Number.isFinite(n) && n > 0 ? n : 1500
})()

const normalizePlanName = (plan?: string | null): string =>
  String(plan || "FREE").trim().toUpperCase()

const isFreePlanName = (plan?: string | null): boolean =>
  normalizePlanName(plan) === "FREE"

const AGENT_TASK_STATE_FENCE = /```agent-task-state\s*\n?([\s\S]*?)\n?```/i

const parseAgentTaskMessageMetadata = (metadata: unknown): Record<string, any> => {
  if (!metadata) return {}
  if (typeof metadata === "object") return metadata as Record<string, any>
  if (typeof metadata !== "string") return {}
  try {
    const parsed = JSON.parse(metadata)
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

const normalizeRecoveredAgentTaskState = (value: unknown, taskId?: string | null): AgentTaskState => {
  const parsed = value && typeof value === "object"
    ? value as Partial<AgentTaskState> & { taskId?: unknown; status?: unknown }
    : {}
  const legacyTaskId = typeof parsed.taskId === "string" && parsed.taskId.trim()
    ? parsed.taskId.trim()
    : null
  const normalizedTaskId = taskId || parsed.meta?.taskId || legacyTaskId
  const normalizedStatus = String(parsed.status || "").toLowerCase()
  return withTaskOutcome({
    ...initialAgentState,
    ...parsed,
    meta: normalizedTaskId
      ? { ...(parsed.meta || {}), taskId: normalizedTaskId }
      : parsed.meta,
    steps: Array.isArray(parsed.steps)
      ? parsed.steps.map(step => ({ ...step, toolCalls: Array.isArray(step?.toolCalls) ? step.toolCalls : [] }))
      : [],
    artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
    approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
    checkpoints: Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [],
    qualityGates: Array.isArray(parsed.qualityGates) ? parsed.qualityGates : [],
    repairs: Array.isArray(parsed.repairs) ? parsed.repairs : [],
    documentAnalysisIds: Array.isArray(parsed.documentAnalysisIds) ? parsed.documentAnalysisIds : [],
    evidenceRefs: Array.isArray(parsed.evidenceRefs) ? parsed.evidenceRefs : [],
    finalText: typeof parsed.finalText === "string" ? parsed.finalText : "",
    done: Boolean(parsed.done) || normalizedStatus === "completed",
  })
}

const parseAgentTaskMessageState = (content: unknown): AgentTaskState | null => {
  if (typeof content !== "string") return null
  const match = content.match(AGENT_TASK_STATE_FENCE)
  if (!match?.[1]) return null
  try {
    return normalizeRecoveredAgentTaskState(JSON.parse(match[1]))
  } catch {
    return null
  }
}

const serializeRecoveredAgentTaskState = (state: AgentTaskState): string => {
  const fenced = '```agent-task-state\n' + JSON.stringify(state) + '\n```'
  return state.finalText ? `${fenced}\n\n${state.finalText}` : fenced
}

const getAgentTaskIdFromMessage = (message: any, state?: AgentTaskState | null): string | null => {
  const metadata = parseAgentTaskMessageMetadata(message?.metadata)
  const raw = state?.meta?.taskId || (state as AgentTaskState & { taskId?: unknown } | null)?.taskId || metadata.taskId
  return typeof raw === "string" && raw.trim() ? raw.trim() : null
}

const findRecoverableAgentTaskMessage = (messages: any[] = [], taskId?: string | null) => {
  const unidentified: Array<{ message: any; state: AgentTaskState; taskId: null }> = []
  let totalCandidates = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (String(message?.role || "").toUpperCase() !== "ASSISTANT") continue
    if (parseDocumentJobPointer(message.metadata)) continue // this durable job has its own authenticated recovery contract
    const state = parseAgentTaskMessageState(message?.content)
    if (!state || state.done) continue
    totalCandidates += 1
    const messageTaskId = getAgentTaskIdFromMessage(message, state)
    if (taskId) {
      if (messageTaskId === taskId) return { message, state, taskId: messageTaskId }
      if (!messageTaskId) unidentified.push({ message, state, taskId: null })
      continue
    }
    return { message, state, taskId: messageTaskId }
  }
  // A single pre-task-id legacy bubble is safe to adopt. With two or more,
  // creating a fresh task-specific bubble is preferable to overwriting the
  // wrong historical execution.
  return taskId && totalCandidates === 1 && unidentified.length === 1 ? unidentified[0] : null
}

const isTerminalAgentTaskStatus = (status: unknown): boolean =>
  new Set(["completed", "cancelled", "canceled", "error", "failed"])
    .has(String(status || "").toLowerCase())

const waitForAgentTaskRecoveryPoll = (ms: number, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    timer = setTimeout(finish, ms)
    signal.addEventListener("abort", finish, { once: true })
  })
}

const IMAGE_TO_VIDEO_REFERENCE_RE =
  /\b(?:image[- ]?to[- ]?video|imagen(?:es)?\s+a\s+video|foto(?:s)?\s+a\s+video)\b|\b(?:pasa(?:r|la|lo|las|los)?|pasar(?:la|lo|las|los)?|convierte(?:la|lo|las|los)?|convertir(?:la|lo|las|los)?|transforma(?:la|lo|las|los)?|transformar(?:la|lo|las|los)?|vuelve(?:la|lo|las|los)?)\b.{0,64}\bvideo\b|\b(?:anima(?:r|la|lo|las|los)?|animala|animalo|dale movimiento|darle movimiento|que se mueva)\b/

const normalizeMediaPromptText = (value: string) =>
  String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()

const shouldUseLatestImageForVideo = (prompt: string) =>
  IMAGE_TO_VIDEO_REFERENCE_RE.test(normalizeMediaPromptText(prompt))

const collectLatestGeneratedImageUrls = (messages: any[] = []) =>
  collectLatestVideoReferenceUrls(messages, (file: any) => resolveImageAttachmentUrl(file, process.env.NEXT_PUBLIC_IMAGE_URL))

type DetectedLink = {
  raw: string
  url: string
  host: string
}

const URL_TOKEN_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi

function cleanUrlToken(raw: string) {
  return raw.replace(/[)\].,;!?]+$/g, "")
}

function extractDetectedLinks(value: string): DetectedLink[] {
  if (!value) return []
  const seen = new Set<string>()
  const links: DetectedLink[] = []
  for (const match of value.matchAll(URL_TOKEN_RE)) {
    const raw = cleanUrlToken(match[0] || "")
    if (!raw) continue
    const url = raw.startsWith("www.") ? `https://${raw}` : raw
    try {
      const parsed = new URL(url)
      if (!["http:", "https:"].includes(parsed.protocol)) continue
      const normalized = parsed.toString()
      if (seen.has(normalized)) continue
      seen.add(normalized)
      links.push({
        raw,
        url: normalized,
        host: parsed.hostname.replace(/^www\./, ""),
      })
    } catch {
      continue
    }
  }
  return links.slice(0, 8)
}

function ComposerInlineLinkHighlights({ value }: { value: string }) {
  if (!value) return null

  const nodes: React.ReactNode[] = []
  let cursor = 0
  let key = 0

  for (const match of value.matchAll(URL_TOKEN_RE)) {
    const token = match[0] || ""
    const start = match.index ?? 0
    const clean = cleanUrlToken(token)
    if (!clean) continue

    if (start > cursor) {
      nodes.push(value.slice(cursor, start))
    }

    nodes.push(
      <span key={`url-${key++}`} className="composer-inline-link-highlight">
        {clean}
      </span>,
    )

    const cleanEnd = start + clean.length
    const tokenEnd = start + token.length
    if (tokenEnd > cleanEnd) {
      nodes.push(value.slice(cleanEnd, tokenEnd))
    }
    cursor = tokenEnd
  }

  if (cursor < value.length) {
    nodes.push(value.slice(cursor))
  }

  return <>{nodes}</>
}


// Selected Text Display Component
// `SelectedTextDisplay` was extracted to
// `components/chat/ComposerInlineDisplays.tsx` and is imported above.


// Enhanced Actions Dropdown Component
const ActionsDropdown = ({
  chatType,
  setChatType,
  currentPlan,
  isWorkModeActive,
  setIsWorkModeActive,
  isWebSearchActive,
  setIsWebSearchActive,
  isImageGenerationActive,
  setIsImageGenerationActive,
  isVoiceGenerationActive,
  setIsVoiceGenerationActive,
  isMusicGenerationActive,
  setIsMusicGenerationActive,
  isVideoGenerationActive,
  setIsVideoGenerationActive,
  isComputerUseActive,
  setIsComputerUseActive,
  computerUseAppMode,
  setComputerUseAppMode,
  computerUseStatus,
  isGmailActive,
  setIsGmailActive,
  isGoogleCalendarActive,
  setIsGoogleCalendarActive,
  isGoogleDriveActive,
  setIsGoogleDriveActive,
  isSpotifyActive,
  setIsSpotifyActive,
  isWordConnectorActive,
  setIsWordConnectorActive,
  isExcelConnectorActive,
  setIsExcelConnectorActive,
  setShowAudioPanel,
  setAudioTab,
  composerSkills,
  handleAndUploadFiles,
  uploadVisit,
  openStudio,
  isUploading,
  isWebSearching,
  isLoading,
  isGeneratingImage,
  isGeneratingVideo,
  isGeneratingPPT,
  isProcessingGmail,
  isProcessingGoogleServices,
  isProcessingSpotify,

  handleComputerUseToggle,
  handleGmailToggle,
  handleGoogleCalendarToggle,
  handleGoogleDriveToggle,
  handleSpotifyToggle,
  handleWordConnectorToggle,
  handleExcelConnectorToggle,
  closeAllToolsAndConnectors,

}: any) => {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const tStudio = useTranslations("studio")
  const folderInputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingPick = React.useRef<{ current: () => boolean } | null>(null)
  const [isOpen, setIsOpen] = React.useState(false);
  const [appsOpen, setAppsOpen] = React.useState(false);
  const [mobileAppsOpen, setMobileAppsOpen] = React.useState(false);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const [justClosed, setJustClosed] = React.useState(false);
  const closeTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);
  const isFreePlan = isFreePlanName(currentPlan);

  const handleFileUpload = (event?: Event | React.SyntheticEvent) => {
    event?.preventDefault?.();
    pendingPick.current = uploadVisit.capture() ?? null
    if (!pendingPick.current) return
    fileInputRef.current?.click();
  };

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const opened = pendingPick.current
    pendingPick.current = null
    if (opened && !opened.current()) { e.target.value = ""; return }
    if (e.target.files) {
      // Per-batch funnel event (not per-file) — captures the user's
      // intent to attach with non-PII shape (count + total bytes).
      // Filenames are deliberately excluded — they can carry user
      // names / project codenames / sensitive info that doesn't
      // belong in a product-analytics stream.
      const files = Array.from(e.target.files);
      track("chat.file_uploaded", {
        count: files.length,
        total_bytes: files.reduce((acc, f) => acc + (f.size || 0), 0),
      });
      handleAndUploadFiles(e.target.files);
      // Clear the input to allow re-uploading the same file
      e.target.value = '';
      setIsOpen(false);
    }
  };

  const handleFolderUpload = (event?: Event | React.SyntheticEvent) => {
    event?.preventDefault?.();
    pendingPick.current = uploadVisit.capture() ?? null
    if (!pendingPick.current) return
    folderInputRef.current?.click();
  };

  const handleFolderSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const opened = pendingPick.current
    pendingPick.current = null
    if (opened && !opened.current()) { e.target.value = ""; return }
    const selection = prepareFolderSelection(Array.from(e.target.files || []));
    e.target.value = '';
    if (selection.skipped > 0) {
      toast.info(`Se omitieron ${selection.skipped} archivos ocultos, de sistema o con una ruta no válida.`);
    }
    if (selection.files.length > 0) {
      track("chat.file_uploaded", {
        count: selection.files.length,
        total_bytes: selection.files.reduce((sum, file) => sum + file.size, 0),
      });
      handleAndUploadFiles(filesToFileList(selection.files), 'folder-picker');
      setIsOpen(false);
    }
  };

  // Function to handle single selection - deactivate others when one is selected
  const handleWebSearchToggle = () => {
    setChatType('text');
    if (!isWebSearchActive) {
      closeAllToolsAndConnectors();
    }
    setIsWebSearchActive(!isWebSearchActive);
  };

  const handleVideoGenerationToggle = () => {
    const newState = !isVideoGenerationActive;

    if (newState) {
      closeAllToolsAndConnectors();
      setChatType('video');
    } else {
      setChatType('text');
    }

    setIsVideoGenerationActive(newState);
  };

  const handleVoiceGenerationToggle = () => {
    const newState = !isVoiceGenerationActive;

    if (newState) {
      closeAllToolsAndConnectors();
      setChatType('text');
    }

    setIsVoiceGenerationActive(newState);
  };

  const handleMusicGenerationToggle = () => {
    const newState = !isMusicGenerationActive;

    if (newState) {
      closeAllToolsAndConnectors();
      setChatType('text');
      setAudioTab('music');
    } else {
      setShowAudioPanel(false);
      setChatType('text');
    }

    setIsMusicGenerationActive(newState);
  };

  const handleComputerUseAppToggle = (mode: ComputerUseAppMode) => {
    const isSameModeActive = isComputerUseActive && computerUseAppMode === mode;

    if (isSameModeActive) {
      setIsComputerUseActive(false);
      setComputerUseAppMode(null);
      setChatType('text');
      return;
    }

    closeAllToolsAndConnectors();
    setComputerUseAppMode(mode);
    setIsComputerUseActive(true);
    setChatType('computer-use');
    setIsOpen(false);
  };

  const isMenuDisabled = isLoading || isUploading || isWebSearching || isProcessingGmail || isProcessingGoogleServices;
  const isToolSwitchDisabled = isMenuDisabled || isGeneratingImage;
  // Premium tools are also marketing/configuration previews for FREE users.
  // Keep them selectable while a normal chat response is loading so users can
  // open the tool chip and inspect model/settings options without generating.
  const isPremiumPreviewSwitchDisabled = isGeneratingImage || isUploading;

  const handleDropdownOpenChange = (open: boolean) => {
    setIsOpen(open);
    setTooltipOpen(false);
    if (!open) {
      setAppsOpen(false);
      setMobileAppsOpen(false);
      // Prevent tooltip from showing immediately after dropdown closes
      setJustClosed(true);
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
      closeTimeoutRef.current = setTimeout(() => {
        setJustClosed(false);
      }, 300); // Wait 300ms before allowing tooltip to show again
    } else {
      setJustClosed(false);
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
    }
  };

  const handleTooltipOpenChange = React.useCallback((open: boolean) => {
    if (open && (isOpen || justClosed || isMenuDisabled)) {
      setTooltipOpen(false);
      return;
    }
    setTooltipOpen(open);
  }, [isMenuDisabled, isOpen, justClosed]);

  React.useEffect(() => {
    return () => {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
    };
  }, []);

  // «Memoria activa» (light-blue check) once the user has something in
  // Ajustes → Memoria; fetched lazily the first time the menu opens.
  const { user: memoryOwner } = useAuth();
  const { automaticMemory, settings: memorySettings } = useSettings();
  const memoryStatus = useMemoryStatus(isOpen, memoryOwner?.id ?? null);

  const connectorItems = [
    {
      key: "gmail",
      brand: "gmail",
      label: "Gmail",
      active: isGmailActive,
      disabled: isProcessingGmail,
      dotClassName: "bg-red-500",
      iconClassName: "bg-red-100 dark:bg-red-900/20",
      icon: <NextImage unoptimized width={16} height={16} src="/icons/google.png" alt="" aria-hidden="true" className="h-4 w-4" />,
      onClick: handleGmailToggle,
    },
    {
      key: "calendar",
      brand: "calendar",
      label: "Google Calendar",
      active: isGoogleCalendarActive,
      disabled: isProcessingGoogleServices,
      dotClassName: "bg-blue-500",
      iconClassName: "bg-blue-100 dark:bg-blue-900/20",
      icon: <NextImage unoptimized width={16} height={16} src="/icons/google-calendar.png" alt="" aria-hidden="true" className="h-4 w-4" />,
      onClick: handleGoogleCalendarToggle,
    },
    {
      key: "drive",
      brand: "drive",
      label: "Google Drive",
      active: isGoogleDriveActive,
      disabled: isProcessingGoogleServices,
      dotClassName: "bg-green-500",
      iconClassName: "bg-green-100 dark:bg-green-900/20",
      icon: <NextImage unoptimized width={16} height={16} src="/icons/google-drive.png" alt="" aria-hidden="true" className="h-4 w-4" />,
      onClick: handleGoogleDriveToggle,
    },
    {
      key: "spotify",
      brand: "spotify",
      label: "Spotify",
      active: isSpotifyActive,
      disabled: isProcessingSpotify,
      dotClassName: "bg-green-500",
      iconClassName: "bg-green-100 dark:bg-green-900/20",
      icon: <NextImage unoptimized width={16} height={16} src="/icons/spotify.png" alt="" aria-hidden="true" className="h-4 w-4" />,
      onClick: handleSpotifyToggle,
    },
    {
      key: "word",
      brand: "word",
      label: "Word",
      active: isWordConnectorActive,
      disabled: isToolSwitchDisabled,
      dotClassName: "bg-blue-500",
      iconClassName: "bg-blue-100 dark:bg-blue-900/20",
      icon: <OfficeFileIcon kind="word" size={16} className="h-4 w-4" />,
      onClick: () => {
        handleWordConnectorToggle?.();
        setIsOpen(false);
      },
    },
    {
      key: "excel",
      brand: "excel",
      label: "Excel",
      active: isExcelConnectorActive,
      disabled: isToolSwitchDisabled,
      dotClassName: "bg-blue-500",
      iconClassName: "bg-blue-100 dark:bg-blue-900/20",
      icon: <OfficeFileIcon kind="excel" size={16} className="h-4 w-4" />,
      onClick: () => {
        handleExcelConnectorToggle?.();
        setIsOpen(false);
      },
    },
  ];

  const activeAppsCount = connectorItems.filter((item) => item.active).length;

  const renderAppMenuItem = (item: {
    key: string;
    brand: string;
    label: string;
    description?: string;
    active: boolean;
    disabled?: boolean;
    dotClassName: string;
    iconClassName: string;
    icon: JSX.Element;
    onClick: () => void;
  }) => (
    <DropdownMenuItem
      key={item.key}
      className="liquid-menu-item chat-app-menu-item"
      data-brand={item.brand}
      data-active={item.active ? "true" : undefined}
      onClick={item.onClick}
      disabled={item.disabled}
    >
      <div className="flex items-center gap-3 w-full">
        <div className={`liquid-icon w-8 h-8 rounded-lg flex items-center justify-center ${item.iconClassName}`}>
          {item.icon}
        </div>
        <div className="flex-1 min-w-0">
          <div className="liquid-label truncate font-medium text-sm">
            {item.label}
          </div>
          {item.description && (
            <div className="truncate text-xs text-muted-foreground">
              {item.description}
            </div>
          )}
        </div>
        {item.active && (
          <div className={`h-2 w-2 shrink-0 rounded-full ${item.dotClassName}`} aria-label="Activa" />
        )}
      </div>
    </DropdownMenuItem>
  );

  const renderConnectorItems = () => connectorItems.map((item) => renderAppMenuItem(item));

  const renderAppsMenuContent = () => (
    <>
      {renderConnectorItems()}
      <DropdownMenuItem
        className="liquid-menu-item chat-app-menu-item chat-app-menu-more"
        data-testid="chat-apps-menu-more"
        onClick={() => {
          setIsOpen(false);
          window.setTimeout(() => requestNavigation("/conexiones"), 0);
        }}
      >
        <div className="flex items-center gap-3 w-full">
          <div className="liquid-icon w-8 h-8 rounded-lg flex items-center justify-center bg-muted/70">
            <MoreHorizontal className="h-4 w-4 text-foreground/70" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="liquid-label truncate font-medium text-sm">Más apps</div>
            <div className="truncate text-xs text-muted-foreground">Conecta las aplicaciones que SiraGPT puede usar</div>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        </div>
      </DropdownMenuItem>
    </>
  );

  return (
    <TooltipProvider>
      <DropdownMenu dir="ltr" open={isOpen} onOpenChange={handleDropdownOpenChange}>
        <Tooltip open={tooltipOpen} onOpenChange={handleTooltipOpenChange} delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Adjuntar archivos y herramientas"
                className="composer-plus-liquid-button flex h-9 w-9 items-center justify-center rounded-full p-0"
                disabled={isMenuDisabled}
              >
                <Plus className="relative z-10 h-5 w-5" strokeWidth={2.2} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" className="composer-attach-tooltip">
            <p>Adjuntar archivos y herramientas</p>
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={12}
          className="chat-tools-menu liquid-menu-surface"
        >
          {/* File Upload - Only for text chats */}

          <DropdownMenuItem
            className="liquid-menu-item"
            onSelect={handleFileUpload}
            disabled={isUploading || isGeneratingImage}
          >
            <div className="flex items-center gap-3 w-full">
              <div className="liquid-icon w-8 h-8 shrink-0 rounded-full bg-blue-100 dark:bg-blue-900/20 flex items-center justify-center">
                <Paperclip className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">Subir documento</div>
                <div className="truncate text-xs text-muted-foreground">
                  {isUploading ? 'Subiendo…' : 'Documentos, imágenes y archivos'}
                </div>
              </div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="liquid-menu-item"
            data-testid="composer-add-folder"
            onSelect={handleFolderUpload}
            disabled={isUploading || isGeneratingImage}
          >
            <div className="flex items-center gap-3 w-full">
              <div className="liquid-icon w-8 h-8 shrink-0 rounded-full bg-blue-100 dark:bg-blue-900/20 flex items-center justify-center">
                <FolderPlus className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">Agregar carpeta</div>
                <div className="truncate text-xs text-muted-foreground">Adjunta sus archivos y subcarpetas</div>
              </div>
            </div>
          </DropdownMenuItem>
          {/* No `accept` filter on purpose: the picker offers every file the OS
              can hand us. Size caps, Office lock-file detection and the
              backend byte-level policy still run on every selection. */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            data-accepts-any-format="true"
            onChange={handleFilesSelected}
          />
          <input
            ref={(node) => {
              folderInputRef.current = node;
              node?.setAttribute('webkitdirectory', '');
            }}
            type="file"
            multiple
            className="hidden"
            data-testid="composer-folder-input"
            onChange={handleFolderSelected}
          />
          {/* Agent Skills follow the document and folder upload actions. */}
          {composerSkills ? <SkillsMenu skills={composerSkills} /> : null}
          <DropdownMenuItem className="liquid-menu-item" data-testid="composer-documents" onSelect={() => openStudio("new")}>
            <div className="flex w-full items-center gap-3">
              <div className="liquid-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-100 dark:bg-blue-900/20">
                <FileText className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label text-sm font-medium">{tStudio("title")}</div>
                <div className="truncate text-xs text-muted-foreground">{tStudio("menuHint")}</div>
              </div>
            </div>
          </DropdownMenuItem>
          {/* Web Search */}
          <DropdownMenuItem
            className="liquid-menu-item"
            onClick={handleWebSearchToggle}
            disabled={isWebSearching || isGeneratingImage}
          >
            <div className="flex items-center gap-3 w-full">
              <div className="liquid-icon w-8 h-8 shrink-0 rounded-full bg-emerald-100 dark:bg-emerald-900/20 flex items-center justify-center">
                <Globe className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">
                  {isWebSearchActive ? 'Búsqueda web activa' : 'Búsqueda web'}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  Busca en internet en tiempo real
                </div>
              </div>
              {isWebSearchActive && (
                <div className="w-2 h-2 shrink-0 bg-emerald-500 rounded-full" />
              )}
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="liquid-menu-item chat-apps-menu-trigger md:hidden"
            onSelect={(event) => {
              event.preventDefault();
              setMobileAppsOpen((open) => !open);
            }}
          >
            <div className="flex items-center gap-3 w-full">
              <div className="liquid-icon w-8 h-8 shrink-0 rounded-full bg-gray-100 dark:bg-gray-900/20 flex items-center justify-center">
                <Network className="h-4 w-4 text-gray-600 dark:text-gray-300" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">Apps</div>
                <div className="truncate text-xs text-muted-foreground">
                  {activeAppsCount > 0 ? `${activeAppsCount} activa${activeAppsCount > 1 ? "s" : ""}` : "Gmail, Drive, GitHub, Spotify"}
                </div>
              </div>
              <ChevronDown className={cn("h-4 w-4 shrink-0 opacity-60 transition-transform", mobileAppsOpen && "rotate-180")} />
            </div>
          </DropdownMenuItem>
          {mobileAppsOpen && (
            <div className="chat-mobile-apps-panel md:hidden">
              {renderAppsMenuContent()}
            </div>
          )}
          <DropdownMenuSub open={appsOpen} onOpenChange={setAppsOpen}>
            <DropdownMenuSubTrigger
              className="liquid-menu-item hidden md:flex"
              onFocus={() => setAppsOpen(true)}
              onPointerEnter={() => setAppsOpen(true)}
              onClick={(e) => {
                e.preventDefault();
                setAppsOpen(true);
              }}
            >
              <div className="flex items-center gap-3 w-full">
                <div className="liquid-icon w-8 h-8 shrink-0 rounded-full bg-gray-100 dark:bg-gray-900/20 flex items-center justify-center">
                  <Network className="h-4 w-4 text-gray-600 dark:text-gray-300" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="liquid-label font-medium text-sm">Apps</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {activeAppsCount > 0 ? `${activeAppsCount} activa${activeAppsCount > 1 ? "s" : ""}` : "Gmail, Drive, GitHub, Spotify"}
                  </div>
                </div>
              </div>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent
                sideOffset={10}
                alignOffset={-4}
                collisionPadding={12}
                className="liquid-menu-surface w-64"
              >
                {renderAppsMenuContent()}
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          <DropdownMenuSeparator className="liquid-menu-separator" />
          <div className="px-2.5 pb-0.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/80">
            Generar con IA
          </div>

          {/* Voz / Audio quick action — opens Voice Studio on TTS tab */}
          <DropdownMenuItem
            className="liquid-menu-item"
            onClick={() => { handleVoiceGenerationToggle(); setIsOpen(false); }}
            disabled={isPremiumPreviewSwitchDisabled}
          >
            <div className="flex items-center gap-3 w-full">
              <div className={MEDIA_MENU_ICON_WRAP_CLASS}>
                <AudioLines className={MEDIA_MENU_ICON_GLYPH_CLASS} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">{isVoiceGenerationActive ? 'Voz activa' : 'Voz'}</div>
                <div className="truncate text-xs text-muted-foreground">
                  Texto a voz · Gemini y ElevenLabs
                </div>
              </div>
              {isVoiceGenerationActive && (
                <div className={MEDIA_MENU_DOT_CLASS} />
              )}
              {isFreePlan && (
                <Badge variant="secondary" className="text-xs">Pro</Badge>
              )}
            </div>
          </DropdownMenuItem>

          {/* Video Generation */}
          <DropdownMenuItem
            className="liquid-menu-item"
            onClick={handleVideoGenerationToggle}
            disabled={isPremiumPreviewSwitchDisabled}
          >
            <div className="flex items-center gap-3 w-full">
              <div className={MEDIA_MENU_ICON_WRAP_CLASS}>
                <Video className={MEDIA_MENU_ICON_GLYPH_CLASS} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">
                  {isVideoGenerationActive ? 'Video activo' : 'Video'}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  Crea videos con IA
                </div>
              </div>
              {isVideoGenerationActive && (
                <div className={MEDIA_MENU_DOT_CLASS} />
              )}
              {isFreePlan && (
                <Badge variant="secondary" className="text-xs">Pro</Badge>
              )}
            </div>
          </DropdownMenuItem>

          {/* Música quick action */}
          <DropdownMenuItem
            className="liquid-menu-item"
            onClick={() => { handleMusicGenerationToggle(); setIsOpen(false); }}
            disabled={isPremiumPreviewSwitchDisabled}
          >
            <div className="flex items-center gap-3 w-full">
              <div className={MEDIA_MENU_ICON_WRAP_CLASS}>
                <Music className={MEDIA_MENU_ICON_GLYPH_CLASS} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">
                  {isMusicGenerationActive ? 'Música activa' : 'Música'}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  Genera canciones con IA
                </div>
              </div>
              {isMusicGenerationActive && (
                <div className={MEDIA_MENU_DOT_CLASS} />
              )}
              {isFreePlan && (
                <Badge variant="secondary" className="text-xs">Pro</Badge>
              )}
            </div>
          </DropdownMenuItem>

          <DropdownMenuItem
            className="liquid-menu-item"
            onClick={() => {
              setIsOpen(false)
              window.setTimeout(() => openSettingsSection("capabilities"), 0)
            }}
          >
            <div className="flex items-center gap-3 w-full">
              <div className={MEDIA_MENU_ICON_WRAP_CLASS}>
                <Brain className={MEDIA_MENU_ICON_GLYPH_CLASS} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="liquid-label font-medium text-sm">Memoria</div>
                <div className="truncate text-xs text-muted-foreground">
                  {memorySettings.capabilities?.memories === false ? "Desactivada" : !automaticMemory || memoryStatus.unavailable ? "Estado no disponible" : memoryStatus.active ? `Activa · ${memoryStatus.count} ${memoryStatus.count === 1 ? "recuerdo" : "recuerdos"}` : "Lo que Sira recuerda de ti"}
                </div>
              </div>
              {automaticMemory && memoryStatus.active && (
                <span className="sira-status-pill--celeste shrink-0" data-testid="composer-memory-active" aria-label="Memoria activa">
                  <Check className="h-3 w-3" strokeWidth={2.75} aria-hidden="true" />
                  Activa
                </span>
              )}
            </div>
          </DropdownMenuItem>

        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
};
const wrapIconInSmallSquare = (icon: JSX.Element, color: string) => (
  <div className={`h-8 w-8 flex items-center justify-center rounded-md overflow-hidden`} style={{ backgroundColor: color }}>
    {icon}
  </div>
);

const getFileIcon = (file: any) => {
  const isImage = file.type?.startsWith('image/');

  if (isImage && file.url) {
    const imageUrl = resolveImageAttachmentUrl(file, process.env.NEXT_PUBLIC_IMAGE_URL)
    if (imageUrl) return (
      <NextImage unoptimized width={32} height={32} src={imageUrl}
        alt={file.name || ""} className="h-full w-full object-cover" />
    )
  }

  const extension = file.name?.split('.').pop()?.toLowerCase();

  switch (extension) {
    case 'pdf':
      return <OfficeFileIcon kind="pdf" size={32} className="h-8 w-8" title="PDF" />;
    case 'doc':
    case 'docx':
      return <OfficeFileIcon kind="word" size={32} className="h-8 w-8" title="Word" />;
    case 'xls':
    case 'xlsx':
    case 'csv':
      return <OfficeFileIcon kind="excel" size={32} className="h-8 w-8" title="Excel" />;
    case 'ppt':
    case 'pptx':
      return <OfficeFileIcon kind="powerpoint" size={32} className="h-8 w-8" title="PowerPoint" />;
    case 'txt':
      return wrapIconInSmallSquare(<FileText className="h-5 w-5 text-white" />, "#6b7280"); // grey
    case 'mp4':
    case 'avi':
    case 'mov':
    case 'wmv':
      return wrapIconInSmallSquare(<Video className="h-5 w-5 text-white" />, "#555555"); // purple
    case 'mp3':
    case 'wav':
      return wrapIconInSmallSquare(<Music className="h-5 w-5 text-white" />, "#535353"); // pink
    case 'zip':
    case 'rar':
    case '7z':
      return wrapIconInSmallSquare(<FileIcon className="h-5 w-5 text-white" />, "#b2b2b2"); // yellow
    default:
      // Every other format gets its family color (archives yellow, email
      // sky, code slate, CAD/3D teal, design rose…) so a chip reads at a glance.
      return wrapIconInSmallSquare(<FileIcon className="h-5 w-5 text-white" />, ATTACHMENT_FAMILY_COLORS[describeAttachmentKind(file).family] || "#9ca3af");
  }
};
const ATTACHMENT_FAMILY_COLORS: Partial<Record<AttachmentFamily, string>> = {
  pdf: "#4d4d4d", word: "#606060", spreadsheet: "#7f7f7f", presentation: "#727272",
  text: "#6b7280", code: "#535353", data: "#767676", image: "#555555", audio: "#535353",
  video: "#555555", archive: "#b2b2b2", ebook: "#626262", email: "#6d6d6d", calendar: "#767676",
  contact: "#767676", subtitle: "#6b7280", cad: "#606060", model3d: "#606060", design: "#4a4a4a",
  font: "#57534e", database: "#535353", executable: "#3f3f3f", "disk-image": "#3f3f3f",
};

// Human-readable byte size for attachment chips ("1,5 MB").
const formatChipBytes = (bytes: number | null | undefined): string => {
  if (!Number.isFinite(bytes as number) || (bytes as number) <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes as number;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  const rounded = value >= 100 || unit === 0 ? Math.round(value).toString() : value.toFixed(1).replace(".", ",");
  return `${rounded} ${units[unit]}`;
};

// "m:ss" / "h:mm:ss" duration label for audio/video chips.
const formatChipDuration = (seconds: number | null | undefined): string => {
  if (!Number.isFinite(seconds as number) || (seconds as number) <= 0) return "";
  const total = Math.round(seconds as number);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
};

// Mini-waveform for audio chips — normalized peaks (0..1) to bars.
const ChipWaveform = ({ peaks }: { peaks: number[] }) => (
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

type ActiveOptionsDisplayProps = {
  uploadedFiles: any[];
  removeFile: (index: number) => void;
  uploadProgress: { [key: string]: number };
  retryUpload?: (file: any) => void;
  restoreLongPasteToInput?: (file: any, index: number) => void;
  onPreviewAttachment?: (attachment: AttachmentLike, siblings: AttachmentLike[], index: number) => void;
  onFileProcessingStatusChange?: (file: any, status: FileProcessingStatus) => void;
  moveFile?: (index: number, delta: -1 | 1) => void;
}

function areActiveOptionsDisplayPropsEqual(
  prev: ActiveOptionsDisplayProps,
  next: ActiveOptionsDisplayProps,
) {
  return (
    prev.uploadedFiles === next.uploadedFiles &&
    prev.uploadProgress === next.uploadProgress &&
    prev.removeFile === next.removeFile &&
    prev.retryUpload === next.retryUpload &&
    prev.restoreLongPasteToInput === next.restoreLongPasteToInput &&
    prev.onPreviewAttachment === next.onPreviewAttachment &&
    prev.onFileProcessingStatusChange === next.onFileProcessingStatusChange &&
    prev.moveFile === next.moveFile
  )
}

// Active Options Display Component - Renders above the textarea
const ActiveOptionsDisplay = React.memo(function ActiveOptionsDisplay({
  uploadedFiles,
  removeFile,
  uploadProgress,
  retryUpload,
  restoreLongPasteToInput,
  onPreviewAttachment,
  onFileProcessingStatusChange,
  moveFile,
}: ActiveOptionsDisplayProps) {
  const tStudio = useTranslations("studio")
  const tUploads = useTranslations("composer")
  const previewedUpload = React.useRef<string | null>(null)
  // Screen-reader announcement for keyboard reordering (aria-live).
  const [reorderAnnouncement, setReorderAnnouncement] = React.useState("");
  // Inline expanded preview for "PEGADO" text-snippet chips.
  const [expandedSnippetId, setExpandedSnippetId] = React.useState<string | null>(null);
  // Viewer state — same reusable viewer used by sent-message chips, so
  // the user gets identical high-fidelity preview in both contexts.
  const [viewingIndex, setViewingIndex] = React.useState<number | null>(null);
  const viewingAttachment: AttachmentLike | null = React.useMemo(() => {
    if (viewingIndex === null) return null;
    const f = uploadedFiles[viewingIndex];
    if (!f) return null;
    return toDocumentViewerAttachmentWithProgress(f, uploadProgress);
  }, [viewingIndex, uploadedFiles, uploadProgress]);
  const viewerSiblings: AttachmentLike[] = React.useMemo(
    () => uploadedFiles.map((f: any) => toDocumentViewerAttachmentWithProgress(f, uploadProgress)),
    [uploadedFiles, uploadProgress]
  );

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    // Prewarm media always, plus small batches of uploaded documents (<= 4)
    // once they have a stable server id so opening preview is instant instead
    // of waiting on a cold LibreOffice/pdf.js fetch after the click. Large
    // folder batches stay deferred to avoid flooding conversion workers.
    const allowDocumentPrewarm = uploadedFiles.length <= 4;
    const readyAttachments = viewerSiblings.filter((attachment, index) => {
      const file = uploadedFiles[index];
      if (!file || file.status === "uploading" || file.status === "failed") return false;
      if (!attachmentHasPreviewSource(attachment)) return false;
      const isMedia = String(file.type || file.mimeType || "").startsWith("image/")
        || isAudioComposerFile(file) || isVideoComposerFile(file);
      if (isMedia) return true;
      return allowDocumentPrewarm && canOpenComposerPreview({ id: resolveUploadFileId(file), status: file.status });
    });
    if (readyAttachments.length === 0) return;

    let cancelled = false;
    const prewarm = () => {
      if (cancelled) return;
      readyAttachments.forEach((attachment) => prewarmUnifiedDocumentPreview(attachment));
    };
    // Warm immediately (micro-delay) when a single/few docs just finished uploading.
    const handle = window.setTimeout(prewarm, allowDocumentPrewarm ? 40 : 120);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [viewerSiblings, uploadedFiles]);

  if (uploadedFiles.length === 0) return null;

  return (
    <div className="composer-attachment-rail">
      {/* aria-live announcer so keyboard reordering is narrated. */}
      <span aria-live="polite" className="sr-only">{reorderAnnouncement}</span>
      <div
        role="list"
        aria-label="Archivos adjuntos"
        className="flex flex-wrap items-end gap-2"
      >
        <AnimatePresence initial={false}>
        {uploadedFiles.map((file, index) => {
          const isImage = String(file.type || file.mimeType || '').startsWith('image/');
          const fileId = file.id || file.tempId;
          const rawProgress = uploadProgress[fileId];
          const isUploading = file.status === 'uploading';
          const progress = isUploading
            ? Math.max(0, Math.min(100, rawProgress ?? 0))
            : (rawProgress || 0);
          const uploadPhaseLabel = !isUploading ? undefined
            : file.uploadPhase === "preparing" ? tUploads("uploadPreparing", { percent: file.preparedPercent })
            : file.uploadPhase === "checking" ? tUploads("uploadVerifying")
            : file.uploadPhase === "reconnecting" ? tUploads("uploadReconnecting")
            : file.uploadPhase === "completing" ? tUploads("uploadCompleting")
            : undefined
          const isFailed = file.status === 'failed';
          const reviewLabel = file.needsCopyConfirmation ? tUploads("uploadCopyReview") : undefined
          const retryLabel = reviewLabel || (file.uploadCheck ? "Comprobar subida" : "Reintentar subida");
          const longPasteMeta = getLongPasteMetadata(file);
          const imageSizeClass = uploadedFiles.length > 1 ? 'h-[4.5rem] w-[4.5rem]' : 'h-20 w-20';
          const attachment = viewerSiblings[index];
          const canPreview = !isFailed
            && !isUploading
            && canOpenComposerPreview({ id: resolveUploadFileId(file), status: file.status })
            && attachmentHasPreviewSource(attachment);
          const uploadId = resolveUploadFileId(file)
          const readyToast = "upload-ready-" + uploadId
          const announceReady = () => {
            if (!uploadId || previewedUpload.current === uploadId) return
            toast.success(tStudio("readyNotice", { name: file.name || file.originalName || tStudio("untitled") }), { id: readyToast })
          }
          const openPreview = () => {
            if (!canPreview || !attachment) return;
            if (uploadId) {
              previewedUpload.current = uploadId
              toast.dismiss(readyToast)
            }
            if (onPreviewAttachment) {
              onPreviewAttachment(attachment, viewerSiblings, index);
            } else {
              setViewingIndex(index);
            }
          };

          const chipKey = String(file.tempId || file.id || `${file.name}-${index}`);
          const isAudio = isAudioComposerFile(file);
          const isVideo = isVideoComposerFile(file);
          const isCompactDocument = !isImage && !isAudio && !isVideo && !longPasteMeta;
          const chipLabel = `${longPasteMeta?.title || file.name}, adjunto ${index + 1} de ${uploadedFiles.length}`;
          const thumbProgress = describeComposerDocumentThumb({
            uploading: isUploading,
            uploadProgress: progress,
            status: file.status,
            stage: getFileProcessingStage(file),
            error: file.processingError || file.uploadError,
          });
          const handleReorder = (delta: -1 | 1) => {
            if (!moveFile) return;
            const target = index + delta;
            if (target < 0 || target >= uploadedFiles.length) return;
            moveFile(index, delta);
            setReorderAnnouncement(`${file.name} movido a la posición ${target + 1} de ${uploadedFiles.length}`);
          };

          return (
            <motion.div
              key={chipKey}
              layout
              initial={{ opacity: 0, scale: 0.85, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.85, y: 8 }}
              transition={{ type: 'spring', stiffness: 420, damping: 30, mass: 0.7 }}
              className={cn(
                "relative text-sm",
                !isCompactDocument && "border bg-background/90",
                !isCompactDocument && (isFailed ? "border-red-300 dark:border-red-700/50" : "border-border/70"),
                isImage
                  ? `${imageSizeClass} overflow-hidden rounded-[0.9rem] p-0 shadow-sm`
                  : isCompactDocument
                    ? "w-full max-w-full min-w-0 sm:w-auto"
                    : isVideo
                      ? "w-[16.5rem] overflow-hidden rounded-[0.95rem] border-0 bg-transparent p-0 shadow-none"
                      : isAudio
                        ? "min-w-[14.5rem] max-w-[22rem] overflow-hidden rounded-2xl border-0 bg-transparent p-0 shadow-none"
                    : "flex min-h-[3.25rem] min-w-[12.5rem] max-w-[20rem] items-center gap-2.5 rounded-2xl px-3 py-2 shadow-[0_1px_2px_rgba(23,23,23,0.04)]",
                // Clickable chip — opens the unified high-fidelity viewer.
                !isCompactDocument && canPreview && "cursor-pointer hover:border-foreground/35 hover:shadow-md transition-all",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              )}
              title={isFailed
                ? `Subida fallida: ${file.uploadError || 'error'}`
                : isUploading
                  ? uploadPhaseLabel || 'Subiendo…'
                  : canPreview
                    ? (thumbProgress.busy && thumbProgress.label ? `Ver documento · ${thumbProgress.label}` : 'Ver documento')
                    : (thumbProgress.label || 'Preparando documento')}
              onClick={isCompactDocument ? undefined : openPreview}
              role="listitem"
              aria-label={chipLabel}
              tabIndex={isCompactDocument ? undefined : 0}
              onKeyDown={(e: React.KeyboardEvent) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Delete' || e.key === 'Backspace') {
                  e.preventDefault();
                  removeFile(index);
                  setReorderAnnouncement(`${file.name} eliminado`);
                  return;
                }
                if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); handleReorder(-1); return; }
                if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); handleReorder(1); return; }
                if (!canPreview) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPreview(); }
              }}
            >
              {isImage ? (
                <>
                  <div className="h-full w-full rounded-md overflow-hidden bg-gray-100 dark:bg-muted/40 flex items-center justify-center relative">
                    {file.preview ? (
                      <NextImage unoptimized width={80} height={80} src={file.preview} alt={file.name || ""}
                        className="h-full w-full object-cover" />
                    ) : getFileIcon(file)}

                    {isUploading && (
                      <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                        <div className="text-center">
                          <ThinkingIndicator size="md" className="text-white mx-auto mb-1" />
                          <span className="block max-w-16 text-white text-[10px] font-medium leading-3" aria-live="polite">
                            {uploadPhaseLabel || `${Math.round(progress)}%`}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Failed overlay — retry CTA over the thumbnail */}
                    {isFailed && retryUpload && (
                      <div className="absolute inset-0 bg-red-900/55 flex flex-col items-center justify-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 rounded-full bg-white/95 hover:bg-white text-red-600"
                          onClick={(e) => { e.stopPropagation(); retryUpload(file); }}
                          disabled={Boolean(file.checkingUpload)} title={retryLabel}
                          aria-label={retryLabel}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                        <span className="text-[9.5px] text-white font-medium">{reviewLabel ? tUploads("uploadCopyShort") : file.uploadCheck ? "Comprobar" : "Reintentar"}</span>
                      </div>
                    )}
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    className="absolute top-1 right-1 h-6 w-6 p-0 bg-white dark:bg-background rounded-full shadow-md flex items-center justify-center hover:bg-gray-100"
                    onClick={(e) => { e.stopPropagation(); removeFile(index); }}
                    title={isUploading ? "Cancelar subida" : "Quitar"}
                    aria-label={isUploading ? "Cancelar subida" : "Quitar archivo"}
                  >
                    <X className="h-4 w-4 text-gray-600 dark:text-foreground" />
                  </Button>
                </>
              ) : isCompactDocument ? (
                <>
                  <FileProcessingStatusSync
                    fileId={isUploading ? null : resolveUploadFileId(file)}
                    onReady={announceReady}
                    onStatusChange={(status) => onFileProcessingStatusChange?.(file, status)}
                  />
                  <ComposerDocumentRow
                    name={file.name || file.originalName || "Documento"}
                    mimeType={file.type || file.mimeType}
                    details={[getAttachmentRelativePath(file), describeAttachmentKind(file).label, formatChipBytes(file.size)].filter(Boolean).join(" · ")}
                    uploading={isUploading}
                    progress={uploadPhaseLabel ? { ...thumbProgress, label: uploadPhaseLabel } : thumbProgress}
                    canPreview={canPreview}
                    onOpen={openPreview}
                    onRemove={() => removeFile(index)}
                    onRetry={retryUpload ? () => retryUpload(file) : undefined}
                    reviewLabel={reviewLabel}
                    checkOnly={file.uploadCheck}
                    checking={file.checkingUpload}
                    onKeyDown={(event) => {
                      if (event.key === "Delete" || event.key === "Backspace") {
                        event.preventDefault();
                        removeFile(index);
                        setReorderAnnouncement(`${file.name} eliminado`);
                      } else if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowUp")) {
                        event.preventDefault();
                        handleReorder(-1);
                      } else if (event.altKey && (event.key === "ArrowRight" || event.key === "ArrowDown")) {
                        event.preventDefault();
                        handleReorder(1);
                      }
                    }}
                  />
                </>
              ) : isVideo ? (
                <>
                  <ChatVideoPlayer
                    src={resolveComposerMediaSrc(file)}
                    file={getAttachmentLocalFile(file)}
                    poster={file.mediaMeta?.thumbnailDataUrl || file.thumbnailUrl || null}
                    title={file.name || "video"}
                    durationSeconds={file.mediaMeta?.durationSeconds}
                    variant="composer"
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="absolute top-1 right-1 z-30 h-6 w-6 p-0 bg-white dark:bg-background rounded-full shadow-md flex items-center justify-center hover:bg-gray-100"
                    onClick={(e) => { e.stopPropagation(); removeFile(index); }}
                    title={isUploading ? "Cancelar subida" : "Quitar"}
                    aria-label={isUploading ? "Cancelar subida" : "Quitar archivo"}
                  >
                    <X className="h-4 w-4 text-gray-600 dark:text-foreground" />
                  </Button>
                </>
              ) : isAudio ? (
                <>
                  <ChatAudioPlayer
                    src={resolveComposerMediaSrc(file)}
                    file={getAttachmentLocalFile(file)}
                    title={file.name || "audio"}
                    durationSeconds={getAudioMediaMeta(file)?.durationSeconds}
                    peaks={getAudioMediaMeta(file)?.peaks}
                    variant="composer"
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="absolute top-1 right-1 z-30 h-6 w-6 p-0 bg-white dark:bg-background rounded-full shadow-md flex items-center justify-center hover:bg-gray-100"
                    onClick={(e) => { e.stopPropagation(); removeFile(index); }}
                    title={isUploading ? "Cancelar subida" : "Quitar"}
                    aria-label={isUploading ? "Cancelar subida" : "Quitar archivo"}
                  >
                    <X className="h-4 w-4 text-gray-600 dark:text-foreground" />
                  </Button>
                </>
              ) : (
                <>
                  {getFileIcon(file)}
                  <div className="flex flex-col flex-1 min-w-0">
                    <span className={`truncate font-medium text-[13px] ${isFailed ? 'text-red-600 dark:text-red-400' : ''}`}>
                      {longPasteMeta && (
                        <span className="mr-1.5 inline-flex items-center rounded bg-muted px-1 py-px align-middle text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Pegado
                        </span>
                      )}
                      {longPasteMeta?.title || file.name}
                    </span>
                    {/* Secondary metadata line — readable size + media details. */}
                    {!longPasteMeta && !isFailed && (
                      <span className="mt-0.5 flex items-center gap-1.5 text-[10.5px] leading-tight text-muted-foreground">
                        {isAudio && Array.isArray(file.mediaMeta?.peaks) && file.mediaMeta.peaks.length > 0 && (
                          <ChipWaveform peaks={file.mediaMeta.peaks} />
                        )}
                        {isAudio && formatChipDuration(file.mediaMeta?.durationSeconds) && (
                          <span className="tabular-nums">{formatChipDuration(file.mediaMeta?.durationSeconds)}</span>
                        )}
                        {!isAudio && (
                          <span data-testid="composer-chip-kind">{describeAttachmentKind(file).label}</span>
                        )}
                        {formatChipBytes(file.size) && (
                          <>
                            {!isAudio && <span aria-hidden>·</span>}
                            <span className="tabular-nums">{formatChipBytes(file.size)}</span>
                          </>
                        )}
                        {!describeAttachmentKind(file).readable && (
                          <>
                            <span aria-hidden>·</span>
                            <span title="Se adjunta completo; SiraGPT conoce su nombre, tipo y tamaño, pero no extrae texto de este formato.">
                              sin vista de texto
                            </span>
                          </>
                        )}
                      </span>
                    )}
                    {longPasteMeta && !isUploading && !isFailed && (
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] leading-tight text-muted-foreground">
                        {/* Solid stats so the user can verify the
                            paste was captured fully — char/word count
                            + detected content kind. Without these the
                            chip reads as a blob with no provenance. */}
                        <span className="tabular-nums">
                          {Intl.NumberFormat('es').format(longPasteMeta.originalCharCount || 0)} car.
                        </span>
                        {longPasteMeta.originalWordCount > 0 && (
                          <>
                            <span aria-hidden>·</span>
                            <span className="tabular-nums">
                              {Intl.NumberFormat('es').format(longPasteMeta.originalWordCount)} pal.
                            </span>
                          </>
                        )}
                        {longPasteMeta.contentKind && longPasteMeta.contentKind !== 'prose' && (
                          <>
                            <span aria-hidden>·</span>
                            <span className="uppercase tracking-wider text-[10px]">
                              {longPasteMeta.contentKind}
                            </span>
                          </>
                        )}
                        <button
                          type="button"
                          className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedSnippetId((cur) => (cur === chipKey ? null : chipKey));
                          }}
                          aria-expanded={expandedSnippetId === chipKey}
                          aria-label={expandedSnippetId === chipKey ? "Contraer vista previa del texto pegado" : "Expandir vista previa del texto pegado"}
                          title={expandedSnippetId === chipKey ? "Contraer" : "Expandir"}
                        >
                          {expandedSnippetId === chipKey ? "Contraer ▴" : "Expandir ▾"}
                        </button>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 underline-offset-2 hover:bg-muted/60 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                          onClick={(e) => {
                            e.stopPropagation();
                            restoreLongPasteToInput?.(file, index);
                          }}
                          aria-label="Restaurar el texto al campo del composer"
                          title="Restaurar al campo de texto"
                        >
                          Restaurar ↩
                        </button>
                      </div>
                    )}
                    {longPasteMeta && expandedSnippetId === chipKey && (
                      <pre className="mt-1.5 max-h-36 max-w-[340px] overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/50 bg-muted/30 px-2 py-1.5 font-sans text-[11.5px] leading-snug text-foreground/85">
                        {longPasteMeta.preview || longPasteMeta.text?.slice(0, 700)}
                        {(longPasteMeta.originalCharCount || 0) > 700 && (
                          <span className="text-muted-foreground">{"\n"}… ({Intl.NumberFormat('es').format(longPasteMeta.originalCharCount)} caracteres en total)</span>
                        )}
                      </pre>
                    )}
                    {/* The "PEGADO" card renders no progress bar, but it still
                        needs the headless poller: without it the chip stays
                        "processing" after the backend is ready and the send
                        button keeps asking to wait for the file. */}
                    {!isFailed && longPasteMeta && !isUploading && file.id && (
                      <FileProcessingStatusSync
                        fileId={file.id}
                        onStatusChange={(status) => onFileProcessingStatusChange?.(file, status)}
                      />
                    )}
                    {!isFailed && !longPasteMeta && (isUploading || file.id) && (
                      <div className="mt-1">
                        <FileUploadProgress
                          uploading={isUploading}
                          uploadProgress={progress}
                          fileId={file.id}
                          onReady={announceReady}
                          onStatusChange={(status) => onFileProcessingStatusChange?.(file, status)}
                        />
                      </div>
                    )}
                    {isFailed && (
                      <span className="text-[10px] text-red-500 dark:text-red-400 mt-0.5 truncate">
                        {file.uploadError || 'Error de subida'}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 ml-1">
                    {isFailed && retryUpload && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-5 w-5 p-0 hover:bg-red-500/10 rounded-full text-red-600 dark:text-red-400"
                        onClick={(e) => { e.stopPropagation(); retryUpload(file); }}
                        disabled={Boolean(file.checkingUpload)} title={retryLabel}
                        aria-label={retryLabel}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-5 w-5 p-0 hover:bg-gray-200 dark:hover:bg-muted rounded-full"
                      onClick={(e) => { e.stopPropagation(); removeFile(index); }}
                      title={isUploading ? "Cancelar subida" : "Quitar"}
                      aria-label={isUploading ? "Cancelar subida" : "Quitar archivo"}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </>
              )}
              {(isAudio || isVideo) && (
                <div className="flex min-h-7 items-center justify-between gap-2 px-2 py-1 text-[11px] text-muted-foreground" data-testid="media-attachment-status" aria-live="polite">
                  <span className="min-w-0 truncate" title={isFailed ? (file.processingError || file.uploadError || "No se pudo transcribir") : undefined}>
                    {isUploading ? (uploadPhaseLabel || (progress > 0 ? `Subiendo ${progress}%` : "En cola de subida"))
                      : isFailed ? (file.uploadCheck || reviewLabel ? (file.checkingUpload ? "Comprobando…" : "Sin confirmar") :
                        resolveUploadFileId(file) ? "No se pudo transcribir" : "Subida fallida")
                      : isActiveProcessingStage(getFileProcessingStage(file)) || file.status === "processing" ? (describeMediaTranscriptionProgress(file.processingProgress) || "Transcribiendo…")
                      : "Listo para analizar"}
                  </span>
                  {isFailed && retryUpload && <button type="button" className="shrink-0 underline underline-offset-2" onClick={(e) => { e.stopPropagation(); retryUpload(file); }} disabled={Boolean(file.checkingUpload)} aria-label={`${reviewLabel || (file.uploadCheck ? "Comprobar subida de" : "Reintentar")} ${file.name}`}>{reviewLabel ? tUploads("uploadCopyShort") : file.uploadCheck ? "Comprobar" : "Reintentar"}</button>}
                </div>
              )}
            </motion.div>
          );
        })}
        </AnimatePresence>
      </div>
      <UnifiedDocumentViewer
        open={viewingIndex !== null}
        onClose={() => setViewingIndex(null)}
        attachment={viewingAttachment}
        siblings={viewerSiblings}
        onNavigate={(next) => {
          const newIdx = viewerSiblings.findIndex(s => s === next);
          if (newIdx >= 0) setViewingIndex(newIdx);
        }}
      />
    </div>
  );
}, areActiveOptionsDisplayPropsEqual);
// Active Tools Display Component - Shows INSIDE the textarea at the bottom
const ActiveToolsDisplay = ({
  isWorkModeActive,
  setIsWorkModeActive,
  isWebSearchActive,
  setIsWebSearchActive,
  isImageGenerationActive,
  setIsImageGenerationActive,
  isGeneratingImage = false,
  selectedImageAspectRatio,
  setSelectedImageAspectRatio,
  selectedImageQuality,
  setSelectedImageQuality,
  selectedImageCount,
  setSelectedImageCount,
  selectedImageModel,
  setSelectedImageModel,
  isVoiceGenerationActive,
  setIsVoiceGenerationActive,
  isGeneratingVoice = false,
  selectedVoiceModel,
  setSelectedVoiceModel,
  selectedVoiceLanguage,
  setSelectedVoiceLanguage,
  selectedVoiceAccent,
  setSelectedVoiceAccent,
  selectedVoiceStability,
  setSelectedVoiceStability,
  selectedVoiceEffect,
  setSelectedVoiceEffect,
  onOpenVoiceCatalog,
  selectedVoiceName,
  onOpenVoiceStudio,
  selectedSiraVoiceName,
  isMusicGenerationActive,
  setIsMusicGenerationActive,
  selectedMusicModel,
  setSelectedMusicModel,
  selectedMusicStyle,
  setSelectedMusicStyle,
  selectedMusicMood,
  setSelectedMusicMood,
  selectedMusicDuration,
  setSelectedMusicDuration,
  selectedMusicInfluence,
  setSelectedMusicInfluence,
  selectedMusicEffect,
  setSelectedMusicEffect,
  setShowAudioPanel,
  setAudioTab,
  isVideoGenerationActive,
  setIsVideoGenerationActive,
  selectedVideoResolution,
  setSelectedVideoResolution,
  selectedVideoAspectRatio,
  setSelectedVideoAspectRatio,
  selectedVideoDuration,
  setSelectedVideoDuration,
  selectedVideoAudio,
  setSelectedVideoAudio,
  selectedVideoModel,
  setSelectedVideoModel,
  isComputerUseActive,
  setIsComputerUseActive,
  computerUseAppMode,
  setComputerUseAppMode,
  computerUseStatus,
  isGmailActive,
  setIsGmailActive,
  isGoogleCalendarActive,
  setIsGoogleCalendarActive,
  isGoogleDriveActive,
  setIsGoogleDriveActive,
  isSpotifyActive,
  setIsSpotifyActive,
  isWordConnectorActive,
  setIsWordConnectorActive,
  isExcelConnectorActive,
  setIsExcelConnectorActive,
  selectedModel,
  setSelectedModel,
  availableModels,
  setSelectedProvider,
  chatType,
  setChatType,
  onVideoGenerationClose,
  composerSkills = null,

  handleComputerUseToggle,
  handleGmailToggle,
  handleGoogleCalendarToggle,
  handleGoogleDriveToggle,
  handleSpotifyToggle,
  handleWordConnectorToggle,
  handleExcelConnectorToggle
}: {
  isWorkModeActive: boolean;
  setIsWorkModeActive: (value: boolean) => void;
  isWebSearchActive: boolean;
  setIsWebSearchActive: (value: boolean) => void;
  isImageGenerationActive: boolean;
  setIsImageGenerationActive: (value: boolean) => void;
  isGeneratingImage?: boolean;
  selectedImageAspectRatio: ImageAspectRatio;
  setSelectedImageAspectRatio: (ratio: ImageAspectRatio) => void;
  selectedImageQuality: ImageQuality;
  setSelectedImageQuality: (quality: ImageQuality) => void;
  selectedImageCount: ImageGenerationCount;
  setSelectedImageCount: (count: ImageGenerationCount) => void;
  selectedImageModel: string;
  setSelectedImageModel: (model: string) => void;
  isVoiceGenerationActive: boolean;
  setIsVoiceGenerationActive: (value: boolean) => void;
  isGeneratingVoice?: boolean;
  selectedVoiceModel: VoiceModel;
  setSelectedVoiceModel: (model: VoiceModel) => void;
  selectedVoiceLanguage: VoiceLanguage;
  setSelectedVoiceLanguage: (language: VoiceLanguage) => void;
  selectedVoiceAccent: VoiceAccent;
  setSelectedVoiceAccent: (accent: VoiceAccent) => void;
  selectedVoiceStability: number;
  setSelectedVoiceStability: (stability: number) => void;
  selectedVoiceEffect: VoiceEffect;
  setSelectedVoiceEffect: (effect: VoiceEffect) => void;
  onOpenVoiceCatalog: () => void;
  selectedVoiceName?: string | null;
  onOpenVoiceStudio: (tab?: "voices" | "dub" | "transcribe" | "audiobook" | "jobs") => void;
  selectedSiraVoiceName?: string | null;
  isMusicGenerationActive: boolean;
  setIsMusicGenerationActive: (value: boolean) => void;
  selectedMusicModel: MusicModel;
  setSelectedMusicModel: (model: MusicModel) => void;
  selectedMusicStyle: MusicStyle;
  setSelectedMusicStyle: (style: MusicStyle) => void;
  selectedMusicMood: MusicMood;
  setSelectedMusicMood: (mood: MusicMood) => void;
  selectedMusicDuration: number;
  setSelectedMusicDuration: (duration: number) => void;
  selectedMusicInfluence: number;
  setSelectedMusicInfluence: (influence: number) => void;
  selectedMusicEffect: MusicEffect;
  setSelectedMusicEffect: (effect: MusicEffect) => void;
  setShowAudioPanel: (value: boolean) => void;
  setAudioTab: (tab: 'tts' | 'stt' | 'music' | 'video') => void;
  isVideoGenerationActive: boolean;
  setIsVideoGenerationActive: (value: boolean) => void;
  selectedVideoResolution: VideoResolution;
  setSelectedVideoResolution: (resolution: VideoResolution) => void;
  selectedVideoAspectRatio: VideoAspectRatio;
  setSelectedVideoAspectRatio: (ratio: VideoAspectRatio) => void;
  selectedVideoDuration: VideoDuration;
  setSelectedVideoDuration: (duration: VideoDuration) => void;
  selectedVideoAudio: boolean;
  setSelectedVideoAudio: (enabled: boolean) => void;
  selectedVideoModel: string;
  setSelectedVideoModel: (model: string) => void;
  isComputerUseActive: boolean;
  setIsComputerUseActive: (value: boolean) => void;
  computerUseAppMode: ComputerUseAppMode | null;
  setComputerUseAppMode: (mode: ComputerUseAppMode | null) => void;
  computerUseStatus: 'idle' | 'running' | 'completed' | 'error';
  isGmailActive: boolean;
  setIsGmailActive: (value: boolean) => void;
  isGoogleCalendarActive: boolean;
  setIsGoogleCalendarActive: (value: boolean) => void;
  isGoogleDriveActive: boolean;
  setIsGoogleDriveActive: (value: boolean) => void;
  isSpotifyActive: boolean;
  setIsSpotifyActive: (value: boolean) => void;
  isWordConnectorActive: boolean;
  setIsWordConnectorActive: (value: boolean) => void;
  isExcelConnectorActive: boolean;
  setIsExcelConnectorActive: (value: boolean) => void;
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  availableModels: any[];
  setSelectedProvider: (provider: string) => void;
  chatType: string;
  setChatType: (type: any) => void;
  onVideoGenerationClose?: () => void;
  /** Agent Skills picked for the next message («+ → Skills»). */
  composerSkills?: ComposerSkills | null;

  handleComputerUseToggle: () => void;
  handleGmailToggle: () => void;
  handleGoogleCalendarToggle: () => void;
  handleGoogleDriveToggle: () => void;
  handleSpotifyToggle: () => void;
  handleWordConnectorToggle: () => void;
  handleExcelConnectorToggle: () => void;
}) => {
  const [showAllImageRatios, setShowAllImageRatios] = React.useState(false);
  const [showAllVideoRatios, setShowAllVideoRatios] = React.useState(false);
  const activeComputerUseMode = computerUseAppMode || "computer";
  const computerUseAppMeta: Record<ComputerUseAppMode, { label: string; icon: JSX.Element }> = {
    browser: { label: "Navegador", icon: <AppWindow className="h-4 w-4" /> },
    chrome: { label: "Chrome", icon: <Chrome className="h-4 w-4" /> },
    computer: { label: "Computadora", icon: <Monitor className="h-4 w-4" /> },
  };
  const computerUseStatusClass =
    computerUseStatus === "running" ? "bg-green-500 animate-pulse" :
      computerUseStatus === "completed" ? "bg-blue-500" :
        computerUseStatus === "error" ? "bg-red-500" : "bg-gray-400";
  const activeComputerUseIcon = (
    <span className="relative inline-flex h-4 w-4 items-center justify-center">
      {computerUseAppMeta[activeComputerUseMode].icon}
      <span className={cn("absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full ring-1 ring-background", computerUseStatusClass)} />
    </span>
  );
  const activeConnectors = [
    isGmailActive && { id: 'gmail', label: 'Gmail', icon: <NextImage unoptimized width={16} height={16} src="/icons/google.png" alt="Gmail" className="h-4 w-4" /> },
    isGoogleCalendarActive && { id: 'calendar', label: 'Calendar', icon: <NextImage unoptimized width={16} height={16} src="/icons/google-calendar.png" alt="Google Calendar" className="h-4 w-4" /> },
    isGoogleDriveActive && { id: 'drive', label: 'Drive', icon: <NextImage unoptimized width={16} height={16} src="/icons/google-drive.png" alt="Google Drive" className="h-4 w-4" /> },
    isSpotifyActive && { id: 'spotify', label: 'Spotify', icon: <NextImage unoptimized width={16} height={16} src="/icons/spotify.png" alt="Spotify" className="h-4 w-4" /> },
    isWordConnectorActive && { id: 'word', label: 'Word', icon: <OfficeFileIcon kind="word" size={16} className="h-4 w-4" title="Word" /> },
    isExcelConnectorActive && { id: 'excel', label: 'Excel', icon: <OfficeFileIcon kind="excel" size={16} className="h-4 w-4" title="Excel" /> },
    isComputerUseActive && { id: `computer-use-${activeComputerUseMode}`, label: computerUseAppMeta[activeComputerUseMode].label, icon: activeComputerUseIcon },
  ].filter(Boolean) as { id: string; label: string; icon: JSX.Element }[];

  const hasConnectors = activeConnectors.length > 0;
  const hasOtherTools = isWorkModeActive || isImageGenerationActive || isVoiceGenerationActive || isMusicGenerationActive || isVideoGenerationActive || isWebSearchActive;
  const hasThesis = chatType === 'thesis';
  const visibleImageAspectRatioOptions = React.useMemo(
    () => IMAGE_ASPECT_RATIO_OPTIONS.filter(option => showAllImageRatios || option.visibleByDefault || option.value === selectedImageAspectRatio),
    [selectedImageAspectRatio, showAllImageRatios]
  );
  const hiddenImageAspectRatioCount = IMAGE_ASPECT_RATIO_OPTIONS.filter(option => !option.visibleByDefault).length;


  // Remove a single connector chip (mirrors the direct-setter approach of
  // handleCloseAllConnectors so it never triggers a disconnect side-effect).
  const removeConnector = (id: string) => {
    if (id === 'gmail') setIsGmailActive(false);
    else if (id === 'calendar') setIsGoogleCalendarActive(false);
    else if (id === 'drive') setIsGoogleDriveActive(false);
    else if (id === 'spotify') setIsSpotifyActive(false);
    else if (id === 'word') setIsWordConnectorActive(false);
    else if (id === 'excel') setIsExcelConnectorActive(false);
    else if (id.startsWith('computer-use')) { setIsComputerUseActive(false); setComputerUseAppMode(null); }
  };



  const handleImageGenerationClose = () => {
    if (isGeneratingImage) return;
    setIsImageGenerationActive(false);
    setChatType('text');
  };

  const handleVoiceGenerationClose = () => {
    if (isGeneratingVoice) return;
    setIsVoiceGenerationActive(false);
    setChatType('text');
  };

  const handleMusicGenerationClose = () => {
    setIsMusicGenerationActive(false);
    setShowAudioPanel(false);
    setChatType('text');
  };

  const handleVideoGenerationClose = () => {
    onVideoGenerationClose?.();
    setIsVideoGenerationActive(false);
    setChatType('text');
  };

  const handleWebSearchClose = () => {
    setIsWebSearchActive(false);
    setChatType('text');
  };


  const handleThesisClose = () => {
    setChatType('text');
  };

  const mediaModelOptions = React.useMemo(() => {
    const models = Array.isArray(availableModels) ? availableModels : [];
    const pickByKind = (kind: "image" | "video" | "voice" | "music") => {
      // Video: admin catalog only (type=VIDEO + isActive). Hidden/unknown = omit.
      // Voice: the backend answers the Voz chip with AUDIO (TTS) rows — the
      // VOICE alias never survives Prisma — so both shapes count as voice.
      const predicate = kind === "image"
        ? isImageModelEntry
        : kind === "video"
          ? isAdminVisibleVideoModel
          : kind === "voice"
            ? (model: any) => (model?.type === "VOICE" || model?.type === "AUDIO") && model?.isActive === true
            : (model: any) => model?.type === kind.toUpperCase() && model?.isActive === true;
      return models.filter(predicate);
    };
    const normalize = (model: any) => ({
      name: model.name,
      displayName: model.displayName || model.name,
      provider: model.provider || null,
      iconName: resolveModelIconName(model),
      mode: model?.apiData?.fal?.mode || model?.pricing?.mode || null,
      qualityTier: model?.apiData?.fal?.qualityTier || model?.pricing?.qualityTier || null,
    });

    const imageModels = pickByKind("image").map(normalize);
    const videoModels = pickByKind("video").map(normalize);
    const voiceModels = pickByKind("voice").map(normalize);
    const musicModels = pickByKind("music").map(normalize);

    return {
      image: imageModels,
      video: videoModels,
      voice: voiceModels,
      music: musicModels,
    };
  }, [availableModels]);

  React.useEffect(() => {
    if (!isImageGenerationActive) return;
    const imageOptions = mediaModelOptions.image;
    if (!imageOptions.length) {
      // Keep the existing choice during a catalog refresh; sending validates it.
      return;
    }
    if (!selectedImageModel) {
      setSelectedImageModel(imageOptions[0].name);
    }
  }, [isImageGenerationActive, mediaModelOptions.image, selectedImageModel, setSelectedImageModel]);

  React.useEffect(() => {
    if (!isVideoGenerationActive) return;
    const videoOptions = mediaModelOptions.video;
    if (!videoOptions.length) {
      if (selectedVideoModel) setSelectedVideoModel("");
      return;
    }
    if (!videoOptions.some((option: any) => option.name === selectedVideoModel)) {
      setSelectedVideoModel(videoOptions[0].name);
    }
  }, [isVideoGenerationActive, mediaModelOptions.video, selectedVideoModel, setSelectedVideoModel]);

  React.useEffect(() => {
    if (!isVoiceGenerationActive) return;
    const voiceOptions = mediaModelOptions.voice;
    if (!voiceOptions.length) {
      if (selectedVoiceModel) setSelectedVoiceModel("" as VoiceModel);
      return;
    }
    if (!voiceOptions.some((option: any) => option.name === selectedVoiceModel)) {
      setSelectedVoiceModel(voiceOptions[0].name as VoiceModel);
    }
  }, [isVoiceGenerationActive, mediaModelOptions.voice, selectedVoiceModel, setSelectedVoiceModel]);

  React.useEffect(() => {
    if (!isMusicGenerationActive) return;
    const musicOptions = mediaModelOptions.music;
    if (!musicOptions.length) {
      if (selectedMusicModel) setSelectedMusicModel("" as MusicModel);
      return;
    }
    if (!musicOptions.some((option: any) => option.name === selectedMusicModel)) {
      setSelectedMusicModel(musicOptions[0].name as MusicModel);
    }
  }, [isMusicGenerationActive, mediaModelOptions.music, selectedMusicModel, setSelectedMusicModel]);

  React.useEffect(() => {
    const fal = (availableModels || []).find((model: any) => model?.name === selectedVideoModel)?.apiData?.fal
    const durationSpec = resolveVideoDurationSpec(selectedVideoModel, fal)
    const next = clampVideoDuration(selectedVideoDuration, durationSpec, undefined, selectedVideoResolution)
    if (next != null && next !== selectedVideoDuration) setSelectedVideoDuration(next)
  }, [availableModels, selectedVideoModel, selectedVideoDuration, selectedVideoResolution, setSelectedVideoDuration]);

  // Activate a model chosen from the floating fal.ai model gallery (mounted at
  // the page level, decoupled from this composer). Image/video map onto the
  // string-based pickers; audio/3d selections only surface the launcher toast.
  React.useEffect(() => {
    const handler = (e: Event) => {
      const model = (e as CustomEvent).detail as { id?: string; group?: string } | undefined;
      if (!model || !model.id) return;
      if (model.group === "image") setSelectedImageModel(model.id);
      else if (model.group === "video") {
        // Hidden/disabled admin VIDEO rows must not become selectable via the gallery.
        const allowed = (Array.isArray(availableModels) ? availableModels : []).some(
          (entry: any) => isAdminVisibleVideoModel(entry) && String(entry?.name || "") === model.id,
        );
        if (allowed) setSelectedVideoModel(model.id);
      }
    };
    window.addEventListener("siragpt:fal-model-selected", handler as EventListener);
    return () => window.removeEventListener("siragpt:fal-model-selected", handler as EventListener);
  }, [availableModels, setSelectedImageModel, setSelectedVideoModel]);

  const renderMediaModelPicker = (
    tool: "image" | "voice" | "music" | "video",
    value: string,
    onChange: (name: string, provider?: string | null) => void,
  ) => {
    const options = mediaModelOptions[tool];
    const selected = options.find((option: any) => option.name === value) || options[0];
    const label = selected
      ? brandModelLabel(selected)
      : "Sin modelos activos";
    const disabled = options.length === 0;

    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="media-model-trigger group/media-model relative isolate h-7 sm:h-8 max-w-[200px] sm:max-w-[300px] shrink-0 gap-1 sm:gap-1.5 overflow-hidden rounded-full px-2 sm:px-3 py-0 text-[12px] sm:text-[14px] font-semibold"
            aria-label={`Seleccionar modelo de ${tool}`}
            title={`Modelo: ${label}${selected?.provider ? ` · ${selected.provider}` : ""}`}
            disabled={disabled}
            data-media-tool={tool}
          >
            <span className="pointer-events-none absolute inset-y-[-55%] left-[-65%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/70 to-transparent opacity-0 blur-sm transition-all duration-700 group-hover/media-model:left-[92%] group-hover/media-model:opacity-100 dark:via-white/20" />
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
              <IconProvider name={selected?.iconName || "Bot"} size={16} />
            </span>
            <span className="min-w-0 truncate max-w-[60px] sm:max-w-[200px]" title={label}>{label}</span>
            {!disabled && <ChevronDown className="h-3.5 sm:h-4 w-3.5 sm:w-4 shrink-0 opacity-60" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          sideOffset={8}
          collisionPadding={12}
          className="liquid-menu-surface media-model-menu w-[min(calc(100vw-1rem),18rem)] overflow-hidden"
          data-media-tool={tool}
          style={{ maxHeight: "min(60dvh, 360px)" }}
        >
          {options.length > 0 ? (
            <div className="media-model-scroll overflow-y-auto" style={{ maxHeight: "calc(min(60dvh, 360px) - 0.75rem)" }}>
              <div className="flex flex-col gap-0.5">
                {options.map((option: any) => (
                  <DropdownMenuItem
                    key={option.name}
                    className="media-model-item gap-2"
                    onClick={() => onChange(option.name, option.provider)}
                    data-selected={option.name === value ? "true" : undefined}
                    data-media-tool={tool}
                  >
                    <span className="media-model-logo-chip">
                      <IconProvider name={option.iconName || "Bot"} size={17} className="shrink-0" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold leading-4 text-zinc-900 dark:text-white/92" title={brandModelLabel(option)}>{brandModelLabel(option)}</span>
                      <span className="block truncate text-[10.5px] font-medium leading-3 text-zinc-500 dark:text-white/62" title={[option.provider, option.qualityTier, option.mode].filter(Boolean).join(" / ") || "Modelo"}>
                        {[option.provider, option.qualityTier, option.mode].filter(Boolean).join(" / ") || "Modelo"}
                      </span>
                    </span>
                    {option.name === value && <Check className="h-3.5 w-3.5 shrink-0 opacity-80" />}
                  </DropdownMenuItem>
                ))}
              </div>
            </div>
          ) : (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">Activa modelos en Admin Models</div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const hasSkills = Boolean(composerSkills && composerSkills.selected.length > 0);
  if (!hasConnectors && !hasOtherTools && !hasThesis && !hasSkills) return null;


  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
      <SkillChips skills={composerSkills} />
      {activeConnectors.map((c) => (
        <span
          key={c.id}
          className="chat-active-apps-chip inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-background/80 py-0 pl-2.5 pr-1.5 text-xs font-medium text-foreground shadow-sm"
        >
          <span className="grid h-4 w-4 shrink-0 place-items-center">{c.icon}</span>
          <span className="max-w-[100px] truncate">{c.label}</span>
          <button
            type="button"
            onClick={() => removeConnector(c.id)}
            aria-label={`Quitar ${c.label}`}
            title={`Quitar ${c.label}`}
            className="ml-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      {isWorkModeActive && (
        <div className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-red-200 bg-red-50 py-0 pl-2.5 pr-1.5 text-xs font-medium text-red-700 dark:border-red-900/70 dark:bg-red-950/35 dark:text-red-300">
          <BriefcaseBusiness className="h-3.5 w-3.5 shrink-0" />
          <span>Trabajo</span>
          <button
            type="button"
            onClick={() => setIsWorkModeActive(false)}
            aria-label="Cerrar modo Trabajo"
            title="Cerrar modo Trabajo"
            className="ml-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full transition-colors hover:bg-red-100 dark:hover:bg-red-900/50"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      {isWebSearchActive && (
        <div
          className="group/web-search-tool flex h-8 w-8 items-center justify-center overflow-hidden rounded-full border border-green-200 bg-green-100 px-0 text-xs text-green-700 transition-[width,padding,box-shadow] duration-300 ease-out hover:w-[120px] hover:justify-start hover:px-2 hover:shadow-sm focus-within:w-[120px] focus-within:justify-start focus-within:px-2 focus-within:shadow-sm dark:border-green-800 dark:bg-green-900/20 dark:text-green-300"
          aria-label="Búsqueda web activa. Pasa el cursor para cerrar."
        >
          <Globe className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" />
          <span className="ml-0 max-w-0 overflow-hidden whitespace-nowrap font-medium opacity-0 transition-all duration-250 ease-out group-hover/web-search-tool:ml-1.5 group-hover/web-search-tool:max-w-[86px] group-hover/web-search-tool:opacity-100 group-focus-within/web-search-tool:ml-1.5 group-focus-within/web-search-tool:max-w-[86px] group-focus-within/web-search-tool:opacity-100">
            Búsqueda web
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-0 h-4 w-0 shrink-0 overflow-hidden rounded-full p-0 opacity-0 transition-all duration-250 ease-out hover:bg-green-200 group-hover/web-search-tool:ml-1 group-hover/web-search-tool:w-4 group-hover/web-search-tool:opacity-100 group-focus-within/web-search-tool:ml-1 group-focus-within/web-search-tool:w-4 group-focus-within/web-search-tool:opacity-100 dark:hover:bg-green-800/30"
            onClick={handleWebSearchClose}
            aria-label="Cerrar búsqueda web"
            title="Cerrar búsqueda web"
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      )}
      {isImageGenerationActive && (
        <>
          <div
            data-testid="imagenes-mode-chip"
            className={mediaModeChipChrome("image").className}
          >
            <span className="image-liquid-chip__wave" />
            <span className="image-liquid-chip__gloss" />
            <span className="image-liquid-chip__pulse" />
            <span className="image-liquid-chip__spark" />
            <Palette className="image-liquid-chip__icon relative z-10 h-4 w-4" />
            <span className="relative z-10 text-[12px] sm:text-[14px]">Imágenes</span>
            {isGeneratingImage && <span className="image-liquid-chip__status relative z-10 h-1.5 w-1.5 rounded-full animate-pulse" />}
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                MEDIA_MODE_CHIP_CLOSE_CLASS,
                isGeneratingImage
                  ? "opacity-45 cursor-not-allowed"
                  : ""
              )}
              onClick={handleImageGenerationClose}
              disabled={isGeneratingImage}
              title={isGeneratingImage ? "La herramienta sigue activa durante la generación" : "Cerrar imágenes"}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {renderMediaModelPicker("image", selectedImageModel, (name, provider) => {
            setSelectedImageModel(name);
            track("model.selected", { model: name, provider: provider || null, surface: "image-tool-picker" });
          })}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="group/ratio-trigger relative isolate h-7 sm:h-8 shrink-0 gap-1 sm:gap-1.5 overflow-hidden rounded-full border border-zinc-200/78 bg-white/84 px-2 sm:px-3 py-0 text-[12px] sm:text-[14px] font-semibold text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_10px_24px_-20px_rgba(23,23,23,0.42)] backdrop-blur-xl transition-all duration-200 hover:border-zinc-300 hover:bg-white dark:border-white/14 dark:bg-zinc-900/82 dark:text-white/90 dark:hover:bg-zinc-800/92"
                title={`Imagen: ${selectedImageAspectRatio}, ${selectedImageQuality}, ${selectedImageCount}`}
                aria-label={`Configurar imagen. Actual ${selectedImageAspectRatio}, ${selectedImageQuality}, ${selectedImageCount}`}
              >
                <span className="pointer-events-none absolute inset-y-[-55%] left-[-65%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/70 to-transparent opacity-0 blur-sm transition-all duration-700 group-hover/ratio-trigger:left-[92%] group-hover/ratio-trigger:opacity-100 dark:via-white/20" />
                <ImageAspectRatioMark ratio={selectedImageAspectRatio} selected className="h-4 w-4 text-zinc-700 dark:text-white/88" />
                <span className="hidden sm:inline">{selectedImageAspectRatio}</span>
                <span className="sm:hidden">{selectedImageAspectRatio.replace(':','×')}</span>
                <span className="hidden sm:inline">{selectedImageQuality}</span>
                <span>{selectedImageCount}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={9}
              collisionPadding={12}
              className="image-settings-menu w-[min(calc(100vw-1.25rem),26rem)]"
            >
              <div>
                <section className="image-settings-section">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="image-settings-label">Aspect Ratio</h3>
                    <span className="image-settings-meta">{showAllImageRatios ? "7 formatos" : "Principales"}</span>
                  </div>
                  <div className="mt-3 grid grid-cols-4 gap-1.5 sm:grid-cols-5 sm:gap-2" role="radiogroup" aria-label="Aspect ratio">
                  {visibleImageAspectRatioOptions.map(option => {
                    const selected = option.value === selectedImageAspectRatio;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={cn(
                          "image-ratio-option group/image-ratio-option",
                          selected && "is-selected"
                        )}
                        onClick={() => setSelectedImageAspectRatio(option.value)}
                        title={`${option.label} ${option.ratio}`}
                      >
                        <span className="relative z-10 text-[12px] font-semibold leading-none tabular-nums">{option.ratio}</span>
                        <span className="relative z-10 flex h-7 items-center justify-center">
                          <span
                            className={cn(
                              "image-ratio-swatch",
                              option.className,
                              selected && "is-selected"
                            )}
                          />
                        </span>
                        <span className="relative z-10 text-[10px] font-medium leading-none">{option.label}</span>
                      </button>
                    )
                  })}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAllImageRatios(value => !value)}
                    className="image-settings-more"
                    aria-label="Ver todos los aspect ratios"
                    aria-expanded={showAllImageRatios}
                  >
                    {showAllImageRatios ? "View Less" : `View All (+${hiddenImageAspectRatioCount})`} <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showAllImageRatios && "rotate-180")} />
                  </button>
                </section>

                <section className="image-settings-section">
                  <h3 className="image-settings-label">Quality</h3>
                  <div className="mt-3 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Image quality">
                    {IMAGE_QUALITY_OPTIONS.map(option => {
                      const selected = option === selectedImageQuality;
                      return (
                        <button
                          key={option}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSelectedImageQuality(option)}
                          className={cn(
                            "image-setting-pill",
                            selected && "is-selected"
                          )}
                        >
                          {option}
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="image-settings-section">
                  <h3 className="image-settings-label">Number of Images</h3>
                  <div className="mt-3 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Number of images">
                    {IMAGE_COUNT_OPTIONS.map(option => {
                      const selected = option === selectedImageCount;
                      return (
                        <button
                          key={option}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSelectedImageCount(option)}
                          className={cn(
                            "image-setting-pill min-w-9",
                            selected && "is-selected"
                          )}
                        >
                          {option}
                        </button>
                      )
                    })}
                  </div>
                </section>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {isVoiceGenerationActive && (
        <>
          <div data-testid="voz-mode-chip" className={mediaModeChipChrome("voice").className}>
            <span className="media-mode-chip__wave pointer-events-none absolute -inset-8 -z-10 rounded-full opacity-70 blur-md motion-safe:animate-[spin_8s_linear_infinite]" />
            <span className="pointer-events-none absolute inset-y-[-45%] left-[-35%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/35 to-transparent opacity-70 blur-sm transition-transform duration-700 group-hover/voice-liquid:translate-x-[155%] dark:via-white/20" />
            <AudioLines className="relative z-10 h-3.5 sm:h-4 w-3.5 sm:w-4" />
            <span className="relative z-10 text-[12px] sm:text-[14px]">Voz</span>
            {isGeneratingVoice && <span className="relative z-10 h-1.5 w-1.5 rounded-full bg-white motion-safe:animate-pulse" />}
            <Button
              variant="ghost"
              size="sm"
              className={MEDIA_MODE_CHIP_CLOSE_CLASS}
              onClick={handleVoiceGenerationClose}
              disabled={isGeneratingVoice}
              title={isGeneratingVoice ? "La herramienta sigue activa durante la generación" : "Cerrar voz"}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {renderMediaModelPicker("voice", selectedVoiceModel, (name) => {
            setSelectedVoiceModel(name as VoiceModel);
            track("model.selected", { model: name, provider: name === "ElevenLabs" ? "ElevenLabs" : isSiraVozModel(name) ? "VoiceStudio" : "Google", surface: "voice-tool-picker" });
          })}

          <button
            type="button"
            onClick={() => onOpenVoiceStudio("voices")}
            aria-label="Crear voz"
            className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-zinc-200 px-2 text-[11px] dark:border-white/15"
          >
            <Mic className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Crear voz</span>
          </button>

          {/* Spinning "Voice" disc — opens the Voice Catalog (voice picker +
              configurations). Sits right after the provider selector per the
              requested order: provider → Voice → configurations. */}
          {selectedVoiceModel === "ElevenLabs" && <button
            type="button"
            onClick={() => onOpenVoiceCatalog()}
            title="Abrir catálogo de voces"
            aria-label="Abrir catálogo de voces"
            className="group/voice-disc relative isolate flex h-7 sm:h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-full border border-zinc-200/78 bg-white/86 px-2 sm:px-3 text-[11px] sm:text-[14px] font-semibold text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_10px_24px_-20px_rgba(23,23,23,0.42)] backdrop-blur-xl transition-all duration-200 hover:border-zinc-300 hover:bg-white dark:border-white/14 dark:bg-zinc-900/82 dark:text-white/90 dark:hover:bg-zinc-800/92"
          >
            <Disc3 className="relative z-10 h-3.5 sm:h-4 w-3.5 sm:w-4 motion-safe:animate-spin" style={{ animationDuration: "3.5s" }} />
            <span className="relative z-10 max-w-[96px] truncate">{selectedVoiceName || "Voice"}</span>
          </button>}

          {/* Sira Voz (VoiceStudio, local, gratis): the user's cloned voice +
              the studio (clonar / doblar / transcribir / audiolibro). */}
          {isSiraVozModel(selectedVoiceModel) && (
            <>
              <button
                type="button"
                data-testid="sira-voz-voice-pill"
                onClick={() => onOpenVoiceStudio("voices")}
                title="Elegir o clonar una voz"
                aria-label={`Voz de Sira Voz: ${selectedSiraVoiceName || "predeterminada"}. Elegir o clonar una voz`}
                className="group/voice-disc relative isolate flex h-7 sm:h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-full border border-zinc-200/78 bg-white/86 px-2 sm:px-3 text-[11px] sm:text-[14px] font-semibold text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_10px_24px_-20px_rgba(23,23,23,0.42)] backdrop-blur-xl transition-all duration-200 hover:border-zinc-300 hover:bg-white dark:border-white/14 dark:bg-zinc-900/82 dark:text-white/90 dark:hover:bg-zinc-800/92"
              >
                <Mic className="relative z-10 h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span className="relative z-10 max-w-[110px] truncate">{selectedSiraVoiceName || "Voz de Sira"}</span>
              </button>
              <button
                type="button"
                data-testid="sira-voz-studio-button"
                onClick={() => onOpenVoiceStudio("dub")}
                title="Estudio de voz: clonar, doblar vídeos, transcribir y crear audiolibros (gratis, 100 % local)"
                aria-label="Abrir el estudio de voz"
                className="group/voice-studio relative isolate flex h-7 sm:h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-full border border-zinc-950 bg-zinc-950 px-2 sm:px-3 text-[11px] sm:text-[14px] font-semibold text-white shadow-[0_10px_24px_-20px_rgba(23,23,23,0.6)] transition-all duration-200 hover:bg-zinc-800 dark:border-white dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                <Clapperboard className="relative z-10 h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span className="relative z-10 hidden sm:inline">Estudio de voz</span>
                <span className="relative z-10 sm:hidden">Estudio</span>
              </button>
            </>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="group/voice-trigger relative isolate h-7 sm:h-8 shrink-0 gap-1 sm:gap-2 overflow-hidden rounded-full border border-zinc-200/78 bg-white/84 px-2 sm:px-3 py-0 text-[11px] sm:text-[14px] font-semibold text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_10px_24px_-20px_rgba(23,23,23,0.42)] backdrop-blur-xl transition-all duration-200 hover:border-zinc-300 hover:bg-white dark:border-white/14 dark:bg-zinc-900/82 dark:text-white/90 dark:hover:bg-zinc-800/92"
                title={`Voz: ${selectedVoiceModel}, ${selectedVoiceLanguage}, ${selectedVoiceAccent}, ${selectedVoiceStability}%`}
                aria-label={`Configurar voz. Actual ${selectedVoiceModel}, ${selectedVoiceLanguage}, estabilidad ${selectedVoiceStability} por ciento`}
              >
                <span className="pointer-events-none absolute inset-y-[-55%] left-[-65%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/70 to-transparent opacity-0 blur-sm transition-all duration-700 group-hover/voice-trigger:left-[92%] group-hover/voice-trigger:opacity-100 dark:via-white/20" />
                <Settings className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span>{selectedVoiceLanguage}</span>
                <span className="hidden sm:inline">{selectedVoiceStability}%</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={9}
              collisionPadding={12}
              className="w-[min(calc(100vw-1rem),15.5rem)] overflow-hidden rounded-[14px] border border-zinc-200/70 bg-white/92 p-0 text-zinc-950 shadow-[0_16px_48px_-32px_rgba(23,23,23,0.55),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-2xl dark:border-white/18 dark:bg-[#08090c]/96 dark:text-white dark:shadow-[0_22px_70px_-38px_rgba(0,0,0,1),inset_0_1px_0_rgba(255,255,255,0.14)]"
            >
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_22%_10%,rgba(255,255,255,0.92),transparent_28%),radial-gradient(circle_at_82%_36%,rgba(23,23,23,0.06),transparent_30%),linear-gradient(135deg,rgba(255,255,255,0.78),rgba(255,255,255,0.32)_45%,rgba(255,255,255,0.62))] dark:bg-[radial-gradient(circle_at_18%_8%,rgba(255,255,255,0.13),transparent_26%),radial-gradient(circle_at_82%_36%,rgba(255,255,255,0.08),transparent_32%),linear-gradient(135deg,rgba(255,255,255,0.08),rgba(255,255,255,0.025)_45%,rgba(255,255,255,0.055))]" />
              <div className="relative z-10 py-1">
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-9 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Modelo de voz</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedVoiceModel}>{selectedVoiceModel}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(18rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {mediaModelOptions.voice.map((option: any) => (
                        <DropdownMenuItem key={option.name} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedVoiceModel(option.name as VoiceModel)}>
                          <span className="min-w-0 flex-1 truncate">{option.displayName}</span>
                          {selectedVoiceModel === option.name && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                      {mediaModelOptions.voice.length === 0 && (
                        <div className="px-3 py-4 text-center text-xs text-muted-foreground">Sin modelos activos</div>
                      )}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-9 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Language</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedVoiceLanguage}>{selectedVoiceLanguage}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(22rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {VOICE_LANGUAGE_OPTIONS.map(option => (
                        <DropdownMenuItem key={option} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedVoiceLanguage(option)}>
                          <span className="min-w-0 flex-1 truncate">{option}</span>
                          {selectedVoiceLanguage === option && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-9 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Accent</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedVoiceAccent}>{selectedVoiceAccent}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(18rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {VOICE_ACCENT_OPTIONS.map(option => (
                        <DropdownMenuItem key={option} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedVoiceAccent(option)}>
                          <span className="min-w-0 flex-1 truncate">{option}</span>
                          {selectedVoiceAccent === option && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <div className="border-t border-zinc-950/8 px-2.5 py-2.5 dark:border-white/12">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] font-medium leading-none text-zinc-800 dark:text-white/90">Stability</span>
                      <Info className="h-3 w-3 text-zinc-500 dark:text-white/62" />
                    </div>
                    <span className="text-[10.5px] font-medium text-zinc-500 dark:text-white/72">{selectedVoiceStability}%</span>
                  </div>
                  <Slider
                    value={[selectedVoiceStability]}
                    onValueChange={([value]) => setSelectedVoiceStability(value)}
                    min={0}
                    max={100}
                    step={1}
                    className={VOICE_STABILITY_SLIDER_CLASS}
                  />
                </div>

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-9 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Effect</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedVoiceEffect}>{selectedVoiceEffect}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(18rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {VOICE_EFFECT_OPTIONS.map(option => (
                        <DropdownMenuItem key={option} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedVoiceEffect(option)}>
                          <span className="min-w-0 flex-1 truncate">{option}</span>
                          {selectedVoiceEffect === option && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <div className="border-t border-zinc-950/8 px-2.5 py-1.5 text-[10.5px] font-medium text-zinc-600 dark:border-white/12 dark:text-white/80">
                  {selectedVoiceModel} / {selectedVoiceLanguage} / {selectedVoiceAccent} / {selectedVoiceEffect}
                </div>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {isMusicGenerationActive && (
        <>
          <div data-testid="musica-mode-chip" className={mediaModeChipChrome("music").className}>
            <span className="media-mode-chip__wave pointer-events-none absolute -inset-8 -z-10 rounded-full opacity-70 blur-md motion-safe:animate-[spin_8s_linear_infinite]" />
            <span className="pointer-events-none absolute inset-y-[-45%] left-[-35%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/35 to-transparent opacity-70 blur-sm transition-transform duration-700 group-hover/music-liquid:translate-x-[155%] dark:via-white/20" />
            <Music className="relative z-10 h-3.5 sm:h-4 w-3.5 sm:w-4" />
            <span className="relative z-10 text-[12px] sm:text-[14px]">Música</span>
            <Button
              variant="ghost"
              size="sm"
              className={MEDIA_MODE_CHIP_CLOSE_CLASS}
              onClick={handleMusicGenerationClose}
              title="Cerrar música"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {renderMediaModelPicker("music", selectedMusicModel, (name) => {
            setSelectedMusicModel(name as MusicModel);
            track("model.selected", { model: name, provider: name === "Lyria 3 Pro" ? "Google" : name === "ElevenLabs" ? "ElevenLabs" : name === "MiniMax" ? "MiniMax" : "Suno", surface: "music-tool-picker" });
          })}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="group/music-trigger relative isolate h-7 sm:h-8 shrink-0 gap-1 sm:gap-2 overflow-hidden rounded-full border border-zinc-200/78 bg-white/84 px-2 sm:px-3 py-0 text-[11px] sm:text-[14px] font-semibold text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_10px_24px_-20px_rgba(23,23,23,0.42)] backdrop-blur-xl transition-all duration-200 hover:border-zinc-300 hover:bg-white dark:border-white/14 dark:bg-zinc-900/82 dark:text-white/90 dark:hover:bg-zinc-800/92"
                title={`Música: ${selectedMusicModel}, ${selectedMusicStyle}, ${selectedMusicMood}, ${selectedMusicDuration}s`}
                aria-label={`Configurar música. Actual ${selectedMusicModel}, ${selectedMusicStyle}, ${selectedMusicDuration} segundos`}
              >
                <span className="pointer-events-none absolute inset-y-[-55%] left-[-65%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/70 to-transparent opacity-0 blur-sm transition-all duration-700 group-hover/music-trigger:left-[92%] group-hover/music-trigger:opacity-100 dark:via-white/20" />
                <Settings className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span>{selectedMusicStyle}</span>
                <span>{selectedMusicDuration < 60 ? `${selectedMusicDuration}s` : `${Math.floor(selectedMusicDuration / 60)}:${String(selectedMusicDuration % 60).padStart(2, "0")}`}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={9}
              collisionPadding={12}
              className="chat-active-apps-menu w-[min(calc(100vw-1rem),17rem)] overflow-hidden rounded-[14px] border border-zinc-200/70 bg-white/92 p-0 text-zinc-950 shadow-[0_16px_48px_-32px_rgba(23,23,23,0.55),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-2xl dark:border-white/18 dark:bg-[#08090c]/96 dark:text-white dark:shadow-[0_22px_70px_-38px_rgba(0,0,0,1),inset_0_1px_0_rgba(255,255,255,0.14)]"
            >
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_22%_10%,rgba(255,255,255,0.92),transparent_28%),radial-gradient(circle_at_82%_36%,rgba(23,23,23,0.06),transparent_30%),linear-gradient(135deg,rgba(255,255,255,0.78),rgba(255,255,255,0.32)_45%,rgba(255,255,255,0.62))] dark:bg-[radial-gradient(circle_at_18%_8%,rgba(255,255,255,0.13),transparent_26%),radial-gradient(circle_at_82%_36%,rgba(255,255,255,0.08),transparent_32%),linear-gradient(135deg,rgba(255,255,255,0.08),rgba(255,255,255,0.025)_45%,rgba(255,255,255,0.055))]" />
              <div className="relative z-10 p-1.5">
                <div className="px-2 pb-2 pt-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-500 dark:text-white/58">Producción musical</p>
                      <p className="mt-1 text-[12px] leading-4 text-zinc-700 dark:text-white/78">Define el estilo, energia y acabado antes de generar.</p>
                    </div>
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-zinc-200/80 bg-zinc-50 text-zinc-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] dark:border-white/20 dark:bg-white/10 dark:text-white">
                      <Music className="h-4 w-4" />
                    </span>
                  </div>
                </div>
                <DropdownMenuSeparator className="mx-1 mb-1 bg-zinc-950/8 dark:bg-white/12" />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-10 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Modelo de música</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedMusicModel}>{selectedMusicModel}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(18rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {mediaModelOptions.music.map((option: any) => (
                        <DropdownMenuItem key={option.name} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedMusicModel(option.name as MusicModel)}>
                          <span className="min-w-0 flex-1 truncate">{option.displayName}</span>
                          {selectedMusicModel === option.name && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                      {mediaModelOptions.music.length === 0 && (
                        <div className="px-3 py-4 text-center text-xs text-muted-foreground">Sin modelos activos</div>
                      )}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-12 cursor-pointer items-center justify-between gap-3 px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span className="min-w-0">
                      <span className="block leading-none">Estilo</span>
                      <span className="mt-1 block max-w-[150px] truncate text-[10.5px] font-medium leading-none text-zinc-500 dark:text-white/60">{MUSIC_STYLE_PROFILES[selectedMusicStyle].description}</span>
                    </span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-600 dark:text-white/72" title={MUSIC_STYLE_PROFILES[selectedMusicStyle].label}>{MUSIC_STYLE_PROFILES[selectedMusicStyle].label}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={10} alignOffset={-8} collisionPadding={12} className="liquid-menu-surface max-h-[min(25rem,calc(100vh-2rem))] w-[min(calc(100vw-1rem),19rem)] overflow-y-auto p-1.5">
                      <div className="relative z-10 px-2 pb-1.5 pt-1">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-500 dark:text-white/58">Estilos de producción</p>
                        <p className="mt-1 text-[11.5px] leading-4 text-zinc-600 dark:text-white/68">Selecciona una dirección sonora clara para que el resultado suene intencional.</p>
                      </div>
                      {MUSIC_STYLE_OPTIONS.map(option => {
                        const selected = selectedMusicStyle === option;
                        const profile = MUSIC_STYLE_PROFILES[option];
                        return (
                          <DropdownMenuItem
                            key={option}
                            className={cn(
                              "relative z-10 flex min-h-[3.65rem] cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-colors",
                              selected
                                ? "bg-zinc-950/[0.055] text-zinc-950 ring-1 ring-zinc-950/10 dark:bg-white/10 dark:text-white dark:ring-white/12"
                                : "text-zinc-800 hover:bg-zinc-950/[0.04] focus:bg-zinc-950/[0.04] dark:text-white/86 dark:hover:bg-white/[0.08] dark:focus:bg-white/[0.08]"
                            )}
                            onClick={() => setSelectedMusicStyle(option)}
                          >
                            <span className={cn("mt-1 h-2.5 w-2.5 shrink-0 rounded-full shadow-[0_0_0_4px_rgba(0,0,0,0.035)] dark:shadow-[0_0_0_4px_rgba(255,255,255,0.06)]", profile.accentClass)} />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center justify-between gap-2">
                                <span className="text-[12.5px] font-semibold leading-4">{profile.label}</span>
                                {selected && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-900 dark:text-white" />}
                              </span>
                              <span className="mt-0.5 block text-[11px] leading-4 text-zinc-500 dark:text-white/62">{profile.description}</span>
                            </span>
                          </DropdownMenuItem>
                        )
                      })}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-10 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Mood</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedMusicMood}>{selectedMusicMood}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(18rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {MUSIC_MOOD_OPTIONS.map(option => (
                        <DropdownMenuItem key={option} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedMusicMood(option)}>
                          <span className="min-w-0 flex-1 truncate">{option}</span>
                          {selectedMusicMood === option && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <div className="border-t border-zinc-950/8 px-2.5 py-2.5 dark:border-white/12">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] font-medium leading-none text-zinc-800 dark:text-white/90">Duration</span>
                      <Info className="h-3 w-3 text-zinc-500 dark:text-white/62" />
                    </div>
                    <span className="text-[10.5px] font-medium text-zinc-500 dark:text-white/72">{selectedMusicDuration < 60 ? `${selectedMusicDuration}s` : `${Math.floor(selectedMusicDuration / 60)}:${String(selectedMusicDuration % 60).padStart(2, "0")}`}</span>
                  </div>
                  <Slider
                    value={[selectedMusicDuration]}
                    onValueChange={([value]) => setSelectedMusicDuration(value)}
                    min={5}
                    max={240}
                    step={5}
                    className="mt-2"
                  />
                </div>

                <div className="border-t border-zinc-950/8 px-2.5 py-2.5 dark:border-white/12">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[12px] font-medium leading-none text-zinc-800 dark:text-white/90">Prompt</span>
                    <span className="text-[10.5px] font-medium text-zinc-500 dark:text-white/72">{Math.round(selectedMusicInfluence * 100)}%</span>
                  </div>
                  <Slider
                    value={[selectedMusicInfluence]}
                    onValueChange={([value]) => setSelectedMusicInfluence(value)}
                    min={0}
                    max={1}
                    step={0.05}
                    className="mt-2"
                  />
                </div>

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="chat-active-apps-menu-item flex h-10 cursor-pointer items-center justify-between px-2.5 text-[12px] font-medium text-zinc-800 dark:text-white/90">
                    <span>Effect</span>
                    <span className="ml-auto mr-1 max-w-[92px] truncate text-[11px] text-zinc-500 dark:text-white/62" title={selectedMusicEffect}>{selectedMusicEffect}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="liquid-menu-surface max-h-[min(18rem,calc(100vh-2rem))] w-44 overflow-y-auto p-1">
                      {MUSIC_EFFECT_OPTIONS.map(option => (
                        <DropdownMenuItem key={option} className="chat-active-apps-menu-item text-[12px]" onClick={() => setSelectedMusicEffect(option)}>
                          <span className="min-w-0 flex-1 truncate">{option}</span>
                          {selectedMusicEffect === option && <Check className="h-3.5 w-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <div className="mt-1 border-t border-zinc-950/8 px-2.5 py-2 text-[10.5px] font-medium leading-4 text-zinc-600 dark:border-white/12 dark:text-white/72">
                  {MUSIC_STYLE_PROFILES[selectedMusicStyle].label} / {selectedMusicMood} / {selectedMusicEffect} / {selectedMusicDuration < 60 ? `${selectedMusicDuration}s` : `${Math.floor(selectedMusicDuration / 60)}:${String(selectedMusicDuration % 60).padStart(2, "0")}`}
                </div>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {isVideoGenerationActive && (
        <>
          <div data-testid="video-mode-chip" className={mediaModeChipChrome("video").className}>
            <span className="video-mode-chip-flow media-mode-chip__wave pointer-events-none absolute -inset-8 -z-10 rounded-full opacity-70 blur-md motion-safe:animate-[spin_8s_linear_infinite]" />
            <span className="pointer-events-none absolute inset-y-[-45%] left-[-35%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/35 to-transparent opacity-70 blur-sm transition-transform duration-700 group-hover/video-liquid:translate-x-[155%] dark:via-white/20" />
            <Video className="relative z-10 h-3.5 sm:h-4 w-3.5 sm:w-4" />
            <span className="relative z-10 text-[12px] sm:text-[14px]">Video</span>
            <Button
              variant="ghost"
              size="sm"
              className={MEDIA_MODE_CHIP_CLOSE_CLASS}
              onClick={handleVideoGenerationClose}
              title="Cerrar video"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {renderMediaModelPicker("video", selectedVideoModel, (name, provider) => {
            setSelectedVideoModel(name);
            track("model.selected", { model: name, provider: provider || null, surface: "video-tool-picker" });
          })}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="video-settings-trigger group/video-trigger relative isolate h-7 sm:h-8 shrink-0 gap-1 sm:gap-2 overflow-hidden rounded-full px-2 sm:px-3 py-0 text-[11px] sm:text-[14px] font-semibold backdrop-blur-xl transition-all duration-200"
                title={`Video: ${selectedVideoAspectRatio}, ${selectedVideoResolution}, ${selectedVideoDuration}s, audio ${selectedVideoAudio ? "on" : "off"}`}
                aria-label={`Configurar video. Actual ${selectedVideoAspectRatio}, ${selectedVideoResolution}, ${selectedVideoDuration} segundos`}
              >
                <span className="pointer-events-none absolute inset-y-[-55%] left-[-65%] -z-10 w-2/3 rotate-12 bg-gradient-to-r from-transparent via-white/70 to-transparent opacity-0 blur-sm transition-all duration-700 group-hover/video-trigger:left-[92%] group-hover/video-trigger:opacity-100 dark:via-white/20" />
                <Settings className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span className="hidden sm:inline">{selectedVideoAspectRatio}</span>
                <span>{selectedVideoResolution}</span>
                <span>{selectedVideoDuration}s</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={9}
              collisionPadding={12}
              className="video-settings-menu w-[min(calc(100vw-1rem),15.5rem)]"
            >
              <div className="relative z-10">
                <section className="video-settings-section">
                  <h3 className="video-settings-label">Resolución</h3>
                  <div className="mt-2 flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Resolución de video">
                    {VIDEO_RESOLUTION_OPTIONS.map(option => {
                      const selected = option === selectedVideoResolution;
                      return (
                        <button
                          key={option}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSelectedVideoResolution(option)}
                          className={cn(
                            "video-setting-pill",
                            selected && "is-selected"
                          )}
                        >
                          {option}
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="video-settings-section">
                  <h3 className="video-settings-label">Formato</h3>
                  <div className="mt-2 grid grid-cols-5 gap-0.5" role="radiogroup" aria-label="Formato de video">
                    {VIDEO_ASPECT_RATIO_OPTIONS.filter(option => showAllVideoRatios || option.visibleByDefault).map(option => {
                      const selected = option.value === selectedVideoAspectRatio;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSelectedVideoAspectRatio(option.value)}
                          className={cn(
                            "video-ratio-option group/video-ratio-option",
                            selected && "is-selected"
                          )}
                          title={`${option.label} ${option.ratio}`}
                        >
                          <span className="relative z-10 text-[10px] font-medium leading-none tabular-nums">{option.ratio}</span>
                          <span className="relative z-10 flex h-4 items-center justify-center scale-[0.78]">
                            {option.value === "auto" ? (
                              <span className={cn("grid h-5 w-5 place-items-center rounded-[5px] border transition-all duration-200", selected ? "border-emerald-700 bg-emerald-50/70 dark:border-emerald-300 dark:bg-emerald-400/10" : "border-zinc-500/65 dark:border-white/68")}>
                                <Plus className="h-3.5 w-3.5" />
                              </span>
                            ) : (
                              <span className={cn("rounded-[4px] border transition-all duration-200", option.className, selected ? "border-emerald-700 bg-emerald-50/70 dark:border-emerald-300 dark:bg-emerald-400/10" : "border-zinc-500/65 bg-white/20 dark:border-white/68 dark:bg-transparent")} />
                            )}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAllVideoRatios(value => !value)}
                    className="video-settings-more"
                    aria-expanded={showAllVideoRatios}
                  >
                    {showAllVideoRatios ? "Menos" : "Más"} <ChevronDown className={cn("h-3 w-3 transition-transform", showAllVideoRatios && "rotate-180")} />
                  </button>
                </section>

                <section className="video-settings-section">
                  {(() => {
                    const durationSpec = resolveVideoDurationSpec(selectedVideoModel, (availableModels || []).find((model: any) => model?.name === selectedVideoModel)?.apiData?.fal)
                    const maxLabel = durationSpec.max != null ? `${durationSpec.max}s` : ""
                    if (durationSpec.audioDriven) {
                      return (
                        <div className="flex items-center justify-between gap-3">
                          <h3 className="video-settings-label">Duración</h3>
                          <span className="text-[11px] text-zinc-500 dark:text-white/70">Según audio</span>
                        </div>
                      )
                    }
                    if (!durationSpec.supportsDuration) {
                      return (
                        <div className="flex items-center justify-between gap-3">
                          <h3 className="video-settings-label">Duración</h3>
                          <span className="text-[11px] text-zinc-500 dark:text-white/70">Auto</span>
                        </div>
                      )
                    }
                    const step = durationSpec.step || 1
                    return (
                      <>
                        <div className="flex items-center justify-between gap-3">
                          <h3 className="video-settings-label">Duración</h3>
                          <span className="text-[11px] tabular-nums text-zinc-500 dark:text-white/70">{selectedVideoDuration}s · {maxLabel} máx.</span>
                        </div>
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            aria-label="Reducir duración"
                            className="video-setting-pill min-w-7 px-0"
                            onClick={() => {
                              const next = stepVideoDuration(selectedVideoDuration, -1, durationSpec, undefined, selectedVideoResolution)
                              if (next != null) setSelectedVideoDuration(next)
                            }}
                          >−</button>
                          <input
                            type="range"
                            min={durationSpec.min ?? 4}
                            max={durationSpec.max ?? 8}
                            step={step}
                            value={selectedVideoDuration}
                            aria-label="Duración de video"
                            className="h-1 w-full cursor-pointer accent-zinc-900 dark:accent-white"
                            onChange={(event) => {
                              const next = clampVideoDuration(event.target.value, durationSpec, undefined, selectedVideoResolution)
                              if (next != null) setSelectedVideoDuration(next)
                            }}
                          />
                          <button
                            type="button"
                            aria-label="Aumentar duración"
                            className="video-setting-pill min-w-7 px-0"
                            onClick={() => {
                              const next = stepVideoDuration(selectedVideoDuration, 1, durationSpec, undefined, selectedVideoResolution)
                              if (next != null) setSelectedVideoDuration(next)
                            }}
                          >+</button>
                        </div>
                      </>
                    )
                  })()}
                </section>

                <section className="video-settings-section">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <h3 className="video-settings-label">Audio</h3>
                      <Info className="h-3 w-3 text-zinc-500 dark:text-white/72" />
                    </div>
                    <Switch checked={selectedVideoAudio} onCheckedChange={setSelectedVideoAudio} aria-label="Audio" />
                  </div>
                </section>

                <div className="video-settings-summary">
                  {selectedVideoAspectRatio === "auto" ? "Auto" : selectedVideoAspectRatio} / {selectedVideoResolution} / {resolveVideoDurationSpec(selectedVideoModel).audioDriven ? "Según audio" : `${selectedVideoDuration}s`} / Audio {selectedVideoAudio ? "On" : "Off"}
                </div>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {chatType === 'thesis' && (
        <div className="flex items-center gap-1.5 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300 px-2 py-1 rounded-full text-xs border border-purple-200 dark:border-purple-800">
          <span className="text-xs leading-none" aria-hidden="true">🎓</span>
          <span className="font-medium">Generador de tesis</span>
          <div className="w-2 h-2 bg-purple-500 rounded-full ml-1" />
          <Button
            variant="ghost"
            size="sm"
            className="h-4 w-4 p-0 hover:bg-purple-200 dark:hover:bg-purple-800/30 rounded-full ml-1"
            onClick={handleThesisClose}
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      )}
    </div>
  );
};

// Enhanced Model Selector
let selectedVideoModelData;
const MODEL_BRAND_BY_ICON: Record<string, string> = {
  ChatGPTLogo: "openai",
  ClaudeLogo: "anthropic",
  GeminiLogo: "google",
  DeepseekLogo: "deepseek",
  GrokLogo: "xai",
  KimiLogo: "moonshot",
  ZaiLogo: "zai",
  QwenLogo: "qwen",
  MetaLogo: "meta",
  MistralLogo: "mistral",
  NvidiaLogo: "nvidia",
  PoolsideLogo: "poolside",
  OllamaLogo: "ollama",
  SeedreamLogo: "bytedance",
  FalLogo: "fal",
  SoraLogo: "openai",
  KlingLogo: "kling",
  ByteDanceLogo: "bytedance",
  PixverseLogo: "pixverse",
  MinimaxLogo: "minimax",
  WanLogo: "wan",
  LtxLogo: "ltx",
  OpenRouterLogo: "openrouter",
  MessageSquare: "groq",
}

const getModelBrandKey = (model: any) => MODEL_BRAND_BY_ICON[resolveModelIconName(model)] || "other"

const getModelDisplayLabel = (model: any) => {
  return brandModelLabel(model)
}

const getNavbarModelSelectorChatSignature = (chat: any) => [
  chat?.id,
  chat?.model,
  chat?.title,
  chat?.customGptId,
  chat?.customGpt?.id,
  chat?.customGpt?.creatorId,
  chat?.customGpt?.creator?.id,
  chat?.customGpt?.name,
  chat?.customGpt?.iconUrl,
  chat?.customGpt?.modelName,
  chat?.customGpt?.shareId,
  chat?.projectId,
  chat?.project?.id,
  chat?.project?.name,
  chat?.project?._count?.files,
  chat?.project?._count?.chats,
  chat?.project?._count?.memories,
  chat?.project?._count?.documents,
].map((part) => String(part ?? "")).join("\u0001")

function areNavbarModelSelectorPropsEqual(prev: any, next: any) {
  return (
    prev.selectedModel === next.selectedModel &&
    prev.availableModels === next.availableModels &&
    prev.chatTypes === next.chatTypes &&
    prev.setSelectedModel === next.setSelectedModel &&
    prev.setSelectedProvider === next.setSelectedProvider &&
    prev.setCurrentChat === next.setCurrentChat &&
    // Without these two the memo would freeze the slider: clicking a stop
    // updates context state but the dropdown would keep rendering the old one.
    prev.selectedEffort === next.selectedEffort &&
    prev.setSelectedEffort === next.setSelectedEffort &&
    getNavbarModelSelectorChatSignature(prev.currentChat) === getNavbarModelSelectorChatSignature(next.currentChat)
  )
}

const NavbarModelSelector = React.memo(function NavbarModelSelector({
  selectedModel,
  setSelectedModel,
  availableModels,
  setSelectedProvider,
  chatTypes,
  currentChat,
  setCurrentChat,
  selectedEffort,
  setSelectedEffort,
}: any) {
  const { user } = useAuth()
  const liveSelectedModelData = availableModels.find((m: any) => m.name === selectedModel);
  // Anti-flicker: hold the last model that actually matched `selectedModel`.
  // refreshModels (dropdown-open / window-focus / tab-visibility) replaces the
  // list with a new array; if it transiently omits the selected model, find()
  // returns undefined for one render and the brand logo would flash to the
  // generic Bot fallback. Holding the last-known-good entry keeps the chip
  // stable until a real match (or an explicit selection change) replaces it.
  const lastGoodSelectedModelRef = React.useRef<any>(liveSelectedModelData);
  if (liveSelectedModelData) {
    lastGoodSelectedModelRef.current = liveSelectedModelData;
  } else if (
    lastGoodSelectedModelRef.current &&
    (availableModels.length === 0 || lastGoodSelectedModelRef.current.name !== selectedModel)
  ) {
    // A confirmed empty catalog or a genuinely different selection invalidates
    // the old row. Never preserve an admin-disabled model as visual fallback.
    lastGoodSelectedModelRef.current = undefined;
  }
  const selectedModelData = liveSelectedModelData || lastGoodSelectedModelRef.current;
  const [searchQuery, setSearchQuery] = React.useState("");
  const [pinnedModel, setPinnedModelState] = React.useState("")
  const [rowMenu, setRowMenu] = React.useState<string | null>(null)
  React.useEffect(() => {
    setPinnedModelState(getPinnedModel())
  }, [])
  // Re-fetch the model list when the picker opens so a model an admin just
  // activated shows up without a page reload (live admin → frontend sync).
  // Use the fine-grained models/files context (NOT useChat) — useChat also
  // subscribes to the streaming/current-chat contexts, which change once per
  // frame while a response streams, defeating this component's React.memo and
  // re-rendering the model-logo chip ~60×/s (the visible logo flicker).
  const { refreshModels } = useModelsAndFiles();

  // Keep the call sites intact for model changes, but the picker no
  // longer surfaces a separate "recent models" section.
  const recordRecent = (modelName: string) => {
    void modelName;
  };



  const startNewGptChat = React.useCallback(async () => {
    const gptId = currentChat?.customGpt?.id || currentChat?.customGptId;
    if (!gptId) return;
    try {
      const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null;
      const request = await apiClient.prepareMutatingFetch({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const response = await authenticatedFetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"}/gpts/${gptId}/chat`, request);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.chat?.id) throw new Error(data?.error || "No se pudo crear el chat");
      localStorage.setItem("currentChatId", data.chat.id);
      window.location.href = agentsHomeHref(`id=${data.chat.id}`);
    } catch (error) {
      toast.error(error instanceof TypeError ? "Sin conexión con el servidor. Revisa tu red e inténtalo de nuevo." : (error instanceof Error && error.message) || "No se pudo crear el chat");
    }
  }, [currentChat?.customGpt?.id, currentChat?.customGptId]);

  const copyGptLink = React.useCallback(async () => {
    const gpt = currentChat?.customGpt;
    const href = gpt?.shareId
      ? `${window.location.origin}/gpts/share/${gpt.shareId}`
      : `${window.location.origin}${agentsHomeHref(currentChat?.id ? `id=${currentChat.id}` : "")}`;
    const r = await copyTextSafe(href);
    if (r.ok) toast.success("Enlace copiado");
    else toast.error("No se pudo copiar el enlace. Cópialo manualmente.");
  }, [currentChat?.customGpt, currentChat?.id]);

  const selectedGptModel = React.useMemo(() => {
    const modelName = currentChat?.model || currentChat?.customGpt?.modelName || selectedModel;
    return availableModels.find((m: any) => m.name === modelName);
  }, [availableModels, currentChat?.customGpt?.modelName, currentChat?.model, selectedModel]);

  const gptAvailableModels = React.useMemo(() => {
    const models = Array.isArray(availableModels) ? availableModels : [];
    return models.filter((model: any) => String(model?.type || "TEXT").toUpperCase() === "TEXT");
  }, [availableModels]);

  const gptModelsByProvider = React.useMemo(() => {
    const groups: Record<string, any[]> = {};
    for (const model of gptAvailableModels) {
      const provider = resolveModelProviderName(model);
      (groups[provider] ||= []).push(model);
    }
    return Object.entries(groups).sort(([a], [b]) => compareModelProviders(a, b));
  }, [gptAvailableModels]);

  const applyGptModel = React.useCallback(async (model: any) => {
    if (!currentChat?.id || !model?.name) return;

    setSelectedModel(model.name);
    setSelectedProvider(model.provider);
    recordRecent(model.name);
    setCurrentChat?.((chat: any) => chat ? { ...chat, model: model.name } : chat);
    // User-initiated model swap on a Custom GPT — distinguish from
    // the picker swap below via the `surface` property.
    track("model.selected", {
      model: model.name,
      provider: model.provider || null,
      surface: "gpt",
    });

    try {
      await apiClient.updateChat(currentChat.id, { model: model.name });
      toast.success(`Modelo actualizado: ${brandModelLabel(model)}`);
    } catch {
      toast.error("No se pudo actualizar el modelo del GPT");
    }
  }, [currentChat?.id, setCurrentChat, setSelectedModel, setSelectedProvider]);

  const [gptDialog, setGptDialog] = React.useState<null | "about" | "feedback" | "rate" | "report">(null);
  const [projectDialog, setProjectDialog] = React.useState<null | "about">(null);
  const [gptFeedback, setGptFeedback] = React.useState("");
  const [gptReport, setGptReport] = React.useState("");
  const [gptRating, setGptRating] = React.useState(0);
  const [hoveredGptRating, setHoveredGptRating] = React.useState(0);
  const [gptRatingNote, setGptRatingNote] = React.useState("");
  const gptRatingButtonRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const [isGptPinned, setIsGptPinned] = React.useState(false);

  const displayGptRating = hoveredGptRating || gptRating;
  const displayGptRatingLabel = getGptRatingLabel(displayGptRating);

  const handleGptRatingKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLButtonElement>, value: number) => {
    let nextRating = value;

    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      nextRating = Math.min(GPT_RATING_OPTIONS.length, value + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      nextRating = Math.max(1, value - 1);
    } else if (event.key === "Home") {
      nextRating = 1;
    } else if (event.key === "End") {
      nextRating = GPT_RATING_OPTIONS.length;
    } else {
      return;
    }

    event.preventDefault();
    setGptRating(nextRating);
    setHoveredGptRating(nextRating);
    gptRatingButtonRefs.current[nextRating - 1]?.focus();
  }, []);

  React.useEffect(() => {
    const gptId = currentChat?.customGpt?.id || currentChat?.customGptId;
    if (!gptId || typeof window === "undefined") {
      setIsGptPinned(false);
      return;
    }
    try {
      const pinned: string[] = JSON.parse(localStorage.getItem("sira:pinned-gpts") || "[]");
      setIsGptPinned(pinned.includes(gptId));
    } catch {
      setIsGptPinned(false);
    }
  }, [currentChat?.customGpt?.id, currentChat?.customGptId]);

  const togglePinGpt = React.useCallback(() => {
    const gptId = currentChat?.customGpt?.id || currentChat?.customGptId;
    if (!gptId || typeof window === "undefined") return;
    try {
      const pinned: string[] = JSON.parse(localStorage.getItem("sira:pinned-gpts") || "[]");
      const exists = pinned.includes(gptId);
      const next = exists ? pinned.filter((id) => id !== gptId) : [gptId, ...pinned];
      localStorage.setItem("sira:pinned-gpts", JSON.stringify(next));
      const metaKey = "sira:pinned-gpt-items";
      const existingMeta = JSON.parse(localStorage.getItem(metaKey) || "[]");
      const withoutCurrent = existingMeta.filter((item: any) => item?.id !== gptId);
      const nextMeta = exists
        ? withoutCurrent
        : [
            {
              id: gptId,
              name: currentChat?.customGpt?.name || "GPT",
              iconUrl: currentChat?.customGpt?.iconUrl || null,
              modelName: currentChat?.model || currentChat?.customGpt?.modelName || selectedModel,
            },
            ...withoutCurrent,
          ].slice(0, 12);
      localStorage.setItem(metaKey, JSON.stringify(nextMeta));
      window.dispatchEvent(new CustomEvent("siragpt:pinned-gpts-changed"));
      setIsGptPinned(!exists);
      toast.success(exists ? "GPT quitado de la barra lateral" : "GPT fijado en la barra lateral");
    } catch {
      toast.error("No se pudo actualizar el GPT fijado");
    }
  }, [currentChat?.customGpt?.id, currentChat?.customGptId, currentChat?.customGpt?.name, currentChat?.customGpt?.iconUrl, currentChat?.customGpt?.modelName, currentChat?.model, selectedModel]);

  const submitGptFeedback = React.useCallback((kind: "feedback" | "rate" | "report") => {
    const gptId = currentChat?.customGpt?.id || currentChat?.customGptId;
    const payload = {
      gptId,
      chatId: currentChat?.id,
      kind,
      rating: kind === "rate" ? gptRating : undefined,
      text: kind === "report" ? gptReport.trim() : kind === "rate" ? gptRatingNote.trim() : gptFeedback.trim(),
      createdAt: new Date().toISOString(),
    };
    try {
      const key = "sira:gpt-actions";
      const existing = JSON.parse(localStorage.getItem(key) || "[]");
      localStorage.setItem(key, JSON.stringify([payload, ...existing].slice(0, 100)));
      toast.success(kind === "report" ? "Reporte guardado" : kind === "rate" ? "Valoración guardada" : "Comentarios guardados");
      setGptDialog(null);
      setGptFeedback("");
      setGptReport("");
      if (kind === "rate") {
        setGptRating(0);
        setHoveredGptRating(0);
        setGptRatingNote("");
      }
    } catch {
      toast.error("No se pudo guardar la acción");
    }
  }, [currentChat?.customGpt?.id, currentChat?.customGptId, currentChat?.id, gptFeedback, gptRating, gptRatingNote, gptReport]);

  const project = currentChat?.project;
  const projectName = project?.name || String(currentChat?.title || "Empresa").replace(/^Chat in\s+/i, "");
  const activeProjectModelName = currentChat?.model || selectedModel;
  const selectedProjectModel = React.useMemo(() => {
    return availableModels.find((m: any) => m.name === activeProjectModelName);
  }, [availableModels, activeProjectModelName]);
  const projectCounts = project?._count || {
    files: project?.files?.length || 0,
    chats: 0,
    memories: 0,
    documents: project?.documents?.length || 0,
  };

  const applyProjectModel = React.useCallback(async (model: any) => {
    if (!currentChat?.id || !model?.name) return;
    setSelectedModel(model.name);
    setSelectedProvider(model.provider);
    recordRecent(model.name);
    setCurrentChat?.((chat: any) => chat ? { ...chat, model: model.name } : chat);

    try {
      await apiClient.updateChat(currentChat.id, { model: model.name });
      toast.success(`Modelo de la empresa actualizado: ${brandModelLabel(model)}`);
    } catch {
      toast.error("No se pudo actualizar el modelo de la empresa");
    }
  }, [currentChat?.id, setCurrentChat, setSelectedModel, setSelectedProvider]);

  const startNewProjectChat = React.useCallback(async () => {
    const projectId = currentChat?.project?.id || currentChat?.projectId;
    if (!projectId) return;
    try {
      const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null;
      const request = await apiClient.prepareMutatingFetch({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          title: `Chat in ${projectName}`.slice(0, 120),
          model: activeProjectModelName,
        }),
      });
      const response = await authenticatedFetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"}/projects/${projectId}/chat`, request);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.chat?.id) throw new Error(data?.error || "No se pudo crear el chat de la empresa");
      localStorage.setItem("currentChatId", data.chat.id);
      window.location.href = agentsHomeHref(`id=${data.chat.id}`);
    } catch (error) {
      toast.error(error instanceof TypeError ? "Sin conexión con el servidor. Revisa tu red e inténtalo de nuevo." : (error instanceof Error && error.message) || "No se pudo crear el chat de la empresa");
    }
  }, [currentChat?.project?.id, currentChat?.projectId, projectName, activeProjectModelName]);

  const copyProjectLink = React.useCallback(async () => {
    const projectId = currentChat?.project?.id || currentChat?.projectId;
    if (!projectId) return;
    const r = await copyTextSafe(`${window.location.origin}/projects/${projectId}`);
    if (r.ok) toast.success("Enlace de la empresa copiado");
    else toast.error("No se pudo copiar el enlace de la empresa. Cópialo manualmente.");
  }, [currentChat?.project?.id, currentChat?.projectId]);

  const ModelLogo = ({ model, compact = false }: { model: any; compact?: boolean }) => {
    const iconName = resolveModelIconName(model);
    // Unbranded catalog rows (OpenRouter-synced, unknown vendors) resolve to
    // the generic bot or the OpenRouter mark, which renders invisibly on the
    // light menu. Show a neutral monogram of the model's own name instead.
    if (iconName === "Bot" || iconName === "OpenRouterLogo") {
      const monogram = (getModelDisplayLabel(model).match(/[\p{L}\p{N}]/u)?.[0] || "M").toUpperCase();
      return (
        <span
          className={cn("model-logo-chip chat-model-icon model-logo-monogram", compact && "model-logo-chip--sm")}
          data-model-brand="other"
          aria-hidden
        >
          {monogram}
        </span>
      );
    }
    return (
      <span
        className={cn("model-logo-chip chat-model-icon", compact && "model-logo-chip--sm")}
        data-model-brand={getModelBrandKey(model)}
      >
        <IconProvider name={iconName} size={compact ? 14 : 20} />
      </span>
    );
  };

  const ProviderHeading = ({ provider, models }: { provider: string; models: any[] }) => {
    const sample = models[0] ? { ...models[0], provider } : { provider };
    return (
      <div className="model-provider-heading">
        <ModelLogo model={sample} compact />
        <span className="min-w-0 flex-1 truncate">{brandProviderLabel(provider)}</span>
        <span className="model-provider-count">{models.length}</span>
      </div>
    );
  };


  // If this is a video chat type, show video model
  if (chatTypes === "video") {
    const videoModels = filterAdminVisibleVideoModels(
      Array.isArray(availableModels) ? availableModels : [],
    );
    selectedVideoModelData = videoModels.find((m: any) => m.name === selectedModel) || videoModels[0];

    // Filter video models based on search
    const filteredVideoModels = videoModels.filter((model) =>
      model.displayName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      model.name.toLowerCase().includes(searchQuery.toLowerCase())
    );

    return (
      <DropdownMenu onOpenChange={(open) => {
        if (!open) setSearchQuery("");
      }}>
        <DropdownMenuTrigger className="chat-model-trigger flex items-center gap-2 px-3 py-2 rounded-md bg-background hover:bg-muted transition">
          <Video className="h-4 w-4" />
          <span className="chat-model-label text-sm font-medium truncate">{selectedVideoModelData ? brandModelLabel(selectedVideoModelData) : 'Select Video Model'}</span>
          <div className="flex items-center gap-1">
            <div className="w-2 h-2 bg-green-500 rounded-full" title="API Key configured" />
            <ChevronDown className="h-4 w-4 opacity-70" />
          </div>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[calc(100vw-1.5rem)] p-0 sm:w-56">
          <div className="p-2 border-b">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Buscar modelos…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 h-8 text-sm"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </div>
          </div>
          <ScrollArea className="h-[250px]">
            <div className="p-1">
              {filteredVideoModels.length > 0 ? (
                filteredVideoModels.map((model: any) => (
                  <DropdownMenuItem
                    key={model.name}
                    onSelect={() => {
                      setSelectedModel(model.name);
                      setSearchQuery("");
                      // Video model swap — separate surface so video-
                      // specific funnels stay distinct from text models.
                      track("model.selected", {
                        model: model.name,
                        provider: (model as any).provider || null,
                        surface: "video-picker",
                      });
                    }}
                    className="flex items-center gap-2 py-2"
                  >
                    <Video className="h-5 w-5 flex-shrink-0" />
                    <div className="flex flex-col flex-1">
                      <span className="text-sm">{brandModelLabel(model)}</span>
                    </div>
                  </DropdownMenuItem>
                ))
              ) : (
                <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                  No models found
                </div>
              )}
            </div>
          </ScrollArea>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }



  if ((currentChat?.projectId || currentChat?.project) && !(currentChat?.customGptId || currentChat?.customGpt)) {
    const activeModelLabel = brandModelLabel(selectedProjectModel || activeProjectModelName || "Modelo");

    return (
      <>
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(
              "chat-context-trigger group/project inline-flex h-11 max-w-[360px] items-center gap-2 rounded-2xl px-3",
              "bg-emerald-500/10 text-foreground hover:bg-emerald-500/15",
              "text-[15px] font-semibold tracking-tight",
              "transition-colors duration-200",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              "data-[state=open]:bg-emerald-500/15",
            )}
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
              <FolderOpen className="h-4 w-4" />
            </span>
            <span className="min-w-0 truncate">{projectName}</span>
            <ChevronDown className="h-4 w-4 shrink-0 opacity-55 transition-transform duration-200 group-data-[state=open]/project:rotate-180" />
          </DropdownMenuTrigger>

          <DropdownMenuContent align="start" sideOffset={8} collisionPadding={12} className="w-[calc(100vw-1.5rem)] overflow-hidden rounded-3xl border-border/70 p-2 shadow-2xl sm:w-[342px]">
            <div className="mb-1 flex items-center gap-3 rounded-2xl px-2 py-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                <FolderOpen className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{projectName}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {activeModelLabel} · {projectCounts.files} archivos · {projectCounts.documents} docs
                </div>
              </div>
            </div>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="h-12 rounded-2xl px-3 text-[15px]">
                <div className="flex items-center gap-3">
                  <Settings className="h-4 w-4" />
                  <span>Modelo</span>
                </div>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="gpt-model-submenu model-picker-content w-[min(calc(100vw-1.25rem),20rem)] max-h-[min(70dvh,28rem)] overflow-hidden rounded-2xl p-1.5">
                  <div className="gpt-model-submenu-title relative z-10 px-2.5 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-muted-foreground">
                    Modelos disponibles para esta empresa
                  </div>
                  <ScrollArea className="gpt-model-submenu-scroll relative z-10 h-[min(58dvh,22rem)] pr-1">
                    {gptModelsByProvider.length > 0 ? (
                      <div className="space-y-2">
                        {gptModelsByProvider.map(([provider, models]) => (
                          <div key={provider}>
                            <ProviderHeading provider={provider} models={models} />
                            <div className="space-y-0.5">
                              {models.map((model: any) => {
                                const isActive = model.name === activeProjectModelName;
                                const isComingSoon = Boolean(model.comingSoon);
                                const label = getModelDisplayLabel(model);
                                const attribution = brandProviderLabel(resolveModelAttributionName(model));
                                return (
                                  <DropdownMenuItem
                                    key={model.name}
                                    onSelect={(event) => {
                                      event.preventDefault();
                                      if (!isComingSoon) applyProjectModel(model);
                                    }}
                                    disabled={isComingSoon}
                                    data-selected={isActive ? "true" : undefined}
                                    className={cn("model-picker-row min-h-12 rounded-xl px-2.5 py-2", isComingSoon && "cursor-default opacity-55")}
                                  >
                                    <ModelLogo model={model} />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5">
                                        <div className="liquid-label truncate text-[13.5px] font-semibold leading-5 text-neutral-900 dark:text-foreground">{label}</div>
                                        {isComingSoon && (
                                          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Pronto</span>
                                        )}
                                      </div>
                                      <div className="truncate text-[12px] font-medium leading-4 text-neutral-500 dark:text-muted-foreground">{attribution}</div>
                                    </div>
                                    {isActive && <Check className="ml-2 h-4 w-4 shrink-0" />}
                                  </DropdownMenuItem>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="px-3 py-8 text-center text-sm text-muted-foreground">
                        No hay modelos disponibles
                      </div>
                    )}
                  </ScrollArea>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>

            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); startNewProjectChat(); }} className="h-12 rounded-2xl px-3 text-[15px]">
              <PenSquare className="mr-3 h-5 w-5" />
              Nuevo chat en empresa
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setProjectDialog("about"); }} className="h-12 rounded-2xl px-3 text-[15px]">
              <Info className="mr-3 h-5 w-5" />
              Instrucciones y contexto
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                const projectId = currentChat?.project?.id || currentChat?.projectId;
                if (projectId) window.location.href = `/projects/${projectId}`;
              }}
              className="h-12 rounded-2xl px-3 text-[15px]"
            >
              <FolderOpen className="mr-3 h-5 w-5" />
              Abrir empresa
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); copyProjectLink(); }} className="h-12 rounded-2xl px-3 text-[15px]">
              <Link2 className="mr-3 h-5 w-5" />
              Copiar enlace
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Dialog open={projectDialog !== null} onOpenChange={(open) => !open && setProjectDialog(null)}>
          <DialogContent className="max-w-md rounded-3xl">
            <DialogHeader>
              <DialogTitle>{projectName}</DialogTitle>
              <DialogDescription>
                Este chat usa instrucciones, archivos, documentos y memoria aislados de la empresa.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-2xl border border-border/60 p-3">
                  <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Archivos</div>
                  <div className="mt-1 text-lg font-semibold">{projectCounts.files}</div>
                </div>
                <div className="rounded-2xl border border-border/60 p-3">
                  <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Documentos</div>
                  <div className="mt-1 text-lg font-semibold">{projectCounts.documents}</div>
                </div>
              </div>
              <div className="rounded-2xl border border-border/60 p-3">
                <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Modelo activo</div>
                <div className="mt-1 font-medium">{activeModelLabel}</div>
              </div>
              <div className="rounded-2xl border border-border/60 p-3">
                <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Instrucciones</div>
                <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground">
                  {project?.instructions || "Sin instrucciones configuradas."}
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setProjectDialog(null)}>Cerrar</Button>
              {(currentChat?.project?.id || currentChat?.projectId) && (
                <Button onClick={() => { window.location.href = `/projects/${currentChat?.project?.id || currentChat?.projectId}` }}>
                  Abrir empresa
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  // If this chat is associated with a custom GPT, show GPT info instead of model selector
  if (currentChat?.customGptId || currentChat?.customGpt) {
    const customGpt = currentChat?.customGpt;
    const customGptName = customGpt?.name || String(currentChat?.title || "Custom GPT").replace(/^Chat with\s+/i, "");
    const customGptIcon = customGpt?.iconUrl;
    const customGptCreatorId = customGpt?.creatorId || customGpt?.creator?.id;
    const isCustomGptOwner = Boolean(user?.id && customGptCreatorId && customGptCreatorId === user.id);
    const customGptIconSrc = resolveGptIconImageUrl(customGptIcon, {
      baseUrl: process.env.NEXT_PUBLIC_IMAGE_URL || process.env.NEXT_PUBLIC_API_URL,
    });
    const customGptTextIcon = String(customGptIcon || "").trim();
    const activeModelLabel = brandModelLabel(selectedGptModel || currentChat?.model || customGpt?.modelName || selectedModel || "Modelo");
    const activeModelName = currentChat?.model || customGpt?.modelName || selectedModel;
    const gptMenuItemClass = "h-11 rounded-xl px-2.5 text-[13px] font-medium";
    const gptMenuIconClass = "mr-2.5 h-4 w-4 shrink-0 text-muted-foreground";

    const GptIcon = () => customGptIconSrc ? (
      <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-full bg-background ring-1 ring-border/60 shadow-sm">
        <NextImage unoptimized width={32} height={32}
          src={customGptIconSrc}
          alt={`${customGptName} icon`}
          className="h-full w-full object-cover"
        />
      </span>
    ) : customGptTextIcon && !/^https?:|data:|blob:/i.test(customGptTextIcon) && !customGptTextIcon.startsWith("/") ? (
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-fuchsia-500 to-indigo-600 text-sm text-white shadow-sm ring-1 ring-white/30">
        {customGptTextIcon}
      </span>
    ) : (
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-purple-100 text-purple-700 shadow-sm ring-1 ring-purple-200/70 dark:bg-purple-500/15 dark:text-purple-300 dark:ring-purple-400/20">
        <Bot className="h-4 w-4" />
      </span>
    );

    return (
      <>
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(
              "chat-context-trigger group/gpt inline-flex h-11 max-w-[360px] items-center gap-2 rounded-2xl px-3",
              "bg-muted/50 text-foreground hover:bg-muted",
              "text-[15px] font-semibold tracking-tight",
              "transition-colors duration-200",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              "data-[state=open]:bg-muted",
            )}
          >
            <GptIcon />
            <span className="min-w-0 truncate">{customGptName}</span>
            <ChevronDown className="h-4 w-4 shrink-0 opacity-55 transition-transform duration-200 group-data-[state=open]/gpt:rotate-180" />
          </DropdownMenuTrigger>

          <DropdownMenuContent align="start" sideOffset={8} collisionPadding={12} className="gpt-context-menu w-[min(calc(100vw-1rem),18.25rem)] max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl border border-neutral-200 bg-white p-1.5 text-neutral-900 shadow-xl dark:border-border/70 dark:bg-background/95 dark:text-foreground dark:backdrop-blur">
            <div className="mb-1 flex items-center gap-2.5 rounded-xl px-2.5 py-2">
              <GptIcon />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold leading-5">{customGptName}</div>
                <div className="truncate text-[11px] font-medium leading-4 text-muted-foreground">{activeModelLabel}</div>
              </div>
            </div>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger className={cn(gptMenuItemClass, "justify-between")}>
                <div className="flex min-w-0 items-center">
                  <Settings className={gptMenuIconClass} />
                  <span>Modelo</span>
                </div>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent sideOffset={8} collisionPadding={12} className="gpt-model-submenu model-picker-content w-[min(calc(100vw-1.25rem),20rem)] max-h-[min(70dvh,28rem)] overflow-hidden rounded-2xl p-1.5">
                  <div className="gpt-model-submenu-title relative z-10 px-2.5 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-muted-foreground">
                    Todos los modelos disponibles
                  </div>
                  <ScrollArea className="gpt-model-submenu-scroll relative z-10 h-[min(58dvh,22rem)] pr-1">
                    {gptModelsByProvider.length > 0 ? (
                      <div className="space-y-2">
                        {gptModelsByProvider.map(([provider, models]) => (
                          <div key={provider}>
                            <ProviderHeading provider={provider} models={models} />
                            <div className="space-y-0.5">
                              {models.map((model: any) => {
                                const isActive = model.name === activeModelName;
                                const isComingSoon = Boolean(model.comingSoon);
                                const label = getModelDisplayLabel(model);
                                const attribution = brandProviderLabel(resolveModelAttributionName(model));
                                return (
                                  <DropdownMenuItem
                                    key={model.name}
                                    onSelect={(event) => {
                                      event.preventDefault();
                                      if (!isComingSoon) applyGptModel(model);
                                    }}
                                    disabled={isComingSoon}
                                    data-selected={isActive ? "true" : undefined}
                                    className={cn("model-picker-row min-h-12 rounded-xl px-2.5 py-2", isComingSoon && "cursor-default opacity-55")}
                                  >
                                    <ModelLogo model={model} />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5">
                                        <div className="liquid-label truncate text-[13.5px] font-semibold leading-5 text-neutral-900 dark:text-foreground">{label}</div>
                                        {isComingSoon && (
                                          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Pronto</span>
                                        )}
                                      </div>
                                      <div className="truncate text-[12px] font-medium leading-4 text-neutral-500 dark:text-muted-foreground">{attribution}</div>
                                    </div>
                                    {isActive && <Check className="ml-2 h-4 w-4 shrink-0" />}
                                  </DropdownMenuItem>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="px-3 py-8 text-center text-sm text-muted-foreground">
                        No hay modelos disponibles
                      </div>
                    )}
                  </ScrollArea>
                  {isCustomGptOwner && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => {
                          if (customGpt?.id) window.location.href = `/gpts/create?edit=${customGpt.id}`;
                        }}
                        className="rounded-2xl px-3 py-3 text-[15px]"
                      >
                        Configurar GPT...
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>

            <DropdownMenuSeparator className="my-1" />

            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); startNewGptChat(); }} className={gptMenuItemClass}>
              <PenSquare className={gptMenuIconClass} />
              Nuevo chat
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setGptDialog("about"); }} className={gptMenuItemClass}>
              <Info className={gptMenuIconClass} />
              Acerca de
            </DropdownMenuItem>
            {isCustomGptOwner && (
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  if (customGpt?.id) window.location.href = `/gpts/create?edit=${customGpt.id}`;
                }}
                className={gptMenuItemClass}
              >
                <Lock className={gptMenuIconClass} />
                Configuración de privacidad
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); togglePinGpt(); }} className={gptMenuItemClass}>
              <Pin className={gptMenuIconClass} />
              {isGptPinned ? "Quitar de barra" : "Fijar en barra"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); copyGptLink(); }} className={gptMenuItemClass}>
              <Link2 className={gptMenuIconClass} />
              Copiar enlace
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setGptDialog("feedback"); }} className={gptMenuItemClass}>
              <MessageCircle className={gptMenuIconClass} />
              Comentarios
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setGptDialog("rate"); }} className={gptMenuItemClass}>
              <MessageSquare className={gptMenuIconClass} />
              Valorar
            </DropdownMenuItem>
            <DropdownMenuSeparator className="my-1" />
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setGptDialog("report"); }} className={cn(gptMenuItemClass, "text-destructive focus:text-destructive")}>
              <Flag className="mr-2.5 h-4 w-4 shrink-0" />
              Denunciar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Dialog
          open={gptDialog !== null}
          onOpenChange={(open) => {
            if (!open) {
              setGptDialog(null);
              setHoveredGptRating(0);
            }
          }}
        >
          <DialogContent
            overlayClassName={gptDialog === "rate" ? "bg-black/60 backdrop-blur-sm" : undefined}
            className={cn(
              gptDialog === "rate"
                ? "max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[460px] gap-0 overflow-hidden rounded-[20px] border border-border/70 bg-background/95 p-0 shadow-[0_24px_80px_rgba(23,23,23,0.28)] backdrop-blur-xl sm:rounded-[20px]"
                : "max-w-md rounded-3xl",
            )}
            onOpenAutoFocus={(event) => {
              if (gptDialog !== "rate") return;
              event.preventDefault();
              window.setTimeout(() => {
                gptRatingButtonRefs.current[(gptRating || 1) - 1]?.focus();
              }, 0);
            }}
            onEscapeKeyDown={() => setHoveredGptRating(0)}
          >
            {gptDialog === "about" && (
              <>
                <DialogHeader>
                  <DialogTitle>{customGptName}</DialogTitle>
                  <DialogDescription>
                    {customGpt?.description || "GPT personalizado configurado en siraGPT."}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3 text-sm">
                  <div className="rounded-2xl border border-border/60 p-3">
                    <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Modelo activo</div>
                    <div className="mt-1 font-medium">{activeModelLabel}</div>
                  </div>
                  <div className="rounded-2xl border border-border/60 p-3">
                    <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Instrucciones</div>
                    <div className="mt-1 max-h-32 overflow-auto text-muted-foreground">{customGpt?.instructions || "Sin instrucciones visibles."}</div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setGptDialog(null)}>Cerrar</Button>
                  {isCustomGptOwner && customGpt?.id && <Button onClick={() => { window.location.href = `/gpts/create?edit=${customGpt.id}` }}>Configurar</Button>}
                </DialogFooter>
              </>
            )}

            {gptDialog === "feedback" && (
              <>
                <DialogHeader>
                  <DialogTitle>Enviar comentarios</DialogTitle>
                  <DialogDescription>Deja una nota sobre la calidad o comportamiento de este GPT.</DialogDescription>
                </DialogHeader>
                <Textarea value={gptFeedback} onChange={(event) => setGptFeedback(event.target.value)} placeholder="Escribe tus comentarios..." className="min-h-28" />
                <DialogFooter>
                  <Button variant="outline" onClick={() => setGptDialog(null)}>Cancelar</Button>
                  <Button onClick={() => submitGptFeedback("feedback")} disabled={!gptFeedback.trim()}>Guardar</Button>
                </DialogFooter>
              </>
            )}

            {gptDialog === "rate" && (
              <>
                <div className="px-5 pb-5 pt-6 sm:px-7 sm:pb-7 sm:pt-7">
                  <DialogHeader className="space-y-2 pr-8 text-left">
                    <DialogTitle className="text-[1.35rem] font-semibold leading-7 tracking-normal sm:text-2xl">
                      ¿Qué te pareció este GPT?
                    </DialogTitle>
                    <DialogDescription className="text-sm leading-6 text-muted-foreground">
                      Tu valoración ayuda a mejorar la experiencia.
                    </DialogDescription>
                  </DialogHeader>

                  <div className="mt-7 space-y-5">
                    <div className="space-y-3">
                      <div
                        role="radiogroup"
                        aria-label="Valoración del GPT"
                        className="flex items-center justify-center gap-2.5 sm:gap-3"
                        onMouseLeave={() => setHoveredGptRating(0)}
                      >
                        {GPT_RATING_OPTIONS.map((option) => {
                          const { value, label } = option;
                          const isPreviewed = displayGptRating >= value;
                          const isSelected = gptRating >= value;

                          return (
                            <button
                              key={value}
                              ref={(node) => {
                                gptRatingButtonRefs.current[value - 1] = node;
                              }}
                              type="button"
                              role="radio"
                              aria-checked={gptRating === value}
                              aria-label={`Valorar con ${value} ${value === 1 ? "estrella" : "estrellas"}: ${label}`}
                              tabIndex={gptRating === 0 ? (value === 1 ? 0 : -1) : (gptRating === value ? 0 : -1)}
                              onClick={() => setGptRating(value)}
                              onFocus={() => setHoveredGptRating(value)}
                              onBlur={() => setHoveredGptRating(0)}
                              onMouseEnter={() => setHoveredGptRating(value)}
                              onKeyDown={(event) => handleGptRatingKeyDown(event, value)}
                              className={cn(
                                "group flex h-12 w-12 items-center justify-center rounded-full border shadow-sm transition-all duration-200 sm:h-14 sm:w-14",
                                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                                "hover:-translate-y-0.5 hover:scale-105 active:translate-y-0 active:scale-100",
                                isPreviewed
                                  ? "border-amber-300 bg-amber-50 text-amber-500 shadow-[0_10px_24px_rgba(166,166,166,0.18)] dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-300"
                                  : "border-zinc-200 bg-white text-zinc-400 hover:border-amber-200 hover:bg-amber-50/70 hover:text-amber-500 dark:border-white/10 dark:bg-white/[0.03] dark:text-zinc-500 dark:hover:border-amber-400/35 dark:hover:bg-amber-400/10 dark:hover:text-amber-300",
                                isSelected && "ring-1 ring-amber-300/60 dark:ring-amber-400/35",
                              )}
                            >
                              <Star
                                aria-hidden="true"
                                className={cn(
                                  "h-6 w-6 transition-all duration-200 sm:h-7 sm:w-7",
                                  isPreviewed && "fill-current drop-shadow-[0_2px_6px_rgba(166,166,166,0.25)]",
                                )}
                              />
                            </button>
                          );
                        })}
                      </div>

                      <div className="min-h-7 text-center" aria-live="polite">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-3 py-1 text-sm font-medium transition-colors",
                            displayGptRatingLabel
                              ? "bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-200"
                              : "text-muted-foreground",
                          )}
                        >
                          {displayGptRatingLabel || "Sin valoración aún"}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label htmlFor="gpt-rating-note" className="text-sm font-medium text-foreground">
                        Comentario opcional
                      </label>
                      <Textarea
                        id="gpt-rating-note"
                        value={gptRatingNote}
                        onChange={(event) => setGptRatingNote(event.target.value)}
                        placeholder="Cuéntanos qué podríamos mejorar…"
                        aria-label="Comentario opcional para la valoración"
                        rows={4}
                        className="min-h-[104px] resize-none rounded-2xl border-border/70 bg-muted/30 px-4 py-3 text-sm leading-6 shadow-inner shadow-black/[0.02] transition focus-visible:ring-2 focus-visible:ring-zinc-400/50 focus-visible:ring-offset-0 dark:bg-white/[0.03]"
                      />
                    </div>
                  </div>
                </div>

                <DialogFooter className="gap-2 border-t border-border/60 bg-muted/20 px-5 py-4 sm:flex-row sm:justify-end sm:space-x-0 sm:px-7 [&>button]:w-full sm:[&>button]:w-auto">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setGptDialog(null);
                      setHoveredGptRating(0);
                    }}
                    className="h-11 rounded-xl border-border/70 bg-background px-5 text-foreground hover:bg-muted/70"
                  >
                    Cancelar
                  </Button>
                  <Button
                    onClick={() => submitGptFeedback("rate")}
                    disabled={gptRating === 0}
                    className="h-11 rounded-xl bg-zinc-950 px-5 text-white shadow-sm hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-500 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200 dark:disabled:bg-white/10 dark:disabled:text-white/35"
                  >
                    Guardar valoración
                  </Button>
                </DialogFooter>
              </>
            )}

            {gptDialog === "report" && (
              <>
                <DialogHeader>
                  <DialogTitle>Denunciar GPT</DialogTitle>
                  <DialogDescription>Describe el problema para dejarlo registrado localmente.</DialogDescription>
                </DialogHeader>
                <Textarea value={gptReport} onChange={(event) => setGptReport(event.target.value)} placeholder="Describe el problema..." className="min-h-28" />
                <DialogFooter>
                  <Button variant="outline" onClick={() => setGptDialog(null)}>Cancelar</Button>
                  <Button variant="destructive" onClick={() => submitGptFeedback("report")} disabled={!gptReport.trim()}>Guardar reporte</Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      </>
    );
  }

  // Filter models based on search query
  const filteredModels = availableModels.filter((model: any) =>
    model.displayName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    model.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    model.provider?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    resolveModelProviderName(model).toLowerCase().includes(searchQuery.toLowerCase())
  );

  const onPick = (model: any) => {
    setSelectedModel(model.name);
    setSelectedProvider(model.provider);
    recordRecent(model.name);
    setLastModel(model.name);
    setSearchQuery("");
    setRowMenu(null);
    if (currentChat?.id) {
      setCurrentChat?.((chat: any) => chat ? { ...chat, model: model.name } : chat);
      void apiClient.updateChat(currentChat.id, { model: model.name }).catch(() => {});
    }
    // Main model-picker funnel event. Programmatic model swaps
    // (auto-fallback, pickModelForTier, etc.) intentionally do NOT
    // emit — only direct user picks do. Dashboards can compare
    // surface=picker vs surface=gpt to see how much of model
    // churn comes from the dropdown vs Custom-GPT navigation.
    track("model.selected", {
      model: model.name,
      provider: model.provider || null,
      surface: "picker",
    });
  };

  const pinModel = (model: any) => {
    setPinnedModel(model.name);
    setPinnedModelState(model.name);
    onPick(model);
  };

  const unpinModel = (modelName: string) => {
    if (!isPinnedModel(modelName, pinnedModel)) return;
    clearPinnedModel();
    setPinnedModelState("");
    setRowMenu(null);
  };

  // ModelRow — single picker entry: brand logo, name, a one-line Spanish
  // tagline underneath and a Check on the active model (Claude-style).
  const ModelRow = ({ model }: { model: any }) => {
    const isSelected = model.name === selectedModel;
    const isComingSoon = Boolean(model.comingSoon);
    const isPinned = isPinnedModel(model.name, pinnedModel);
    const menuOpen = rowMenu === model.name;
    const label = getModelDisplayLabel(model);
    const tagline = getModelTagline(model);
    // Provider out of credit (server-side memo from a real turn). Still
    // selectable: the turn is answered by a funded model with a notice.
    const noCredit = model.billingStatus === "sin_saldo" && !isComingSoon;
    const ariaLabel = [label, noCredit ? "Sin saldo" : "", tagline].filter(Boolean).join(". ");
    return (
      <DropdownMenuItem
        aria-label={ariaLabel}
        title={label}
        onSelect={(event) => {
          const target = event.target as HTMLElement | null
          if (isComingSoon || target?.closest?.(".model-picker-row-more, .model-picker-row-menu")) {
            event.preventDefault()
            return
          }
          onPick(model)
        }}
        data-selected={isSelected ? "true" : undefined}
        disabled={isComingSoon}
        className={cn(
          "model-picker-row group/row relative flex min-h-[2.75rem] cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5",
          "text-foreground/90 focus:bg-transparent data-[highlighted]:bg-transparent",
          isComingSoon && "cursor-default opacity-55",
        )}
      >
        <ModelLogo model={model} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="liquid-label block truncate text-[13px] font-medium leading-[1.15rem]">
              {label}
            </span>
            {isPinned && (
              <span className="model-picker-pin shrink-0 text-[9px] leading-none text-muted-foreground/80" aria-hidden>
                •
              </span>
            )}
            {isComingSoon && (
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Pronto
              </span>
            )}
            {noCredit && (
              <span
                data-testid="model-picker-no-credit"
                title="El proveedor de este modelo no tiene saldo ahora. Si lo eliges, SiraGPT responde con otro modelo y te lo indica."
                className="shrink-0 rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
              >
                Sin saldo
              </span>
            )}
          </span>
          {tagline ? (
            <span className="model-picker-row-tagline block truncate">{tagline}</span>
          ) : null}
        </span>
        <Check
          className={cn("model-picker-row-check", !isSelected && "invisible")}
          strokeWidth={2.2}
          aria-hidden
        />
        <button
          type="button"
          aria-label="Más opciones"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="model-picker-row-more -mr-0.5 shrink-0 rounded px-1 py-0.5 text-[11px] font-medium leading-none tracking-widest text-muted-foreground/70 hover:text-foreground"
          onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setRowMenu((current) => current === model.name ? null : model.name);
          }}
        >
          ...
        </button>
        {menuOpen && (
          <div
            role="menu"
            className="model-picker-row-menu absolute right-1 top-full z-30 mt-0.5 min-w-[8.5rem] rounded-md border bg-popover p-1 text-[12px] shadow-md"
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            {!isSelected && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full rounded-sm px-2 py-1.5 text-left text-foreground hover:bg-muted/70"
                onClick={() => onPick(model)}
              >
                Usar en este chat
              </button>
            )}
            {isPinned ? (
              <button
                type="button"
                role="menuitem"
                className="flex w-full rounded-sm px-2 py-1.5 text-left text-foreground hover:bg-muted/70"
                onClick={() => unpinModel(model.name)}
              >
                Quitar fijo
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="flex w-full rounded-sm px-2 py-1.5 text-left text-foreground hover:bg-muted/70"
                onClick={() => pinModel(model)}
              >
                Fijar modelo
              </button>
            )}
          </div>
        )}
      </DropdownMenuItem>
    );
  };

  // Default model selector for regular chats
  return (
    <DropdownMenu onOpenChange={(open) => {
      if (open) { void refreshModels?.(); }
      else {
        setSearchQuery("");
        setRowMenu(null);
      }
    }}>
      {/* Model selector trigger — h-10, medium weight, subtle surface.
          The always-on red dot was removed: it was a dead indicator
          (every model showed "API Key required" regardless of state),
          which is visual noise and contradicts the premium target. */}
      <DropdownMenuTrigger
        className={cn(
          "chat-model-trigger group/model inline-flex h-10 items-center gap-2 rounded-xl px-3",
          "bg-transparent text-foreground",
          "border border-transparent",
          "text-[13.5px] font-semibold",
          "transition-[background-color,border-color,color] duration-base ease-smooth",
          "hover:bg-muted/45 hover:border-border/40",
          "active:bg-muted/55",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:ring-offset-1 focus-visible:ring-offset-background",
          "data-[state=open]:bg-muted/55 data-[state=open]:border-border/50",
        )}
      >
        {selectedModelData && <ModelLogo model={selectedModelData} compact />}
        <span className="chat-model-label min-w-0 max-w-[180px] truncate font-medium">
          {selectedModelData ? getModelDisplayLabel(selectedModelData) : selectedModel ? brandModelLabel(selectedModel) : "Sin modelos activos"}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-55 transition-transform duration-200 group-data-[state=open]/model:rotate-180" strokeWidth={2} />
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        data-testid="composer-model-menu"
        className="model-picker-content w-[min(calc(100vw-1.5rem),20rem)] overflow-hidden p-0"
      >
        <div className="model-picker-search-shell hidden sm:block">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" aria-hidden />
            <Input
              placeholder="Buscar modelos"
              aria-label="Buscar modelos"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="model-picker-search-input h-9 rounded-lg border-0 bg-transparent pl-8 pr-2 text-base shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-[13px]"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                // Arrow keys hand focus to the list so the menu stays fully
                // keyboard driven; every other key stays in the field.
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  const first = (e.currentTarget.closest(".model-picker-content") as HTMLElement | null)
                    ?.querySelector<HTMLElement>('.model-picker-list [role="menuitem"]:not([data-disabled])');
                  first?.focus();
                  return;
                }
                e.stopPropagation();
              }}
            />
          </div>
        </div>

        <ScrollArea className="chat-model-menu-scroll h-[min(52dvh,300px)]">
          {filteredModels.length > 0 ? (
            <div className="model-picker-list flex flex-col gap-px px-1.5 pb-1.5 pt-1">
              {filteredModels.map((model: any) => (
                <ModelRow key={model.name} model={model} />
              ))}
            </div>
          ) : (
            <div className="model-picker-empty" role="status">
              <Search className="h-4 w-4 text-muted-foreground/60" aria-hidden />
              <span className="model-picker-empty-title">
                {searchQuery ? `Sin resultados para «${searchQuery.trim()}»` : "Sin modelos disponibles"}
              </span>
              {searchQuery ? (
                <span className="model-picker-empty-hint">Prueba con otro nombre o proveedor.</span>
              ) : null}
            </div>
          )}
        </ScrollArea>

        {typeof setSelectedEffort === "function" && modelSupportsComposerEffort(selectedModelData) ? (
          <div className="model-picker-footer">
            <ComposerEffortSubmenu
              selectedEffort={selectedEffort}
              setSelectedEffort={setSelectedEffort}
            />
          </div>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}, areNavbarModelSelectorPropsEqual);

const WORK_MODE_STORAGE_KEY = 'sira:chat:work-mode';

const EMPTY_CHAT_MESSAGES: any[] = []
const EMPTY_WORKSPACE_IMAGES: readonly WorkspaceImage[] = Object.freeze([])
type VoiceStudioChatFile = { id: string; name: string; mimeType: string | null; size?: number | null }
const EMPTY_VOICE_STUDIO_CHAT_FILES: readonly VoiceStudioChatFile[] = Object.freeze([])

type ChatMessageListProps = {
  chatId: string | null
  messages: any[]
  pendingMessages: QueuedComposerMessage[]
  researchCards: ReadonlyMap<string, ResearchBadge>
  onOpenResearch: (id: string) => void
  isStreaming: boolean
  radixViewport: HTMLElement | null
  user: any
  onRegenerate: (messageId: string) => void | Promise<void>
  onBranch: (messageId: string) => void | Promise<void>
  updateMessageInChat: (messageId: string, newContent: string, files?: any[]) => RevisionDispatch
  onToggleSplitView: (content: any) => void
  onDocumentPreview: (target: DocumentPreviewTarget) => void
  onAttachmentPreview: (attachment: AttachmentLike, siblings: AttachmentLike[], index: number) => void
  onImagePreview: (asset: WorkspaceImage) => void
  focusImageMessage?: { id: string; request: number } | null
  onCreateDocument: (answer: AnswerSource) => void
  onOpenSources: (payload: { sources: any[]; activity: any; memory?: any[]; memoryMeta?: any; messageId?: string }) => void
}

// The transcript is intentionally isolated from composer state. Typing used
// to reconcile every message (including Markdown and artifact renderers) on
// each keystroke because the list lived inside ChatInterfaceContent. Keeping
// stable callback props lets React skip that entire subtree until messages or
// streaming state actually change.
const ChatMessageList = React.memo(function ChatMessageList({
  chatId,
  messages: rawMessages,
  researchCards,
  onOpenResearch,
  pendingMessages,
  isStreaming,
  radixViewport,
  user,
  onRegenerate,
  onBranch,
  updateMessageInChat,
  onToggleSplitView,
  onDocumentPreview,
  onAttachmentPreview,
  onImagePreview,
  focusImageMessage,
  onOpenSources,
  onCreateDocument,
}: ChatMessageListProps) {
  const cloudProgress = useMediaDeliveryProgress({ chatId, ownerId: user?.id ?? null, messages: rawMessages })
  const { stableMessages, streamingMessage } = React.useMemo(() => {
    // Two passes are deliberate: the first collapses optimistic/server twins;
    // the second catches duplicates that become adjacent after hidden tool and
    // metadata messages are removed.
    const messages = dedupeMessages(rawMessages)
    const visible = (message: any) => Boolean(message.academic) || shouldRenderChatMessage(message)
    const lastMessage = messages[messages.length - 1]
    const streamingCandidate = isStreaming && isAssistantMessage(lastMessage)
      ? lastMessage
      : null
    const stable = dedupeMessages(
      streamingCandidate
        ? messages.slice(0, -1).filter(visible)
        : messages.filter(visible)
    )
    const streaming = streamingCandidate && shouldRenderChatMessage(streamingCandidate, true)
      ? streamingCandidate
      : null

    return { stableMessages: stable, streamingMessage: streaming }
  }, [isStreaming, rawMessages])
  // The live answer is appended to the SAME keyed list as the settled
  // messages, so when the stream ends it keeps its fiber (no remount, no
  // flash, no iframe/image reload, no lost trace/fold state). The Virtuoso
  // threshold counts the live item too, so the renderer never switches at
  // completion.
  // Pending rows are display-only: they neither change the model's current
  // history nor hide its streaming response when another prompt is submitted.
  const renderItems = React.useMemo(
    () => [...stableMessages, ...(streamingMessage ? [streamingMessage] : []), ...pendingMessages],
    [stableMessages, streamingMessage, pendingMessages],
  )
  const liveMessageId = streamingMessage?.id ?? null
  const readingPrompts = React.useMemo(() => readingPromptLinks(stableMessages, chatId), [stableMessages, chatId])
  const reviewTargets = React.useMemo(() => documentPromptLinks(stableMessages, chatId), [stableMessages, chatId])
  const [review, setReview] = React.useState<{ chatId: string; id: string } | null>(null)
  const openReview = React.useCallback((id: string) => {
    if (chatId) setReview({ chatId, id })
  }, [chatId])
  const clearReview = React.useCallback(() => setReview(null), [])
  const imageMessageScrollRef = React.useRef<import('react-virtuoso').VirtuosoHandle>(null)
  // A long chat can have the question outside Virtuoso's mounted window.
  // The user row takes focus and acknowledges the request once mounted.
  React.useEffect(() => {
    if (!review) return
    const index = renderItems.findIndex(row => row.id === review.id && row.role === "USER")
    if (review.chatId !== chatId || index < 0) return clearReview()
    imageMessageScrollRef.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' })
  }, [chatId, clearReview, renderItems, review])
  // `renderItems` is a new array on every token flush, so the focus request
  // is handled once per `request`; otherwise it would re-center the old image
  // and steal focus from the composer on every streaming frame.
  const handledImageFocusRef = React.useRef<number | null>(null)
  const imageFocusFrameRef = React.useRef<number | null>(null)
  React.useEffect(() => () => {
    if (imageFocusFrameRef.current !== null) cancelAnimationFrame(imageFocusFrameRef.current)
  }, [])
  React.useEffect(() => {
    if (!focusImageMessage || handledImageFocusRef.current === focusImageMessage.request) return
    const index = renderItems.findIndex(message => message.id === focusImageMessage.id)
    if (index < 0) return
    handledImageFocusRef.current = focusImageMessage.request
    imageMessageScrollRef.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' })
    const targetId = focusImageMessage.id
    if (imageFocusFrameRef.current !== null) cancelAnimationFrame(imageFocusFrameRef.current)
    imageFocusFrameRef.current = requestAnimationFrame(() => {
      imageFocusFrameRef.current = null
      const element = Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]')).find(node => node.dataset.messageId === targetId)
      element?.scrollIntoView({ block: 'center', behavior: 'auto' })
      element?.focus({ preventScroll: true })
    })
  }, [focusImageMessage, renderItems])

  const renderItem = (message: any) => {
    const live = message.id === liveMessageId
    const research = researchCards.get(message.id)
    // Same element type at every keyed position: only the class and the
    // aria attributes toggle. No nested aria-live here: the parent
    // role="log" already announces additions (and is aria-busy while
    // streaming), so screen readers do not read every frame twice.
    return (
      <div
        key={message.id}
        className={live ? "streaming-message" : undefined}
        role={live ? "region" : undefined}
        aria-busy={live || undefined}
        aria-label={live ? "Respuesta del asistente en progreso" : undefined}
      >
        <ErrorBoundary label={`message:${message.id}`}>
          {research ? <ResearchProgress badge={research} onOpen={onOpenResearch} /> : message.academic?.warning && (
            <p role="status" className="my-3 text-sm text-muted-foreground">{message.academic.warning}</p>
          )}
          {(!message.academic || message.content) && <MessageComponent
            message={message}
            user={user}
            onRegenerate={message.queued ? () => {} : onRegenerate}
            reviewPromptId={reviewTargets.get(message.id)}
            readingPrompt={readingPrompts.get(message.id)}
            onReviewPrompt={reviewTargets.has(message.id) ? openReview : undefined}
            onRevisionFocused={review && review.chatId === chatId && message.id === review.id ? clearReview : undefined}
            onBranch={live || message.queued ? undefined : onBranch}
            updateMessageInChat={message.queued ? () => {} : updateMessageInChat}
            readonlyQueued={message.queued === true}
            cloudProgress={cloudProgress[message.id]}
            isStreaming={live}
            onToggleSplitView={onToggleSplitView}
            onDocumentPreview={onDocumentPreview}
            onAttachmentPreview={onAttachmentPreview}
            onImagePreview={onImagePreview}
            onOpenSources={live ? undefined : onOpenSources}
            onCreateDocument={live || message.queued ? undefined : onCreateDocument}
          />}
        </ErrorBoundary>
      </div>
    )
  }

  return (
    <>
      {radixViewport && renderItems.length > 40 ? (
        <Virtuoso
          ref={imageMessageScrollRef}
          data={renderItems}
          customScrollParent={radixViewport}
          initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
          computeItemKey={(_, message) => message.id}
          increaseViewportBy={400}
          itemContent={(_, message) => renderItem(message)}
        />
      ) : (
        renderItems.map(renderItem)
      )}
    </>
  )
})

ChatMessageList.displayName = "ChatMessageList"

export default function ChatInterface() {
  return <ChatInterfaceContent />
}

function ChatInterfaceContent() {
  const tComposer = useTranslations("composer")
  const tQuote = useTranslations("codingQuote")
  const tReading = useTranslations("readerExcerpts")
  const tSourceBrowser = useTranslations("reader")
  const tChat = useTranslations("chat")
  const tDocument = useTranslations("studio")
  const { active: activeArtifact, close: closeArtifactPanel } = useArtifactPanel()
  const { user } = useAuth()

  const {
    currentChat,
    setCurrentChat,
    chats,
    addMessage,
    addVideoMessage,
    addThesisMessage,
    selectedModel,
    createNewChat: createNewChatFromContext,
    clearCurrentChat,
    setSelectedModel,
    selectedEffort,
    setSelectedEffort,
    setSelectedProivder,
    selectProvider,
    uploadedFiles,
    selectChat,
    setUploadedFiles,
    getUploadSignal,
    chatType, setChatType,
    availableModels, regenerateMessage,
    editAndRegenerate,
    activeStreamingChatIds,
    pendingStop, // Add pendingStop state
    stopStreaming,

  } = useChat()

  const [input, setInput] = React.useState("")
  const currentChatId = currentChat?.id ?? null
  const { choice: workspaceChoice, selectMode, bindChat } = useWorkspaceMode(user?.id || "", currentChatId)
  const { data: sourcesPanelData, open: showSources, close: closeSources, dismiss: dismissSources,
    bindChat: bindSourcesChat, visit: visitSource, returnToSources, citationSession, readSearch } = useSourcesPanel(user?.id || "", currentChat)
  const [memoryOpen, setMemoryOpen] = React.useState(false)
  const [studio, setStudio] = React.useState<"new" | "edit" | { scope: string; answer?: AnswerSource; source?: OriginalSource; prepared?: ReadingDraft } | null>(null)
  const workspaceScope = JSON.stringify([user?.id, currentChatId])
  React.useEffect(() => { setStudio(null) }, [workspaceScope])
  const openAnswerDocument = React.useCallback((answer: AnswerSource) => {
    setStudio({ answer, scope: workspaceScope })
  }, [workspaceScope])
  const currentChatIdRef = React.useRef<string | null>(currentChatId)
  currentChatIdRef.current = currentChatId
  // Live refs so stable (identity-fixed) callbacks like `branchMessage` can
  // read the latest chat/model without re-creating — required because the
  // memoized MessageComponent ignores callback prop changes.
  const currentChatRef = React.useRef<any>(currentChat)
  currentChatRef.current = currentChat
  const [unboundComposerChatId, setUnboundComposerChatId] = React.useState<string>(() => createUnboundComposerQueueChatId())
  const unboundComposerChatIdRef = React.useRef<string>(unboundComposerChatId)
  unboundComposerChatIdRef.current = unboundComposerChatId
  const rotateUnboundComposerChatId = React.useCallback(() => {
    const nextId = createUnboundComposerQueueChatId()
    unboundComposerChatIdRef.current = nextId
    setUnboundComposerChatId(nextId)
    return nextId
  }, [])
  const adoptUnboundQueueForChatRef = React.useRef<((previousChatId: string | null | undefined, nextChatId: string | null | undefined) => boolean) | null>(null)
  const createNewChat = React.useCallback<typeof createNewChatFromContext>(
    (type, content, files, options) => {
      const currentId = options?.temporaryChatId ?? currentChatIdRef.current
      const sourceUnboundChatId = isUnboundComposerQueueChatId(currentId)
        ? (currentId ?? unboundComposerChatIdRef.current)
        : null
      const existingOnChatCreated = options?.onChatCreated
      return createNewChatFromContext(type, content, files, {
        ...options,
        onChatCreated: (chatId: string) => {
          if (sourceUnboundChatId) {
            adoptUnboundQueueForChatRef.current?.(sourceUnboundChatId, chatId)
          }
          existingOnChatCreated?.(chatId)
        },
      })
    },
    [createNewChatFromContext],
  )
  const selectedModelRef = React.useRef<string | undefined>(selectedModel)
  selectedModelRef.current = selectedModel
  const isCurrentChatStreaming = Boolean(currentChatId && activeStreamingChatIds.includes(currentChatId))
  const isCurrentChatLoading = isCurrentChatStreaming
  // A transcription handed off to the background («te aviso aquí cuando
  // termine») is still work of this chat: Stop stays available for it. Not
  // recomputed per frame while a stream is running (Stop shows then anyway).
  // Hand-offs a Stop found nothing open for (its line never posted, a record
  // long gone): Stop no longer shows for them in this tab. Per chat: an old
  // branch that still names the original chat's job must not hide that
  // chat's own Stop.
  const [settledHandoffKeys, setSettledHandoffKeys] = React.useState<ReadonlySet<string>>(() => new Set())
  const settledHandoffKeysRef = React.useRef(settledHandoffKeys)
  settledHandoffKeysRef.current = settledHandoffKeys
  const hasPendingMediaDelivery = React.useMemo(
    () => Boolean(currentChatId) && !isCurrentChatStreaming
      && pendingMediaDeliveries(currentChat?.messages || []).some((delivery) => !settledHandoffKeys.has(`${currentChatId}:${handoffKeyOf(delivery)}`)),
    [currentChatId, isCurrentChatStreaming, currentChat?.messages, settledHandoffKeys],
  )
  // True when Stop has nothing to stop but that background transcription.
  const backgroundDeliveryStopRef = React.useRef(false)
  const cancellingDeliveriesRef = React.useRef<Set<string>>(new Set())
  // The Stop disc shows its existing spinner while the cancel request runs.
  const [cancellingDeliveryChatId, setCancellingDeliveryChatId] = React.useState<string | null>(null)
  const chatDecisionRequest = React.useMemo(
    () => extractChatDecisionRequestFromMessages(currentChat?.messages, currentChat?.id),
    [currentChat?.messages, currentChat?.id],
  )
  // Per-chat draft persistence. The composer's text is saved (debounced)
  // to localStorage scoped by chatId and restored when the user comes
  // back to the same conversation after a reload or accidental
  // navigation. See hooks/use-chat-draft.ts for the contract.
  const tProject = useTranslations("projects")
  const chatDraft = useChatDraft(currentChat?.id, user?.id, () => toast.warning(tProject("draftUnavailable")))
  const { loadInitial: loadChatDraft } = chatDraft
  const draftScope = JSON.stringify([user?.id, currentChatId])
  const lastRestoredDraftScopeRef = React.useRef(draftScope)
  const [isRecording, setIsRecording] = React.useState(false)
  const [isDictationTranscribing, setIsDictationTranscribing] = React.useState(false)
  const inputRef = React.useRef("")
  const dictationBaseRef = React.useRef("")
  const dictationFinalRef = React.useRef("")
  const dictationInterimRef = React.useRef("")
  const dictationAudioChunksRef = React.useRef<Blob[]>([])
  const dictationMediaRecorderRef = React.useRef<MediaRecorder | null>(null)
  const dictationModeRef = React.useRef<"idle" | "native" | "recorder">("idle")
  const dictationWantListeningRef = React.useRef(false)
  const dictationNativeFallbackStartedRef = React.useRef(false)
  const dictationShouldTranscribeRecordingRef = React.useRef(false)
  const { cards: researchCards, active: activeSearchActivity, setActive: setActiveSearchActivityId, run: runAcademicSearch, busy: academicBusy } =
    useAcademicSearch(String(user?.id || ""), currentChat, setCurrentChat)

  // Current project launches use the normal per-account draft. Only a
  // matching legacy project chat can import a previous session handoff.
  React.useEffect(() => {
    if (!user?.id || !currentChat?.project?.id) return
    const restored = recoverLegacyProjectDraft(user.id, currentChat, Boolean(inputRef.current || loadChatDraft()))
    if (!restored) return
    setInput(prev => prev || restored.text)
    if (!restored.saved) toast.warning(tProject("draftUnavailable"))
  }, [currentChat, user?.id, loadChatDraft, tProject])

  React.useEffect(() => {
    if (typeof window === "undefined") return
    try {
      const draft = sessionStorage.getItem("publishing-debug-prefill")
      if (draft) {
        setInput(prev => prev.trim() ? prev : draft)
        sessionStorage.removeItem("publishing-debug-prefill")
      }
    } catch {
      /* private-mode / blocked storage — harmless */
    }
  }, [])

  // Public-demo prefill (growth handoff): /demo stashes the tried prompt
  // under "demo-prefill" before sending the visitor through sign-up, so
  // their first chat opens with the demo prompt ready to send. One-shot,
  // never auto-sent — same contract as the prefills above.
  React.useEffect(() => {
    if (typeof window === "undefined") return
    try {
      const draft = sessionStorage.getItem("demo-prefill")
      if (draft) {
        setInput(prev => prev.trim() ? prev : draft)
        sessionStorage.removeItem("demo-prefill")
      }
    } catch {
      /* private-mode / blocked storage — harmless */
    }
  }, [])

  // Scope changes replace both the visible text and the send buffer before
  // paint. Only bindCreatedChat can move a follow-up to a confirmed chat.
  React.useLayoutEffect(() => {
    if (lastRestoredDraftScopeRef.current === draftScope) return
    lastRestoredDraftScopeRef.current = draftScope
    const saved = loadChatDraft() ?? ""
    inputRef.current = saved
    setInput(saved)
  }, [draftScope, loadChatDraft])

  // A skill from the title menu belongs to the accepted brief, never
  // to an unrelated draft already saved in the new chat.
  const composerSkills = useComposerSkills(user?.id, currentChatId);
  const { catalog: skillCatalog, select: selectSkill } = composerSkills;
  const prefillOwner = currentChat && currentChat.userId !== user?.id ? null : user?.id
  useComposerPrefill({
    ownerId: prefillOwner, chatId: currentChatId, draft: chatDraft, inputRef, setInput,
    onOccupied: () => toast.warning(tComposer("prefillOccupied")),
    onCreateSkill: accepted => {
      composerSkills.clear()
      if (accepted) selectSkill(SKILL_CREATOR)
    },
  })

  // On first mount an explicit project or demo prefill still wins.
  React.useEffect(() => {
    const saved = loadChatDraft()
    if (saved?.trim()) setInput(prev => prev.trim() ? prev : saved)
  }, [loadChatDraft])
  const [isGeneratingImage, setIsGeneratingImage] = React.useState(false)
  const [selectedImageAspectRatio, setSelectedImageAspectRatio] = React.useState<ImageAspectRatio>("1:1")
  const [selectedImageQuality, setSelectedImageQuality] = React.useState<ImageQuality>("2K")
  const [selectedImageCount, setSelectedImageCount] = React.useState<ImageGenerationCount>(1)
  const [selectedImageModel, setSelectedImageModel] = React.useState(DEFAULT_IMAGE_MODEL)
  const [isVoiceGenerationActive, setIsVoiceGenerationActive] = React.useState(false)
  const [isGeneratingVoice, setIsGeneratingVoice] = React.useState(false)
  // Voice settings persist per browser (like the effort picker): choosing
  // Spanish / Latino / Studio Clean once must survive reloads. The provider
  // model itself is re-validated against the live catalog on every open.
  const [selectedVoiceModel, setSelectedVoiceModel] = React.useState<VoiceModel>(() => readStoredVoiceSetting("model", "") as VoiceModel)
  const [selectedVoiceLanguage, setSelectedVoiceLanguage] = React.useState<VoiceLanguage>(() => readStoredVoiceSetting("language", "Spanish") as VoiceLanguage)
  const [selectedVoiceAccent, setSelectedVoiceAccent] = React.useState<VoiceAccent>(() => readStoredVoiceSetting("accent", "Latino") as VoiceAccent)
  const [selectedVoiceStability, setSelectedVoiceStability] = React.useState<number>(() => Number(readStoredVoiceSetting("stability", 100)))
  const [selectedVoiceEffect, setSelectedVoiceEffect] = React.useState<VoiceEffect>(() => readStoredVoiceSetting("effect", "Studio Clean") as VoiceEffect)
  React.useEffect(() => {
    writeStoredVoiceSettings({
      model: selectedVoiceModel,
      language: selectedVoiceLanguage,
      accent: selectedVoiceAccent,
      stability: selectedVoiceStability,
      effect: selectedVoiceEffect,
    })
  }, [selectedVoiceModel, selectedVoiceLanguage, selectedVoiceAccent, selectedVoiceStability, selectedVoiceEffect])
  // Specific ElevenLabs voice chosen from the Voice Catalog. It is only sent
  // when ElevenLabs is selected; Gemini uses its own production voice.
  const [selectedVoiceId, setSelectedVoiceId] = React.useState<string>("")
  const [selectedVoiceName, setSelectedVoiceName] = React.useState<string>("")
  const [voiceCatalogOpen, setVoiceCatalogOpen] = React.useState(false)
  // Sira Voz (VoiceStudio): the user's cloned voice for the local engine and
  // the studio dialog (clone / dub / transcribe / audiobook / jobs).
  const [selectedSiraVoiceId, setSelectedSiraVoiceId] = React.useState<string>("")
  const [selectedSiraVoiceName, setSelectedSiraVoiceName] = React.useState<string>("")
  const [voiceStudioOpen, setVoiceStudioOpen] = React.useState(false)
  const [voiceStudioTab, setVoiceStudioTab] = React.useState<"voices" | "dub" | "transcribe" | "audiobook" | "jobs">("voices")
  React.useEffect(() => {
    if (isVoiceGenerationActive) { setVoiceStudioTab("voices"); setVoiceStudioOpen(true) }
    else setVoiceStudioOpen(false)
  }, [isVoiceGenerationActive])
  React.useEffect(() => {
    const stored = readStoredVoiceStudioVoice()
    if (stored.id) {
      setSelectedSiraVoiceId(stored.id)
      setSelectedSiraVoiceName(stored.name)
    }
  }, [])
  const handleSelectSiraVoice = React.useCallback((voice: { id: string; name: string } | null) => {
    setSelectedSiraVoiceId(voice?.id || "")
    setSelectedSiraVoiceName(voice?.name || "")
    writeStoredVoiceStudioVoice(voice && voice.id ? voice : null)
  }, [])
  const openVoiceStudio = React.useCallback((tab: "voices" | "dub" | "transcribe" | "audiobook" | "jobs" = "voices") => {
    setVoiceStudioTab(tab)
    setVoiceStudioOpen(true)
  }, [])
  React.useEffect(() => {
    try {
      const id = localStorage.getItem("siragpt:selectedVoiceId") || ""
      const name = localStorage.getItem("siragpt:selectedVoiceName") || ""
      if (id) setSelectedVoiceId(id)
      if (name) setSelectedVoiceName(name)
    } catch { /* localStorage unavailable */ }
  }, [])
  const handleSelectVoice = React.useCallback((voiceId: string, voiceName: string) => {
    setSelectedVoiceId(voiceId)
    setSelectedVoiceName(voiceName)
    try {
      localStorage.setItem("siragpt:selectedVoiceId", voiceId)
      localStorage.setItem("siragpt:selectedVoiceName", voiceName)
    } catch { /* localStorage unavailable */ }
  }, [])
  const [isMusicGenerationActive, setIsMusicGenerationActive] = React.useState(false)
  const [isGeneratingMusic, setIsGeneratingMusic] = React.useState(false)
  const [selectedMusicModel, setSelectedMusicModel] = React.useState<MusicModel>("" as MusicModel)
  const [selectedMusicStyle, setSelectedMusicStyle] = React.useState<MusicStyle>("Auto")
  const [selectedMusicMood, setSelectedMusicMood] = React.useState<MusicMood>("Balanced")
  const [selectedMusicDuration, setSelectedMusicDuration] = React.useState(30)
  const [selectedMusicInfluence, setSelectedMusicInfluence] = React.useState(0.3)
  const [selectedMusicEffect, setSelectedMusicEffect] = React.useState<MusicEffect>("Studio Master")
  const [selectedVideoResolution, setSelectedVideoResolution] = React.useState<VideoResolution>("720p")
  const [selectedVideoAspectRatio, setSelectedVideoAspectRatio] = React.useState<VideoAspectRatio>("9:16")
  const [selectedVideoDuration, setSelectedVideoDuration] = React.useState<VideoDuration>(DEFAULT_VIDEO_DURATION)
  const [selectedVideoAudio, setSelectedVideoAudio] = React.useState(true)
  const [selectedVideoModel, setSelectedVideoModel] = React.useState(DEFAULT_VIDEO_MODEL)
  const imageAbortControllerRef = React.useRef<AbortController | null>(null)
  const voiceAbortControllerRef = React.useRef<AbortController | null>(null)
  const musicAbortControllerRef = React.useRef<AbortController | null>(null)
  // Dedicated cancel handle for video generation, mirroring the image path so
  // every composer-driven media kind cancels through the same mechanism.
  const videoAbortControllerRef = React.useRef<AbortController | null>(null)
  const currentVideoOperationIdRef = React.useRef<string | null>(null)
  const isGeneratingImageRef = React.useRef(false)
  const isGeneratingVoiceRef = React.useRef(false)
  const isGeneratingMusicRef = React.useRef(false)
  const isGeneratingVideoRef = React.useRef(false)
  const isVideoGenerationActiveRef = React.useRef(false)
  const [isGeneratingVideo, setIsGeneratingVideo] = React.useState(false)
  const [isGeneratingPPT, setIsGeneratingPPT] = React.useState(false)
  const [imageCatalogModels, setImageCatalogModels] = React.useState<any[]>([])
  const [videoCatalogModels, setVideoCatalogModels] = React.useState<any[]>([])
  const [voiceCatalogModels, setVoiceCatalogModels] = React.useState<any[]>([])
  // Mirror of the catalog for the best-effort refresh below: a failed fetch
  // must return the previous list (the useCallback closes over state).
  const voiceCatalogModelsRef = React.useRef<any[]>([])
  const [musicCatalogModels, setMusicCatalogModels] = React.useState<any[]>([])
  const refreshImageModels = React.useCallback(async () => {
    const modelsResponse = await apiClient.getAIModels('IMAGE');
    const models = Array.isArray(modelsResponse?.models)
      ? modelsResponse.models.filter(isImageModelEntry)
      : [];
    setImageCatalogModels(models);
    return models;
  }, []);
  const refreshVideoModels = React.useCallback(async () => {
    const modelsResponse = await apiClient.getAIModels('VIDEO');
    const models = filterAdminVisibleVideoModels(
      Array.isArray(modelsResponse?.models) ? modelsResponse.models : [],
    );
    setVideoCatalogModels(models);
    return models;
  }, []);
  const refreshVoiceModels = React.useCallback(async () => {
    try {
      const modelsResponse = await apiClient.getAIModels('VOICE');
      // The backend answers VOICE with the Admin-active AUDIO (TTS) rows.
      const models = Array.isArray(modelsResponse?.models)
        ? modelsResponse.models.filter((model: any) => (model?.type === 'VOICE' || model?.type === 'AUDIO') && model?.isActive === true)
        : [];
      setVoiceCatalogModels(models);
      voiceCatalogModelsRef.current = models;
      return models;
    } catch {
      // Best-effort like refreshModels: a transient failure (expired JWT,
      // offline blip) keeps the previous list instead of silently emptying
      // the Voz picker. The send gate still toasts when nothing is active.
      return voiceCatalogModelsRef.current;
    }
  }, []);
  const refreshMusicModels = React.useCallback(async () => {
    const modelsResponse = await apiClient.getAIModels('MUSIC');
    const models = Array.isArray(modelsResponse?.models)
      ? modelsResponse.models.filter((model: any) => model?.type === 'MUSIC' && model?.isActive === true)
      : [];
    setMusicCatalogModels(models);
    return models;
  }, []);
  React.useEffect(() => {
    if (!isVoiceGenerationActive) return;
    void refreshVoiceModels();
  }, [isVoiceGenerationActive, refreshVoiceModels]);
  React.useEffect(() => {
    if (!isMusicGenerationActive) return;
    void refreshMusicModels();
  }, [isMusicGenerationActive, refreshMusicModels]);
  const imageModelsForComposer = React.useMemo(() => {
    const source = imageCatalogModels.length ? imageCatalogModels : availableModels;
    return (Array.isArray(source) ? source : []).filter(isImageModelEntry);
  }, [availableModels, imageCatalogModels]);
  const videoModelsForComposer = React.useMemo(() => {
    // Dedicated VIDEO catalog first; never fall back to a heuristic list.
    const source = videoCatalogModels.length ? videoCatalogModels : [];
    return filterAdminVisibleVideoModels(source);
  }, [videoCatalogModels]);
  const composerAvailableModels = React.useMemo(() => {
    const byName = new Map<string, any>();
    for (const model of Array.isArray(availableModels) ? availableModels : []) {
      const name = String(model?.name || '').trim();
      if (name && !isImageModelEntry(model) && !isVideoModelEntry(model)) byName.set(name, model);
    }
    for (const model of imageCatalogModels) {
      const name = String(model?.name || '').trim();
      if (name) byName.set(name, model);
    }
    for (const model of videoCatalogModels) {
      const name = String(model?.name || '').trim();
      if (name) byName.set(name, model);
    }
    for (const model of voiceCatalogModels) {
      const name = String(model?.name || '').trim();
      if (name) byName.set(name, model);
    }
    for (const model of musicCatalogModels) {
      const name = String(model?.name || '').trim();
      if (name) byName.set(name, model);
    }
    if (!imageCatalogModels.length && !videoCatalogModels.length && !voiceCatalogModels.length && !musicCatalogModels.length) {
      return availableModels;
    }
    return Array.from(byName.values());
  }, [availableModels, imageCatalogModels, musicCatalogModels, videoCatalogModels, voiceCatalogModels]);
  const resolveFreshActiveImageModel = React.useCallback(async (candidate?: string) => {
    const models = await refreshImageModels();
    const requestedName = String(candidate || '').trim();
    const requested = models.find((model: any) => model?.name === requestedName);
    return requestedName ? requested || null : models[0] || null;
  }, [refreshImageModels]);
  const providerForSelectedImageModel = React.useCallback((modelName: string) => {
    const selected = imageModelsForComposer.find((model: any) => model?.name === modelName);
    return selected?.provider || providerForMediaModel(modelName, selectProvider);
  }, [imageModelsForComposer, selectProvider]);
  const scrollAreaRef = React.useRef<HTMLDivElement>(null)
  const chatLogEndRef = React.useRef<HTMLDivElement>(null)
  const wasStreamingRef = React.useRef(false)
  const chatCreationInitiated = React.useRef(false);
  const prevChatIdRef = React.useRef<string | undefined>();
  const composerHighlightOverlayRef = React.useRef<HTMLDivElement>(null);
  // Mirror of `uploadedFiles` for use inside async/event handlers that
  // outlive the render closure (paste listener, drop handler, etc.) —
  // reading from state directly would capture stale values.
  const uploadedFilesRef = React.useRef<any[]>([]);
  React.useEffect(() => { uploadedFilesRef.current = uploadedFiles; }, [uploadedFiles]);
  const inFlightSendKeysRef = React.useRef<Map<string, { startedAt: number; idempotencyKey: string }>>(new Map());
  // Universal-ingest bookkeeping: chips cancelled mid-upload (their XHR
  // result must not resurrect them) + content-hash dedup of attachments.
  const cancelledTempIdsRef = React.useRef<Set<string>>(new Set());
  // In-flight upload requests keyed by chip tempId, so removing the chip
  // ("Cancelar subida") actually aborts the transfer instead of hiding it.
  const uploadAbortByTempRef = React.useRef(new Map<string, { controller: AbortController; tempIds: string[] }>());
  const attachmentHashesRef = React.useRef<Set<string>>(new Set());
  const attachmentHashByIdRef = React.useRef<Map<string, string>>(new Map());

  const updateUploadedFileById = React.useCallback((
    fileId: string,
    updater: (file: any) => any,
  ) => {
    setUploadedFiles((cur: any[]) => {
      const next = cur.map((file: any) => resolveUploadFileId(file) === fileId ? updater(file) : file);
      uploadedFilesRef.current = next;
      return next;
    });
  }, [setUploadedFiles]);

  const hydrateUploadedFileFromBackend = React.useCallback(async (fileId: string) => {
    try {
      const payload: any = await apiClient.getFile(fileId);
      const record = payload?.file || payload;
      if (!record?.id) return;

      updateUploadedFileById(fileId, (current: any) => ({
        ...current,
        id: record.id || current.id,
        fileId: record.id || current.fileId,
        name: current.name || record.originalName || record.filename || record.id,
        originalName: record.originalName || current.originalName || current.name,
        filename: record.filename || current.filename,
        type: record.mimeType || current.type,
        mimeType: record.mimeType || current.mimeType || current.type,
        size: record.size ?? current.size,
        url: record.url || current.url,
        extractedText: record.extractedText ?? current.extractedText ?? null,
        openaiFileId: record.openaiFileId || current.openaiFileId || null,
        processingStage: record.processingStage || current.processingStage || "ready",
        processingError: record.processingError ?? current.processingError ?? null,
        status: record.processingStage === "failed"
          ? "failed"
          : record.processingStage === "ready"
            ? "ready"
            : current.status,
      }));
    } catch (error) {
      console.warn("[chat] could not hydrate processed upload:", error);
    }
  }, [updateUploadedFileById]);

  const handleFileProcessingStatusChange = React.useCallback((file: any, status: FileProcessingStatus) => {
    const fileId = status.fileId || resolveUploadFileId(file);
    if (!fileId || !status.stage) return;

    updateUploadedFileById(fileId, (current: any) => ({
      ...current,
      processingStage: status.stage,
      processingError: status.error,
      status: status.stage === "failed"
        ? "failed"
        : status.stage === "ready"
          ? "ready"
          : current.status === "uploading"
            ? "uploading"
            : "processing",
      uploadError: status.stage === "failed"
        ? (status.error || current.uploadError || "No se pudo procesar el documento.")
        : current.uploadError,
    }));

    if (status.stage === "ready") {
      void hydrateUploadedFileFromBackend(fileId);
    }
  }, [hydrateUploadedFileFromBackend, updateUploadedFileById]);

  // One bounded status request per 50 IDs, not one GET per recording.
  // Long recordings keep their durable processing state; leaving the page
  // stops polling, not the server's transcription job.
  const processingWatchKey = collectProcessingFileIds(uploadedFiles).join(',');
  React.useEffect(() => {
    const ids = processingWatchKey ? processingWatchKey.split(',') : [];
    if (!ids.length) return undefined;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        for (let start = 0; start < ids.length && !cancelled; start += 50) {
          const body = await apiClient.getFilesProcessingStatus(ids.slice(start, start + 50));
          if (cancelled) return;
          const rows = Array.isArray(body?.files) ? body.files : Array.isArray(body?.statuses) ? body.statuses : [];
          const byId = new Map<string, any>(rows.map((row: any) => [String(row.id || row.fileId), row]));
          setUploadedFiles((current: any[]) => {
            const next = current.map((file: any) => {
              const row = byId.get(resolveUploadFileId(file) || "");
              const stage = row?.processingStage || row?.stage;
              if (!stage || file.status === "uploading") return file;
              const error = row.processingError ?? row.error ?? null;
              const status = stage === "ready" ? "ready" : stage === "failed" ? "failed" : "processing";
              // Long recordings report live progress (%, ETA) from the media job.
              const processingProgress = status === "processing" ? (row.processingProgress ?? null) : null;
              const progressKey = processingProgress ? `${processingProgress.stage}:${processingProgress.percent}:${processingProgress.etaSeconds}` : "";
              const currentProgressKey = file.processingProgress ? `${file.processingProgress.stage}:${file.processingProgress.percent}:${file.processingProgress.etaSeconds}` : "";
              if (file.processingStage === stage && (file.processingError ?? null) === error && file.status === status && progressKey === currentProgressKey) return file;
              return { ...file, processingStage: stage, processingError: error, status, processingProgress };
            });
            if (next.every((file: any, index: number) => file === current[index])) return current;
            uploadedFilesRef.current = next;
            return next;
          });
        }
      } catch { /* A disconnected tab resumes polling without failing uploads. */ }
      if (!cancelled) timer = setTimeout(tick, attempts < 15 ? 2000 : 5000);
    };
    timer = setTimeout(tick, 1000);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [processingWatchKey, setUploadedFiles]);

  const handlePasteCaptureActionRef = React.useRef<
    (action: PasteCaptureAction, result: PasteCaptureResult, source?: "text/plain") => void
  >(() => {})

  const handlePasteCaptureAction = React.useCallback(
    (action: PasteCaptureAction, result: PasteCaptureResult) => {
      handlePasteCaptureActionRef.current(action, result, "text/plain")
    },
    []
  )

  const pasteCapture = usePasteCapture(handlePasteCaptureAction);
  const pasteCapturePendingRef = React.useRef<PasteCaptureResult | null>(null);
  React.useEffect(() => {
    pasteCapturePendingRef.current = pasteCapture.captureResult;
  }, [pasteCapture.captureResult]);

  React.useEffect(() => {
    const onImageRegionEdit = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      if (!detail.fileId || !detail.imageUrl) {
        toast.error("No se pudo preparar la imagen para edición.");
        return;
      }

      const region = detail.region || {};
      const regionText = [
        `x ${Math.round(region.x || 0)}%`,
        `y ${Math.round(region.y || 0)}%`,
        `ancho ${Math.round(region.width || 0)}%`,
        `alto ${Math.round(region.height || 0)}%`,
      ].join(", ");

      setIsImageGenerationActive(true);
      setChatType("image");
      if (IMAGE_ASPECT_RATIO_OPTIONS.some(option => option.value === detail.aspectRatio)) {
        setSelectedImageAspectRatio(detail.aspectRatio);
      }
      setUploadedFiles(previous => [...previous.filter(file => (file.fileId || file.id) !== detail.fileId), {
        id: detail.fileId,
        fileId: detail.fileId,
        name: "Zona marcada para editar",
        originalName: "Zona marcada para editar",
        type: "image/png",
        mimeType: "image/png",
        url: detail.imageUrl,
        preview: detail.imageUrl,
        status: "ready",
        editRegion: detail.region,
      }]);
      setInput(prev => {
        if (prev.trim()) return prev;
        return `Edita solo la zona marcada (${regionText}): `;
      });
      setTimeout(() => textareaRef.current?.focus(), 0);
    };

    window.addEventListener("siragpt:image-region-edit", onImageRegionEdit);
    return () => window.removeEventListener("siragpt:image-region-edit", onImageRegionEdit);
  }, [setUploadedFiles, setChatType]);

  // WhatsApp-style image action menu listeners:
  //   - Reply to image -> pull quoted image into composer for text-driven edits
  //   - Precision edit -> open ImageWorkspace directly in millimeter brush mode
  //   - Convert to video -> pull image into Video mode with seconds/minutes duration
  //   - Forward image -> open in new chat or choose an existing chat
  React.useEffect(() => {
    const onImageReply = (event: Event) => {
      const detail = (event as CustomEvent<ChatImageActionPayload>).detail;
      if (!detail?.url) return;
      setIsVideoGenerationActive(false);
      setTargetVideoDurationSeconds(null);
      setReplyImageTarget({ ...detail, intent: "edit" });
      if (detail.aspectRatio && IMAGE_ASPECT_RATIO_OPTIONS.some((option) => option.value === detail.aspectRatio)) {
        setSelectedImageAspectRatio(detail.aspectRatio as ImageAspectRatio);
      }
      toast.success("Respondiendo a esta imagen. Describe qué deseas cambiar o crear.");
      setTimeout(() => textareaRef.current?.focus(), 0);
    };

    const onImagePrecisionEdit = (event: Event) => {
      const detail = (event as CustomEvent<ChatImageActionPayload>).detail;
      if (!detail?.url) return;
      setIsVideoGenerationActive(false);
      setIsImageGenerationActive(true);
      setChatType("image");
      setImageWorkspaceLaunchOptions({ initialMode: "erase", initialEraseTool: "brush" });
      setImageWorkspaceTarget({
        id: detail.id || detail.fileId || detail.url,
        fileId: detail.fileId,
        url: detail.url,
        name: detail.name || "Imagen.png",
        chatId: detail.chatId || currentChatIdRef.current || undefined,
        messageId: detail.messageId,
        width: detail.width,
        height: detail.height,
        model: detail.model,
        provider: detail.provider,
        quality: detail.quality,
        aspectRatio: detail.aspectRatio,
      });
    };

    const onImageToVideo = (event: Event) => {
      const detail = (event as CustomEvent<ImageToVideoEventDetail>).detail;
      if (!detail?.url) return;
      const requestedSeconds = Math.max(4, Math.min(300, Math.round(Number(detail.durationSeconds) || 8)));
      setIsImageGenerationActive(false);
      setIsVideoGenerationActive(true);
      isVideoGenerationActiveRef.current = true;
      setChatType("video");
      const activeVidModel = selectedVideoModel.trim() || videoModelsForComposer[0]?.name || "";
      const clampedSingle = clampVideoDuration(
        Math.min(15, requestedSeconds),
        resolveVideoDurationSpec(activeVidModel, (availableModels || []).find((m: any) => m?.name === activeVidModel)?.apiData?.fal),
        undefined,
        selectedVideoResolution,
      );
      if (clampedSingle != null) {
        setSelectedVideoDuration(clampedSingle as VideoDuration);
      }
      setTargetVideoDurationSeconds(requestedSeconds);
      setReplyImageTarget({ ...detail, intent: "video", videoDurationSeconds: requestedSeconds });
      toast.success(`Imagen lista para convertir en video (${formatVideoDurationEs(requestedSeconds)}). Describe el movimiento y envía.`);
      setTimeout(() => textareaRef.current?.focus(), 0);
    };

    window.addEventListener(IMAGE_REPLY_EVENT, onImageReply);
    window.addEventListener(IMAGE_PRECISION_EDIT_EVENT, onImagePrecisionEdit);
    window.addEventListener(IMAGE_TO_VIDEO_EVENT, onImageToVideo);
    return () => {
      window.removeEventListener(IMAGE_REPLY_EVENT, onImageReply);
      window.removeEventListener(IMAGE_PRECISION_EDIT_EVENT, onImagePrecisionEdit);
      window.removeEventListener(IMAGE_TO_VIDEO_EVENT, onImageToVideo);
    };
  }, [availableModels, selectedVideoModel, selectedVideoResolution, setChatType, videoModelsForComposer]);

  // "Reuse-in-prompt" bridge — UnifiedDocumentViewer dispatches a
  // CustomEvent on the window when the user clicks the Reply icon in
  // the viewer header. We re-attach the file metadata to the composer's
  // upload list (without re-uploading the binary; the backend `id` is
  // already permanent), and surface a toast so the action is visible.
  // Idempotent: if the same file id is already in the list, we no-op.
  React.useEffect(() => {
    const onReuse = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      if (!detail.id) return;
      const already = uploadedFilesRef.current.some((f: any) => (f.id || f.tempId) === detail.id);
      if (already) {
        if (String(detail.mimeType || '').startsWith('image/')) {
          setUploadedFiles((cur: any[]) => [
            ...cur.filter((file: any) => (file.id || file.tempId) === detail.id),
            ...cur.filter((file: any) => (file.id || file.tempId) !== detail.id),
          ]);
        }
        toast(`"${detail.name}" ya está adjunto al prompt`);
        return;
      }
      const reused = {
        id: detail.id,
        tempId: detail.id,
        name: detail.name,
        type: detail.mimeType,
        size: detail.size ?? 0,
        url: detail.url,
        extractedText: detail.extractedText,
        status: 'completed',
      };
      setUploadedFiles((cur: any[]) => String(detail.mimeType || '').startsWith('image/')
        ? [reused, ...cur] : [...cur, reused]);
      toast.success(`Adjuntado "${detail.name}" al prompt`);
    };
    window.addEventListener('sira:reuse-attachment', onReuse);
    return () => window.removeEventListener('sira:reuse-attachment', onReuse);
  }, [setUploadedFiles]);
  // True while the IME is composing a multi-keystroke character (CJK,
  // Spanish accents, dead keys). Paste handler must NOT intercept paste
  // during composition or it scrambles the in-flight character.
  const isComposingRef = React.useRef(false);

  // Stick-to-bottom intent. True while the conversation should follow new
  // content; any upward gesture (wheel, touch drag, PageUp/ArrowUp/Home)
  // detaches it at once, and it re-arms only when the user returns to the
  // very bottom or presses the pill / sends / switches chat.
  const followRef = React.useRef(true);
  // Epoch ms of the last upward gesture: a scroll event that lands a few
  // pixels from the bottom right after it must not re-arm the follow.
  const lastDetachAtRef = React.useRef(0);
  // While streaming (Infinity) and ~1.5 s after it ends, content that grows
  // without a scroll event (final renderers, images, Shiki) stays pinned.
  const followUntilRef = React.useRef(0);

  // Auto-scroll to bottom function
  const scrollToBottom = React.useCallback(() => {
    followRef.current = true;
    if (scrollAreaRef.current) {
      const scrollContainer = scrollAreaRef.current.querySelector('[data-radix-scroll-area-viewport]');
      if (scrollContainer) {
        // Next frame: the DOM has updated and the scroll lands before paint
        // (setTimeout could paint one frame short of the bottom).
        requestAnimationFrame(() => {
          scrollContainer.scrollTop = scrollContainer.scrollHeight;
        });
      }
    }
  }, []);

  // Scroll to bottom only when the chat is changed
  React.useEffect(() => {
    scrollToBottom();
    // scrollToBottom is a stable ref that scrolls the Virtuoso viewport;
    // intentionally scoped to fire on chat-id change only, not on
    // function-identity change (would re-scroll on every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChat?.id]);

  // Virtualization: hand Virtuoso the existing Radix scroll viewport so
  // the custom scrollbar + scrollToBottom helper above keep working
  // unchanged. Only items in the visible window are reconciled, which
  // is the actual bottleneck on long chats (MessageComponent itself is
  // already React.memo'd). The ref resolves on first paint, so the
  // very first render of a long chat falls back to a plain map (one
  // tick of full-list reconciliation, then Virtuoso owns it).
  const [radixViewport, setRadixViewport] = React.useState<HTMLElement | null>(null);
  // The ScrollArea forwards the actual viewport via a callback ref. When
  // hydration swaps the list we detach observers and track the replacement
  // without looking up a DOM node on every streamed token.

  // ── Scroll-to-bottom pill ────────────────────────────────────────
  // Tracks whether the user is currently at the bottom of the message
  // list. If they scroll up (e.g. to read history while a long answer
  // is streaming) we surface a floating pill above the composer that
  // jumps back to the latest message on click — the same affordance
  // ChatGPT / Claude use. Threshold of 96px keeps the pill from
  // appearing on micro-scrolls (single-line keystroke jitter).
  const [isAtBottom, setIsAtBottom] = React.useState(true);
  React.useEffect(() => {
    if (!radixViewport) return;
    const detach = () => {
      followRef.current = false;
      lastDetachAtRef.current = Date.now();
    };
    let lastTop = radixViewport.scrollTop;
    let lastHeight = radixViewport.scrollHeight;
    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = radixViewport;
      const distance = scrollHeight - scrollTop - clientHeight;
      // Scrollbar-thumb drags, Space/Shift+Space, find-in-page and
      // scrollIntoView (image focus) move the view up without a wheel,
      // touch or key event on the viewport. Any upward move away from the
      // bottom detaches, except the browser clamping/anchoring after the
      // content shrank.
      if (scrollTop < lastTop - 1 && scrollHeight >= lastHeight && distance > 4) detach();
      lastTop = scrollTop;
      lastHeight = scrollHeight;
      setIsAtBottom(distance < 96);
      if (distance < 4 && Date.now() - lastDetachAtRef.current > 250) followRef.current = true;
    };
    const onResize = () => {
      // Content grew or shrank without a scroll event: keep following while
      // streaming or just after it, and refresh isAtBottom so the pill shows
      // when the end of the answer is out of view.
      if (followRef.current && Date.now() < followUntilRef.current) {
        radixViewport.scrollTop = radixViewport.scrollHeight;
      }
      onScroll();
    };
    const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) detach(); };
    let touchStartY: number | null = null;
    const onTouchStart = (e: TouchEvent) => { touchStartY = e.touches[0]?.clientY ?? null; };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      // Finger moving down = content moving up to earlier text.
      if (touchStartY !== null && typeof y === 'number' && y > touchStartY + 2) detach();
    };
    const onKey = (e: KeyboardEvent) => {
      // Caret keys inside an editable field (inline message edit) do not scroll.
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') detach();
    };
    onScroll();
    radixViewport.addEventListener('scroll', onScroll, { passive: true });
    radixViewport.addEventListener('wheel', onWheel, { passive: true });
    radixViewport.addEventListener('touchstart', onTouchStart, { passive: true });
    radixViewport.addEventListener('touchmove', onTouchMove, { passive: true });
    radixViewport.addEventListener('keydown', onKey);
    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(onResize)
      : null;
    ro?.observe(radixViewport);
    const content = radixViewport.firstElementChild;
    if (content) ro?.observe(content);
    return () => {
      radixViewport.removeEventListener('scroll', onScroll);
      radixViewport.removeEventListener('wheel', onWheel);
      radixViewport.removeEventListener('touchstart', onTouchStart);
      radixViewport.removeEventListener('touchmove', onTouchMove);
      radixViewport.removeEventListener('keydown', onKey);
      ro?.disconnect();
    };
  }, [radixViewport]);

  // Lote D · #26 — Smart auto-scroll durante streaming.
  // Si el usuario YA está al final cuando llegan tokens nuevos, lo
  // pegamos al fondo automáticamente para que la respuesta se vea
  // creciendo. Al primer gesto hacia arriba (rueda, arrastre táctil,
  // RePág/↑/Inicio) followRef se suelta y NO lo arrastramos al fondo —
  // el pill "Nuevos mensajes" ya le da el control de cuándo volver. En
  // cuanto vuelve manualmente al fondo (o pulsa el pill), el follow se
  // reanuda.
  //
  // Disparador: el contenido de la última burbuja (la que está
  // recibiendo tokens). Usamos su longitud como proxy barato sin
  // tener que enganchar a cada chunk del SSE.
  const streamingContentLen = React.useMemo(() => {
    if (!isCurrentChatStreaming) return 0;
    const msgs = currentChat?.messages;
    if (!msgs || msgs.length === 0) return 0;
    const last = msgs[msgs.length - 1];
    return typeof last?.content === 'string' ? last.content.length : 0;
  }, [isCurrentChatStreaming, currentChat?.messages]);

  React.useEffect(() => {
    if (!isCurrentChatStreaming || !radixViewport) return;
    if (!followRef.current) return;
    const id = requestAnimationFrame(() => {
      // Re-checked in the frame: a wheel-up between the token and the frame wins.
      if (followRef.current) radixViewport.scrollTop = radixViewport.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [streamingContentLen, isCurrentChatStreaming, radixViewport]);

  React.useEffect(() => {
    if (isCurrentChatStreaming) followUntilRef.current = Number.POSITIVE_INFINITY;
    else if (wasStreamingRef.current) followUntilRef.current = Date.now() + 1500;
    if (wasStreamingRef.current && !isCurrentChatStreaming) {
      try {
        // Only move focus to the end of the log when nothing else owns it:
        // a user typing the next prompt keeps the composer (and the mobile
        // keyboard stays open).
        const active = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null
        const typing = !!active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable)
        const focusIsIdle = !active || active === document.body || !!scrollAreaRef.current?.contains(active)
        if (!typing && focusIsIdle) chatLogEndRef.current?.focus({ preventScroll: true })
      } catch { /* ignore */ }
    }
    wasStreamingRef.current = isCurrentChatStreaming
  }, [isCurrentChatStreaming]);

  const [isUploading, setIsUploading] = React.useState(false);
  // Drops, pastes and retries upload concurrently; isUploading stays true
  // until the last one in flight ends, not the first.
  const activeUploadsRef = React.useRef(0);
  const [isDragging, setIsDragging] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState<{ [key: string]: number }>({});
  // Leaving the page mid-upload (a multi-GB recording) asks first: the
  // browser's own confirmation, no in-app UI. A resumable upload can be
  // picked up again by re-selecting the same file, but closing the tab
  // stops it.
  React.useEffect(() => {
    if (!isUploading || typeof window === 'undefined') return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isUploading]);

  // Local sending / intent state so Stop button appears immediately on Enter
  const [isSending, setIsSending] = React.useState(false);
  const ensureSkillsLoadedRef = React.useRef(composerSkills.ensureLoaded);
  ensureSkillsLoadedRef.current = composerSkills.ensureLoaded;
  const [sendingChatId, setSendingChatId] = React.useState<string | null>(null);
  // Synchronous gate for duplicate submit events. React state updates land
  // after the current event turn, so rapid Enter keydown/keypress pairs or
  // double taps can otherwise run handleSend twice with the same composer text.
  // PER-CHAT (a Set of chat ids), NOT a single boolean: handleSend awaits the
  // whole stream to [DONE], so a global latch stayed held for the entire time
  // chat A was responding and silently no-op'ed every send in chat B / a fresh
  // "Nuevo chat" — the "can't use another chat while one is answering" bug.
  const sendInFlightChatsRef = React.useRef<Set<string>>(new Set());
  const activeStreamIdsRef = React.useRef(activeStreamingChatIds)
  activeStreamIdsRef.current = activeStreamingChatIds
  const intentAbortControllerRef = React.useRef<AbortController | null>(null);
  // Separate controller for the agentic search so Stop can cancel the
  // SSE stream without clobbering other in-flight requests (intent
  // classification, chat streaming) that live under intentAbortController.
  const searchAbortControllerRef = React.useRef<AbortController | null>(null);
  const currentAgentTaskIdRef = React.useRef<string | null>(null);
  const localJobControllersRef = React.useRef<Map<string, AbortController>>(new Map());
  const agentTaskIdsByChatRef = React.useRef<Map<string, string>>(new Map());
  const agentTaskRecoveryControllersRef = React.useRef<Map<string, AbortController>>(new Map());
  const agentTaskRecoveryWakeKeysRef = React.useRef<Map<string, string>>(new Map());
  const taskRetryLocksRef = React.useRef(new Map<string, symbol>());
  const manualTaskTargetsRef = React.useRef(new Map<string, FollowTask>());
  const terminalAgentTaskIdsByChatRef = React.useRef<Map<string, Set<string>>>(new Map());
  const activeLocalJobChatIdsRef = React.useRef<Set<string>>(new Set());
  const [activeLocalJobChatIds, setActiveLocalJobChatIds] = React.useState<string[]>([]);
  const [agentTaskRecoveryHydrationNonce, setAgentTaskRecoveryHydrationNonce] = React.useState(0);

  const syncActiveLocalJobs = React.useCallback(() => {
    setActiveLocalJobChatIds(Array.from(activeLocalJobChatIdsRef.current));
  }, []);

  const markLocalJobBusy = React.useCallback((chatId?: string | null, controller?: AbortController) => {
    if (!chatId) return;
    activeLocalJobChatIdsRef.current.add(chatId);
    if (controller) {
      localJobControllersRef.current.set(chatId, controller);
    }
    syncActiveLocalJobs();
  }, [syncActiveLocalJobs]);

  React.useEffect(() => {
    const onCancel = (event: Event) => {
      const taskId = String((event as CustomEvent<{ taskId?: string }>).detail?.taskId || "")
      if (!taskId) return
      abortAttachedTask(taskId, agentTaskIdsByChatRef.current, localJobControllersRef.current)
    }
    window.addEventListener("agent-task-cancel", onCancel)
    return () => window.removeEventListener("agent-task-cancel", onCancel)
  }, [])

  const markLocalJobIdle = React.useCallback((chatId?: string | null, controller?: AbortController) => {
    if (!chatId) return;
    const tracked = localJobControllersRef.current.get(chatId);
    if (!controller || !tracked || tracked === controller) {
      localJobControllersRef.current.delete(chatId);
      agentTaskIdsByChatRef.current.delete(chatId);
      activeLocalJobChatIdsRef.current.delete(chatId);
      syncActiveLocalJobs();
    }
  }, [syncActiveLocalJobs]);

  const syncOpenWordPreviewToDeliveredFiles = React.useCallback((chatId: string, files: unknown[]) => {
    if (currentChatIdRef.current !== chatId || !Array.isArray(files) || !files.length) return;
    let updatedFromDocumentPreview = false;
    setDocumentPreviewUrl((prev) => {
      if (!prev) return prev;
      const next = resolveUpdatedWordPreviewTarget(prev, files);
      if (next) {
        updatedFromDocumentPreview = true;
        return next;
      }
      return prev;
    });
    if (!updatedFromDocumentPreview) {
      setSidePreviewAttachment((prevSide) => {
        if (!prevSide || !prevSide.url) return prevSide;
        const asPreviewTarget = {
          url: prevSide.url,
          downloadUrl: prevSide.url,
          filename: prevSide.name,
          ...(prevSide.id ? { fileId: String(prevSide.id) } : {}),
          ...(prevSide.artifactId ? { artifactId: String(prevSide.artifactId) } : {}),
          versionLabel: "Original",
        };
        const next = resolveUpdatedWordPreviewTarget(asPreviewTarget, files);
        if (!next) return prevSide;
        setDocumentPreviewUrl(next);
        setSidePreviewSiblings([]);
        return null;
      });
    }
  }, []);

  const {
    start: startDocumentSandbox,
    stop: stopDocumentSandbox,
    follow: followDocumentSandbox,
    isRecoveryChecking: isDocumentEditRecoveryChecking,
  } = useDocumentEditorChat({
    externalRecovery: true,
    currentChat, userId: user?.id || null, selectedModel, selectProvider, setCurrentChat, selectChat,
    markBusy: markLocalJobBusy, markIdle: markLocalJobIdle, notify: (message) => toast.error(message),
    onDocumentDelivered: syncOpenWordPreviewToDeliveredFiles,
    onRecoveryCompleted: (chatId) => {
      if (currentChatIdRef.current !== chatId) return;
      const messages = currentChatRef.current?.id === chatId ? (currentChatRef.current.messages || []) : [];
      const lastAssistant = [...messages].reverse().find((m: any) => String(m?.role || "").toUpperCase() === "ASSISTANT");
      const files = Array.isArray((lastAssistant as any)?.files) ? (lastAssistant as any).files : [];
      if (files.length) syncOpenWordPreviewToDeliveredFiles(chatId, files);
    },
  });

  // Soft rate-limit queue — instead of dropping a message when the
  // composer is busy streaming a prior turn, we park it in this ref and
  // flush it automatically when the pipeline goes idle. This keeps the
  // "user types 3 things quickly" flow working without losing text.
  const pendingMsgQueueRef = React.useRef<PersistedComposerQueueItem[]>([]);
  const queueBurstTimestampsRef = React.useRef<number[]>([]);
  const handleSendRef = React.useRef<() => Promise<void>>(async () => {});
  const queuedComposerSendRef = React.useRef<PersistedComposerQueueItem | null>(null);
  const queuedSendSucceededRef = React.useRef<Map<string, boolean>>(new Map());
  const queueDrainClaimsRef = React.useRef<Set<string>>(new Set());
  const hydratedQueueOwnerRef = React.useRef("");
  const queueSessionRef = React.useRef<ComposerQueueSession | null>(null)
  const [peerQueues, setPeerQueues] = React.useState<{ owner: string; chats: Set<string | null>; coordinated: boolean } | null>(null)
  const queueOwnerId = user?.id ? String(user.id) : "";
  // Drain claims live in refs. Publish a snapshot on queue mutations so
  // a background completion cannot overwrite the active chat's count.
  const [queueSnapshot, setQueueSnapshot] = React.useState<readonly PersistedComposerQueueItem[]>([])
  const [queueHydrationVersion, setQueueHydrationVersion] = React.useState(0);
  const syncQueuedCount = React.useCallback(() => {
    setQueueSnapshot(pendingMsgQueueRef.current.map(item => ({ ...item })))
  }, [])
  const persistComposerQueue = React.useCallback(() => {
    const session = queueSessionRef.current
    if (!session || session.ownerId !== queueOwnerId) return Promise.resolve(false)
    return session.save(pendingMsgQueueRef.current)
  }, [queueOwnerId]);

  // Bind follow-ups on confirmed creation only. A sidebar click while a
  // new chat is loading is not evidence that it owns the waiting messages.
  const queueOwnerRef = React.useRef(queueOwnerId)
  queueOwnerRef.current = queueOwnerId

  const queueLocalWarning = tComposer("queueLocal")
  const pauseUnverifiedDocumentEdits = React.useCallback((chatId: string) => {
    if (!queueOwnerId || queueOwnerRef.current !== queueOwnerId) return
    const affected = pendingMsgQueueRef.current.filter(item => item.ownerId === queueOwnerId
      && item.chatId === chatId && item.documentEditTarget && !item.paused)
    if (!affected.length) return
    // Keep the lease, selection and any launch receipt. Unknown status
    // is a request for review, never permission to repeat a write.
    for (const item of affected) item.paused = true
    syncQueuedCount()
    const session = queueSessionRef.current
    void persistComposerQueue().then(saved => {
      if (!saved && session === queueSessionRef.current && queueOwnerRef.current === queueOwnerId &&
          affected.some(item => pendingMsgQueueRef.current.includes(item))) toast.warning(queueLocalWarning)
    })
  }, [persistComposerQueue, queueLocalWarning, queueOwnerId, syncQueuedCount])

  // ─── Durable agent-task recovery ───────────────────────────────────
  // Agent/document tasks execute on the backend and can outlive this page.
  // Reconnect the visible message bubble after reload or chat navigation by
  // discovering the task through the chat-scoped durable pointer and polling
  // its event log. Cleanup aborts only this browser poll; it deliberately does
  // not call cancelTask, so switching chats never stops server-side work.
  React.useEffect(() => {
    const chatId = currentChatId;
    if (!chatId || isUnboundComposerQueueChatId(chatId)) return;
    if (localJobControllersRef.current.has(chatId) || taskRetryLocksRef.current.has(chatId)) {
      void followDocumentSandbox(chatId, null)
      return
    }
    if (agentTaskRecoveryControllersRef.current.has(chatId)) return;
    const manual = manualTaskTargetsRef.current.get(chatId);

    const controller = new AbortController();
    const { signal } = controller;
    const recoveryControllers = agentTaskRecoveryControllersRef.current;
    recoveryControllers.set(chatId, controller);
    // A previous recovery pass can hand off the next durable task while
    // deliberately keeping this chat busy. Claim that pointer immediately so
    // an aborted replacement poll can release only the busy state it owns.
    let recoveredTaskId: string | null = agentTaskIdsByChatRef.current.get(chatId) || null;
    let bubbleMessageId: string | null = null;
    let reachedTerminal = false;
    let recoveryDetached = false;
    let terminalRecoveryLookupFailure = false;

    const releaseRecoveryBusyIfOwned = () => {
      const ownsRecoveryController = recoveryControllers.get(chatId) === controller;
      const trackedTaskId = agentTaskIdsByChatRef.current.get(chatId) || null;
      const stillOwnsRecoveredTask = Boolean(recoveredTaskId && trackedTaskId === recoveredTaskId);
      if (ownsRecoveryController && stillOwnsRecoveredTask && !localJobControllersRef.current.has(chatId)) {
        markLocalJobIdle(chatId);
      }
    };

    const upsertRecoveredBubble = (taskId: string, state: AgentTaskState, status?: string) => {
      if (signal.aborted) return;
      const content = serializeRecoveredAgentTaskState(state);
      setCurrentChat(prevChat => {
        if (!prevChat || prevChat.id !== chatId) return prevChat;
        const messages = [...(prevChat.messages || [])];
        const recoverable = findRecoverableAgentTaskMessage(messages, taskId);
        const messageIndex = findRecoveredAgentAssistantIndex(messages, {
          chatId,
          taskId,
          bubbleMessageId,
          legacyMessageId: recoverable?.message.id,
        });

        if (messageIndex >= 0) {
          const previous = messages[messageIndex];
          bubbleMessageId = previous.id;
          messages[messageIndex] = {
            ...previous,
            content,
            metadata: JSON.stringify({
              ...parseAgentTaskMessageMetadata(previous.metadata),
              source: "agent-task",
              taskId,
              status: status || (state.done ? (state.error ? "error" : "completed") : "running"),
              updatedAt: new Date().toISOString(),
            }),
          };
        } else {
          bubbleMessageId = `msg-ai-recovery-${taskId}`;
          messages.push({
            id: bubbleMessageId,
            chatId,
            role: "ASSISTANT" as const,
            content,
            timestamp: new Date().toISOString(),
            metadata: JSON.stringify({
              source: "agent-task",
              taskId,
              status: status || "running",
              recovered: true,
            }),
          });
        }
        return { ...prevChat, messages };
      });
    };

    void (async () => {
      try {
        let pendingEnvelope: Awaited<ReturnType<typeof apiClient.getChatPendingStream>> | null =
          manual ? { ok: true, pending: null, latestTask: null, activeTasks: [] } : null;
        // A handed-off task already owns the same-chat queue lock. Keep its
        // discovery retry alive (also while the user reads another chat) until
        // the durable endpoint answers; releasing on an unknown result could
        // overlap queued work with a still-running server task.
        const maxDiscoveryAttempts = recoveredTaskId ? Number.POSITIVE_INFINITY : 3;
        for (let attempt = 0; !manual && attempt < maxDiscoveryAttempts && !signal.aborted; attempt += 1) {
          try {
            pendingEnvelope = await apiClient.getChatPendingStream(chatId, signal);
            if (pendingEnvelope?.ok) break;
            pendingEnvelope = null;
          } catch (error: any) {
            if (signal.aborted || error?.name === "AbortError") return;
          }
          await waitForAgentTaskRecoveryPoll(Math.min(5000, 400 * (attempt + 1)), signal);
        }
        if (signal.aborted) return;
        if (!pendingEnvelope?.ok) {
          // A failed discovery must not make a restored edit look unsent.
          pauseUnverifiedDocumentEdits(chatId)
          await followDocumentSandbox(chatId, null)
          return
        }

        // One in-flight edit already owns this chat. Follow its exact server
        // receipt before the restored queue or a generic agent can run here.
        const pendingEdit = !recoveredTaskId && !localJobControllersRef.current.has(chatId)
          ? pendingEnvelope.documentEdit : null
        if (await followDocumentSandbox(chatId, pendingEdit)) return;
        if (signal.aborted) return;
        const messages = currentChatRef.current?.id === chatId
          ? (currentChatRef.current.messages || [])
          : [];
        const localCandidate = findRecoverableAgentTaskMessage(messages);
        const taskPointer = manual ? { taskId: manual.taskId, status: "queued" } : resolveChatAgentTaskForRecovery(
          pendingEnvelope,
          localCandidate?.taskId || null,
          Boolean(localCandidate),
          terminalAgentTaskIdsByChatRef.current.get(chatId),
        );
        const taskId = taskPointer?.taskId || null;

        // latestTask intentionally is not enough by itself: every historic
        // agent chat has one. A terminal task is recovered only when the
        // currently persisted bubble still says it is unfinished.
        if (!taskId) {
          // The durable endpoint is authoritative: if the handed-off task is
          // no longer active, release only the busy marker owned by this poll.
          releaseRecoveryBusyIfOwned();
          return;
        }
        if (localJobControllersRef.current.has(chatId)) return;

        const matchingCandidate = findRecoverableAgentTaskMessage(messages, taskId);
        recoveredTaskId = taskId;
        bubbleMessageId = manual?.messageId || matchingCandidate?.message?.id || null;
        agentTaskIdsByChatRef.current.set(chatId, taskId);
        markLocalJobBusy(chatId);

        let state = normalizeRecoveredAgentTaskState(matchingCandidate?.state, taskId);
        if (state.steps.length === 0 && !state.done) {
          state = {
            ...state,
            steps: [{
              id: "client-agent-recovery",
              label: "Recuperando tarea en segundo plano",
              icon: "thought",
              reasoning: "Reconectando con la ejecución durable sin reiniciar el trabajo.",
              status: "running",
              toolCalls: [],
            }],
          };
        }
        upsertRecoveredBubble(taskId, state, taskPointer?.status);

        let cursor = manual?.after || 0;
        let failedPolls = 0;
        while (!signal.aborted) {
          let payload: Awaited<ReturnType<typeof agentTaskService.getTaskEvents>> | null = null;
          try {
            payload = await agentTaskService.getTaskEvents(taskId, cursor, { signal });
            if (signal.aborted) return;
            // An older mirror can briefly return the failed attempt. It must
            // not settle this turn or overwrite another job's transcript.
            if (payload?.ok && (
              (payload.taskId && payload.taskId !== taskId) ||
              (payload.chatId && payload.chatId !== chatId) ||
              (payload.streamState?.meta?.taskId && payload.streamState.meta.taskId !== taskId) ||
              (manual && (payload.taskId !== taskId || payload.chatId !== chatId ||
                (manual.jobId && payload.jobId !== manual.jobId)))
            )) payload = null;
          } catch (error: any) {
            if (signal.aborted || error?.name === "AbortError") return;
          }

          if (!payload?.ok) {
            failedPolls += 1;
            const statusCode = Number(payload?.statusCode || 0);
            if (isTerminalAgentTaskRecoveryHttpStatus(statusCode)) {
              const accessDenied = statusCode === 401 || statusCode === 403;
              state = {
                ...state,
                done: true,
                error: accessDenied
                  ? "No se pudo reconectar la tarea porque la sesión o los permisos cambiaron."
                  : "La tarea ya no está disponible para reconexión.",
                stoppedReason: accessDenied ? "recovery_access_denied" : "recovery_not_found",
              };
              reachedTerminal = true;
              terminalRecoveryLookupFailure = true;
              upsertRecoveredBubble(taskId, state, "error");
              break;
            }
            if (shouldDetachAgentTaskRecovery(failedPolls)) {
              state = {
                ...state,
                done: false,
                error: "Se perdió temporalmente la conexión con esta tarea. El trabajo del servidor no fue cancelado; vuelve a abrir el chat para reconectar.",
                stoppedReason: "recovery_poll_exhausted",
              };
              recoveryDetached = true;
              upsertRecoveredBubble(taskId, state, "reconnecting");
              break;
            }
            await waitForAgentTaskRecoveryPoll(Math.min(5000, 600 * (2 ** Math.min(failedPolls, 3))), signal);
            continue;
          }

          failedPolls = 0;
          const events = Array.isArray(payload.events) ? payload.events : [];
          const cursorBeforeBatch = cursor;
          for (const event of events) {
            const seq = Number((event as any)?.seq);
            if (Number.isFinite(seq)) cursor = Math.max(cursor, seq);
          }

          if (payload.streamState) {
            // The server snapshot already includes all events up to this poll,
            // so use it as the authority and avoid duplicating steps/artifacts.
            state = normalizeRecoveredAgentTaskState(payload.streamState, taskId);
          } else if (events.length > 0) {
            if (cursorBeforeBatch === 0) state = normalizeRecoveredAgentTaskState(null, taskId);
            for (const event of events) state = reduceEvent(state, event);
          }

          const normalizedStatus = String(payload.status || "").toLowerCase();
          if (!state.done && normalizedStatus === "completed") {
            state = { ...state, done: true, stoppedReason: state.stoppedReason || "recovered_completed" };
          } else if (!state.done && ["cancelled", "canceled"].includes(normalizedStatus)) {
            state = { ...state, done: true, error: state.error || "Tarea detenida.", stoppedReason: "cancelled" };
          } else if (!state.done && ["error", "failed"].includes(normalizedStatus)) {
            state = { ...state, done: true, error: state.error || payload.error || "La tarea agéntica falló.", stoppedReason: "error" };
          }

          upsertRecoveredBubble(taskId, state, payload.status);
          if (state.done || isTerminalAgentTaskStatus(payload.status)) {
            reachedTerminal = true;
            break;
          }
          await waitForAgentTaskRecoveryPoll(900, signal);
        }
      } finally {
        const ownsRecoveryController = recoveryControllers.get(chatId) === controller;
        if ((reachedTerminal || recoveryDetached) && !signal.aborted) {
          if (manual && manualTaskTargetsRef.current.get(chatId) === manual) manualTaskTargetsRef.current.delete(chatId);
          let terminalIds = terminalAgentTaskIdsByChatRef.current.get(chatId) || new Set<string>();
          if (reachedTerminal && recoveredTaskId) {
            terminalIds.add(recoveredTaskId);
            // Keep this browser-session dedupe bounded while the durable API
            // converges and removes recently terminal tasks from activeTasks.
            while (terminalIds.size > 20) {
              const oldestTaskId = terminalIds.values().next().value;
              if (!oldestTaskId) break;
              terminalIds.delete(oldestTaskId);
            }
            terminalAgentTaskIdsByChatRef.current.set(chatId, terminalIds);
          }

          let nextTaskPointer: ReturnType<typeof resolveChatAgentTaskForRecovery> = null;
          let nextTaskDiscoveryFailed = false;
          if (reachedTerminal && !terminalRecoveryLookupFailure) {
            try {
              const nextEnvelope = await apiClient.getChatPendingStream(chatId, signal);
              nextTaskPointer = resolveChatAgentTaskForRecovery(
                nextEnvelope,
                null,
                false,
                terminalIds,
              );
            } catch {
              // Keep the busy ownership during a transient handoff failure. A
              // fresh recovery pass retries discovery without overlapping the
              // just-completed task with queued work from the same chat.
              nextTaskDiscoveryFailed = true;
            }
          }

          if (signal.aborted) return;

          const trackedTaskId = agentTaskIdsByChatRef.current.get(chatId) || null;
          const stillOwnsRecoveredTask = Boolean(recoveredTaskId && trackedTaskId === recoveredTaskId);
          const hasReplacementController = localJobControllersRef.current.has(chatId);
          if (stillOwnsRecoveredTask && !hasReplacementController) {
            if (nextTaskPointer?.taskId) {
              // Atomic A → B handoff: retain the busy marker and transfer task
              // ownership before waking the next recovery effect.
              agentTaskIdsByChatRef.current.set(chatId, nextTaskPointer.taskId);
            } else if (!nextTaskDiscoveryFailed) {
              // The durable endpoint confirmed there is no next task.
              markLocalJobIdle(chatId);
            }
          }

          if (ownsRecoveryController) {
            recoveryControllers.delete(chatId);
          }

          if (reachedTerminal && currentChatIdRef.current === chatId) {
            if (nextTaskPointer?.taskId || nextTaskDiscoveryFailed) {
              setAgentTaskRecoveryHydrationNonce(value => value + 1);
            }
            try {
              const refreshed = await apiClient.getChat(chatId);
              setCurrentChat(prevChat => (
                prevChat?.id === chatId
                  ? mergeChatPreservingUserMessages(refreshed.chat, prevChat)
                  : prevChat
              ));
            } catch {
              // The reconstructed bubble is already complete; the durable DB
              // refresh is best-effort and can retry on the next navigation.
            }
          }
        } else if (ownsRecoveryController) {
          recoveryControllers.delete(chatId);
        }
        if (ownsRecoveryController && !signal.aborted && pendingMsgQueueRef.current.some(item => item.chatId === chatId)) {
          setQueueHydrationVersion(version => version + 1);
        }
      }
    })();

    return () => {
      // A chat switch must not detach recovery: the durable task keeps
      // running, and releasing its local busy marker here would allow the
      // same-chat queue to start overlapping work. The poll can safely remain
      // in the background because every visible-state write is chat-scoped.
      if (currentChatIdRef.current !== chatId) return;
      const ownsRecoveryController = recoveryControllers.get(chatId) === controller;
      controller.abort();
      if (ownsRecoveryController) {
        recoveryControllers.delete(chatId);
      }
    };
  }, [agentTaskRecoveryHydrationNonce, currentChatId, user?.id, followDocumentSandbox, pauseUnverifiedDocumentEdits, markLocalJobBusy, markLocalJobIdle, setCurrentChat]);

  // Recovery polls are browser-only. Teardown may stop the poll, but it
  // must NEVER cancel the server job (Word/doc outlives the SSE socket).
  React.useEffect(() => {
    const recoveryControllers = agentTaskRecoveryControllersRef.current;
    return () => {
      for (const controller of recoveryControllers.values()) {
        controller.abort();
      }
      recoveryControllers.clear();
    };
  }, []);

  // selectChat can expose a cached shell first and hydrate its messages from
  // the server a moment later without changing the chat id. Wake recovery once
  // for that newly-arrived unfinished bubble; the active-controller guards
  // above keep normal poll updates from creating a second connection.
  React.useEffect(() => {
    if (!currentChatId) return;
    // The messages array is replaced on every stream flush; scanning the
    // whole history (JSON.parse of every agent envelope) per frame made long
    // chats sluggish. A recoverable bubble cannot arrive mid-stream, so wait
    // for the stream to settle; the effect re-runs on that final change.
    if (isCurrentChatStreaming) return;
    if (localJobControllersRef.current.has(currentChatId)) return;
    if (agentTaskRecoveryControllersRef.current.has(currentChatId)) return;
    const candidate = findRecoverableAgentTaskMessage(currentChat?.messages || []);
    if (!candidate) return;
    const wakeKey = `${candidate.message?.id || "message"}:${candidate.taskId || "pending"}`;
    if (agentTaskRecoveryWakeKeysRef.current.get(currentChatId) === wakeKey) return;
    agentTaskRecoveryWakeKeysRef.current.set(currentChatId, wakeKey);
    setAgentTaskRecoveryHydrationNonce(value => value + 1);
  }, [currentChat?.messages, currentChatId, isCurrentChatStreaming]);

  // Voice Studio panel state
  const [showAudioPanel, setShowAudioPanel] = React.useState(false);
  const [audioTab, setAudioTab] = React.useState<'tts' | 'stt' | 'music' | 'video'>("tts");
  const [coworkPanelOpen, setCoworkPanelOpen] = React.useState(false);
  const [codePanelOpen, setCodePanelOpen] = React.useState(false);
  const [codePanelInitialPane, setCodePanelInitialPane] = React.useState<"editor" | "preview">("editor");
  const [codeOpening, setCodeOpening] = React.useState(false);
  const { workspace: codeWorkspace, onProjectReady: onCodeProjectReady, resolvedChatId: codeWorkspaceResolvedChatId, projectCheck } = useChatCodingWorkspace(user?.id, currentChat?.id);
  const codeDraftBuffer = useEditorDraftBuffer(user?.id, currentChat?.id, codeWorkspace?.projectId)
  const readyCodePreview = useChatCodingPreview(codeWorkspace);
  const codingQuote = useCodingQuote(codeWorkspace, user?.id, currentChatId)
  const [copyChoice, setCopyChoice] = React.useState<UploadCopyChoice | null>(null)
  const releaseUploads = React.useCallback((files: WeakSet<object>, unmounted: boolean) => {
    activeUploadsRef.current = 0
    uploadAbortByTempRef.current.clear()
    cancelledTempIdsRef.current.clear()
    // A new visit starts with a separate dedupe index. A delayed reader
    // of the old set must never see hashes from the new draft.
    attachmentHashesRef.current = new Set()
    attachmentHashByIdRef.current = new Map()
    setUploadedFiles((rows: any[]) => {
      const kept = rows.filter(row => !files.has(row?.file) || (unmounted && row.status !== "uploading" && !row.uploadCheck))
      if (kept.length === rows.length) return rows
      uploadedFilesRef.current = kept
      return kept
    })
    if (!unmounted) {
      setCopyChoice(null)
      setUploadProgress({})
      setIsUploading(false)
    }
  }, [setUploadedFiles])
  const uploadVisit = useComposerUploads({
    owner: currentChat?.userId && currentChat.userId !== user?.id ? "" : user?.id || "",
    chatId: currentChatId,
    projectId: currentChat?.projectId ?? currentChat?.project?.id ?? null,
    workspaceId: codeWorkspace?.projectId ?? null,
  }, getUploadSignal, releaseUploads)
  React.useEffect(() => {
    setCodePanelOpen(false);
  }, [user?.id, currentChat?.id]);
  // Match before mounting any panel children: an effect-only close would
  // already have requested a desktop for the next conversation.
  const [computerTarget, setComputerTarget] = React.useState<string | null>(null)
  const computerPanelOpen = Boolean(user?.id) && computerTarget === workspaceScope
  const [readerMode, setReaderMode] = React.useState(false)
  const readerOpen = readerMode && computerPanelOpen
  const codingView = codePanelOpen || workspaceChoice === "coding"
  React.useEffect(() => {
    publishWorkspaceMode(codingView ? "coding" : "chat")
  }, [codingView])
  React.useEffect(() => {
    const onRequestMode = (event: Event) => {
      const requested = (event as CustomEvent<"chat" | "coding">).detail
      if (requested !== "chat" && requested !== "coding") return
      selectMode(requested)
      if (requested === "chat") {
        setCodePanelOpen(false)
      }
    }
    window.addEventListener(WORKSPACE_MODE_REQUEST_EVENT, onRequestMode)
    return () => window.removeEventListener(WORKSPACE_MODE_REQUEST_EVENT, onRequestMode)
  }, [selectMode])
  const [computerBrowserMode, setComputerBrowserMode] = React.useState(false);
  const [computerProjectPreview, setComputerProjectPreview] = React.useState(false);
  const [computerNavigateUrl, setComputerNavigateUrl] = React.useState("");
  const [readerVisit, setReaderVisit] = React.useState(false)
  const [computerSource, setComputerSource] = React.useState(false)
  const visitingSource = Boolean(computerSource && computerPanelOpen && sourcesPanelData?.visit)
  const sourcesSwitch = React.useRef<{ blocked: boolean; pause?: () => void }>({ blocked: false })
  const [computerAgentNavigating, setComputerAgentNavigating] = React.useState(false);
  const [loginHandoffActive, setLoginHandoffActive] = React.useState(false);
  const [loginHandoffSite, setLoginHandoffSite] = React.useState("");
  const [loginHandoffKind, setLoginHandoffKind] = React.useState("");

  // Speech-to-Text states
  const [isSpeechSupported, setIsSpeechSupported] = React.useState(false);
  const recognitionRef = React.useRef<SpeechRecognition | null>(null);

  const [isWebSearching, setIsWebSearching] = React.useState(false)
  const [isWorkModeActive, setIsWorkModeActiveState] = React.useState(false);
  React.useEffect(() => {
    try {
      setIsWorkModeActiveState(window.localStorage.getItem(WORK_MODE_STORAGE_KEY) === '1');
    } catch { /* storage can be disabled without breaking chat */ }
  }, []);
  const setIsWorkModeActive = React.useCallback((value: boolean) => {
    setIsWorkModeActiveState(value);
    try {
      window.localStorage.setItem(WORK_MODE_STORAGE_KEY, value ? '1' : '0');
    } catch { /* storage can be disabled without breaking chat */ }
  }, []);
  const { webSearch: isWebSearchActive, setWebSearch: setIsWebSearchActive } = chatDraft;
  const isWebSearchActiveRef = React.useRef(isWebSearchActive);
  React.useEffect(() => {
    isWebSearchActiveRef.current = isWebSearchActive;
  }, [isWebSearchActive]);
  const [isGmailActive, setIsGmailActive] = React.useState(false);
  const [isProcessingGmail, setIsProcessingGmail] = React.useState(false);
  const [isGoogleCalendarActive, setIsGoogleCalendarActive] = React.useState(false);
  const [isGoogleDriveActive, setIsGoogleDriveActive] = React.useState(false);
  const [, setIsProcessingGoogleServices] = React.useState(false);
  const [isSpotifyActive, setIsSpotifyActive] = React.useState(false);
  const [, setIsProcessingSpotify] = React.useState(false);
  const [isImageGenerationActive, setIsImageGenerationActive] = React.useState(false);
  React.useEffect(() => {
    if (!isImageGenerationActive && chatType !== 'image') return;
    let cancelled = false;
    refreshImageModels()
      .then((models) => {
        if (cancelled) return;
        if (!models.length) {
          setSelectedImageModel('');
          return;
        }
        setSelectedImageModel((current) => (
          current && models.some((model: any) => model?.name === current)
            ? current
            : models[0].name
        ));
      })
      .catch((error) => {
        console.warn('No se pudo refrescar el catalogo de modelos de imagen:', error?.message || error);
      });
    return () => { cancelled = true; };
  }, [chatType, isImageGenerationActive, refreshImageModels]);
  const [isComputerUseActive, setIsComputerUseActive] = React.useState(false);
  const [computerUseAppMode, setComputerUseAppMode] = React.useState<ComputerUseAppMode | null>(null);
  const [computerUseStatus, setComputerUseStatus] = React.useState<'idle' | 'running' | 'completed' | 'error'>('idle');
  const [computerUseScreenshot, setComputerUseScreenshot] = React.useState<string | null>(null);
  const [isWordConnectorActive, setIsWordConnectorActive] = React.useState(false);
  const [isGeneratingWord, setIsGeneratingWord] = React.useState(false);
  const wordConnectorRef = React.useRef<{ updateContent: (content: string) => void; replaceSelection: (content: string) => void; getHTML: () => string; } | null>(null);
  const wordHydrationChatRef = React.useRef<string | null>(null);
  const wordHydrationRef = React.useRef<{ chatId: string; target: NonNullable<typeof wordConnectorRef.current> } | null>(null);
  const hydrateWordConnector = React.useCallback((chat: { id: string; wordContent?: string }) => {
    if (currentChatRef.current?.id !== chat.id || wordHydrationChatRef.current !== chat.id) return false;
    const target = wordConnectorRef.current;
    if (!target) return false;
    if (wordHydrationRef.current?.chatId === chat.id && wordHydrationRef.current.target === target) return true;
    const html = target.getHTML();
    if (!html) return false; // TipTap has not mounted yet.
    wordHydrationRef.current = { chatId: chat.id, target };
    // Do not replace content already typed or streamed while the editor mounted.
    if (html === '<p></p>' && chat.wordContent) target.updateContent(chat.wordContent);
    return true;
  }, []);
  // The Word editor is lazy-loaded, so its handle can arrive after the
  // hydration timers fired; it is also re-assigned once TipTap mounts
  // (useImperativeHandle deps are [editor]). Hydrate on each assignment.
  const setWordConnectorRef = React.useCallback((handle: NonNullable<typeof wordConnectorRef.current> | null) => {
    wordConnectorRef.current = handle;
    const chat = currentChatRef.current as any;
    if (handle && chat?.isWordConnectorChat && chat.wordContent) hydrateWordConnector(chat);
  }, [hydrateWordConnector]);
  const [selectedWordText, setSelectedWordText] = React.useState<string | null>(null);
  const [, setIsRewriting] = React.useState(false);

  const [isExcelConnectorActive, setIsExcelConnectorActive] = React.useState(false);
  const [isGeneratingExcel, setIsGeneratingExcel] = React.useState(false);
  const isCurrentChatLocalJobBusy = Boolean(currentChatId && activeLocalJobChatIds.includes(currentChatId));
  const githubChatConnect = useChatGithubConnect({
    userId: user?.id,
    chatId: currentChatId,
    busy: isCurrentChatStreaming || isCurrentChatLocalJobBusy || (isSending && sendingChatId === currentChatId),
    // After a reload the continuation waits for this chat's workspace lookup,
    // so a coding task resumes inside its workspace and not as plain chat.
    readyChatId: codeWorkspaceResolvedChatId,
    onConnected: async (detail) => {
      const targetChat = currentChatRef.current;
      if (detail.userId !== user?.id || targetChat?.id !== detail.chatId) return;
      // Continue through the existing stream without modifying the user's draft or attachments.
      const resumed = await addMessage(GITHUB_RESUME_TEXT, [], targetChat, false, 'text', {
        idempotencyKey: `github-handoff-${detail.handoffId}`,
        preserveComposerAttachments: true,
        codingWorkspace: Boolean(codeWorkspace && codeWorkspace.chatId === detail.chatId),
      });
      if (!resumed) throw new Error("github_resume_not_started");
    },
  });
  const excelConnectorRef = React.useRef<ExcelConnectorRef | null>(null);

  // Computer Use hook
  const {
    status: computerUseHookStatus,
    screenshot: computerUseHookScreenshot,
    reasoning: computerUseReasoning,
    finalUrl: computerUseFinalUrl,
    startComputerUse,
    stopComputerUse,
    sendControllerCommand,
    sendUserAction,
    currentUrl: computerUseCurrentUrl,
    actions: computerUseActions,
    takeoverState: computerUseTakeoverState,
    clearReasoning
  } = useComputerUse();

  // Sync hook state with local state
  React.useEffect(() => {
    setComputerUseStatus(computerUseHookStatus);
    setComputerUseScreenshot(computerUseHookScreenshot);
  }, [computerUseHookStatus, computerUseHookScreenshot]);

  // ============================================
  // CENTRALIZED FUNCTIONS FOR TOOLS & CONNECTORS
  // ============================================

  /**
   * Closes all tools and connectors - used when activating a new tool/connector
   * This ensures only one tool/connector is active at a time
   */
  const closeAllToolsAndConnectors = React.useCallback((options: { preserveWebSearch?: boolean; preserveVideo?: boolean } = {}) => {
    if (!options.preserveWebSearch) setIsWebSearchActive(false);
    setIsImageGenerationActive(false);
    setIsVoiceGenerationActive(false);
    setIsMusicGenerationActive(false);
    if (!options.preserveVideo) {
      isVideoGenerationActiveRef.current = false;
      setIsVideoGenerationActive(false);
    }
    setIsGmailActive(false);
    setIsGoogleCalendarActive(false);
    setIsGoogleDriveActive(false);
    setIsSpotifyActive(false);
    setIsComputerUseActive(false);
    setComputerUseAppMode(null);
    setIsWordConnectorActive(false);
    setIsExcelConnectorActive(false);
  }, [setIsWebSearchActive]);

  /**
   * Resets all tools, connectors, and UI states - used when switching chats or clicking "Nuevo chat"
   */
  const resetAllToolsAndConnectors = React.useCallback(() => {
    // Close all tools and connectors
    isGeneratingVideoRef.current = false;
    isVideoGenerationActiveRef.current = false;
    try {
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem("siragpt.composer.videoMode");
      }
    } catch {}
    // The sidebar dispatches its reset after navigation. Keep the draft
    // being restored for this member's new-chat surface.
    const homeDraft = currentChatIdRef.current ? null : loadChatDraft();
    closeAllToolsAndConnectors({ preserveWebSearch: Boolean(currentChatIdRef.current || homeDraft?.trim()) });

    // Reset chat type
    setChatType('text');

    // Reset other UI states
    setShowAudioPanel(false);
    setCoworkPanelOpen(false);
    setComputerTarget(null);
    setStudio(null);
    setSidePreviewAttachment(null);
    setSidePreviewSiblings([]);
    setDocumentPreviewUrl(null);
    closeSources();
    setActiveSearchActivityId(null);
    setSplitViewContent(null);
    setComposerPreviewIndex(null);
    setSelectedWordText(null);
    uploadedFilesRef.current = [];
    setUploadedFiles([]);
    attachmentHashesRef.current.clear();
    setUploadProgress({});
    if (!currentChatIdRef.current) setInput(homeDraft || "");
    setSelectedImageModel(DEFAULT_IMAGE_MODEL);
    setSelectedVideoModel(DEFAULT_VIDEO_MODEL);

    // Clear Computer Use state
    if (clearReasoning) clearReasoning();
    setComputerUseStatus('idle');
    setComputerUseAppMode(null);
    setComputerUseScreenshot(null);
  }, [setActiveSearchActivityId, closeAllToolsAndConnectors, setChatType, clearReasoning, setUploadedFiles, closeSources, loadChatDraft]);

  const markImageGenerationStopped = React.useCallback(() => {
    setCurrentChat(prevChat => {
      if (!prevChat) return prevChat;
      let changed = false;
      const newMessages = (prevChat.messages || []).map((msg: any) => {
        if (msg.content === '[GENERATING_IMAGE]') {
          changed = true;
          return { ...msg, content: '', error: 'Generación de imagen detenida.' };
        }
        return msg;
      });
      return changed ? { ...prevChat, messages: newMessages } : prevChat;
    });
  }, [setCurrentChat]);

  // «Detener» on the transcriptions this chat handed off: the server closes
  // their deliveries, stops the recordings and leaves one line that settles
  // the turn; the chat is re-read so the spinner stops at once.
  const cancelPendingMediaDeliveries = React.useCallback(async (chatId: string) => {
    if (cancellingDeliveriesRef.current.has(chatId)) return;
    const pending = pendingMediaDeliveries(currentChatRef.current?.messages || [])
      .filter((delivery) => !settledHandoffKeysRef.current.has(`${chatId}:${handoffKeyOf(delivery)}`));
    if (!pending.length) return;
    const deliveryIds = [...new Set(pending.map((delivery) => delivery.deliveryId).filter(Boolean))];
    // Their recordings too: two links handed off in one turn are two
    // deliveries, and the hand-off names only the first.
    const fileIds = [...new Set(pending.flatMap((delivery) => delivery.sourceFileIds).filter(Boolean))];
    cancellingDeliveriesRef.current.add(chatId);
    setCancellingDeliveryChatId(chatId);
    try {
      const result = await apiClient.cancelMediaDeliveries(chatId, deliveryIds, fileIds);
      const stopped = Number(result?.cancelled) || 0;
      if (stopped > 0) toast.info(stopped > 1 ? 'Transcripciones detenidas' : 'Transcripción detenida');
      else {
        toast.info('La transcripción ya había terminado');
        // Nothing of these hand-offs is open on the server: Stop stops showing.
        setSettledHandoffKeys((current) => new Set([...current, ...pending.map((delivery) => `${chatId}:${handoffKeyOf(delivery)}`)]));
      }
      if (currentChatIdRef.current === chatId) await selectChat(chatId);
    } catch (err) {
      console.warn('Failed to stop the background transcription:', err);
      toast.error('No se pudo detener la transcripción. Vuelve a intentarlo.');
    } finally {
      cancellingDeliveriesRef.current.delete(chatId);
      setCancellingDeliveryChatId(current => (current === chatId ? null : current));
    }
  }, [selectChat]);

  const cancellingTasksRef = React.useRef(new Set<string>())
  const stopActiveGeneration = React.useCallback(() => {
    window.dispatchEvent(new CustomEvent(GITHUB_CONNECTION_CANCEL_EVENT, { detail: { userId: user?.id, chatId: currentChatId } }));
    const targetChatId = currentChatId;
    // Stop is an acknowledged server cancellation, not just an aborted SSE reader.
    if (stopDocumentSandbox(targetChatId)) return;
    // A new-chat preflight can coexist with background jobs. Stop only its
    // admission, without consulting the last task ID from another chat.
    if (!targetChatId && sendingChatId === null && intentAbortControllerRef.current &&
        sendInFlightChatsRef.current.has(unboundComposerChatIdRef.current)) {
      intentAbortControllerRef.current.abort()
      intentAbortControllerRef.current = null
      setIsSending(false)
      return
    }
    // Nothing runs here but a transcription handed off to the background:
    // Stop cancels it (a running turn is stopped first, by the code below).
    if (targetChatId && backgroundDeliveryStopRef.current) {
      void cancelPendingMediaDeliveries(targetChatId);
      return;
    }
    const scopedController = targetChatId ? localJobControllersRef.current.get(targetChatId) : null;
    const ownsSendingState = !targetChatId || sendingChatId === targetChatId;

    const scopedTaskId = targetChatId ? agentTaskIdsByChatRef.current.get(targetChatId) : null;
    const fallbackTaskId = currentAgentTaskIdRef.current;
    // A visible chat may be recovering task A while a foreground task B runs
    // elsewhere. Never fall back to B when Stop was clicked from A.
    const taskId = targetChatId ? scopedTaskId : fallbackTaskId;
    if (taskId) {
      // Do not release the chat queue until the server confirms Stop.
      // The same task may have completed while cancellation was in transit.
      const pending = cancellingTasksRef.current
      if (pending.has(taskId)) return
      pending.add(taskId)
      const stillCurrent = () => (!targetChatId || agentTaskIdsByChatRef.current.get(targetChatId) === taskId)
        && (!scopedController || !scopedController.signal.aborted)
      const unconfirmed = () => {
        if (stillCurrent() && currentChatIdRef.current === targetChatId) {
          toast.error('No se confirmó la cancelación. Comprueba el estado de la tarea.')
        }
      }
      void agentTaskService.cancelTask(taskId).then(result => {
        if (!result.ok) { unconfirmed(); return }
        if (!stillCurrent()) return
        if (scopedTaskId && targetChatId && scopedController) {
          if (localJobControllersRef.current.get(targetChatId) === scopedController) scopedController.abort()
        } else if (!targetChatId && currentAgentTaskIdRef.current === taskId) {
          searchAbortControllerRef.current?.abort()
        }
        // A recovered task has no foreground controller. Its GET remains
        // attached until it observes the terminal record itself.
      }).catch(unconfirmed).finally(() => pending.delete(taskId))
      return
    }
    if (intentAbortControllerRef.current && ownsSendingState) {
      intentAbortControllerRef.current.abort();
      intentAbortControllerRef.current = null;
    }
    if (scopedController) {
      scopedController.abort();
      markLocalJobIdle(targetChatId, scopedController);
      if (searchAbortControllerRef.current === scopedController) {
        searchAbortControllerRef.current = null;
        setIsWebSearching(false);
      }
    } else if (!targetChatId && searchAbortControllerRef.current) {
      const controller = searchAbortControllerRef.current;
      controller.abort();
      searchAbortControllerRef.current = null;
      setIsWebSearching(false);
    }
    const imageController = imageAbortControllerRef.current;
    const ownsImageGeneration = Boolean(imageController && (!targetChatId || imageController === scopedController));
    if (imageController && ownsImageGeneration) {
      imageController.abort();
      imageAbortControllerRef.current = null;
      isGeneratingImageRef.current = false;
      setIsGeneratingImage(false);
      if (targetChatId) {
        markLocalJobIdle(targetChatId, imageController);
      }
      markImageGenerationStopped();
      toast.info('Generación de imagen detenida');
    }
    const voiceController = voiceAbortControllerRef.current;
    const ownsVoiceGeneration = Boolean(voiceController && (!targetChatId || voiceController === scopedController));
    if (voiceController && ownsVoiceGeneration) {
      const controller = voiceAbortControllerRef.current;
      voiceAbortControllerRef.current = null;
      if (controller && !controller.signal.aborted) {
        controller.abort();
      }
      toast.info('Generación de voz detenida');
    }
    const musicController = musicAbortControllerRef.current;
    const ownsMusicGeneration = Boolean(musicController && (!targetChatId || musicController === scopedController));
    if (musicController && ownsMusicGeneration) {
      const controller = musicAbortControllerRef.current;
      musicAbortControllerRef.current = null;
      if (controller && !controller.signal.aborted) {
        controller.abort();
      }
      toast.info('Generación de música detenida');
    }
    if (ownsVoiceGeneration && isGeneratingVoiceRef.current) {
      isGeneratingVoiceRef.current = false;
      setIsGeneratingVoice(false);
      setIsVoiceGenerationActive(true);
    }
    if (ownsMusicGeneration && isGeneratingMusicRef.current) {
      isGeneratingMusicRef.current = false;
      setIsGeneratingMusic(false);
      setIsMusicGenerationActive(true);
    }
    // Video now cancels through the same dedicated-AbortController mechanism as
    // image: abort the kickoff request, then clear the long-running media
    // indicators (video / slides) so the composer returns to idle. (The remote
    // render is a POST→poll job, so server-side completion may still finish;
    // this frees the UI and matches the image path.)
    const videoController = videoAbortControllerRef.current;
    const ownsVideoGeneration = Boolean(videoController && (!targetChatId || videoController === scopedController));
    if (videoController && ownsVideoGeneration) {
      videoController.abort();
      videoAbortControllerRef.current = null;
    }
    const videoOperationId = currentVideoOperationIdRef.current;
    if (videoOperationId && ownsVideoGeneration) {
      currentVideoOperationIdRef.current = null;
      void apiClient.cancelVideoGeneration(videoOperationId).catch((err) => {
        console.warn('Failed to cancel video generation:', err);
      });
    }
    if (ownsVideoGeneration) {
      isGeneratingVideoRef.current = false;
      setIsGeneratingVideo(false);
      setIsGeneratingPPT(false);
      isVideoGenerationActiveRef.current = true;
      setIsVideoGenerationActive(true);
      setChatType('video');
    }
    if (!targetChatId || activeStreamingChatIds.includes(targetChatId)) {
      stopStreaming();
    }
    if (ownsSendingState) {
      setIsSending(false);
      setSendingChatId(null);
    }
  }, [activeStreamingChatIds, currentChatId, user?.id, stopDocumentSandbox, cancelPendingMediaDeliveries, markImageGenerationStopped, markLocalJobIdle, sendingChatId, setChatType, stopStreaming]);

  // Add reasoning steps to chat messages as they come in
  React.useEffect(() => {
    if (computerUseReasoning.length > 0 && currentChat && isComputerUseActive) {
      // Find the latest reasoning step
      const latestStep = computerUseReasoning[computerUseReasoning.length - 1];

      // Add reasoning step as a chat message
      const reasoningMessage = {
        id: `msg-reasoning-${latestStep.timestamp}`,
        chatId: currentChat.id,
        role: 'ASSISTANT' as const,
        content: latestStep.text,
        timestamp: new Date(latestStep.timestamp).toISOString(),
        metadata: JSON.stringify({
          type: 'computer_use_reasoning',
          stepNumber: computerUseReasoning.length,
          action: latestStep.action
        })
      };

      // Only add if this reasoning step isn't already in the chat
      const existingMessage = currentChat.messages?.find(msg =>
        msg.id === reasoningMessage.id
      );

      if (!existingMessage) {
        setCurrentChat(prevChat => {
          if (!prevChat) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), reasoningMessage];
          return { ...prevChat, messages: updatedMessages };
        });
      }
    }
  }, [computerUseReasoning, currentChat, isComputerUseActive, setCurrentChat]);


  const handleGmailToggle = () => {
    const newState = !isGmailActive;
    setChatType('text');
    if (newState) {
      closeAllToolsAndConnectors();
      setIsGmailActive(true);
    } else {
      setIsGmailActive(false);
    }
  };

  const handleGoogleCalendarToggle = () => {
    const newState = !isGoogleCalendarActive;
    setChatType('text');
    if (newState) {
      closeAllToolsAndConnectors();
      setIsGoogleCalendarActive(true);
    } else {
      setIsGoogleCalendarActive(false);
    }
  };

  const handleGoogleDriveToggle = () => {
    const newState = !isGoogleDriveActive;
    setChatType('text');
    if (newState) {
      closeAllToolsAndConnectors();
      setIsGoogleDriveActive(true);
    } else {
      setIsGoogleDriveActive(false);
    }
  };

  const handleSpotifyToggle = () => {
    const newState = !isSpotifyActive;
    setChatType('text');
    if (newState) {
      closeAllToolsAndConnectors();
      setIsSpotifyActive(true);
    } else {
      setIsSpotifyActive(false);
    }
  };

  const handleComputerUseToggle = () => {
    const newState = !isComputerUseActive;

    if (newState) {
      closeAllToolsAndConnectors();
      setComputerUseAppMode('computer');
      setIsComputerUseActive(true);
      setChatType('computer-use');
    } else {
      setIsComputerUseActive(false);
      setComputerUseAppMode(null);
      setChatType('text');
    }
  };

  const handleWordConnectorToggle = async () => {
    devLog("Toggling Word Connector");
    const newState = !isWordConnectorActive;

    if (newState) {
      closeAllToolsAndConnectors();
      setIsWordConnectorActive(true);
      setChatType('text');

      // If toggling on while a chat is already selected, create/select
      // a dedicated chat for the Word Connector so we don't reuse
      // the existing conversation.
      if (currentChat) {
        try {
          const newChat = await createNewChat('text', undefined, undefined, {
            skipInitialProcessing: true,
            isWordConnectorChat: true
          });
          if (newChat?.id) {
            await selectChat(newChat.id);
          }
        } catch (err) {
          console.error('Failed to create/select Word Connector chat', err);
        }
      }
    } else {
      setIsWordConnectorActive(false);
      setChatType('text');
    }
  };

  const handleExcelConnectorToggle = async () => {
    devLog("Toggling Excel Connector");
    const newState = !isExcelConnectorActive;

    if (newState) {
      closeAllToolsAndConnectors();
      setIsExcelConnectorActive(true);
      setChatType('text');

      // Create/select a dedicated chat for the Excel Connector
      if (currentChat) {
        try {
          const newChat = await createNewChat('text', undefined, undefined, {
            skipInitialProcessing: true,
            isExcelConnectorChat: true,
          } as any);
          if (newChat?.id) {
            await selectChat(newChat.id);
          }
        } catch (err) {
          console.error('Failed to create/select Excel Connector chat', err);
        }
      }
    } else {
      setIsExcelConnectorActive(false);
      setChatType('text');
    }
  };

  const handleSpotifyCommand = async (prompt: string) => {
    setIsProcessingSpotify(true);
    try {
      if (!currentChat) {
        await createNewChat('spotify', prompt);
      } else {
        const assistantPlaceholder = {
          id: `msg-assistant-processing-${Date.now()}`,
          chatId: currentChat.id,
          role: 'ASSISTANT' as const,
          content: '[PROCESSING_SPOTIFY]',
          timestamp: new Date().toISOString(),
        };

        setCurrentChat(prevChat => {
          if (!prevChat) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), assistantPlaceholder];
          return { ...prevChat, messages: updatedMessages };
        });

        const payload = {
          prompt,
          chatId: currentChat?.id,
        };

        const response = await apiClient.processSpotifyCommand(payload);

        if (response.requiresConnection) {
          const updateChatWithConnection = (prevChat: any) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg: any) => {
              if (msg.content === '[PROCESSING_SPOTIFY]') {
                return {
                  ...msg,
                  content: `**Spotify Connection Required**

I can help you with Spotify tasks like:
- Searching for songs
- Managing your playlists

But first, you need to connect your Spotify account securely using the button below.`,
                  metadata: JSON.stringify({
                    type: 'spotify_connection_required',
                    showConnectionCard: true
                  })
                };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          };

          setCurrentChat(updateChatWithConnection);
          toast.error('Spotify connection required');
        } else {
          const updateChatWithSpotifyResults = (prevChat: any) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg: any) => {
              if (msg.content === '[PROCESSING_SPOTIFY]') {
                return {
                  ...msg,
                  content: response.generalResponse || "Here are your Spotify results:",
                  metadata: JSON.stringify({
                    type: 'spotify_results',
                    data: response
                  })
                };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          };

          setCurrentChat(updateChatWithSpotifyResults);
          toast.success('Spotify response generated!');
        }
      }
    } catch (error: any) {
      console.error('Spotify error:', error);
      const errorMessage = error.message || 'Spotify request failed. Please try again.';

      // Check for monthly API limit exceeded error
      if (isMonthlyLimitError(errorMessage)) {

        // Show upgrade modal for API limit errors
        setSubscribeOpen(true);
        toast.error('Tu plan necesita una mejora para continuar.');

        const updateChatWithLimitError = (prevChat: any) => {
          if (!prevChat) return prevChat;
          if (currentChat?.id && prevChat.id !== currentChat.id) return prevChat;
          const newMessages = prevChat.messages.map((msg: any) => {
            if (msg.content === '[PROCESSING_SPOTIFY]') {
              return {
                ...msg,
                content: "Tu plan necesita una mejora para continuar usando Spotify.",
                error: "Tu plan necesita una mejora para continuar usando Spotify."
              };
            }
            return msg;
          });
          return { ...prevChat, messages: newMessages };
        };

        if (currentChat) {
          setCurrentChat(updateChatWithLimitError);
        }
        return;
      }

      toast.error(errorMessage);

      const updateChatWithError = (prevChat: any) => {
        if (!prevChat) return prevChat;
        const newMessages = prevChat.messages.map((msg: any) => {
          if (msg.content === '[PROCESSING_SPOTIFY]') {
            return { ...msg, content: "", error: errorMessage };
          }
          return msg;
        });
        return { ...prevChat, messages: newMessages };
      };

      if (currentChat) {
        setCurrentChat(updateChatWithError);
      }
    } finally {
      setIsProcessingSpotify(false);
    }
  }
  const [isVideoGenerationActive, setIsVideoGenerationActive] = React.useState(false);
  const prevVideoGenerationActiveRef = React.useRef(false);
  React.useEffect(() => {
    // Restore after mount only (avoid SSR/session hydration mismatch).
    try {
      if (typeof window === "undefined") return;
      const parsed = JSON.parse(window.sessionStorage.getItem("siragpt.composer.videoMode") || "null");
      if (!parsed?.active) return;
      isVideoGenerationActiveRef.current = true;
      prevVideoGenerationActiveRef.current = true;
      setIsVideoGenerationActive(true);
      setChatType("video");
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => {
    isVideoGenerationActiveRef.current = isVideoGenerationActive;
    try {
      if (typeof window === "undefined") return;
      if (isVideoGenerationActive) {
        window.sessionStorage.setItem(
          "siragpt.composer.videoMode",
          JSON.stringify({ active: true, chatId: currentChatId }),
        );
        prevVideoGenerationActiveRef.current = true;
        return;
      }
      if (prevVideoGenerationActiveRef.current) {
        window.sessionStorage.removeItem("siragpt.composer.videoMode");
        prevVideoGenerationActiveRef.current = false;
      }
    } catch {}
  }, [isVideoGenerationActive, currentChatId]);
  React.useEffect(() => {
    if (!isVideoGenerationActive && chatType !== 'video') return;
    let cancelled = false;
    refreshVideoModels()
      .then((models) => {
        if (cancelled) return;
        if (!models.length) {
          setSelectedVideoModel('');
          return;
        }
        const current = videoCatalogModels.length ? selectedVideoModel : '';
        if (current && models.some((model: any) => model?.name === current)) {
          setSelectedVideoModel(current);
        } else {
          setSelectedVideoModel(String(models[0]?.name ?? ''));
        }
      })
      .catch((error) => {
        console.warn('No se pudo refrescar el catalogo de modelos de video:', error?.message || error);
      });
    return () => { cancelled = true; };
  }, [chatType, isVideoGenerationActive, refreshVideoModels, selectedVideoModel, videoCatalogModels]);
  const [subscribeOpen, setSubscribeOpen] = React.useState(false);
  const [currentUserInfo] = React.useState<any>(null);
  const currentPlan = normalizePlanName(user?.plan);
  const isFreePlan = isFreePlanName(currentPlan);
  const [splitViewContent, setSplitViewContent] = React.useState<any>(null)
  const [documentPreviewUrl, setDocumentPreviewUrl] = React.useState<DocumentPreviewTarget | null>(null);
  const [imageWorkspaceTarget, setImageWorkspaceTarget] = React.useState<WorkspaceImage | null>(null);
  const [imageWorkspaceLaunchOptions, setImageWorkspaceLaunchOptions] = React.useState<{
    initialMode?: "edit" | "erase"
    initialEraseTool?: "box" | "brush"
  } | null>(null);
  const [replyImageTarget, setReplyImageTarget] = React.useState<ComposerImageReplyTarget | null>(null);
  const [targetVideoDurationSeconds, setTargetVideoDurationSeconds] = React.useState<number | null>(null);
  const targetVideoDurationRef = React.useRef<number | null>(null);
  targetVideoDurationRef.current = targetVideoDurationSeconds;
  const [pinnedChatImages, setPinnedChatImages] = React.useState<PinnedChatImage[]>([]);
  const [imageMessageFocus, setImageMessageFocus] = React.useState<{ id: string; request: number } | null>(null);
  // Only parse the conversation's images while the workspace is open: messages
  // change identity on every streamed token flush.
  const workspaceImages = React.useMemo(
    () => imageWorkspaceTarget
      ? imageAssetsFromMessages(currentChat?.messages || [], currentChat?.id)
      : (EMPTY_WORKSPACE_IMAGES as WorkspaceImage[]),
    [imageWorkspaceTarget, currentChat?.messages, currentChat?.id],
  );
  const openImageWorkspace = React.useCallback((asset: WorkspaceImage) => {
    setImageWorkspaceLaunchOptions(null);
    setImageWorkspaceTarget(asset);
  }, []);
  const focusImageMessage = React.useCallback((asset: WorkspaceImage) => {
    setImageWorkspaceTarget(null);
    setImageWorkspaceLaunchOptions(null);
    if (asset.messageId) setImageMessageFocus({ id: asset.messageId, request: Date.now() });
  }, []);
  React.useEffect(() => {
    setImageWorkspaceTarget(null);
    setImageWorkspaceLaunchOptions(null);
    setReplyImageTarget(null);
    setTargetVideoDurationSeconds(null);
    setPinnedChatImages(getPinnedImages(currentChat?.id));
    const params = new URLSearchParams(window.location.search);
    const messageId = params.get('message');
    if (params.get('id') === currentChat?.id && messageId) setImageMessageFocus({ id: messageId, request: Date.now() });
  }, [currentChat?.id, user?.id]);
  React.useEffect(() => {
    const syncPins = () => setPinnedChatImages(getPinnedImages(currentChatIdRef.current));
    window.addEventListener(PINNED_IMAGES_EVENT, syncPins);
    return () => window.removeEventListener(PINNED_IMAGES_EVENT, syncPins);
  }, []);
  const [composerPreviewIndex, setComposerPreviewIndex] = React.useState<number | null>(null);
  const [sidePreviewAttachment, setSidePreviewAttachment] = React.useState<AttachmentLike | null>(null);
  const [sidePreviewSiblings, setSidePreviewSiblings] = React.useState<AttachmentLike[]>([]);
  const clearDocumentPreviews = React.useCallback(() => {
    setDocumentPreviewUrl(null)
    setComposerPreviewIndex(null)
    setSidePreviewAttachment(null)
    setSidePreviewSiblings([])
  }, [])
  React.useEffect(clearDocumentPreviews, [clearDocumentPreviews, workspaceScope])
  const copyAction: CopyAction | undefined = user?.id ? {
    label: tDocument("editTab"),
    open: source => {
      // Leave any fullscreen viewer before opening the editor. Neither
      // the modal nor its pending read may transfer to another chat.
      clearDocumentPreviews()
      setStudio({ scope: workspaceScope, source })
    },
  } : undefined
  const searchActivityPanelOpen = Boolean(activeSearchActivity);
  const autoVideoActivationRef = React.useRef(false);
  // An attached recording is never input for Video or Voz, and a draft about
  // a recording («quiero la transcripción de este video», «resume la clase»
  // after a transcribed batch) is agent-task work: neither may auto-flip.
  const composerHasMediaAttachment = React.useMemo(
    () => uploadedFiles.some((file: any) => isAudioComposerFile(file) || isVideoComposerFile(file)),
    [uploadedFiles],
  );
  const draftIsMediaUnderstanding = React.useMemo(() => {
    const draft = (input || "").trim();
    if (!draft) return false;
    if (uploadedFiles.length > 0) return isMediaUnderstandingTurn(draft, uploadedFiles);
    return resolveMediaFollowupFiles(draft, currentChat?.messages || []).length > 0;
  }, [input, uploadedFiles, currentChat?.messages]);

  React.useEffect(() => {
    if (parseSlashPrefix(input.trim())) return;
    const wantsVideo = shouldAutoActivateVideoGeneration(input)
      && !composerHasMediaAttachment
      && !draftIsMediaUnderstanding;
    const hasOtherActiveTool =
      isWebSearchActive ||
      isImageGenerationActive ||
      isVoiceGenerationActive ||
      isMusicGenerationActive ||
      isComputerUseActive ||
      isGmailActive ||
      isGoogleCalendarActive ||
      isGoogleDriveActive ||
      isSpotifyActive ||
      isWordConnectorActive ||
      isExcelConnectorActive ||
      (chatType !== 'text' && chatType !== 'video');

    if (wantsVideo && !hasOtherActiveTool) {
      if (!isVideoGenerationActive && !autoVideoActivationRef.current) {
        closeAllToolsAndConnectors();
        isVideoGenerationActiveRef.current = true;
        setIsVideoGenerationActive(true);
        setChatType('video');
        autoVideoActivationRef.current = true;
      }

      const requestedDuration = extractRequestedVideoDurationSeconds(input);
      if (requestedDuration) {
        const next = clampVideoDuration(requestedDuration, resolveVideoDurationSpec(selectedVideoModel))
        if (next != null && selectedVideoDuration !== next) {
          setSelectedVideoDuration(next as VideoDuration);
        }
      }
      const requestedAspectRatio = extractRequestedVideoAspectRatio(input);
      if (requestedAspectRatio && selectedVideoAspectRatio !== requestedAspectRatio) {
        setSelectedVideoAspectRatio(requestedAspectRatio as VideoAspectRatio);
      }
      const requestedResolution = extractRequestedVideoResolution(input);
      if (requestedResolution && selectedVideoResolution !== requestedResolution) {
        setSelectedVideoResolution(requestedResolution as VideoResolution);
      }
      const requestedAudio = extractRequestedVideoAudio(input);
      if (requestedAudio !== null && selectedVideoAudio !== requestedAudio) {
        setSelectedVideoAudio(requestedAudio);
      }
      return;
    }
  }, [
    chatType,
    closeAllToolsAndConnectors,
    composerHasMediaAttachment,
    draftIsMediaUnderstanding,
    input,
    isComputerUseActive,
    isExcelConnectorActive,
    isGmailActive,
    isGoogleCalendarActive,
    isGoogleDriveActive,
    isImageGenerationActive,
    isMusicGenerationActive,
    isSpotifyActive,
    isVideoGenerationActive,
    isVoiceGenerationActive,
    isWebSearchActive,
    isWordConnectorActive,
    selectedVideoAspectRatio,
    selectedVideoAudio,
    selectedVideoDuration,
    selectedVideoModel,
    selectedVideoResolution,
    setChatType,
  ]);

  // Auto mode for the other tools (Imágenes / Música / Voz):
  // the text itself says which tool the user wants ("crea una imagen de…",
  // "compón una canción…", "narra este texto…"), so the
  // matching chip switches on with the settings the prompt implies — the
  // user never has to open the "+" menu first. Same contract as the video
  // auto-activation above: never overrides a tool the user already chose,
  // and Nuevo chat / the chip's X are the manual way out. One flip per draft.
  const autoModeActivationRef = React.useRef<{ mode: ComposerAutoMode; input: string } | null>(null);
  React.useEffect(() => {
    const draft = (input || "").trim();
    if (draft.length < 6 || parseSlashPrefix(draft)) return;
    if (shouldAutoActivateVideoGeneration(draft)) return; // owned by the video effect
    if (draftIsMediaUnderstanding) return; // a recording to transcribe/summarize, not a tool to switch on
    const decision = detectComposerAutoMode(draft, { attachments: uploadedFiles as any });
    if (!decision) return;
    const anyToolActive =
      isWebSearchActive ||
      isImageGenerationActive ||
      isVoiceGenerationActive ||
      isMusicGenerationActive ||
      isVideoGenerationActive ||
      isComputerUseActive ||
      isGmailActive ||
      isGoogleCalendarActive ||
      isGoogleDriveActive ||
      isSpotifyActive ||
      isWordConnectorActive ||
      isExcelConnectorActive ||
      chatType !== 'text';
    const alreadyFlipped = autoModeActivationRef.current?.input === draft;

    if (decision.mode === 'image') {
      // Images create & edit automatically from normal chat — extract any
      // prompt-implied settings silently without popping a sticky Imágenes chip.
      const { imageAspectRatio, imageCount, imageQuality } = decision.settings;
      if (imageAspectRatio && IMAGE_ASPECT_RATIO_OPTIONS.some((option) => option.value === imageAspectRatio) && selectedImageAspectRatio !== imageAspectRatio) {
        setSelectedImageAspectRatio(imageAspectRatio as ImageAspectRatio);
      }
      if (imageCount && (IMAGE_COUNT_OPTIONS as readonly number[]).includes(imageCount) && selectedImageCount !== imageCount) {
        setSelectedImageCount(imageCount as ImageGenerationCount);
      }
      if (imageQuality && (IMAGE_QUALITY_OPTIONS as readonly string[]).includes(imageQuality) && selectedImageQuality !== imageQuality) {
        setSelectedImageQuality(imageQuality as ImageQuality);
      }
      return;
    }
    if (anyToolActive || alreadyFlipped) return;
    if (decision.mode === 'music') {
      closeAllToolsAndConnectors();
      setIsMusicGenerationActive(true);
      if (decision.settings.musicDurationSeconds) setSelectedMusicDuration(decision.settings.musicDurationSeconds);
      autoModeActivationRef.current = { mode: 'music', input: draft };
      return;
    }
    if (decision.mode === 'voice') {
      closeAllToolsAndConnectors();
      setIsVoiceGenerationActive(true);
      autoModeActivationRef.current = { mode: 'voice', input: draft };
      return;
    }
  }, [
    chatType,
    closeAllToolsAndConnectors,
    draftIsMediaUnderstanding,
    input,
    isComputerUseActive,
    isExcelConnectorActive,
    isGmailActive,
    isGoogleCalendarActive,
    isGoogleDriveActive,
    isImageGenerationActive,
    isMusicGenerationActive,
    isSpotifyActive,
    isVideoGenerationActive,
    isVoiceGenerationActive,
    isWebSearchActive,
    isWordConnectorActive,
    selectedImageAspectRatio,
    selectedImageCount,
    selectedImageQuality,
    setChatType,
    uploadedFiles,
  ]);

  const saveSearchActivityToLibrary = React.useCallback(async (activity: ResearchDetail, sources?: ResearchResultSource[]) => {
    const selection = sources?.length ? sources : activity.selectedSources
    if (!selection?.length) return
    try {
      const result = await apiClient.saveResearchReferences({
        sources: selection,
        collectionName: "Fuentes guardadas",
        tags: ["chat", "investigación"],
      }) as any
      toast.success(`${result?.references?.length || selection.length} referencias guardadas en Biblioteca`)
    } catch (error: any) {
      toast.error(error?.message || "No se pudieron guardar las referencias")
    }
  }, []);

  const [shareModalOpen, setShareModalOpen] = React.useState(false);
  const [shareUrl, setShareUrl] = React.useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);

  // Global Cmd/Ctrl + ? opens the keyboard shortcuts help modal. We attach
  // at the window level so it works regardless of which child has focus,
  // and skip when the user is mid-IME composition or inside a
  // contenteditable that should claim the slash key.
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const isAccel = e.metaKey || e.ctrlKey;
      if (!isAccel) return;
      // Cmd/Ctrl + / belongs to the global KeyboardShortcutsProvider (theme
      // toggle). The chat help uses Cmd/Ctrl + ? (Shift + /) so the two never
      // fire together.
      if (e.key !== "?" && !(e.key === "/" && e.shiftKey)) return;
      // Avoid stealing the chord while typing inside a textarea where the
      // user might want a literal "/" — but only if no modifier is held.
      // (Here both modifiers are required, so we always toggle.)
      e.preventDefault();
      setShortcutsOpen((v) => !v);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Helper function to check if error is related to monthly API limit
  const isMonthlyLimitError = React.useCallback((errorMessage: string) => {
    const lowerMessage = errorMessage.toLowerCase();
    return lowerMessage.includes('monthly api limit exceeded') ||
      lowerMessage.includes('monthly limit exceeded') ||
      lowerMessage.includes('monthly video generation limit exceeded') ||
      lowerMessage.includes('free monthly queries exhausted') ||
      lowerMessage.includes('free daily queries exhausted') ||
      lowerMessage.includes('upgrade required') ||
      lowerMessage.includes('upgrade_required') ||
      lowerMessage.includes('sube de plan') ||
      (lowerMessage.includes('monthly') && lowerMessage.includes('limit')) ||
      (lowerMessage.includes('daily') && lowerMessage.includes('limit'));
  }, []);


  // Search sources state - all enabled by default

  const chatViewportRef = React.useRef<HTMLDivElement>(null);
  const chatHeaderRef = React.useRef<HTMLDivElement>(null);
  const chatComposerDockRef = React.useRef<HTMLDivElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const [composerExpanded, setComposerExpanded] = React.useState(false)
  const expandComposer = React.useCallback(() => {
    setComposerExpanded((open) => {
      const next = !open
      try {
        window.sessionStorage.setItem("siragpt.composer.expanded", next ? "1" : "0")
      } catch {
        /* quota / private mode */
      }
      return next
    })
  }, [])
  React.useEffect(() => {
    try {
      if (window.sessionStorage.getItem("siragpt.composer.expanded") === "1") {
        setComposerExpanded(true)
      }
    } catch {
      /* private mode */
    }
  }, [])
  const [composerTextOverflows, setComposerTextOverflows] = React.useState(false)
  const composerShowExpand = composerExpanded || composerTextOverflows
  const chatLayoutVarsRef = React.useRef<Record<string, number>>({});
  const composerResizeFrameRef = React.useRef<number | null>(null);
  const textareaLayoutRef = React.useRef<{ height: number; overflowY: string }>({ height: 0, overflowY: "" });

  // Slash-command menu state. Tracks whether the menu is open and what filter
  // string the user has typed after the leading "/". The menu auto-opens
  // whenever the input starts with "/" and stays open while the user is still
  // typing the command name.
  const [slashMenuOpen, setSlashMenuOpen] = React.useState(false);
  const [slashMenuFilter, setSlashMenuFilter] = React.useState("");
  const [mentionMenuOpen, setMentionMenuOpen] = React.useState(false);
  const [mentionTrigger, setMentionTrigger] = React.useState<MentionTrigger | null>(null);
  const [mentionSearchQuery, setMentionSearchQuery] = React.useState("");
  const mentionSearchQueryRef = React.useRef("");
  mentionSearchQueryRef.current = mentionSearchQuery;
  const [mentionHealthById, setMentionHealthById] = React.useState<Record<string, string>>({});
  const [mentionRegistryIds, setMentionRegistryIds] = React.useState<readonly string[]>(REGISTRY_APP_IDS);
  const [selectedMentionIds, setSelectedMentionIds] = React.useState<string[]>([]);

  // Persistent app pins — the composer rail to the right of "+" renders
  // these logo-only chips. Per-conversation: server pins for real chats,
  // localStorage draft pins before the first message.
  const appPins = useAppPins(currentChat?.id)
  const pinnedAppChips = React.useMemo<PinnedChipView[]>(() => {
    const health = mentionHealthById
    const pickerApps = buildPickerApps(health, undefined, mentionRegistryIds)
    const byId = new Map(pickerApps.map((entry) => [entry.id, entry]))
    const chips: PinnedChipView[] = []
    for (const appId of appPins.pinnedAppIds) {
      const app = byId.get(appId)
      if (!app) continue
      chips.push({
        appId,
        name: app.name,
        logoUrl: app.logo || undefined,
        logoSources: app.logoSources || undefined,
        brandColor: undefined,
        availability: app.status === "unavailable" ? "unavailable" : "available",
        connectionStatus: health[appId] || null,
      })
    }
    return chips
  }, [appPins.pinnedAppIds, mentionHealthById, mentionRegistryIds])

  React.useEffect(() => {
    inputRef.current = input;
  }, [input]);

  // Typing «/nombre-de-skill » (claude.ai) turns the skill into a composer
  // chip and keeps the rest of the text. Slash commands (/goal…) keep
  // priority; unknown names are left as typed.
  React.useEffect(() => {
    const match = /^\/([a-z0-9][a-z0-9_-]{0,63})\s([\s\S]*)$/.exec(input);
    if (!match) return;
    if (parseSlashPrefix(`/${match[1]}`)) return;
    const skill = skillCatalog.find((s) => s.name === match[1]);
    if (!skill) return;
    selectSkill(skill);
    setInput(match[2]);
    chatDraft.save(match[2]);
  }, [input, skillCatalog, selectSkill, chatDraft]);

  // Sync the slash menu's open state + filter with the live input value so
  // that pasting "/goal" or deleting the leading "/" toggles the menu
  // immediately (not only via handleTextareaChange, which can miss
  // programmatic setInput updates).
  React.useEffect(() => {
    const filter = detectSlashFilter(input);
    if (filter === null) {
      setSlashMenuOpen(false);
    } else {
      setSlashMenuOpen(true);
      setSlashMenuFilter(filter);
      // «/» lists the user's skills (claude.ai): fetch them on first use.
      ensureSkillsLoadedRef.current();
    }
    const caret = textareaRef.current?.selectionStart;
    const mention = detectAtMention(input, caret);
    if (mention && filter === null) {
      setMentionMenuOpen(true);
      setMentionTrigger(mention);
      if (mentionSearchQueryRef.current) setMentionSearchQuery("");
    } else if (!mention) {
      setMentionMenuOpen(false);
      setMentionTrigger(null);
    }
  }, [input]);

  React.useEffect(() => {
    if (!user) return
    let cancelled = false
    const token = typeof window !== "undefined" ? window.localStorage.getItem("auth-token") : null
    const headers = {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }
    const api = getNormalizedApiBaseUrl()
    Promise.all([
      authenticatedFetch(`${api}/apps`, {
        credentials: "include",
        headers,
        signal: AbortSignal.timeout(15_000),
      }).then(async (res) => (res.ok ? res.json().catch(() => ({})) : {})),
      authenticatedFetch(`${api}/apps/connections`, {
        credentials: "include",
        headers,
        signal: AbortSignal.timeout(15_000),
      }).then(async (res) => (res.ok ? res.json().catch(() => ({})) : {})),
    ])
      .then(([appsBody, connectionsBody]) => {
        if (cancelled) return
        const manifests = Array.isArray((appsBody as { apps?: unknown }).apps)
          ? (appsBody as { apps: Array<{ id?: string }> }).apps
          : []
        const registry = manifests
          .map((app) => String(app?.id || "").trim())
          .filter(Boolean)
        if (registry.length) setMentionRegistryIds(registry)
        const allowed = new Set(registry.length ? registry : REGISTRY_APP_IDS)
        const next: Record<string, string> = {}
        const list = Array.isArray((connectionsBody as { connections?: unknown }).connections)
          ? (connectionsBody as { connections: Array<{ app?: string; status?: string }> }).connections
          : []
        for (const row of list) {
          const appId = String(row?.app || "").trim()
          const status = String(row?.status || "").trim()
          if (appId && status && allowed.has(appId)) next[appId] = status
        }
        setMentionHealthById(next)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [user]);

  const mentionPickerApps = React.useMemo(() => {
    const query = mentionSearchQuery.trim() || mentionTrigger?.query || ""
    const grouped = groupPickerApps(filterPickerApps(
      buildPickerApps(mentionHealthById, undefined, mentionRegistryIds),
      query,
    ))
    return grouped.flat.slice(0, 40)
  }, [mentionHealthById, mentionRegistryIds, mentionTrigger, mentionSearchQuery]);

  const startAppConnect = React.useCallback(async (app: MentionPickerApp) => {
    const plan = resolveConnectPlan({ id: app.id, name: app.name, domain: app.domain })
    if (plan.kind !== "oauth") {
      toast.message(MENTION_COPY.unavailableDetail(app.name))
      return { status: "unavailable" as const, markConnected: false, message: MENTION_COPY.unavailableDetail(app.name) }
    }
    const token = typeof window !== "undefined" ? window.localStorage.getItem("auth-token") : null
    const result = await connectGptStoreApp(
      { id: app.id, name: app.name, domain: app.domain },
      {
        isAuthenticated: Boolean(user || token),
        loginNext: typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search || ""}` || "/agentes"
          : "/agentes",
        requireLogin: (next) => {
          if (typeof window !== "undefined") {
            window.location.href = `/auth/login?next=${encodeURIComponent(next || "/agentes")}`
          }
        },
        fetchJson: async (requestPath) => {
          const res = await authenticatedFetch(`${getNormalizedApiBaseUrl()}${requestPath}`, {
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            signal: AbortSignal.timeout(20_000),
          })
          const body = await res.json().catch(() => ({})) as Record<string, unknown>
          return { ok: res.ok, status: res.status, body }
        },
        ensureComputer: async () => ({ conversationBound: false }),
        navigateComputer: async () => undefined,
        createConversation: async () => ({ id: "" }),
        openComputerOverlay: () => undefined,
      },
    )
    if (result.redirectUrl) {
      toast.message(result.message)
      window.location.href = result.redirectUrl
      return result
    }
    if (result.status === "computer_opened") {
      toast.message(MENTION_COPY.unavailableDetail(app.name))
      return result
    }
    if (result.status !== "oauth_started") {
      toast.error(result.message)
    }
    return result
  }, [user])

  const handleAppsMentionPick = React.useCallback(async (app: MentionPickerApp) => {
    setMentionMenuOpen(false)
    if (app.status === "connected") {
      // Pin it (spec §4.3): connected + unpinned → pin + close panel +
      // clear the @query token. The pin persists across turns and every
      // subsequent message carries pinnedAppIds, so no inline @mention
      // text is needed.
      let nextInput = input
      if (mentionTrigger) {
        nextInput = `${input.slice(0, mentionTrigger.start)}${input.slice(mentionTrigger.start + 1 + mentionTrigger.query.length)}`
          .replace(/\s+$/, "")
      }
      if (nextInput !== input) {
        setInput(nextInput)
        chatDraft.save(nextInput)
      }
      setMentionTrigger(null)
      const ok = await appPins.pinApp(app.id)
      if (!ok) toast.error("Puedes fijar hasta 4 apps. Quita una para agregar otra.")
      window.setTimeout(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        const caret = nextInput.length
        try { el.setSelectionRange(caret, caret) } catch { /* old Safari */ }
      }, 0)
      return
    }
    if (app.status === "connect") {
      await startAppConnect(app)
      return
    }
    toast.message(MENTION_COPY.unavailableDetail(app.name))
  }, [appPins, chatDraft, input, mentionTrigger, startAppConnect]);

  const detectedLinks = React.useMemo(() => extractDetectedLinks(input), [input]);
  const hasDetectedLinks = detectedLinks.length > 0;

  const syncComposerHighlightScroll = React.useCallback((textarea: HTMLTextAreaElement | null = textareaRef.current) => {
    const overlay = composerHighlightOverlayRef.current;
    if (!overlay || !textarea) return;
    overlay.scrollTop = textarea.scrollTop;
    overlay.scrollLeft = textarea.scrollLeft;
  }, []);

  const handleComposerTextareaScroll = React.useCallback((event: React.UIEvent<HTMLTextAreaElement>) => {
    syncComposerHighlightScroll(event.currentTarget);
  }, [syncComposerHighlightScroll]);

  React.useEffect(() => {
    syncComposerHighlightScroll();
  }, [input, hasDetectedLinks, syncComposerHighlightScroll]);

  const syncChatLayoutVars = React.useCallback(() => {
    const root = chatViewportRef.current;
    if (!root) return;

    const setPx = (name: string, value: number) => {
      const roundedValue = Math.max(0, Math.ceil(value));
      if (chatLayoutVarsRef.current[name] === roundedValue) return;
      chatLayoutVarsRef.current[name] = roundedValue;
      root.style.setProperty(name, `${roundedValue}px`);
    };

    setPx("--chat-header-height", chatHeaderRef.current?.getBoundingClientRect().height || 64);
    setPx("--chat-composer-height", chatComposerDockRef.current?.getBoundingClientRect().height || 96);
    setPx("--chat-textarea-max-height", textareaRef.current?.clientHeight || 36);
  }, []);

  const setComposerInputFocused = React.useCallback((focused: boolean) => {
    const root = chatViewportRef.current;
    if (!root) return;
    root.dataset.chatInputFocused = focused ? "true" : "false";
  }, []);

  const applyComposerTextareaMetrics = React.useCallback((
    textarea: HTMLTextAreaElement,
    scrollHeight: number,
    maxHeight: number,
    currentlyStacked = false,
  ) => {
    const measured = measureComposerTextarea({
      scrollHeight,
      minHeight: composerExpanded ? COMPOSER_TEXTAREA_EXPANDED_MIN_PX : COMPOSER_TEXTAREA_MIN_PX,
      maxHeight,
      hasExplicitNewline: textarea.value.includes("\n"),
      charCount: textarea.value.length,
      currentlyStacked: currentlyStacked || composerExpanded,
    });
    const shell = textarea.closest(".composer-textarea-shell") as HTMLElement | null;
    const surface = textarea.closest("[data-testid='chat-composer-surface']") as HTMLElement | null;

    textarea.style.height = `${measured.height}px`;
    textarea.style.setProperty("overflow-y", measured.overflowY, "important");
    if (shell) {
      shell.style.height = `${measured.height}px`;
    }
    if (surface) {
      const stackedValue = (composerExpanded || measured.stacked) ? "true" : "false";
      if (surface.dataset.composerStacked !== stackedValue) {
        surface.dataset.composerStacked = stackedValue;
      }
    }
    return composerExpanded ? { ...measured, stacked: true } : measured;
  }, [composerExpanded]);

  const resizeComposerTextarea = React.useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    // Grow with content (Claude/ChatGPT control-bar rhythm) up to the CSS
    // max-height, then scroll internally so the surface stays professional.
    // When the prompt wraps, pin the model picker to the footer so the
    // capsule captures the full draft instead of clipping it beside the chip.
    const computedMax = Number.parseFloat(
      window.getComputedStyle(textarea).maxHeight || "0",
    );
    const maxHeight = Number.isFinite(computedMax) && computedMax > 0
      ? computedMax
      : 200;

    const surface = textarea.closest("[data-testid='chat-composer-surface']") as HTMLElement | null;
    const currentlyStacked = surface?.dataset.composerStacked === "true";
    // Collapsing to 0px resets the internal scroll; remember where the user was
    // so editing an earlier line of a long draft doesn't jump to the end.
    const prevScrollTop = textarea.scrollTop;
    const caretAtEnd = (textarea.selectionEnd ?? textarea.value.length) >= textarea.value.length;
    textarea.style.height = "0px";
    let contentScrollHeight = textarea.scrollHeight;
    let measured = applyComposerTextareaMetrics(
      textarea,
      contentScrollHeight,
      maxHeight,
      currentlyStacked,
    );

    // Switching to the stacked grid changes the textarea width, so remasure
    // height after the footer layout is applied. Keep the stacked decision
    // from the first pass so a wider line cannot collapse the toolbar.
    if (measured.stacked) {
      textarea.style.height = "0px";
      contentScrollHeight = textarea.scrollHeight;
      const restacked = applyComposerTextareaMetrics(
        textarea,
        contentScrollHeight,
        maxHeight,
        true,
      );
      measured = { ...restacked, stacked: true };
      if (surface) surface.dataset.composerStacked = "true";
    }

    const previousLayout = textareaLayoutRef.current;
    const heightChanged = previousLayout.height !== measured.height;
    const overflowChanged = previousLayout.overflowY !== measured.overflowY;
    if (heightChanged || overflowChanged) {
      textareaLayoutRef.current = { height: measured.height, overflowY: measured.overflowY };
    }
    if (measured.overflowY === "auto") {
      textarea.scrollTop = caretAtEnd && document.activeElement === textarea
        ? textarea.scrollHeight
        : prevScrollTop;
    }

    const nextOverflow = shouldShowComposerExpandControl({
      scrollHeight: contentScrollHeight,
      clientHeight: textarea.clientHeight,
      minHeight: COMPOSER_TEXTAREA_MIN_PX,
      value: textarea.value,
    });
    setComposerTextOverflows((prev) => (prev === nextOverflow ? prev : nextOverflow));

    syncChatLayoutVars();
  }, [applyComposerTextareaMetrics, syncChatLayoutVars]);

  const scheduleComposerTextareaResize = React.useCallback(() => {
    if (composerResizeFrameRef.current !== null) return;
    composerResizeFrameRef.current = window.requestAnimationFrame(() => {
      composerResizeFrameRef.current = null;
      resizeComposerTextarea();
    });
  }, [resizeComposerTextarea]);

  React.useEffect(() => {
    return () => {
      if (composerResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(composerResizeFrameRef.current);
        composerResizeFrameRef.current = null;
      }
    };
  }, []);

  React.useEffect(() => {
    scheduleComposerTextareaResize();
  }, [composerExpanded, scheduleComposerTextareaResize]);

  // Handle textarea input change with smooth scrolling
  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setInput(value);
    // Persist the in-progress draft per chat (debounced inside the hook).
    chatDraft.save(value);
  };

  // Insert text at the textarea caret (replacing any selection), keeping
  // the draft, internal scroll position and caret position consistent.
  // Used by the universal paste router for orchestrated (non-native)
  // insertions: markdown from rich HTML, link URLs, multi-item pastes.
  const insertTextAtCaret = React.useCallback((snippet: string) => {
    if (!snippet) return;
    const ta = textareaRef.current;
    if (!ta) {
      setInput(prev => (prev ? `${prev}\n\n${snippet}` : snippet));
      return;
    }
    const prevValue = ta.value;
    const start = ta.selectionStart ?? prevValue.length;
    const end = ta.selectionEnd ?? start;
    const next = prevValue.slice(0, start) + snippet + prevValue.slice(end);
    setInput(next);
    chatDraft.save(next);
    window.requestAnimationFrame(() => {
      resizeComposerTextarea();
      const caret = start + snippet.length;
      try { ta.setSelectionRange(caret, caret); } catch { /* old Safari */ }
      ta.focus();
    });
  }, [chatDraft, resizeComposerTextarea]);

  const handleTextareaFocus = React.useCallback(() => {
    setComposerInputFocused(true);
    resizeComposerTextarea();
    window.requestAnimationFrame(() => {
      syncChatLayoutVars();
      scrollToBottom();
    });
    window.setTimeout(() => {
      syncChatLayoutVars();
      scrollToBottom();
    }, 120);
  }, [resizeComposerTextarea, scrollToBottom, setComposerInputFocused, syncChatLayoutVars]);

  const handleTextareaBlur = React.useCallback(() => {
    window.setTimeout(() => {
      if (document.activeElement === textareaRef.current) return;
      setComposerInputFocused(false);
      syncChatLayoutVars();
    }, 120);
  }, [setComposerInputFocused, syncChatLayoutVars]);

  React.useEffect(() => {
    scheduleComposerTextareaResize();
  }, [input, scheduleComposerTextareaResize]);



  React.useEffect(() => {
    function handleOpenUpgrade(e: any) {
      setSubscribeOpen(true);
    }

    // Global error handler for API limit exceeded errors
    function handleApiLimitError(e: Event) {
      const customEvent = e as CustomEvent;
      const errorMessage = customEvent.detail?.message || customEvent.detail?.error || '';
      if (isMonthlyLimitError(errorMessage)) {
        setSubscribeOpen(true);
        toast.error('Tu plan necesita una mejora para continuar.');
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('open-upgrade-modal', handleOpenUpgrade);
      window.addEventListener('api-limit-error', handleApiLimitError);
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('open-upgrade-modal', handleOpenUpgrade);
        window.removeEventListener('api-limit-error', handleApiLimitError);
      }
    };
  }, [setSubscribeOpen, isMonthlyLimitError]);

  const handleToggleSplitView = React.useCallback((content: any) => {
    setDocumentPreviewUrl(null)
    setComposerPreviewIndex(null)
    setSidePreviewAttachment(null)
    setSidePreviewSiblings([])
    setSplitViewContent(content)
  }, [])

  const handleDocumentPreview = React.useCallback((url: DocumentPreviewTarget) => {
    setSplitViewContent(null)
    closeSources()
    setComposerPreviewIndex(null)
    setSidePreviewAttachment(null)
    setSidePreviewSiblings([])
    setSplitRatio((current) => {
      const balanced = current < 40 || current > 62 ? 48 : current
      try { localStorage.setItem(SPLIT_STORAGE_KEY, String(balanced)); } catch { /* ignore */ }
      return balanced
    })
    setDocumentPreviewUrl(url);
  }, [closeSources]);

  const handleAttachmentPreview = React.useCallback((attachment: AttachmentLike, siblings: AttachmentLike[] = [], index = 0) => {
    setSplitViewContent(null);
    setDocumentPreviewUrl(null);
    closeSources();
    setComposerPreviewIndex(null);
    setActiveSearchActivityId(null);
    setSplitRatio((current) => {
      const balanced = current < 40 || current > 62 ? 48 : current;
      try { localStorage.setItem(SPLIT_STORAGE_KEY, String(balanced)); } catch { /* ignore */ }
      return balanced;
    });
    const normalizedSiblings = siblings.length > 0 ? siblings : [attachment];
    setSidePreviewSiblings(normalizedSiblings);
    setSidePreviewAttachment(normalizedSiblings[index] || attachment);
  }, [setActiveSearchActivityId, closeSources]);

  // Open the integrated "Fuentes" pane for a message. Mirrors
  // handleDocumentPreview: clears the other right-pane tenants (so the pane
  // isn't suppressed by a stale viewer), rebalances the split, and stores the
  // message's sources. The reverse direction (closing Fuentes when another
  // pane opens) is enforced by the mutual-exclusion effect below.
  const handleOpenSources = React.useCallback((payload: { messageId?: string }) => {
    if (sourcesSwitch.current.blocked) { toast.info(tSourceBrowser("finishBrowserTask")); return }
    if (!showSources(payload?.messageId)) return;
    sourcesSwitch.current.pause?.()
    setComputerTarget(null)
    setReaderVisit(false)
    setComputerSource(false)
    setComputerBrowserMode(false)
    setComputerNavigateUrl("")
    setSplitViewContent(null);
    setDocumentPreviewUrl(null);
    setComposerPreviewIndex(null);
    setSidePreviewAttachment(null);
    setSidePreviewSiblings([]);
    setActiveSearchActivityId(null);
    setIsWordConnectorActive(false);
    setIsExcelConnectorActive(false);
    try { closeArtifactPanel(); } catch { /* ignore */ }
    setShowAudioPanel(false);
    setSplitRatio((current) => {
      const balanced = current < 40 || current > 62 ? 48 : current;
      try { localStorage.setItem(SPLIT_STORAGE_KEY, String(balanced)); } catch { /* ignore */ }
      return balanced;
    });
  }, [setActiveSearchActivityId, closeArtifactPanel, setShowAudioPanel, showSources, tSourceBrowser]);

  // ── Bifurcar conversación ───────────────────────────────────────────────
  // Forks the current chat into a brand-new conversation containing a copy of
  // every message up to AND including the one the user branched from. The
  // original chat is left untouched, so the user can explore an alternate
  // direction without losing context — git-style branching applied to a
  // conversation tree. Powered by the existing createChat + addMessage
  // endpoints; no new backend needed. Reads live state from refs so the
  // callback stays identity-stable (the memoized MessageComponent ignores
  // callback prop changes).
  const branchMessage = React.useCallback(async (messageId: string) => {
    const chat = currentChatRef.current;
    const msgs: any[] = chat?.messages || [];
    const idx = msgs.findIndex((m) => m?.id === messageId);
    if (idx < 0) {
      toast.error("No se pudo bifurcar: mensaje no encontrado");
      return;
    }
    const slice = msgs.slice(0, idx + 1).filter((m) => m && (m.content || m.files));
    if (slice.length === 0) {
      toast.error("No hay contenido para bifurcar");
      return;
    }

    const baseTitle = (chat?.title || "Conversación").slice(0, 40);
    const toastId = toast.loading("Bifurcando conversación…");
    try {
      const created = await apiClient.createChat({
        title: `${baseTitle} (rama)`,
        model: chat?.model || selectedModelRef.current,
      });
      const newChat = created?.chat || created;
      const newChatId = newChat?.id;
      if (!newChatId) throw new Error("createChat no devolvió id");

      for (const m of slice) {
        let files: string[] | undefined;
        try {
          if (Array.isArray(m.files)) files = m.files;
          else if (typeof m.files === "string" && m.files.trim().startsWith("[")) files = JSON.parse(m.files);
        } catch { /* non-fatal: forks can drop unparseable file refs */ }
        await apiClient.addMessage(newChatId, {
          role: String(m.role || "USER").toUpperCase(),
          content: typeof m.content === "string" ? m.content : String(m.content ?? ""),
          files,
          metadata: serializeBranchedMessageMetadata(m.metadata),
        });
      }

      await selectChat(newChatId);
      toast.success("Conversación bifurcada", {
        id: toastId,
        description: `${slice.length} mensaje${slice.length === 1 ? "" : "s"} copiado${slice.length === 1 ? "" : "s"} a la nueva rama`,
      });
    } catch (err: any) {
      console.error("[branch] failed:", err);
      toast.error("No se pudo bifurcar la conversación", {
        id: toastId,
        description: err?.message || "Inténtalo de nuevo",
      });
    }
  }, [selectChat]);

  // Complete chat share functionality
  const handleCompleteShare = async () => {
    if (!currentChat?.id) {
      toast.error("No hay conversación para compartir");
      return;
    }

    try {
      const response = await apiClient.handleShare(currentChat.id);
      const baseUrl = process.env.NEXT_PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`;
      const url = `${baseUrl}/share/${response.shareableLink}`;
      const r = await copyTextSafe(url);
      toast.success(r.ok
        ? "Enlace para compartir copiado"
        : "Enlace para compartir creado (no se pudo copiar automáticamente)");
      setShareUrl(url);
      setShareModalOpen(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "intenta nuevamente";
      toast.error(`No se pudo crear el enlace de la conversación: ${message}`);
    }
  };

  const normalizeDictationText = React.useCallback((value: string) => {
    return value.replace(/\s+/g, " ").trim();
  }, []);

  const buildDictationDraft = React.useCallback((interimTranscript = "") => {
    return [
      dictationBaseRef.current,
      dictationFinalRef.current,
      interimTranscript,
    ].map(normalizeDictationText).filter(Boolean).join(" ");
  }, [normalizeDictationText]);

  const appendDictationText = React.useCallback((text: string) => {
    const normalizedText = normalizeDictationText(text);
    if (!normalizedText) return;

    setInput(prev => {
      const nextInput = normalizeDictationText(`${prev} ${normalizedText}`);
      inputRef.current = nextInput;
      return nextInput;
    });
  }, [normalizeDictationText]);

  const resetDictationTranscript = React.useCallback(() => {
    dictationBaseRef.current = "";
    dictationFinalRef.current = "";
    dictationInterimRef.current = "";
  }, []);

  const showMicrophonePermissionError = React.useCallback((error?: any) => {
    const errorName = String(error?.name || error?.message || "");
    const isDenied = /denied|notallowed|not-allowed|permission/i.test(errorName);
    toast.error(
      isDenied
        ? "El micrófono está bloqueado. Actívalo en los permisos del navegador y vuelve a intentarlo."
        : "No se pudo acceder al micrófono. Revisa que esté conectado y permitido.",
    );
  }, []);

  const transcribeRecordedDictation = React.useCallback(async (audioBlob: Blob) => {
    if (!audioBlob.size) {
      setIsRecording(false);
      return;
    }

    setIsRecording(false);
    setIsDictationTranscribing(true);

    try {
      const audioFile = new globalThis.File([audioBlob], "dictation.webm", {
        type: audioBlob.type || "audio/webm",
      });
      const response: any = await apiClient.speechToText(audioFile, "scribe_v1");

      if (response?.fallback) {
        toast.error("La transcripción del backend no está disponible con la configuración actual.");
        return;
      }

      if (response?.text) {
        appendDictationText(response.text);
        toast.success("Dictado insertado en el chat.");
      } else {
        toast.error("No se detectó texto en el audio grabado.");
      }
    } catch (error: any) {
      console.error("Dictation transcription error:", error);
      toast.error(error?.message || "No se pudo transcribir el dictado.");
    } finally {
      setIsDictationTranscribing(false);
      dictationModeRef.current = "idle";
      dictationMediaRecorderRef.current = null;
      dictationAudioChunksRef.current = [];
    }
  }, [appendDictationText]);

  const startRecorderDictation = React.useCallback(async () => {
    if (!window.MediaRecorder) {
      toast.error("Este navegador no soporta grabación de audio para dictado.");
      setIsRecording(false);
      dictationModeRef.current = "idle";
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const supportedMimeType = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
      ].find(type => MediaRecorder.isTypeSupported(type));
      const mediaRecorder = supportedMimeType
        ? new MediaRecorder(stream, { mimeType: supportedMimeType })
        : new MediaRecorder(stream);

      dictationAudioChunksRef.current = [];
      dictationMediaRecorderRef.current = mediaRecorder;
      dictationModeRef.current = "recorder";
      dictationShouldTranscribeRecordingRef.current = true;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          dictationAudioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const audioBlob = new Blob(dictationAudioChunksRef.current, {
          type: mediaRecorder.mimeType || "audio/webm",
        });
        stream.getTracks().forEach(track => track.stop());
        if (!dictationShouldTranscribeRecordingRef.current) {
          setIsRecording(false);
          dictationModeRef.current = "idle";
          dictationAudioChunksRef.current = [];
          return;
        }
        void transcribeRecordedDictation(audioBlob);
      };

      mediaRecorder.start();
      setIsRecording(true);
      toast.info("Dictado activado. Habla y pulsa detener para insertar el texto.");
    } catch (error) {
      console.error("Recorder dictation start error:", error);
      dictationModeRef.current = "idle";
      setIsRecording(false);
      showMicrophonePermissionError(error);
    }
  }, [showMicrophonePermissionError, transcribeRecordedDictation]);

  React.useEffect(() => {
    const SpeechRecognition = getSpeechRecognitionCtor(window as any);

    if (SpeechRecognition) {
      setIsSpeechSupported(true);
      const recognition = new (SpeechRecognition as any)();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = resolveDictationLanguage({
        languages: navigator.languages,
        language: navigator.language,
        documentLang: document.documentElement.lang,
      });

      recognition.onresult = (event: SpeechRecognitionEvent) => {
        let finalTranscript = '';
        let interimTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const transcript = event.results[i][0].transcript || "";
          if (event.results[i].isFinal) {
            finalTranscript += ` ${transcript}`;
          } else {
            interimTranscript += ` ${transcript}`;
          }
        }

        if (finalTranscript) {
          dictationFinalRef.current = normalizeDictationText(`${dictationFinalRef.current} ${finalTranscript}`);
        }
        dictationInterimRef.current = normalizeDictationText(interimTranscript);
        setInput(buildDictationDraft(dictationInterimRef.current));
      };

      recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
        console.error("Speech recognition error:", event.error);
        if (isIgnorableSpeechError(event.error)) {
          return;
        }

        if (
          (isSpeechPermissionError(event.error) || event.error === "network")
          && !dictationNativeFallbackStartedRef.current
        ) {
          dictationNativeFallbackStartedRef.current = true;
          dictationWantListeningRef.current = false;
          toast.info("El dictado nativo no se activó. Usaré grabación y transcripción al detener.");
          void startRecorderDictation();
          return;
        }

        if (isSpeechPermissionError(event.error)) {
          toast.error("El micrófono está bloqueado. Actívalo en los permisos del navegador y vuelve a intentarlo.");
        } else {
          toast.error("No se pudo iniciar el dictado. Inténtalo de nuevo.");
        }
        dictationWantListeningRef.current = false;
        dictationModeRef.current = "idle";
        setIsRecording(false);
      };

      recognition.onend = () => {
        if (dictationModeRef.current === "recorder") return;

        if (shouldRestartNativeDictation(dictationModeRef.current, dictationWantListeningRef.current)) {
          try {
            recognition.start();
            return;
          } catch (error: any) {
            if (error?.name === "InvalidStateError") return;
          }
        }

        const committedDraft = buildDictationDraft(dictationInterimRef.current);
        if (committedDraft) {
          setInput(committedDraft);
          inputRef.current = committedDraft;
        }
        resetDictationTranscript();
        dictationWantListeningRef.current = false;
        dictationModeRef.current = "idle";
        setIsRecording(false);
      };

      recognitionRef.current = recognition;
    }

    return () => {
      dictationWantListeningRef.current = false;
      if (recognitionRef.current) {
        recognitionRef.current.stop();
      }
      if (dictationMediaRecorderRef.current?.state === "recording") {
        dictationShouldTranscribeRecordingRef.current = false;
        dictationMediaRecorderRef.current.stop();
      }
    };
  }, [buildDictationDraft, normalizeDictationText, resetDictationTranscript, startRecorderDictation]);

  const handleMicClick = () => {
    const recognition = recognitionRef.current;

    if (isDictationTranscribing) return;

    if (isRecording) {
      dictationWantListeningRef.current = false;
      if (dictationModeRef.current === "recorder") {
        dictationShouldTranscribeRecordingRef.current = true;
        dictationMediaRecorderRef.current?.stop();
      } else {
        recognition?.stop();
      }
      return;
    }

    dictationBaseRef.current = inputRef.current;
    dictationFinalRef.current = "";
    dictationInterimRef.current = "";
    dictationNativeFallbackStartedRef.current = false;

    if (!recognition) {
      void startRecorderDictation();
      return;
    }

    try {
      dictationModeRef.current = "native";
      dictationWantListeningRef.current = true;
      recognition.start();
      setIsRecording(true);
    } catch (error: any) {
      if (error?.name === "InvalidStateError") {
        dictationWantListeningRef.current = true;
        setIsRecording(true);
        return;
      }

      console.error("Speech recognition start error:", error);
      dictationWantListeningRef.current = false;
      toast.info("El dictado nativo no inició. Usaré grabación y transcripción al detener.");
      void startRecorderDictation();
    }
  };

  // Composer model selector (Claude-style), rendered inline in the right action
  // cluster next to the mic.
  const renderComposerModelControls = () => {
    if (isMediaToolActive) return null
    return (
      <div className="composer-model-inline flex min-w-0 max-w-[min(52vw,15rem)] shrink items-center justify-end">
        <NavbarModelSelector
          selectedModel={selectedModel}
          setSelectedModel={setSelectedModel}
          availableModels={availableModels}
          setSelectedProvider={setSelectedProivder}
          chatTypes={chatType}
          currentChat={currentChat}
          setCurrentChat={setCurrentChat}
          selectedEffort={selectedEffort}
          setSelectedEffort={setSelectedEffort}
        />
      </div>
    )
  }

  // No `title` on the button: the Radix tooltip below is the hover affordance
  // and carries richer copy (it warns when the browser has no speech support).
  // A native title would race it and win with weaker, contradictory text.
  const renderDictationButton = () => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={handleMicClick}
          disabled={isDictationTranscribing}
          aria-label={isDictationTranscribing ? "Transcribiendo dictado" : isRecording ? "Detener dictado" : "Dictar al chat"}
          aria-pressed={isRecording}
          className={cn(
            "composer-dictation-button relative h-9 w-9 rounded-full p-0 transition-all duration-fast ease-smooth active:scale-[0.96]",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            isRecording
              ? "bg-red-500/10 text-red-500 hover:bg-red-500/15 hover:text-red-600 dark:text-red-400 dark:hover:text-red-300"
              : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
          )}
        >
          {/* Active-state halo — two concentric pulses around the icon
              so the user has unambiguous feedback that the mic is hot.
              The outer ring uses Tailwind `animate-ping` (decays to
              transparent) and the inner ring is a static red border so
              the resting affordance is also tinted, not just animated.
              Hidden via aria-hidden so screen readers only announce the
              button label, not the decoration. */}
          {isRecording && (
            <>
              <span
                aria-hidden
                className="composer-mic-pulse pointer-events-none absolute inset-0 rounded-full bg-red-500/30 animate-ping"
              />
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-red-500/45"
              />
            </>
          )}
          {isDictationTranscribing ? (
            <ThinkingIndicator size="sm" className="h-[17px] w-[17px] relative" />
          ) : isRecording ? (
            <Square className="h-[14px] w-[14px] fill-current relative" strokeWidth={0} />
          ) : (
            <Mic className="h-[17px] w-[17px]" strokeWidth={1.75} />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <p>
          {isDictationTranscribing
            ? "Transcribiendo dictado"
            : isRecording
            ? "Escuchando · toca para detener"
            : isSpeechSupported
              ? "Dictar al chat"
              : "Dictado no soportado por este navegador"}
        </p>
      </TooltipContent>
    </Tooltip>
  );

  const renderChatComposer = () => (
    <ChatComposerSurface
      layout="stacked"
      expanded={composerExpanded}
      overlayVisible={pasteCapture.overlayVisible}
      overlay={pasteCapture.Overlay}
      slashMenu={
        <SlashCommandMenu
          open={slashMenuOpen}
          filter={slashMenuFilter}
          onCommandPick={(cmd) => {
            setInput(cmd.insert);
            setSlashMenuOpen(false);
            window.setTimeout(() => {
              const el = textareaRef.current;
              if (el) {
                const len = cmd.insert.length;
                el.focus();
                try { el.setSelectionRange(len, len); } catch { /* old Safari */ }
              }
            }, 0);
          }}
          onClose={() => setSlashMenuOpen(false)}
          skills={composerSkills.catalog}
          onSkillPick={(skill) => {
            composerSkills.select(skill);
            setInput("");
            chatDraft.save("");
            setSlashMenuOpen(false);
            window.setTimeout(() => textareaRef.current?.focus(), 0);
          }}
        />
      }
      mentionMenu={
        <AppsMentionPicker
          open={mentionMenuOpen && !slashMenuOpen}
          filter={mentionSearchQuery || mentionTrigger?.query || ""}
          apps={mentionPickerApps}
          enableSearchField
          pinnedAppIds={appPins.pinnedAppIds}
          onSearchChange={(query) => setMentionSearchQuery(query)}
          onPick={(app) => { void handleAppsMentionPick(app); }}
          onClose={() => {
            setMentionMenuOpen(false);
            setMentionTrigger(null);
            setMentionSearchQuery("");
          }}
        />
      }
      contextTray={
        <>
          {codingQuote.quote && <QuoteChip quote={codingQuote.quote} remove={codingQuote.remove} />}
          {pinnedChatImages.length > 0 && (
            <PinnedImagesBar
              items={pinnedChatImages}
              onReply={(item) => {
                setIsVideoGenerationActive(false);
                setTargetVideoDurationSeconds(null);
                setReplyImageTarget({
                  id: item.id,
                  fileId: item.fileId,
                  url: item.url,
                  name: item.name,
                  prompt: item.prompt,
                  aspectRatio: item.aspectRatio,
                  chatId: item.chatId,
                  messageId: item.messageId,
                  intent: "edit",
                });
                setTimeout(() => textareaRef.current?.focus(), 0);
              }}
              onUnpin={(imageId) => {
                if (currentChat?.id) {
                  setPinnedChatImages(removePinnedImage(currentChat.id, imageId));
                  toast.success("Imagen desfijada");
                }
              }}
            />
          )}
          {replyImageTarget && (
            <ImageReplyBanner
              target={replyImageTarget}
              onClear={() => {
                setReplyImageTarget(null);
                setTargetVideoDurationSeconds(null);
              }}
              onPrecisionEdit={() => {
                const target = replyImageTarget;
                setIsVideoGenerationActive(false);
                setIsImageGenerationActive(true);
                setChatType("image");
                setImageWorkspaceLaunchOptions({ initialMode: "erase", initialEraseTool: "brush" });
                setImageWorkspaceTarget({
                  id: target.id || target.fileId || target.url,
                  fileId: target.fileId,
                  url: target.url,
                  name: target.name || "Imagen.png",
                  chatId: target.chatId || currentChatIdRef.current || undefined,
                  messageId: target.messageId,
                  width: target.width,
                  height: target.height,
                  model: target.model,
                  provider: target.provider,
                  quality: target.quality,
                  aspectRatio: target.aspectRatio,
                });
              }}
            />
          )}
          <ActiveOptionsDisplay
            uploadedFiles={uploadedFiles}
            removeFile={removeFile}
            uploadProgress={uploadProgress}
            retryUpload={retryUpload}
            restoreLongPasteToInput={restoreLongPasteToInput}
            moveFile={moveFile}
            onPreviewAttachment={handleComposerAttachmentPreview}
            onFileProcessingStatusChange={handleFileProcessingStatusChange}
          />
          <SelectedTextDisplay text={selectedWordText} onClear={() => setSelectedWordText(null)} />
        </>
      }
      leading={
        <>
          <ActionsDropdown {...actionsDropdownProps} />
          <ComposerPermissionMenu />
          {appPins.enabled && (
            <PinnedAppRail
              chips={pinnedAppChips}
              onUnpin={(appId) => {
                void appPins.unpinApp(appId)
                toast.success("App quitada de este chat")
              }}
              onReconnect={(chip) => {
                const app = buildPickerApps(mentionHealthById, undefined, mentionRegistryIds)
                  .find((entry) => entry.id === chip.appId)
                if (app) void startAppConnect(app)
              }}
            />
          )}
          {shouldInlineActiveTools && (
            <div className="composer-inline-active-tools">
              <ActiveToolsDisplay {...activeToolsProps} />
            </div>
          )}
        </>
      }
      textarea={
        <div className={cn("composer-textarea-shell min-w-0 flex-1", composerShowExpand && "has-expand-control")}>
          {composerShowExpand ? (
            <button
              type="button"
              onClick={expandComposer}
              aria-pressed={composerExpanded}
              aria-label={composerExpanded ? "Contraer" : "Ampliar"}
              title={composerExpanded ? "Contraer" : "Ampliar"}
              data-testid="chat-composer-expand"
              className="composer-expand-button"
            >
              {composerExpanded ? (
                <Minimize2 className="h-[14px] w-[14px]" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-[14px] w-[14px]" aria-hidden="true" />
              )}
            </button>
          ) : null}
          {hasDetectedLinks && input ? (
            <div
              ref={composerHighlightOverlayRef}
              className="composer-textarea-highlights textarea-scrollbar"
              aria-hidden="true"
            >
              <ComposerInlineLinkHighlights value={input} />
            </div>
          ) : null}
          <Textarea
            ref={textareaRef}
            value={input}
            onChange={handleTextareaChange}
            onKeyDown={handleKeyDown}
            onFocus={handleTextareaFocus}
            onBlur={handleTextareaBlur}
            onPaste={handleTextareaPaste}
            onScroll={handleComposerTextareaScroll}
            onCompositionStart={() => { isComposingRef.current = true }}
            onCompositionEnd={() => { isComposingRef.current = false }}
            aria-label="Mensaje para SiraGPT"
            enterKeyHint="send"
            data-link-highlights={hasDetectedLinks ? "true" : undefined}
            placeholder={
              codingQuote.quote ? tQuote("question") : replyImageTarget?.intent === "video"
                ? "Describe el movimiento y la escena del video a partir de esta imagen…"
                : replyImageTarget?.intent === "edit"
                  ? "Describe exactamente qué editar o cambiar en esta imagen…"
                  : isImageGenerationActive
                    ? tComposer("placeholderImage")
                : isVideoGenerationActive
                  ? tComposer("placeholderVideo")
                  : isVoiceGenerationActive
                    ? VOICE_COMPOSER_PLACEHOLDER
                    : isMusicGenerationActive
                      ? "Describe la música que quieres crear"
                      : isWebSearchActive
                        ? tComposer("placeholderWebSearch")
                        : isComputerUseActive
                          ? tComposer("placeholderComputer")
                          : isGmailActive
                            ? tComposer("placeholderGmail")
                            : (isGoogleCalendarActive || isGoogleDriveActive)
                              ? tComposer("placeholderGoogle")
                              : isSpotifyActive
                                ? tComposer("placeholderSpotify")
                                : isWordConnectorActive
                                  ? tComposer("placeholderWord")
                                  : isWorkModeActive
                                    ? "Describe el resultado que quieres obtener"
                                    : chatDecisionRequest?.allowCustomReply
                                      ? "O responde directamente…"
                                      : codingView ? tComposer(codeWorkspace ? "projectPlaceholder" : "codingPlaceholder")
                                      : isInitial ? tComposer("homePlaceholder") : tComposer("placeholderDefault")
            }
            className={cn(
              "composer-textarea textarea-scrollbar min-h-[24px] min-w-0 w-full resize-none border-none bg-transparent",
              "p-0",
              "text-[15px] leading-[1.5] tracking-normal text-foreground",
              "placeholder:text-muted-foreground/65 placeholder:font-normal",
              "dark:placeholder:text-[hsl(var(--text-tertiary))]",
              "outline-none ring-0 focus:outline-none focus:ring-0",
              "rounded-none transition-colors duration-200",
            )}
            style={{
              minHeight: composerExpanded ? "8.5rem" : "26px",
              maxHeight: composerExpanded ? "min(18rem, 52vh)" : "min(12.5rem, 42vh)",
              overflowY: "hidden",
              overflowX: "hidden",
              wordWrap: "break-word",
              border: "none",
              outline: "none",
              boxShadow: "none",
            }}
            rows={1}
          />
        </div>
      }
      toolbar={
        <div className="composer-toolbar-actions flex shrink-0 items-center gap-1.5">
          <ComposerCharCounter input={input} />
          {/* Text-reasoning controls stay out of generation modes (Imágenes /
              Video / Voz / Música): those turns don't consume the text context
              window and take no reasoningEffort, so token/cost meters and the
              effort control would show misleading numbers. The model picker
              already hides itself via isMediaToolActive; state is preserved
              and the chips return when the modality is closed. */}
          {!isMediaToolActive && (
            <ComposerContextMenu
              messages={currentChat?.messages || []}
              selectedModel={currentChat?.model || selectedModel}
              availableModels={availableModels}
            />
          )}
          {renderComposerModelControls()}
          {/* Effort lives at the foot of the model menu; the lightning is the
              fast-mode switch only (no reasoning control on generation turns). */}
          {!isMediaToolActive && <ComposerFastModeToggle />}
          {renderDictationButton()}
          <ChatComposerPrimaryAction
            input={input}
            hasAttachment={uploadedFiles.length > 0}
            requiresPromptBeforePrimarySend={requiresPromptBeforePrimarySend}
            busy={attachmentHold === "uploadingAttachments" || attachmentHold === "readingAttachments"}
            holdLabel={attachmentHold ? tComposer(attachmentHold) : undefined}
            isStopButtonVisible={isStopButtonVisible}
            pendingStop={pendingStop || (Boolean(currentChatId) && cancellingDeliveryChatId === currentChatId)}
            isCurrentChatStreaming={isCurrentChatStreaming}
            onSend={() => {
              void handleSend();
              // Keep the caret in the composer after a mouse send (pointer
              // devices only, so phones don't pop the keyboard back up).
              if (typeof window === "undefined") return;
              if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
              window.requestAnimationFrame(() => {
                const active = document.activeElement as HTMLElement | null;
                // Only reclaim focus if it was dropped (body) or is still on the
                // send/stop disc; never steal it from a dialog handleSend opened.
                if (active && active !== document.body && !active.closest(".composer-send-button, .composer-stop-button")) return;
                textareaRef.current?.focus({ preventScroll: true });
              });
            }}
            onStop={stopActiveGeneration}
          />
        </div>
      }
      footer={
        hasActiveTools && !shouldInlineActiveTools ? (
          <div className="composer-footer-active-tools flex items-center gap-1.5 sm:gap-2 overflow-x-auto">
            <ActiveToolsDisplay {...activeToolsProps} />
          </div>
        ) : null
      }
    />
  );

  // React.useEffect(() => {
  //   console.log(currentChat);

  //   if (currentChat && currentChat.messages.length > 0) {
  //     if (currentChat.messages[0].content !== "Hello! I'm gpt. How can I help you today?") {
  //       const hasImageMessages = currentChat.messages.some(msg =>
  //         msg.role === "ASSISTANT" && (
  //           (msg.content.startsWith('http') && (msg.content.includes('oaidalleapiprodscus') || msg.content.includes('dalle'))) ||
  //           (msg.files && JSON.parse(msg.files.toString() || '[]').some((f: any) => f.type === 'image'))
  //         )
  //       );

  //       const hasVideoMessages = currentChat.messages.some(msg =>
  //         msg.videoData && (msg.videoData.status === 'completed' || msg.videoData.status === 'processing' || msg.videoData.status === 'failed')
  //       );

  //       if (chatType === "video") {
  //         setChatType('video');
  //       } else if (hasImageMessages) {
  //         setChatType('image');
  //       } else {
  //         setChatType('text');
  //       }
  //     }
  //   }
  // }, [currentChat]);
  // Replace the commented useEffect and add a new one for chat switching
  React.useEffect(() => {
    if (prevChatIdRef.current && prevChatIdRef.current !== currentChat?.id) {
      // Reset generation modes when switching chats, except while an image
      // request is actively using the current composer mode.
      if (isGeneratingImageRef.current) {
        // Automatic image generation stays non-sticky in normal chat mode.
        setChatType('text');
      } else if (isGeneratingVoiceRef.current) {
        setIsVoiceGenerationActive(true);
        setChatType('text');
      } else if (isGeneratingMusicRef.current) {
        setIsMusicGenerationActive(true);
        setChatType('text');
      } else if (isGeneratingVideoRef.current || isVideoGenerationActiveRef.current) {
        isVideoGenerationActiveRef.current = true;
        setIsVideoGenerationActive(true);
        setChatType('video');
        closeAllToolsAndConnectors({ preserveWebSearch: isWebSearchActiveRef.current, preserveVideo: true });
      } else {
        closeAllToolsAndConnectors({ preserveWebSearch: isWebSearchActiveRef.current });
        setChatType('text'); // Always default to text when switching chats
      }

      // Clear Computer Use reasoning when switching chats
      clearReasoning();
    }
    prevChatIdRef.current = currentChat?.id;
  }, [currentChat?.id, clearReasoning, closeAllToolsAndConnectors, setChatType]); // Only trigger when chat ID changes


  React.useEffect(() => {
    setShowAudioPanel(false);
    setDocumentPreviewUrl(null)
    setSplitViewContent(null)
    setSelectedWordText(null);
    const hydrationChatId = currentChat?.id;
    let cancelled = false;
    let hydrationTimer: ReturnType<typeof setTimeout> | undefined;
    wordHydrationChatRef.current = null;
    wordHydrationRef.current = null;
    const isCurrentHydration = () => !cancelled && currentChatRef.current?.id === hydrationChatId;

    // Close all connectors first when switching chats.
    if (isGeneratingImageRef.current) {
      setChatType('text');
    } else if (isGeneratingVoiceRef.current) {
      setIsVoiceGenerationActive(true);
      setChatType('text');
    } else if (isGeneratingMusicRef.current) {
      setIsMusicGenerationActive(true);
      setChatType('text');
    } else if (isGeneratingVideoRef.current || isVideoGenerationActiveRef.current) {
      isVideoGenerationActiveRef.current = true;
      setIsVideoGenerationActive(true);
      setChatType('video');
      closeAllToolsAndConnectors({ preserveWebSearch: isWebSearchActiveRef.current, preserveVideo: true });
    } else {
      closeAllToolsAndConnectors({ preserveWebSearch: isWebSearchActiveRef.current });
    }

    // Use a small delay to ensure previous connector UI is fully closed
    const timer = setTimeout(() => {
      if (!isCurrentHydration()) return;
      if (currentChat && (currentChat as any).isWordConnectorChat) {
        devLog('📄 Word Connector chat detected:', currentChat.id);
        devLog('📄 Has wordContent:', !!(currentChat as any).wordContent);
        devLog('📄 wordContent length:', (currentChat as any).wordContent?.length);

        wordHydrationChatRef.current = currentChat.id;
        setIsWordConnectorActive(true);

        // Load existing Word content if available
        if ((currentChat as any).wordContent) {
          devLog('📄 Attempting to load Word content into editor...');
          // Wait longer for editor to be ready
          hydrationTimer = setTimeout(() => {
            if (isCurrentHydration()) hydrateWordConnector(currentChat);
          }, 500);
        }
      } else if (currentChat && (currentChat as any).isExcelConnectorChat) {
        setIsExcelConnectorActive(true);

        if ((currentChat as any).excelContent) {
          hydrationTimer = setTimeout(() => {
            if (isCurrentHydration()) excelConnectorRef.current?.loadWorkbook((currentChat as any).excelContent);
          }, 500);
        }
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(hydrationTimer);
      if (wordHydrationChatRef.current === hydrationChatId) wordHydrationChatRef.current = null;
    };
    // Listing the full `currentChat` would re-fire this on every
    // message append; setChatType is a stable setter. The connector-
    // detect logic runs once per chat-id and shouldn't re-mount the
    // Word/Excel editors on each turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChat?.id, closeAllToolsAndConnectors, hydrateWordConnector]);


  // Listen for "Nuevo chat" button click to reset all states
  React.useEffect(() => {
    const handleResetChatState = () => {
      uploadVisit.reset()
      devLog('🔄 Resetting all chat states (New Chat clicked)');
      autoVideoActivationRef.current = false;
      resetAllToolsAndConnectors();
      setComputerUseStatus('idle');
      setComputerUseScreenshot(null);
    };

    window.addEventListener('resetChatState', handleResetChatState);

    return () => {
      window.removeEventListener('resetChatState', handleResetChatState);
    };
  }, [resetAllToolsAndConnectors, uploadVisit]);

  // Sidebar «··· Más» → Video / Voz / Imagen / Música opens a fresh chat with
  // that mode selected. The launch is picked up on mount (navigation from
  // another page) or live, always one macrotask after the sidebar's reset, and
  // applied by the effect below — declared after the chat-switch reset so a
  // same-commit reset can never wipe it.
  const [pendingMediaLaunch, setPendingMediaLaunch] = React.useState<MediaMode | null>(null);
  React.useEffect(() => {
    const pickUp = (fallback?: unknown) => {
      const mode = consumeMediaModeLaunch() ?? (isMediaMode(fallback) ? fallback : null);
      if (mode) setPendingMediaLaunch(mode);
    };
    const mountTimer = window.setTimeout(() => pickUp(), 0);
    const onLaunch = (event: Event) => pickUp((event as CustomEvent<unknown>).detail);
    window.addEventListener(MEDIA_MODE_LAUNCH_EVENT, onLaunch);
    return () => {
      window.clearTimeout(mountTimer);
      window.removeEventListener(MEDIA_MODE_LAUNCH_EVENT, onLaunch);
    };
  }, []);
  React.useEffect(() => {
    if (!pendingMediaLaunch) return;
    const mode = pendingMediaLaunch;
    setPendingMediaLaunch(null);
    closeAllToolsAndConnectors();
    if (mode === 'image') {
      setChatType('image');
      setIsImageGenerationActive(true);
    } else if (mode === 'video') {
      isVideoGenerationActiveRef.current = true;
      setChatType('video');
      setIsVideoGenerationActive(true);
    } else if (mode === 'voice') {
      setChatType('text');
      setIsVoiceGenerationActive(true);
    } else if (mode === 'music') {
      setChatType('text');
      setAudioTab('music');
      setIsMusicGenerationActive(true);
    }
  }, [pendingMediaLaunch, closeAllToolsAndConnectors, setChatType]);



  // Additional effect: Load content when Word Connector becomes active and ref is ready
  React.useEffect(() => {
    if (isWordConnectorActive && currentChat && (currentChat as any).isWordConnectorChat && (currentChat as any).wordContent) {
      devLog('📄 Word Connector active, checking if ref is ready...');
      // Try loading content when panel becomes active
      const loadContent = () => hydrateWordConnector(currentChat);

      // Try immediately
      if (!loadContent()) {
        // If not ready, try again after a short delay
        const timer = setTimeout(loadContent, 300);
        return () => clearTimeout(timer);
      }
    }
    // `currentChat` itself is intentionally NOT in deps — re-firing on
    // every message append would re-load the Word doc, which loses the
    // user's in-flight edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWordConnectorActive, currentChat?.id, hydrateWordConnector]);

  // URL → chat sync. The conversation id in the URL (/agentes/<id> or ?id=)
  // is applied once per distinct value, so a later pick in the sidebar or
  // "Nuevo chat" is not undone by the URL still pointing at the old chat.
  // Runs every render (a cheap string parse) so an in-app navigation that
  // only changes the query string is still seen.
  const consumedUrlChatIdRef = React.useRef<string | null>(null);
  const pendingUrlChatIdRef = React.useRef<string | null>(null);
  const suppressSavedChatRestoreRef = React.useRef<boolean>(false);
  const clearingToNewChatIdRef = React.useRef<string | null>(null);
  const didInitialBaseRouteSyncRef = React.useRef<boolean>(false);
  const imageForward = useImageForward({
    owner: currentChat && currentChat.userId !== user?.id ? "" : user?.id || "",
    chatId: currentChatId,
    chats,
    getUploadSignal,
    occupied: Boolean(isUploading || uploadedFiles.length || replyImageTarget),
    streaming: activeStreamingChatIds,
    selectChat,
    openDraft: () => {
      // Opening the local new-chat surface must never call DELETE /messages.
      try { localStorage.removeItem("currentChatId") } catch { /* storage blocked */ }
      pendingUrlChatIdRef.current = null
      setCurrentChat(null)
      resetAllToolsAndConnectors()
    },
    apply: image => {
      const destination = image.chatId || null
      if (conversationIdFromLocation(window.location.pathname, window.location.search)) {
        try {
          window.history.replaceState(null, "", agentsHomeHref(null, null, destination))
          consumedUrlChatIdRef.current = destination
        } catch { /* navigation state is also held in the chat provider */ }
      }
      setIsVideoGenerationActive(false)
      setTargetVideoDurationSeconds(null)
      setReplyImageTarget({ ...image, intent: "edit" })
      textareaRef.current?.focus()
    },
  })
  React.useEffect(() => {
    if (chatCreationInitiated.current || typeof window === 'undefined') return;
    const urlChatId = conversationIdFromLocation(window.location.pathname, window.location.search);
    // A URL without a chat id (e.g. /agentes after "Nuevo chat") forgets the
    // consumed one, so Back to /agentes/<same id> selects it again.
    if (!urlChatId) consumedUrlChatIdRef.current = null;
    if (!urlChatId || urlChatId === consumedUrlChatIdRef.current) return;
    suppressSavedChatRestoreRef.current = false;
    clearingToNewChatIdRef.current = null;
    consumedUrlChatIdRef.current = urlChatId;
    if (currentChat?.id !== urlChatId) {
      pendingUrlChatIdRef.current = urlChatId;
      selectChat(urlChatId);
    }
  });

  // Fallback & explicit new-chat guard on base `/agentes`:
  // - Remount onto an explicit new-chat `/agentes` history entry (e.g. Forward
  //   from `/agentes/<id>` back to `/agentes`) clears any stale `currentChat`
  //   carried in ChatProvider instead of bouncing back to the previous chat.
  // - Cold direct visit to `/agentes` with no open chat and no new-chat history
  //   marker still reopens `localStorage.currentChatId`.
  React.useEffect(() => {
    if (chatCreationInitiated.current) return;
    const isInitialMount = !didInitialBaseRouteSyncRef.current;
    if (typeof window !== 'undefined') {
      const urlId = conversationIdFromLocation(window.location.pathname, window.location.search);
      if (!urlId && isAgentsHomePath(window.location.pathname)) {
        const isNewChatPending = (isSending && sendingChatId === null)
          || sendInFlightChatsRef.current.has(unboundComposerChatIdRef.current);
        let savedChatId: string | null = null;
        try { savedChatId = localStorage.getItem('currentChatId'); } catch { /* storage blocked */ }
        const decision = resolveAgentsBaseRouteDecision({
          pathname: window.location.pathname,
          search: window.location.search,
          historyState: window.history.state,
          openChatId: currentChat?.id ?? null,
          savedChatId,
          pendingUrlChatId: pendingUrlChatIdRef.current,
          chatCreationInitiated: chatCreationInitiated.current,
          isNewChatPending,
          isInitialMount,
          suppressSavedRestore: suppressSavedChatRestoreRef.current,
        });
        didInitialBaseRouteSyncRef.current = true;
        if (decision === 'clear_to_new') {
          suppressSavedChatRestoreRef.current = true;
          consumedUrlChatIdRef.current = null;
          pendingUrlChatIdRef.current = null;
          prevSyncedChatIdRef.current = null;
          try { localStorage.removeItem('currentChatId'); } catch { /* storage blocked */ }
          markAgentsNewChatHistoryState();
          if (currentChat?.id) {
            clearingToNewChatIdRef.current = currentChat.id;
            setCurrentChat(null);
          }
          return;
        }
        if (decision === 'restore_saved' && savedChatId) {
          selectChat(savedChatId);
          return;
        }
        if (decision === 'noop') {
          if (!currentChat?.id && !isNewChatPending && !pendingUrlChatIdRef.current) {
            markAgentsNewChatHistoryState();
          }
          return;
        }
      }
    }
    didInitialBaseRouteSyncRef.current = true;
    if (currentChat?.id) {
      // Clear pending URL load only once the requested URL chat has actually loaded
      // (or when no specific URL chat is being waited on).
      if (!pendingUrlChatIdRef.current || pendingUrlChatIdRef.current === currentChat.id) {
        pendingUrlChatIdRef.current = null;
      }
      return;
    }
    // A URL chat is still loading: don't race it with the saved one.
    if (pendingUrlChatIdRef.current || suppressSavedChatRestoreRef.current) return;

    let savedChatId: string | null = null;
    try { savedChatId = localStorage.getItem('currentChatId'); } catch { /* storage blocked */ }
    if (savedChatId) selectChat(savedChatId);
  }, [currentChat?.id, isSending, sendingChatId, selectChat, setCurrentChat]);

  // Chat → URL sync: keep `/agentes/<id>` aligned with the active conversation
  // across sidebar switches, search picks, forwards, and newly created chats so
  // reloading the tab reopens the active conversation instead of a stale URL id.
  const prevSyncedChatIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const openId = currentChat?.id || null;
    if (!openId) {
      clearingToNewChatIdRef.current = null;
    }
    if (pendingUrlChatIdRef.current) {
      if (openId === pendingUrlChatIdRef.current) {
        pendingUrlChatIdRef.current = null;
      } else {
        return;
      }
    }
    if (isPersistableConversationId(openId)) {
      const urlId = conversationIdFromLocation(window.location.pathname, window.location.search);
      // Never bounce an explicit new-chat `/agentes` entry back to the stale
      // conversation currently being cleared on mount or popstate.
      if (!urlId && clearingToNewChatIdRef.current && clearingToNewChatIdRef.current === openId) {
        return;
      }
      clearingToNewChatIdRef.current = null;
      suppressSavedChatRestoreRef.current = false;
      if (urlId !== openId) {
        syncAgentsConversationUrl(openId, { replace: !urlId });
      }
      consumedUrlChatIdRef.current = openId;
      prevSyncedChatIdRef.current = openId;
    } else if (!openId && prevSyncedChatIdRef.current) {
      const urlId = conversationIdFromLocation(window.location.pathname, window.location.search);
      if (urlId && urlId === prevSyncedChatIdRef.current) {
        syncAgentsConversationUrl(null, { replace: true });
        consumedUrlChatIdRef.current = null;
      }
      prevSyncedChatIdRef.current = null;
    }
  }, [currentChat?.id]);

  // Browser Back / Forward on `/agentes` and `/agentes/<id>` restores the
  // exact conversation or empty new-chat canvas for the popped URL.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      if (!isAgentsHomePath(window.location.pathname)) return;
      const nextUrlId = conversationIdFromLocation(window.location.pathname, window.location.search);
      if (!nextUrlId) {
        const isNewChatPending = chatCreationInitiated.current
          || sendInFlightChatsRef.current.has(unboundComposerChatIdRef.current)
          || Boolean(currentChatIdRef.current && currentChatIdRef.current.startsWith('temp-chat-'));
        if (isNewChatPending) return;
        consumedUrlChatIdRef.current = null;
        pendingUrlChatIdRef.current = null;
        prevSyncedChatIdRef.current = null;
        suppressSavedChatRestoreRef.current = true;
        try { localStorage.removeItem('currentChatId'); } catch { /* storage blocked */ }
        markAgentsNewChatHistoryState();
        if (currentChatIdRef.current !== null) {
          clearingToNewChatIdRef.current = currentChatIdRef.current;
          setCurrentChat(null);
        }
        return;
      }
      suppressSavedChatRestoreRef.current = false;
      clearingToNewChatIdRef.current = null;
      consumedUrlChatIdRef.current = nextUrlId;
      if (currentChatIdRef.current !== nextUrlId) {
        pendingUrlChatIdRef.current = nextUrlId;
        selectChat(nextUrlId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [selectChat, setCurrentChat]);

  // Note: Legacy shared chat handling has been removed.
  // Shared content is now handled exclusively by the /share pages which
  // automatically save content and redirect to /chat. This prevents
  // duplicate chat creation that was occurring with the old dual-system approach.
  // Listen for Computer Use extraction completion to refresh chat
  React.useEffect(() => {

    const handleExtractionComplete = (event: Event) => {
      devLog('Computer Use extraction completed, refreshing chat...');
      // Refresh the current chat to show new messages
      if (currentChat?.id) {
        setTimeout(() => {
          selectChat(currentChat.id);
        }, 500);
      }
    };

    const handleWebSocketExtractionComplete = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'extraction-completed' && data.data.chatId === currentChat?.id) {
          devLog('WebSocket: Computer Use extraction completed, refreshing chat...');
          setTimeout(() => {
            if (currentChat?.id) {
              selectChat(currentChat.id);
            }
          }, 1000);
        }
      } catch (error) {
        // Ignore parse errors for non-JSON WebSocket messages
      }
    };

    window.addEventListener('computer-use-extraction-complete', handleExtractionComplete);

    // Also listen for WebSocket events if available
    if (typeof window !== 'undefined' && (window as any).computerUseWebSocket) {
      (window as any).computerUseWebSocket.addEventListener('message', handleWebSocketExtractionComplete);
    }

    return () => {
      window.removeEventListener('computer-use-extraction-complete', handleExtractionComplete);
      if (typeof window !== 'undefined' && (window as any).computerUseWebSocket) {
        (window as any).computerUseWebSocket.removeEventListener('message', handleWebSocketExtractionComplete);
      }
    };
  }, [currentChat?.id, selectChat]);

  // File upload logic with instant preview, REAL progress, retry, and
  // source-channel telemetry. All state writes use functional updates
  // so concurrent drops/pastes can't clobber each other.
  const handleAndUploadFiles = React.useCallback(async (
    files: FileList,
    sourceChannel: string = 'picker',
    createAnotherCopy = false,
  ) => {
    if (files.length === 0) return;
    const visit = uploadVisit.capture()
    if (!visit) return false

    let filesToUpload = Array.from(files);

    if (chatType === 'video' || chatType === 'image') {
      const imageFiles = filesToUpload.filter(file => file.type.startsWith('image/'));
      if (imageFiles.length === 0) {
        toast.error("Solo se permiten imágenes en este modo.");
        return;
      }
      filesToUpload = imageFiles;
    }

    // Picker selections used to bypass the same client-side gate that
    // drag/drop and paste already use. Validate here as the single final
    // preflight so known-bad files (for example Office ~$ lock files) are
    // explained immediately and never become failed retry chips.
    const { accepted, rejected } = validateBatch(filesToUpload, {
      existingCount: uploadedFilesRef.current.length,
      existingMediaCount: uploadedFilesRef.current.filter(isMediaUpload).length,
    });
    if (rejected.length > 0) {
      const grouped = rejected.reduce<Record<string, number>>((acc, r) => {
        acc[r.reason] = (acc[r.reason] || 0) + 1;
        return acc;
      }, {});
      Object.entries(grouped).forEach(([reason, n]) => {
        toast.error(n > 1 ? `${reason} (${n} archivos)` : reason);
      });
    }
    if (accepted.length === 0) return;
    filesToUpload = accepted;

    // Content-hash dedup — the same bytes can't be attached twice in a
    // conversation. Hashing must never block an upload, so any failure
    // falls through to "no dedup" silently.
    let batchHashes: Map<File, string> | null = null;
    try {
      const { unique, duplicates, hashes } = await dedupeFiles(filesToUpload, attachmentHashesRef.current);
      if (!visit.current()) return false
      if (duplicates.length > 0) {
        toast.info(duplicates.length === 1
          ? `"${duplicates[0].name}" ya está adjunto — duplicado omitido.`
          : `${duplicates.length} archivos duplicados omitidos.`);
      }
      if (unique.length === 0) return;
      filesToUpload = unique;
      batchHashes = hashes;
    } catch { /* hash dedup is best-effort */ }
    if (!visit.current()) return false

    // Build temp objects with stable IDs we can map to per-file progress.
    const tempFiles = filesToUpload.map((file) => {
      visit.files.add(file)
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const preview = shouldCreateLocalMediaPreview(file) ? URL.createObjectURL(file) : null;
      const longPasteMeta = getLongPasteMetadata(file);
      const contentHash = batchHashes?.get(file) || null;
      if (contentHash) {
        attachmentHashesRef.current.add(contentHash);
        attachmentHashByIdRef.current.set(tempId, contentHash);
      }
      return {
        tempId,
        name: file.name,
        type: file.type,
        size: file.size,
        preview,
        file,
        sourceChannel,
        relativePath: getAttachmentRelativePath(file),
        longPasteMeta,
        isLongPasteDocument: Boolean(longPasteMeta),
        mediaMeta: null as null | { durationSeconds?: number; peaks?: number[]; thumbnailDataUrl?: string | null },
        status: 'uploading' as 'uploading' | 'ready' | 'failed',
      };
    });

    setUploadedFiles((cur: any[]) => {
      if (!visit.current()) return cur
      const next = [...cur, ...tempFiles];
      uploadedFilesRef.current = next;
      return next;
    });

    // Best-effort media metadata: mini-waveform + duration for audio,
    // thumbnail + duration badge for video. Fire-and-forget; the chip
    // upgrades in place when (and if) extraction succeeds.
    tempFiles.forEach((tf) => {
      const mime = tf.type || '';
      const applyMediaMeta = (meta: { durationSeconds?: number; peaks?: number[]; thumbnailDataUrl?: string | null } | null) => {
        if (!meta || !visit.current()) return;
        tf.mediaMeta = { ...(tf.mediaMeta || {}), ...meta };
        setUploadedFiles((cur: any[]) => {
          if (!visit.current()) return cur
          const next = cur.map(f => (f.tempId === tf.tempId ? { ...f, mediaMeta: tf.mediaMeta } : f));
          uploadedFilesRef.current = next;
          return next;
        });
      };
      const chipHint = { name: tf.name, type: mime };
      if (isAudioComposerFile(chipHint) || mime.startsWith('audio/')) {
        // Large batches use the native player's duration metadata. No PCM
        // decoding of 50 recordings solely to draw decorative waveforms.
        if (tempFiles.length <= 4) void scheduleMediaMetadata(() => extractAudioMeta(tf.file)).then(applyMediaMeta).catch(() => {});
      } else if (isVideoComposerFile(chipHint) || mime.startsWith('video/')) {
        if (tempFiles.length <= 4) void scheduleMediaMetadata(() => extractVideoMeta(tf.file)).then(applyMediaMeta).catch(() => {});
      }
    });

    // Initialize per-temp progress at 0.
    setUploadProgress(prev => {
      const next = { ...prev };
      tempFiles.forEach(tf => { next[tf.tempId] = 0; });
      return next;
    });

    activeUploadsRef.current += 1;
    setIsUploading(true);

    try {
      // Large media (≥ 80 MB) never fits one proxied request: it is isolated
      // in its own batch and sent through the chunked transport below.
      const uploadChunks = buildComposerUploadChunks(filesToUpload, tempFiles, {
        ...COMPOSER_UPLOAD_BATCH_LIMITS,
        isolate: shouldUseChunkedUpload,
      });
      let failedChunkCount = 0;
      let acceptedUploads = 0;

      // One sub-batch (a multipart request of small files, or ONE large media
      // file on the chunked transport). Sub-batches run through a bounded
      // parallel queue below: 100 recordings no longer wait for each other
      // one by one, and each one still keeps its own cancel and progress.
      const processChunk = async (chunk: (typeof uploadChunks)[number], chunkIndex: number, queueSignal?: AbortSignal) => {
        if (!visit.current()) return
        const chunkTemps = chunk.temps;
        const chunkTempIds = new Set(chunkTemps.map(tf => tf.tempId));
        // Every chip of this sub-batch was removed before it started: skip it.
        if (chunkTemps.length > 0 && chunkTemps.every(tf => cancelledTempIdsRef.current.has(tf.tempId))) return;
        const chunkAbort = new AbortController();
        if (queueSignal) {
          if (queueSignal.aborted) return;
          queueSignal.addEventListener('abort', () => chunkAbort.abort(), { once: true });
        }
        const chunkAbortEntry = { controller: chunkAbort, tempIds: chunkTemps.map(tf => tf.tempId) };
        chunkTemps.forEach(tf => uploadAbortByTempRef.current.set(tf.tempId, chunkAbortEntry));

        try {
          // Recordings worth it travel as audio extracted in the browser
          // (Opus 16 kHz mono: a 10 h video becomes ≈ 108 MB) — what makes an
          // upload feel instant is not sending the video. The extraction is
          // the first EXTRACTION_PROGRESS_SHARE % of the chip's progress; the
          // original is uploaded whenever nothing usable comes out, and the
          // chip's ✕ (chunkAbort) cancels the extraction like the upload.
          // mediabunny reports progress once per decoded sample (≈ 47 per
          // second of media): only a higher whole percentage reaches React.
          const extractionPct = new Map<number, number>();
          // Extractions at once in the whole tab are bounded by the shared
          // limiter (prepare-upload-media), whatever the upload width.
          const prepared = await prepareMediaForUpload(chunk.files, {
            signal: chunkAbort.signal,
            onProgress: (index, fraction) => {
              if (!visit.current()) return
              const tf = chunkTemps[index];
              if (!tf) return;
              const pct = Math.round(fraction * EXTRACTION_PROGRESS_SHARE);
              if (pct <= (extractionPct.get(index) ?? -1)) return;
              extractionPct.set(index, pct);
              setUploadProgress(prev => (pct > (prev[tf.tempId] || 0) ? { ...prev, [tf.tempId]: pct } : prev));
            },
          });
          if (!visit.current()) return
          const files = prepared.files;
          const isExtracted = (file: File) => prepared.clientExtracted.has(file);
          // A file whose extraction ran but came back empty-handed uploads the
          // original: its upload fills the rest of the bar, it never restarts.
          const spentExtraction = (idx: number) => isExtracted(files[idx]) || extractionPct.has(idx);
          if (chunkAbort.signal.aborted) throw Object.assign(new Error('Upload aborted'), { name: 'AbortError' });

          // Real upload progress via XHR (see lib/api.ts uploadFiles).
          // Large selections are split into bounded multipart requests so
          // 400 documents do not exceed the edge/body-size guard. An extracted
          // recording already spent its first share on the extraction.
          let lastUploadStage = ""
          const reportChunkProgress = (pct: number) => {
            if (!visit.current()) return
            setUploadProgress(prev => {
              const next = { ...prev };
              chunkTemps.forEach((tf, idx) => {
                const shifted = spentExtraction(idx) ? Math.round(EXTRACTION_PROGRESS_SHARE + (pct * (100 - EXTRACTION_PROGRESS_SHARE)) / 100) : pct;
                next[tf.tempId] = Math.max(next[tf.tempId] || 0, shifted);
              });
              return next;
            });
          };
          // Aligned with the multipart parts (one entry per file, null when it
          // was not extracted): two files with the same name never swap it.
          const extractedByIndex = files.map((f) => (prepared.clientExtracted.get(f) as Record<string, unknown> | undefined) ?? null);
          const accept = (response: any) => {
            if (!response.files) {
              failedChunkCount += 1;
              setUploadedFiles((cur: any[]) => {
                if (!visit.current()) return cur
                const next = cur.map(f => chunkTempIds.has(f.tempId) ? { ...f, status: 'failed', uploadError: 'Respuesta sin archivos' } : f);
                uploadedFilesRef.current = next;
                return next;
              });
              toast.error('La subida falló. Toca el ícono de reintento en el archivo.');
              return;
            }

            // Snap this sub-batch to 100% and swap temps for server entries.
            setUploadProgress(prev => {
              const next = { ...prev };
              chunkTemps.forEach(tf => { next[tf.tempId] = 100; });
              return next;
            });
            const failedServerFiles = response.files.filter((f: any) => f?.success === false);
            // A video whose audio alone reached the server: attaching it again
            // uploads it whole (frames, subtitles, on-screen text need it).
            files.forEach((file, idx) => {
              if (isExtracted(file) && response.files[idx]?.success !== false && mediaKindOf(chunk.files[idx]) === 'video') {
                extractedSourceMemory().remember(chunk.files[idx]);
              }
            });
            if (failedServerFiles.length > 0) {
              failedChunkCount += 1;
              const grouped: Record<string, number> = {};
              failedServerFiles.forEach((f: any) => {
                const reason = f?.error || 'No se pudo procesar el archivo.';
                grouped[reason] = (grouped[reason] || 0) + 1;
              });
              Object.entries(grouped).forEach(([reason, n]) => {
                toast.error(n > 1 ? `${reason} (${n} archivos)` : reason);
              });
            }
            const merged = response.files.map((f: any, idx: number) => {
              const failed = f?.success === false || (f?.processingStage || f?.stage) === 'failed';
              const processingStage = f?.processingStage || f?.stage || null;
              return {
                ...f,
                // Rejected parts in a receipt carry just an index and an error.
                // Keep a recognizable local label without inventing an upload id.
                ...(f.success === false ? {
                  name: chunkTemps[idx]?.name || f.name || f.originalName,
                  size: chunkTemps[idx]?.size ?? f.size,
                  type: chunkTemps[idx]?.type || f.type || f.mimeType,
                } : {}),
                // Keep the tempId so chip identity (animations, hash bookkeeping,
                // cancel tracking) survives the temp → server swap.
                tempId: chunkTemps[idx]?.tempId ?? f.tempId,
                file: chunkTemps[idx]?.file ?? f.file,
                preview: chunkTemps[idx]?.preview ?? f.preview,
                sourceChannel,
                relativePath: chunkTemps[idx]?.relativePath || null,
                longPasteMeta: chunkTemps[idx]?.longPasteMeta ?? f.longPasteMeta,
                isLongPasteDocument: chunkTemps[idx]?.isLongPasteDocument || Boolean(f.isLongPasteDocument),
                mediaMeta: chunkTemps[idx]?.mediaMeta ?? f.mediaMeta ?? null,
                processingStage,
                status: failed
                  ? ('failed' as const)
                  : isActiveProcessingStage(processingStage)
                    ? ('processing' as const)
                    : ('ready' as const),
                uploadError: failed ? (f?.error || 'No se pudo procesar el archivo.') : f?.uploadError,
              };
            // A chip removed while its upload was in flight acts as CANCEL —
            // do not resurrect it when the XHR completes.
            }).filter((m: any, idx: number) => !cancelledTempIdsRef.current.has(chunkTemps[idx]?.tempId));
            acceptedUploads += merged.filter((m: any) => m.status !== 'failed' && resolveUploadFileId(m)).length;
            setUploadedFiles((cur: any[]) => {
              if (!visit.current()) return cur
              const byTemp = new Map(merged.map((m: any) => [m.tempId, m]));
              // Swap each temp chip in place and only if it is still in the
              // composer, so drop order and manual reordering are kept, and a
              // chip removed or cleared (e.g. by Nuevo chat) is never brought back.
              let keptChunkTemp = false;
              const next = cur.map((f: any) => {
                if (!chunkTempIds.has(f.tempId)) return f;
                keptChunkTemp = true;
                return byTemp.get(f.tempId)
                  ?? { ...f, status: 'failed', uploadError: 'Respuesta sin archivos' };
              });
              // Server entries with no temp chip of their own (more files than
              // were sent) are still appended, as before, while the batch is
              // still in the composer.
              if (keptChunkTemp) {
                merged.forEach((m: any) => { if (!chunkTempIds.has(m.tempId)) next.push(m); });
              }
              uploadedFilesRef.current = next;
              return next;
            });
            chunkTemps.forEach(tf => {
              const mergedFile = merged.find((file: any) => file.tempId === tf.tempId);
              if (!mergedFile || !(tf.file instanceof File) || !String(tf.type || "").startsWith("image/")) return;
              void recognizeImageWithRetry(tf.file).then((ocr) => {
                if (!ocr.text || !visit.current()) return;
                setUploadedFiles((cur: any[]) => {
                  if (!visit.current()) return cur
                  const next = cur.map((f: any) =>
                    f.tempId === tf.tempId
                      ? {
                          ...f,
                          extractedText: ocr.text,
                          ocr: {
                            ...(f.ocr || {}),
                            confidence: ocr.confidence,
                            provider: "tesseract.js",
                            clientPreprocess: true,
                            retries: ocr.retries,
                          },
                        }
                      : f
                  );
                  uploadedFilesRef.current = next;
                  return next;
                });
              }).catch(() => {});
            });

            setTimeout(() => {
              if (!visit.current()) return
              setUploadProgress(prev => {
                const next = { ...prev };
                chunkTemps.forEach(tf => { delete next[tf.tempId]; });
                return next;
              });
            }, 500);
          }

          if (chunk.isolated && files.length === 1 && shouldUseChunkedUpload(files[0])) {
            const response = await apiClient.uploadFileChunked(files[0], {
              sourceChannel,
              signal: chunkAbort.signal,
              createAnotherCopy,
              resumeScope: JSON.stringify([
                visit.destination.owner, visit.destination.workspaceId, visit.destination.projectId, visit.destination.chatId,
              ]),
              onProgress: (percent, _loaded, total, stats) => {
                if (!visit.current() || chunkAbort.signal.aborted) return
                const phase = stats?.phase || "uploading"
                // Reading bytes for local verification is not network progress.
                const preparedPercent = phase === "preparing" && total > 0
                  ? 5 * Math.floor((stats.preparedBytes ?? 0) * 20 / total) : 0
                if (phase === "uploading" || phase === "completing") reportChunkProgress(percent)
                const stage = phase + ":" + preparedPercent
                if (stage === lastUploadStage) return
                lastUploadStage = stage
                setUploadedFiles((cur: any[]) => {
                  if (!visit.current()) return cur
                  const next = cur.map(f => f.status === "uploading" && chunkTempIds.has(f.tempId)
                    ? { ...f, uploadPhase: phase, preparedPercent } : f)
                  uploadedFilesRef.current = next
                  return next
                })
              },
              clientExtracted: prepared.clientExtracted.get(files[0]) ?? null,
              // A re-extraction is a different encode (new Ogg serials) of the
              // same size and date: never join it to an older session's parts.
              ...(isExtracted(files[0]) ? { resume: false } : {}),
            })
            if (visit.current()) accept(response)
            return
          }

          // Never recover by sending another multipart request. The original
          // order identifies the parts even after a reorder or chip removal.
          await visit.receipts.submit({
            ids: chunkTemps.map(tf => tf.tempId), index: chunkIndex,
            chatId: visit.destination.chatId, signal: visit.signal,
            current: () => visit.current() && !chunkAbort.signal.aborted &&
              chunkTemps.some(tf => !cancelledTempIdsRef.current.has(tf.tempId)),
            send: ({ key, chatId }) => apiClient.uploadFiles(filesToFileList(files), {
              sourceChannel,
              idempotencyKey: key, uploadReceipt: { chatId },
              asyncProcessing: true,
              signal: chunkAbort.signal,
              onProgress: reportChunkProgress,
              ...(extractedByIndex.some(Boolean) ? { clientExtracted: extractedByIndex } : {}),
            }),
            read: (intent, signal) => apiClient.getUploadReceipt(intent, signal),
            accept,
            hold: (message, checking) => {
              setUploadedFiles((cur: any[]) => {
                if (!visit.current()) return cur
                const next = cur.map(f => chunkTempIds.has(f.tempId)
                  ? { ...f, status: 'failed', uploadError: message, uploadCheck: true, checkingUpload: checking } : f)
                uploadedFilesRef.current = next
                return next
              })
              if (!checking) {
                failedChunkCount += 1
                toast.info(message)
              }
            },
          })
        } catch (chunkError: any) {
          if (!visit.current()) return
          // Cancelled by the user (every chip removed): no failure toast, the
          // chips are already gone.
          if (chunkError?.name === 'AbortError' && chunkTemps.every(tf => cancelledTempIdsRef.current.has(tf.tempId))) return;
          failedChunkCount += 1;
          console.error('File upload chunk failed:', chunkError);
          const reason = chunkError?.message || 'Error de subida';
          setUploadedFiles((cur: any[]) => {
            if (!visit.current()) return cur
            const next = cur.map(f => chunkTempIds.has(f.tempId)
              ? { ...f, status: 'failed', uploadError: reason, needsCopyConfirmation: chunkError?.needsCopyConfirmation === true } : f);
            uploadedFilesRef.current = next;
            return next;
          });
          toast.error(reason);
        } finally {
          if (visit.current()) chunkTemps.forEach(tf => uploadAbortByTempRef.current.delete(tf.tempId));
        }
      };

      // Sub-batches in input order, DEFAULT_PARALLEL_UPLOADS at a time (each
      // large file already keeps several parts in flight). processChunk
      // settles every failure itself, so the queue only sequences the work.
      await runUploadQueue(
        uploadChunks.map((chunk, chunkIndex) => ({ id: String(chunkIndex), run: (signal: AbortSignal) => processChunk(chunk, chunkIndex, signal) })),
        { concurrency: uploadConcurrencyFor(uploadChunks.length, DEFAULT_PARALLEL_UPLOADS), signal: visit.signal },
      ).done;
      if (!visit.current()) return false

      if (filesToUpload.length >= 25 && failedChunkCount === 0) {
        toast.success(`${filesToUpload.length} archivos recibidos. SiraGPT los analizará en segundo plano.`);
      }
      return failedChunkCount === 0 && acceptedUploads === filesToUpload.length;
    } catch (error: any) {
      if (!visit.current()) return false
      console.error('File upload failed:', error);
      const reason = error?.message || 'Error de subida';
      toast.error(reason);
      // Mark as failed (don't remove) so the user can retry without
      // re-dragging the file.
      const tempIds = new Set(tempFiles.map(tf => tf.tempId));
      setUploadedFiles((cur: any[]) => {
        if (!visit.current()) return cur
        const next = cur.map(f => tempIds.has(f.tempId) ? { ...f, status: 'failed', uploadError: reason } : f);
        uploadedFilesRef.current = next;
        return next;
      });
      // Previews are intentionally KEPT alive on failure so the chip
      // can render its thumbnail next to the retry button.
    } finally {
      if (visit.current()) {
        activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
        setIsUploading(activeUploadsRef.current > 0);
        setUploadProgress(prev => {
          const next = { ...prev };
          tempFiles.forEach(tf => { delete next[tf.tempId]; });
          return next;
        });
      }
    }
  }, [chatType, setUploadedFiles, uploadVisit]);

  /**
   * Retry an upload that previously failed. Reuses the in-memory File
   * object stored on the chip — no need for the user to re-drop.
   */
  const retryUpload = React.useCallback(async (failedFile: any) => {
    if (failedFile.uploadCheck) {
      // Checking a lost receipt has no path to handleAndUploadFiles, even
      // after a 404, a late callback, or a change of account.
      const visit = uploadVisit.capture()
      if (visit?.current() && visit.files.has(failedFile.file)) await visit.receipts.check(failedFile.tempId)
      return
    }
    const durableId = resolveUploadFileId(failedFile);
    if (durableId && (isAudioComposerFile(failedFile) || isVideoComposerFile(failedFile))) {
      updateUploadedFileById(durableId, (current: any) => ({ ...current, status: "processing", processingStage: "uploaded", processingError: null, uploadError: null }));
      try { await apiClient.retryFileProcessing(durableId); }
      catch (error: any) {
        updateUploadedFileById(durableId, (current: any) => ({ ...current, status: "failed", processingStage: "failed", processingError: error?.message || "No se pudo reintentar" }));
        toast.error(error?.message || "No se pudo reintentar la transcripción.");
      }
      return;
    }
    const localFile = getAttachmentLocalFile(failedFile);
    if (!localFile) {
      toast.error('No se puede reintentar — el archivo se perdió. Vuelve a arrastrarlo.');
      return;
    }
    const hashKey = failedFile.tempId || failedFile.id;
    const send = async (anotherCopy: boolean) => {
      const failedHash = attachmentHashByIdRef.current.get(hashKey);
      if (failedHash) attachmentHashesRef.current.delete(failedHash);
      attachmentHashByIdRef.current.delete(hashKey);
      setUploadedFiles((cur: any[]) => {
        const next = cur.filter(f => (f.tempId || f.id) !== hashKey);
        uploadedFilesRef.current = next;
        return next;
      });
      await handleAndUploadFiles(filesToFileList([localFile]), failedFile.sourceChannel || 'retry', anotherCopy);
    }
    if (!failedFile.needsCopyConfirmation) return send(false)
    const visit = uploadVisit.capture()
    if (!visit?.current() || !visit.files.has(localFile)) return
    let accepted = false
    setCopyChoice({
      name: localFile.name,
      accept() {
        if (accepted || !visit.current() || !uploadedFilesRef.current.some(
          f => f.tempId === failedFile.tempId && f.file === localFile && f.needsCopyConfirmation,
        )) return
        accepted = true
        void send(true)
      },
    })
  }, [handleAndUploadFiles, setUploadedFiles, updateUploadedFileById, uploadVisit]);

  React.useEffect(() => {
    handlePasteCaptureActionRef.current = (action, result, source) => {
      if (action === "attach_document") {
        // Never replace sanitized Markdown with the clipboard's plain mirror.
        const documentFile = createLongPasteDocumentFile(source === "text/plain" ? result.rawText : result.normalizedText);
        const { accepted, rejected } = validateBatch([documentFile], {
          existingCount: uploadedFilesRef.current.length,
          existingMediaCount: uploadedFilesRef.current.filter(isMediaUpload).length,
        });
        if (rejected.length > 0) {
          rejected.forEach(r => toast.error(r.reason));
          return;
        }
        logIngest({
          source: 'paste-long-text',
          count: accepted.length,
          total_bytes: accepted.reduce((s, f) => s + f.size, 0),
          rejected_count: rejected.length,
          rejected_codes: rejected.map(r => r.code),
          had_text: true,
        });
        handleAndUploadFiles(filesToFileList(accepted), 'paste-long-text');
        toast.success('Texto largo adjuntado como documento.');
      } else if (action === "insert_text") {
        setInput(prev => prev ? `${prev}\n\n${result.normalizedText}` : result.normalizedText);
        window.setTimeout(() => textareaRef.current?.focus(), 0);
      }
    };
  });

  // Drag and Drop event handlers with drag counter to prevent flickering
  const dragCounter = React.useRef(0);

  // Only real file drags show the drop overlay; dragging selected text or a
  // link into the composer keeps the browser's native insertion.
  const dtHasFiles = (dt: DataTransfer | null | undefined) => !!dt?.types && Array.from(dt.types).includes('Files');
  const isEditableDropTarget = (t: EventTarget | null) =>
    t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable);

  const handleDrag = (e: React.DragEvent) => {
    if (!dtHasFiles(e.dataTransfer) && isEditableDropTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragIn = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (studio) return;
    dragCounter.current++;
    if (dtHasFiles(e.dataTransfer)) {
      setIsDragging(true);
    }
  };

  const handleDragOut = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (studio) return;
    dragCounter.current--;
    if (dragCounter.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    if (studio) { e.preventDefault(); e.stopPropagation(); return }
    if (!dtHasFiles(e.dataTransfer)) {
      setIsDragging(false);
      dragCounter.current = 0;
      if (isEditableDropTarget(e.target)) return; // native text/URL insertion
    }
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounter.current = 0;
    // Traverse dropped directories + subfolders synchronously captured from DataTransfer
    // before awaiting, or fall back to flat file extraction.
    const visit = uploadVisit.capture()
    if (!visit) return
    const all = await extractFilesFromDataTransferAsync(e.dataTransfer);
    if (!visit.current() || all.length === 0) return;
    const { accepted, rejected } = validateBatch(all, {
      existingCount: uploadedFilesRef.current.length,
      existingMediaCount: uploadedFilesRef.current.filter(isMediaUpload).length,
    });
    if (rejected.length > 0) {
      // Group identical reasons into a single toast so 8 rejected files
      // don't spam 8 toasts.
      const grouped = rejected.reduce<Record<string, number>>((acc, r) => {
        acc[r.reason] = (acc[r.reason] || 0) + 1;
        return acc;
      }, {});
      Object.entries(grouped).forEach(([reason, n]) => {
        toast.error(n > 1 ? `${reason} (${n} archivos)` : reason);
      });
    }
    if (accepted.length > 0) {
      logIngest({
        source: 'drop',
        count: accepted.length,
        total_bytes: accepted.reduce((s, f) => s + f.size, 0),
        rejected_count: rejected.length,
        rejected_codes: rejected.map(r => r.code),
      });
      handleAndUploadFiles(filesToFileList(accepted), 'drop');
    }
  };

  // Window-level drag/drop fallback — without this, dropping an image
  // OUTSIDE the chat-viewport (on the sidebar, top bar, or empty
  // margins of the page) lets the browser's default behavior kick in
  // and OPEN THE IMAGE in a new tab, which is the bug the user
  // reported. The React-level onDrop on chat-viewport works fine, but
  // requires the user to land precisely on that surface.
  //
  // The window handlers below run on the BUBBLE phase (no capture),
  // so a drop inside chat-viewport — where handleDrop calls
  // stopPropagation — never reaches them. Drops outside hit window
  // and route through the same accepted/rejected pipeline. The
  // shared `dragCounter` + `isDragging` state means the same overlay
  // appears regardless of where the drag is hovering.
  React.useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (studio) return;
      if (!e.dataTransfer || !e.dataTransfer.types || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      dragCounter.current++;
      setIsDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      // dragover MUST preventDefault for drop to fire on this target.
      // Without this, the browser falls back to its default handler
      // (open file in new tab) and our drop handler never runs.
      if (!e.dataTransfer || !e.dataTransfer.types || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer || !e.dataTransfer.types || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      dragCounter.current = Math.max(0, dragCounter.current - 1);
      if (dragCounter.current === 0) setIsDragging(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (studio) { e.preventDefault(); return }
      if (!e.dataTransfer) return;
      const target = e.target;
      if (
        !Array.from(e.dataTransfer.types || []).includes('Files') &&
        target instanceof HTMLElement &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)
      ) return;
      e.preventDefault();
      setIsDragging(false);
      dragCounter.current = 0;
      const visit = uploadVisit.capture()
      if (!visit) return
      const all = await extractFilesFromDataTransferAsync(e.dataTransfer);
      if (!visit.current() || all.length === 0) return;
      const { accepted, rejected } = validateBatch(all, {
        existingCount: uploadedFilesRef.current.length,
        existingMediaCount: uploadedFilesRef.current.filter(isMediaUpload).length,
      });
      if (rejected.length > 0) {
        const grouped = rejected.reduce<Record<string, number>>((acc, r) => {
          acc[r.reason] = (acc[r.reason] || 0) + 1;
          return acc;
        }, {});
        Object.entries(grouped).forEach(([reason, n]) => {
          toast.error(n > 1 ? `${reason} (${n} archivos)` : reason);
        });
      }
      if (accepted.length > 0) {
        logIngest({
          source: 'drop',
          count: accepted.length,
          total_bytes: accepted.reduce((s, f) => s + f.size, 0),
          rejected_count: rejected.length,
          rejected_codes: rejected.map(r => r.code),
        });
        handleAndUploadFiles(filesToFileList(accepted), 'drop');
      }
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studio, uploadVisit, handleAndUploadFiles]);

  // Hand-off from GlobalDropRedirector — when a file is dropped on a
  // non-/chat page the redirector navigates here and stashes the
  // File[] on window. Pick them up once and run them through the
  // normal validate→upload pipeline so the gesture feels continuous.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const w = window as unknown as { __siraPendingFiles?: File[] };
    const pending = w.__siraPendingFiles;
    if (!pending || pending.length === 0) return;
    delete w.__siraPendingFiles;
    const { accepted, rejected } = validateBatch(pending, {
      existingCount: uploadedFilesRef.current.length,
      existingMediaCount: uploadedFilesRef.current.filter(isMediaUpload).length,
    });
    if (rejected.length > 0) {
      const grouped = rejected.reduce<Record<string, number>>((acc, r) => {
        acc[r.reason] = (acc[r.reason] || 0) + 1;
        return acc;
      }, {});
      Object.entries(grouped).forEach(([reason, n]) => {
        toast.error(n > 1 ? `${reason} (${n} archivos)` : reason);
      });
    }
    if (accepted.length > 0) {
      handleAndUploadFiles(filesToFileList(accepted), 'drop');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Clipboard paste handler — wired to BOTH the textarea (so it fires
   * even when text is pasted) AND a document-level listener (so paste
   * works when the input isn't focused, matching Slack/Discord UX).
   *
   * Behavior matrix:
   *   pure text         → default (browser inserts into textarea)
   *   pure files        → ingest, prevent default
   *   text + files      → ingest files AND let text insert (combined send)
   *   image blob only   → ingest as a synthesized "pasted-<ts>.png" file
   *   pure HTML         → strip to plain text, prevent default
   */
  const handleClipboardPaste = React.useCallback((e: ClipboardEvent | React.ClipboardEvent) => {
    // CRITICAL: never intercept paste while the IME is composing — would
    // scramble the in-flight character (Spanish accent, CJK, etc.).
    if (isComposingRef.current) return;

    const native = ('nativeEvent' in e ? e.nativeEvent : e) as ClipboardEvent;
    const cd = native.clipboardData;
    if (!cd) return;

    const extracted = extractFromClipboardEvent(native, { includeHtml: true });
    const { text, html } = extracted;
    // Excel/Office copies carry a PNG rendition of the cells next to
    // text/plain + text/html. Treat that as a text/table paste (Markdown
    // table or long-paste chip), not as an image attachment. Only nameless
    // clipboard blobs qualify ("pasted…" synthesized, or Chrome's "image.png").
    const officeRendition =
      extracted.files.length === 1 &&
      extracted.files[0].type.startsWith('image/') &&
      /^(pasted[.-]|image\.[a-z0-9]+$)/i.test(extracted.files[0].name) &&
      !!html && !!text?.trim();
    const files = officeRendition ? [] : extracted.files;

    // ─── No files — route by content through the universal router ────
    if (files.length === 0) {
      // HTML-only flavors (rare) still need a plain-text mirror so the
      // router can apply the long-paste threshold and URL detection.
      let htmlFallbackText: string | null = null;
      if (!text && html) {
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        htmlFallbackText = (tmp.textContent || tmp.innerText || '').trim();
      }
      const effectiveText = (text && text.trim()) ? text : htmlFallbackText;
      const uriList = cd.getData('text/uri-list') || null;

      let actions: ReturnType<typeof routePaste> = [];
      try {
        actions = routePaste(
          { text: effectiveText, html, uriList },
          {
            longTextThreshold: LONG_PASTE_CHIP_THRESHOLD,
            resolveKind: (mime, name) => defaultAttachmentRegistry.resolve(mime, name).kind,
          },
        );
      } catch {
        // Router failure must never eat a paste — native fallback.
        return;
      }
      if (actions.length === 0) return;

      // A single plain-text insert keeps the NATIVE paste (caret-aware,
      // selection-replacing, undo-friendly). Everything else — snippet
      // chips, Word/Docs Markdown, link inserts, multi-action pastes — is
      // orchestrated by us.
      if (actions.length === 1 && actions[0].type === 'insert-text') return;

      e.preventDefault();
      for (const action of actions) {
        switch (action.type) {
          case 'insert-text':
            insertTextAtCaret(action.text);
            break;
          case 'link-chip':
            // URLs stay in the editable text. The composer paints detected
            // URLs inline with a subtle link color instead of creating a
            // separate preview row above the conversation.
            insertTextAtCaret(`${action.url} `);
            break;
          case 'text-snippet-chip':
            // "PEGADO" chip — long pasted text becomes an expandable,
            // removable .txt attachment to keep the bar clean.
            handlePasteCaptureActionRef.current('attach_document', analyzePastedContent(action.text),
              action.text === text ? 'text/plain' : undefined);
            break;
          case 'rich-html': {
            // Word / Google Docs rich paste → sanitized Markdown that
            // preserves bold, lists and tables. Falls back to plain text.
            let content = '';
            try { content = htmlToMarkdown(action.html); } catch { content = ''; }
            if (!content.trim()) content = action.plainText || '';
            content = content.trim();
            if (!content) break;
            if (content.length > LONG_PASTE_CHIP_THRESHOLD) {
              handlePasteCaptureActionRef.current('attach_document', analyzePastedContent(content));
            } else {
              insertTextAtCaret(content);
            }
            break;
          }
          default:
            break;
        }
      }
      return;
    }

    // ─── Files present — ingest ─────────────────────────────────────
    const { accepted, rejected } = validateBatch(files, {
      existingCount: uploadedFilesRef.current.length,
      existingMediaCount: uploadedFilesRef.current.filter(isMediaUpload).length,
    });
    if (rejected.length > 0) {
      const grouped = rejected.reduce<Record<string, number>>((acc, r) => {
        acc[r.reason] = (acc[r.reason] || 0) + 1;
        return acc;
      }, {});
      Object.entries(grouped).forEach(([reason, n]) => {
        toast.error(n > 1 ? `${reason} (${n} archivos)` : reason);
      });
    }
    if (accepted.length > 0) {
      // Source-channel taxonomy: synthesized "pasted-…" filename means
      // an image blob arrived without a name (clipboard image, screenshot).
      const isImageOnly = accepted.every(f =>
        f.type.startsWith('image/') && /^pasted-/.test(f.name),
      );
      const channel = isImageOnly ? 'paste-image' : 'paste-files';
      logIngest({
        source: channel,
        count: accepted.length,
        total_bytes: accepted.reduce((s, f) => s + f.size, 0),
        rejected_count: rejected.length,
        rejected_codes: rejected.map(r => r.code),
        had_text: !!text,
      });
      // Prevent default so the OS file path string doesn't get pasted
      // as text next to the file. Then handle text ourselves if present.
      if ('preventDefault' in e) e.preventDefault();
      // Finder/Explorer copies carry the file name(s) as text/plain — don't echo them.
      const acceptedNames = new Set(accepted.map(f => f.name));
      const echoesNames = !!text && text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        .every(line => acceptedNames.has(line) || acceptedNames.has(line.split(/[\\/]/).pop() || ''));
      if (text && !echoesNames) insertTextAtCaret(text);
      handleAndUploadFiles(filesToFileList(accepted), channel);
    }
  }, [handleAndUploadFiles, insertTextAtCaret]);

  const handleTextareaPaste = React.useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    handleClipboardPaste(e);
    window.requestAnimationFrame(resizeComposerTextarea);
    window.setTimeout(resizeComposerTextarea, 0);
  }, [handleClipboardPaste, resizeComposerTextarea]);

  // Document-level paste listener — catches pastes when the textarea
  // isn't focused (e.g., user paste into the canvas while reading a
  // previous message). Matches Slack/Discord UX.
  React.useEffect(() => {
    if (studio) return
    const onDocPaste = (e: ClipboardEvent) => {
      // CRITICAL: skip if the React onPaste handler on the textarea
      // already handled this event — `defaultPrevented` is set by the
      // React handler when it ingests files. Without this guard the
      // same screenshot ends up duplicated (React handler + document
      // handler both ingest it).
      if (e.defaultPrevented) return;
      // Also skip when the focused element is one of OUR textareas —
      // even if the React handler decided not to preventDefault (pure
      // text paste), we don't want the doc-level handler stealing it.
      const target = e.target as HTMLElement | null;
      if (target && (target as HTMLTextAreaElement) === textareaRef.current) return;
      // Only act as a fallback when no other editable field has focus, so a
      // screenshot pasted into the edit-message textarea, a dialog input or a
      // contenteditable is never stolen into the composer.
      if (target instanceof Element && (
        (target as HTMLElement).isContentEditable ||
        target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
      )) return;

      const cd = e.clipboardData;
      if (!cd) return;
      const hasFile =
        (cd.files && cd.files.length > 0) ||
        (cd.items && Array.from(cd.items).some(i => i.kind === 'file'));
      if (!hasFile) return;
      handleClipboardPaste(e);
    };
    document.addEventListener('paste', onDocPaste);
    return () => document.removeEventListener('paste', onDocPaste);
  }, [handleClipboardPaste, studio]);

  const returningReader = useReviewedReadings(queueOwnerId, currentChatId, {
    projectId: currentChat?.projectId,
    relatedProjectId: currentChat?.project?.id,
    workspaceId: codeWorkspace?.projectId,
  })
  const readerFindRef = React.useRef<FindInReader | null>(null)
  const readerSession = useReaderBrowserSession(queueOwnerId, currentChatId, readerOpen || (computerPanelOpen && readerVisit))
  const activeQueueChatId = currentChat?.id ?? unboundComposerChatId;
  const activeQueue = React.useMemo(() => queueSnapshot.filter(item =>
    item.ownerId === queueOwnerId && (item.chatId === activeQueueChatId || (!currentChatId && item.chatId === null && item.paused))),
    [queueSnapshot, queueOwnerId, activeQueueChatId, currentChatId])
  const queuedCount = activeQueue.length
  const pausedQueue = activeQueue.some(item => item.paused)
  const unconfirmedQueue = activeQueue.find(item => item.paused && item.dispatching)
  const peerQueue = peerQueues?.owner === queueOwnerId && (peerQueues.chats.has(activeQueueChatId) || (!currentChatId && peerQueues.chats.has(null)))
  const reviewOnly = peerQueues?.owner === queueOwnerId && !peerQueues.coordinated
  const peerNotice = reviewOnly ? "queuePeerUnverified" : "queuePeer"
  const localQueueReview = reviewOnly && !peerQueue && !unconfirmedQueue && activeQueue.some(item => item.paused && !item.tabLease)
  // Orphans from an unfinished previous visit can only be reviewed on home.
  // Never adopt a null row into a new conversation.
  const reviewQueueChatId = !currentChatId && activeQueue.some(item => item.chatId === null && item.paused)
    ? null : activeQueueChatId
  const queuedDisplayMessages = React.useMemo(() => {
    if (!activeQueue.length) return []
    const project = (chatId: string | null) => projectQueuedComposerMessages({
      items: activeQueue, ownerId: queueOwnerId, chatId,
      messages: currentChat?.messages ?? EMPTY_CHAT_MESSAGES,
    })
    return currentChatId ? project(currentChatId) : [...project(null), ...project(activeQueueChatId)]
  }, [activeQueue, currentChat?.messages, currentChatId, activeQueueChatId, queueOwnerId])

  const pauseQueuedMessage = React.useCallback((id: string) => {
    const entry = pendingMsgQueueRef.current.find(item => item.id === id);
    if (!entry) return;
    entry.paused = true;
    persistComposerQueue();
    syncQueuedCount()
    setQueueHydrationVersion(version => version + 1);
  }, [persistComposerQueue, syncQueuedCount]);

  // A retry is admitted by the server for one completed attempt. Reserve
  // its own chat synchronously while asking, then pass the receipt to the
  // existing background poll. A hidden chat can pick up that receipt later.
  const retryHost = React.useMemo<TaskRetryHost | null>(() => {
    const chatId = currentChatId
    const ownerId = queueOwnerId
    if (!chatId || !ownerId) return null
    return { ownerId, chatId, reserve(taskId, messageId) {
      const chat = currentChatRef.current
      if (ownerId !== queueOwnerRef.current || chatId !== currentChatIdRef.current ||
          chat?.id !== chatId || isCurrentChatStreaming || sendInFlightChatsRef.current.has(chatId) ||
          agentTaskRecoveryControllersRef.current.has(chatId) || activeLocalJobChatIdsRef.current.has(chatId) ||
          localJobControllersRef.current.has(chatId) || taskRetryLocksRef.current.has(chatId)) return null
      const messages = chat.messages || []
      const index = findRecoveredAgentAssistantIndex(messages, { chatId, taskId })
      if (index < 0 || messages[index].id !== messageId) return null
      const lock = Symbol()
      taskRetryLocksRef.current.set(chatId, lock)
      markLocalJobBusy(chatId)
      const owns = () => taskRetryLocksRef.current.get(chatId) === lock && ownerId === queueOwnerRef.current
      return {
        release() {
          if (!owns()) return
          taskRetryLocksRef.current.delete(chatId)
          markLocalJobIdle(chatId)
        },
        follow(jobId, after = 0) {
          if (!owns()) return false
          taskRetryLocksRef.current.delete(chatId)
          terminalAgentTaskIdsByChatRef.current.get(chatId)?.delete(taskId)
          manualTaskTargetsRef.current.set(chatId, { taskId, jobId, after, messageId })
          agentTaskIdsByChatRef.current.set(chatId, taskId)
          if (currentChatIdRef.current === chatId) setAgentTaskRecoveryHydrationNonce(value => value + 1)
          return true
        },
      }
    } }
  }, [currentChatId, isCurrentChatStreaming, markLocalJobBusy, markLocalJobIdle, queueOwnerId])

  const researchActions = React.useMemo(() => {
    const inConversation = () => Boolean(queueOwnerId && currentChatId && queueOwnerRef.current === queueOwnerId
      && currentChatIdRef.current === currentChatId && !isUnboundComposerQueueChatId(currentChatId))
    return {
      scope: workspaceScope,
      followUp: (prompt: string) => {
        if (!inConversation()) return false
        setInput(previous => previous.endsWith(prompt) ? previous : previous ? previous + "\n\n" + prompt : prompt)
        setActiveSearchActivityId(null)
        requestAnimationFrame(() => { if (inConversation()) textareaRef.current?.focus() })
        return true
      },
      create: (request: ResearchArtifactRequest) => {
        const chat = currentChatRef.current
        if (!inConversation() || !chat?.id || chat.id !== currentChatId) {
          toast.error("Vuelve a abrir la investigación desde su conversación.")
          return false
        }
        const issue = researchArtifactIssue(request)
        if (issue) {
          toast.error(issue)
          return false
        }
        const latch = sendInFlightChatsRef.current
        if (isCurrentChatStreaming || activeLocalJobChatIdsRef.current.has(chat.id) || latch.has(chat.id)
          || isUploading || pendingMsgQueueRef.current.some(item => item.ownerId === queueOwnerId && item.chatId === chat.id)) {
          toast.info("Termina los envíos pendientes en este chat antes de crear el archivo.")
          return false
        }
        latch.add(chat.id)
        setActiveSearchActivityId(null)
        void addMessage(researchArtifactLabel(request), [], chat, false, "doc", {
          researchArtifact: request, preserveComposerAttachments: true, idempotencyKey: safeUUID(),
        }).then(started => {
          if (!started && inConversation()) toast.error("Revisa la conversación antes de crear el archivo.")
        }).catch(() => {
          if (inConversation()) toast.error("No se pudo iniciar la creación del archivo.")
        }).finally(() => latch.delete(chat.id))
        return true
      },
    }
  }, [workspaceScope, queueOwnerId, currentChatId, isCurrentChatStreaming, isUploading, setActiveSearchActivityId, addMessage])
  const adoptUnboundQueueForChat = React.useCallback((
    previousChatId: string | null | undefined,
    nextChatId: string | null | undefined,
  ) => {
    if (!queueOwnerId || queueOwnerRef.current !== queueOwnerId || !previousChatId || !nextChatId) return false
    const adopted = adoptUnboundComposerQueueItems(
      pendingMsgQueueRef.current, nextChatId, previousChatId, queueOwnerId, false,
    )
    if (!adopted.changed) return false
    pendingMsgQueueRef.current = adopted.items
    void persistComposerQueue()
    syncQueuedCount()
    setQueueHydrationVersion(version => version + 1)
    return true
  }, [persistComposerQueue, queueOwnerId, syncQueuedCount])
  adoptUnboundQueueForChatRef.current = adoptUnboundQueueForChat

  const previousQueueScope = React.useRef({ owner: queueOwnerId, chat: currentChatId })
  React.useLayoutEffect(() => {
    const previous = previousQueueScope.current
    previousQueueScope.current = { owner: queueOwnerId, chat: currentChatId }
    if (previous.owner !== queueOwnerId || (previous.chat !== null && currentChatId === null)) {
      rotateUnboundComposerChatId()
    }
  }, [currentChatId, queueOwnerId, rotateUnboundComposerChatId])

  function bindCreatedChat(id: string, temporaryId: string | null = null, background = false) {
    if (!queueOwnerId || queueOwnerRef.current !== queueOwnerId || !isUnboundComposerQueueChatId(currentChatId)) return
    if (!background) {
      bindChat(id, temporaryId)
      if (chatDraft.adoptTemporary(temporaryId || null, id)) {
        uploadVisit.adopt(temporaryId || null, id)
        composerSkills.bind(id, temporaryId || null)
        if (temporaryId && currentChatIdRef.current === temporaryId) returningReader.confirmTemporary(temporaryId, id)
      }
      bindSourcesChat(id, temporaryId || currentChatId)
    }
    adoptUnboundQueueForChat(temporaryId || currentChatId || unboundComposerChatId, id)
  }

  // Hydrate tasks that the user explicitly queued while another turn was
  // running. Unlike a plain ref, this survives refreshes and browser restarts.
  React.useEffect(() => {
    if (hydratedQueueOwnerRef.current && hydratedQueueOwnerRef.current !== queueOwnerId) {
      // Drop browser subscriptions on an identity change. This does not
      // issue a server cancellation on behalf of the new account.
      for (const controller of localJobControllersRef.current.values()) controller.abort()
      for (const controller of agentTaskRecoveryControllersRef.current.values()) controller.abort()
      localJobControllersRef.current.clear()
      agentTaskRecoveryControllersRef.current.clear()
      manualTaskTargetsRef.current.clear()
      taskRetryLocksRef.current.clear()
      terminalAgentTaskIdsByChatRef.current.clear()
      agentTaskRecoveryWakeKeysRef.current.clear()
      agentTaskIdsByChatRef.current.clear()
      activeLocalJobChatIdsRef.current.clear()
      currentAgentTaskIdRef.current = null
      searchAbortControllerRef.current = null
      setIsWebSearching(false)
      syncActiveLocalJobs()
    }
    if (!queueOwnerId) {
      pendingMsgQueueRef.current = [];
      queueDrainClaimsRef.current.clear();
      hydratedQueueOwnerRef.current = "";
      syncQueuedCount();
      setQueueHydrationVersion((version) => version + 1);
      return;
    }
    if (hydratedQueueOwnerRef.current !== queueOwnerId) {
      pendingMsgQueueRef.current = []
      queueDrainClaimsRef.current.clear()
      syncQueuedCount()
    }
    hydratedQueueOwnerRef.current = queueOwnerId
    const session = openComposerQueueSession({
      ownerId: queueOwnerId,
      onPeers(chats, coordinated) {
        if (queueSessionRef.current === session && queueOwnerRef.current === queueOwnerId) {
          setPeerQueues({ owner: queueOwnerId, chats, coordinated })
        }
      },
      onInvalidate(ids) {
        if (queueSessionRef.current !== session || queueOwnerRef.current !== queueOwnerId) return
        pendingMsgQueueRef.current = pendingMsgQueueRef.current.filter(row => !ids.has(row.id))
        syncQueuedCount()
        setQueueHydrationVersion(version => version + 1)
      },
      onRestore(items) {
        if (queueSessionRef.current !== session || queueOwnerRef.current !== queueOwnerId) return
        const byId = new Map([...items, ...pendingMsgQueueRef.current].map(item => [item.id, item]))
        pendingMsgQueueRef.current = Array.from(byId.values())
        syncQueuedCount()
        setQueueHydrationVersion((version) => version + 1)
      },
    })
    queueSessionRef.current = session
    return () => {
      session.close()
      if (queueSessionRef.current === session) queueSessionRef.current = null
    }
  }, [queueOwnerId, syncQueuedCount, syncActiveLocalJobs]);

  async function confirmDelivery(item: PersistedComposerQueueItem, result: Delivery, signal: AbortSignal) {
    const session = queueSessionRef.current
    const live = pendingMsgQueueRef.current.find(row => row.id === item.id)
    if (!session || !live || !item.chatId) return false
    const current = () => !signal.aborted && queueSessionRef.current === session &&
      live.ownerId === queueOwnerRef.current && live.chatId === currentChatIdRef.current &&
      live.ownerId === item.ownerId && live.chatId === item.chatId &&
      live.idempotencyKey === item.idempotencyKey && live.msg === item.msg &&
      live.paused === true && live.dispatching === true && !queueDrainClaimsRef.current.has(live.id) &&
      pendingMsgQueueRef.current.includes(live) && Boolean(installQueueDelivery(currentChatRef.current, item, result))
    return session.confirm(live, current, () => {
      pendingMsgQueueRef.current = pendingMsgQueueRef.current.filter(row => row !== live)
      setCurrentChat(prev => queueOwnerRef.current === item.ownerId ?
        installQueueDelivery(prev, item, result) ?? prev : prev)
      syncQueuedCount()
      setQueueHydrationVersion(version => version + 1)
      toast.success(tComposer("queueDelivered"))
    })
  }

  const restoreLastQueuedMessage = React.useCallback(() => {
    const chatId = reviewQueueChatId;
    const index = editableQueueIndex(pendingMsgQueueRef.current, queueOwnerRef.current, chatId, queueDrainClaimsRef.current);
    if (index < 0) return;
    const [item] = pendingMsgQueueRef.current.splice(index, 1);
    if (!item) return;
    if (item.paused) {
      // A later message must not jump ahead while the first is in the composer.
      const following = pendingMsgQueueRef.current.find(next =>
        next.ownerId === item.ownerId && next.chatId === chatId && !queueDrainClaimsRef.current.has(next.id))
      if (following) following.paused = true
    }
    persistComposerQueue();
    syncQueuedCount();
    setQueueHydrationVersion((version) => version + 1);
    // Merge with what the user is composing right now instead of overwriting
    // it: the queued message goes first, the in-progress draft after it.
    const currentDraft = inputRef.current ?? "";
    const nextInput = currentDraft.trim() ? `${item.msg}\n\n${currentDraft}` : item.msg;
    inputRef.current = nextInput;
    setInput(nextInput);
    chatDraft.save(nextInput);
    const currentFiles = uploadedFilesRef.current || [];
    const seenFileIds = new Set<string>();
    const mergedFiles = [...(item.files || []), ...currentFiles].filter((file: any) => {
      const id = resolveUploadFileId(file);
      if (!id) return true;
      if (seenFileIds.has(id)) return false;
      seenFileIds.add(id);
      return true;
    });
    uploadedFilesRef.current = mergedFiles;
    setUploadedFiles(mergedFiles);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }, [chatDraft, reviewQueueChatId, persistComposerQueue, setUploadedFiles, syncQueuedCount]);

  const removeLastQueuedMessage = React.useCallback(() => {
    const chatId = reviewQueueChatId;
    const index = editableQueueIndex(pendingMsgQueueRef.current, queueOwnerRef.current, chatId, queueDrainClaimsRef.current);
    if (index < 0) return;
    pendingMsgQueueRef.current.splice(index, 1);
    persistComposerQueue();
    syncQueuedCount();
    setQueueHydrationVersion((version) => version + 1);
    toast.success("Tarea quitada de la cola");
  }, [reviewQueueChatId, persistComposerQueue, syncQueuedCount]);

  // ────────────────────────────────────────────────────────────
  // Sidebar auto-collapse — when the user turns on any composer tool
  // (connectors, web search, image/video/thesis, Voice Studio, etc.)
  // we collapse the left rail for a cleaner workspace. Never auto-
  // reopen; the user restores it via the floating PanelLeftOpen chip.
  // ────────────────────────────────────────────────────────────
  const { open: sidebarOpen, setOpen: setSidebarOpen, isMobile: isSidebarMobile, openMobile: sidebarOpenMobile, setOpenMobile: setSidebarOpenMobile } = useSidebar();

  // ────────────────────────────────────────────────────────────
  // Tool activation → auto-collapse the OUTER (visible) sidebar.
  //
  // useSidebar() resolves to the single AppShell provider, so the
  // header trigger, nav sheet and auto-collapse all point at the same
  // visible sidebar. This is especially important on iOS: duplicate
  // sidebar sheets can leave overlays that swallow taps.
  //
  // Hardening notes:
  //   · Edge-triggered via a ref so deactivating a tool does NOT
  //     re-fire the collapse; reopening the sidebar remains a user
  //     action.
  //   · All mutable bits that the effect reads from are funnelled
  //     through one derived boolean so the dependency array stays
  //     tight and React doesn't retrigger on unrelated renders.
  //   · Mobile viewports are a no-op — the outer sidebar there is a
  //     sheet, collapsing is meaningless.
  //   · Guarded for SSR / non-browser environments.
  // ────────────────────────────────────────────────────────────
  const prevAnyToolActiveRef = React.useRef<boolean>(false);
  const sidebarDraftRef = React.useRef(draftScope)
  const anyToolActive =
    !!isWebSearchActive ||
    chatType === "thesis" ||
    chatType === "image" ||
    chatType === "video" ||
    !!showAudioPanel ||
    !!isSpotifyActive ||
    !!isImageGenerationActive ||
    !!isVideoGenerationActive ||
    !!isComputerUseActive ||
    !!isGmailActive ||
    !!isGoogleCalendarActive ||
    !!isGoogleDriveActive ||
    !!isWordConnectorActive ||
    !!isExcelConnectorActive;
  React.useEffect(() => {
    const navigated = sidebarDraftRef.current !== draftScope
    sidebarDraftRef.current = draftScope
    if (!navigated && !isSidebarMobile && anyToolActive && !prevAnyToolActiveRef.current) {
      setSidebarOpen(false);
    }
    prevAnyToolActiveRef.current = anyToolActive;
  }, [draftScope, anyToolActive, isSidebarMobile, setSidebarOpen]);

  // ────────────────────────────────────────────────────────────
  // Resizable split — chat ↔ right panel (Word/Excel/preview).
  // Ratio is the LEFT pane's width as a percentage. Persisted in
  // localStorage across sessions, defaults to 50/50. Dragging is
  // constrained by real pixel minimums so neither chat nor preview can
  // collapse into an unusable strip.
  // ────────────────────────────────────────────────────────────
  const SPLIT_STORAGE_KEY = 'siraGPT-split-ratio';
  const SPLIT_LEFT_MIN_PX = 420;
  const SPLIT_RIGHT_MIN_PX = 460;
  const SEARCH_ACTIVITY_RIGHT_MIN_PX = 480;
  const SEARCH_ACTIVITY_RIGHT_MAX_PX = 640;
  const SPLIT_MIN_RATIO = 34;
  const SPLIT_MAX_RATIO = 66;
  const [splitRatio, setSplitRatio] = React.useState<number>(50);
  const [customSplit, setCustomSplit] = React.useState(false);
  const [isDraggingSplit, setIsDraggingSplit] = React.useState(false);
  const splitContainerRef = React.useRef<HTMLDivElement | null>(null);

  // Hydrate from localStorage after mount to avoid SSR/CSR mismatch.
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
      const n = raw ? parseFloat(raw) : NaN;
      if (!Number.isNaN(n)) {
        setCustomSplit(true);
        setSplitRatio(Math.max(SPLIT_MIN_RATIO, Math.min(SPLIT_MAX_RATIO, n)));
      }
    } catch { /* storage unavailable — stick with default */ }
  }, []);

  const clampSplitRatio = React.useCallback((pct: number, containerWidth?: number) => {
    const width = containerWidth || splitContainerRef.current?.getBoundingClientRect().width || 0;
    if (width <= 0) return Math.max(SPLIT_MIN_RATIO, Math.min(SPLIT_MAX_RATIO, pct));

    const leftMinPct = (SPLIT_LEFT_MIN_PX / width) * 100;
    const rightMinPct = (SPLIT_RIGHT_MIN_PX / width) * 100;
    const min = Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, leftMinPct));
    const max = Math.max(min, Math.min(SPLIT_MAX_RATIO, 100 - rightMinPct));
    return Math.max(min, Math.min(max, pct));
  }, []);

  const startSplitDrag = React.useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingSplit(true);
    const onMove = (ev: MouseEvent) => {
      const el = splitContainerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setCustomSplit(true);
      setSplitRatio(clampSplitRatio(pct, rect.width));
    };
    const onUp = () => {
      setIsDraggingSplit(false);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      try { localStorage.setItem(SPLIT_STORAGE_KEY, String(splitRatioRef.current)); } catch { /* ignore */ }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [clampSplitRatio]);

  const resetSplitRatio = React.useCallback(() => {
    const next = clampSplitRatio(50);
    setCustomSplit(true);
    setSplitRatio(next);
    try { localStorage.setItem(SPLIT_STORAGE_KEY, String(next)); } catch { /* ignore */ }
  }, [clampSplitRatio]);

  // Mirror ratio into a ref so the mouseup handler closure (set up
  // at drag-start) can read the latest value without restarting the
  // effect on every ratio change.
  const splitRatioRef = React.useRef(splitRatio);
  React.useEffect(() => { splitRatioRef.current = splitRatio; }, [splitRatio]);

  const composerPreviewSiblings: AttachmentLike[] = React.useMemo(
    () => uploadedFiles.map((f: any) => toDocumentViewerAttachmentWithProgress(f, uploadProgress)),
    [uploadedFiles, uploadProgress],
  );
  const composerPreviewAttachment = React.useMemo<AttachmentLike | null>(() => {
    if (composerPreviewIndex === null) return null;
    return composerPreviewSiblings[composerPreviewIndex] || null;
  }, [composerPreviewIndex, composerPreviewSiblings]);

  const openComposerDocumentPreview = React.useCallback((index: number) => {
    const file = uploadedFiles[index];
    if (!file) return;
    if (file.status === "uploading" || !canOpenComposerPreview({
      id: resolveUploadFileId(file),
      status: file.status,
    })) return;
    setSplitViewContent(null);
    setDocumentPreviewUrl(null);
    setSidePreviewAttachment(null);
    setSidePreviewSiblings([]);
    setActiveSearchActivityId(null);
    setSplitRatio((current) => {
      const balanced = current < 40 || current > 62 ? 48 : current;
      try { localStorage.setItem(SPLIT_STORAGE_KEY, String(balanced)); } catch { /* ignore */ }
      return balanced;
    });
    setComposerPreviewIndex(index);
  }, [setActiveSearchActivityId, uploadedFiles]);
  const handleComposerAttachmentPreview = React.useCallback((
    _attachment: AttachmentLike,
    _siblings: AttachmentLike[],
    index: number,
  ) => {
    openComposerDocumentPreview(index);
  }, [openComposerDocumentPreview]);

  React.useEffect(() => {
    if (composerPreviewIndex === null) return;
    if (composerPreviewIndex >= uploadedFiles.length) {
      setComposerPreviewIndex(uploadedFiles.length > 0 ? uploadedFiles.length - 1 : null);
    }
  }, [composerPreviewIndex, uploadedFiles.length]);

  function activeComposerTools() {
    return [
      (isImageGenerationActive || chatType === "image") && "image",
      (isVideoGenerationActive || chatType === "video") && "video",
      isMusicGenerationActive && "music", isVoiceGenerationActive && "voice",
      isGmailActive && "gmail", isGoogleCalendarActive && "calendar", isGoogleDriveActive && "drive",
      isSpotifyActive && "spotify", isComputerUseActive && "computer", chatType === "thesis" && "thesis",
      isWordConnectorActive && "word", isExcelConnectorActive && "excel",
    ].filter(Boolean).join(",")
  }

  // ── Slash-command dispatcher ───────────────────────────────────────────
  const handleSend = async () => {
    const turnSession = authSessionSignal()
    const queuedSend = queuedComposerSendRef.current;
    queuedComposerSendRef.current = null;
    if (queuedSend && (queuedSend.chatId !== currentChatId || (queueOwnerId && queuedSend.ownerId !== queueOwnerId))) return
    // Decision replies also borrow the send routine but have no durable
    // queue entry. Never allocate a lease or keep results for those replies.
    const tracked = queuedSend && queueDrainClaimsRef.current.has(queuedSend.id) &&
      pendingMsgQueueRef.current.includes(queuedSend) ? queuedSend : undefined
    if (tracked) queuedSendSucceededRef.current.set(tracked.id, false)
    if (!tracked && peerQueue) {
      toast.info(tComposer(peerNotice))
      return
    }
    const foreground = activeComposerTools()
    const choices: QueuedTurnChoices = queuedSend ? (queuedSend.choices || {}) : {
      accessRevision: composerRevision(queueOwnerId),
      workspaceMode: workspaceChoice || undefined,
      webSearchMode: isWebSearchActive ? "dedicated" : undefined,
      workMode: isWorkModeActive || undefined,
      skills: composerSkills.selectedNames,
      pinnedAppIds: appPins.pinnedAppIds,
      foreground,
    }
    // A different connector may be active when a turn reaches the front.
    // Pause for review before switching the destination of a queued action.
    if (queuedSend && ((choices.foreground || "") !== foreground ||
        !sameComposerRevision(queueOwnerId, choices.accessRevision))) return
    const pickedSkills = choices.skills || []
    const queuedSkills = queuedSend ? pickedSkills : undefined
    const markQueuedSendSucceeded = () => {
      if (tracked) queuedSendSucceededRef.current.set(tracked.id, true)
    };
    let composerFiles = queuedSend
      ? [...queuedSend.files]
      : uploadedFilesRef.current.length > 0
        ? [...uploadedFilesRef.current]
        : [...uploadedFiles];
    // Normalize before trim so zero-width chars don't sneak past the
    // "is it empty?" check, and so we can warn on catastrophic pastes.
    const normalized = normalizeChatInput(queuedSend?.msg ?? inputRef.current);
    if (shouldWarnUser(normalized)) {
      toast.error(tComposer("inputTooLong", { limit: MAX_CHAT_INPUT_CHARS }), { duration: 4500 })
      return
    }
    const rawMsg = normalized.value.trim();
    if (!rawMsg && composerFiles.length === 0) return;

    // A selected excerpt is data for one explicit text answer. Keep it out
    // of media detection, commands, mentions and the durable composer queue.
    const quote = !queuedSend && codingQuote.quote
    if (quote) {
      const target = currentChat
      if (!target || target.id !== quote.chatId || currentChatIdRef.current !== target.id ||
        quote.userId !== user?.id || codeWorkspace?.projectId !== quote.projectId) {
        toast.error(tQuote("changed"))
        return
      }
      if (isCurrentChatStreaming || isCurrentChatLocalJobBusy || sendInFlightChatsRef.current.has(target.id)) {
        toast.info(tQuote("wait"))
        return
      }
      if (foreground || chatType !== "text" || composerFiles.length || isUploading || replyImageTarget ||
          choices.webSearchMode || choices.workMode || pickedSkills.length || selectedMentionIds.length ||
          parseSlashPrefix(rawMsg) || target.customGptId || target.customGpt?.id) {
        toast.info(tQuote("other"))
        return
      }
      const request = quoteQuestion(quote, inputRef.current, {
        instruction: tQuote("instruction"), local: tQuote("local"), saved: tQuote("saved"),
      })
      if (!request) { toast.info(tQuote("length")); return }
      if (!codingQuote.take()) { toast.error(tQuote("changed")); return }
      sendInFlightChatsRef.current.add(target.id)
      inputRef.current = ""
      setInput("")
      chatDraft.clear()
      try {
        const confirmed = await addMessage(request, [], target, false, "text", {
          answerOnly: true, codeReviewProjectId: quote.projectId, workspaceMode: "chat",
          accessRevision: choices.accessRevision, idempotencyKey: "chat-send-" + safeUUID(),
        })
        if (!confirmed && currentChatIdRef.current === target.id) toast.info(tQuote("failed"))
      } catch {
        if (currentChatIdRef.current === target.id) toast.error(tQuote("failed"))
      } finally { sendInFlightChatsRef.current.delete(target.id) }
      return
    }

    // Decide on the submitted message. An edited or abandoned draft must
    // never leave the manual search switch on for a later turn.
    const slash = parseSlashPrefix(rawMsg)
    // Find in the visible article before any routing, queueing or draft
    // clearing. Never interpret a previously queued send as a local command.
    if (!queuedSend && !slash && !codingView && !foreground && chatType === "text" &&
        !composerFiles.length && !isUploading && !replyImageTarget && !choices.webSearchMode &&
        !choices.workMode && !pickedSkills.length && !selectedMentionIds.length &&
        !currentChat?.customGptId && !currentChat?.customGpt?.id) {
      const term = currentPageFind(rawMsg)
      if (term !== null) {
        if (turnSession.aborted || currentChatIdRef.current !== currentChatId || queueOwnerRef.current !== queueOwnerId ||
            (currentChat?.userId && currentChat.userId !== queueOwnerId) || studio || chatDecisionRequest ||
            document.querySelector("dialog[open], [aria-modal=true]:not([data-state=closed]), [role=dialog][data-state=open]")) return
        if (!readerOpen || !readerFindRef.current?.(queueOwnerId, currentChatId, term)) {
          toast.info(tSourceBrowser("findFromChat"))
        }
        return
      }
    }
    const researchCommand = slash?.command === "research"
    const goalCommand = slash?.command === "goal"
    const summarizing = slash?.command === "summarize"
    const readerLinks = choices.webSearchMode === "dedicated" ? readSourceLines(rawMsg) : []
    const selectedReaderTurn = readerLinks.length > 0
    const webDeclined = declinesWebSearch(rawMsg)
    if (webDeclined && !queuedSend && !selectedReaderTurn) choices.webSearchMode = undefined
    if (selectedReaderTurn) {
      if (composerFiles.length || foreground || chatType === "computer-use" || (!queuedSend && replyImageTarget)) {
        toast.error(tComposer("sourceConflict"))
        return
      }
      if (shouldWarnUser(normalized) || readerLinks.length > READER_SELECTION_MAX || readerLinks.some(link => !publicLink(link))) {
        toast.error(tComposer(shouldWarnUser(normalized) ? "sourceLength" : readerLinks.length > READER_SELECTION_MAX
          ? "sourceLimit" : "sourceInvalid"))
        return
      }
    }
    const wantsDesktop = !webDeclined && !researchCommand && !summarizing && !selectedReaderTurn && requestsInteractiveComputer(rawMsg)
    if (!slash && !queuedSend && !choices.webSearchMode && !choices.workMode && !foreground && !wantsDesktop &&
        composerFiles.length === 0 && detectComposerAutoMode(rawMsg)?.mode === "web_search") {
      choices.webSearchMode = "dedicated"
    }
    const turnPermission = readComposerPermission(queueOwnerId)
    const publicSearchAllowed = !webDeclined && turnPermission !== "workspace" && !composerDisablesAgentic(turnPermission, queueOwnerId)
    if (!slash && choices.webSearchMode === "dedicated" && !publicSearchAllowed) {
      toast.info("Los ajustes de este turno no permiten búsquedas externas.")
      return
    }
    const turnWebSearch = choices.webSearchMode === "dedicated" && !wantsDesktop && !slash
    const inlineWebLookup = turnWebSearch && composerFiles.length === 0
    const turnRevision = choices.accessRevision || composerRevision(queueOwnerId)
    const dispatchSession = queueSessionRef.current
    const onLaunchReceipt: SaveQueuedLaunch | undefined = tracked ? async launch => {
      const current = () => queueSessionRef.current === dispatchSession &&
        tracked.ownerId === queueOwnerRef.current && tracked.chatId === currentChatIdRef.current &&
        queueDrainClaimsRef.current.has(tracked.id) && pendingMsgQueueRef.current.includes(tracked) &&
        sameComposerRevision(tracked.ownerId, turnRevision)
      return Boolean(dispatchSession && current() && await dispatchSession.recordLaunch(tracked, launch, current) && current())
    } : undefined
    const allowTaskWorker = supportsBackgroundTask(turnPermission, queueOwnerId) && !inlineWebLookup

    // If a send is already being processed FOR THIS CHAT, ignore accidental
    // double-submit. Keyed per chat so a stream running in another chat never
    // blocks sending here. The per-message idempotency key below handles retry
    // safety once the send payload has been built.
    // A free-standing first turn owns the provisional ID of this visit.
    // Reusing a sentinel here would park the first message of a second chat
    // behind a different chat's stream, before a server ID could be created.
    const sendLatchKey = currentChat?.id ?? unboundComposerChatId;
    const isBusy = isCurrentChatStreaming
      || currentChat?.id?.startsWith("temp-chat-")
      || isCurrentChatLocalJobBusy
      || isUploading
      || sendInFlightChatsRef.current.has(sendLatchKey);

    const command = slash ? planCommand(slash, {
      attachments: composerFiles.length,
      custom: Boolean(currentChat?.customGptId || currentChat?.customGpt?.id),
      otherTool: !!foreground || chatType === "computer-use" || selectedReaderTurn || (!queuedSend && !!replyImageTarget),
      coding: choices.workspaceMode === "coding",
      selectedSkills: pickedSkills.length > 0,
      hasAnswer: Boolean(currentChat?.messages?.some(row => row.role === "ASSISTANT" && row.content?.trim())),
      waiting: !!isBusy, publicSearch: publicSearchAllowed, background: allowTaskWorker,
    }) : null
    if (command?.problem) {
      toast.info(command.problem)
      return
    }

    const mentionPayload = resolveMentionedApps(rawMsg, queuedSend ? [] : selectedMentionIds, mentionHealthById, undefined, mentionRegistryIds)
    if (mentionPayload.needsConnect[0]) {
      toast.message(MENTION_COPY.connectPrompt(mentionPayload.needsConnect[0].name))
    }
    if (mentionPayload.unavailable[0] && mentionPayload.connectedAppIds.length === 0 && mentionPayload.needsConnect.length === 0) {
      toast.message(MENTION_COPY.unavailableDetail(mentionPayload.unavailable[0].name))
    }

    const fileHold = composerFileHold(composerFiles, !queuedSend && isUploading);
    if (fileHold) {
      if (fileHold === "failedAttachments" || fileHold === "missingAttachments") toast.error(tComposer(fileHold));
      else toast.info(tComposer(fileHold), { duration: 2600 });
      return;
    }

    const msg = command?.prompt || rawMsg || buildFileOnlyPrompt(composerFiles);
    const codingIntent = detectCodingIntent(msg, {
      hasWorkspace: Boolean(codeWorkspace),
      hasAttachments: composerFiles.length > 0,
      modality: isImageGenerationActive || chatType === 'image' ? 'image'
        : isVideoGenerationActive || chatType === 'video' ? 'video'
          : isVoiceGenerationActive ? 'voice' : isMusicGenerationActive ? 'music' : null,
    });
    // Account authorization uses the canonical chat stream, including chats with no project.
    // It never creates a software folder or opens the generic computer-use task lane.
    const githubConnectionRequest = composerFiles.length === 0
      && !isImageGenerationActive && chatType !== 'image' && !isVideoGenerationActive && chatType !== 'video'
      && !isVoiceGenerationActive && !isMusicGenerationActive
      && !isWordConnectorActive && !isExcelConnectorActive && !isGmailActive
      && !isGoogleCalendarActive && !isGoogleDriveActive && !isSpotifyActive && !isComputerUseActive
      && !slash && !selectedReaderTurn && isExplicitGithubConnectRequest(msg);
    const codingWorkspace = !researchCommand && !summarizing && (!goalCommand || choices.workspaceMode === "coding") && choices.workspaceMode !== "chat" && !turnWebSearch && !githubConnectionRequest && codingIntent.active && !isWordConnectorActive && !isExcelConnectorActive
      && !isGmailActive && !isGoogleCalendarActive && !isGoogleDriveActive && !isSpotifyActive && !isComputerUseActive;
    // A turn about a recording — the attached audio/video, or this chat's
    // latest media batch («quiero la transcripción de este video», «resume la
    // clase», «ponlo en word») — is decided here, before any tool mode or
    // classifyIntent: it runs on the durable agent-task media branch, never on
    // video generation, Voz/Música or the image-only toast. Gmail, Calendar,
    // Drive, Spotify and Computer own their turn: with one of them active a
    // message never borrows the last recording.
    const connectorOwnsTurn = isGmailActive || isGoogleCalendarActive || isGoogleDriveActive
      || isSpotifyActive || isComputerUseActive || selectedReaderTurn;
    const mediaFollowupFiles = !researchCommand && !summarizing && !codingWorkspace && composerFiles.length === 0
      ? resolveMediaFollowupFiles(msg, currentChat?.messages || []).filter(() => !connectorOwnsTurn)
      : [];
    const mediaUnderstandingTurn = !researchCommand && !codingWorkspace
      && (mediaFollowupFiles.length > 0 || isMediaUnderstandingTurn(msg, composerFiles));
    // Capture the visible document before a busy chat queues this turn. New
    // attachments win; Word/Excel connectors keep their own open document.
    const sandboxDecision = researchCommand || summarizing || codingWorkspace || isWordConnectorActive || isExcelConnectorActive || selectedReaderTurn
      ? { route: null, attachments: [] }
      : resolveDocumentSandboxAdmission(msg, {
        attachments: composerFiles,
        historyAttachments: historyDocumentAttachments(currentChat?.messages || []),
        previewAttachments: queuedSend ? [] : [documentPreviewUrl, composerPreviewAttachment, sidePreviewAttachment].filter(Boolean),
      });
    const shouldUseAcademicSearch = researchCommand || (!slash && !selectedReaderTurn && !codingWorkspace &&
      !wantsDesktop && !foreground && !mediaUnderstandingTurn && !sandboxDecision.route &&
      shouldUseDedicatedAcademicSearch(msg, {
        attachmentCount: composerFiles.length,
        customGptId: currentChat?.customGptId,
        customGpt: currentChat?.customGpt,
      }))
    if (shouldUseAcademicSearch) {
      const issue = publicSearchAllowed ? researchQueryIssue(msg) : "Los ajustes de este turno no permiten búsquedas externas."
      if (issue) { toast.info(issue); return }
    }
    const fileKey = (composerFiles.length ? composerFiles : sandboxDecision.attachments)
      .map((file: any) => documentEditReference(file) || resolveUploadFileId(file) || file?.id || file?.name || file?.originalName || "")
      .filter(Boolean)
      .sort()
      .join(",");
    // A deliberately repeated prompt during another turn is a new message.
    const sendKey = `${sendLatchKey}:${selectedModel || "model"}:${msg}:${fileKey}${isBusy ? `:${safeUUID()}` : ""}`;
    const nowForSendKey = Date.now();
    inFlightSendKeysRef.current.forEach((entry, key) => {
      if (nowForSendKey - entry.startedAt > 120_000) inFlightSendKeysRef.current.delete(key);
    });
    if (inFlightSendKeysRef.current.has(sendKey)) {
      return;
    }
    const idempotencyKey = queuedSend?.idempotencyKey || `chat-send-${safeUUID()}`;
    inFlightSendKeysRef.current.set(sendKey, { startedAt: nowForSendKey, idempotencyKey });
    if (!queuedSend && githubConnectionRequest) {
      githubChatConnect.reserve(rawMsg);
    }

    // A media turn never uses the active premium tool, so it is never blocked by it.
    const activeFreePreviewTool = isFreePlan && !mediaUnderstandingTurn
      ? (isImageGenerationActive || chatType === 'image')
        ? 'Imágenes'
        : (isVideoGenerationActive || chatType === 'video')
          ? 'Video'
          : isVoiceGenerationActive
            ? 'Voz'
            : isMusicGenerationActive
              ? 'Música'
              : chatType === 'thesis'
                ? 'Tesis'
                : null
      : null;

    if (activeFreePreviewTool) {
      setSubscribeOpen(true);
      toast.info(`${activeFreePreviewTool} está en vista previa para usuarios FREE. Sube de plan para usarla.`, {
        duration: 3800,
      });
      track("premium_tool_preview.blocked_send", {
        tool: activeFreePreviewTool.toLowerCase(),
        plan: currentPlan,
      });
      inFlightSendKeysRef.current.delete(sendKey);
      return;
    }

    // Capture the user's intent to send BEFORE the busy-queue branch
    // so queued messages count toward the same funnel as immediately-
    // sent ones. Properties stay non-PII: only the shape of the
    // message (length, attachments) and the routing context (model).
    track("chat.message_sent", {
      text_length: rawMsg.length,
      has_text: rawMsg.length > 0,
      attachment_count: composerFiles.length,
      model: selectedModel || null,
    });

    if (isBusy) {
      // An auto-drained item is still claimed in the durable queue. If the
      // chat became busy between scheduling and execution, leave that item in
      // place instead of enqueueing a duplicate with the same idempotency key.
      if (queuedSend) {
        queuedSendSucceededRef.current.delete(queuedSend.id);
        inFlightSendKeysRef.current.delete(sendKey);
        return;
      }
      // Park the message — we'll drain the queue once the busy flags
      // flip back to idle (see the useEffect watching busy state).
      if (pendingMsgQueueRef.current.length >= 50) {
        toast.error("Hay 50 mensajes pendientes. Espera a que se procesen antes de enviar otro.");
        inFlightSendKeysRef.current.delete(sendKey);
        return;
      }
      const sandboxFromComposer = composerFiles.length > 0
        && sandboxDecision.attachments.length > 0
        && sandboxDecision.attachments.every(item => composerFiles.includes(item));
      let queuedDocEditTarget: PersistedComposerQueueItem["documentEditTarget"];
      let queueFiles: unknown[]
      try {
        queueFiles = composerFiles.length ? composerFiles : snapshotDocumentEditTargets(sandboxDecision.attachments)
        if (sandboxDecision.route === "edit") {
          queuedDocEditTarget = {
            fileIds: collectDocumentEditReferences(sandboxDecision.attachments),
            // Keep a pinned preview fixed. Only an implicit history follow-up
            // may advance to the copy delivered by the preceding edit.
            followLatest: sandboxDecision.attachments.length === 0,
            attachmentIds: sandboxFromComposer ? collectDocumentEditReferences(composerFiles) : [],
          }
        }
      } catch {
        toast.error(tComposer("queueIncomplete"))
        inFlightSendKeysRef.current.delete(sendKey)
        return
      }
      const queuedItem = createPersistedComposerQueueItem({
        id: `queued-${safeUUID()}`,
        ownerId: queueOwnerId || "__session__",
        chatId: activeQueueChatId,
        msg: slash ? rawMsg : msg,
        files: queueFiles,
        idempotencyKey,
        choices,
        documentEditTarget: queuedDocEditTarget,
      });
      // Never submit a partial instruction or quietly drop an attachment.
      if (queuedItem.paused || queuedItem.files.length !== queueFiles.length || queuedItem.msg !== (slash ? rawMsg : msg)) {
        toast.error(tComposer("queueIncomplete"))
        inFlightSendKeysRef.current.delete(sendKey)
        return
      }
      if (pickedSkills.length) composerSkills.consume()
      pendingMsgQueueRef.current.push(queuedItem);
      void persistComposerQueue().then(saved => {
        if (!saved && queueOwnerRef.current === queuedItem.ownerId && pendingMsgQueueRef.current.includes(queuedItem)) {
          toast.warning(tComposer("queueLocal"))
        }
      })
      setQueueHydrationVersion((version) => version + 1);
      syncQueuedCount();
      if (!queuedSend) { inputRef.current = ""; setInput(""); }
      if (!queuedSend) chatDraft.clear();
      if (!queuedSend) uploadedFilesRef.current = [];
      if (!queuedSend) setUploadedFiles([]);
      if (!queuedSend) attachmentHashesRef.current.clear();
      const now = Date.now();
      queueBurstTimestampsRef.current = queueBurstTimestampsRef.current.filter(t => now - t < 5000);
      queueBurstTimestampsRef.current.push(now);
      // Only surface the toast when the user actually triggers the
      // "3+ in 5s" burst condition — otherwise a single queued message
      // during a long stream would nag them.
      if (queueBurstTimestampsRef.current.length >= 3 && pendingMsgQueueRef.current.length === 1) {
        toast.info("Procesando tus mensajes…", { duration: 2500 });
      }
      inFlightSendKeysRef.current.delete(sendKey);
      return;
    }

    // Accept busy follow-ups before waiting on the image catalog.
    let imageModelForSendOverride: string | undefined;
    if ((isImageGenerationActive || chatType === 'image') && !mediaUnderstandingTurn) {
      const selectedImageModelForSend = selectedImageModel?.trim();
      let activeImageModel: any = null;
      try {
        activeImageModel = await resolveFreshActiveImageModel(selectedImageModelForSend);
      } catch (error: any) {
        console.warn('No se pudo refrescar el catalogo de modelos de imagen:', error?.message || error);
      }

      if (!activeImageModel?.name) {
        setIsImageGenerationActive(true);
        setChatType('image');
        toast.error('Activa un modelo de imagen en Admin Models antes de generar.');
        inFlightSendKeysRef.current.delete(sendKey);
        return;
      }

      imageModelForSendOverride = String(activeImageModel.name).trim();
      if (imageModelForSendOverride !== selectedImageModelForSend) {
        setSelectedImageModel(imageModelForSendOverride);
        toast.info(`El modelo seleccionado ya no esta activo. Usare ${brandModelLabel(activeImageModel)}.`);
      }
    }

    const queuedDocTarget = queuedSend?.documentEditTarget;
    if (sandboxDecision.route === "edit" || sandboxDecision.route === "clarify" || queuedDocTarget) {
      if (!queuedSend) { inputRef.current = ""; setInput(""); }
      setSelectedMentionIds([]);
      setMentionMenuOpen(false);
      setMentionTrigger(null);
      setMentionSearchQuery("");
      if (!queuedSend) chatDraft.clear();
      if (!queuedSend) uploadedFilesRef.current = [];
      if (!queuedSend) setUploadedFiles([]);
      if (!queuedSend) attachmentHashesRef.current.clear();
      const documentPreflight = new AbortController();
      let documentChatId = currentChat?.id || null;
      let createdDocumentChatId: string | null = null;
      intentAbortControllerRef.current = documentPreflight;
      sendInFlightChatsRef.current.add(sendLatchKey);
      setSendingChatId(currentChat?.id || null);
      setIsSending(true);
      try {
        if (!queuedDocTarget && sandboxDecision.route === "clarify") throw new DocumentSandboxClientError("E_EDIT_AMBIGUOUS");
        if (!sameComposerRevision(queueOwnerId, turnRevision)) throw new DocumentSandboxClientError("E_PLAN_GATE")
        const targetAttachments = queuedDocTarget
          ? queuedDocTarget.fileIds.map((id) => ({ id }))
          : sandboxDecision.attachments;
        const sandboxFromComposer = composerFiles.length > 0
          && sandboxDecision.attachments.length > 0
          && sandboxDecision.attachments.every((item) => composerFiles.includes(item));
        const sandboxFromHistory = !sandboxFromComposer && sandboxDecision.attachments.length === 0;
        const editOptions = queuedDocTarget
          ? {
              followLatest: queuedDocTarget.followLatest,
              attachmentIds: queuedDocTarget.attachmentIds,
              userFiles: queuedDocTarget.attachmentIds.length ? composerFiles : [],
              fromQueue: Boolean(queuedSend),
            }
          : {
              followLatest: sandboxFromHistory,
              attachmentIds: sandboxFromComposer ? collectDocumentEditReferences(composerFiles) : [],
              userFiles: sandboxFromComposer ? composerFiles : [],
              fromQueue: Boolean(queuedSend),
            };
        if (await startDocumentSandbox(msg, targetAttachments, idempotencyKey, documentPreflight.signal, (chatId) => {
          bindCreatedChat(chatId);
          documentChatId = chatId;
          createdDocumentChatId = chatId;
          sendInFlightChatsRef.current.add(chatId);
          if (intentAbortControllerRef.current === documentPreflight) setSendingChatId(chatId);
        }, editOptions, onLaunchReceipt)) markQueuedSendSucceeded();
      } catch (error) {
        const busyConflict = Boolean(
          queuedSend
          && (
            (error as any)?.code === "DOCUMENT_EDIT_BUSY"
            || (error as any)?.errorData?.error === "DOCUMENT_EDIT_BUSY"
            || (error as any)?.errorData?.code === "DOCUMENT_EDIT_BUSY"
          ),
        );
        if (busyConflict && queuedSend) {
          // After a launch has a stream ID, even a 409 can identify our own
          // in-flight edit. Keep the reservation and let the queue offer GET
          // verification. Only a pre-launch conflict may be deferred.
          if (!tracked || tracked.launch === undefined) queuedSendSucceededRef.current.delete(queuedSend.id);
        } else if (!documentPreflight.signal.aborted) {
          toast.error(error instanceof Error && error.message ? error.message : "No se pudo iniciar la edición del documento. El original no se modificó.");
        }
        if (!queuedSend && !turnSession.aborted && queueOwnerRef.current === queueOwnerId &&
            (currentChatIdRef.current ?? unboundComposerChatIdRef.current) === (documentChatId ?? sendLatchKey)) {
          inputRef.current = msg;
          setInput(msg);
          uploadedFilesRef.current = composerFiles;
          setUploadedFiles(composerFiles);
        }
      } finally {
        inFlightSendKeysRef.current.delete(sendKey);
        sendInFlightChatsRef.current.delete(sendLatchKey);
        if (createdDocumentChatId) sendInFlightChatsRef.current.delete(createdDocumentChatId);
        if (intentAbortControllerRef.current === documentPreflight) {
          intentAbortControllerRef.current = null;
          setIsSending(false);
          setSendingChatId(null);
        }
      }
      return; // No silent fallback to the legacy document editor or another provider.
    }

    // Handle rewrite request
    if (selectedWordText) {
      setIsRewriting(true);
      if (!queuedSend) { inputRef.current = ""; setInput(""); }


      try {
        let accumulatedContent = '';
        const streamId = safeUUID();

        await apiClient.generateWordStream(
          {
            provider: selectProvider,
            model: selectedModel,
            prompt: msg,
            chatId: currentChat?.id,
            streamId,
            mode: 'rewrite',
            selectedText: selectedWordText,
          },
          (chunk) => {
            accumulatedContent += chunk;
          },
          () => {
            // Stream is complete, clean up the response and replace the text
            if (wordConnectorRef.current) {
              // Remove surrounding quotes if AI added them
              let cleanedContent = accumulatedContent.trim();
              if ((cleanedContent.startsWith('"') && cleanedContent.endsWith('"')) ||
                (cleanedContent.startsWith("'") && cleanedContent.endsWith("'"))) {
                cleanedContent = cleanedContent.slice(1, -1);
              }
              wordConnectorRef.current.replaceSelection(cleanedContent);
            }
            setIsRewriting(false);
            setSelectedWordText(null); // Clear the selection display
            toast.success('Text has been rewritten.');
          },
          (error) => {
            console.error('Rewrite error:', error);
            toast.error(error.message || 'Failed to rewrite text.');
            setIsRewriting(false);
          }
        );
        markQueuedSendSucceeded();
      } catch (error: any) {
        console.error('Rewrite error:', error);
        toast.error(error?.message || 'Failed to rewrite text.');
        setIsRewriting(false);
      } finally {
        inFlightSendKeysRef.current.delete(sendKey);
      }
      return; // Stop further execution
    }
    let filesToSend = composerFiles.length ? [...composerFiles] : mediaFollowupFiles;
    const imageAttachments = filesToSend.filter((file: any) =>
      String(file?.type || file?.mimeType || "").startsWith("image/"),
    );
    if (imageAttachments.length > 0) {
      const wantsTranscription = looksLikeTranscriptionRequest(msg);
      const weakOcr = imageAttachments.some((file: any) =>
        isWeakOcrText(file?.extractedText, file?.ocr?.confidence),
      );
      if (wantsTranscription || weakOcr) {
        try {
          filesToSend = await enrichImageFilesWithClientOcr(filesToSend, {
            prompt: msg,
            force: wantsTranscription,
          });
        } catch { /* client OCR is best-effort before the model answers */ }
      }
    }
    const replyTargetSnapshot = queuedSend ? null : replyImageTarget;
    const targetVideoDurationSnapshot = targetVideoDurationSeconds;
    const markedImage = filesToSend.find((file: any) => file?.editRegion);
    const imageEditTarget = markedImage ? {
      fileId: String(markedImage.fileId || markedImage.id),
      operation: 'edit' as const,
      selection: { kind: 'box', ...markedImage.editRegion },
      ...(replyTargetSnapshot ? { replyToImage: true } : {}),
    } : (replyTargetSnapshot?.intent === 'edit' && replyTargetSnapshot.fileId ? {
      fileId: String(replyTargetSnapshot.fileId),
      operation: 'edit' as const,
      replyToImage: true,
    } : undefined);
    if (replyTargetSnapshot && replyTargetSnapshot.fileId && !filesToSend.some((file: any) => String(file?.fileId || file?.id || '') === String(replyTargetSnapshot.fileId))) {
      filesToSend = [
        {
          id: replyTargetSnapshot.fileId,
          fileId: replyTargetSnapshot.fileId,
          name: replyTargetSnapshot.name || 'Imagen.png',
          originalName: replyTargetSnapshot.name || 'Imagen.png',
          type: 'image/png',
          mimeType: 'image/png',
          url: replyTargetSnapshot.url,
          preview: replyTargetSnapshot.url,
          status: 'completed',
        },
        ...filesToSend,
      ];
    }
    // Consume the admitted turn's chips with its text, before slow intent
    // routing. A queued replay carries its own snapshot, never live picks.
    if (!queuedSend && pickedSkills.length) composerSkills.consume()
    if (!queuedSend) { inputRef.current = ""; setInput(""); }
    if (!queuedSend) { setReplyImageTarget(null); setTargetVideoDurationSeconds(null); }
    setSelectedMentionIds([]);
    setMentionMenuOpen(false);
    setMentionTrigger(null);
    setMentionSearchQuery("");
    // The message is on its way — drop the saved draft so the next
    // visit to this chat starts with a clean composer instead of
    // re-showing the text the user just sent.
    if (!queuedSend) chatDraft.clear();
    if (!queuedSend) uploadedFilesRef.current = [];
    if (!queuedSend) setUploadedFiles([]);
    if (!queuedSend) attachmentHashesRef.current.clear();

    const isNewChat = !currentChat;
    let chatToUpdate = currentChat;
    const provisionalChatId = sendLatchKey;

    // Handle Word Connector - generate content directly to editor
    if (isWordConnectorActive) {
      try {
        setIsGeneratingWord(true);

        // Create or get chat (IMPORTANT: do NOT trigger generic AI generation here)
        let activeChat = currentChat;
        if (!activeChat) {
          const newChat = await createNewChat('text', msg, undefined, {
            skipInitialProcessing: true,
            onCreated: id => bindCreatedChat(id),
            isWordConnectorChat: true
          });
          activeChat = newChat || currentChat;

          if (activeChat?.id) {
            await selectChat(activeChat.id);
          }
        }

        // Add user message to chat for display
        const userMessage = {
          id: `msg-user-${Date.now()}`,
          chatId: activeChat?.id || '',
          role: 'USER' as const,
          content: msg,
          timestamp: new Date().toISOString(),
          files: snapshotComposerFilesForMessage(filesToSend),
        };

        // Update chat with user message
        setCurrentChat(prevChat => {
          if (!prevChat && activeChat) {
            return { ...activeChat, messages: [userMessage] };
          }
          if (prevChat) {
            const updatedMessages = [...(prevChat.messages || []), userMessage];
            return { ...prevChat, messages: updatedMessages };
          }
          return prevChat;
        });

        const streamId = safeUUID();
        let accumulatedContent = '';

        // Stream AI response for Word document using dedicated endpoint
        await apiClient.generateWordStream(
          {
            provider: selectProvider,
            model: selectedModel,
            prompt: msg,
            chatId: activeChat?.id,
            files: collectUploadFileIds(filesToSend),
            streamId,
          },
          (chunk) => {
            accumulatedContent += chunk;
            // Update Word editor in real-time
            if (wordConnectorRef.current) {
              wordConnectorRef.current.updateContent(accumulatedContent);
            }
          },
          () => {
            setIsGeneratingWord(false);
            toast.success('Documento generado exitosamente');
            // Final update
            if (wordConnectorRef.current && accumulatedContent) {
              wordConnectorRef.current.updateContent(accumulatedContent);
            }
            // Add AI response message to chat for display
            const aiMessage = {
              id: `msg-ai-${Date.now()}`,
              chatId: activeChat?.id || '',
              role: 'ASSISTANT' as const,
              content: 'Documento generado en el editor de Word',
              timestamp: new Date().toISOString(),
            };
            setCurrentChat(prevChat => {
              if (!prevChat || prevChat.id !== activeChat?.id) return prevChat;
              const updatedMessages = [...(prevChat.messages || []), aiMessage];
              return { ...prevChat, wordContent: accumulatedContent, messages: updatedMessages };
            });
            // Refresh chat to get updated messages from database
            if (activeChat?.id) {
              setTimeout(() => {
                selectChat(activeChat.id);
              }, 500);
            }
          },
          (error) => {
            setIsGeneratingWord(false);
            console.error('Word generation error:', error);
            toast.error(error.message || 'Error al generar documento');
          }
        );
        markQueuedSendSucceeded();
      } catch (error: any) {
        setIsGeneratingWord(false);
        console.error('Word Connector error:', error);
        toast.error(error?.message || 'Error al generar documento');
      } finally {
        inFlightSendKeysRef.current.delete(sendKey);
      }
      return; // IMPORTANT: Stop execution here - no other API calls should be made
    }

    // Handle Excel Connector - generate content directly into the Syncfusion Spreadsheet
    if (isExcelConnectorActive) {
      try {
        setIsGeneratingExcel(true);

        // Create or get chat (IMPORTANT: do NOT trigger generic AI generation here)
        let activeChat = currentChat;
        if (!activeChat) {
          const newChat = await createNewChat('text', msg, undefined, {
            skipInitialProcessing: true,
            onCreated: id => bindCreatedChat(id),
            isExcelConnectorChat: true
          });
          activeChat = newChat || currentChat;

          if (activeChat?.id) {
            await selectChat(activeChat.id);
          }
        }

        // Add user message to chat for display
        const userMessage = {
          id: `msg-user-${Date.now()}`,
          chatId: activeChat?.id || '',
          role: 'USER' as const,
          content: msg,
          timestamp: new Date().toISOString(),
          files: snapshotComposerFilesForMessage(filesToSend),
        };

        setCurrentChat(prevChat => {
          if (!prevChat && activeChat) {
            return { ...activeChat, messages: [userMessage] };
          }
          if (prevChat) {
            const updatedMessages = [...(prevChat.messages || []), userMessage];
            return { ...prevChat, messages: updatedMessages };
          }
          return prevChat;
        });

        // Generate Excel using simple POST request (no streaming)
        const response = await apiClient.generateExcel({
          provider: selectProvider,
          model: selectedModel,
          prompt: msg,
          chatId: activeChat?.id,
          files: collectUploadFileIds(filesToSend),
        });
        markQueuedSendSucceeded();

        setIsGeneratingExcel(false);

        try {
          const parsedResponse = response.data;
          devLog('Parsed Excel response:', parsedResponse);

          // Check if response has both workbook and actions (chart support)
          let workbookData = parsedResponse;
          let chartActions = [];

          if (parsedResponse.workbook && parsedResponse.actions) {
            // New format with chart actions
            workbookData = parsedResponse.workbook;
            chartActions = parsedResponse.actions;
            devLog('Chart actions detected:', chartActions);
          }

          if (excelConnectorRef.current) {
            excelConnectorRef.current.loadWorkbook(workbookData, chartActions);

            if (chartActions.length > 0) {
              toast.success(`Excel generated with ${chartActions.length} chart(s)!`);
            } else {
              toast.success('Excel generated successfully');
            }
          } else {
            console.error('Excel connector ref is not available');
            toast.error('Excel connector not ready');
          }

          // Add AI response message to chat for display
          const aiMessage = {
            id: `msg-ai-${Date.now()}`,
            chatId: activeChat?.id || '',
            role: 'ASSISTANT' as const,
            content: 'Excel generated in spreadsheet editor',
            timestamp: new Date().toISOString(),
          };
          setCurrentChat(prevChat => {
            if (!prevChat || prevChat.id !== activeChat?.id) return prevChat;
            const updatedMessages = [...(prevChat.messages || []), aiMessage];
            return { ...prevChat, excelContent: parsedResponse, messages: updatedMessages };
          });

          if (activeChat?.id) {
            setTimeout(() => {
              selectChat(activeChat.id);
            }, 500);
          }
        } catch (e) {
          console.error('Failed to process Excel response', e);
          toast.error('Failed to load generated Excel');
        }
      } catch (error: any) {
        setIsGeneratingExcel(false);
        console.error('Excel Connector error:', error);
        toast.error(error?.message || 'Failed to generate Excel');
      } finally {
        inFlightSendKeysRef.current.delete(sendKey);
      }

      return;
    }

    // Handle thesis type early - before adding optimistic messages
    // This ensures proper chat creation and message sync for new thesis chats
    if (chatType === 'thesis' && isNewChat) {
      try {
        const topics = msg.split(',').map(t => t.trim()).filter(t => t.length > 0);
        if (topics.length >= 1) {
          // For new thesis chats, create directly without optimistic messages
          // createNewChat will handle chat creation and message setup properly
          const newChat = await createNewChat('thesis', msg, undefined, { idempotencyKey });
          if (newChat?.id) {
            markQueuedSendSucceeded();
            // Select the newly created chat to show messages properly
            setTimeout(async () => {
              await selectChat(newChat.id);
            }, 300);
          }
        } else {
          toast.error('Please provide at least 1 research topic for thesis generation.\n\nExample: "Artificial Intelligence in Healthcare" or "AI in Healthcare, ML Ethics"');
        }
        inFlightSendKeysRef.current.delete(sendKey);
        return;
      } catch (error: any) {
        console.error('Thesis generation error:', error);
        toast.error(error?.message || 'Thesis generation failed. Please try again.');
        inFlightSendKeysRef.current.delete(sendKey);
        return;
      }
    }

    // A sticky Video / Voz / Música chip never claims a media turn: it goes
    // to handleAgentTask below (shouldStartAgenticLoopImmediately).
    if ((isVideoGenerationActive || chatType === 'video') && !mediaUnderstandingTurn) {
      isGeneratingVideoRef.current = true;
      isVideoGenerationActiveRef.current = true;
      setIsVideoGenerationActive(true);
      setChatType('video');
    }

    if (isVoiceGenerationActive && !mediaUnderstandingTurn) {
      isGeneratingVoiceRef.current = true;
      setIsGeneratingVoice(true);
      setIsVoiceGenerationActive(true);
      try {
        await handleVoiceGeneration(msg, filesToSend);
        markQueuedSendSucceeded();
      } finally {
        isGeneratingVoiceRef.current = false;
        setIsGeneratingVoice(false);
        setIsVoiceGenerationActive(true);
        inFlightSendKeysRef.current.delete(sendKey);
      }
      return;
    }

    if (isMusicGenerationActive && !mediaUnderstandingTurn) {
      isGeneratingMusicRef.current = true;
      setIsGeneratingMusic(true);
      setIsMusicGenerationActive(true);
      try {
        await handleMusicGeneration(msg, filesToSend);
        markQueuedSendSucceeded();
      } finally {
        isGeneratingMusicRef.current = false;
        setIsGeneratingMusic(false);
        setIsMusicGenerationActive(true);
        inFlightSendKeysRef.current.delete(sendKey);
      }
      return;
    }

    const deterministicAgenticIntent = classifyIntentFastPath(msg);
    // Image-only turns ("resolver", "resuelve esta derivada", "¿qué dice esta
    // imagen?") need VISION, which lives only in the plain /api/ai/generate
    // path. The queued agent loop has no vision and stalls blind on the image.
    // So even when the TEXT alone classifies as an agentic intent (e.g.
    // "derivada" → math, "imagen" → image), keep image-only turns out of the
    // agent loop entirely — the vision path reads the image and responds.
    const imageOnlyTurn = isImageOnlyAttachmentTurn(filesToSend);
    const hasDedicatedConnector = isGmailActive
      || isGoogleCalendarActive
      || isGoogleDriveActive
      || isSpotifyActive
      || isComputerUseActive
      || isWordConnectorActive
      || isExcelConnectorActive;
    const hasMediaGenerator = isImageGenerationActive
      || isVoiceGenerationActive
      || isMusicGenerationActive
      || isVideoGenerationActive;
    // Word/Excel connector generation already returned above. Explicit edits
    // were admitted before those returns so they cannot be skipped here.
    const documentSandboxRoute = researchCommand || summarizing || codingWorkspace ? null : resolveDocumentSandboxAdmission(msg, { attachments: filesToSend }).route;
    if (!hasMediaGenerator && (documentSandboxRoute === "edit" || documentSandboxRoute === "clarify")) {
      const documentPreflight = new AbortController();
      let documentChatId = currentChat?.id || null;
      let createdDocumentChatId: string | null = null;
      intentAbortControllerRef.current = documentPreflight;
      sendInFlightChatsRef.current.add(sendLatchKey);
      setSendingChatId(currentChat?.id || null);
      setIsSending(true);
      try {
        // The old classifier is broader than an editing authorization (it
        // even matches discussion). Clarify instead of invoking its editor.
        if (documentSandboxRoute === "clarify") throw new DocumentSandboxClientError("E_EDIT_AMBIGUOUS");
        if (!sameComposerRevision(queueOwnerId, turnRevision)) throw new DocumentSandboxClientError("E_PLAN_GATE")
        if (await startDocumentSandbox(msg, filesToSend, idempotencyKey, documentPreflight.signal, (chatId) => {
          bindCreatedChat(chatId);
          documentChatId = chatId;
          createdDocumentChatId = chatId;
          sendInFlightChatsRef.current.add(chatId);
          if (intentAbortControllerRef.current === documentPreflight) setSendingChatId(chatId);
        }, { attachmentIds: collectDocumentEditReferences(filesToSend), followLatest: false,
          userFiles: filesToSend, fromQueue: Boolean(queuedSend) }, onLaunchReceipt)) markQueuedSendSucceeded();
      } catch (error) {
        if (!documentPreflight.signal.aborted) {
          toast.error(error instanceof Error && error.message ? error.message : "No se pudo iniciar la edición del documento. El original no se modificó.");
        }
        // Preserve the user's draft when preflight rejects a model, permission or input.
        if (!queuedSend && !turnSession.aborted && queueOwnerRef.current === queueOwnerId &&
            (currentChatIdRef.current ?? unboundComposerChatIdRef.current) === (documentChatId ?? sendLatchKey)) {
          inputRef.current = msg;
          setInput(msg);
          uploadedFilesRef.current = filesToSend;
          setUploadedFiles(filesToSend);
        }
      } finally {
        inFlightSendKeysRef.current.delete(sendKey);
        sendInFlightChatsRef.current.delete(sendLatchKey);
        if (createdDocumentChatId) sendInFlightChatsRef.current.delete(createdDocumentChatId);
        if (intentAbortControllerRef.current === documentPreflight) {
          intentAbortControllerRef.current = null;
          setIsSending(false);
          setSendingChatId(null);
        }
      }
      return; // No silent fallback to the legacy document editor or another provider.
    }
    const shouldUseWorkModeAgent = !summarizing && choices.workMode === true && !turnWebSearch
      && !hasDedicatedConnector
      && !hasMediaGenerator
      && shouldRouteWorkModePromptThroughAgentTask(msg, filesToSend);
    // A chosen URL is a bounded read. Do not forward an attachment's
    // question, a coding prompt or a custom assistant's input to indexes.
    // Explicit edits and ambiguous legacy edit classifications returned above;
    // remaining document questions retain their existing retrieval path.
    // Pure image-analysis turns are still kept out of the queued path because
    // vision runs through /api/ai/generate.
    const shouldStartAgenticLoopImmediately = goalCommand || shouldUseWorkModeAgent
      || mediaUnderstandingTurn
      || (deterministicAgenticIntent
        && ['web_search', 'agent_task', 'math', 'viz', 'chart', 'ppt'].includes(deterministicAgenticIntent)
        && !imageOnlyTurn
        // Same gate as the semantic switch below: no-file analytical turns
        // (web lookups, formulas, charts) belong on the RELIABLE inline
        // /generate agentic loop, not the durable queued path. Without this,
        // the deterministic fast-path queued "busca en la web…" style prompts
        // straight into the agent-task pipeline and the chat froze on
        // "Analizando solicitud" whenever the worker/relay hiccupped.
        && shouldRouteTextPromptThroughAgenticRuntime(msg, filesToSend));
    const shouldStartAgenticLoopForCurrentMessage = !(turnWebSearch && !filesToSend.length) && allowTaskWorker && !githubConnectionRequest && !codingWorkspace && shouldStartAgenticLoopImmediately && !shouldUseAcademicSearch && (!summarizing || mediaUnderstandingTurn);

    if (shouldStartAgenticLoopForCurrentMessage) {
      sendInFlightChatsRef.current.add(sendLatchKey);
      try {
        if (await handleAgentTask(msg, filesToSend, { userMessageAlreadyAdded: false, idempotencyKey, queuedSkills, turnRevision, onLaunchReceipt })) markQueuedSendSucceeded();
      } finally {
        sendInFlightChatsRef.current.delete(sendLatchKey);
        inFlightSendKeysRef.current.delete(sendKey);
        if (queueOwnerRef.current === queueOwnerId && pendingMsgQueueRef.current.some(row => row.chatId === sendLatchKey)) {
          setQueueHydrationVersion(version => version + 1)
        }
      }
      return;
    }

    if (sendInFlightChatsRef.current.has(sendLatchKey)) return;
    sendInFlightChatsRef.current.add(sendLatchKey);
    let createdRealChatId: string | null = null;

    // Research owns one question/answer pair from the first frame through
    // the final save receipt. Avoid creating a second assistant placeholder.
    if (shouldUseAcademicSearch) {
      const controller = new AbortController()
      const allowed = () => queueOwnerRef.current === queueOwnerId && !!queueOwnerId &&
        sameComposerRevision(queueOwnerId, turnRevision) && !controller.signal.aborted
      let target = currentChatId
      let started = false
      const releaseCreation = () => {
        if (intentAbortControllerRef.current === controller) {
          intentAbortControllerRef.current = null
          setIsSending(false)
          setSendingChatId(null)
        }
      }
      try {
        if (!allowed()) return
        if (!target) {
          intentAbortControllerRef.current = controller
          setSendingChatId(null)
          setIsSending(true)
          const created = await createNewChat("text", msg, [], {
            idempotencyKey, skipInitialProcessing: true,
            shouldSelect: () => allowed() && currentChatIdRef.current === currentChatId,
            onCreated: id => bindCreatedChat(id), pinnedAppIds: choices.pinnedAppIds || [],
          })
          releaseCreation()
          if (!allowed()) return
          target = created?.id || null
          if (!target) throw new Error("chat_unavailable")
        }
        if (localJobControllersRef.current.has(target)) return
        started = true
        markLocalJobBusy(target, controller)
        if (await runAcademicSearch({ chatId: target, query: msg, turn: idempotencyKey, controller, catalog: researchCommand })) {
          markQueuedSendSucceeded()
        }
      } catch {
        if (allowed()) toast.error("No se pudo iniciar la búsqueda. Revisa tu conexión.")
      } finally {
        releaseCreation()
        if (target && started) markLocalJobIdle(target, controller)
        if (!started && !queuedSend && !controller.signal.aborted && currentChatIdRef.current === currentChatId &&
            queueOwnerRef.current === queueOwnerId) setInput(previous => previous || rawMsg)
        sendInFlightChatsRef.current.delete(sendLatchKey)
        inFlightSendKeysRef.current.delete(sendKey)
      }
      return
    }

    // Optimistically add the user message to the UI immediately.
    const userMessage = {
      id: `msg-user-${Date.now()}`,
      chatId: currentChat?.id || provisionalChatId,
      role: 'USER' as const,
      content: msg,
      timestamp: new Date().toISOString(),
      files: snapshotComposerFilesForMessage(filesToSend),
      metadata: JSON.stringify({ idempotencyKey }),
    };
    const assistantPlaceholder = {
      id: `msg-assistant-processing-${Date.now()}`,
      chatId: currentChat?.id || provisionalChatId,
      role: 'ASSISTANT' as const,
      content: '',
      timestamp: new Date().toISOString(),
      metadata: JSON.stringify({ idempotencyKey }),
    };

    if (isNewChat) {
      const tempChat = {
        id: userMessage.chatId,
        title: deriveSmartChatTitle(msg, filesToSend, "Nuevo chat"),
        messages: [userMessage, assistantPlaceholder],
        customGptId: null,
        customGpt: null,
      };
      chatDraft.startTemporary(tempChat.id)
      if (!queuedSend && inlineWebLookup && selectedReaderTurn && currentChatIdRef.current === null &&
          queueOwnerRef.current === queueOwnerId) returningReader.startTemporary(tempChat.id, readerLinks)
      uploadVisit.adopt(null, tempChat.id)
      setCurrentChat(tempChat as any);
      chatToUpdate = tempChat as any;
    } else {
      setCurrentChat(prevChat => {
        if (!prevChat) return prevChat;
        const updatedMessages = [...(prevChat.messages || []), userMessage, assistantPlaceholder];
        return { ...prevChat, messages: updatedMessages };
      });
    }


    const intentController = new AbortController();
    try {
      // After optimistic update, run the logic.
      // For existing chats, we pass `true` to `addMessage` to skip re-adding the user message.
      // For new chats, `createNewChat` will handle creating the chat, and the context will replace the temp chat.

      if (isGmailActive) {
        await handleGmailCommand(msg);
        markQueuedSendSucceeded();
        return;
      }
      if (isGoogleCalendarActive || isGoogleDriveActive) {
        await handleGoogleServicesCommand(msg);
        markQueuedSendSucceeded();
        return;
      }
      if (isSpotifyActive) {
        await handleSpotifyCommand(msg);
        markQueuedSendSucceeded();
        return;
      }
      if (replyTargetSnapshot?.intent === 'video') {
        isGeneratingVideoRef.current = true;
        isVideoGenerationActiveRef.current = true;
        setIsVideoGenerationActive(true);
        setChatType('video');
        try {
          await handleVideoGeneration(
            msg,
            collectUploadFileIds(filesToSend),
            filesToSend,
            targetVideoDurationSnapshot ?? replyTargetSnapshot.videoDurationSeconds ?? null,
            replyTargetSnapshot.url ? [replyTargetSnapshot.url] : undefined,
          );
          markQueuedSendSucceeded();
        } finally {
          isVideoGenerationActiveRef.current = true;
          setIsVideoGenerationActive(true);
          setChatType('video');
        }
        return;
      }
      if (isImageGenerationActive || chatType === 'image' || replyTargetSnapshot?.intent === 'edit') {
        // Even with the "Imágenes" composer mode on (it can be left sticky by
        // a previous generation), an ANALYSIS question about an image
        // ("describe esta imagen", "¿qué ves?") must go to the vision chat
        // path, not the generator — fall through to normal routing.
        if (!isImageAnalysisPrompt(msg)) {
          const delivered = await handleImageGeneration(msg, collectImageUploadFileIds(filesToSend), imageModelForSendOverride, imageEditTarget);
          if (delivered) markQueuedSendSucceeded();
          return;
        }
      }
      targetVideoDurationRef.current = targetVideoDurationSnapshot;
      if (isVideoGenerationActive || chatType === 'video') {
        isGeneratingVideoRef.current = true;
        isVideoGenerationActiveRef.current = true;
        setIsVideoGenerationActive(true);
        setChatType('video');
        try {
          await handleVideoGeneration(msg, collectUploadFileIds(filesToSend), filesToSend);
          markQueuedSendSucceeded();
        } finally {
          targetVideoDurationRef.current = null;
          isVideoGenerationActiveRef.current = true;
          setIsVideoGenerationActive(true);
          setChatType('video');
        }
        return;
      }
      if (chatType === 'thesis' && !isNewChat) {
        // Handle thesis generation for existing chats only
        // New thesis chats are handled earlier in the function
        const topics = msg.split(',').map(t => t.trim()).filter(t => t.length > 0);
        if (topics.length >= 1) {
          await addThesisMessage(topics);
          markQueuedSendSucceeded();
        } else {
          // Remove the optimistic messages since validation failed
          setCurrentChat(prevChat => {
            if (!prevChat) return prevChat;
            return {
              ...prevChat,
              messages: prevChat.messages.filter(msg =>
                msg.id !== userMessage.id && msg.id !== assistantPlaceholder.id
              )
            };
          });
          toast.error('Please provide at least 1 research topic for thesis generation.\n\nExample: "Artificial Intelligence in Healthcare" or "AI in Healthcare, Machine Learning Ethics"');
        }
        return;
      }
      if (isComputerUseActive || chatType === 'computer-use') {
        // Handle Computer Use with the hook
        let chatId = currentChat?.id;

        // If no current chat, create a new one first
        if (!chatId) {
          devLog('Creating new chat for computer use...');
          const newChat = await createNewChat('computer-use', msg);
          chatId = newChat.id;

          // Immediately select the new chat to show it in UI and wait for it to load
          devLog('Selecting newly created chat:', chatId);
          await selectChat(chatId ?? '');

          // Wait longer for UI to fully update and messages to load
          await new Promise(resolve => setTimeout(resolve, 1200));

          // Force a second selection to ensure it's properly displayed
          setTimeout(() => {
            selectChat(chatId!);
          }, 100);
        }

        devLog('Starting computer use with:', {
          task: msg,
          chatId: chatId,
          userId: user?.id
        });

        // Set up listener for extraction completion
        const handleExtractionComplete = (event: Event) => {
          const customEvent = event as CustomEvent;
          devLog('Computer Use extraction completed, refreshing chat...', customEvent.detail);

          // Force refresh the chat to show new extracted data
          if (chatId) {
            devLog('Refreshing chat with ID:', chatId);

            // Multiple refresh attempts to ensure UI updates
            selectChat(chatId);

            setTimeout(() => {
              selectChat(chatId);
            }, 500);

            setTimeout(() => {
              selectChat(chatId);
              window.dispatchEvent(new CustomEvent('chat-messages-refresh', {
                detail: { chatId: chatId }
              }));
            }, 1000);

            // Show success message
            toast.success('Computer Use completed - Chat updated!');
          }
        };

        window.addEventListener('computer-use-extraction-complete', handleExtractionComplete);

        await startComputerUse(msg, chatId, user?.id, computerUseAppMode || 'browser');
        markQueuedSendSucceeded();

        // Clean up listener
        setTimeout(() => {
          window.removeEventListener('computer-use-extraction-complete', handleExtractionComplete);
        }, 30000); // Remove after 30 seconds

        // Add reasoning steps to chat as they come in
        if (computerUseReasoning.length > 0) {
          const reasoningMessage = {
            id: `msg-computer-use-${Date.now()}`,
            chatId: currentChat?.id || provisionalChatId,
            role: 'ASSISTANT' as const,
            content: 'Computer Use Agent is working...',
            timestamp: new Date().toISOString(),
            metadata: JSON.stringify({
              type: 'computer_use_reasoning',
              reasoning: computerUseReasoning
            })
          };

          setCurrentChat(prevChat => {
            if (!prevChat) return prevChat;
            const updatedMessages = [...(prevChat.messages || []), reasoningMessage];
            return { ...prevChat, messages: updatedMessages };
          });
        }
        return;
      }



      // No tool picked, and the last answer is a picture: «quiero que sea
      // rectángulo para portada de Facebook» or «ponle sombrero» edits THAT picture.
      const followupImage = !isFreePlan && !codingWorkspace && !githubConnectionRequest && !filesToSend.length
        && isImageEditFollowup(msg)
        ? latestAnswerImage(chatToUpdate?.messages || [], chatToUpdate?.id) : null;
      if (followupImage?.fileId) {
        const delivered = await handleImageGeneration(msg, undefined, undefined, { fileId: followupImage.fileId, operation: 'edit', replyToImage: true });
        if (delivered) markQueuedSendSucceeded();
        return;
      }

      // No tool picked, and the user attached image(s) with an edit request:
      // edit directly from chat without selecting any manual tool.
      const attachedImageIds = !isFreePlan && !codingWorkspace && !githubConnectionRequest
        && filesToSend.length > 0
        && isImageOnlyAttachmentTurn(filesToSend)
        && !isImageAnalysisPrompt(msg)
        && isAttachedImageEditPrompt(msg)
        ? collectImageUploadFileIds(filesToSend)
        : [];
      if (attachedImageIds.length > 0) {
        const delivered = await handleImageGeneration(
          msg,
          attachedImageIds,
          undefined,
          { fileId: attachedImageIds[0], operation: 'edit' },
        );
        if (delivered) markQueuedSendSucceeded();
        return;
      }

      // Mark that we started handling the message so Stop button can appear immediately
      setSendingChatId(chatToUpdate?.id || userMessage.chatId || null);
      setIsSending(true);
      // Classify intent (can be aborted via Stop button)
      intentAbortControllerRef.current = intentController;

      const existingRoutingMessages = chatToUpdate?.messages || [];
      const routingMessages = existingRoutingMessages.some((message: any) => message?.id === userMessage.id)
        ? existingRoutingMessages
        : [...existingRoutingMessages, userMessage];
      const intent = codingWorkspace || githubConnectionRequest || summarizing || (turnWebSearch && !filesToSend.length) ? 'text' : await aiService.classifyIntent(
        msg,
        routingMessages,
        intentController.signal
      );

      if (turnSession.aborted || intentController.signal.aborted) return

      if (intent === 'image' || intent === 'video') {
        const hasNonImageFiles = filesToSend.some(
          (file) => !file.type?.startsWith('image/')
        );
        if (hasNonImageFiles) {
          // «haz un video más corto con este clip»: the generators only take
          // images, so a recording goes to the agent-task media branch
          // instead of being dropped. Only documents still get the toast.
          if (attachmentsBesideImagesAreMedia(filesToSend)) {
            if (await handleAgentTask(msg, filesToSend, {
              queuedSkills, turnRevision, onLaunchReceipt,
              userMessageAlreadyAdded: true,
              assistantMessageId: assistantPlaceholder.id,
              idempotencyKey,
            })) markQueuedSendSucceeded();
            return;
          }
          toast.error("Solo se permiten archivos de imagen para esta tarea.");
          // Note: The optimistic message is already shown. This is a trade-off.
          // A more complex implementation could remove the optimistic message on validation failure.
          return;
        }
      }

      let deliverySucceeded = true;
      const runContextPipeline = async (pipelineIntent: ChatIntent) => {
        if (tracked) tracked.dispatching = true
        const pins = choices.pinnedAppIds || []
        const imageSettings = selectedImageModel ? { imageModel: selectedImageModel, imageProvider: providerForSelectedImageModel(selectedImageModel), imageQuality: selectedImageQuality } : {}
        const webSearchSettings = turnWebSearch ? { webSearchMode: 'dedicated' as const } : {}
        const skillSettings = pickedSkills.length ? { skills: pickedSkills } : {}
        if (isNewChat) {
          const created = await createNewChat('text', msg, filesToSend, {
            fromComposerQueue: Boolean(tracked),
            initialIntent: pipelineIntent,
            temporaryChatId: provisionalChatId,
            onCreated: (id, background) => bindCreatedChat(id, provisionalChatId, background),
            accessRevision: turnRevision,
            workspaceMode: choices.workspaceMode,
            codingWorkspace,
            answerOnly: summarizing,
            ...imageSettings,
            ...webSearchSettings,
            ...skillSettings,
            idempotencyKey,
            pinnedAppIds: pins,
            onChatCreated: (chatId) => {
              createdRealChatId = chatId;
              sendInFlightChatsRef.current.add(chatId);
            },
          });
          if (queuedSend) deliverySucceeded = Boolean(created)
        } else {
          deliverySucceeded = await addMessage(msg, filesToSend, chatToUpdate, true, pipelineIntent, {
            optimisticTurn: { userMessageId: userMessage.id, assistantMessageId: assistantPlaceholder.id },
            fromComposerQueue: Boolean(tracked),
            preserveComposerAttachments: Boolean(queuedSend),
            ...imageSettings,
            ...webSearchSettings,
            ...skillSettings,
            idempotencyKey,
            mentionedApps: mentionPayload.mentionedApps,
            accessRevision: turnRevision,
            workspaceMode: choices.workspaceMode,
            codingWorkspace,
            answerOnly: summarizing,
            pinnedAppIds: pins,
          });
        }
      };

      const runClassifiedAgentTask = async () => {
        // An intent fallback must not override the web chip or lose the
        // turn's restrictions by switching to an unattended worker.
        if (!allowTaskWorker) return runContextPipeline("text")
        deliverySucceeded = await handleAgentTask(msg, filesToSend, {
          queuedSkills, turnRevision, onLaunchReceipt,
          userMessageAlreadyAdded: true,
          assistantMessageId: assistantPlaceholder.id,
          idempotencyKey,
        });
      };

      switch (intent) {
        case 'image':
          // "describe esta imagen / ¿qué ves? / transcribe" is image ANALYSIS:
          // run the vision chat path (the plain stream reads attached and
          // historical images). The async classifier can return 'image' for
          // these because the text mentions "imagen" — generating a new image
          // here was a real reported bug ("describir que ves en esta imagen"
          // + attached photo started the image generator).
          if (isImageAnalysisPrompt(msg)) {
            await runContextPipeline('text');
            break;
          }
          deliverySucceeded = await handleImageGeneration(msg, collectImageUploadFileIds(filesToSend), undefined, imageEditTarget);
          break;
        case 'video':
          isGeneratingVideoRef.current = true;
          isVideoGenerationActiveRef.current = true;
          setIsVideoGenerationActive(true);
          setChatType('video');
          await handleVideoGeneration(msg, collectUploadFileIds(filesToSend), filesToSend);
          isVideoGenerationActiveRef.current = true;
          setIsVideoGenerationActive(true);
          setChatType('video');
          break;
        case 'ppt':
          // Creation from scratch runs the in-process document pipeline
          // (docx-js / PptxGenJS / ExcelJS via /api/doc/generate): it needs no
          // sandbox, which production does not have, and it renders the
          // downloadable card in the chat. Attachment-based work keeps the
          // durable agent task (source-preserving edits + validation).
          // Image-only turns stay on the vision path (/api/ai/generate reads
          // the pixels); only real document attachments queue the agent task.
          if (!shouldQueueAttachmentAgentTask(filesToSend)) {
            await runContextPipeline(intent);
          } else {
            await runClassifiedAgentTask();
          }
          break;
        case 'webdev':
          deliverySucceeded = await handleWebDevGeneration(msg, filesToSend);
          break;
        case 'figma':
          // Figma flowchart generation is handled in addMessage; pass the
          // already-classified intent so the chat bar does not spend a second
          // classifying the same prompt twice.
          await runContextPipeline(intent);
          break;
        case 'chart':
        case 'math':
        case 'viz':
        case 'web_search':
        case 'agent_task':
          // Same gate as 'text': no-file analytical turns ("ejecuta la
          // fórmula", "haz un gráfico de esto", quick web lookups) run on
          // the RELIABLE inline /generate agentic loop. Uploaded-document
          // work, including source-preserving edits, runs on the durable
          // agent-task path so file artifacts and validation are persisted.
          if (allowTaskWorker && shouldRouteTextPromptThroughAgenticRuntime(msg, filesToSend)) {
            await runClassifiedAgentTask();
          } else {
            await runContextPipeline(intent);
          }
          break;
        case 'doc':
          // A photo + "resolver" classified as 'doc' used to queue the
          // text-only agent task, whose OCR found ~nothing and answered
          // «no encontré texto suficiente». Image-only turns go to vision.
          if (!shouldQueueAttachmentAgentTask(filesToSend)) {
            await runContextPipeline(intent);
          } else {
            await runClassifiedAgentTask();
          }
          break;
        case 'ambiguous':
          await runContextPipeline('ambiguous');
          break;
        case 'text':
          if (allowTaskWorker && shouldRouteTextPromptThroughAgenticRuntime(msg, filesToSend)) {
            await runClassifiedAgentTask();
          } else {
            await runContextPipeline(intent);
          }
          break;
        case 'plan':
        case 'artifact':
          await runContextPipeline(intent);
          break;
        default:
          if (shouldRouteThroughAgenticRuntime(intent) && !isImageOnlyAttachmentTurn(filesToSend)) {
            await runClassifiedAgentTask();
          } else {
            await runContextPipeline(intent);
          }
          break;
      }
      if (deliverySucceeded) markQueuedSendSucceeded();
    } catch (err: any) {
      console.error('Send error', err);
      devLog('Error details:', {
        message: err?.message,
        status: err?.status,
        statusCode: err?.statusCode,
        errorData: err?.errorData,
        fullError: err
      });

      // If intent / send was aborted by user (via Stop), just exit silently.
      if (err?.name === 'AbortError') {
        return;
      }

      const message = (err && (err.message || '')) as string;
      const status = err?.status || err?.statusCode || (err?.response && err.response.status);
      const errorData = err?.errorData;

      devLog('Checking error conditions:', {
        status,
        message,
        errorData,
        is429: status === 429,
        isMonthlyLimit: isMonthlyLimitError(message),
        isErrorDataMonthlyLimit: errorData && isMonthlyLimitError(errorData.error || '')
      });

      // Plan quota / credits only (402, quota_exceeded, monthly limit). A
      // bare 429 is a rate limit or a busy queue: explained, never sold.
      if (describeGenerateFailure(err).kind === 'quota' ||
        isMonthlyLimitError(message) ||
        (errorData && isMonthlyLimitError(errorData.error || ''))) {

        devLog('API limit error detected, opening upgrade modal', { status, message, errorData });

        // Show upgrade modal for API limit errors
        setSubscribeOpen(true);

        // Extract a neutral usage signal if available without exposing internal quotas
        let usageInfo = '';
        if (errorData && errorData.usage) {
          usageInfo = ' Tu actividad del mes ya alcanzó el máximo disponible para tu plan.';
        }

        // Show proper error message in UI
        const errorMessage = {
          id: `msg-error-${Date.now()}`,
          chatId: chatToUpdate?.id || 'unknown',
          role: 'ASSISTANT' as const,
          content: `Tu plan necesita una mejora para continuar.${usageInfo} Elige el plan Pro o escríbenos por WhatsApp para un plan a medida.`,
          timestamp: new Date().toISOString(),
          // ErrorMessage renders `error` (not `content`): Spanish too.
          error: `Tu plan necesita una mejora para continuar.${usageInfo} Elige el plan Pro o escríbenos por WhatsApp para un plan a medida.`,
        };

        setCurrentChat(prevChat => {
          if (!prevChat || prevChat.id !== (chatToUpdate?.id || userMessage.chatId)) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), errorMessage];
          return { ...prevChat, messages: updatedMessages };
        });

        toast.error(`Tu plan necesita una mejora para continuar.${usageInfo ? ' ' + usageInfo : ''}`);
        return;
      }

      // For other errors, show the Spanish copy for its kind (a human
      // server message, e.g. a provider failure, stays verbatim).
      const failureText = friendlyGenerateError(err) || 'Ocurrió un error. Vuelve a intentarlo.';
      toast.error(failureText);

      // Add error message to chat
      const errorMessage = {
        id: `msg-error-${Date.now()}`,
        chatId: chatToUpdate?.id || 'unknown',
        role: 'ASSISTANT' as const,
        content: '',
        timestamp: new Date().toISOString(),
        error: failureText,
      };

      setCurrentChat(prevChat => {
        if (!prevChat || prevChat.id !== (chatToUpdate?.id || userMessage.chatId)) return prevChat;
        const updatedMessages = [...(prevChat.messages || []), errorMessage];
        return { ...prevChat, messages: updatedMessages };
      });
    } finally {
      if (intentAbortControllerRef.current === intentController) {
        setIsSending(false);
        setSendingChatId(null);
        intentAbortControllerRef.current = null;
      }
      sendInFlightChatsRef.current.delete(sendLatchKey);
      if (createdRealChatId) sendInFlightChatsRef.current.delete(createdRealChatId);
      if (!turnSession.aborted && queueOwnerRef.current === queueOwnerId &&
          pendingMsgQueueRef.current.some(item => item.chatId === (createdRealChatId || sendLatchKey))) {
        setQueueHydrationVersion(version => version + 1)
      }
      inFlightSendKeysRef.current.delete(sendKey);
    }
  }
  const handleGmailCommand = async (prompt: string) => {
    setIsProcessingGmail(true);

    try {
      if (!currentChat) {
        // Create a new Gmail chat like other modes
        await createNewChat('gmail', prompt);
      } else {
        // // Add user message immediately
        // const userMessage = {
        //   id: `msg-user-${Date.now()}`,
        //   chatId: currentChat.id,
        //   role: 'USER' as const,
        //   content: prompt,
        //   timestamp: new Date().toISOString(),
        // };

        // Add processing placeholder
        const assistantPlaceholder = {
          id: `msg-assistant-processing-${Date.now()}`,
          chatId: currentChat.id,
          role: 'ASSISTANT' as const,
          content: '[PROCESSING_GMAIL]',
          timestamp: new Date().toISOString(),
        };

        setCurrentChat(prevChat => {
          if (!prevChat) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), assistantPlaceholder];
          return { ...prevChat, messages: updatedMessages };
        });

        // Process with AI like regular chat
        const payload = {
          prompt,
          chatId: currentChat?.id,
          model: selectedModel,
          type: 'gmail',
        };

        const response = await apiClient.generateGmailResponse(payload);

        if (response.requiresConnection) {
          // Handle Gmail connection required
          const updateChatWithConnection = (prevChat: any) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg: any) => {
              if (msg.content === '[PROCESSING_GMAIL]') {
                return {
                  ...msg,
                  content: `📧 **Gmail Connection Required**

I can help you with Gmail tasks like:
- Reading your emails
- Sending emails
- Searching for specific emails
- Managing your inbox

But first, you need to connect your Gmail account securely using the button below.`,
                  metadata: JSON.stringify({
                    type: 'gmail_connection_required',
                    showConnectionCard: true
                  })
                };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          };

          setCurrentChat(updateChatWithConnection);
          toast.error('Gmail connection required');
        } else {
          // Refresh chat to show AI response
          await selectChat(currentChat?.id ?? "");
          toast.success('Gmail response generated!');
        }
      }
    } catch (error: any) {
      console.error('Gmail error:', error);
      const errorMessage = error.message || 'Gmail request failed. Please try again.';
      const errorData = error?.errorData;

      // Plan quota / credits only — never a bare 429 rate limit.
      if (describeGenerateFailure(error).kind === 'quota' ||
        isMonthlyLimitError(errorMessage) ||
        (errorData && isMonthlyLimitError(errorData.error || ''))) {

        // Show upgrade modal for API limit errors
        setSubscribeOpen(true);
        toast.error('Tu plan necesita una mejora para continuar.');

        // Update placeholder with limit error
        const updateChatWithLimitError = (prevChat: any) => {
          if (!prevChat) return prevChat;
          if (currentChat?.id && prevChat.id !== currentChat.id) return prevChat;
          const newMessages = prevChat.messages.map((msg: any) => {
            if (msg.content === '[PROCESSING_GMAIL]') {
              return {
                ...msg,
                content: "Tu plan necesita una mejora para continuar usando Gmail.",
                error: "Tu plan necesita una mejora para continuar usando Gmail."
              };
            }
            return msg;
          });
          return { ...prevChat, messages: newMessages };
        };

        if (currentChat) {
          setCurrentChat(updateChatWithLimitError);
        }
        return;
      }

      toast.error(errorMessage);

      // Update placeholder with error
      const updateChatWithError = (prevChat: any) => {
        if (!prevChat) return prevChat;
        const newMessages = prevChat.messages.map((msg: any) => {
          if (msg.content === '[PROCESSING_GMAIL]') {
            return { ...msg, content: "", error: errorMessage };
          }
          return msg;
        });
        return { ...prevChat, messages: newMessages };
      };

      if (currentChat) {
        setCurrentChat(updateChatWithError);
      }
    } finally {
      setIsProcessingGmail(false);
    }
  }

  const handleGoogleServicesCommand = async (prompt: string) => {
    setIsProcessingGoogleServices(true);

    try {
      if (!currentChat) {
        await createNewChat('google_services', prompt);
      } else {
        const isCalendarAction = prompt.toLowerCase().includes('event') || prompt.toLowerCase().includes('meeting') || prompt.toLowerCase().includes('calendar');
        const loadingContent = isCalendarAction ? '[PROCESSING_CALENDAR_ACTION]' : '[PROCESSING_DRIVE_ACTION]';

        const assistantPlaceholder = {
          id: `msg-assistant-processing-${Date.now()}`,
          chatId: currentChat.id,
          role: 'ASSISTANT' as const,
          content: loadingContent,
          timestamp: new Date().toISOString(),
        };

        setCurrentChat(prevChat => {
          if (!prevChat) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), assistantPlaceholder];
          return { ...prevChat, messages: updatedMessages };
        });

        const payload = {
          prompt,
          chatId: currentChat?.id,
          model: selectedModel,
        };

        const response = await apiClient.generateGoogleServicesResponse(payload);

        if (response.requiresConnection) {
          const updateChatWithConnection = (prevChat: any) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg: any) => {
              if (msg.content === '[PROCESSING_CALENDAR_ACTION]' || msg.content === '[PROCESSING_DRIVE_ACTION]') {
                return {
                  ...msg,
                  content: `**Google Services Connection Required**

I can help you with Google Calendar and Drive tasks. But first, you need to connect your Google account securely.`,
                  metadata: JSON.stringify({
                    type: 'google_services_connection_required',
                    showConnectionCard: true
                  })
                };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          };

          setCurrentChat(updateChatWithConnection);
          toast.error('Google Services connection required');
        } else {
          await selectChat(currentChat?.id ?? "");
          toast.success('Google Services response generated!');
        }
      }
    } catch (error: any) {
      console.error('Google Services error:', error);
      const errorMessage = error.message || 'Google Services request failed. Please try again.';

      // Check for monthly API limit exceeded error
      if (isMonthlyLimitError(errorMessage)) {

        // Show upgrade modal for API limit errors
        setSubscribeOpen(true);
        toast.error('Tu plan necesita una mejora para continuar.');

        const updateChatWithLimitError = (prevChat: any) => {
          if (!prevChat) return prevChat;
          if (currentChat?.id && prevChat.id !== currentChat.id) return prevChat;
          const newMessages = prevChat.messages.map((msg: any) => {
            if (msg.content === '[PROCESSING_CALENDAR_ACTION]' || msg.content === '[PROCESSING_DRIVE_ACTION]') {
              return {
                ...msg,
                content: "Tu plan necesita una mejora para continuar usando Google Services.",
                error: "Tu plan necesita una mejora para continuar usando Google Services."
              };
            }
            return msg;
          });
          return { ...prevChat, messages: newMessages };
        };

        if (currentChat) {
          setCurrentChat(updateChatWithLimitError);
        }
        return;
      }

      toast.error(errorMessage);

      const updateChatWithError = (prevChat: any) => {
        if (!prevChat) return prevChat;
        const newMessages = prevChat.messages.map((msg: any) => {
          if (msg.content === '[PROCESSING_CALENDAR_ACTION]' || msg.content === '[PROCESSING_DRIVE_ACTION]') {
            return { ...msg, content: "", error: errorMessage };
          }
          return msg;
        });
        return { ...prevChat, messages: newMessages };
      };

      if (currentChat) {
        setCurrentChat(updateChatWithError);
      }
    } finally {
      setIsProcessingGoogleServices(false);
    }
  }

  const handleImageGeneration = async (prompt: string, files?: string[], requestedModel?: string, editTarget?: { fileId: string; operation: 'edit'; selection?: { kind: string; x: number; y: number; width: number; height: number }; replyToImage?: boolean }): Promise<boolean> => {
    let imageModelForRequest = (requestedModel || selectedImageModel || '').trim();
    let activeImageModel: any = null;
    try {
      activeImageModel = await resolveFreshActiveImageModel(imageModelForRequest);
    } catch (error: any) {
      console.warn('No se pudo refrescar el catalogo de modelos de imagen:', error?.message || error);
    }

    if (!activeImageModel?.name) {
      toast.error('Activa un modelo de imagen en Admin Models antes de generar.');
      return false;
    }
    imageModelForRequest = activeImageModel.name;
    if (imageModelForRequest !== selectedImageModel) {
      setSelectedImageModel(imageModelForRequest);
    }
    const imageProviderForRequest = activeImageModel.provider || providerForSelectedImageModel(imageModelForRequest);
    const promptImageDecision = typeof detectComposerAutoMode === 'function' ? detectComposerAutoMode(prompt) : null;
    const effectiveAspectRatio = (
      promptImageDecision?.settings.imageAspectRatio && IMAGE_ASPECT_RATIO_OPTIONS.some((o) => o.value === promptImageDecision.settings.imageAspectRatio)
        ? promptImageDecision.settings.imageAspectRatio
        : selectedImageAspectRatio
    ) as ImageAspectRatio;
    const effectiveQuality = (
      promptImageDecision?.settings.imageQuality && (IMAGE_QUALITY_OPTIONS as readonly string[]).includes(promptImageDecision.settings.imageQuality)
        ? promptImageDecision.settings.imageQuality
        : selectedImageQuality
    ) as ImageQuality;
    const effectiveCount = (
      promptImageDecision?.settings.imageCount && (IMAGE_COUNT_OPTIONS as readonly number[]).includes(promptImageDecision.settings.imageCount)
        ? promptImageDecision.settings.imageCount
        : selectedImageCount
    ) as ImageGenerationCount;

    imageAbortControllerRef.current?.abort();
    const controller = new AbortController();
    imageAbortControllerRef.current = controller;
    isGeneratingImageRef.current = true;
    setIsGeneratingImage(true);

    let activeChat = currentChat as any;
    let activeChatId = activeChat?.id as string | undefined;
    try {
      if (!activeChatId) {
        const newChat = await createNewChat('text', prompt, undefined, {
          skipInitialProcessing: true,
          model: imageModelForRequest,
        } as any);
        activeChat = newChat as any;
        activeChatId = activeChat?.id;
      }

      if (!activeChatId) {
        throw new Error('No se pudo crear el chat para generar la imagen.');
      }
      markLocalJobBusy(activeChatId, controller);

      const assistantPlaceholder = {
        id: `msg-assistant-generating-${Date.now()}`,
        chatId: activeChatId,
        role: 'ASSISTANT' as const,
        content: '[GENERATING_IMAGE]',
        timestamp: new Date().toISOString(),
        metadata: JSON.stringify({
          aspectRatio: effectiveAspectRatio,
          quality: effectiveQuality,
          imageCount: effectiveCount,
        }),
      };

      const userMessage = !currentChat ? {
        id: `msg-user-image-${Date.now()}`,
        chatId: activeChatId,
        role: 'USER' as const,
        content: prompt,
        timestamp: new Date().toISOString(),
        files: files || [],
      } : null;

      setCurrentChat(prevChat => {
        const isTemporaryChat = typeof prevChat?.id === 'string' && prevChat.id.startsWith('temp-chat-');
        if (prevChat && prevChat.id !== activeChatId && !isTemporaryChat) return prevChat;
        const baseChat = prevChat?.id === activeChatId
          ? prevChat
          : activeChat
            ? { ...activeChat, messages: [] }
            : prevChat;

        if (!baseChat) return prevChat;
        const existingMessages = baseChat.messages || [];
        const updatedMessages = userMessage
          ? [...existingMessages, userMessage, assistantPlaceholder]
          : [...existingMessages, assistantPlaceholder];
        return { ...baseChat, messages: updatedMessages };
      });

      const payload: Parameters<typeof apiClient.generateImage>[0] = {
        prompt,
        chatId: activeChatId,
        provider: imageProviderForRequest,
        model: imageModelForRequest,
        aspectRatio: effectiveAspectRatio,
        quality: effectiveQuality,
        imageCount: effectiveCount,
      };

      if (files && files[0]) {
        payload.fileId = files[0];
        payload.referenceFileIds = [...new Set(files)];
      }
      if (editTarget) Object.assign(payload, editTarget);
      // handleSend consumes its attachment snapshot; newer draft files belong to the composer.
      const imageRequestStartedAt = Date.now();
      try {
        await apiClient.generateImage(payload, { signal: controller.signal });
      } catch (genError: any) {
        const userAborted = controller.signal.aborted || genError?.name === 'AbortError';
        // Mobile Safari and edge proxies can drop a long image request without
        // a usable response while the backend keeps generating and persists
        // the result into the chat. Poll the conversation for the final
        // image/error message on recoverable transport cuts. Functional HTTP
        // errors and explicit user cancellation still go through the outer catch.
        const connectionCut = shouldRecoverImageGenerationViaPolling(genError, imageRequestStartedAt, {
          userAborted,
        });
        if (!connectionCut) {
          throw genError;
        }
        const outcome = await apiClient.waitForGeneratedImage(activeChatId, imageRequestStartedAt, {
          signal: controller.signal,
        });
        if (outcome === 'error') {
          // El backend persistió el fallo como mensaje del chat: recargamos
          // para mostrarlo y avisamos, sin pasar por el catch externo (el
          // mensaje de error ya está en el hilo).
          if (currentChatIdRef.current === activeChatId) {
            await selectChat(activeChatId);
          }
          toast.error('No se pudo generar la imagen. Inténtalo de nuevo.');
          return false;
        }
        if (outcome !== 'image') {
          throw genError;
        }
      }

      if (!controller.signal.aborted) {
        if (currentChatIdRef.current === activeChatId) {
          await selectChat(activeChatId);
        }
        toast.success('Imagen generada correctamente');
        return true;
      }
      return false;
    } catch (error: any) {
      const wasAbort = controller.signal.aborted || error?.name === 'AbortError';
      if (wasAbort) {
        markImageGenerationStopped();
        return false;
      }

      const status = error?.status || error?.statusCode;
      const errorData = error?.errorData;
      const errorCode = error?.code || errorData?.code;
      // One classification: only the user's own plan quota / credits opens
      // the upgrade prompt; everything else is explained in Spanish (a
      // provider's own message, e.g. «… no tiene saldo ahora», verbatim).
      const imageFailure = describeGenerateFailure(error);
      const errorMessage = friendlyGenerateError(error) || 'No se pudo generar la imagen. Inténtalo de nuevo.';

      if (status === 403 && errorCode === 'image_model_inactive') {
        const inactiveMessage = 'El modelo seleccionado ya no está activo. Elige otro modelo en Imágenes y vuelve a enviar.';
        toast.error(inactiveMessage);

        const updateChatWithInactiveModelError = (prevChat: any) => {
          if (!prevChat) return prevChat;
          if (prevChat.id !== activeChatId) return prevChat;
          const newMessages = prevChat.messages.map((msg: any) => {
            if (msg.content === '[GENERATING_IMAGE]') {
              return { ...msg, content: "", error: inactiveMessage };
            }
            return msg;
          });
          return { ...prevChat, messages: newMessages };
        };

        setCurrentChat(updateChatWithInactiveModelError);
        return false;
      }

      console.error('Image generation failed:', error)

      // Plan quota / credits (402, quota_exceeded, monthly limit) only —
      // never a bare 429 rate limit.
      if (imageFailure.kind === 'quota') {

        // Show upgrade modal for plan quota errors
        setSubscribeOpen(true);
        toast.error('Tu plan necesita una mejora para continuar.');

        const updateChatWithLimitError = (prevChat: any) => {
          if (!prevChat) return prevChat;
          const newMessages = prevChat.messages.map((msg: any) => {
            if (msg.content === '[GENERATING_IMAGE]') {
              return {
                ...msg,
                content: 'Tu plan necesita una mejora para continuar generando imágenes.',
                error: 'Tu plan necesita una mejora para continuar generando imágenes.'
              };
            }
            return msg;
          });
          return { ...prevChat, messages: newMessages };
        };

        setCurrentChat(updateChatWithLimitError);
        return false;
      }

      toast.error(errorMessage);

      const updateChatWithError = (prevChat: any) => {
        if (!prevChat) return prevChat;
        if (prevChat.id !== activeChatId) return prevChat;
        // Find the placeholder and update it with the error
        const newMessages = prevChat.messages.map((msg: any) => {
          if (msg.content === '[GENERATING_IMAGE]') {
            return { ...msg, content: "", error: errorMessage };
          }
          return msg;
        });
        return { ...prevChat, messages: newMessages };
      };

      setCurrentChat(updateChatWithError);
      return false;
    } finally {
      if (imageAbortControllerRef.current === controller) {
        imageAbortControllerRef.current = null;
      }
      markLocalJobIdle(activeChatId, controller);
      isGeneratingImageRef.current = false;
      setIsGeneratingImage(false)
    }
  }

  const handleVideoGeneration = async (prompt: string, files?: string[], sourceFiles: any[] = [], explicitTargetDurationSeconds?: number | null, explicitSourceImageUrls?: string[]) => {
    const activeVideoModel = selectedVideoModel.trim() || videoModelsForComposer[0]?.name || "";
    if (!activeVideoModel) {
      toast.error('Activa un modelo VIDEO en Admin > AI Models antes de generar video.');
      return;
    }

    let activeChatId = currentChat?.id || null;
    // Dedicated abort handle (same mechanism as image) so stopActiveGeneration
    // can cancel the kickoff request and return the composer to idle.
    const videoController = new AbortController();
    let pollingStarted = false;
    let operationIdForThisRun: string | null = null;
    let localStateSettled = false;
    const settleLocalVideoState = () => {
      if (localStateSettled) return;
      localStateSettled = true;
      const stillCurrentController = videoAbortControllerRef.current === videoController;
      const stillCurrentOperation = Boolean(operationIdForThisRun && currentVideoOperationIdRef.current === operationIdForThisRun);
      const noNewVideoRun = !videoAbortControllerRef.current && !currentVideoOperationIdRef.current;
      const shouldClearVisibleState = stillCurrentController || stillCurrentOperation || noNewVideoRun;
      if (stillCurrentController) {
        videoAbortControllerRef.current = null;
      }
      if (!operationIdForThisRun || stillCurrentOperation) {
        currentVideoOperationIdRef.current = null;
      }
      markLocalJobIdle(activeChatId, videoController);
      if (shouldClearVisibleState) {
        isGeneratingVideoRef.current = false;
        setIsGeneratingVideo(false);
      }
      isVideoGenerationActiveRef.current = true;
      setIsVideoGenerationActive(true);
      setChatType('video');
    };

    isGeneratingVideoRef.current = true;
    isVideoGenerationActiveRef.current = true;
    setIsGeneratingVideo(true)
    setIsVideoGenerationActive(true);
    setChatType('video');
    videoAbortControllerRef.current = videoController;
    if (activeChatId) markLocalJobBusy(activeChatId, videoController);
    const promptAspectRatio = extractRequestedVideoAspectRatio(prompt);
    const promptResolution = extractRequestedVideoResolution(prompt);
    const promptAudio = extractRequestedVideoAudio(prompt);
    const sourceImageUrls = explicitSourceImageUrls?.length
      ? explicitSourceImageUrls
      : ((!files?.length && shouldUseLatestImageForVideo(prompt))
        ? collectLatestGeneratedImageUrls(currentChat?.messages || [])
        : []);
    const clampedClipDuration = clampVideoDuration(selectedVideoDuration, resolveVideoDurationSpec(activeVideoModel || selectedVideoModel, (availableModels || []).find((model: any) => model?.name === (activeVideoModel || selectedVideoModel))?.apiData?.fal)) ?? selectedVideoDuration;
    const resolvedExtendedDuration = explicitTargetDurationSeconds ?? targetVideoDurationRef.current;
    const videoOptions = {
      resolution: promptResolution || selectedVideoResolution,
      aspectRatio: promptAspectRatio || selectedVideoAspectRatio,
      duration: clampedClipDuration,
      ...(resolvedExtendedDuration && resolvedExtendedDuration > clampedClipDuration ? { targetDuration: resolvedExtendedDuration } : {}),
      audio: promptAudio ?? selectedVideoAudio,
      model: activeVideoModel,
      signal: videoController.signal,
      sourceImageUrls,
      sourceImageFiles: sourceFiles,
      onOperationStarted: (operationId: string) => {
        pollingStarted = true;
        operationIdForThisRun = operationId;
        currentVideoOperationIdRef.current = operationId;
        if (activeChatId) markLocalJobBusy(activeChatId, videoController);
      },
      onGenerationSettled: () => {
        settleLocalVideoState();
      },
    };
    try {
      if (!currentChat) {
        const newChat = await createNewChat('video', prompt, undefined, {
          skipInitialProcessing: true,
          model: activeVideoModel || selectedModel,
        } as any)
        activeChatId = newChat?.id || activeChatId;
        if (activeChatId) markLocalJobBusy(activeChatId, videoController);
        await addVideoMessage(prompt, files, newChat, videoOptions as any)
      } else {
        await addVideoMessage(prompt, files, undefined, videoOptions as any)
      }
      toast.success('Video generation started! This may take 2-5 minutes.')
    } catch (error: any) {
      console.error('Video generation failed:', error)
      const errorMessage = friendlyGenerateError(error) || 'No se pudo generar el video. Inténtalo de nuevo.';
      const errorData = error?.errorData;

      // Plan quota / credits only — never a bare 429 rate limit.
      if (describeGenerateFailure(error).kind === 'quota' ||
        isMonthlyLimitError(String(error?.message || '')) ||
        (errorData && isMonthlyLimitError(errorData.error || ''))) {

        // Show upgrade modal for API limit errors
        setSubscribeOpen(true);
        toast.error('Tu plan necesita una mejora para continuar.');
        return;
      }

      toast.error(errorMessage)
    } finally {
      if (!pollingStarted) {
        settleLocalVideoState();
      }
      // Don't auto-reset - user must manually remove
    }
  }

  const handleWebDevGeneration = async (prompt: string, filesToSend: any[] = []): Promise<boolean> => {
    // Use dedicated webdev streaming API endpoint
    const professionalPrompt = buildProfessionalCapabilityPrompt('webdev', prompt);
    // Use the sent snapshot without consuming files from a newer composer draft.
    let streamFailed = false;

    try {
      let newChat = currentChat;
      let aiMessagePlaceholder: any;
      if (!currentChat) {
        const response = await apiClient.createChat({
          title: deriveSmartChatTitle(prompt, filesToSend, "Nuevo chat"),
          model: selectedModel,
        });
        newChat = response.chat;
        await selectChat(newChat?.id ?? "");

        const userMessage = {
          id: `msg-user-${Date.now()}`,
          chatId: newChat?.id || '',
          role: 'USER' as const,
          content: prompt,
          timestamp: new Date().toISOString(),
          files: filesToSend?.length ? collectUploadFileIds(filesToSend) : undefined,
        };
        // Add placeholder for AI response
        aiMessagePlaceholder = {
          id: `msg-ai-${Date.now()}`,
          chatId: newChat?.id || '',
          role: 'ASSISTANT' as const,
          content: '',
          timestamp: new Date().toISOString(),
        };

        setCurrentChat(prevChat => {
          if (!prevChat) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), userMessage, aiMessagePlaceholder];
          return { ...prevChat, messages: updatedMessages };
        });
      }

      else {
        // Add user message to UI immediately


        // Add placeholder for AI response
        aiMessagePlaceholder = {
          id: `msg-ai-${Date.now()}`,
          chatId: newChat?.id || '',
          role: 'ASSISTANT' as const,
          content: '',
          timestamp: new Date().toISOString(),
        };

        setCurrentChat(prevChat => {
          if (!prevChat) return prevChat;
          const updatedMessages = [...(prevChat.messages || []), aiMessagePlaceholder];
          return { ...prevChat, messages: updatedMessages };
        });
      }

      // Call dedicated webdev streaming endpoint
      const streamId = safeUUID();
      const payload = {
        prompt: professionalPrompt,
        displayPrompt: prompt,
        chatId: newChat?.id || '',
        provider: selectProvider,
        model: selectedModel,
        files: collectUploadFileIds(filesToSend),
        streamId: streamId
      };

      // Use streaming webdev API
      await apiClient.generateWebDevStream(
        payload,
        (chunk) => {
          // Update AI message content with streaming chunks
          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg) => {
              if (msg.id === aiMessagePlaceholder.id) {
                return { ...msg, content: msg.content + chunk };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          });
        },
        () => {
          // Stream completed
          devLog('Web development generation completed');
        },
        (error) => {
          streamFailed = true;
          console.error('Web development generation error:', error);
          toast.error(error.message || 'Web development generation failed');
        }
      );
      return !streamFailed;
    } catch (error: any) {
      console.error('Web development generation error:', error);
      toast.error(error.message || 'Web development generation failed');
      return false;
    }
  };



  // Keep a ref to the latest handleSend so the queue-drain effect below
  // can invoke the closure that sees current state — React declarations
  // would otherwise freeze the version from initial render.
  React.useEffect(() => { handleSendRef.current = handleSend; });

  const sendDecisionReply = React.useCallback((text: string) => {
    const reply = String(text || "").trim()
    if (!reply) return
    queuedComposerSendRef.current = createPersistedComposerQueueItem({
      id: `decision-${Date.now()}`,
      ownerId: queueOwnerId || "decision",
      chatId: currentChatIdRef.current,
      msg: reply,
      files: [],
      choices: { accessRevision: composerRevision(queueOwnerId) },
      idempotencyKey: `decision-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    })
    void handleSendRef.current()
  }, [queueOwnerId])

  const decisionPanel = chatDecisionRequest ? (
    <ChatDecisionPanel
      key={chatDecisionRequest.permissionId || chatDecisionRequest.runId || chatDecisionRequest.questions.map((question) => question.id).join("|")}
      request={chatDecisionRequest}
      onReply={sendDecisionReply}
    />
  ) : null
  // A full-screen desktop hides the chat dock. Keep a single decision in
  // the live panel and return it to chat if the person closes the browser.
  const browserReview = chatDecisionRequest?.browserInput && computerPanelOpen && computerBrowserMode &&
    !readerMode && !computerProjectPreview && !loginHandoffActive ? {
      panel: decisionPanel, point: chatDecisionRequest.browserPoint, site: chatDecisionRequest.permissionTarget,
    } : undefined

  // Drain queued messages when a chat's pipeline goes idle.
  // Foreground: current chat idle → restore composer + handleSend.
  // Background: other idle chats → addMessage directly so work continues
  // while the user is reading a different conversation.
  React.useEffect(() => {
    if (!queueOwnerId || hydratedQueueOwnerRef.current !== queueOwnerId || pendingMsgQueueRef.current.length === 0) return;
    const queueDrainClaims = queueDrainClaimsRef.current;

    const queueChatId = activeQueueChatId;
    const currentBusy = isUnboundComposerQueueChatId(queueChatId)
      || (queueChatId && agentTaskRecoveryControllersRef.current.has(queueChatId))
      || pendingMsgQueueRef.current.some(item => item.chatId === queueChatId && queueDrainClaims.has(item.id))
      || isCurrentChatStreaming || isCurrentChatLocalJobBusy || isDocumentEditRecoveryChecking || isUploading
      || sendInFlightChatsRef.current.has(queueChatId);

    // 1) Prefer draining the chat the user is looking at (composer path).
    if (!currentBusy && !isComposerQueueChatPaused(pendingMsgQueueRef.current, queueChatId)) {
      const nextIndex = pendingMsgQueueRef.current.findIndex(
        (item) => item.ownerId === queueOwnerId && item.chatId === queueChatId && !queueDrainClaims.has(item.id),
      );
      if (nextIndex >= 0) {
        const next = pendingMsgQueueRef.current[nextIndex];
        if (!next) return;
        queueDrainClaims.add(next.id);
        let started = false;
        const t = setTimeout(async () => {
          started = true;
          const claimed = pendingMsgQueueRef.current.find((item) => item.id === next.id);
          if (!claimed || claimed.ownerId !== queueOwnerRef.current || claimed.chatId !== currentChatIdRef.current) {
            queueDrainClaims.delete(next.id);
            return;
          }
          const session = queueSessionRef.current
          try {
            const reserved = await session?.begin(claimed)
            if (!session || queueSessionRef.current !== session || queueOwnerRef.current !== claimed.ownerId) return
            if (!reserved) {
              pauseQueuedMessage(claimed.id)
              return
            }
            if (claimed.chatId !== currentChatIdRef.current || !pendingMsgQueueRef.current.includes(claimed)) {
              await session.defer(claimed.id)
              return
            }
            queuedComposerSendRef.current = claimed;
            await handleSendRef.current();
            if (queueSessionRef.current !== session || queueOwnerRef.current !== claimed.ownerId) return
            if (queuedSendSucceededRef.current.get(claimed.id) === true) {
              const completedIndex = pendingMsgQueueRef.current.findIndex((item) => item.id === claimed.id);
              if (completedIndex >= 0) {
                pendingMsgQueueRef.current.splice(completedIndex, 1);
                persistComposerQueue();
                syncQueuedCount();
              }
            } else if (queuedSendSucceededRef.current.get(claimed.id) === false) {
              pauseQueuedMessage(claimed.id);
              toast.info("La cola está en pausa. Revisa el mensaje antes de volver a enviarlo.");
            } else {
              // The composer became busy and declined the item before I/O.
              await session.defer(claimed.id)
            }
          } catch (error) {
            if (queueSessionRef.current !== session) return
            pauseQueuedMessage(claimed.id);
            console.error("No se pudo procesar la tarea en cola; se conservará para reintentar.", error);
          } finally {
            const settled = queuedSendSucceededRef.current.has(claimed.id);
            queuedSendSucceededRef.current.delete(claimed.id);
            queueDrainClaims.delete(claimed.id);
            if (settled) setQueueHydrationVersion((version) => version + 1);
          }
        }, 0);
        return () => {
          clearTimeout(t);
          if (!started) queueDrainClaims.delete(next.id);
        };
      }
    }

    // 2) Background drain for any other idle chat with queued work.
    // Only the first queued item of each chat: a later one never goes ahead
    // of one kept for its opened chat (the order is the user's).
    const seenQueueChats = new Set<string>();
    const bgIndex = pendingMsgQueueRef.current.findIndex((item) => {
      if (item.ownerId !== queueOwnerId || !item.chatId || isUnboundComposerQueueChatId(item.chatId)) return false;
      if (seenQueueChats.has(item.chatId)) return false;
      seenQueueChats.add(item.chatId);
      if (isComposerQueueChatPaused(pendingMsgQueueRef.current, item.chatId)) return false;
      if (item.chatId === queueChatId || item.choices?.workMode || item.choices?.foreground) return false;
      if (queueDrainClaims.has(item.id)) return false;
      if (activeStreamingChatIds.includes(item.chatId) || sendInFlightChatsRef.current.has(item.chatId)) return false;
      if (activeLocalJobChatIdsRef.current.has(item.chatId)) return false;
      if (!item.msg?.trim()) return false;
      if (!(chats || []).some((c: any) => c?.id === item.chatId)) return false;
      if (agentTaskRecoveryControllersRef.current.has(item.chatId)) return false;
      // Commands need their original chat context. Research needs the
      // public query check and its own one-pair transaction, never addMessage.
      if (parseSlashPrefix(item.msg) || shouldUseDedicatedAcademicSearch(item.msg, { attachmentCount: item.files?.length })) return false;
      // Original-file editing needs the canonical admission path. Keep these
      // queued turns until their chat is opened; never bypass it via addMessage.
      if (item.documentEditTarget) return false;
      if (resolveDocumentSandboxAdmission(item.msg, { attachments: item.files || [] }).route) return false;
      // Media follow-ups need the opened chat's full attachment history and
      // durable agent-task path, not the background inline generate shortcut.
      if (!(item.files || []).length && isMediaFollowupPrompt(item.msg)) return false;
      // So do a resume after «Detuve…» and a short instruction for a batch
      // still transcribing: drained here they would reach the plain chat
      // with no recordings. The background never has that chat's whole
      // history (a chat-list row keeps one message): any that could wait.
      if (!(item.files || []).length && mayReachMediaBatch(item.msg)) return false;
      if (isMediaUnderstandingTurn(item.msg, item.files || [])) return false;
      return true;
    });
    if (bgIndex < 0) return;
    const bgNext = pendingMsgQueueRef.current[bgIndex];
    if (!bgNext?.chatId || !bgNext.msg?.trim()) return;
    const targetChat =
      currentChat?.id === bgNext.chatId
        ? currentChat
        : (chats || []).find((c: any) => c?.id === bgNext.chatId) || null;
    if (!targetChat) {
      return;
    }
    const files = Array.isArray(bgNext.files) ? bgNext.files : [];
    queueDrainClaims.add(bgNext.id);
    let started = false;
    const t = setTimeout(async () => {
      started = true;
      try {
        if (bgNext.ownerId !== queueOwnerRef.current || !pendingMsgQueueRef.current.includes(bgNext)) return
        if (!sameComposerRevision(bgNext.ownerId, bgNext.choices?.accessRevision)) {
          pauseQueuedMessage(bgNext.id)
          return
        }
        const session = queueSessionRef.current
        const reserved = await session?.begin(bgNext)
        if (!session || queueSessionRef.current !== session || bgNext.ownerId !== queueOwnerRef.current) return
        if (!reserved || !sameComposerRevision(bgNext.ownerId, bgNext.choices?.accessRevision)) {
          pauseQueuedMessage(bgNext.id)
          return
        }
        if (!pendingMsgQueueRef.current.includes(bgNext) || currentChatIdRef.current === bgNext.chatId ||
            !bgNext.chatId || activeStreamIdsRef.current.includes(bgNext.chatId) ||
            activeLocalJobChatIdsRef.current.has(bgNext.chatId) || agentTaskRecoveryControllersRef.current.has(bgNext.chatId) ||
            sendInFlightChatsRef.current.has(bgNext.chatId)) {
          await session.defer(bgNext.id)
          return
        }
        bgNext.dispatching = true
        const delivered = await addMessage(bgNext.msg, files, targetChat, false, undefined, {
          fromComposerQueue: true,
          accessRevision: bgNext.choices?.accessRevision,
          workspaceMode: bgNext.choices?.workspaceMode,
          webSearchMode: bgNext.choices?.webSearchMode,
          skills: bgNext.choices?.skills,
          pinnedAppIds: bgNext.choices?.pinnedAppIds,
          preserveComposerAttachments: true,
          idempotencyKey: bgNext.idempotencyKey,
        });
        if (bgNext.ownerId !== queueOwnerRef.current) return
        if (!delivered) {
          pauseQueuedMessage(bgNext.id);
          return;
        }
        // Background work stays durable until the chat context confirms the
        // message was accepted. A rejection leaves it in FIFO for retry.
        const completedIndex = pendingMsgQueueRef.current.findIndex((item) => item.id === bgNext.id);
        if (completedIndex >= 0) {
          pendingMsgQueueRef.current.splice(completedIndex, 1);
          persistComposerQueue();
          syncQueuedCount();
        }
      } catch (error) {
        pauseQueuedMessage(bgNext.id);
        console.error("No se pudo procesar la tarea en cola; se conservará para reintentar.", error);
      } finally {
        queueDrainClaims.delete(bgNext.id);
        setQueueHydrationVersion((version) => version + 1);
      }
    }, 0);
    return () => {
      clearTimeout(t);
      if (!started) queueDrainClaims.delete(bgNext.id);
    };
  }, [
    activeQueueChatId,
    currentChat,
    currentChat?.id,
    chats,
    isCurrentChatStreaming,
    isCurrentChatLocalJobBusy,
    isDocumentEditRecoveryChecking,
    isUploading,
    activeStreamingChatIds,
    activeLocalJobChatIds,
    addMessage,
    persistComposerQueue,
    pauseQueuedMessage,
    queueOwnerId,
    setUploadedFiles,
    syncQueuedCount,
    queueHydrationVersion,
    isSending,
    sendingChatId,
  ]);

  // Prevent Enter key from adding new line when not holding Shift
  const handleKeyDown = (e: React.KeyboardEvent) => {
    // IME candidates may emit an Enter keydown while the character is still
    // composing. Never submit or prevent that event until composition ends.
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return
    }
    // A capture-phase popover (slash menu, @-mention picker) already consumed this key.
    if (e.nativeEvent.defaultPrevented) return
    // Accept follow-ups through the normal send path. Busy work queues them
    // until the prior response is persisted, preserving its context.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    } else if (
      e.key === "ArrowUp" &&
      !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
      !input &&
      (uploadedFiles?.length ?? 0) === 0
    ) {
      // ↑ con el compositor vacío: recupera el último mensaje en cola o, si
      // no hay cola, el último mensaje enviado para editarlo y reenviarlo.
      const hasQueued = editableQueueIndex(pendingMsgQueueRef.current, queueOwnerId, reviewQueueChatId, queueDrainClaimsRef.current) >= 0
      if (hasQueued) {
        e.preventDefault()
        restoreLastQueuedMessage()
        return
      }
      const messages = Array.isArray(currentChat?.messages) ? currentChat.messages : []
      const lastUser = [...messages]
        .reverse()
        .find((m: any) => m?.role === "user" && typeof m.content === "string" && m.content.trim())
      if (!lastUser) return
      e.preventDefault()
      const text = lastUser.content as string
      inputRef.current = text
      setInput(text)
      chatDraft.save(text)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (el) el.setSelectionRange(text.length, text.length)
      })
    } else if (e.key === "Escape") {
      // Esc cascade — peel one layer of context per press so the user
      // can back out without reaching for the mouse:
      //   1. Voice Studio open → close it
      //   2. Any active tool/connector → close all
      //   3. Otherwise → blur the textarea
      if (showAudioPanel) {
        e.preventDefault()
        setShowAudioPanel(false)
        return
      }
      if (hasActiveTools) {
        e.preventDefault()
        closeAllToolsAndConnectors()
        return
      }
      ;(e.currentTarget as HTMLTextAreaElement).blur()
    }
  }

  const removeFile = React.useCallback((index: number) => {
    setUploadedFiles((cur: any[]) => {
      const removed = cur[index];
      // Removing a chip mid-upload acts as CANCEL: remember the tempId so
      // the XHR completion merge doesn't resurrect the chip, and free its
      // dedup hash so the user can re-attach the same file later.
      if (removed?.tempId) cancelledTempIdsRef.current.add(removed.tempId);
      if (removed?.tempId) uploadVisit.remove(removed.tempId)
      // Abort the transfer once every chip sharing its request is removed
      // (large media always travels alone, so it aborts at once).
      const inflight = removed?.tempId ? uploadAbortByTempRef.current.get(removed.tempId) : undefined;
      if (inflight && inflight.tempIds.every(id => cancelledTempIdsRef.current.has(id))) inflight.controller.abort();
      const removedHash = removed ? attachmentHashByIdRef.current.get(removed.tempId || removed.id) : null;
      if (removedHash) {
        attachmentHashesRef.current.delete(removedHash);
        attachmentHashByIdRef.current.delete(removed.tempId || removed.id);
      }
      const next = cur.filter((_, i) => i !== index);
      uploadedFilesRef.current = next;
      return next;
    });
    setComposerPreviewIndex((current) => {
      if (current === null) return null;
      if (current === index) return null;
      return index < current ? current - 1 : current;
    });
  }, [setUploadedFiles, uploadVisit])

  // Keyboard reordering of attachment chips (Alt+←/→ on a focused chip).
  // Preserves every other invariant: send order == visual order.
  const moveFile = React.useCallback((index: number, delta: -1 | 1) => {
    setUploadedFiles((cur: any[]) => {
      const target = index + delta;
      if (index < 0 || index >= cur.length || target < 0 || target >= cur.length) return cur;
      const next = [...cur];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      uploadedFilesRef.current = next;
      return next;
    });
    setComposerPreviewIndex((current) => {
      if (current === null) return null;
      if (current === index) return index + delta;
      if (current === index + delta) return current - delta;
      return current;
    });
  }, [setUploadedFiles]);

  const restoreLongPasteToInput = React.useCallback((file: any, index: number) => {
    const metadata = getLongPasteMetadata(file);
    if (!metadata?.text) return;
    setInput(prev => prev ? `${prev}\n\n${metadata.text}` : metadata.text);
    setUploadedFiles((cur: any[]) => cur.filter((_, i) => i !== index));
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }, [setUploadedFiles]);

  // "Initial" state = the empty-canvas + hero greeting + example chips.
  // We surface it when there's no current chat at all OR when the
  // chat exists but has zero rendered messages (right after
  // `clearCurrentChat`, or a fresh chat created without a seed
  // assistant turn). The previous logic only checked `!currentChat`,
  // which left cleared chats stuck on a blank ScrollArea.
  const hasRenderableMessages = (currentChat?.messages?.length || 0) > 0 || queuedDisplayMessages.length > 0
  const isInitial =
    !isWordConnectorActive &&
    !isExcelConnectorActive &&
    !hasRenderableMessages

  // Autofocus the composer whenever the empty state shows (new chat /
  // cleared chat) so the user can start typing without clicking first.
  // Desktop only: focusing on mobile pops the keyboard over the hero.
  React.useEffect(() => {
    if (!isInitial) return undefined
    if (typeof window === "undefined") return undefined
    if (window.matchMedia("(max-width: 767px)").matches) return undefined
    const id = window.setTimeout(() => textareaRef.current?.focus(), 80)
    return () => window.clearTimeout(id)
  }, [isInitial])

  // Any active tool/connector/thesis mode? Used to conditionally render active
  // controls only when needed so the composer stays a clean pill by default.
  const hasActiveTools = (
    isWorkModeActive || isWebSearchActive || isImageGenerationActive || isVoiceGenerationActive || isMusicGenerationActive || isVideoGenerationActive || isComputerUseActive
    || isGmailActive || isGoogleCalendarActive || isGoogleDriveActive
    || isSpotifyActive || isWordConnectorActive || isExcelConnectorActive
    || chatType === 'thesis'
    || composerSkills.selected.length > 0
  );
  const isMediaToolActive = isImageGenerationActive || isVoiceGenerationActive || isMusicGenerationActive || isVideoGenerationActive;
  const shouldInlineActiveTools = isMediaToolActive || isWebSearchActive;
  const attachmentHold = composerFileHold(uploadedFiles, isUploading);
  const requiresPromptBeforePrimarySend =
    isImageGenerationActive ||
    isVoiceGenerationActive ||
    isVideoGenerationActive ||
    isMusicGenerationActive ||
    chatType === 'image' ||
    chatType === 'video';
  const isSendingForCurrentChat = Boolean(
    isSending && sendingChatId && currentChatId && sendingChatId === currentChatId
  );
  const isNewChatAdmissionPending = Boolean(
    !currentChatId && isSending && sendingChatId === null
    && sendInFlightChatsRef.current.has(unboundComposerChatIdRef.current) && intentAbortControllerRef.current
  );
  // Media flags (image/voice/video/PPT/music) are GLOBAL booleans, but the
  // Stop button must only take over the composer in the chat that OWNS the
  // job (media handlers call markLocalJobBusy(chatId)). Otherwise, while chat
  // A generates media, every other chat loses its send button and a Stop
  // clicked from chat B aborts chat A's job.
  const isCurrentChatMediaBusy =
    isCurrentChatLocalJobBusy &&
    (isGeneratingImage || isGeneratingVoice || isGeneratingVideo || isGeneratingPPT || isGeneratingMusic);
  const isIdlePlaceholderComposer = isInitial && !isCurrentChatStreaming && !isCurrentChatLocalJobBusy && !isGeneratingVideo && !isGeneratingImage && !isGeneratingVoice && !isGeneratingMusic && !isGeneratingPPT && !isSendingForCurrentChat && !isNewChatAdmissionPending;
  const isStopButtonVisible = !isIdlePlaceholderComposer && (
    isCurrentChatLoading ||
    isCurrentChatStreaming ||
    (pendingStop && isCurrentChatStreaming) ||
    isSendingForCurrentChat ||
    isNewChatAdmissionPending ||
    isCurrentChatLocalJobBusy ||
    isCurrentChatMediaBusy ||
    // A transcription handed off to the background is still this chat's work.
    // Sending stays live meanwhile (handleSend only queues behind foreground
    // work), so a follow-up joins it at once.
    hasPendingMediaDelivery
  );
  // The same without that background transcription: a running turn, a send,
  // an upload or a media job. The computer badge and the Stop that cancels
  // the transcription read it.
  const isForegroundWorkRunning = !isIdlePlaceholderComposer && (
    isCurrentChatStreaming ||
    isSendingForCurrentChat ||
    isNewChatAdmissionPending ||
    isCurrentChatLocalJobBusy ||
    isCurrentChatMediaBusy
  );
  backgroundDeliveryStopRef.current = hasPendingMediaDelivery && !isForegroundWorkRunning;
  // Shared props bundle for <ActiveToolsDisplay /> — the component is
  // now rendered in a different spot (below the input instead of above)
  // but the prop contract is identical, so centralising it avoids
  // drift between the two composer instances (initial vs in-chat).
  const activeToolsProps = {
    isWorkModeActive, setIsWorkModeActive,
    isWebSearchActive, setIsWebSearchActive,
    isImageGenerationActive, setIsImageGenerationActive,
    isGeneratingImage,
    selectedImageAspectRatio, setSelectedImageAspectRatio,
    selectedImageQuality, setSelectedImageQuality,
    selectedImageCount, setSelectedImageCount,
    selectedImageModel, setSelectedImageModel,
    isVoiceGenerationActive, setIsVoiceGenerationActive,
    isGeneratingVoice,
    selectedVoiceModel, setSelectedVoiceModel,
    selectedVoiceLanguage, setSelectedVoiceLanguage,
    selectedVoiceAccent, setSelectedVoiceAccent,
    selectedVoiceStability, setSelectedVoiceStability,
    selectedVoiceEffect, setSelectedVoiceEffect,
    onOpenVoiceCatalog: () => setVoiceCatalogOpen(true),
    selectedVoiceName,
    onOpenVoiceStudio: openVoiceStudio,
    selectedSiraVoiceName,
    isMusicGenerationActive, setIsMusicGenerationActive,
    selectedMusicModel, setSelectedMusicModel,
    selectedMusicStyle, setSelectedMusicStyle,
    selectedMusicMood, setSelectedMusicMood,
    selectedMusicDuration, setSelectedMusicDuration,
    selectedMusicInfluence, setSelectedMusicInfluence,
    selectedMusicEffect, setSelectedMusicEffect,
    setShowAudioPanel, setAudioTab,
    isVideoGenerationActive, setIsVideoGenerationActive,
    selectedVideoResolution, setSelectedVideoResolution,
    selectedVideoAspectRatio, setSelectedVideoAspectRatio,
    selectedVideoDuration, setSelectedVideoDuration,
    selectedVideoAudio, setSelectedVideoAudio,
    selectedVideoModel, setSelectedVideoModel,
    isComputerUseActive, setIsComputerUseActive,
    computerUseAppMode, setComputerUseAppMode,
    computerUseStatus,
    isGmailActive, setIsGmailActive,
    isGoogleCalendarActive, setIsGoogleCalendarActive,
    isGoogleDriveActive, setIsGoogleDriveActive,
    isSpotifyActive, setIsSpotifyActive,
    isWordConnectorActive, setIsWordConnectorActive,
    isExcelConnectorActive, setIsExcelConnectorActive,
    selectedModel, setSelectedModel,
    availableModels: composerAvailableModels,
    setSelectedProvider: setSelectedProivder,
    chatType, setChatType,
    onVideoGenerationClose: () => { autoVideoActivationRef.current = false; },
    composerSkills,
    handleComputerUseToggle, handleGmailToggle, handleGoogleCalendarToggle,
    handleGoogleDriveToggle, handleSpotifyToggle, handleWordConnectorToggle,
    handleExcelConnectorToggle,
  };


  const previewUsesOverlay = useDocumentPreviewOverlay();
  const previewAttachment = composerPreviewAttachment ?? sidePreviewAttachment
  const previewSiblings = composerPreviewAttachment ? composerPreviewSiblings : sidePreviewSiblings
  const documentPreviewOpen = Boolean(documentPreviewUrl || previewAttachment)
  // Both layouts preview the exact same version. On phones a panel in the
  // chat flex row would leave just half a screen for the document.
  const documentViewer = documentPreviewUrl ? (
    <DocumentPreview url={documentPreviewUrl} copyAction={copyAction} onClose={clearDocumentPreviews} />
  ) : previewAttachment ? (
    <UnifiedDocumentViewer
      variant={previewUsesOverlay ? "modal" : "panel"}
      open
      onClose={clearDocumentPreviews}
      attachment={previewAttachment}
      copyAction={copyAction}
      siblings={previewSiblings}
      onNavigate={next => {
        const idx = previewSiblings.indexOf(next)
        if (idx < 0) return
        if (composerPreviewAttachment) setComposerPreviewIndex(idx)
        else setSidePreviewAttachment(previewSiblings[idx])
      }}
    />
  ) : null
  const rightPanelActive = Boolean(
    codePanelOpen ||
    coworkPanelOpen ||
    computerPanelOpen ||
    showAudioPanel ||
    searchActivityPanelOpen ||
    (documentPreviewOpen && !previewUsesOverlay) ||
    sourcesPanelData ||
    isWordConnectorActive ||
    isExcelConnectorActive ||
    activeArtifact
  );
  // A tablet with the sidebar expanded can have less room than a phone in
  // landscape. Measure the actual container and reserve the divider as well.
  const [narrowSplit, setNarrowSplit] = React.useState(false)
  React.useLayoutEffect(() => {
    const area = splitContainerRef.current
    if (!area || !rightPanelActive) return
    const measure = () => setNarrowSplit(area.clientWidth < SPLIT_LEFT_MIN_PX + SPLIT_RIGHT_MIN_PX + 6)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [rightPanelActive])
  const coworkMobileFullscreen = Boolean(rightPanelActive && (isSidebarMobile || narrowSplit));
  // The reader and other panels start at h2. When the chat is hidden, keep
  // the primary heading outside it without moving the active panel or its focus.
  const useWorkspaceHeading = coworkMobileFullscreen || (isInitial && composerExpanded)
  // A full-screen workspace hides the chat dock. Keep one live decision
  // visible, including on phones where Coding can open during generation.
  const workspaceDecision = coworkMobileFullscreen && !browserReview && !loginHandoffActive
    && chatDecisionRequest?.kind !== "clarification" ? decisionPanel : null
  const effectiveSplitRatio = customSplit ? splitRatio : codePanelOpen ? 40 : readerOpen ? 43 : splitRatio;

  // Mutual exclusion: the Fuentes pane is the lowest-priority right-pane
  // tenant, so if any other viewer becomes active while it's open, close it.
  // A memoized message may retain its callback after the right pane changes.
  sourcesSwitch.current = {
    blocked: Boolean(codePanelOpen || coworkPanelOpen || loginHandoffActive || chatDecisionRequest?.browserInput ||
      isComputerUseActive || (computerPanelOpen && (!computerBrowserMode || computerProjectPreview || computerAgentNavigating))),
    pause: readerOpen ? returningReader.pause : undefined,
  }
  React.useEffect(() => {
    if (!computerSource || visitingSource) return
    setComputerSource(false)
    if (computerPanelOpen) setComputerTarget(null)
    returnToSources()
  }, [computerSource, visitingSource, computerPanelOpen, returnToSources])

  // handleOpenSources clears the others when opening, so this only fires when
  // a different pane opens afterwards (e.g. a streamed search, a doc preview).
  React.useEffect(() => {
    if (!sourcesPanelData) return;
    if (
      showAudioPanel ||
      coworkPanelOpen ||
      (computerPanelOpen && !visitingSource) ||
      searchActivityPanelOpen ||
      documentPreviewUrl ||
      composerPreviewAttachment ||
      sidePreviewAttachment ||
      isWordConnectorActive ||
      isExcelConnectorActive ||
      activeArtifact
    ) {
      dismissSources();
    }
  }, [
    sourcesPanelData,
    dismissSources,
    visitingSource,
    showAudioPanel,
    coworkPanelOpen,
    computerPanelOpen,
    searchActivityPanelOpen,
    documentPreviewUrl,
    composerPreviewAttachment,
    sidePreviewAttachment,
    isWordConnectorActive,
    isExcelConnectorActive,
    activeArtifact,
  ]);


  React.useEffect(() => {
    if (!codePanelOpen && !coworkPanelOpen && !computerPanelOpen) return;
    if (
      showAudioPanel ||
      searchActivityPanelOpen ||
      documentPreviewUrl ||
      composerPreviewAttachment ||
      sidePreviewAttachment ||
      isWordConnectorActive ||
      isExcelConnectorActive ||
      activeArtifact
    ) {
      setCodePanelOpen(false);
      setCoworkPanelOpen(false);
      setComputerTarget(null);
    }
  }, [
    codePanelOpen,
    coworkPanelOpen,
    computerPanelOpen,
    showAudioPanel,
    searchActivityPanelOpen,
    documentPreviewUrl,
    composerPreviewAttachment,
    sidePreviewAttachment,
    isWordConnectorActive,
    isExcelConnectorActive,
    activeArtifact,
  ]);

  // Handoff bookkeeping: each takeover posts its chat message once and opens
  // the computer panel once (the poll re-reports an active takeover every tick).
  const postedHandoffKeysRef = React.useRef(new Set<string>());
  const openedHandoffKeyRef = React.useRef<string | null>(null);
  const lastPanel = React.useRef({ scope: workspaceScope, owner: user?.id })
  React.useEffect(() => {
    if (lastPanel.current.scope === workspaceScope) return
    if (lastPanel.current.owner !== user?.id) postedHandoffKeysRef.current.clear()
    lastPanel.current = { scope: workspaceScope, owner: user?.id }
    openedHandoffKeyRef.current = null
    setLoginHandoffActive(false)
    setLoginHandoffSite("")
    setLoginHandoffKind("")
    if (computerTarget === workspaceScope) return // explicitly bound on chat creation
    setComputerTarget(null)
    setReaderMode(false)
    setComputerBrowserMode(false)
    setComputerProjectPreview(false)
    setComputerAgentNavigating(false)
    setComputerNavigateUrl("")
  }, [user?.id, workspaceScope, computerTarget])


  const injectHandoffChat = React.useCallback((detail: LoginHandoffDetail) => {
    const chatId = String(detail.conversationId || currentChatIdRef.current || "").trim();
    if (!detail.active || !chatId || chatId !== currentChatIdRef.current) return;
    const chatMessage = chatMessageFromDetail(detail);
    if (!chatMessage) return;
    setCurrentChat((prev) => {
      if (!prev || String(prev.id) !== chatId) return prev;
      if (!shouldPostHandoffChatMessage(prev.messages || [], chatMessage)) return prev;
      return {
        ...prev,
        messages: [...(prev.messages || []), buildHandoffAssistantMessage(chatId, chatMessage, detail)],
      };
    });
    const postKey = `login-handoff:${chatId}:${detail.kind || "gate"}`;
    if (postedHandoffKeysRef.current.has(postKey)) return;
    postedHandoffKeysRef.current.add(postKey);
    void apiClient.addMessage(chatId, {
      role: "ASSISTANT",
      content: chatMessage,
      metadata: { type: "computer_login_handoff", kind: detail.kind, site: detail.site },
      idempotencyKey: postKey,
    }).catch(() => { postedHandoffKeysRef.current.delete(postKey); });
  }, [setCurrentChat]);

  const openCodePanel = React.useCallback(async (initialPane: "editor" | "preview" = "editor") => {
    if (codeOpening || !codeWorkspace || codeWorkspace.chatId !== currentChatIdRef.current) return;
    setCodeOpening(true);
    try {
      setShowAudioPanel(false);
      setActiveSearchActivityId(null);
      setDocumentPreviewUrl(null);
      setComposerPreviewIndex(null);
      setSidePreviewAttachment(null);
      setSidePreviewSiblings([]);
      closeSources();
      setIsWordConnectorActive(false);
      setIsExcelConnectorActive(false);
      closeArtifactPanel();
      setCoworkPanelOpen(false);
      sourcesSwitch.current.pause?.()
      setComputerTarget(null);
      setCodePanelInitialPane(initialPane);
      setCodePanelOpen(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo abrir el espacio de código");
    } finally { setCodeOpening(false); }
  }, [setActiveSearchActivityId, codeOpening, codeWorkspace, closeArtifactPanel, closeSources]);

  const openComputerPanel = React.useCallback((opts?: { reader?: boolean; browser?: boolean; url?: string; source?: boolean; fromReader?: boolean; agentNavigating?: boolean; projectPreview?: boolean; createdChatId?: string }) => {
    setShowAudioPanel(false);
    setActiveSearchActivityId(null);
    setDocumentPreviewUrl(null);
    setComposerPreviewIndex(null);
    setSidePreviewAttachment(null);
    setSidePreviewSiblings([]);
    if (!opts?.source) closeSources();
    setComputerSource(Boolean(opts?.source))
    setReaderVisit(Boolean(opts?.fromReader))
    setIsWordConnectorActive(false);
    setIsExcelConnectorActive(false);
    closeArtifactPanel();
    setCoworkPanelOpen(false);
    setCodePanelOpen(false);
    setReaderMode(Boolean(opts?.reader));
    setComputerBrowserMode(Boolean(opts?.browser || opts?.reader));
    setComputerProjectPreview(Boolean(opts?.browser && opts?.projectPreview));
    setComputerAgentNavigating(Boolean(opts?.agentNavigating));
    setComputerNavigateUrl(opts?.url || "");
    const id = opts?.createdChatId || currentChatIdRef.current || null
    const target = JSON.stringify([user?.id, id])
    setComputerTarget(target)
    // A home browser belongs to this member. Only the explicit desktop
    // command may transfer to the new conversation it just created.
    if (!opts?.browser && !opts?.reader && !id) {
      void createNewChat("text", undefined, undefined, {
        skipInitialProcessing: true,
        onCreated: chatId => setComputerTarget(previous =>
          previous === target ? JSON.stringify([user?.id, chatId]) : previous),
      })
    }
  }, [setActiveSearchActivityId, closeArtifactPanel, createNewChat, user?.id, closeSources]);
  // A click on Coding can reveal an existing project. It must never create
  // one. Re-open only on the first binding after that explicit choice.
  const pendingEditor = React.useRef(false)
  React.useEffect(() => {
    if (workspaceChoice !== "coding") { pendingEditor.current = false; return }
    if (!pendingEditor.current || !codeWorkspace || rightPanelActive || loginHandoffActive) return
    pendingEditor.current = false
    void openCodePanel()
  }, [codeWorkspace, workspaceChoice, rightPanelActive, loginHandoffActive, openCodePanel])

  function prepareDraft(value: string) {
    setInput(value)
    chatDraft.save(value)
    window.requestAnimationFrame(() => {
      resizeComposerTextarea()
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(value.length, value.length)
    })
  }

  const askAboutReadings: AskAboutReading = (request, readings) => {
    if (!readerOpen || !queueOwnerId || queueOwnerRef.current !== queueOwnerId ||
        currentChatIdRef.current !== currentChatId || (currentChat?.userId && currentChat.userId !== queueOwnerId) ||
        (currentChatId && isUnboundComposerQueueChatId(currentChatId))) return tReading("noChat")
    if (!isActiveCatalogSelection(selectedModel, availableModels)) return tReading("model")
    const sending = sendInFlightChatsRef.current
    const pending = () => pendingMsgQueueRef.current.some(item => item.ownerId === queueOwnerId &&
      (item.chatId === activeQueueChatId || (!currentChatId && item.chatId === null && item.paused)))
    if (isCurrentChatStreaming || isCurrentChatLocalJobBusy || (isSending && sendingChatId === currentChatId) ||
        pending() || sending.has(activeQueueChatId)) return tReading("busy")
    const draft = () => Boolean(inputRef.current.trim() || textareaRef.current?.value?.trim() || uploadedFilesRef.current.length)
    if (draft() || activeComposerTools() || chatType !== "text" || codingQuote.quote || isUploading ||
        isWorkModeActive || isWebSearchActive || selectedMentionIds.length || composerSkills.selectedNames.length ||
        replyImageTarget || currentChat?.customGptId || currentChat?.customGpt?.id) return tReading("other")

    // An uncached project chat can already be selected while the reader
    // still shows the new-chat surface. Bind creation to this visit only.
    const visit = currentChat ? undefined : getUploadSignal?.(null)
    if (visit === null || visit?.aborted) return tReading("noChat")
    const revision = composerRevision(queueOwnerId)
    const session = captureAuthSession()
    const controller = new AbortController()
    const available = () => !visit?.aborted && !controller.signal.aborted && isAuthSessionCurrent(session) &&
      queueOwnerRef.current === queueOwnerId && sameComposerRevision(queueOwnerId, revision)
    let target = currentChatId
    const failed = () => {
      if (available() && currentChatIdRef.current === target) toast.info(tReading("failed"))
    }
    returningReader.pause()
    setComputerTarget(null)
    void sendReadingQuestion({
      request, owner: queueOwnerId, chat: currentChat, key: "chat-send-" + safeUUID(),
      revision, sending, unboundChatId: unboundComposerChatId, createNewChat, addMessage,
      selectedChatId: () => currentChatIdRef.current,
      canSend: () => available() && !draft() && !pending(),
      beginCreation: () => {
        intentAbortControllerRef.current = controller
        setSendingChatId(null)
        setIsSending(true)
        return () => {
          if (intentAbortControllerRef.current !== controller) return
          intentAbortControllerRef.current = null
          setSendingChatId(null)
          setIsSending(false)
        }
      },
      onSelect: id => {
        target = id
        bindChat(id)
        returningReader.hold(readings, id)
      },
    }).then(status => { if (status !== "sent") failed() }).catch(failed)
    return undefined
  }

  // Resume is strictly a local edit. Never select a tool, submit, or flush
  // queued work. A peer tab may have saved a draft since this pane opened.
  function resumeSourceSearch() {
    const query = readSearch?.()
    if (!query || !currentChatId || !queueOwnerId || queueOwnerRef.current !== queueOwnerId ||
        currentChatIdRef.current !== currentChatId) return
    const visit = getUploadSignal?.(currentChatId)
    if (visit === null || visit?.aborted) return
    const editor = textareaRef.current
    if (!editor || editor.disabled || editor.readOnly || editor.value || input || inputRef.current ||
        uploadedFiles.length || uploadedFilesRef.current.length || isUploading || isRecording || isDictationTranscribing ||
        codingView || codingQuote.quote || replyImageTarget || studio || chatDecisionRequest || sourcesSwitch.current.blocked ||
        activeComposerTools() || chatType !== "text" || isWorkModeActive || selectedMentionIds.length ||
        composerSkills.selectedNames.length || appPins.pinnedAppIds.length || isSendingForCurrentChat ||
        isCurrentChatStreaming || isCurrentChatLocalJobBusy || sendInFlightChatsRef.current.has(currentChatId) ||
        peerQueue || pendingMsgQueueRef.current.some(row => row.ownerId === queueOwnerId && row.chatId === currentChatId) ||
        loadChatDraft()) {
      toast.info(tSourceBrowser("resumeSearchBusy"))
      return
    }
    const session = authSessionSignal()
    inputRef.current = query
    setInput(query)
    chatDraft.save(query)
    if (coworkMobileFullscreen) dismissSources()
    window.requestAnimationFrame(() => {
      if (session.aborted || visit?.aborted || queueOwnerRef.current !== queueOwnerId || currentChatIdRef.current !== currentChatId ||
          textareaRef.current !== editor || editor.value !== query) return
      resizeComposerTextarea()
      editor.focus()
      editor.setSelectionRange(query.length, query.length)
    })
  }

  function useWebSource(links: readonly string[]) {
    const next = buildReaderDraft(inputRef.current, links, {
      label: tComposer("insertSource"), one: tComposer("sourcePrompt"), many: tComposer("comparePrompt"),
    })
    if ("error" in next) return tComposer(next.error === "limit" ? "sourceLimit" :
      next.error === "length" ? "sourceLength" : "sourceInvalid")
    prepareDraft(next.text)
    setIsWebSearchActive(true)
    if (currentChatId === null) returningReader.include(readerOpen ? links : [])
    if (coworkMobileFullscreen) {
      if (readerOpen) returningReader.pause()
      if (visitingSource) closeSources()
      setComputerTarget(null)
    }
  }

  // Show each verified app in the existing browser panel once. The code
  // button still opens files; readiness never starts a desktop session.
  const presentedCodePreviewsRef = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (!readyCodePreview || readyCodePreview.chatId !== currentChatIdRef.current) return;
    const key = JSON.stringify([readyCodePreview.userId, readyCodePreview.chatId, readyCodePreview.projectId, readyCodePreview.basePath]);
    if (presentedCodePreviewsRef.current.has(key)) return;
    if (loginHandoffActive) return;
    presentedCodePreviewsRef.current.add(key);
    if (!codePanelOpen && !readerOpen && workspaceChoice !== "coding") openComputerPanel({ browser: true, projectPreview: true });
  }, [readyCodePreview, codePanelOpen, loginHandoffActive, openComputerPanel, readerOpen, workspaceChoice]);

  // Header laptop (next to the chat title): toggles this chat's computer.
  const toggleComputerPanel = React.useCallback(() => {
    if (computerPanelOpen && !computerBrowserMode) setComputerTarget(null);
    else openComputerPanel();
  }, [computerBrowserMode, computerPanelOpen, openComputerPanel]);

  function toggleBrowserPanel() {
    if (computerPanelOpen && computerBrowserMode && !readerMode) return setComputerTarget(null)
    if (readerOpen) returningReader.pause()
    // The globe reveals the live browser without sending the reader address.
    openComputerPanel(codeWorkspace ? { browser: true, projectPreview: true } : { browser: true, fromReader: readerOpen })
  }

  const panelParamHandled = React.useRef(false)
  React.useEffect(() => {
    if (panelParamHandled.current || !user?.id || typeof window === "undefined") return
    const target = conversationIdFromLocation(window.location.pathname, window.location.search)
    if (target && target !== currentChatId) return
    panelParamHandled.current = true
    const params = new URLSearchParams(window.location.search)
    const computer = params.get("computer")
    const browser = params.get("browser")
    const login = params.get("login")
    if (login === "1" || login === "true") {
      setLoginHandoffActive(true)
      openComputerPanel()
    } else if (browser === "1" || browser === "true") openComputerPanel({ browser: true })
    else if (computer === "1" || computer === "true") openComputerPanel()
  }, [openComputerPanel, currentChatId, user?.id])

  // Old code links still open the existing project's editor after lookup.
  // A normal request prepares the cloud project without opening this panel.
  const codeParamHandledRef = React.useRef(false);
  React.useEffect(() => {
    if (codeParamHandledRef.current || typeof window === "undefined") return;
    const code = new URLSearchParams(window.location.search).get("code");
    if (code !== "1" && code !== "true") { codeParamHandledRef.current = true; return; }
    if (conversationIdFromLocation(window.location.pathname, window.location.search) && !currentChat?.id) return;
    if (!codeWorkspace) return;
    codeParamHandledRef.current = true;
    void openCodePanel();
  }, [currentChat?.id, codeWorkspace, openCodePanel]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<ComputerNavigateDetail>).detail;
      if (!detail?.url) return;
      const id = String(detail.conversationId || "").trim();
      const openId = String(currentChatIdRef.current || "").trim();
      if (!id || id !== openId) return;
      openComputerPanel({ browser: true, url: detail.url, agentNavigating: true });
    };
    window.addEventListener(COMPUTER_NAVIGATE_WINDOW_EVENT, onNavigate as EventListener);
    return () => window.removeEventListener(COMPUTER_NAVIGATE_WINDOW_EVENT, onNavigate as EventListener);
  }, [openComputerPanel]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onHandoff = (event: Event) => {
      const detail = (event as CustomEvent<LoginHandoffDetail>).detail;
      if (!detail) return;
      const id = String(detail.conversationId || "").trim();
      const openId = String(currentChat?.id || "").trim();
      if (id !== openId || openId !== (currentChatIdRef.current || "")) return;
      if (detail.active) {
        setLoginHandoffActive(true);
        if (detail.site) setLoginHandoffSite(String(detail.site));
        if (detail.kind) setLoginHandoffKind(String(detail.kind));
        // Open the panel only when this takeover first becomes active, so a
        // user who closes it is not forced back on every poll tick.
        const openKey = `${id || openId}:${detail.kind || "gate"}`;
        if (openedHandoffKeyRef.current !== openKey) {
          openedHandoffKeyRef.current = openKey;
          openComputerPanel();
        }
        injectHandoffChat(detail);
      } else {
        openedHandoffKeyRef.current = null;
        setLoginHandoffActive(false);
      }
    };
    window.addEventListener(LOGIN_HANDOFF_WINDOW_EVENT, onHandoff);
    return () => window.removeEventListener(LOGIN_HANDOFF_WINDOW_EVENT, onHandoff);
  }, [openComputerPanel, currentChat?.id, injectHandoffChat]);

  React.useEffect(() => {
    const chatId = String(currentChat?.id || "").trim();
    if (!chatId || typeof window === "undefined") return;
    let cancelled = false;
    let inFlight = false;
    const pull = async () => {
      // One request at a time (the 12 s timeout outlives the interval), and
      // none while the tab is hidden or the device is offline.
      if (inFlight || cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      inFlight = true;
      try {
        const api = getSameOriginApiBaseUrl().replace(/\/+$/, "");
        const res = await authenticatedFetch(
          // Background refresh shares the server probe budget with the panel;
          // only an explicit user handoff action should force a fresh probe.
          `${api}/agent-computer/login-handoff?conversationId=${encodeURIComponent(chatId)}`,
          { credentials: "include", signal: AbortSignal.timeout(12_000) },
        );
        const body = await res.json().catch(() => ({}));
        if (cancelled || !res.ok || currentChatIdRef.current !== chatId ||
            (body?.conversationId != null && body.conversationId !== chatId)) return;
        if (body && body.active) {
          setLoginHandoffActive(true);
          if (body.site) setLoginHandoffSite(String(body.site));
          if (body.kind) setLoginHandoffKind(String(body.kind));
          const openKey = `${chatId}:${body.kind ? String(body.kind) : "gate"}`;
          if (openedHandoffKeyRef.current !== openKey) {
            openedHandoffKeyRef.current = openKey;
            openComputerPanel();
          }
          const detail = {
            active: true,
            conversationId: chatId,
            site: body.site ? String(body.site) : undefined,
            kind: body.kind ? String(body.kind) : undefined,
            reason: body.reason ? String(body.reason) : undefined,
            title: body.title ? String(body.title) : undefined,
            instruction: body.instruction ? String(body.instruction) : undefined,
            chatMessage: body.chatMessage ? String(body.chatMessage) : undefined,
          };
          emitLoginHandoff(detail);
          injectHandoffChat(detail);
        } else if (body && body.active === false) {
          // A later takeover opens the panel again.
          openedHandoffKeyRef.current = null;
          setLoginHandoffActive(false)
          setLoginHandoffSite("")
          setLoginHandoffKind("")
        }
      } catch {
        /* handoff poll is best-effort */
      } finally {
        inFlight = false;
      }
    };
    // Poll fast only while a takeover can actually happen (computer panel
    // open, computer use on, a turn streaming or a takeover in progress).
    const fast = (computerPanelOpen && !computerProjectPreview && !readerMode) || isComputerUseActive || isCurrentChatStreaming || loginHandoffActive;
    void pull();
    const timer = window.setInterval(() => void pull(), fast ? 2500 : 15000);
    const onWake = () => { if (document.visibilityState !== "hidden") void pull(); };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("online", onWake);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("online", onWake);
    };
  }, [currentChat?.id, openComputerPanel, computerPanelOpen, computerProjectPreview, readerMode, isComputerUseActive, isCurrentChatStreaming, loginHandoffActive, injectHandoffChat]);

  // Shared props bundle for <ActionsDropdown /> (the "+" tools button).
  // It renders in two spots: inline with the textarea while NO tool is
  // active, and as a compact chip in the bottom tools row once any tool
  // is active (so the "+" sits level with the Voz/Imágenes/Música chips).
  const actionsDropdownProps = {
    chatType, setChatType,
    currentPlan,
    isWorkModeActive, setIsWorkModeActive,
    isWebSearchActive, setIsWebSearchActive,
    isImageGenerationActive, setIsImageGenerationActive,
    isVoiceGenerationActive, setIsVoiceGenerationActive,
    isMusicGenerationActive, setIsMusicGenerationActive,
    isVideoGenerationActive, setIsVideoGenerationActive,
    isComputerUseActive, setIsComputerUseActive,
    computerUseAppMode, setComputerUseAppMode,
    computerUseStatus,
    isGmailActive, setIsGmailActive,
    isGoogleCalendarActive, setIsGoogleCalendarActive,
    isGoogleDriveActive, setIsGoogleDriveActive,
    isSpotifyActive, setIsSpotifyActive,
    isWordConnectorActive, setIsWordConnectorActive,
    isExcelConnectorActive, setIsExcelConnectorActive,
    setShowAudioPanel,
    composerSkills,
    handleComputerUseToggle, handleGmailToggle, handleGoogleCalendarToggle,
    handleGoogleDriveToggle, handleSpotifyToggle, handleWordConnectorToggle,
    handleExcelConnectorToggle,
    closeAllToolsAndConnectors,
    setAudioTab,
    handleAndUploadFiles,
    uploadVisit,
    openStudio: setStudio,
    isUploading,
    isWebSearching: academicBusy || (isCurrentChatLocalJobBusy && isWebSearching),
    isLoading: isCurrentChatLoading,
    isGeneratingImage: isCurrentChatLocalJobBusy && isGeneratingImage,
    isGeneratingVideo: isCurrentChatLocalJobBusy && isGeneratingVideo,
    isGeneratingPPT,
    isProcessingGmail: isCurrentChatLocalJobBusy && isProcessingGmail,
  };

  React.useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      resizeComposerTextarea();
      if (currentChat?.id) {
        scrollToBottom();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    currentChat?.id,
    detectedLinks.length,
    hasActiveTools,
    resizeComposerTextarea,
    scrollToBottom,
    selectedWordText,
    uploadedFiles.length,
  ]);

  useVisualViewportCssVars({
    targetRef: chatViewportRef,
    prefix: "chat",
    onSync: syncChatLayoutVars,
  });

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    let frame = 0;
    let resizeObserver: ResizeObserver | null = null;

    const scheduleSync = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        syncChatLayoutVars();
      });
    };

    syncChatLayoutVars();

    if (typeof ResizeObserver !== "undefined") {
      const readStacked = () =>
        (textareaRef.current?.closest("[data-testid='chat-composer-surface']") as HTMLElement | null)?.dataset.composerStacked;
      let lastTextareaWidth = textareaRef.current?.clientWidth ?? 0;
      let lastStacked = readStacked();
      resizeObserver = new ResizeObserver(() => {
        const width = textareaRef.current?.clientWidth ?? 0;
        const stacked = readStacked();
        if (width !== lastTextareaWidth) {
          // Re-measure the draft only for external width changes (panel,
          // sidebar, window) so re-wrapped lines are never clipped; skip the
          // width change caused by our own stacked-layout toggle.
          if (stacked === lastStacked) scheduleComposerTextareaResize();
          lastTextareaWidth = width;
        }
        lastStacked = stacked;
        scheduleSync();
      });
      if (chatHeaderRef.current) resizeObserver.observe(chatHeaderRef.current);
      if (chatComposerDockRef.current) resizeObserver.observe(chatComposerDockRef.current);
      if (textareaRef.current) resizeObserver.observe(textareaRef.current);
    }

    window.addEventListener("resize", scheduleSync);
    window.addEventListener("orientationchange", scheduleSync);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleSync);
      window.removeEventListener("orientationchange", scheduleSync);
    };
  }, [syncChatLayoutVars, scheduleComposerTextareaResize, isInitial, hasActiveTools, rightPanelActive]);

  // ─── Voice generation (deterministic text-to-speech) ─────────────────
  // Voice mode used to route through the agentic loop with a prompt that
  // *asked* a model to call generate_speech; weak fallback models often never
  // did, the finalize gate blocked, and the user got a degraded
  // "service unavailable" answer. Like image/video/music, Voice now uses a
  // dedicated, deterministic backend path that ALWAYS produces the MP3 and
  // persists it as a "Generation N" chat artifact via the same renderer.
  // Files already attached in this chat (chunked uploads included) so the
  // studio can dub/transcribe media above the direct-upload limit.
  const voiceStudioChatFiles = React.useMemo(() => {
    // Closed studio: skip the per-frame parse of every message's files.
    if (!voiceStudioOpen) return EMPTY_VOICE_STUDIO_CHAT_FILES as VoiceStudioChatFile[]
    const out: VoiceStudioChatFile[] = []
    const seen = new Set<string>()
    for (const message of currentChat?.messages || []) {
      for (const file of parseMessageFilesForRender((message as any)?.files) as any[]) {
        const id = typeof file?.id === "string" ? file.id : ""
        if (!id || seen.has(id)) continue
        seen.add(id)
        out.push({
          id,
          name: String(file?.originalName || file?.name || file?.filename || "archivo"),
          mimeType: typeof file?.mimeType === "string" ? file.mimeType : typeof file?.type === "string" ? file.type : null,
          size: Number.isFinite(Number(file?.size)) ? Number(file.size) : null,
        })
      }
    }
    return out
  }, [voiceStudioOpen, currentChat?.messages])
  const ensureVoiceStudioChatId = React.useCallback(async (): Promise<string | null> => {
    if (currentChat?.id) return currentChat.id
    try {
      const response = await apiClient.createChat({ title: "Estudio de voz", model: selectedModel })
      const id = response?.chat?.id || null
      if (id) await selectChat(id)
      return id
    } catch {
      return null
    }
  }, [currentChat?.id, selectedModel, selectChat])

  const handleVoiceGeneration = async (msg: string, filesToSend: any[] = []) => {
    const narration = (msg || '').trim();
    if (!narration) {
      toast.error('Escribe el texto que quieres convertir en voz');
      return;
    }
    if (!selectedVoiceModel || !voiceCatalogModels.some((model: any) => model?.name === selectedVoiceModel && model?.isActive === true)) {
      toast.error('No hay modelos de voz activos. Activa uno desde Administración e inténtalo de nuevo.');
      return;
    }

    let activeChat = currentChat;
    if (!activeChat) {
      try {
        const response = await apiClient.createChat({
          title: deriveSmartChatTitle(narration, filesToSend, "Nuevo chat"),
          model: selectedModel,
        });
        activeChat = response.chat;
        await selectChat(activeChat?.id ?? "");
        if (!activeChat?.id) {
          toast.error('No se pudo crear el chat para la voz');
          return;
        }
      } catch {
        toast.error('No se pudo crear el chat para la voz');
        return;
      }
    }

    voiceAbortControllerRef.current?.abort();
    const controller = new AbortController();
    voiceAbortControllerRef.current = controller;
    markLocalJobBusy(activeChat.id, controller);

    const userMessage = {
      id: `msg-user-${Date.now()}`,
      chatId: activeChat.id,
      role: 'USER' as const,
      content: narration,
      timestamp: new Date().toISOString(),
      files: snapshotComposerFilesForMessage(filesToSend),
    };
    setCurrentChat(prev => {
      if (!prev || prev.id !== activeChat!.id) return prev;
      return { ...prev, messages: [...(prev.messages || []), userMessage] };
    });

    const runningState = {
      meta: { goal: narration.slice(0, 200), model: selectedVoiceModel, tools: ['generate_speech'] },
      steps: [{
        id: 'speech-bootstrap',
        label: 'Generando audio',
        icon: 'thought',
        reasoning: `Convirtiendo el texto a voz con ${selectedVoiceModel}.`,
        status: 'running',
        toolCalls: [],
      }],
      artifacts: [],
      approvals: [],
      checkpoints: [],
      qualityGates: [],
      repairs: [],
      finalText: '',
      done: false,
    };
    const aiMessage = {
      id: `msg-ai-${Date.now() + 1}`,
      chatId: activeChat.id,
      role: 'ASSISTANT' as const,
      content: '```agent-task-state\n' + JSON.stringify(runningState) + '\n```',
      timestamp: new Date().toISOString(),
    };
    setCurrentChat(prev => {
      if (!prev || prev.id !== activeChat!.id) return prev;
      return { ...prev, messages: [...(prev.messages || []), aiMessage] };
    });
    const setBubble = (content: string) => {
      setCurrentChat(prev => {
        if (!prev || prev.id !== activeChat!.id) return prev;
        return { ...prev, messages: prev.messages.map(m => m.id === aiMessage.id ? { ...m, content } : m) };
      });
    };

    try {
      const resp = await apiClient.generateSpeechMessage({
        text: narration,
        chatId: activeChat.id,
        model: selectedVoiceModel,
        language: selectedVoiceLanguage,
        accent: selectedVoiceAccent,
        effect: selectedVoiceEffect,
        stability: selectedVoiceStability,
        voiceId: selectedVoiceModel === 'ElevenLabs' ? (selectedVoiceId || undefined) : isSiraVozModel(selectedVoiceModel) ? (selectedSiraVoiceId || undefined) : undefined,
        voiceSettings: { stability: Math.min(1, Math.max(0, selectedVoiceStability / 100)) },
      }, { signal: controller.signal });
      if (resp?.content) {
        setBubble(resp.content);
      } else {
        throw new Error('El servicio de voz no devolvió audio.');
      }
      toast.success(resp?.model ? `Audio generado con ${resp.model}` : 'Audio generado');
      if (activeChat?.id) selectChat(activeChat.id);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        const cancelledState = {
          ...runningState,
          done: true,
          error: 'aborted',
          steps: runningState.steps.map(s => ({ ...s, label: 'Generación detenida', status: 'error' })),
        };
        setBubble('```agent-task-state\n' + JSON.stringify(cancelledState) + '\n```');
        return;
      }
      const friendly = err?.message || 'No se pudo generar el audio. Intenta de nuevo.';
      const errorState = {
        ...runningState,
        done: true,
        error: friendly,
        steps: runningState.steps.map(s => ({ ...s, status: 'error' })),
      };
      setBubble('```agent-task-state\n' + JSON.stringify(errorState) + '\n```');
      toast.error(friendly);
    } finally {
      if (voiceAbortControllerRef.current === controller) {
        voiceAbortControllerRef.current = null;
      }
      markLocalJobIdle(activeChat.id, controller);
    }
  };

  // Edit-and-resend while Voice mode is active: regenerate the audio in place
  // with the modified text instead of falling through to normal chat. Reuses
  // editUserMessage (updates the user message + deletes the stale audio in the
  // DB), then calls the deterministic speech endpoint with regenerate:true so
  // only the new assistant audio is persisted (no duplicate user message).
  const handleVoiceEditResend = async (messageId: string, newContent: string) => {
    const narration = (newContent || '').trim();
    if (!currentChat) return;
    if (!narration) {
      toast.error('Escribe el texto que quieres convertir en voz');
      return;
    }
    const chatId = currentChat.id;
    const idx = currentChat.messages.findIndex(m => m.id === messageId);
    if (idx === -1) {
      // The edited message vanished — fall back to a fresh voice turn.
      await handleVoiceGeneration(narration, []);
      return;
    }
    const messagesUpToEdit = currentChat.messages.slice(0, idx);
    const updatedUserMessage = { ...currentChat.messages[idx], content: narration };
    const runningState = {
      meta: { goal: narration.slice(0, 200), model: selectedVoiceModel, tools: ['generate_speech'] },
      steps: [{
        id: 'speech-bootstrap',
        label: 'Regenerando audio',
        icon: 'thought',
        reasoning: `Convirtiendo el texto editado a voz con ${selectedVoiceModel}.`,
        status: 'running',
        toolCalls: [],
      }],
      artifacts: [],
      approvals: [],
      checkpoints: [],
      qualityGates: [],
      repairs: [],
      finalText: '',
      done: false,
    };
    const aiMessage = {
      id: `msg-ai-voice-regen-${Date.now()}`,
      chatId,
      role: 'ASSISTANT' as const,
      content: '```agent-task-state\n' + JSON.stringify(runningState) + '\n```',
      timestamp: new Date().toISOString(),
    };
    setCurrentChat(prev => {
      if (!prev || prev.id !== chatId) return prev;
      return { ...prev, messages: [...messagesUpToEdit, updatedUserMessage, aiMessage] };
    });
    const setBubble = (content: string) => {
      setCurrentChat(prev => {
        if (!prev || prev.id !== chatId) return prev;
        return { ...prev, messages: prev.messages.map(m => m.id === aiMessage.id ? { ...m, content } : m) };
      });
    };

    voiceAbortControllerRef.current?.abort();
    const controller = new AbortController();
    voiceAbortControllerRef.current = controller;
    markLocalJobBusy(chatId, controller);
    isGeneratingVoiceRef.current = true;
    setIsGeneratingVoice(true);
    try {
      // Persist the edit + delete the stale subsequent messages server-side.
      await apiClient.editUserMessage(messageId, { content: narration });
      const resp = await apiClient.generateSpeechMessage({
        text: narration,
        chatId,
        regenerate: true,
        model: selectedVoiceModel,
        language: selectedVoiceLanguage,
        accent: selectedVoiceAccent,
        effect: selectedVoiceEffect,
        stability: selectedVoiceStability,
        voiceId: selectedVoiceModel === 'ElevenLabs' ? (selectedVoiceId || undefined) : isSiraVozModel(selectedVoiceModel) ? (selectedSiraVoiceId || undefined) : undefined,
        voiceSettings: { stability: Math.min(1, Math.max(0, selectedVoiceStability / 100)) },
      }, { signal: controller.signal });
      if (resp?.content) {
        setBubble(resp.content);
      } else {
        throw new Error('El servicio de voz no devolvió audio.');
      }
      toast.success(resp?.model ? `Audio regenerado con ${resp.model}` : 'Audio regenerado');
      if (chatId) selectChat(chatId);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        const cancelledState = {
          ...runningState,
          done: true,
          error: 'aborted',
          steps: runningState.steps.map(s => ({ ...s, label: 'Generación detenida', status: 'error' })),
        };
        setBubble('```agent-task-state\n' + JSON.stringify(cancelledState) + '\n```');
        return;
      }
      const friendly = err?.message || 'No se pudo regenerar el audio. Intenta de nuevo.';
      const errorState = {
        ...runningState,
        done: true,
        error: friendly,
        steps: runningState.steps.map(s => ({ ...s, status: 'error' })),
      };
      setBubble('```agent-task-state\n' + JSON.stringify(errorState) + '\n```');
      toast.error(friendly);
    } finally {
      if (voiceAbortControllerRef.current === controller) {
        voiceAbortControllerRef.current = null;
      }
      isGeneratingVoiceRef.current = false;
      setIsGeneratingVoice(false);
      markLocalJobIdle(chatId, controller);
    }
  };

  // Stable wrapper passed to the memoized MessageComponent. A ref keeps the
  // latest closure (isVoiceGenerationActive can toggle after the message
  // rendered) while the callback identity stays constant so memo isn't broken.
  const editRegenRef = React.useRef<(messageId: string, newContent: string, files?: any[]) => RevisionDispatch>(() => "keep");
  React.useEffect(() => {
    editRegenRef.current = (messageId: string, newContent: string, files?: any[]) => {
      const chat: typeof currentChat = currentChatRef.current
      const message = chat?.messages?.find(item => item.id === messageId && item.role === "USER")
      if (!chat?.id || !message || message.chatId !== chat.id || !queueOwnerId || chat.id !== currentChatId
        || (chat.userId && chat.userId !== queueOwnerId)) return "keep"
      if (isQuoteTurn(message)) return "keep"
      const prompt = newContent.trim()
      const revision = documentRevision(message, prompt)
      if (revision) {
        if (revision.kind === "draft") {
          if (inputRef.current.trim() || textareaRef.current?.value?.trim() || uploadedFilesRef.current.length) {
            toast.info("Hay un borrador en el chat. Guárdalo antes de mover esta instrucción.")
            return "keep"
          }
          inputRef.current = prompt
          setInput(prompt)
          chatDraft.save(prompt)
          requestAnimationFrame(() => { if (currentChatIdRef.current === chat.id) textareaRef.current?.focus() })
          return "accepted"
        }
        const latch = sendInFlightChatsRef.current
        if (!prompt || prompt.length > 8000 || !isActiveCatalogSelection(selectedModel, availableModels)) {
          toast.error("Revisa la instrucción y el modelo elegido antes de continuar.")
          return "keep"
        }
        if (isCurrentChatStreaming || chat.id.startsWith("temp-chat-") || activeLocalJobChatIdsRef.current.has(chat.id)
          || latch.has(chat.id) || isUploading || pendingMsgQueueRef.current.some(item =>
            item.ownerId === queueOwnerId && item.chatId === chat.id)) {
          toast.info("Espera a que terminen los envíos pendientes de esta conversación.")
          return "keep"
        }
        if (composerBlocksTools(readComposerPermission(queueOwnerId))) {
          toast.info("Los permisos del chat no permiten crear otra copia.")
          return "keep"
        }
        latch.add(chat.id)
        const key = safeUUID()
        const request = revision.kind === "attached"
          ? startDocumentSandbox(prompt, revision.attachments, key, undefined, undefined, "attached")
          : addMessage(prompt, [], chat, false, "doc", {
            preserveComposerAttachments: true, idempotencyKey: key, documentRevision: true,
          })
        void request.catch(error => {
          if (currentChatIdRef.current === chat.id && currentChatRef.current?.userId === queueOwnerId) {
            toast.error(error instanceof Error ? error.message : "No pude crear la copia. La conversación se conserva.")
          }
        }).finally(() => { latch.delete(chat.id) })
        return "accepted"
      }
      if (isVoiceGenerationActive) {
        void handleVoiceEditResend(messageId, newContent);
        return;
      }
      editAndRegenerate(messageId, newContent, files);
    };
  });
  const editAndRegenerateRouter = React.useCallback((messageId: string, newContent: string, files?: any[]) => {
    return editRegenRef.current(messageId, newContent, files);
  }, []);

  const handleMusicGeneration = async (msg: string, filesToSend: any[] = []) => {
    const description = (msg || '').trim();
    if (!description) {
      toast.error('Describe la música que quieres crear');
      return;
    }
    if (!selectedMusicModel || !musicCatalogModels.some((model: any) => model?.name === selectedMusicModel && model?.isActive === true)) {
      toast.error('No hay modelos de música activos. Activa uno desde Administración e inténtalo de nuevo.');
      return;
    }

    let activeChat = currentChat;
    if (!activeChat) {
      try {
        const response = await apiClient.createChat({
          title: deriveSmartChatTitle(description, filesToSend, "Nuevo chat"),
          model: selectedModel,
        });
        activeChat = response.chat;
        await selectChat(activeChat?.id ?? "");
        if (!activeChat?.id) {
          toast.error('No se pudo crear el chat para la música');
          return;
        }
      } catch {
        toast.error('No se pudo crear el chat para la música');
        return;
      }
    }

    musicAbortControllerRef.current?.abort();
    const controller = new AbortController();
    musicAbortControllerRef.current = controller;
    markLocalJobBusy(activeChat.id, controller);

    const userMessage = {
      id: `msg-user-${Date.now()}`,
      chatId: activeChat.id,
      role: 'USER' as const,
      content: description,
      timestamp: new Date().toISOString(),
      files: snapshotComposerFilesForMessage(filesToSend),
    };
    setCurrentChat(prev => {
      if (!prev || prev.id !== activeChat!.id) return prev;
      return { ...prev, messages: [...(prev.messages || []), userMessage] };
    });

    const runningState = {
      meta: { goal: description.slice(0, 200), model: selectedMusicModel, tools: ['generate_music'] },
      steps: [{
        id: 'music-bootstrap',
        label: 'Componiendo música',
        icon: 'thought',
        reasoning: `Generando una pista original con ${selectedMusicModel} (${selectedMusicStyle} / ${selectedMusicMood} / ${selectedMusicEffect} / ${selectedMusicDuration}s).`,
        status: 'running',
        toolCalls: [],
      }],
      artifacts: [],
      approvals: [],
      checkpoints: [],
      qualityGates: [],
      repairs: [],
      finalText: '',
      done: false,
    };
    const aiMessage = {
      id: `msg-ai-${Date.now() + 1}`,
      chatId: activeChat.id,
      role: 'ASSISTANT' as const,
      content: '```agent-task-state\n' + JSON.stringify(runningState) + '\n```',
      timestamp: new Date().toISOString(),
    };
    setCurrentChat(prev => {
      if (!prev || prev.id !== activeChat!.id) return prev;
      return { ...prev, messages: [...(prev.messages || []), aiMessage] };
    });
    const setBubble = (content: string) => {
      setCurrentChat(prev => {
        if (!prev || prev.id !== activeChat!.id) return prev;
        return { ...prev, messages: prev.messages.map(m => m.id === aiMessage.id ? { ...m, content } : m) };
      });
    };

    try {
      const resp = await apiClient.generateMusicMessage({
        text: description,
        chatId: activeChat.id,
        durationSeconds: selectedMusicDuration,
        style: selectedMusicStyle,
        mood: selectedMusicMood,
        effect: selectedMusicEffect,
        influence: selectedMusicInfluence,
        model: selectedMusicModel,
      }, { signal: controller.signal });
      if (resp?.content) {
        setBubble(resp.content);
      } else {
        throw new Error('El servicio de música no devolvió audio.');
      }
      toast.success(resp?.model ? `Música generada con ${resp.model}` : 'Música generada');
      if (activeChat?.id) selectChat(activeChat.id);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        const cancelledState = {
          ...runningState,
          done: true,
          error: 'aborted',
          steps: runningState.steps.map(s => ({ ...s, label: 'Generación detenida', status: 'error' })),
        };
        setBubble('```agent-task-state\n' + JSON.stringify(cancelledState) + '\n```');
        return;
      }
      const friendly = err?.message || 'No se pudo generar la música. Intenta de nuevo.';
      const errorState = {
        ...runningState,
        done: true,
        error: friendly,
        steps: runningState.steps.map(s => ({ ...s, status: 'error' })),
      };
      setBubble('```agent-task-state\n' + JSON.stringify(errorState) + '\n```');
      toast.error(friendly);
    } finally {
      if (musicAbortControllerRef.current === controller) {
        musicAbortControllerRef.current = null;
      }
      markLocalJobIdle(activeChat.id, controller);
    }
  };

  // ─── Agent task (Claude-style step cards) ────────────────────────────
  // The chat bubble's `content` becomes a JSON-encoded payload wrapped
  // in a sentinel fence (```agent-task-state ... ```). MessageComponent
  // detects the fence and renders <AgenticStepsRenderer state={...}/>.
  // This way step cards live INSIDE the regular message bubble — no
  // parallel surface to maintain — and the persisted message survives
  // a chat reload (the JSON is the source of truth for replay).
  const handleAgentTask = async (
    goalText: string,
    filesToSend: any[] = [],
    options: { userMessageAlreadyAdded?: boolean; assistantMessageId?: string; displayGoal?: string; idempotencyKey?: string; queuedSkills?: string[]; turnRevision?: string; onLaunchReceipt?: SaveQueuedLaunch } = {},
  ): Promise<boolean> => {
    if (!goalText) {
      toast.error('Please enter a task');
      return false;
    }
    const taskOwner = queueOwnerId
    const ownsTask = () => Boolean(taskOwner) && queueOwnerRef.current === taskOwner
    const visible = currentChatRef.current
    // A delayed classifier can finish after the optimistic chat has rendered.
    // Accept only this visit's placeholder and this exact turn, even if a
    // different chat contains a verbatim copy of the prompt.
    const ownsOptimisticChat = currentChatId === null && options.userMessageAlreadyAdded &&
      !!options.idempotencyKey && !!options.assistantMessageId &&
      currentChatIdRef.current === unboundComposerChatId && visible?.id === unboundComposerChatId &&
      (!visible.userId || visible.userId === taskOwner) &&
      visible.messages?.some((row: any) => row.id === options.assistantMessageId && row.role === "ASSISTANT") &&
      hasUserTurnForGoal(visible.messages, goalText, undefined, options.idempotencyKey)
    if (!ownsTask() || (currentChatIdRef.current !== currentChatId && !ownsOptimisticChat)) return false
    const taskPermission = readComposerPermission(taskOwner)
    const taskRevision = options.turnRevision ?? composerRevision(taskOwner)
    if (!sameComposerRevision(taskOwner, taskRevision) || !supportsBackgroundTask(taskPermission, taskOwner)) {
      toast.error("Esta tarea necesita revisión en el chat. Se conservó el mensaje.")
      return false
    }
    const { userMessageAlreadyAdded = false, assistantMessageId, displayGoal = goalText } = options;
    const turnIdempotencyKey = options.idempotencyKey?.trim() || undefined;
    const turnMetadata = turnIdempotencyKey ? JSON.stringify({ idempotencyKey: turnIdempotencyKey }) : undefined;
    const systemContract = PROFESSIONAL_CAPABILITY_CONTRACTS.agent_task || '';
    // Skills picked in «+ → Skills» ride this task only (claude.ai).
    const turnSkills = options.queuedSkills ?? composerSkills.selectedNames;

    let activeChat = currentChatRef.current;
    const liveChatId = activeChat?.id != null ? String(activeChat.id) : '';
    const needsRealChat = !activeChat || liveChatId.startsWith('temp-chat-');

    if (needsRealChat) {
      try {
        const response = await apiClient.createChat({
          title: deriveSmartChatTitle(displayGoal, filesToSend, "Nuevo chat"),
          model: selectedModel,
          ...(turnIdempotencyKey ? { idempotencyKey: turnIdempotencyKey } : {}),
        });
        activeChat = response.chat;
        if (activeChat?.userId && activeChat.userId !== taskOwner) return false;
        if (!ownsTask() || (currentChatIdRef.current || '') !== liveChatId) return false;
        if (!activeChat?.id) throw new Error('chat_creation_failed');
        bindCreatedChat(activeChat.id, liveChatId);
        await selectChat(activeChat.id);
        if (!ownsTask() || ![liveChatId, activeChat.id].includes(currentChatIdRef.current || '')) return false;
      } catch (err) {
        if (ownsTask()) toast.error('No se pudo crear el chat para esta tarea.');
        return false;
      }
    }

    if (!sameComposerRevision(taskOwner, taskRevision) || taskPermission !== readComposerPermission(taskOwner) ||
        !supportsBackgroundTask(taskPermission, taskOwner)) {
      toast.info("Los permisos cambiaron. Revisa el mensaje antes de enviarlo.");
      return false;
    }
    // Bind to the confirmed chat before opening a computer. The agent
    // performs the authorized navigation. Never send the task as a search
    // query or issue a second navigation from the browser panel.
    if (isLiveComputerUsePrompt(goalText) || isComputerRequestPrompt(goalText)) {
      openComputerPanel({ browser: true, agentNavigating: true, createdChatId: activeChat.id,
        url: browserUrlFromPrompt(displayGoal, { automatic: true }) })
    }
    const controller = new AbortController();
    const ownsStream = () => ownsTask() && localJobControllersRef.current.get(activeChat.id) === controller;
    setIsWebSearching(true); // reuse the busy flag — Stop button is wired the same way
    markLocalJobBusy(activeChat.id, controller);

    const isTempChatId = (id: unknown) => typeof id === 'string' && id.startsWith('temp-chat-');
    const shouldAdoptTempOntoReal = (prev: any) => Boolean(
      prev &&
      prev.id === liveChatId && isTempChatId(prev.id) &&
      activeChat?.id &&
      !isTempChatId(activeChat.id) &&
      prev.id !== activeChat.id,
    );
    // «Already added» means THIS goal is the latest user turn — a chat with
    // history has plenty of older user messages that must not hide the new
    // request until the server persists it.
    const liveHasUserTurn = hasUserTurnForGoal(currentChatRef.current?.messages, displayGoal, undefined, turnIdempotencyKey);

    try {
      // Graft a USER turn with files after createChat/selectChat even when the
      // optimistic path set userMessageAlreadyAdded: true — that flag is stale
      // if the temp-chat row was dropped while the real id was selected.
      if (!userMessageAlreadyAdded || !liveHasUserTurn) {
        const userMessage = {
          id: `msg-user-${Date.now()}`,
          chatId: activeChat.id,
          role: 'USER' as const,
          content: displayGoal,
          timestamp: new Date().toISOString(),
          files: snapshotComposerFilesForMessage(filesToSend),
          metadata: turnMetadata,
        };
        setCurrentChat(prev => {
          if (!ownsTask()) return prev;
          const adoptingTemp = shouldAdoptTempOntoReal(prev);
          if (!prev) return { ...activeChat, messages: [userMessage] } as any;
          if (prev.id !== activeChat.id && !adoptingTemp) return prev;
          const baseMessages = prev.messages || [];
          const nextChat = adoptingTemp ? { ...activeChat, messages: baseMessages } : prev;
          if (hasUserTurnForGoal(baseMessages, displayGoal, undefined, turnIdempotencyKey)) return nextChat;
          return { ...nextChat, messages: [...baseMessages, userMessage] };
        });
      }

      const clientBootstrapStepId = 'client-agent-bootstrap';
      const resolvedAssistantMessageId = assistantMessageId || `msg-ai-${Date.now() + 1}`;
      const makeInitialTaskState = (): AgentTaskState => ({
        ...initialAgentState,
        meta: {
          ...(initialAgentState.meta || {}),
          assistantMessageId: resolvedAssistantMessageId,
        },
        steps: [{
          id: clientBootstrapStepId,
          label: 'Analizando solicitud',
          icon: 'thought',
          reasoning: 'Preparando el plan, las fuentes y las herramientas antes de ejecutar la tarea.',
          status: 'running',
          retryCount: 1,
          toolCalls: [],
        }],
        artifacts: [],
        approvals: [],
        checkpoints: [],
        qualityGates: [],
        repairs: [],
      });
      const settleClientBootstrapStep = (current: AgentTaskState): AgentTaskState => {
        if (!current.steps.some(step => step.id === clientBootstrapStepId && step.status === 'running')) return current;
        return {
          ...current,
          steps: current.steps.map(step =>
            step.id === clientBootstrapStepId ? { ...step, status: 'done' as const } : step
          ),
        };
      };

      const initialTaskState = makeInitialTaskState();
      const aiMessage = {
        id: resolvedAssistantMessageId,
        chatId: activeChat.id,
        role: 'ASSISTANT' as const,
        content: '```agent-task-state\n' + JSON.stringify(initialTaskState) + '\n```',
        timestamp: new Date().toISOString(),
        metadata: turnMetadata,
      };
      setCurrentChat(prev => {
        if (!ownsTask()) return prev;
        const adoptingTemp = shouldAdoptTempOntoReal(prev);
        if (!prev) {
          const seeded = (currentChatRef.current?.messages || []).filter(Boolean);
          const withUser = hasUserTurnForGoal(seeded, displayGoal, undefined, turnIdempotencyKey)
            ? seeded
            : [...seeded, {
                id: `msg-user-${Date.now()}`,
                chatId: activeChat.id,
                role: 'USER' as const,
                content: displayGoal,
                timestamp: new Date().toISOString(),
                files: snapshotComposerFilesForMessage(filesToSend),
                metadata: turnMetadata,
              }];
          return { ...activeChat, messages: [...withUser, aiMessage] } as any;
        }
        if (prev.id !== activeChat.id && !adoptingTemp) return prev;
        const messages = prev.messages || [];
        const replaced = messages.some(m => m.id === aiMessage.id);
        return {
          ...(adoptingTemp ? { ...activeChat } : prev),
          messages: replaced
            ? messages.map(m => m.id === aiMessage.id ? { ...m, ...aiMessage, error: undefined, progressStage: undefined, progressPct: undefined } : m)
            : [...messages, aiMessage],
        };
      });

      const updateBubble = (state: AgentTaskState) => {
        const fenced = '```agent-task-state\n' + JSON.stringify(state) + '\n```' +
          (state.finalText ? '\n\n' + state.finalText : '');
        setCurrentChat(prev => {
          if (!ownsTask() || !prev || prev.id !== activeChat.id) return prev;
          return {
            ...prev,
            messages: prev.messages.map(m => m.id === aiMessage.id ? { ...m, content: fenced } : m),
          };
        });
      };

      searchAbortControllerRef.current = controller;
      currentAgentTaskIdRef.current = null;

      let state: AgentTaskState = makeInitialTaskState();
      let taskWasAborted = false;
      try {
        const fileIds = collectUploadFileIds(filesToSend);
        const fileMetadata = buildAgentFileMetadata(filesToSend);
        for await (const evt of agentTaskService.runIterator({
          goal: goalText,
          onLaunchReceipt: options.onLaunchReceipt,
          displayGoal,
          permission: taskPermission,
          idempotencyKey: turnIdempotencyKey,
          systemContract,
          files: fileIds,
          fileMetadata,
          chatId: activeChat.id,
          lastArtifactId: pickLastArtifactId(activeChat.messages || []),
          model: selectedModel,
          maxSteps: 80,
          maxRuntimeMs: 2 * 60 * 60 * 1000,
          ...(turnSkills.length ? { skills: turnSkills } : {}),
          signal: controller.signal,
        })) {
          if (controller.signal.aborted || !ownsStream()) {
            taskWasAborted = true;
            break;
          }
          const taskIdFromEvent = (evt as any).taskId;
          if (taskIdFromEvent) {
            if (searchAbortControllerRef.current === controller) currentAgentTaskIdRef.current = taskIdFromEvent;
            agentTaskIdsByChatRef.current.set(activeChat.id, taskIdFromEvent);
          }
          const eventType = (evt as any).type;
          if (eventType === 'step_start' || eventType === 'final_text' || eventType === 'done' || eventType === 'error') {
            state = settleClientBootstrapStep(state);
          }
          state = reduceEvent(state, evt);
          updateBubble(state);
        }
        // Stream closed cleanly — surface the "I'm done but there's
        // nothing to show" failure mode that previously left the
        // bubble empty (no artifact, no final_text, no error event).
        // The renderer hides itself when state.done && !state.error
        // && !hasDeliverable, so without this nudge the user sees a
        // blank message after the spinner disappears.
        if (!ownsStream()) return false;
        const finalTextEmpty = !state.finalText || !state.finalText.trim();
        const noArtifacts = !state.artifacts || state.artifacts.length === 0;
        if (!state.done) {
          state = { ...state, done: true, error: state.error || normalizeAgentTaskErrorMessage('stream_closed_without_done') };
          updateBubble(state);
        } else if (!state.error && finalTextEmpty && noArtifacts) {
          state = { ...state, error: 'La respuesta terminó sin texto. Comprueba el resultado de la tarea.' };
          updateBubble(state);
        }
      } catch (err: any) {
        if (!ownsStream()) return false;
        if (controller.signal.aborted || /abort/i.test(err?.message || '')) {
          taskWasAborted = true;
          state = { ...state, done: true, error: 'aborted' };
          updateBubble(state);
        } else {
          const friendly = normalizeAgentTaskErrorMessage(err);
          state = { ...state, done: true, error: friendly };
          updateBubble(state);
        }
      }

      markLocalJobIdle(activeChat.id, controller);
      if (searchAbortControllerRef.current === controller) {
        setIsWebSearching(false);
        searchAbortControllerRef.current = null;
        currentAgentTaskIdRef.current = null;
      }
      if (taskWasAborted || state.error === 'aborted') {
        toast.info('Tarea detenida');
      } else if (state.error) {
        toast.error(normalizeAgentTaskErrorMessage(state.error));
      } else if (state.stoppedReason === 'media_delivery_handoff') {
        // The transcription goes on in the background; nothing finished yet.
        toast.info('Sigo transcribiendo: te aviso aquí cuando termine');
      } else if (state.stoppedReason === 'media_delivery_amended') {
        toast.info('Anotado: lo sumo a la transcripción en curso');
      } else {
        toast.success('Tarea completada');
      }
      // The task belongs to `activeChat`, but the user may have navigated to a
      // different conversation while it was running. Refresh only when that
      // chat is still visible; selecting the completed task's chat here would
      // steal focus and break the background-work contract.
      if (activeChat?.id && currentChatIdRef.current === activeChat.id) {
        void selectChat(activeChat.id);
      }
      return !taskWasAborted && !state.error;
    } catch (err: any) {
      if (!ownsStream()) return false;
      toast.error(normalizeAgentTaskErrorMessage(err));
      markLocalJobIdle(activeChat?.id, controller);
      if (searchAbortControllerRef.current === controller) {
        setIsWebSearching(false);
        searchAbortControllerRef.current = null;
        currentAgentTaskIdRef.current = null;
      }
      return false;
    }
  };

  function FeatureRow({ icon, title, desc, included = true }: { icon: React.ReactNode; title: string; desc: string; included?: boolean }) {
    return (
      <div className={`flex items-start gap-3 ${included ? '' : 'opacity-60'}`}>
        <div className="w-8 h-8 rounded-md bg-muted/20 flex items-center justify-center text-muted-foreground">
          {icon}
        </div>
        <div>
          <div className="font-medium text-sm">{title}</div>
          <div className="text-xs text-muted-foreground">{desc}</div>
        </div>
      </div>
    );
  }

  return (
    <TaskRetryContext.Provider value={retryHost}>
    <ResearchActions.Provider value={researchActions}>
    <div
      ref={chatViewportRef}
      className="chat-viewport sira-workspace flex flex-col relative overflow-hidden"
      data-initial={isInitial}
      data-mode={codingView ? "coding" : "chat"}
      data-split={rightPanelActive}
      onDragEnter={handleDragIn}
      onDragOver={handleDrag}
      onDragLeave={handleDragOut}
      onDrop={handleDrop}
    >
      {useWorkspaceHeading && <h1 className="sr-only">{tComposer("workspace")}</h1>}
      {studio && (typeof studio === "string" || studio.scope === workspaceScope) && (
        <DocumentStudio key={workspaceScope} start={typeof studio === "string" ? studio : studio.source ? "edit" : "new"}
          source={typeof studio === "string" ? undefined : studio.source}
          prepared={typeof studio === "string" ? undefined : studio.prepared}
          answer={typeof studio === "string" ? undefined : studio.answer} onClose={() => setStudio(null)}
          onAttach={async file => {
            if (currentChatId !== currentChatIdRef.current || queueOwnerRef.current !== queueOwnerId) return false
            return Boolean(await handleAndUploadFiles(filesToFileList([file]), "document-studio"))
          }} />
      )}
      {isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm">
          <div className="composer-drop-ants pointer-events-none absolute inset-4 rounded-3xl" aria-hidden />
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-primary/70 bg-background/95 p-10 text-center shadow-2xl">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <Upload className="h-7 w-7" />
            </div>
            <p className="text-base font-semibold">Suelta tus archivos aquí</p>
            <p className="text-xs leading-5 text-muted-foreground">
              Cualquier formato: PDF, Office, código, datos, correos, comprimidos, CAD, imágenes, audio y video; hasta 100 audios o vídeos por mensaje. Hasta 1 GB por documento; audio y video hasta 10 GB (unas 10 horas por archivo). Se conserva el orden en que los sueltes.
            </p>
          </div>
        </div>
      )}

      {/* Floating "reopen sidebar" button — appears when the sidebar
          is collapsed (we auto-collapse on Word/Excel/image/video to
          reclaim horizontal real estate). Pinned to the viewport edge
          so the user can always pop the sidebar back with one click. */}
      {/* Desktop only: mobile reopens the sheet from the header button,
          so the mid-screen tab never floats over message text on phones. */}
      {!sidebarOpen && !isSidebarMobile && (
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          title="Mostrar sidebar"
          aria-label="Mostrar sidebar"
          className="fixed left-0 top-1/2 -translate-y-1/2 z-50 flex h-10 w-6 items-center justify-center rounded-r-md border border-l-0 border-border/60 bg-background/90 text-muted-foreground shadow-sm backdrop-blur-sm transition-all duration-200 hover:w-8 hover:bg-background hover:text-foreground"
        >
          <SidebarOvalIcon className="h-4 w-4" />
        </button>
      )}

      <div ref={splitContainerRef} className="flex flex-1 overflow-hidden w-full relative">
        {/* Left pane — chat. When a right-side tool panel is active we
            share width with it via the resizable divider; otherwise we
            take the full container. min-w-0 so children can shrink. */}
        <div
          style={rightPanelActive && !coworkMobileFullscreen
            ? {
                flex: '1 1 auto',
                minWidth: SPLIT_LEFT_MIN_PX,
                transition: isDraggingSplit ? undefined : 'flex-basis 300ms ease',
              }
            : undefined}
          className={cn(
            "workspace-chat-pane relative h-full min-w-0 flex-col overflow-hidden",
            coworkMobileFullscreen ? "hidden" : "flex",
            !rightPanelActive && "w-full",
            voiceStudioOpen && voiceStudioTab === "voices" && "md:pr-[320px]",
          )}
        >
          <VoiceStudioModal
            open={voiceStudioOpen}
            onOpenChange={setVoiceStudioOpen}
            initialTab={voiceStudioTab}
            catalogVoiceId={selectedVoiceId}
            onSelectCatalogVoice={selectedVoiceModel === "ElevenLabs" ? handleSelectVoice : undefined}
            selectedVoiceId={selectedSiraVoiceId || null}
            onSelectVoice={handleSelectSiraVoice}
            language={selectedVoiceLanguage}
            languageOptions={VOICE_LANGUAGE_OPTIONS}
            chatFiles={voiceStudioChatFiles}
            ensureChatId={ensureVoiceStudioChatId}
            onJobFinished={(job) => { if (job?.chatId) void selectChat(job.chatId) }}
            onInsertText={(text) => setInput((prev) => (prev ? `${prev}\n\n${text}` : text))}
          />
          {/* Header */}
          <div ref={chatHeaderRef} className="chat-mobile-header absolute top-0 left-0 right-0 z-10">
            <div className="chat-header-row flex items-center justify-between">
              <div className="chat-header-left flex min-w-0 items-center gap-2">
                {/* Desktop toggles the sidebar from its own header; on mobile
                    the sheet needs an opener here — a quiet 40px ghost icon,
                    not the old prominent hamburger disc. */}
                {isSidebarMobile && !sidebarOpenMobile ? (
                  <button
                    type="button"
                    onClick={() => setSidebarOpenMobile(true)}
                    aria-label="Abrir el menú lateral"
                    title="Abrir el menú"
                    data-testid="chat-mobile-sidebar-open"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 md:hidden"
                  >
                    <SidebarOvalIcon className="h-[18px] w-[18px]" />
                  </button>
                ) : null}
                {isInitial && codingView && (
                  <span className="coding-session-label truncate" data-testid="coding-new-session-title">
                    Nueva sesión
                  </span>
                )}
                {!isInitial && <>
                <ChatComputerBadge working={isForegroundWorkRunning} active={computerPanelOpen && !computerBrowserMode} onOpen={toggleComputerPanel} />
                <ChatTitleMenu
                  ownerId={prefillOwner}
                  chat={currentChat?.id ? { id: currentChat.id, title: currentChat.title, isPinned: (currentChat as any).isPinned } : null}
                />
                </>}
              </div>
              <WorkspaceModes mode={codingView ? "coding" : "chat"} onSelect={mode => {
                selectMode(mode)
                pendingEditor.current = mode === "coding" && !codeWorkspace
                if (mode === "chat") setCodePanelOpen(false)
                else if (codeWorkspace && !codePanelOpen) void openCodePanel()
                else if (readerOpen) {
                  returningReader.pause()
                  setComputerTarget(null)
                }
              }} />
              <div className="chat-header-actions flex shrink-0 items-center gap-0.5">
                <WorkspaceMemory key={user?.id} open={memoryOpen} onOpenChange={setMemoryOpen} />
                {(!isInitial || codingView || hasActiveTools || uploadedFiles.length > 0 || readerOpen || (isSidebarMobile && input.length > 0)) && (
                  <button type="button" className="workspace-icon workspace-reader-toggle" title={tComposer("searchAction")}
                    aria-label={tComposer("searchAction")} data-testid="workspace-open-reader" aria-pressed={readerOpen}
                    onClick={() => readerOpen ? setComputerTarget(null) : openComputerPanel({ reader: true })}>
                    <Search />
                  </button>
                )}
                {codeWorkspace && (
                  <Button
                    variant={codePanelOpen ? "secondary" : "ghost"}
                    size="icon"
                    onClick={() => { pendingEditor.current = false
                      if (codePanelOpen) setCodePanelOpen(false)
                      else { selectMode("coding"); void openCodePanel() } }}
                    title={`Código · ${codeWorkspace.projectName}`}
                    aria-label="Código"
                    aria-pressed={codePanelOpen}
                    data-testid="chat-code-button"
                    disabled={codeOpening}
                    className="chat-header-icon-btn h-9 w-9 rounded-md text-muted-foreground hover:text-foreground"
                  >
                    <Code2 className="h-[18px] w-[18px]" />
                  </Button>
                )}
                {isInitial ? (
                  <ChatComputerBadge working={isForegroundWorkRunning} active={computerPanelOpen && !computerBrowserMode} onOpen={toggleComputerPanel}
                    className="chat-header-icon-btn chat-computer-action h-9 w-9" />
                ) : (
                <Button
                  variant={computerPanelOpen && !computerBrowserMode ? "secondary" : "ghost"}
                  size="icon"
                  onClick={() => computerPanelOpen && !computerBrowserMode ? setComputerTarget(null) : openComputerPanel()}
                  title="Computadora"
                  aria-label="Computadora"
                  aria-pressed={computerPanelOpen && !computerBrowserMode}
                  data-testid="chat-computer-button"
                  className="chat-header-icon-btn chat-computer-action h-9 w-9 rounded-md text-muted-foreground hover:text-foreground"
                >
                  <Monitor className="h-[18px] w-[18px]" />
                </Button>
                )}
                <Button
                  variant={computerPanelOpen && computerBrowserMode && !readerMode ? "secondary" : "ghost"}
                  size="icon"
                  onClick={toggleBrowserPanel}
                  title="Navegador"
                  aria-label="Navegador"
                  aria-pressed={computerPanelOpen && computerBrowserMode && !readerMode}
                  data-testid="chat-browser-button"
                  className="chat-header-icon-btn chat-browser-action h-9 w-9 rounded-md text-muted-foreground hover:text-foreground"
                >
                  <Globe className="h-[18px] w-[18px]" />
                </Button>
                {/* Complete Chat Share Button - only show if there's a chat with messages.
                    Hidden when a right-side panel (preview/artifact/connector) is
                    active so the header fits the narrower pane. */}
                {currentChat?.id && currentChat?.messages && currentChat.messages.length > 0 && !showAudioPanel && !rightPanelActive && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleCompleteShare}
                    title="Compartir conversación completa"
                    aria-label="Compartir conversación completa"
                    className="chat-header-icon-btn chat-share-action ml-1 h-8 gap-1.5 rounded-full border-border/70 bg-transparent px-3 text-[13px] font-medium text-foreground/85 shadow-none hover:bg-muted/70 hover:text-foreground"
                  >
                    <Share className="h-[15px] w-[15px]" />
                    <span>Compartir</span>
                  </Button>
                )}
                {/* WhatsApp CTA — marketing surface; hide it when the pane
                    is narrow (split active) so the primary controls stay visible. */}
                {!rightPanelActive && (
                  <WhatsAppButton
                    className="chat-header-icon-btn chat-optional-action h-9 w-9 rounded-md [&_svg]:h-[18px] [&_svg]:w-[18px]"
                    message="Hola 👋, me interesa SiraGPT. ¿Podrían contarme más sobre sus funciones y precios?"
                  />
                )}
                {/* Upgrade CTA: keep the header clean for paid users.
                    Paid customers manage billing from the account/settings area. */}
                {(() => {
                  const isFree = isFreePlanName(currentPlan)
                  if (!isFree) return null

                  const isSplitActive = rightPanelActive
                  const showTextCta = !isSplitActive
                  return (
                    <Button
                      variant={showTextCta ? 'outline' : 'ghost'}
                      size={showTextCta ? 'sm' : 'icon'}
                      onClick={() => setSubscribeOpen(true)}
                      aria-label="Subir de plan"
                      title="Subir de plan"
                      className={cn(
                        !showTextCta && 'h-9 w-9 rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground active:scale-[0.96]',
                        showTextCta && 'ml-1 h-8 gap-1.5 rounded-full px-3 text-[13px] font-semibold shadow-none',
                        'chat-header-icon-btn',
                        'chat-plan-action',
                        'transition-all duration-200',
                      )}
                    >
                      {showTextCta ? (
                        <>
                          <PremiumCardIcon className="h-[18px] w-[24px] shrink-0 drop-shadow-[0_1px_1px_rgba(0,0,0,0.15)]" />
                          <span>Subir de plan</span>
                        </>
                      ) : (
                        <PremiumCardIcon className="h-[18px] w-[24px] drop-shadow-[0_1px_1px_rgba(0,0,0,0.15)]" />
                      )}
                    </Button>
                  )
                })()}
                <UpgradeModal
                  open={subscribeOpen}
                  onOpenChange={setSubscribeOpen}
                  user={currentUserInfo || user}
                />
                <VoiceCatalogModal
                  open={voiceCatalogOpen}
                  onOpenChange={setVoiceCatalogOpen}
                  selectedVoiceId={selectedVoiceId || null}
                  onSelectVoice={handleSelectVoice}
                  modelLabel={selectedVoiceModel}
                  language={selectedVoiceLanguage}
                  onLanguageChange={(v) => setSelectedVoiceLanguage(v as VoiceLanguage)}
                  languageOptions={VOICE_LANGUAGE_OPTIONS}
                  accent={selectedVoiceAccent}
                  onAccentChange={(v) => setSelectedVoiceAccent(v as VoiceAccent)}
                  accentOptions={VOICE_ACCENT_OPTIONS}
                  effect={selectedVoiceEffect}
                  onEffectChange={(v) => setSelectedVoiceEffect(v as VoiceEffect)}
                  effectOptions={VOICE_EFFECT_OPTIONS}
                  stability={selectedVoiceStability}
                  onStabilityChange={setSelectedVoiceStability}
                />
                <KeyboardShortcutsModal
                  open={shortcutsOpen}
                  onOpenChange={setShortcutsOpen}
                />
                {/* Share conversation modal */}
                <Dialog open={shareModalOpen} onOpenChange={setShareModalOpen}>
                  <DialogContent className="max-w-md">
                    <DialogHeader>
                      <DialogTitle>Compartir conversación</DialogTitle>
                      <DialogDescription>
                        Cualquier persona con este enlace podrá ver la conversación. Puedes copiarlo o abrirlo para compartirlo donde necesites.
                      </DialogDescription>
                    </DialogHeader>
                    <div className="mt-4 space-y-3">
                      <div className="text-xs font-medium text-muted-foreground">Enlace para compartir</div>
                      <div className="flex items-center gap-2">
                        <input
                          readOnly
                          value={shareUrl || ''}
                          className="flex-1 px-2 py-1 rounded-md border bg-muted text-xs overflow-hidden text-ellipsis"
                          onFocus={(e) => e.target.select()}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            if (!shareUrl) return;
                            void copyTextSafe(shareUrl).then((r) => {
                              toast[r.ok ? 'success' : 'error'](
                                r.ok
                                  ? 'Enlace copiado al portapapeles'
                                  : 'No se pudo copiar. Selecciónalo y cópialo manualmente.',
                              );
                            });
                          }}
                        >
                          Copiar enlace
                        </Button>
                      </div>
                    </div>
                    <DialogFooter className="mt-4 flex justify-end gap-2">
                      {shareUrl && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            if (shareUrl && typeof window !== 'undefined') {
                              window.open(shareUrl, '_blank', 'noopener,noreferrer');
                            }
                          }}
                        >
                          Abrir enlace
                        </Button>
                      )}
                      <DialogClose asChild>
                        <Button size="sm" variant="default">
                          Listo
                        </Button>
                      </DialogClose>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>
            </div>
          </div>




          {isInitial ? (
            <div className="canvas-ambient chat-initial-stage flex flex-1 items-center justify-center">
              <div className="chat-composer-frame workspace-home">
                {!useWorkspaceHeading && <WorkspaceWelcome coding={codingView} />}
                <div className="space-y-3">
                  <CredentialWarning text={input} />
                  {renderChatComposer()}
                  {codingView && (
                    <CodingControlBar
                      activeProjectName={codeWorkspace?.projectName ?? null}
                      modelLabel={(() => {
                        const activeName = currentChat?.model || selectedModel
                        const found = availableModels.find((m: any) => m?.name === activeName || m?.id === activeName)
                        return found?.displayName || found?.label || found?.name || activeName || null
                      })()}
                      effortLabel={selectedEffort === "max" ? "Máximo" : selectedEffort === "high" ? "Alto" : selectedEffort === "medium" ? "Medio" : selectedEffort === "low" ? "Bajo" : null}
                      onSelectProjectChat={(projectChatId) => { void selectChat(projectChatId) }}
                      onOpenRepoPrompt={() => prepareDraft(tComposer("repoPrompt") + input)}
                      onFocusModelPicker={() => {
                        const trigger = document.querySelector<HTMLButtonElement>(".chat-model-trigger")
                        trigger?.click()
                      }}
                    />
                  )}
                </div>
                {!composerExpanded && !hasActiveTools && !uploadedFiles.length && !readerOpen && (
                  <WorkspaceActions coding={codingView} onStudio={setStudio} onSearch={() => openComputerPanel({ reader: true })}
                    onFiles={files => { void handleAndUploadFiles(files) }}
                    onFormat={skill => {
                      composerSkills.select(skill)
                      prepareDraft(tComposer("newDocument", { format: skill.title }) + input)
                    }}
                    onPrompt={text => prepareDraft(text + input)}
                    onPlan={text => {
                      setIsWorkModeActive(true)
                      prepareDraft(text + input)
                    }} />
                )}
              </div>
            </div>
          ) : (
            <>
              {(
                <>
                  {/* Messages — `min-h-0` is REQUIRED so this flex-1 scroll
                      area can shrink below its content size. Without it the
                      flex item's implicit `min-height:auto` lets it grow with
                      the message list and push the composer dock off a short
                      (mobile) viewport — the "la barra de chat desaparece"
                      bug after the 2nd message. */}
                  <ScrollArea className="chat-message-scroll flex-1 min-h-0 w-full" ref={scrollAreaRef} viewportRef={setRadixViewport}>
                    <div
                      role="log"
                      aria-live="polite"
                      aria-relevant="additions"
                      aria-busy={isCurrentChatStreaming}
                      className="chat-log chat-message-scroll-content chat-conversation-column space-y-2 mx-auto w-full"
                    >
                      <ChatMessageList
                        chatId={currentChat?.id ?? null}
                        messages={currentChat?.messages ?? EMPTY_CHAT_MESSAGES}
                        researchCards={researchCards}
                        onOpenResearch={setActiveSearchActivityId}
                        pendingMessages={queuedDisplayMessages}
                        isStreaming={isCurrentChatStreaming}
                        radixViewport={radixViewport}
                        user={user}
                        onRegenerate={regenerateMessage}
                        onBranch={branchMessage}
                        updateMessageInChat={editAndRegenerateRouter}
                        onToggleSplitView={handleToggleSplitView}
                        onDocumentPreview={handleDocumentPreview}
                        onAttachmentPreview={handleAttachmentPreview}
                        onImagePreview={openImageWorkspace}
                        focusImageMessage={imageMessageFocus}
                        onOpenSources={handleOpenSources}
                        onCreateDocument={openAnswerDocument}
                      />
                      <div
                        ref={chatLogEndRef}
                        className="chat-log-end sr-only"
                        tabIndex={-1}
                      />
                    </div>
                  </ScrollArea>

                  {/* Input & Actions */}

                  <div ref={chatComposerDockRef} className="chat-composer-dock sticky bottom-0 left-0 right-0 z-10">
                    <div className="chat-composer-frame relative flex flex-col gap-2">
                      {!browserReview && !workspaceDecision ? decisionPanel : null}
                      {/* Queued-tasks chip — while the agent is thinking the
                          user can keep sending; messages park in a queue and
                          run in order. This makes that visible (the queue is
                          otherwise a silent ref). */}
                      {(peerQueue || localQueueReview) && (
                        <p role="status" data-testid={peerQueue ? "peer-queue" : "queue-local-review"} className="mx-auto mb-1 max-w-md px-3 text-center text-xs text-muted-foreground">
                          {peerQueue ? tComposer(peerNotice) : tComposer("queueLocalReview", { action: tComposer("queueReviewAction") })}
                        </p>
                      )}
                      {unconfirmedQueue && (
                        <QueueConfirmation
                          key={JSON.stringify([queueOwnerId, currentChatId, unconfirmedQueue.id])}
                          item={unconfirmedQueue}
                          busy={peerQueue || isCurrentChatStreaming || isCurrentChatLocalJobBusy || (isSending && sendingChatId === currentChatId)}
                          onConfirmed={(result, signal) => confirmDelivery(unconfirmedQueue, result, signal)}
                        />
                      )}
                      {queuedCount > 0 && (
                        <div className="flex items-center justify-center" aria-live="polite">
                          <div className="inline-flex items-center gap-1 rounded-full border border-border/55 bg-muted/50 p-1 pl-2.5 text-[11px] font-medium text-muted-foreground">
                            <span className="relative flex h-1.5 w-1.5">
                              {!pausedQueue && <span className="absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full bg-[hsl(var(--accent-violet))] opacity-75" />}
                              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[hsl(var(--accent-violet))]" />
                            </span>
                            <span>{queuedCount} {pausedQueue
                              ? (queuedCount === 1 ? "tarea en pausa" : "tareas en pausa")
                              : (queuedCount === 1 ? "tarea en cola" : "tareas en cola")}</span>
                            <button
                              type="button"
                              onClick={restoreLastQueuedMessage}
                              className="inline-flex h-11 items-center rounded-full px-2.5 text-foreground/80 transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:h-7"
                            >
                              {pausedQueue ? tComposer("queueReviewAction") : "Editar última"}
                            </button>
                            <button
                              type="button"
                              onClick={removeLastQueuedMessage}
                              aria-label={pausedQueue ? "Quitar la tarea en pausa" : "Quitar última tarea de la cola"}
                              title={pausedQueue ? "Quitar la tarea en pausa" : "Quitar última tarea"}
                              className="inline-grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:h-7 sm:w-7"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      )}
                      {/* Scroll-to-bottom pill — only shown when the user has
                          scrolled up. It floats like ChatGPT's affordance so it
                          does not reserve a full-width blank row above the
                          composer or fade the final lines of the transcript. */}
                      <div
                        aria-live="polite"
                        data-testid="chat-scroll-to-bottom"
                        className={cn(
                          "absolute left-1/2 -top-11 z-20 flex -translate-x-1/2 justify-center",
                          "transition-[opacity,transform] duration-base ease-smooth",
                          isAtBottom
                            ? "pointer-events-none translate-y-2 opacity-0"
                            : "translate-y-0 opacity-100",
                          queuedCount > 0 && "!-top-[5.25rem]",
                        )}
                      >
                        <button
                          type="button"
                          onClick={scrollToBottom}
                          tabIndex={isAtBottom ? -1 : 0}
                          aria-hidden={isAtBottom ? true : undefined}
                          aria-label={isCurrentChatStreaming ? "Nuevos mensajes, ir al final" : "Ir al final de la conversación"}
                          className={cn(
                            // Liquid glass pill (app/globals.css .liquid-pill):
                            // frosted surface + a highlight that sweeps on hover.
                            "liquid-pill inline-flex h-9 items-center gap-1.5 rounded-full px-3.5",
                            "text-[12.5px] font-medium tracking-[-0.01em]",
                            "transition-all duration-fast ease-smooth",
                            "hover:-translate-y-[1px]",
                            "active:translate-y-0 active:scale-[0.97]",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/15 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                            // Lote D · #27 — when the model is actively
                            // streaming and the user has scrolled up to
                            // read older content, accent the pill so it
                            // reads as "there's new stuff" rather than a
                            // passive "go down".
                            isCurrentChatStreaming
                              ? "liquid-pill--accent"
                              : "text-foreground/85 hover:text-foreground",
                          )}
                        >
                          {isCurrentChatStreaming && (
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 rounded-full bg-current animate-pulse"
                            />
                          )}
                          <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                          <span>{isCurrentChatStreaming ? "Nuevos mensajes" : "Ir al final"}</span>
                        </button>
                      </div>

                      {/* Input Area */}

                      <CredentialWarning text={input} />
                      {renderChatComposer()}
                      <p className="chat-composer-disclaimer -mt-1 text-center text-[11.5px] leading-4 text-muted-foreground/60 select-none">
                        {tChat("disclaimer")}
                      </p>
                    </div>
                  </div>
                </>
              )}
            </>
          )
          }
        </div>
        {/* Split view alternatives that take the remaining space
            without the resizable divider (code preview / computer use).
            These already use w-full internally. */}
        {splitViewContent && (
          <div className="w-full border-l border-border/40">
            <CodePreview {...splitViewContent} onClose={() => setSplitViewContent(null)} />
          </div>
        )}
        {isComputerUseActive && (
          <div className="w-full border-l border-border/40">
            <ComputerUseInterface
              screenshot={computerUseScreenshot}
              status={computerUseStatus}
              currentUrl={computerUseCurrentUrl || computerUseFinalUrl}
              actions={computerUseActions}
              takeoverState={computerUseTakeoverState}
              onStop={() => { void stopComputerUse(); }}
              onPause={() => sendControllerCommand("pause-session")}
              onTakeover={() => sendControllerCommand("takeover-start")}
              onRelease={() => sendControllerCommand("takeover-end")}
              onUserClick={(point) => sendUserAction({ type: "click", x: point.x, y: point.y })}
              onUserType={(text) => sendUserAction({ type: "type", text })}
              onClose={() => {
                void stopComputerUse();
                setIsComputerUseActive(false);
                setComputerUseAppMode(null);
                setChatType('text');
              }}
            />
          </div>
        )}

        {/* Resizable right panel — Word / Excel / Document preview.
            Rendered together with the 6px col-resize divider so the
            user can drag the split from 25% to 75% and double-click
            to reset to 50/50. Persisted in localStorage. */}
        {rightPanelActive && (
          <>
            {!coworkMobileFullscreen && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Redimensionar paneles"
                onMouseDown={startSplitDrag}
                onDoubleClick={resetSplitRatio}
                className={cn(
                  'group relative flex w-[6px] cursor-col-resize select-none items-center justify-center shrink-0 transition-colors',
                  isDraggingSplit ? 'bg-border/60' : 'bg-transparent hover:bg-border/60',
                )}
              >
                {/* Three dots centered — visual hint for the grab handle.
                    pointer-events-none so the whole 6px strip stays the
                    mouse-hit target. */}
                <div className="pointer-events-none flex flex-col gap-[3px]">
                  <span className="h-[3px] w-[3px] rounded-full bg-muted-foreground/40" />
                  <span className="h-[3px] w-[3px] rounded-full bg-muted-foreground/40" />
                  <span className="h-[3px] w-[3px] rounded-full bg-muted-foreground/40" />
                </div>
              </div>
            )}
            <div
              style={{
                maxWidth: coworkMobileFullscreen ? '100%' : `calc(100% - ${SPLIT_LEFT_MIN_PX + 6}px)`,
                width: coworkMobileFullscreen
                  ? '100%'
                  : showAudioPanel
                  ? `clamp(320px, ${100 - effectiveSplitRatio}%, 420px)`
                  : coworkPanelOpen
                    ? 'clamp(320px, 42vw, 720px)'
                  : (codePanelOpen || computerPanelOpen)
                    ? `clamp(320px, ${100 - effectiveSplitRatio}%, 1160px)`
                  : searchActivityPanelOpen
                    ? `clamp(${SEARCH_ACTIVITY_RIGHT_MIN_PX}px, 34vw, ${SEARCH_ACTIVITY_RIGHT_MAX_PX}px)`
                  : `clamp(${SPLIT_RIGHT_MIN_PX}px, ${100 - effectiveSplitRatio}%, 62%)`,
                transition: isDraggingSplit ? undefined : 'width 300ms ease',
              }}
              className="relative h-full min-w-0 overflow-hidden shrink-0"
            >
              {workspaceDecision && (
                <div className="absolute inset-x-0 bottom-0 z-40 max-w-full px-2 pt-3" data-testid="workspace-decision"
                  style={{ paddingBottom: "max(.5rem, env(safe-area-inset-bottom))" }}>
                  {workspaceDecision}
                </div>
              )}
              {codePanelOpen && codeWorkspace && currentChat?.id && (
                <ChatCodingPanel key={codeDraftBuffer?.scope} chatId={currentChat.id} userId={user?.id} initialPane={codePanelInitialPane}
                  draftBuffer={codeDraftBuffer}
                  previewRevision={readyCodePreview?.revision || 0}
                  onClose={() => setCodePanelOpen(false)}
                  onQuote={quote => {
                    if (quote.chatId !== currentChatIdRef.current || quote.userId !== user?.id) return "changed"
                    const problem = codingQuote.include(quote)
                    if (problem) return problem
                    if (coworkMobileFullscreen) setCodePanelOpen(false)
                    window.requestAnimationFrame(() => {
                      if (currentChatIdRef.current === quote.chatId) textareaRef.current?.focus()
                    })
                  }}
                  projectCheck={projectCheck} onProjectReady={onCodeProjectReady} />
              )}
              {coworkPanelOpen && currentChat?.id && (
                <CoworkPanel
                  chatId={currentChat.id}
                  onClose={() => setCoworkPanelOpen(false)}
                />
              )}
              {readerOpen && (
                <WorkspaceBrowser key={JSON.stringify([user?.id, currentChatId])}
                  owner={user?.id || ""} chatId={currentChatId || null}
                  onClose={() => {
                    setComputerTarget(null)
                    window.requestAnimationFrame(() => {
                      if (document.activeElement === document.body) textareaRef.current?.focus({ preventScroll: true })
                    })
                  }}
                  onUse={useWebSource}
                  reviewed={returningReader.readings}
                  pauseRef={returningReader.pauseRef}
                  findRef={readerFindRef}
                  onReviewedOpen={returningReader.consume}
                  onAsk={askAboutReadings}
                  onEdit={prepared => {
                    if (currentChatId !== currentChatIdRef.current || queueOwnerRef.current !== queueOwnerId) return
                    setStudio({ scope: workspaceScope, prepared })
                  }}
                  onInteractive={url => {
                    returningReader.pause()
                    openComputerPanel({ browser: true, url, fromReader: true })
                  }} />
              )}
              {computerPanelOpen && (!computerSource || visitingSource) && !readerMode && (!computerProjectPreview || codeWorkspace) && (
                <ChatAgentComputerPanel
                  key={`${user?.id || "anon"}:${currentChat?.id || "none"}:${computerProjectPreview ? codeWorkspace?.projectId : computerBrowserMode ? "browser" : "desktop"}`}
                  conversationId={currentChat?.id || ""}
                  loginHandoff={loginHandoffActive}
                  loginHandoffSite={loginHandoffSite}
                  loginHandoffKind={loginHandoffKind}
                  startExpanded={computerBrowserMode || loginHandoffActive}
                  initialDock={computerBrowserMode ? "browser" : "desktop"}
                  citationSession={visitingSource ? citationSession : undefined}
                  readerSession={readerVisit ? readerSession : undefined}
                  onReturnToReader={readerVisit ? () => openComputerPanel({ reader: true }) : undefined}
                  navigateUrl={computerSource ? sourcesPanelData?.visit?.url || "" : computerNavigateUrl}
                  agentNavigating={computerAgentNavigating}
                  browserReview={browserReview}
                  browserWorkspace={user?.id && !computerProjectPreview ? { owner: user.id, onUse: useWebSource } : undefined}
                  projectPreview={computerProjectPreview && codeWorkspace ? {
                    projectId: codeWorkspace.projectId,
                    projectName: codeWorkspace.projectName,
                    revision: readyCodePreview?.revision || 0,
                  } : undefined}
                  onClose={() => {
                    setComputerTarget(null)
                    setComputerBrowserMode(false)
                    setComputerProjectPreview(false)
                    setComputerNavigateUrl("")
                    setLoginHandoffActive(false)
                  }}
                />
              )}
              {showAudioPanel && audioTab === 'stt' && (
                <GrokVoicePanel
                  chatId={currentChat?.id || null}
                  onClose={() => setShowAudioPanel(false)}
                />
              )}
              {showAudioPanel && audioTab !== 'stt' && (
                <div className="flex h-full min-h-0 flex-col border-l border-border/40 bg-background">
                  <div className="flex items-center justify-between border-b border-border/40 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">Audio</div>
                      <div className="truncate text-xs text-muted-foreground">Herramientas de audio</div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Cerrar panel de audio"
                      title="Cerrar"
                      className="h-8 w-8 rounded-full"
                      onClick={() => setShowAudioPanel(false)}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="flex gap-2 overflow-x-auto border-b border-border/40 p-3">
                    <Button
                      variant={audioTab === 'tts' ? 'default' : 'outline'}
                      size="sm"
                      className="shrink-0"
                      onClick={() => setAudioTab('tts')}
                    >
                      TTS
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => setAudioTab('stt')}
                    >
                      Voz
                    </Button>
                    <Button
                      variant={audioTab === 'music' ? 'default' : 'outline'}
                      size="sm"
                      className="shrink-0"
                      onClick={() => setAudioTab('music')}
                    >
                      Music
                    </Button>
                    <Button
                      variant={audioTab === 'video' ? 'default' : 'outline'}
                      size="sm"
                      className="shrink-0"
                      onClick={() => setAudioTab('video')}
                    >
                      Video
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto p-3">
                    {audioTab === 'tts' && (
                      <TextToSpeechComponent />
                    )}
                    {audioTab === 'music' && (
                      <MusicGenerationComponent
                        initialDuration={selectedMusicDuration}
                        initialPromptInfluence={selectedMusicInfluence}
                        initialStyle={selectedMusicStyle}
                        initialMood={selectedMusicMood}
                        initialEffect={selectedMusicEffect}
                        initialModel={selectedMusicModel}
                      />
                    )}
                    {audioTab === 'video' && (
                      <VideoGenerationComponent />
                    )}
                  </div>
                </div>
              )}
              {!codePanelOpen && !coworkPanelOpen && !computerPanelOpen && !showAudioPanel && activeSearchActivity && (
                <SearchActivityPanel
                  key={activeSearchActivity.messageId}
                  activity={activeSearchActivity}
                  onClose={() => setActiveSearchActivityId(null)}
                  onSave={saveSearchActivityToLibrary}
                />
              )}
              {!codePanelOpen && !coworkPanelOpen && !computerPanelOpen && !showAudioPanel && !activeSearchActivity && !previewUsesOverlay && documentViewer}
              {!codePanelOpen && !coworkPanelOpen && !computerPanelOpen && !showAudioPanel && !activeSearchActivity && !composerPreviewAttachment && !sidePreviewAttachment && isWordConnectorActive && (
                <React.Suspense fallback={<div className="h-full w-full animate-pulse bg-muted/30" aria-hidden="true" />}>
                  <WordConnector
                    ref={setWordConnectorRef}
                    onClose={() => setIsWordConnectorActive(false)}
                    selectedModel={selectedModel}
                    selectProvider={selectProvider}
                    isGeneratingExternal={isGeneratingWord}
                    isFullPage={true}
                    onTextSelected={(text) => {
                      setSelectedWordText(text);
                    }}
                  />
                </React.Suspense>
              )}
              {!codePanelOpen && !coworkPanelOpen && !computerPanelOpen && !showAudioPanel && !activeSearchActivity && !composerPreviewAttachment && !sidePreviewAttachment && isExcelConnectorActive && (
                <React.Suspense fallback={<div className="h-full w-full animate-pulse bg-muted/30" aria-hidden="true" />}>
                  <ExcelConnector
                    ref={excelConnectorRef}
                    onClose={() => setIsExcelConnectorActive(false)}
                    isGeneratingExternal={isGeneratingExcel}
                  />
                </React.Suspense>
              )}
              {!codePanelOpen && !coworkPanelOpen && !computerPanelOpen && !showAudioPanel && !activeSearchActivity && activeArtifact && !isWordConnectorActive && !isExcelConnectorActive && !documentPreviewUrl && !composerPreviewAttachment && !sidePreviewAttachment && (
                <ArtifactPanel />
              )}
              {!codePanelOpen && !coworkPanelOpen && (!computerPanelOpen || visitingSource) && !showAudioPanel && !activeSearchActivity && !activeArtifact && !isWordConnectorActive && !isExcelConnectorActive && !documentPreviewUrl && !composerPreviewAttachment && !sidePreviewAttachment && sourcesPanelData && (
                <SourcesPanel
                  key={sourcesPanelData.key}
                  browsing={visitingSource}
                  onResumeSearch={readSearch && !codingView ? resumeSourceSearch : undefined}
                  onBrowse={(index, url) => {
                    if (sourcesSwitch.current.blocked) { toast.info(tSourceBrowser("finishBrowserTask")); return }
                    if (visitSource(index, url)) openComputerPanel({ browser: true, source: true })
                  }}
                  sources={sourcesPanelData.sources}
                  activity={sourcesPanelData.activity}
                  memory={sourcesPanelData.memory}
                  memoryMeta={sourcesPanelData.memoryMeta}
                  onClose={dismissSources}
                />
              )}
            </div>
          </>
        )}
        {imageWorkspaceTarget && (
          <ImageWorkspace
            key={`${imageWorkspaceTarget.chatId}:${imageWorkspaceTarget.id}:${imageWorkspaceLaunchOptions?.initialMode || 'default'}`}
            assets={workspaceImages.some(image => image.id === imageWorkspaceTarget.id) ? workspaceImages : [...workspaceImages, imageWorkspaceTarget]}
            initialAssetId={imageWorkspaceTarget.id}
            initialMode={imageWorkspaceLaunchOptions?.initialMode}
            initialEraseTool={imageWorkspaceLaunchOptions?.initialEraseTool}
            // A picture clicked in the conversation opens as a plain
            // lightbox; the edit toolbar only comes with the image tool.
            viewOnly={!isImageGenerationActive}
            onStartEditing={() => { setIsVideoGenerationActive(false); setIsImageGenerationActive(true); setChatType('image'); }}
            selectedModel={selectedImageModel ? { name: selectedImageModel, provider: providerForSelectedImageModel(selectedImageModel) } : undefined}
            onClose={() => {
              setImageWorkspaceTarget(null);
              setImageWorkspaceLaunchOptions(null);
            }}
            onChanged={async () => { if (currentChatIdRef.current === imageWorkspaceTarget.chatId) await selectChat(imageWorkspaceTarget.chatId || ''); }}
            onViewChat={focusImageMessage}
          />
        )}
        <ImageForwardDialog {...imageForward} />
        {copyChoice && <UploadCopyConfirmation choice={copyChoice} dismiss={() => setCopyChoice(null)} />}
        {previewUsesOverlay && documentViewer}
      </div>
    </div>
    </ResearchActions.Provider>
    </TaskRetryContext.Provider>
  )
}
