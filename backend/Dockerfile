# ──────────────────────────────────────────────────────────────
# siraGPT — Backend (Express + Prisma)
# Multi-stage build: deps → build → production runner
# Also installs pandoc for document-conversion routes.
# ──────────────────────────────────────────────────────────────

# Global ARG: must be declared BEFORE the first FROM so BuildKit can
# interpolate FROM whisper-seed-${BUNDLE_WHISPER_MODEL}. An ARG inside a
# later stage is not visible to FROM and resolves to whisper-seed- (invalid).
# Default 0 keeps CI on WHISPER_MODEL_URL (HuggingFace). Lenovo: copy the
# cached bin into the backend/ build context and pass
# --build-arg BUNDLE_WHISPER_MODEL=1 so seed-1 is used. BuildKit does not
# execute unused seed-1, so CI does not need the file present.
ARG BUNDLE_WHISPER_MODEL=0

# ─── Stage 1: Install dependencies ───────────────────────────
FROM node:26-alpine AS deps
WORKDIR /app

# The final image installs Alpine's Chromium; npm needs no bundled browser.
ENV PUPPETEER_SKIP_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Install OS deps needed for native modules (node-gyp → python3) and document gen.
RUN apk add --no-cache pandoc py3-openpyxl python3 py3-pip

# Install Node deps
COPY package.json package-lock.json ./
COPY scripts/image-size-security-patch.cjs scripts/selector-dom-adapter.cjs ./scripts/
RUN for attempt in 1 2 3; do \
      npm ci --prefer-offline --no-audit --no-fund && break; \
      status=$?; \
      if [ "$attempt" = "3" ]; then exit "$status"; fi; \
      sleep $((attempt * 10)); \
    done

# ─── Stage 2: Build Prisma client & test assets ──────────────
FROM node:26-alpine AS build
WORKDIR /app

RUN apk add --no-cache pandoc py3-openpyxl python3 py3-pip

# Build with pinned TypeScript, then remove development dependencies.
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json

# Copy source code
COPY . .

# Generate Prisma client (needed at runtime for queries)
RUN npx prisma generate && npm run build:doc-sandbox && npm prune --omit=dev --ignore-scripts

# Optional bundled ggml-base.bin. Stage pick uses the global
# BUNDLE_WHISPER_MODEL ARG declared before the first FROM.
FROM node:22-alpine AS whisper-seed-0
RUN mkdir -p /whisper-seed

FROM node:22-alpine AS whisper-seed-1
# COPY keeps the source mode: a 0600 seed on the Lenovo produced a model the
# non-root runtime (appuser, uid 100) could not read. Force world-readable.
COPY --chmod=0644 ggml-base.bin /whisper-seed/ggml-base.bin

FROM whisper-seed-${BUNDLE_WHISPER_MODEL} AS whisper-seed

# ─── Coding engine: its own lockfile, bundled into one file ──
FROM node:22-alpine AS coding-engine
WORKDIR /app/engines/opencode
COPY engines/opencode/package.json engines/opencode/package-lock.json ./
RUN for attempt in 1 2 3; do \
      npm ci --ignore-scripts --prefer-offline --no-audit --no-fund && break; \
      status=$?; \
      if [ "$attempt" = "3" ]; then exit "$status"; fi; \
      sleep $((attempt * 10)); \
    done
COPY engines/opencode/ ./
COPY src/services/codex/engine/rpc.js /app/src/services/codex/engine/rpc.js
RUN node build.mjs

# ─── Stage 3: Production runner ─────────────────────────────
FROM node:26-alpine AS runner
WORKDIR /app

# Runtime document toolchain for DOCX/XLSX/PPTX/PDF/OCR workflows, plus
# git/openssh-client for APPS/GitHub workspace clone, pull, diff, push.
# 7zip: read-only listing/streaming of 7z/CAB/ISO/ARJ/LZH/WIM uploads in chat
# (universal-document-extractor; members are piped to stdout, never unpacked).
# bash: SiraCode workspace exec spawns /bin/bash -lc (Planificar permission
# resume). Alpine's node image does not ship it; do not fall back to sh.
# yt-dlp: the chat tool transcribe_url downloads the audio of a video / audio /
# recording link (whole or a timecode range) before whisper. It is installed
# from PyPI below (not apk): YouTube now needs a current extractor plus the
# yt-dlp-ejs challenge solver (`yt-dlp[default]`) and a JS runtime — the tool
# points it at this image's own Node 22 (`--js-runtimes node:<execPath>`).
RUN apk add --no-cache \
    bash \
    chromium \
    docker-cli \
    font-liberation \
    font-noto \
    freetype \
    ffmpeg \
    ghostscript \
    git \
    7zip \
    harfbuzz \
    libreoffice \
    nss \
    openssh-client \
    pandoc \
    poppler-utils \
    py3-openpyxl \
    py3-pip \
    python3 \
    tesseract-ocr \
    tesseract-ocr-data-eng \
    tesseract-ocr-data-osd \
    tesseract-ocr-data-spa \
    ttf-dejavu \
    ttf-freefont \
    libgomp \
    libstdc++ \
    wget

# yt-dlp from PyPI with its extras: `[default]` brings yt-dlp-ejs (the YouTube
# challenge solver) which the apk package lacks. Pinned to a floor, not a
# version: YouTube breaks old extractors within weeks.
RUN pip3 install --no-cache-dir --break-system-packages "yt-dlp[default]>=2026.8" \
    && yt-dlp --version

# Create non-root user and group if they don't exist
RUN addgroup -S appgroup 2>/dev/null || true; \
    adduser -S appuser -G appgroup 2>/dev/null || true

# Local Whisper (whisper.cpp + ggml-base). No API key. Used when OpenAI
# Whisper is unset or returns 401/403. See scripts/install-local-whisper.sh
# and docs/operations/LOCAL_WHISPER.md.
# The whisper installer is POSIX sh — invoke it with sh even after bash is
# installed for SiraCode. Do not attach `|| true` to the install itself
# (that previously turned a missing-binary no-op into a green layer).
# apk del is grouped so its failure cannot mask the install.
# Alpine musl: OpenMP + native/GPU backends segfault after whisper_model_load.
# install-local-whisper.sh builds with -DGGML_OPENMP=OFF -DGGML_NATIVE=OFF
# -DGGML_CUDA=OFF -DGGML_VULKAN=OFF -DGGML_METAL=OFF -DBUILD_SHARED_LIBS=OFF.
# The runtime user is appuser (uid 100), not root: the model must be
# world-readable (0644) and the CLI world-executable (0755). The chmod runs in
# the same layer that creates the files, so the image size does not change.
ARG WHISPER_MODEL_URL=https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
ENV WHISPER_CPP_BIN=/usr/local/bin/whisper-cli \
    WHISPER_CPP_MODEL=/usr/local/share/whisper/ggml-base.bin \
    WHISPER_LANGUAGE=es \
    WHISPER_MODEL_URL=${WHISPER_MODEL_URL} \
    LD_LIBRARY_PATH=/usr/local/lib
COPY --from=whisper-seed /whisper-seed/ /tmp/whisper-seed/
COPY scripts/install-local-whisper.sh /tmp/install-local-whisper.sh
RUN sh /tmp/install-local-whisper.sh \
    && { apk del --no-network cmake make g++ linux-headers || true; } \
    && rm -f /tmp/install-local-whisper.sh \
    && rm -rf /tmp/whisper-seed \
    && whisper-cli -h >/dev/null \
    && test -s "${WHISPER_CPP_MODEL}" \
    && chmod 0755 /usr/local/share/whisper /usr/local/bin/whisper-cli \
    && chmod 0644 "${WHISPER_CPP_MODEL}" \
    && [ "$(stat -c '%a' "${WHISPER_CPP_MODEL}")" = "644" ] \
    && [ "$(stat -c '%a' /usr/local/bin/whisper-cli)" = "755" ] \
    && ffmpeg -hide_banner -loglevel error -nostdin -y \
        -f lavfi -i sine=frequency=440:duration=1 \
        -ar 16000 -ac 1 -c:a pcm_s16le /tmp/whisper-smoke.wav \
    && whisper-cli -m "${WHISPER_CPP_MODEL}" -f /tmp/whisper-smoke.wav \
        -ng -t 1 -nt --no-prints -otxt -of /tmp/whisper-smoke \
    && rm -f /tmp/whisper-smoke.wav /tmp/whisper-smoke.txt /tmp/whisper-smoke.json

# Transcription / OCR extras. Their own layer AFTER the whisper build, so a
# change here never re-clones or re-compiles whisper.cpp on the Lenovo.
# - libheif-tools: heif-dec (libheif + libde265) decodes iPhone HEIC/HEIF
#   photos; sharp's prebuilt libvips only decodes AVIF. ocr-input
#   feature-detects heif-dec / heif-convert and falls back without them.
# - tesseract-ocr-data-por/fra/ita/deu: offline tessdata beside eng/spa/osd,
#   so tesseract.js and the native CLI never fetch these from the CDN.
# - Silero VAD (ggml-silero-v5.1.2.bin, sha256-pinned, downloaded from a
#   pinned HuggingFace revision, never `main`, so a re-upload upstream cannot
#   break a publish) next to the whisper model. whisper.cpp is NOT bumped (v1.7.5 has no --vad):
#   local-whisper-engine feature-detects `--vad` from `whisper-cli -h` and only
#   uses the file with a build that supports it and WHISPER_CPP_VAD=1. A
#   network failure skips this optional model (WARN in the build log; set
#   --build-arg WHISPER_VAD_REQUIRED=1 to fail instead); a checksum mismatch
#   always fails the build. WHISPER_VAD_MODEL_URL also accepts file:// or an
#   absolute path (a copy cached on the Lenovo, like BUNDLE_WHISPER_MODEL).
# Smoke checks: heif-dec (or heif-convert) loads (exit 126/127 = cannot run;
# an unknown --version flag on an old libheif is fine), and
# `tesseract --list-langs` lists every pack the OCR ladder expects.
ARG WHISPER_VAD_MODEL_URL=https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v5.1.2.bin
ARG WHISPER_VAD_MODEL_SHA256=29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf
ARG WHISPER_VAD_REQUIRED=0
COPY scripts/install-whisper-vad.sh /tmp/install-whisper-vad.sh
RUN apk add --no-cache \
      libheif-tools \
      tesseract-ocr-data-deu \
      tesseract-ocr-data-fra \
      tesseract-ocr-data-ita \
      tesseract-ocr-data-por \
    && { command -v heif-dec >/dev/null 2>&1 || command -v heif-convert >/dev/null 2>&1; } \
    && { heif_bin="$(command -v heif-dec || command -v heif-convert)"; "${heif_bin}" --version >/dev/null 2>&1; heif_rc=$?; \
         [ "${heif_rc}" -ne 126 ] && [ "${heif_rc}" -ne 127 ] \
           || { echo "${heif_bin} cannot run (exit ${heif_rc})" >&2; exit 1; }; } \
    && tesseract --list-langs > /tmp/tesseract-langs.txt 2>&1 \
    && for lang in eng spa osd por fra ita deu; do \
         grep -qx "${lang}" /tmp/tesseract-langs.txt \
           || { echo "tesseract language pack missing: ${lang}" >&2; cat /tmp/tesseract-langs.txt >&2; exit 1; }; \
       done \
    && rm -f /tmp/tesseract-langs.txt \
    && WHISPER_VAD_MODEL_URL="${WHISPER_VAD_MODEL_URL}" \
       WHISPER_VAD_MODEL_SHA256="${WHISPER_VAD_MODEL_SHA256}" \
       WHISPER_VAD_REQUIRED="${WHISPER_VAD_REQUIRED}" \
       sh /tmp/install-whisper-vad.sh \
    && rm -f /tmp/install-whisper-vad.sh \
    && { [ ! -e /usr/local/share/whisper/ggml-silero-v5.1.2.bin ] \
         || [ "$(stat -c '%a' /usr/local/share/whisper/ggml-silero-v5.1.2.bin)" = "644" ]; }

# SPSS system files need the native ReadStat writer/reader in the very Python
# interpreter used by the agent sandbox. Install after the expensive Whisper
# layer so a dependency change does not rebuild the speech model.
COPY scripts/install-spss-runtime.sh /tmp/install-spss-runtime.sh
RUN sh /tmp/install-spss-runtime.sh && rm -f /tmp/install-spss-runtime.sh

# Copy only runtime production assets
COPY --from=build --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=build --chown=appuser:appgroup /app/package.json ./package.json
COPY --from=build --chown=appuser:appgroup /app/index.js ./index.js
COPY --from=build --chown=appuser:appgroup /app/src ./src
COPY --from=build --chown=appuser:appgroup /app/dist ./dist
COPY --from=build --chown=appuser:appgroup /app/prisma ./prisma
COPY --from=build --chown=appuser:appgroup /app/scripts ./scripts
COPY --from=build --chown=appuser:appgroup /app/docs ./docs
COPY --from=coding-engine --chown=appuser:appgroup /app/engines/opencode/dist ./engines/opencode/dist

# Verify the actual runtime tree, not only the build-stage dependency manifest.
RUN node scripts/image-size-security-patch.cjs --verify && node scripts/selector-dom-adapter.cjs --verify
# The SVG of a logo (services/media/picture-file.js): its prebuilt binary has to load here.
RUN node -e "require('@neplex/vectorizer')"

# Ensure uploads directory exists and is writable. Runtime uploads are mounted or
# generated by the app, so the build context may legitimately not contain one.
RUN mkdir -p /app/uploads /srv/sites /codex-exports && \
    chown -R appuser:appgroup /app/uploads /srv/sites /codex-exports

# Switch to non-root user
USER appuser

# Fail the image if /bin/bash is missing or not a real Bash. SiraCode
# permission-resume spawns this path as appuser; CI on Ubuntu will not
# catch an Alpine-only ENOENT. Do not substitute sh.
RUN /bin/bash -lc 'set -euo pipefail; test -n "${BASH_VERSION}"'

# Fail the image build unless the non-root agent sandbox can write and reopen
# a real 20-case/20-variable SAV and the matching Excel workbook.
RUN node scripts/verify-spss-runtime.cjs
RUN node scripts/verify-spss-artifacts.cjs

# The coding engine must start and finish one turn here, with a scripted model.
RUN node scripts/verify-coding-engine.cjs

# Immutable release provenance is declared after expensive runtime layers so a
# new commit does not invalidate the document-toolchain installation cache.
ARG GIT_COMMIT=unknown
ARG SIRAGPT_VERSION=unknown

# Environment
ENV NODE_ENV=production
ENV PORT=5000
ENV GIT_COMMIT=${GIT_COMMIT}
ENV SIRAGPT_VERSION=${SIRAGPT_VERSION}
# The /code verify-agent drives the system chromium (Alpine apk) via Playwright;
# Playwright's own bundled browser doesn't run on musl, so point it at the apk
# binary and skip the browser download.
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
# browser_check (codex) drives the same system chromium via puppeteer.
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PUPPETEER_SKIP_DOWNLOAD=1

EXPOSE 5000

# Healthcheck
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:5000/health/live || exit 1

# Use node directly for proper SIGTERM forwarding
CMD ["node", "index.js"]
