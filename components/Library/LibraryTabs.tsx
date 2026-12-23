import React, { useEffect, useMemo, useState } from 'react';
import Head from 'next/head';
import { useRouter, useSearchParams } from 'next/navigation';
import apiClient from '@/lib/api';
import { useAuth } from '@/lib/auth-context-integrated';
import { authSessionSignal } from '@/lib/authenticated-fetch';
import {
    Download,
    Search,
    X,
    Music2,
    Mic,
    Globe,
    Smartphone,
    Play,
    ExternalLink,
    Sparkles,
} from 'lucide-react';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { ThinkingIndicator } from '@/components/ui/thinking-indicator';
import { projectsService, type Project } from '@/lib/projects-service';
import ResearchLibrary from './ResearchLibrary';
import dynamic from 'next/dynamic';
import { imageAssetFromFile } from '@/lib/image-workspace';
const ImageWorkspace = dynamic(() => import('@/components/images/ImageWorkspace'), { ssr: false });

type MediaType = 'image' | 'video' | 'audio' | 'music' | 'webapp' | 'mobileapp';

interface MediaItem {
    messageId: string;
    id?: string;
    chatId: string;
    timestamp: string;
    type: MediaType;
    url?: string;
    video_url?: string;
    download_url?: string;
    status?: string;
    prompt: string;
    filename?: string;
    aspect_ratio?: string;
    mime?: string;
    sizeBytes?: number;
    source?: string;
    fileId?: string;
    model?: string;
    provider?: string;
    parentFileId?: string;
}

type FilterType = 'all' | 'references' | MediaType;

// Tab order requested by the product: apps first, then video/image, then the
// audio family. "Todos" stays first as the catch-all view.
const TAB_ORDER: FilterType[] = ['all', 'references', 'webapp', 'mobileapp', 'video', 'image', 'music', 'audio'];

const TAB_LABELS: Record<FilterType, string> = {
    all: 'Todos',
    references: 'Referencias',
    image: 'Imágenes',
    video: 'Videos',
    music: 'Música',
    audio: 'Audio',
    webapp: 'Apps web',
    mobileapp: 'Apps Móviles',
};

// Artifact-backed types load their bytes through an owner-scoped, token-auth'd
// endpoint, so they can't be rendered with a bare <audio>/<iframe> src — the
// modal fetches a Blob and renders via an object URL instead.
const ARTIFACT_TYPES: ReadonlySet<MediaType> = new Set(['audio', 'music', 'webapp', 'mobileapp']);

function isArtifactType(type: MediaType): boolean {
    return ARTIFACT_TYPES.has(type);
}

const TYPE_ICON: Record<MediaType, React.ReactNode> = {
    image: null,
    video: null,
    music: <Music2 className="w-7 h-7" />,
    audio: <Mic className="w-7 h-7" />,
    webapp: <Globe className="w-7 h-7" />,
    mobileapp: <Smartphone className="w-7 h-7" />,
};

const MediaLibrary: React.FC = () => {
    const { user, sessionStatus } = useAuth();
    if (sessionStatus !== 'authenticated' || !user?.id) return null;
    return <LibraryVisit key={user.id} />;
};

function LibraryVisit() {
    const [session] = useState(authSessionSignal);
    const [expired, setExpired] = useState(false);
    React.useLayoutEffect(() => {
        if (session.aborted) return;
        const expire = () => setExpired(true);
        session.addEventListener('abort', expire);
        return () => session.removeEventListener('abort', expire);
    }, [session]);
    if (session.aborted || expired) return null;
    return <LibraryContent session={session} />;
}

function LibraryContent({ session }: { session: AbortSignal }) {
    const searchParams = useSearchParams();
    const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [filterType, setFilterType] = useState<FilterType>(() => searchParams.get('tab') === 'research' ? 'references' : 'all');
    const [revision, refreshMedia] = React.useReducer((n: number) => n + 1, 0);
    const [searchQuery, setSearchQuery] = useState('');
    const [showModal, setShowModal] = useState(false);
    const [selectedMedia, setSelectedMedia] = useState<MediaItem | null>(null);
    // Object URL for the currently-open artifact (audio/music/webapp/mobileapp).
    const [artifactUrl, setArtifactUrl] = useState<string | null>(null);
    // HTML text of the currently-open webapp artifact. Rendered via
    // srcDoc into a sandboxed iframe WITHOUT allow-same-origin (#253
    // regime): the artifact gets an opaque origin and cannot reach
    // the app's cookies or localStorage. Never mount agent HTML with
    // a blob: src + allow-same-origin — blob: inherits the app origin.
    const [webappPreviewHtml, setWebappPreviewHtml] = useState<string>('');
    const [artifactLoading, setArtifactLoading] = useState(false);
    const [artifactError, setArtifactError] = useState<string | null>(null);
    // Web-app projects (created via "Proyecto en la nube" → tipo "App web").
    // Surfaced alongside chat-generated artifacts in the "Apps web" tab.
    const [webappProjects, setWebappProjects] = useState<Project[]>([]);
    const router = useRouter();
    // A deep link to a collection needs no media or projects request.
    useEffect(() => {
        if (searchParams.get('tab') === 'research') {
            setFilterType('references');
            setCurrentPage(1);
            closeMediaModal();
        }
    }, [searchParams]);

    // A page, filter or account change retires the whole request, including
    // its error/finally callbacks. An older response cannot replace this tab.
    React.useLayoutEffect(() => {
        setError(null);
        setLoading(filterType !== 'references');
        setMediaItems([]);
        setTotalPages(1);
    }, [filterType, currentPage]);

    useEffect(() => {
        if (filterType === 'references' || session.aborted) return;
        let cancelled = false;
        const active = () => !cancelled && !session.aborted;
        const params = { page: currentPage, limit: 20, type: filterType === 'all' ? undefined : filterType };
        setLoading(true);
        setError(null);
        apiClient.getMediaLibrary(params)
            .then(data => {
                if (!active()) return;
                if (!Array.isArray(data?.items) || data.currentPage !== currentPage ||
                    !Number.isSafeInteger(data.totalPages) || data.totalPages < 1 ||
                    data.items.some((item: MediaItem) => !item || !Object.hasOwn(TYPE_ICON, item.type) ||
                        (filterType !== 'all' && item.type !== filterType))) {
                    throw new Error('invalid_library_page');
                }
                if (currentPage > data.totalPages) {
                    setCurrentPage(data.totalPages);
                    return;
                }
                setMediaItems(data.items);
                setTotalPages(data.totalPages);
            })
            .catch(() => {
                if (active()) setError('No se pudieron cargar los archivos.');
            })
            .finally(() => {
                if (active()) setLoading(false);
            });
        return () => { cancelled = true; };
    }, [currentPage, filterType, revision, session]);

    // Pull the user's "App web" projects for the webapp/all tabs. Failures
    // are non-fatal — the artifact grid still renders without them.
    useEffect(() => {
        if (filterType !== 'webapp' && filterType !== 'all') {
            setWebappProjects([]);
            return;
        }
        let cancelled = false;
        projectsService
            .list({ sort: 'activity' })
            .then((projects) => {
                if (!cancelled && !session.aborted) setWebappProjects(Array.isArray(projects) ? projects : []);
            })
            .catch(() => {
                if (!cancelled) setWebappProjects([]);
            });
        return () => {
            cancelled = true;
        };
    }, [filterType, session]);

    // Apply the same client-side search to project cards.
    const visibleProjects = useMemo(() => {
        if (currentPage > 1) return [] as Project[]; // projects only on page 1
        const q = searchQuery.trim().toLowerCase();
        if (!q) return webappProjects;
        return webappProjects.filter((p) =>
            (p.name + ' ' + (p.description || '')).toLowerCase().includes(q)
        );
    }, [webappProjects, searchQuery, currentPage]);

    // Load the selected artifact's bytes (with auth) into an object URL so the
    // modal can play/preview it. Revokes the URL on close/change to avoid leaks.
    useEffect(() => {
        if (!selectedMedia || !isArtifactType(selectedMedia.type)) {
            return;
        }
        let cancelled = false;
        let objectUrl: string | null = null;
        const source = selectedMedia.download_url || selectedMedia.url || '';
        setArtifactLoading(true);
        setArtifactError(null);
        setArtifactUrl(null);
        setWebappPreviewHtml('');
        apiClient
            .getMediaArtifactBlob(source)
            .then(async (blob) => {
                if (cancelled || session.aborted) return;
                const text = selectedMedia.type === 'webapp' ? await blob.text() : '';
                if (cancelled || session.aborted) return;
                objectUrl = URL.createObjectURL(blob);
                setWebappPreviewHtml(text);
                setArtifactUrl(objectUrl);
            })
            .catch((e: any) => {
                if (!cancelled) setArtifactError(e?.message || 'No se pudo cargar el archivo');
            })
            .finally(() => {
                if (!cancelled) setArtifactLoading(false);
            });
        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [selectedMedia, session]);

    const handleNextPage = () => {
        if (currentPage < totalPages) setCurrentPage((prev) => prev + 1);
    };

    const handlePreviousPage = () => {
        if (currentPage > 1) setCurrentPage((prev) => prev - 1);
    };

    const handleTabChange = (type: FilterType) => {
        setFilterType(type);
        setCurrentPage(1);
    };

    const openMediaModal = (item: MediaItem) => {
        setSelectedMedia(item);
        setShowModal(true);
    };

    // Clicking a library item reopens the chat where it was created, so the
    // user lands back in the conversation they built it in. Items with no
    // originating chat (rare) fall back to the in-place preview modal.
    const handleItemClick = (item: MediaItem) => {
        if (item.type === 'image') { openMediaModal(item); return; }
        if (item.chatId) {
            router.push(`/agentes?id=${encodeURIComponent(item.chatId)}`);
            return;
        }
        openMediaModal(item);
    };

    // "Open in new tab" for a webapp artifact. The tab gets a static
    // wrapper that embeds the artifact bytes (fetched with auth) into
    // a sandboxed opaque-origin iframe — never top-level agent HTML.
    // Open the reviewed text synchronously inside an isolated iframe.
    // The local preview URL is a blob and cannot be read via the API.
    const openWebappInNewTab = (html: string, filename: string) => {
        if (session.aborted) return;
        const wrapper = document.implementation.createHTMLDocument(filename);
        wrapper.body.style.margin = '0';
        const frame = wrapper.createElement('iframe');
        frame.title = filename;
        frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
        frame.style.cssText = 'display:block;width:100vw;height:100vh;border:0';
        frame.srcdoc = html;
        wrapper.body.append(frame);
        const url = URL.createObjectURL(new Blob(['<!doctype html>', wrapper.documentElement.outerHTML], {
            type: 'text/html;charset=utf-8',
        }));
        window.open(url, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
    };

    const closeMediaModal = () => {
        setShowModal(false);
        setSelectedMedia(null);
        setArtifactUrl(null);
        setWebappPreviewHtml('');
        setArtifactError(null);
        setArtifactLoading(false);
    };

    // Client-side prompt search across the current page's items. Keeps the
    // request count down (no per-keystroke API call) while still surfacing
    // matches the user can see at a glance.
    const visibleItems = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return mediaItems;
        return mediaItems.filter((item) =>
            ((item.prompt || '') + ' ' + (item.filename || '')).toLowerCase().includes(q)
        );
    }, [mediaItems, searchQuery]);
    const imageAssets = useMemo(() => mediaItems.filter(item => item.type === 'image').map(item => imageAssetFromFile(item, item.chatId, item.messageId)), [mediaItems]);

    const emptyMessage = useMemo(() => {
        if (searchQuery) return 'Ningún elemento coincide con tu búsqueda.';
        switch (filterType) {
            case 'image':
                return 'Aún no hay imágenes. ¡Genera una desde el chat!';
            case 'video':
                return 'Aún no hay videos. ¡Genera uno desde el chat!';
            case 'music':
                return 'Aún no hay música. Pide una canción en el chat (p. ej. “crea una canción lofi”).';
            case 'audio':
                return 'Aún no hay audio. Pide una narración o voz en el chat.';
            case 'webapp':
                return 'Aún no hay apps web. Genera una app o dashboard HTML desde el chat.';
            case 'mobileapp':
                return 'Aún no hay apps móviles.';
            default:
                return 'Aún no hay archivos. ¡Genera imágenes, videos, audio, música o apps!';
        }
    }, [filterType, searchQuery]);

    const renderArtifactCardBody = (item: MediaItem) => (
        <div className="flex flex-col items-center justify-center w-full h-full p-3 text-center gap-2">
            <div className="library-card-badge">{TYPE_ICON[item.type]}</div>
            <p className="library-card-title" title={item.filename || item.prompt}>
                {item.filename || item.prompt}
            </p>
            <span className="text-xs text-[hsl(var(--muted-foreground))]">{TAB_LABELS[item.type]}</span>
        </div>
    );

    return (
        <div className="library-page mx-auto w-full max-w-7xl px-4 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-[calc(1.25rem+env(safe-area-inset-top))] sm:px-6 sm:pb-8 sm:pt-7 lg:px-8">
            <Head>
                <title>Biblioteca</title>
            </Head>
            <div className="library-header mb-5 flex items-start gap-3 sm:mb-6">
                <SidebarTrigger className="mt-1 md:hidden" />
                <div className="min-w-0">
                    <h1 className="library-title text-[1.85rem] leading-[1.04] sm:text-4xl">Tu biblioteca</h1>
                </div>
            </div>

            <div className="library-toolbar mb-5 sm:mb-7">
                <div className="library-tabs" role="tablist" aria-label="Filtrar biblioteca">
                    {TAB_ORDER.map((type) => {
                        const active = filterType === type;
                        return (
                            <button
                                key={type}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                data-active={active}
                                onClick={() => handleTabChange(type)}
                                className="library-tab focus:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                            >
                                {TAB_LABELS[type]}
                            </button>
                        );
                    })}
                </div>

                {filterType !== 'references' && <div className="library-search" role="search">
                    <Search className="w-4 h-4 shrink-0 text-[hsl(var(--muted-foreground))] pointer-events-none" />
                    <label htmlFor="library-search-input" className="sr-only">
                        Buscar por prompt
                    </label>
                    <input
                        id="library-search-input"
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Buscar por prompt"
                        aria-label="Buscar elementos por prompt"
                    />
                    {searchQuery && (
                        <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            className="library-search-clear focus:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                            aria-label="Limpiar búsqueda"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    )}
                </div>}
            </div>

            {filterType === 'references' ? (
                <ResearchLibrary />
            ) : <>
            {loading && <p className="text-gray-600 text-center py-10">Cargando archivos…</p>}
            {error && <div role="alert" className="flex flex-wrap items-center justify-center gap-3 py-6 text-sm">
                <p>{error}</p>
                <button type="button" className="min-h-11 rounded-lg border px-4" onClick={refreshMedia}>Reintentar</button>
            </div>}

            <div className="library-grid grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 xl:grid-cols-5">
                {visibleProjects.map((project) => (
                    <button type="button"
                        key={`project-${project.id}`}
                        className="library-card group cursor-pointer aspect-square"
                        onClick={() => router.push(`/projects/${project.id}`)}
                        title={`Abrir empresa: ${project.name}`}
                    >
                        <div className="flex flex-col items-center justify-center w-full h-full p-3 text-center gap-2">
                            <div className="library-card-badge"><Globe className="w-7 h-7" /></div>
                            <p className="library-card-title" title={project.name}>
                                {project.name}
                            </p>
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">Empresa · App web</span>
                        </div>
                    </button>
                ))}
                {visibleItems.length > 0 ? (
                    visibleItems.map((item) => (
                        <button type="button"
                            aria-label={item.filename || item.prompt || TAB_LABELS[item.type]}
                            key={`${item.messageId}-${item.fileId || item.url || item.id}-${item.type}-${item.timestamp}`}
                            className="library-card group cursor-pointer aspect-square"
                            onClick={() => handleItemClick(item)}
                            title={item.type === 'image' ? 'Abrir imagen' : item.chatId ? 'Abrir el chat donde se creó' : (item.prompt || item.filename)}
                        >
                            {item.type === 'image' && (
                                // eslint-disable-next-line @next/next/no-img-element -- generated images are arbitrary external/CDN URLs; next/image's loader/domain allow-list doesn't fit them.
                                <img
                                    src={item.url || '/placeholder.png'}
                                    alt={item.prompt || 'Imagen generada'}
                                    onError={(e) => {
                                        (e.currentTarget as HTMLImageElement).src = '/placeholder.svg';
                                    }}
                                    className="object-cover w-full h-full transition-transform duration-200 group-hover:scale-[1.02]"
                                />
                            )}

                            {item.type === 'video' && item.status === 'completed' && item.video_url && (
                                <div className="relative w-full h-full">
                                    <video
                                        src={`${process.env.NEXT_PUBLIC_API_URL}${item.video_url}`}
                                        className="object-cover w-full h-full transition-transform duration-200 group-hover:scale-[1.02] bg-black"
                                        muted
                                        playsInline
                                    />
                                    <div className="absolute inset-0 flex items-center justify-center bg-black bg-opacity-20 pointer-events-none">
                                        <svg
                                            xmlns="http://www.w3.org/2000/svg"
                                            fill="white"
                                            viewBox="0 0 24 24"
                                            stroke="none"
                                            className="w-12 h-12 opacity-80"
                                        >
                                            <path d="M8 5v14l11-7z" />
                                        </svg>
                                    </div>
                                </div>
                            )}

                            {item.type === 'video' && item.status === 'processing' && (
                                <div className="w-full h-full bg-blue-50 flex items-center justify-center text-blue-600 text-center animate-pulse p-2">
                                    <span>
                                        Procesando video…
                                        <br />
                                        (Recarga en un momento)
                                    </span>
                                </div>
                            )}

                            {isArtifactType(item.type) && renderArtifactCardBody(item)}

                            {(item.type === 'audio' || item.type === 'music') && (
                                <div className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/10 transition-colors pointer-events-none">
                                    <Play className="w-8 h-8 text-[hsl(var(--foreground))]/80 opacity-0 group-hover:opacity-100 transition-opacity" />
                                </div>
                            )}
                        </button>
                    ))
                ) : (
                    visibleProjects.length === 0 && !loading && !error && (
                        <div className="col-span-full library-empty py-12 px-6 flex flex-col items-center gap-4 text-center">
                            <div className="library-empty-badge">
                                <Sparkles className="w-7 h-7" />
                            </div>
                            <p className="text-[hsl(var(--muted-foreground))] text-base max-w-md">
                                {emptyMessage}
                            </p>
                        </div>
                    )
                )}
            </div>

            {totalPages > 1 && (
                <div className="flex justify-center items-center mt-8 gap-4">
                    <button
                        onClick={handlePreviousPage}
                        disabled={currentPage <= 1 || loading}
                        className="px-5 py-2 rounded-lg text-sm font-medium bg-gray-100 hover:bg-gray-200 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-zinc-700 dark:hover:bg-zinc-600 dark:text-gray-100 transition-colors"
                    >
                        Anterior
                    </button>
                    <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                        Página {currentPage} de {totalPages}
                    </span>
                    <button
                        onClick={handleNextPage}
                        disabled={currentPage >= totalPages || loading}
                        className="px-5 py-2 rounded-lg text-sm font-medium bg-gray-100 hover:bg-gray-200 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-zinc-700 dark:hover:bg-zinc-600 dark:text-gray-100 transition-colors"
                    >
                        Siguiente
                    </button>
                </div>
            )}

            {showModal && selectedMedia?.type === 'image' && (
                <ImageWorkspace
                    key={selectedMedia.fileId || selectedMedia.url}
                    assets={imageAssets}
                    initialAssetId={imageAssetFromFile(selectedMedia, selectedMedia.chatId, selectedMedia.messageId).id}
                    onClose={closeMediaModal}
                    onChanged={refreshMedia}
                />
            )}
            {showModal && selectedMedia && selectedMedia.type !== 'image' && (
                <div className="fixed inset-0 bg-black bg-opacity-80 flex items-center justify-center z-50 p-4">
                    <div className="relative bg-[#1e1e1e] rounded-xl shadow-2xl max-w-5xl w-full max-h-[90vh] overflow-hidden">
                        <button
                            onClick={closeMediaModal}
                            className="absolute top-3 right-3 text-white text-2xl font-bold bg-gray-700 bg-opacity-80 hover:bg-opacity-100 rounded-full w-10 h-10 flex items-center justify-center z-10 transition"
                            aria-label="Cerrar"
                        >
                            &times;
                        </button>

                        <div className="p-4 pt-12 text-white overflow-y-auto max-h-[90vh]">
                            {selectedMedia.type === 'video' && selectedMedia.status === 'completed' && selectedMedia.video_url && (
                                <video
                                    controls
                                    autoPlay
                                    src={`${process.env.NEXT_PUBLIC_API_URL}${selectedMedia.video_url}`}
                                    className="max-w-full max-h-[calc(90vh-10rem)] object-contain mx-auto bg-black rounded-lg"
                                >
                                    Tu navegador no admite la etiqueta de video.
                                </video>
                            )}

                            {selectedMedia.type === 'video' && selectedMedia.status === 'processing' && (
                                <div className="max-w-full max-h-[calc(90vh-10rem)] bg-blue-100 text-blue-700 flex items-center justify-center rounded-lg text-center p-4 animate-pulse">
                                    <span>
                                        Procesando el video…
                                        <br />
                                        (Vuelve más tarde)
                                    </span>
                                </div>
                            )}

                            {isArtifactType(selectedMedia.type) && (
                                <div className="min-h-[8rem]">
                                    {artifactLoading && (
                                        <div className="flex items-center justify-center gap-2 py-12 text-gray-300">
                                            <ThinkingIndicator size="md" />
                                            Cargando…
                                        </div>
                                    )}
                                    {artifactError && (
                                        <p className="text-red-400 text-center py-12">{artifactError}</p>
                                    )}

                                    {!artifactLoading && !artifactError && artifactUrl && (
                                        <>
                                            {(selectedMedia.type === 'audio' || selectedMedia.type === 'music') && (
                                                <div className="flex flex-col items-center gap-4 py-8">
                                                    <div className="text-blue-400">{TYPE_ICON[selectedMedia.type]}</div>
                                                    {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                                                    <audio controls autoPlay src={artifactUrl} className="w-full max-w-xl" />
                                                </div>
                                            )}

                                            {selectedMedia.type === 'webapp' && (
                                                <div className="flex flex-col gap-3">
                                                    <iframe
                                                        title={selectedMedia.filename || 'App web'}
                                                        srcDoc={webappPreviewHtml}
                                                        className="w-full h-[60vh] bg-white rounded-lg border border-gray-700"
                                                        sandbox="allow-scripts allow-forms allow-popups allow-modals"
                                                    />
                                                    <button
                                                        onClick={() => openWebappInNewTab(webappPreviewHtml, selectedMedia.filename || 'App web')}
                                                        className="inline-flex items-center justify-center gap-2 bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-medium transition self-center"
                                                    >
                                                        <ExternalLink className="w-4 h-4" />
                                                        Abrir en nueva pestaña
                                                    </button>
                                                </div>
                                            )}

                                            {selectedMedia.type === 'mobileapp' && (
                                                <div className="flex flex-col items-center gap-4 py-10">
                                                    <div className="text-blue-400">{TYPE_ICON.mobileapp}</div>
                                                    <p className="text-gray-300 text-sm text-center">
                                                        Vista previa no disponible para apps móviles. Descarga el paquete para instalarlo.
                                                    </p>
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}

                            <div className="mt-6 text-center">
                                <p className="text-xl font-semibold mb-2">{selectedMedia.prompt || selectedMedia.filename}</p>
                                <p className="text-sm text-gray-400">{new Date(selectedMedia.timestamp).toLocaleString()}</p>

                                {isArtifactType(selectedMedia.type) ? (
                                    artifactUrl && (
                                        <a
                                            href={artifactUrl}
                                            download={selectedMedia.filename || `artifact-${selectedMedia.id || selectedMedia.messageId}`}
                                            className="mt-4 inline-flex items-center gap-2 bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-medium transition duration-200"
                                        >
                                            <Download className="w-5 h-5" />
                                            Descargar
                                        </a>
                                    )
                                ) : (
                                    selectedMedia.download_url && (
                                        <a
                                            href={selectedMedia.download_url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            download={
                                                selectedMedia.filename ||
                                                `generated-${selectedMedia.type}-${selectedMedia.messageId}.mp4`
                                            }
                                            className="mt-4 inline-flex items-center gap-2 bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-medium transition duration-200"
                                        >
                                            <Download className="w-5 h-5" />
                                            Descargar video
                                        </a>
                                    )
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}
            </>}
        </div>
    );
}

export default MediaLibrary;
