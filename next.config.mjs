import createNextIntlPlugin from 'next-intl/plugin'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Point next-intl at our request-config loader (reads cookie / headers
// and merges the per-locale message bundle with the English fallback).
const withNextIntl = createNextIntlPlugin('./lib/i18n/request.ts')

const isReplitDeployment = process.env.REPLIT_DEPLOYMENT === '1'
const replitBackendBase = 'http://127.0.0.1:5050'
const projectRoot = dirname(fileURLToPath(import.meta.url))

function resolveBackendInternalUrl() {
  const configured = process.env.BACKEND_INTERNAL_URL
  if (isReplitDeployment && (!configured || /(?:localhost|127\.0\.0\.1):5000\b/.test(configured))) {
    return replitBackendBase
  }
  // Rewrites are baked into the build: Docker must address the backend
  // service, not a Replit loopback port inside the frontend container.
  return configured || (process.env.DOCKER_BUILD === 'true' ? 'http://backend:5000' : replitBackendBase)
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep Next.js file tracing scoped to this app. The OpenClaw workspace has
  // its own lockfile one directory up, and Next 15 otherwise guesses the
  // parent workspace as the root and prints a startup warning.
  outputFileTracingRoot: projectRoot,

  // Standalone output produces a self-contained build at .next/standalone/
  // with only the runtime files needed. Ideal for Docker multi-stage builds
  // where we only copy that directory to the runner image.
  output: process.env.NEXT_OUTPUT === 'standalone' || process.env.DOCKER_BUILD === 'true'
    ? 'standalone'
    : undefined,

  eslint: {
    ignoreDuringBuilds: false,
  },
  typescript: {
    // Type-checking is enforced in CI via `npm run type-check`. Skipping
    // it inside `next build` shaves ~30s off the production build and
    // matches what worked in the last green deploy.
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  // Enable React strict mode in development to catch double-render bugs
  reactStrictMode: true,
  // Next matches hostnames (not origins with ports). Replit preview hosts
  // can have multiple subdomain levels, which a single "*" does not cover.
  allowedDevOrigins: ['127.0.0.1', 'localhost', '**.replit.dev'],

  // Cap webpack's peak memory during `next build`. The deploy builder is an
  // 8 GiB e2-standard-2, and this app's compile + static-generation phase can
  // push RSS past 8 GiB and get OOM-killed — surfacing as intermittent publish
  // failures with no error in the build log (the build just dies right as
  // `next build` starts). This trades a little build speed for a much lower
  // memory ceiling. Paired with a lower --max-old-space-size in the build script.
  experimental: {
    webpackMemoryOptimizations: true,
  },

  transpilePackages: ['@novnc/novnc'],

  // Prevent Next.js from issuing a 308 redirect when the URL has a trailing
  // slash. Without this, /sira-promo/ → 308 → /sira-promo happens BEFORE
  // beforeFiles rewrites run, which causes the Replit cloud proxy to 502.
  skipTrailingSlashRedirect: true,

  // Production source maps for Sentry (uploaded separately, not served to users)
  productionBrowserSourceMaps: false,

  // Compress responses with gzip at the CDN/reverse proxy layer instead
  // of Next.js middleware (more efficient). Disable built-in compression
  // if using a reverse proxy like Nginx or a CDN that handles it.
  compress: true,

  // Power the HTML response with the experimental headers API for stricter
  // security defaults. These supplement but don't replace the Helmet-backed
  // backend CSP headers.
  async headers() {
    return [
      {
        source: '/api/code-runner/:runId/proxy/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'self'",
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
        ],
      },
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
        ],
      },
    ]
  },

  // Single-container deployment: Express backend runs alongside Next.js on
  // the same Replit Autoscale instance, bound to 127.0.0.1:5050 (never
  // exposed externally — port chosen to avoid Replit's PORT=5000 injection).
  // Every browser-visible /api/* call is proxied through Next.js so the
  // public domain is the only ingress. Returning an array uses Next.js's
  // `afterFiles` semantics — filesystem routes match first, so Next.js-owned
  // API endpoints (/api/ready, /api/health, …) keep being served by Next.js
  // and only unmatched /api/* paths fall through to Express.
  //
  // NOTE: Next.js standalone may evaluate rewrites while loading .env.local.
  // Replit deployments must ignore stale localhost:5000 values from that file
  // and match scripts/start-all.cjs's BACKEND_PORT default (5050).
  async redirects() {
    return [
      {
        source: '/chat',
        destination: '/agentes',
        permanent: false,
      },
      {
        source: '/chat/',
        destination: '/agentes',
        permanent: false,
      },
      {
        source: '/chat/:id',
        destination: '/agentes/:id',
        permanent: false,
      },
      {
        source: '/code',
        destination: '/agentes',
        permanent: false,
      },
      {
        source: '/code/',
        destination: '/agentes',
        permanent: false,
      },
      {
        source: '/code/:path*',
        destination: '/agentes',
        permanent: false,
      },
    ]
  },

  async rewrites() {
    const backendBase = resolveBackendInternalUrl()
    return {
      // beforeFiles rewrites run before Next.js trailing-slash normalization
      // and page routing, so /sira-promo and /sira-promo/ both reach the
      // Vite dev server before Next.js can redirect or 404 them.
      beforeFiles: [
        // Proxy the SiraGPT promo video artifact (Vite dev server on port 5000).
        {
          source: '/sira-promo',
          destination: 'http://localhost:5000/sira-promo/',
        },
        {
          source: '/sira-promo/:path*',
          destination: 'http://localhost:5000/sira-promo/:path*',
        },
      ],
      afterFiles: [
        {
          source: '/api/:path*',
          destination: `${backendBase}/api/:path*`,
        },
        // F7.2 same-origin desktop viewer. Never api.siragpt.com.
        {
          source: '/ws/desktop/:sessionId',
          destination: `${backendBase}/ws/desktop/:sessionId`,
        },
        // `/uploads/*` is served by Express via `express.static(uploadDir)`.
        {
          source: '/uploads/:path*',
          destination: `${backendBase}/uploads/:path*`,
        },
        // Express exposes latency/route metrics at /metrics; the admin
        // Estado page's "Latencias" card fetches it same-origin. Without
        // this rewrite it received Next's 404 HTML and rendered nothing.
        {
          source: '/metrics',
          destination: `${backendBase}/metrics`,
        },
      ],
      fallback: [],
    }
  },

  webpack: (config, { dev, isServer, webpack }) => {
    // Preserve the connector's complete skin and bundled icons, but
    // serve the app with its own fonts even without external network access.
    config.module.rules.push({
      test: /[\\/]@syncfusion[\\/]ej2-base[\\/]styles[\\/]tailwind\.css$/,
      enforce: 'pre',
      use: [{ loader: projectRoot + '/scripts/local-spreadsheet-fonts.cjs' }],
    })
    // It only names the other files of its folder: a page that takes the logo
    // from it doesn't carry the ones it never shows.
    config.module.rules.push({ test: /[\\/]components[\\/]brand[\\/]index\.ts$/, sideEffects: false })
    if (!isServer) {
      if (!dev && config.optimization?.splitChunks?.cacheGroups) {
        // Next's framework and large-library groups retain priority. Only
        // share small modules used by several routes, keeping the language
        // grammars out of the initial chat, sign-in and account pages.
        const shared = (name, test, minChunks = 3) => ({
          name, test, minChunks, priority: 15, enforce: true, minSize: 0, reuseExistingChunk: true,
        })
        Object.assign(config.optimization.splitChunks.cacheGroups, {
          workspaceUI: shared('ui-primitives', /[\\/]node_modules[\\/](?:@radix-ui|@floating-ui|class-variance-authority|next-themes|react-remove-scroll|react-style-singleton|react-remove-scroll-bar|use-sidecar|aria-hidden)[\\/]/),
          workspaceIcons: shared('ui-icons', /[\\/]node_modules[\\/]lucide-react[\\/]/),
          sharedControls: shared('ui-controls', /[\\/]components[\\/]ui[\\/][^\\/]+\.[jt]sx?$/),
          // Login and public shells use a small subset. Keep the editor
          // menus, floating controls and icon catalogue off their entry path.
          baseControls: {
            ...shared('ui-base', mod => {
              const file = mod.nameForCondition?.()?.replace(/\\/g, '/') || ''
              return /\/components\/(?:ui\/(?:button|card|input|label|separator|thinking-indicator)|pensando-bars|claude-asterisk|brand\/sira-mark)\.tsx$/.test(file)
                || /\/node_modules\/(?:class-variance-authority|@radix-ui\/react-(?:slot|label|separator|primitive|compose-refs))\//.test(file)
                || /\/lucide-react\/dist\/esm\/(?:createLucideIcon|Icon|defaultAttributes|shared\/src\/utils|icons\/(?:check|arrow-left|eye|eye-off))\.js$/.test(file)
            }),
            priority: 16,
          },
          // The stream parser otherwise ships in dozens of app chunks.
          // Download, clipboard and error handling are dependencies of the
          // common controls, including both static and lazy route entries.
          sharedUtilities: shared('ui-utilities', /[\\/]lib[\\/](?:utils|native[\\/]clipboard|documents[\\/](?:model|version-error))\.ts$/),
          sharedRuntime: shared('runtime-common', /[\\/](?:node_modules[\\/]eventsource-parser[\\/]|lib[\\/](?:agents-home-path|sse-client|client-logs|plans-catalog)\.ts$|components[\\/]auth-guard\.tsx$|hooks[\\/]use-mobile\.tsx$)/),
          // Parts that a page opens later are named by a dozen pages.
          sharedLazy: shared('runtime-lazy', /[\\/]node_modules[\\/]next[\\/]dist[\\/](?:shared[\\/]lib[\\/](?:lazy-dynamic[\\/]|app-dynamic)|server[\\/]app-render[\\/]async-local-storage)/),
          adminFrame: shared('admin-common', /[\\/]components[\\/]admin[\\/]admin-chrome\.tsx$/),
          sharedWorkspace: shared('workspace-common', /[\\/](?:lib[\\/](?:projects-service|github-service|attachment-url|rich-clipboard|composer[\\/](?:chunked-upload|upload-batching))\.ts|components[\\/]office-file-icon\.tsx|backend[\\/]src[\\/]config[\\/]document-batch-policy\.js)$/, 2),
          sharedDocumentTools: {
            ...shared('document-tools', /[\\/]lib[\\/]documents[\\/](?:xml-package|epub-package|slide-(?:duplicate|item|insert|frame|picture|order)|word-(?:image-xml|picture|defaults)|workbook-(?:calculation|append)|json-fields|pdf-(?:layout|marks)|studio|presenter)\.ts$/, 2),
            chunks: 'async',
          },
          sharedGrammars: {
            ...shared('syntax-shared', /[\\/]node_modules[\\/]@shikijs[\\/]langs[\\/]/, 2),
            chunks: 'async',
          },
        })
      }
      // The client bundle targets Next's modern browsers (all support ES2017
      // async functions). Webpack uses an async wrapper for noVNC's top-level
      // codec probe even when static module top-level await isn't available.
      config.output.environment = { ...config.output.environment, asyncFunction: true }
      // PptxGenJS declares node:fs and node:https as browser:false. Webpack
      // handles the URI scheme before reading that map. Resolve just those
      // optional Node imports inside this package to their browser:false names.
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(/^node:(fs|https)$/, resource => {
        if (/[\\/]pptxgenjs[\\/]dist$/.test(resource.context)) {
          resource.request = resource.request.slice("node:".length)
        }
      }))
    }
    // pdfjs-dist (used by react-pdf) optionally requires the Node-only
    // `canvas` package on the server. We use react-pdf only in client
    // components, so aliasing it to `false` prevents a "Module not found:
    // Can't resolve 'canvas'" build warning without affecting runtime.
    // Similarly, unzipper >=0.12 (pulled via exceljs during SSR bundling of
    // lib/xlsx-client.ts) lazily requires the optional `@aws-sdk/client-s3`
    // inside Open.s3_v3(), which neither exceljs nor SiraGPT uses.
    config.resolve.alias = {
      ...config.resolve.alias,
      canvas: false,
      '@aws-sdk/client-s3': false,
      // The two heaviest grammars of the code viewer, for languages that are
      // hardly ever seen here (lib/use-shiki-highlight.ts shows them without).
      '@shikijs/langs/emacs-lisp': false,
      '@shikijs/langs/wolfram': false,
    }
    // Inline eval-source-maps in dev push individual chunks past 7 MB,
    // which the Replit preview proxy truncates at ~1 MB. That truncation
    // produces a "SyntaxError: Invalid or unexpected token" in the
    // browser, breaks hydration, and leaves the page blank below the
    // header. Use a cheap external source map so chunks stay under the
    // proxy ceiling while keeping line-level debuggability.
    if (dev) {
      // Force-disable source maps in dev. Next.js's default `eval-source-map`
      // inlines a full base64 source map inside every `eval(...)` HMR
      // wrapper, blowing `app/layout.js` past 7 MB. The Replit preview
      // proxy truncates responses at ~1 MB, so the browser receives a
      // half-parsed chunk → "SyntaxError: Invalid or unexpected token"
      // → hydration fails → page goes blank below the header. Trading
      // dev source-map fidelity to keep dev usable on Replit.
      config.devtool = false
    }
    // next-intl 4.9 currently pulls webpack's dependency tracer through
    // an internal `import(t)` used for optional extractor codecs. The app
    // does not use that extractor at runtime, and the warning only affects
    // webpack cache invalidation logs, so keep dev/build output clean while
    // leaving real compilation warnings untouched.
    config.infrastructureLogging = {
      ...config.infrastructureLogging,
      level: 'error',
    }
    config.watchOptions = {
      ...config.watchOptions,
      ignored: [
        '**/.git/**',
        '**/.next/**',
        '**/backend/**',
        '**/node_modules/**',
      ],
    }
    return config
  },
}

export default withNextIntl(nextConfig)
