'use strict';

/**
 * codex/build-tools — the tools the build loop can call against the workspace
 * (feature 06), all routed through the runner client (the only process with
 * filesystem access). Each declares its `kind` (for the timeline chip icon),
 * how to derive `command`/`path` for the action record, and a pure-ish
 * `execute(args, ctx)` returning a normalised result the loop turns into
 * action_start/action_end events + a CodexAction row.
 *
 * execute never throws for a tool-level failure — it returns `{ isError: true }`
 * so the loop records `action_end status:error` and feeds the error back to the
 * model (the agent can self-correct) without aborting the run.
 */

function lineCount(text) {
  if (!text) return 0;
  const s = String(text);
  if (s.length === 0) return 0;
  return s.split('\n').length;
}

function summarise(text, n = 4000) {
  const s = String(text ?? '');
  return s.length > n ? `${s.slice(0, n)}\n…[+${s.length - n} chars]` : s;
}

/**
 * Parse a Prisma schema into a structured shape so the agent can reason about
 * the project's database without a live connection. Prisma block bodies never
 * nest braces, so `[^}]*` is a safe (and ReDoS-free) body matcher.
 */
function parsePrismaSchema(text) {
  const src = String(text || '');
  const provider = (src.match(/datasource\s+\w+\s*\{[^}]*?provider\s*=\s*"([^"]+)"/) || [])[1] || null;

  const models = [];
  const modelRe = /model\s+(\w+)\s*\{([^}]*)\}/g;
  let m;
  while ((m = modelRe.exec(src))) {
    const fields = [];
    for (const raw of m[2].split('\n')) {
      const t = raw.trim();
      if (!t || t.startsWith('//') || t.startsWith('@@')) continue;
      const fm = t.match(/^(\w+)\s+([\w[\]?.]+)(.*)$/);
      if (fm) fields.push({ name: fm[1], type: fm[2], attrs: fm[3].trim() });
    }
    models.push({ name: m[1], fields });
  }

  const enums = [];
  const enumRe = /enum\s+(\w+)\s*\{([^}]*)\}/g;
  let e;
  while ((e = enumRe.exec(src))) {
    const values = e[2].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
    enums.push({ name: e[1], values });
  }

  return { provider, models, enums };
}

function formatSchema(schema) {
  const lines = [];
  if (schema.provider) lines.push(`Provider: ${schema.provider}`);
  lines.push(`Modelos (${schema.models.length}):`);
  for (const model of schema.models) {
    lines.push(`  • ${model.name} (${model.fields.length} campos)`);
    for (const f of model.fields) lines.push(`      - ${f.name}: ${f.type}${f.attrs ? ` ${f.attrs}` : ''}`);
  }
  if (schema.enums.length) {
    lines.push(`Enums (${schema.enums.length}):`);
    for (const en of schema.enums) lines.push(`  • ${en.name}: ${en.values.join(', ')}`);
  }
  return lines.join('\n');
}

const PLAN_TASK_STATUSES = ['pending', 'in_progress', 'completed'];
const MAX_DEPENDENCIES_PER_INSTALL = 20;
const PACKAGE_SPEC_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@(?:[~^]?\d+(?:\.\d+){0,2}(?:[-+][a-z0-9.-]+)?|latest|next|beta|alpha|canary|rc))?$/i;

// Per-run cache for scoped AGENTS.md/CLAUDE.md discovery and workspace file
// listings (OpenCode read.ts / instruction-discovery.ts adaptation).
const runReadIntelScopes = new WeakMap();

function getReadIntelScope(ctx) {
  const key = (ctx && typeof ctx.signal === 'object' && ctx.signal)
    || (ctx && typeof ctx.runner === 'object' && ctx.runner)
    || null;
  if (!key) return { seenInstructions: new Set(), filesByProject: new Map() };
  let scope = runReadIntelScopes.get(key);
  if (!scope) {
    scope = { seenInstructions: new Set(), filesByProject: new Map() };
    runReadIntelScopes.set(key, scope);
  }
  return scope;
}

async function listWorkspaceFilesCached(ctx, { refresh = false } = {}) {
  const scope = getReadIntelScope(ctx);
  const projectKey = String(ctx?.project || '');
  if (!refresh && scope.filesByProject.has(projectKey)) {
    return scope.filesByProject.get(projectKey);
  }
  let files = [];
  if (ctx?.runner && typeof ctx.runner.exec === 'function') {
    try {
      const out = await ctx.runner.exec(
        ctx.project,
        ['git', 'ls-files', '--cached', '--others', '--exclude-standard'],
        { timeoutMs: 8_000, signal: ctx.signal },
      );
      if (out && out.exitCode === 0 && typeof out.stdout === 'string') {
        files = out.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      }
    } catch {
      files = [];
    }
  }
  scope.filesByProject.set(projectKey, files);
  return files;
}

function invalidateWorkspaceFilesCache(ctx) {
  const scope = getReadIntelScope(ctx);
  scope.filesByProject.delete(String(ctx?.project || ''));
}

/**
 * Validate + normalise an update_plan `tasks` argument into the plan_updated
 * payload shape `[{ id, title, status }]`. Returns null when the shape is
 * unrecoverable (not an array, or an entry without a usable id/status). Tolerant
 * of a missing/blank title (derived from id) but strict on id + a known status
 * so a bogus call surfaces as a tool error instead of a malformed event.
 */
function normalisePlanTasks(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t = raw[i];
    if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
    const id = typeof t.id === 'string' && t.id.trim() ? t.id.trim() : '';
    if (!id) return null;
    const status = typeof t.status === 'string' ? t.status.trim() : '';
    if (!PLAN_TASK_STATUSES.includes(status)) return null;
    const title = typeof t.title === 'string' && t.title.trim() ? t.title.trim() : id;
    out.push({ id, title, status });
  }
  return out;
}

function normalisePackageSpecs(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const spec = String(item || '').trim();
    if (!spec) return null;
    if (/[\\\s;&|`$<>]/.test(spec)) return null;
    if (/^(?:https?:|git\+|github:|file:|link:|workspace:)/i.test(spec)) return null;
    if (!PACKAGE_SPEC_RE.test(spec)) return null;
    const key = spec.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(spec);
    }
  }
  if (out.length === 0 || out.length > MAX_DEPENDENCIES_PER_INSTALL) return null;
  return out;
}

const TOOLS = {
  run_command: {
    kind: 'terminal',
    description: 'Ejecuta un comando no interactivo en el workspace (allowlist: git, bun, bunx, node, npm, ls, cat, wc). Con background:true devuelve taskId inmediatamente; consulta task_logs y termina con task_stop. Para instalar paquetes npm usa install_dependencies; para scripts usa npm run; no uses scaffolds interactivos.',
    parameters: {
      type: 'object',
      properties: {
        cmd: { type: 'array', items: { type: 'string' } },
        timeoutMs: { type: 'number', description: 'Timeout del comando; en background es la vida máxima de la tarea.' },
        background: { type: 'boolean', description: 'Ejecutar en segundo plano y devolver taskId.' },
      },
      required: ['cmd'],
    },
    commandFor: (args) => (Array.isArray(args?.cmd) ? args.cmd.join(' ') : String(args?.cmd || '')),
    pathFor: () => null,
    async execute(args, ctx) {
      const cmd = Array.isArray(args?.cmd) ? args.cmd : null;
      if (!cmd) return { isError: true, summary: 'cmd debe ser un array de strings', observation: 'Error: cmd debe ser un array de strings.' };
      // eslint-disable-next-line global-require
      const commandPolicy = require('./project-settings').commandDecision(ctx.projectSettings, cmd);
      if (!commandPolicy.allowed) {
        return {
          isError: true,
          summary: commandPolicy.reason,
          observation: `Error de política: ${commandPolicy.reason}. Ajusta .sira/settings.json o usa un comando permitido.`,
        };
      }
      if (args?.background) {
        try {
          // eslint-disable-next-line global-require
          const service = ctx.backgroundTaskService || require('./background-tasks').backgroundTaskService;
          const task = await service.start({
            runner: ctx.runner,
            project: ctx.project,
            cmd,
            timeoutMs: args.timeoutMs,
            env: ctx.env || process.env,
          });
          if (typeof ctx.watchBackgroundTask === 'function') {
            ctx.watchBackgroundTask(task, service);
          }
          return {
            isError: false,
            summary: `tarea background iniciada: ${task.taskId}`,
            observation: `OK: tarea ${task.taskId} iniciada en background (pid aislado ${task.pid || 'asignado'}). Usa task_logs {"taskId":"${task.taskId}"} para ver estado/salida y task_stop para detenerla.`,
          };
        } catch (err) {
          return { isError: true, summary: `background falló: ${err.message}`, observation: `Error iniciando tarea background: ${err.message}` };
        }
      }
      try {
        const out = await ctx.runner.exec(ctx.project, cmd, { timeoutMs: args.timeoutMs, signal: ctx.signal });
        const body = summarise([out.stdout, out.stderr].filter(Boolean).join('\n'));
        const ok = out.exitCode === 0;
        return {
          isError: !ok,
          summary: `exit ${out.exitCode}\n${body}`,
          observation: `exitCode=${out.exitCode}\n${body}`,
        };
      } catch (err) {
        return { isError: true, summary: `runner error: ${err.message}`, observation: `Error ejecutando comando: ${err.message}` };
      }
    },
  },

  task_logs: {
    kind: 'terminal',
    description: 'Consulta estado y últimas líneas de una tarea iniciada con run_command background:true. No bloquea.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        tailChars: { type: 'number', description: 'Caracteres finales de log (default 20000, máximo 30000).' },
      },
      required: ['taskId'],
    },
    commandFor: (args) => `task logs: ${args?.taskId || '?'}`,
    pathFor: () => null,
    async execute(args, ctx) {
      try {
        // eslint-disable-next-line global-require
        const service = ctx.backgroundTaskService || require('./background-tasks').backgroundTaskService;
        const result = await service.logs({
          runner: ctx.runner,
          project: ctx.project,
          taskId: args?.taskId,
          tailBytes: args?.tailChars,
        });
        const task = result.task || {};
        const details = [
          `taskId=${task.taskId || args?.taskId}`,
          `status=${task.status || 'unknown'}`,
          task.exitCode != null ? `exitCode=${task.exitCode}` : null,
          task.signal ? `signal=${task.signal}` : null,
          '',
          result.log || '(sin logs)',
        ].filter((line) => line != null).join('\n');
        return { isError: false, summary: `${task.taskId || args?.taskId}: ${task.status || 'unknown'}`, observation: summarise(details, 32_000) };
      } catch (err) {
        return { isError: true, summary: `task_logs falló: ${err.message}`, observation: `Error consultando la tarea: ${err.message}` };
      }
    },
  },

  task_stop: {
    kind: 'terminal',
    description: 'Detiene de forma cooperativa y luego forzada, si fuera necesario, una tarea background del mismo workspace.',
    parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
    commandFor: (args) => `task stop: ${args?.taskId || '?'}`,
    pathFor: () => null,
    async execute(args, ctx) {
      try {
        // eslint-disable-next-line global-require
        const service = ctx.backgroundTaskService || require('./background-tasks').backgroundTaskService;
        const result = await service.stop({ runner: ctx.runner, project: ctx.project, taskId: args?.taskId });
        const task = result.task || {};
        return {
          isError: false,
          summary: `${task.taskId || args?.taskId}: ${task.status || 'stopping'}`,
          observation: `OK: tarea ${task.taskId || args?.taskId} en estado ${task.status || 'stopping'}. Consulta task_logs para confirmar su cierre.`,
        };
      } catch (err) {
        return { isError: true, summary: `task_stop falló: ${err.message}`, observation: `Error deteniendo la tarea: ${err.message}` };
      }
    },
  },

  install_dependencies: {
    kind: 'terminal',
    description: 'Instala dependencias npm declaradas por el usuario de forma segura con `bun add`. Valida nombres/versiones, rechaza URLs/flags/comandos, actualiza package.json/bun.lock y devuelve la salida real. Úsalo cuando falte un paquete, antes de type_check/dev_server_check.',
    parameters: {
      type: 'object',
      properties: {
        packages: { type: 'array', items: { type: 'string' }, description: 'Paquetes npm, opcionalmente con versión simple: lucide-react, zod@^3.23.8, @vitejs/plugin-react.' },
        dev: { type: 'boolean', description: 'Instalar como devDependency con -d.' },
        timeoutMs: { type: 'number' },
      },
      required: ['packages'],
    },
    commandFor: (args) => {
      const specs = Array.isArray(args?.packages) ? args.packages.join(' ') : '';
      return `bun add${args?.dev ? ' -d' : ''}${specs ? ` ${specs}` : ''}`;
    },
    pathFor: () => 'package.json',
    async execute(args, ctx) {
      const packages = normalisePackageSpecs(args?.packages);
      if (!packages) {
        return {
          isError: true,
          summary: 'paquetes inválidos',
          observation: `Error: \`packages\` debe contener 1-${MAX_DEPENDENCIES_PER_INSTALL} nombres npm seguros (sin espacios, URLs, flags ni comandos). Ejemplo: ["lucide-react", "zod@^3.23.8"].`,
        };
      }
      try {
        await ctx.runner.readFile(ctx.project, 'package.json');
      } catch {
        return {
          isError: true,
          summary: 'package.json no encontrado',
          observation: 'Error: no existe package.json. Crea primero un proyecto Vite/React mínimo o escribe package.json antes de instalar dependencias.',
        };
      }
      const cmd = ['bun', 'add'];
      if (args?.dev) cmd.push('-d');
      cmd.push(...packages);
      try {
        const out = await ctx.runner.exec(ctx.project, cmd, { timeoutMs: args?.timeoutMs || 120000 });
        const body = summarise([out.stdout, out.stderr].filter(Boolean).join('\n'), 5000);
        if (out.exitCode !== 0) {
          return {
            isError: true,
            summary: `bun add falló (exit ${out.exitCode})`,
            observation: `No pude instalar ${packages.join(', ')}.\nexitCode=${out.exitCode}\n${body}`,
          };
        }
        let manifest = '';
        try {
          const pkg = await ctx.runner.readFile(ctx.project, 'package.json');
          manifest = pkg?.content ? `\npackage.json actualizado:\n${summarise(pkg.content, 2200)}` : '';
        } catch { /* manifest summary is optional */ }
        return {
          isError: false,
          summary: `instalado ${packages.join(', ')}`,
          observation: `OK: instalé ${packages.join(', ')}${args?.dev ? ' como devDependency' : ''}.\n${body}${manifest}\nAhora ejecuta type_check y dev_server_check para validar que la app compila y corre.`,
        };
      } catch (err) {
        return { isError: true, summary: `runner error: ${err.message}`, observation: `Error instalando dependencias: ${err.message}` };
      }
    },
  },

  read_file: {
    kind: 'file_read',
    description: 'Lee el contenido de un archivo del workspace. Acepta offset (línea inicial, 1-based) y limit (número de líneas) para leer archivos grandes por partes. Devuelve el texto y cuenta las líneas leídas.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number', description: 'Línea inicial 1-based (opcional).' }, limit: { type: 'number', description: 'Máximo de líneas a devolver (opcional).' } }, required: ['path'] },
    commandFor: () => null,
    pathFor: (args) => args?.path || null,
    async execute(args, ctx) {
      if (!args?.path) return { isError: true, summary: 'path requerido', observation: 'Error: path requerido.' };
      try {
        const out = await ctx.runner.readFile(ctx.project, args.path);
        let content = out?.content ?? '';
        // File-state is scoped to the active run (AbortSignal) when available.
        // Store the full-file fingerprint even for a sliced read so edit_file
        // can reject stale or never-read edits deterministically.
        // eslint-disable-next-line global-require
        require('./file-state').trackerForContext(ctx).markRead(args.path, content);
        const totalLines = lineCount(content);
        const offset = Number.isFinite(Number(args.offset)) && Number(args.offset) > 1 ? Math.floor(Number(args.offset)) : 1;
        const limit = Number.isFinite(Number(args.limit)) && Number(args.limit) > 0 ? Math.floor(Number(args.limit)) : 0;

        // Hierarchical scoped AGENTS.md/CLAUDE.md discovery (OpenCode read.ts).
        // Only reads candidates confirmed in the workspace file index so normal
        // workspaces and mock runners pay zero extra readFile roundtrips.
        let scopedSuffix = '';
        let scopedInstructions = [];
        const normalizedReadPath = String(args.path).replace(/\\/g, '/').replace(/^\.\/+/, '');
        if (normalizedReadPath.includes('/')) {
          try {
            const knownFiles = await listWorkspaceFilesCached(ctx);
            const instructionFiles = new Set(
              knownFiles.filter((f) => /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(f)),
            );
            if (instructionFiles.size > 0) {
              // eslint-disable-next-line global-require
              const intel = require('./opencode-coding-intel');
              const scope = getReadIntelScope(ctx);
              const discovered = await intel.discoverScopedInstructions({
                targetRelPath: normalizedReadPath,
                seenSet: scope.seenInstructions,
                readFile: async (candidate) => {
                  if (!instructionFiles.has(candidate)) return null;
                  const res = await ctx.runner.readFile(ctx.project, candidate);
                  return typeof res?.content === 'string' ? res.content : null;
                },
              });
              if (discovered.length > 0) {
                scopedInstructions = discovered.map((item) => item.path);
                scopedSuffix = `\n\n${intel.formatScopedInstructionsBlock(discovered)}`;
              }
            }
          } catch {
            // Instruction discovery never fails a file read.
          }
        }

        if (offset > 1 || limit) {
          const lines = content.split('\n');
          const slice = lines.slice(offset - 1, limit ? offset - 1 + limit : undefined);
          content = slice.join('\n');
          const header = `[líneas ${offset}-${offset - 1 + slice.length} de ${totalLines}]`;
          const linesRead = slice.length;
          return {
            isError: false,
            summary: summarise(`${header}\n${content}`),
            linesRead,
            observation: `${header}\n${summarise(content, 8000)}${scopedSuffix}`,
            ...(scopedInstructions.length ? { scopedInstructions } : {}),
          };
        }
        return {
          isError: false,
          summary: summarise(content),
          linesRead: totalLines,
          observation: `${summarise(content, 8000)}${scopedSuffix}`,
          ...(scopedInstructions.length ? { scopedInstructions } : {}),
        };
      } catch (err) {
        let missingHint = '';
        let suggestions = [];
        try {
          const isMissing = err?.status === 404
            || err?.code === 'ENOENT'
            || err?.body?.error === 'file_not_found'
            || /not[_\s]?found|ENOENT|no existe/i.test(String(err?.message || ''));
          if (isMissing) {
            const knownFiles = await listWorkspaceFilesCached(ctx);
            if (knownFiles.length > 0) {
              // eslint-disable-next-line global-require
              const intel = require('./opencode-coding-intel');
              const diag = intel.diagnoseMissingPath(args.path, knownFiles);
              suggestions = diag.suggestions;
              missingHint = intel.formatMissingPathHint(diag);
            }
          }
        } catch {
          // Best-effort diagnostics only.
        }
        const baseObs = `Error leyendo ${args.path}: ${err.message}`;
        return {
          isError: true,
          summary: `no se pudo leer: ${err.message}`,
          observation: missingHint ? `${baseObs}\n\n${missingHint}` : baseObs,
          ...(suggestions.length ? { suggestions } : {}),
        };
      }
    },
  },

  read_media: {
    kind: 'file_read',
    description: 'Lee y VE una imagen (PNG/JPEG/GIF/WebP) o PDF del workspace. Las imágenes se entregan como contenido multimodal al modelo activo; los PDF se convierten a texto y, con Claude, también se adjunta el documento para comprender PDFs escaneados. Usa read_file para SVG o texto.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Ruta relativa de la imagen o PDF.' },
      },
      required: ['path'],
    },
    commandFor: () => null,
    pathFor: (args) => args?.path || null,
    async execute(args, ctx) {
      if (!args?.path) return { isError: true, summary: 'path requerido', observation: 'Error: path requerido.' };
      try {
        // eslint-disable-next-line global-require
        const result = await require('./workspace-media').readWorkspaceMedia({
          runner: ctx.runner,
          project: ctx.project,
          path: args.path,
          modelCapabilities: ctx.modelCapabilities,
          provider: ctx.modelProvider,
          env: ctx.env || process.env,
        });
        return {
          isError: false,
          summary: `${result.mediaType} leído (${result.bytes} bytes)`,
          observation: result.observation,
        };
      } catch (err) {
        return {
          isError: true,
          summary: `no se pudo leer el medio: ${err.message}`,
          observation: `Error leyendo ${args.path} como imagen/PDF: ${err.message}`,
        };
      }
    },
  },

  list_files: {
    kind: 'file_read',
    description: 'Lista los archivos del workspace (tracked + nuevos, sin node_modules). Úsalo para orientarte antes de leer o editar.',
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'Substring o glob simple para filtrar rutas (opcional).' } }, required: [] },
    commandFor: (args) => (args?.pattern ? `list: ${args.pattern}` : 'list files'),
    pathFor: () => null,
    async execute(args, ctx) {
      try {
        const out = await ctx.runner.exec(ctx.project, ['git', 'ls-files', '--cached', '--others', '--exclude-standard'], { timeoutMs: 15000 });
        if (out.exitCode !== 0) {
          return { isError: true, summary: `git ls-files exit ${out.exitCode}`, observation: `Error listando archivos: ${summarise(out.stderr || out.stdout, 1000)}` };
        }
        let files = String(out.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
        const pattern = String(args?.pattern || '').trim();
        if (pattern) {
          // Glob "*"→cualquier tramo; sin comodines se trata como substring.
          const rx = pattern.includes('*')
            ? new RegExp(pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'), 'i')
            : null;
          files = files.filter((f) => (rx ? rx.test(f) : f.toLowerCase().includes(pattern.toLowerCase())));
        }
        const text = files.slice(0, 400).join('\n') + (files.length > 400 ? `\n…[+${files.length - 400} más]` : '');
        return { isError: false, summary: `${files.length} archivos`, observation: text || 'Sin archivos que coincidan.' };
      } catch (err) {
        return { isError: true, summary: `no se pudo listar: ${err.message}`, observation: `Error listando archivos: ${err.message}` };
      }
    },
  },

  glob: {
    kind: 'file_read',
    description: 'Encuentra archivos con globs reales relativos al workspace (por ejemplo src/**/*.tsx, **/*.test.js). Usa pathspec glob de Git sin shell, respeta .gitignore y rechaza rutas absolutas o segmentos "..".',
    parameters: {
      type: 'object',
      properties: {
        patterns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Uno o más globs relativos seguros.',
        },
        maxResults: { type: 'number', description: 'Máximo de rutas devueltas (default 500, máximo 2000).' },
      },
      required: ['patterns'],
    },
    commandFor: (args) => `glob: ${Array.isArray(args?.patterns) ? args.patterns.join(', ') : ''}`,
    pathFor: () => null,
    async execute(args, ctx) {
      // eslint-disable-next-line global-require
      const { runSafeGlob } = require('./safe-glob');
      try {
        const result = await runSafeGlob({
          runner: ctx.runner,
          project: ctx.project,
          patterns: args?.patterns,
          maxResults: args?.maxResults,
        });
        if (!result.ok) {
          return { isError: true, summary: 'glob inválido o fallido', observation: `Error ejecutando glob: ${summarise(result.error, 1600)}` };
        }
        const body = result.files.join('\n');
        const suffix = result.truncated ? `\n…[+${result.total - result.files.length} rutas]` : '';
        return {
          isError: false,
          summary: `${result.total} archivo${result.total === 1 ? '' : 's'}`,
          observation: body ? `${body}${suffix}` : 'Sin archivos que coincidan.',
        };
      } catch (err) {
        return { isError: true, summary: `glob falló: ${err.message}`, observation: `Error ejecutando glob: ${err.message}` };
      }
    },
  },

  grep_search: {
    kind: 'file_read',
    description: 'Busca un texto o regex en los archivos del workspace (como grep). Devuelve archivo:línea:contenido. Úsalo para localizar código antes de editar.',
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'Texto o regex POSIX a buscar.' }, path: { type: 'string', description: 'Limitar a un archivo o directorio (opcional).' }, ignoreCase: { type: 'boolean' } }, required: ['pattern'] },
    commandFor: (args) => (args?.pattern ? `grep: ${args.pattern}` : null),
    pathFor: (args) => args?.path || null,
    async execute(args, ctx) {
      const pattern = String(args?.pattern || '');
      if (!pattern) return { isError: true, summary: 'pattern requerido', observation: 'Error: pattern requerido.' };
      const cmd = ['git', 'grep', '-In', '--untracked'];
      if (args?.ignoreCase) cmd.push('-i');
      cmd.push('-e', pattern);
      if (args?.path) cmd.push('--', String(args.path));
      try {
        const out = await ctx.runner.exec(ctx.project, cmd, { timeoutMs: 15000 });
        // git grep exit 1 = sin coincidencias (no es un error del tool).
        if (out.exitCode === 1) return { isError: false, summary: 'sin coincidencias', observation: `Sin coincidencias para: ${pattern}` };
        if (out.exitCode !== 0) {
          return { isError: true, summary: `grep exit ${out.exitCode}`, observation: `Error buscando: ${summarise(out.stderr || out.stdout, 1000)}` };
        }
        const lines = String(out.stdout || '').split('\n').filter(Boolean);
        const text = lines.slice(0, 120).join('\n') + (lines.length > 120 ? `\n…[+${lines.length - 120} coincidencias más]` : '');
        return { isError: false, summary: `${lines.length} coincidencias`, observation: summarise(text, 8000) };
      } catch (err) {
        return { isError: true, summary: `búsqueda falló: ${err.message}`, observation: `Error buscando: ${err.message}` };
      }
    },
  },

  write_file: {
    kind: 'file_write',
    description: 'Crea un archivo nuevo o sobrescribe uno existente. Para sobrescribir exige haber leído primero su versión vigente con read_file y falla si cambió desde esa lectura.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    commandFor: () => null,
    pathFor: (args) => args?.path || null,
    async execute(args, ctx) {
      if (!args?.path || typeof args.content !== 'string') {
        return { isError: true, summary: 'path y content requeridos', observation: 'Error: path y content (string) requeridos.' };
      }
      try {
        // eslint-disable-next-line global-require
        const fileStateModule = require('./file-state');
        const fileState = fileStateModule.trackerForContext(ctx);
        let currentContent = null;
        const enforceState = fileStateModule.shouldEnforceFileState(ctx);
        if (enforceState) {
          try {
            const current = await ctx.runner.readFile(ctx.project, args.path);
            currentContent = current?.content ?? '';
          } catch (readError) {
            const missing = readError?.status === 404 || readError?.body?.error === 'file_not_found' || readError?.message === 'file_not_found';
            if (!missing) throw readError;
          }
        }
        if (currentContent != null && enforceState) {
          const state = fileState.checkEdit(args.path, currentContent);
          if (!state.ok) {
            if (state.reason === 'not_read') {
              return {
                isError: true,
                summary: `${args.path} debe leerse antes de sobrescribir`,
                observation: `Error: read-before-write. ${args.path} ya existe; léelo con read_file antes de sobrescribirlo. Para crear archivos nuevos no hace falta una lectura previa.`,
              };
            }
            if (state.reason === 'changed_since_read') {
              fileState.forget(args.path);
              return {
                isError: true,
                summary: `${args.path} cambió desde la última lectura`,
                observation: `Error: ${args.path} cambió desde la última lectura. Vuelve a leerlo y reintenta la sobrescritura sobre su estado vigente.`,
              };
            }
            return {
              isError: true,
              summary: `ruta insegura: ${args.path}`,
              observation: `Error: la ruta ${args.path} no es una ruta relativa segura del workspace.`,
            };
          }
        }
        await ctx.runner.writeFiles(ctx.project, [{ path: args.path, content: args.content }]);
        invalidateWorkspaceFilesCache(ctx);
        // A successful write becomes the new known state for follow-up edits in
        // the same run. This does not waive read-before-edit for other runs.
        // eslint-disable-next-line global-require
        fileState.markWritten(args.path, args.content);
        const bytes = Buffer.byteLength(args.content, 'utf8');
        return { isError: false, summary: `escrito ${args.path} (${bytes} bytes)`, observation: `OK: escrito ${args.path} (${bytes} bytes).` };
      } catch (err) {
        return { isError: true, summary: `no se pudo escribir: ${err.message}`, observation: `Error escribiendo ${args.path}: ${err.message}` };
      }
    },
  },

  edit_file: {
    kind: 'file_write',
    description: 'Edita un archivo leído. Para seleccionar una repetición exacta usa occurrence (1, 2, …). Sin número exige una coincidencia única o replaceAll:true. No combines las dos opciones.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' }, find: { type: 'string', minLength: 1 }, replace: { type: 'string' },
        occurrence: { type: 'integer', minimum: 1, maximum: 100000, description: 'Número de aparición literal, contando desde 1, incluso si se solapan.' },
        replaceAll: { type: 'boolean', description: 'Sustituye todas las coincidencias sin solaparlas.' },
      },
      required: ['path', 'find', 'replace'],
    },
    commandFor: () => null,
    pathFor: (args) => args?.path || null,
    async execute(args, ctx) {
      if (!args?.path || typeof args.find !== 'string' || typeof args.replace !== 'string') {
        return { isError: true, summary: 'path, find y replace requeridos', observation: 'Error: path, find y replace (string) requeridos.' };
      }
      try {
        const cur = await ctx.runner.readFile(ctx.project, args.path);
        const content = cur?.content ?? '';
        // eslint-disable-next-line global-require
        const fileStateModule = require('./file-state');
        const fileState = fileStateModule.trackerForContext(ctx);
        if (fileStateModule.shouldEnforceFileState(ctx)) {
          const state = fileState.checkEdit(args.path, content);
          if (!state.ok) {
            if (state.reason === 'not_read') {
              return {
                isError: true,
                summary: `${args.path} debe leerse antes de editar`,
                observation: `Error: read-before-edit. Lee ${args.path} con read_file antes de editarlo; edit_file no modifica archivos que esta ejecución no haya leído.`,
              };
            }
            if (state.reason === 'changed_since_read') {
              fileState.forget(args.path);
              return {
                isError: true,
                summary: `${args.path} cambió desde la última lectura`,
                observation: `Error: ${args.path} cambió desde la última lectura. Vuelve a leer el archivo con read_file, revisa su contenido actual y reintenta la edición con un fragmento vigente.`,
              };
            }
            return {
              isError: true,
              summary: `ruta insegura: ${args.path}`,
              observation: `Error: la ruta ${args.path} no es una ruta relativa segura del workspace.`,
            };
          }
        }
        // Graduated match ladder (edit-matching.js): exact byte match first,
        // then CRLF/unicode/trailing-ws normalization with LCS line-ending
        // preservation, and finally a UNIQUE line-trimmed window re-indented
        // to the file. On miss, returns actionable closest-lines / already-applied hint.
        // eslint-disable-next-line global-require
        const { applyEdit } = require('./edit-matching');
        const result = applyEdit(content, args.find, args.replace, { replaceAll: args.replaceAll, occurrence: args.occurrence });
        if (!result.ok) {
          if (args.occurrence !== undefined || ['invalid_selection', 'not_text', 'edit_too_large'].includes(result.reason)) {
            const summary = result.reason === 'invalid_selection' ? 'Selección de texto inválida'
              : result.reason === 'edit_too_large' ? 'La edición supera el límite'
                : result.reason === 'not_text' ? 'Se requiere texto Unicode válido'
                  : 'No existe esa aparición literal';
            return {
              isError: true, summary,
              observation: summary + '. Vuelve a leer el archivo. Usa un fragmento exacto y el número de aparición desde 1, o replaceAll:true por separado.',
            };
          }
          if (result.reason === 'ambiguous') {
            const allowReplaceAll = result.strategy !== 'line-trimmed';
            return {
              isError: true,
              summary: `find ambiguo (${result.occurrences} apariciones) en ${args.path}`,
              observation: `Error: \`find\` aparece ${result.occurrences} veces en ${args.path}${result.strategy === 'line-trimmed' ? ' (comparando líneas sin indentación)' : ''}. Amplía \`find\` con líneas de contexto para hacerlo único${allowReplaceAll ? ', o pasa replaceAll:true para reemplazar todas' : ''}.`,
            };
          }
          const baseMiss = `Error: el texto a reemplazar no existe en ${args.path} (ni exacto ni por líneas). Lee el archivo con read_file y copia el fragmento real.`;
          return {
            isError: true,
            summary: `texto a reemplazar no encontrado en ${args.path}`,
            observation: result.hint ? `${baseMiss}\n\n${result.hint}` : baseMiss,
            ...(result.hint ? { hint: result.hint } : {}),
          };
        }
        await ctx.runner.writeFiles(ctx.project, [{ path: args.path, content: result.next }]);
        fileState.markWritten(args.path, result.next);
        const n = result.occurrences;
        const via = args.occurrence !== undefined ? ' — aparición ' + args.occurrence
          : result.strategy === 'line-trimmed'
          ? ' — coincidencia por líneas, indentación del archivo conservada'
          : result.strategy === 'unicode-normalized'
            ? ' — coincidencia tipográfica normalizada'
            : result.strategy === 'trailing-ws'
              ? ' — coincidencia tolerando espacios finales'
              : result.strategy === 'crlf-normalized'
                ? ' — saltos de línea del archivo conservados'
                : '';
        return { isError: false, summary: `editado ${args.path} (${n} reemplazo${n === 1 ? '' : 's'})`, observation: `OK: editado ${args.path} (${n} reemplazo${n === 1 ? '' : 's'}${via}).` };
      } catch (err) {
        return { isError: true, summary: `no se pudo editar: ${err.message}`, observation: `Error editando ${args.path}: ${err.message}` };
      }
    },
  },

  apply_patch: {
    kind: 'file_write',
    description: 'Aplica un parche multi-archivo estilo OpenCode entre `*** Begin Patch` y `*** End Patch`. Soporta `*** Add File: <ruta>` (líneas con `+`), `*** Update File: <ruta>` (opcional `*** Move to: <ruta>`, hunks con `@@ [contexto]`, líneas ` `/`+`/`-`, opcional `*** End of File`) y `*** Delete File: <ruta>`. Verifica TODOS los archivos y hunks antes de escribir (si uno falla, no modifica ninguno). Exige haber leído los archivos existentes antes de actualizarlos.',
    parameters: {
      type: 'object',
      properties: {
        patch: {
          type: 'string',
          description: 'Parche completo con `*** Begin Patch` ... `*** End Patch`.',
        },
      },
      required: ['patch'],
    },
    commandFor: () => 'apply_patch',
    pathFor: (args) => {
      const raw = String(args?.patch || args?.patchText || args?.diff || '');
      const matches = [...raw.matchAll(/^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s+(.+)$/gm)].map((m) => m[1].trim());
      return matches.length === 1 ? matches[0] : null;
    },
    async execute(args, ctx) {
      const patchText = String(args?.patch || args?.patchText || args?.diff || '').trim();
      if (!patchText) {
        return { isError: true, summary: 'patch requerido', observation: 'Error: `patch` es requerido (usa `*** Begin Patch` ... `*** End Patch`).' };
      }
      try {
        // eslint-disable-next-line global-require
        const { planPatchOperations } = require('../sira-code/apply-patch');
        // eslint-disable-next-line global-require
        const fileStateModule = require('./file-state');
        const fileState = fileStateModule.trackerForContext(ctx);
        const enforceState = fileStateModule.shouldEnforceFileState(ctx);

        const plan = await planPatchOperations(patchText, {
          normalizePath: fileStateModule.normalizeWorkspacePath,
          readFile: async (rel) => {
            try {
              const out = await ctx.runner.readFile(ctx.project, rel);
              return typeof out?.content === 'string' ? out.content : '';
            } catch (readErr) {
              const missing = readErr?.status === 404
                || readErr?.code === 'ENOENT'
                || readErr?.body?.error === 'file_not_found'
                || /file_not_found|ENOENT/i.test(String(readErr?.message || ''));
              if (missing) return null;
              throw readErr;
            }
          },
          checkExistingForUpdate: (rel, current) => {
            if (!enforceState) return;
            const state = fileState.checkEdit(rel, current);
            if (state.ok) return;
            if (state.reason === 'not_read') {
              const err = new Error(`read-before-edit. Lee ${rel} con read_file antes de parchearlo.`);
              err.code = 'not_read';
              throw err;
            }
            if (state.reason === 'changed_since_read') {
              fileState.forget(rel);
              const err = new Error(`${rel} cambió desde la última lectura. Vuelve a leerlo con read_file antes de aplicar el parche.`);
              err.code = 'changed_since_read';
              throw err;
            }
            const err = new Error(`la ruta ${rel} no es una ruta relativa segura del workspace.`);
            err.code = 'unsafe_path';
            throw err;
          },
        });

        // Detect case-only renames (e.g. Foo.ts -> foo.ts) so case-insensitive
        // filesystems never delete the file after writing it.
        const caseOnlyRenames = [];
        const caseOnlySourceSet = new Set();
        const caseOnlyDestToSource = new Map();
        for (const item of plan.summary) {
          if (item.type === 'move' && item.path.toLowerCase() === item.moveTo.toLowerCase() && item.path !== item.moveTo) {
            caseOnlyRenames.push({ from: item.path, to: item.moveTo });
            caseOnlySourceSet.add(item.path);
            caseOnlyDestToSource.set(item.moveTo, item.path);
          }
        }

        const effectiveWrites = plan.writes.map((file) => {
          const recasedSource = caseOnlyDestToSource.get(file.path);
          return recasedSource ? { path: recasedSource, content: file.content } : file;
        });
        const effectiveDeletes = plan.deletes.filter((p) => !caseOnlySourceSet.has(p));

        if (effectiveWrites.length > 0) {
          await ctx.runner.writeFiles(ctx.project, effectiveWrites);
        }
        if (caseOnlyRenames.length > 0 && typeof ctx.runner.exec === 'function') {
          const renameArgs = caseOnlyRenames.flatMap((pair) => [pair.from, pair.to]);
          const renamed = await ctx.runner.exec(
            ctx.project,
            ['node', '-e', 'const fs=require("fs");const a=process.argv.slice(1);for(let i=0;i<a.length;i+=2){fs.renameSync(a[i],a[i+1]);}', ...renameArgs],
            { timeoutMs: 15_000, signal: ctx.signal },
          );
          if (renamed && renamed.exitCode !== 0) {
            throw new Error(`no se pudo renombrar archivo: ${summarise(renamed.stderr || renamed.stdout, 400)}`);
          }
        }
        if (effectiveDeletes.length > 0) {
          if (typeof ctx.runner.deleteFile === 'function') {
            for (const target of effectiveDeletes) {
              // eslint-disable-next-line no-await-in-loop
              await ctx.runner.deleteFile(ctx.project, target);
            }
          } else if (typeof ctx.runner.exec === 'function') {
            const removed = await ctx.runner.exec(
              ctx.project,
              ['node', '-e', 'const fs=require("fs");for(const p of process.argv.slice(1)){try{fs.unlinkSync(p)}catch(e){if(e.code!=="ENOENT")throw e}}', ...effectiveDeletes],
              { timeoutMs: 15_000, signal: ctx.signal },
            );
            if (removed && removed.exitCode !== 0) {
              throw new Error(`no se pudo eliminar archivo: ${summarise(removed.stderr || removed.stdout, 400)}`);
            }
          }
        }

        invalidateWorkspaceFilesCache(ctx);
        for (const deleted of plan.deletes) fileState.forget(deleted);
        for (const written of plan.writes) fileState.markWritten(written.path, written.content);

        const lines = plan.summary.map((item) => {
          if (item.type === 'add') return `A ${item.path}`;
          if (item.type === 'delete') return `D ${item.path}`;
          if (item.type === 'move') return `R ${item.path} -> ${item.moveTo}`;
          return `M ${item.path}`;
        });
        const touched = [...new Set(plan.summary.map((item) => (item.type === 'move' ? item.moveTo : item.path)))];
        return {
          isError: false,
          summary: `parche aplicado (${lines.length} operación${lines.length === 1 ? '' : 'es'})`,
          observation: `OK: parche aplicado en los siguientes archivos:\n${lines.join('\n')}`,
          paths: touched,
          operations: lines,
        };
      } catch (err) {
        return {
          isError: true,
          summary: `apply_patch falló: ${err.message}`,
          observation: `Error aplicando parche (ningún archivo fue modificado): ${err.message}`,
          ...(err.hint ? { hint: err.hint } : {}),
        };
      }
    },
  },

  resolve_conflict: {
    kind: 'file_write',
    description: 'Resuelve un archivo que Git marque actualmente como conflicto (U): escribe el contenido final sin marcadores y lo añade al índice. Rechaza archivos que no estén en conflicto.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string', description: 'Contenido final completo, sin <<<<<<<, ======= ni >>>>>>>.' },
      },
      required: ['path', 'content'],
    },
    commandFor: (args) => `git add -- ${args?.path || '?'}`,
    pathFor: (args) => args?.path || null,
    async execute(args, ctx) {
      // eslint-disable-next-line global-require
      const path = require('./file-state').normalizeWorkspacePath(args?.path);
      if (!path || typeof args?.content !== 'string') {
        return { isError: true, summary: 'path/content inválidos', observation: 'Error: path relativo seguro y content string son requeridos.' };
      }
      if (/^(?:<{7}|={7}|>{7})(?:\s|$)/m.test(args.content)) {
        return { isError: true, summary: 'persisten marcadores de conflicto', observation: 'Error: elimina todos los marcadores <<<<<<<, ======= y >>>>>>> antes de resolver.' };
      }
      try {
        const unresolved = await ctx.runner.exec(
          ctx.project,
          ['git', 'diff', '--name-only', '--diff-filter=U', '-z', '--', path],
          { timeoutMs: 15_000 },
        );
        if (unresolved.exitCode !== 0) {
          return { isError: true, summary: `git diff exit ${unresolved.exitCode}`, observation: `Error comprobando conflictos: ${summarise(unresolved.stderr || unresolved.stdout, 1200)}` };
        }
        const paths = String(unresolved.stdout || '').split('\0').filter(Boolean);
        if (!paths.includes(path)) {
          return { isError: true, summary: `${path} no está en conflicto`, observation: `Error: Git no marca ${path} como conflicto sin resolver; no se modificó el archivo.` };
        }

        const write = await ctx.runner.writeFiles(ctx.project, [{ path, content: args.content }]);
        if (write?.ok === false || (Number.isFinite(Number(write?.written)) && Number(write.written) < 1)) {
          return { isError: true, summary: `no se pudo escribir ${path}`, observation: `Error: el runner no escribió ${path}.` };
        }
        const staged = await ctx.runner.exec(ctx.project, ['git', 'add', '--', path], { timeoutMs: 15_000 });
        if (staged.exitCode !== 0) {
          return { isError: true, summary: `git add exit ${staged.exitCode}`, observation: `El archivo se escribió, pero Git no pudo marcarlo resuelto:\n${summarise(staged.stderr || staged.stdout, 1200)}` };
        }
        const remaining = await ctx.runner.exec(
          ctx.project,
          ['git', 'diff', '--name-only', '--diff-filter=U', '-z'],
          { timeoutMs: 15_000 },
        );
        const remainingPaths = remaining.exitCode === 0
          ? String(remaining.stdout || '').split('\0').filter(Boolean)
          : [];
        return {
          isError: false,
          summary: `conflicto resuelto: ${path}`,
          observation: remainingPaths.length
            ? `OK: ${path} quedó resuelto y staged. Conflictos restantes: ${remainingPaths.join(', ')}.`
            : `OK: ${path} quedó resuelto y staged. No quedan conflictos Git sin resolver.`,
        };
      } catch (err) {
        return { isError: true, summary: `resolve_conflict falló: ${err.message}`, observation: `Error resolviendo ${path}: ${err.message}` };
      }
    },
  },

  web_search: {
    kind: 'web',
    description: 'Busca en la web información actual (docs, ejemplos). Devuelve títulos y fragmentos.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    commandFor: (args) => (args?.query ? `search: ${args.query}` : null),
    pathFor: () => null,
    async execute(args, ctx) {
      if (!args?.query) return { isError: true, summary: 'query requerido', observation: 'Error: query requerido.' };
      if (typeof ctx.webSearch !== 'function') {
        return { isError: true, summary: 'web_search no disponible', observation: 'web_search no está disponible en este entorno.' };
      }
      try {
        const results = await ctx.webSearch(args.query);
        const list = Array.isArray(results) ? results : results?.results || [];
        const text = list.slice(0, 5).map((r) => `- ${r.title || r.url}: ${summarise(r.snippet || r.content || '', 200)}`).join('\n');
        return { isError: false, summary: summarise(text), observation: text || 'Sin resultados.' };
      } catch (err) {
        return { isError: true, summary: `búsqueda falló: ${err.message}`, observation: `Error en la búsqueda: ${err.message}` };
      }
    },
  },

  web_fetch: {
    kind: 'web',
    description: 'Obtiene el contenido de una URL pública concreta con protección SSRF, DNS anti-rebinding, redirects revalidados y extracción de texto limitada. Usa web_search para descubrir URLs y web_fetch para leer una.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        maxChars: { type: 'number', description: 'Máximo de texto extraído (500-50000).' },
        raw: { type: 'boolean', description: 'Devuelve body textual sin extracción HTML.' },
        timeoutMs: { type: 'number', description: 'Timeout de red.' },
      },
      required: ['url'],
    },
    commandFor: (args) => (args?.url ? `fetch: ${args.url}` : null),
    pathFor: () => null,
    async execute(args, ctx) {
      // eslint-disable-next-line global-require
      return require('./web-fetch').executeCodexWebFetch(args, ctx);
    },
  },

  type_check: {
    kind: 'terminal',
    description: 'Instala dependencias declaradas con bun install y compila el proyecto con TypeScript (tsc --noEmit), devolviendo los errores REALES de tipos/imports. Úsalo SIEMPRE después de crear, editar o instalar dependencias, y corrige lo que salga antes de terminar.',
    parameters: { type: 'object', properties: { timeoutMs: { type: 'number' } }, required: [] },
    commandFor: () => 'bun install && node node_modules/typescript/bin/tsc --noEmit',
    pathFor: () => null,
    async execute(args, ctx) {
      try {
        const install = await ctx.runner.exec(ctx.project, ['bun', 'install'], { timeoutMs: args?.timeoutMs || 120000 });
        if (install.exitCode !== 0) {
          const diagnostics = summarise([install.stdout, install.stderr].filter(Boolean).join('\n'), 6000);
          return {
            isError: true,
            summary: `bun install falló (exit ${install.exitCode})`,
            observation: `No pude instalar las dependencias declaradas antes del type check:\n${diagnostics}\nCorrige package.json/bun.lock o usa install_dependencies con paquetes válidos.`,
          };
        }
        // eslint-disable-next-line global-require
        const { localCliCommand } = require('./local-cli');
        const out = await ctx.runner.exec(
          ctx.project,
          localCliCommand('tsc', '--noEmit', '--pretty', 'false'),
          { timeoutMs: args?.timeoutMs || 120000 },
        );
        if (out.exitCode === 0) {
          return { isError: false, summary: 'dependencias instaladas + type check limpio', observation: 'OK: dependencias instaladas y el proyecto compila sin errores de TypeScript.' };
        }
        const diagnostics = summarise([out.stdout, out.stderr].filter(Boolean).join('\n'), 6000);
        return {
          isError: true,
          summary: `errores de tipos (exit ${out.exitCode})`,
          observation: `El proyecto NO compila. Errores de TypeScript:\n${diagnostics}\nCorrige estos errores editando los archivos afectados.`,
        };
      } catch (err) {
        // A missing tsconfig / unavailable local CLI is informational, not a build failure.
        return { isError: false, summary: `type check no disponible: ${err.message}`, observation: `No pude ejecutar el type check (${err.message}). Continúa con cuidado.` };
      }
    },
  },

  dev_server_check: {
    kind: 'terminal',
    description: 'Arranca (o consulta) el dev server del workspace y devuelve su estado real: si está listo, y las últimas líneas de log con los errores en vivo (module not found, syntax error, overlay de Vite…). Úsalo para verificar que la app realmente corre y para leer errores de runtime.',
    parameters: { type: 'object', properties: { waitMs: { type: 'number', description: 'Tiempo máximo de espera a que esté listo (default 20000).' } }, required: [] },
    commandFor: () => 'dev server check',
    pathFor: () => null,
    async execute(args, ctx) {
      const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
      // Track whether WE started the server: if the user's preview was already
      // running for this project we must NOT stop it (that would kill the live
      // preview). If we started it only for the check, stop it at the end so we
      // don't leak a runner pool slot (mirrors agent-loop.verifyDevServer).
      let startedByUs = false;
      try {
        let status = await ctx.runner.devStatus(ctx.project);
        // Not running (or running another project) → (re)start it for this one.
        if (!status?.running || (status.project && status.project !== ctx.project)) {
          await ctx.runner.startDev(ctx.project);
          startedByUs = true;
        }
        const deadline = Date.now() + Math.min(Math.max(Number(args?.waitMs) || 20000, 2000), 60000);
        do {
          await sleep(1500);
          status = await ctx.runner.devStatus(ctx.project);
          if (status?.ready || status?.error) break;
        } while (Date.now() < deadline);

        // Capture the tail/status the agent needs BEFORE releasing the slot.
        const tail = Array.isArray(status?.tail) ? status.tail.join('\n') : '';
        const errLines = tail.split('\n').filter((l) => /error|failed|cannot|not found|exception/i.test(l)).join('\n');
        // We only started a throwaway server for the check → release it now that
        // we've read the status. A pre-existing server (the user's preview) is
        // left running.
        if (startedByUs && typeof ctx.runner.stopDev === 'function') {
          await ctx.runner.stopDev(ctx.project).catch(() => {});
        }
        if (status?.ready && !errLines) {
          return { isError: false, summary: 'dev server listo', observation: `OK: el dev server está corriendo y responde.\nÚltimos logs:\n${summarise(tail, 1500)}` };
        }
        if (status?.ready && errLines) {
          return { isError: false, summary: 'dev server listo con avisos', observation: `El dev server responde pero los logs muestran posibles problemas:\n${summarise(errLines, 2000)}\nLogs completos:\n${summarise(tail, 1500)}` };
        }
        return {
          isError: true,
          summary: `dev server no listo${status?.error ? `: ${status.error}` : ''}`,
          observation: `El dev server NO está listo${status?.error ? ` (error: ${status.error})` : ''}.\nLogs:\n${summarise(tail, 2500)}\nDiagnostica y corrige el problema (revisa imports, package.json y sintaxis).`,
        };
      } catch (err) {
        // On a failure after we started it, still release the slot we grabbed.
        if (startedByUs && typeof ctx.runner.stopDev === 'function') {
          await ctx.runner.stopDev(ctx.project).catch(() => {});
        }
        return { isError: true, summary: `runner error: ${err.message}`, observation: `No pude consultar el dev server: ${err.message}` };
      }
    },
  },

  run_subagent: {
    kind: 'agent',
    description: 'Delega una tarea en un subagente con contexto fresco: explorer (solo lectura y barato), planner, frontend_builder, backend_engineer, db_architect, qa_reviewer, debugger, enterprise_analyst o agentes custom de .sira/agents.json. model y effort permiten elegir capacidad por especialista. background:true inicia agentes read-only en paralelo y devuelve taskId; consulta subagent_status o detén con subagent_stop.',
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Nombre del subagente.' },
        task: { type: 'string', description: 'Tarea concreta y autocontenida para el subagente.' },
        context: { type: 'string', description: 'Contexto extra del proyecto que el subagente necesita.' },
        model: { type: 'string', description: 'Modelo opcional compatible con el proveedor activo.' },
        effort: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Esfuerzo de razonamiento del especialista.' },
        background: { type: 'boolean', description: 'Ejecutar en background. Por seguridad, solo agentes read-only salvo aislamiento explícito.' },
      },
      required: ['agent', 'task'],
    },
    commandFor: (args) => `subagent ${args?.agent || '?'}: ${String(args?.task || '').slice(0, 80)}`,
    pathFor: () => null,
    async execute(args, ctx) {
      // Lazy require to avoid a module cycle (agent-sdk requires build-tools).
      // eslint-disable-next-line global-require
      const sdk = require('./agent-sdk');
      try {
        const customAgents = await sdk.loadWorkspaceAgents({ runner: ctx.runner, project: ctx.project });
        const definition = sdk.getSubagent(String(args?.agent || '')) || customAgents[String(args?.agent || '')] || null;
        if (!definition) {
          return { isError: true, summary: 'subagente desconocido', observation: `Subagente desconocido: ${String(args?.agent || '')}.` };
        }
        const configuredModel = definition.readOnly && String(args?.agent || '') === 'explorer'
          ? ctx.projectSettings?.subagents?.explorerModel
          : ctx.projectSettings?.subagents?.defaultModel;
        const model = String(args?.model || configuredModel || definition.model || '').trim().slice(0, 160) || null;
        const effort = ['low', 'medium', 'high'].includes(String(args?.effort || '').toLowerCase())
          ? String(args.effort).toLowerCase()
          : (ctx.projectSettings?.subagents?.defaultEffort || ctx.effort || definition.effort || 'medium');
        const execute = ({ signal = ctx.signal } = {}) => sdk.runSubagent({
          name: String(args?.agent || ''),
          task: String(args?.task || ''),
          context: String(args?.context || ''),
          model,
          effort,
          deps: {
            runner: ctx.runner,
            project: ctx.project,
            userId: ctx.userId || (ctx.project && ctx.project.userId) || null,
            readPersonalMemory: ctx.readPersonalMemory,
            webSearch: ctx.webSearch,
            env: ctx.env,
            llmTurn: ctx.llmTurn,
            tier: ctx.tier || null,
            signal,
            onUsage: ctx.onUsage,
            emitAction: ctx.emitAction,
            customAgents,
            projectSettings: ctx.projectSettings,
            companySoul: ctx.companySoul,
            modelCapabilities: ctx.modelCapabilities,
            modelProvider: ctx.modelProvider,
          },
        });
        if (args?.background) {
          if (!definition.readOnly && String(ctx.env?.CODEX_PARALLEL_WRITE_SUBAGENTS || '') !== '1') {
            return {
              isError: true,
              summary: 'background rechazado para subagente escritor',
              observation: 'Error: background solo está habilitado para subagentes read-only. Usa explorer/planner/qa_reviewer o un sandbox con worktree aislado.',
            };
          }
          // eslint-disable-next-line global-require
          const manager = ctx.backgroundSubagentManager || require('./background-subagents').backgroundSubagentManager;
          const task = manager.start({
            runId: ctx.run?.id,
            project: ctx.project,
            agent: String(args.agent),
            execute,
            parentSignal: ctx.signal,
            onComplete: async (finished) => {
              if (typeof ctx.notifyBackgroundSubagent === 'function') await ctx.notifyBackgroundSubagent(finished);
            },
          });
          return {
            isError: false,
            summary: `subagente background iniciado: ${task.taskId}`,
            observation: `OK: ${args.agent} trabaja en background con taskId=${task.taskId}. Recibirás una notificación al terminar; usa subagent_status para consultar o recoger su informe.`,
          };
        }
        const outcome = await execute();
        const report = sdk.formatSubagentReport(outcome);
        return { isError: !outcome.ok, summary: `${outcome.agent}: ${outcome.ok ? 'completado' : 'falló'} (${outcome.toolCallsCount} herramientas)`, observation: report };
      } catch (err) {
        return { isError: true, summary: `subagente falló: ${err.message}`, observation: `Error ejecutando el subagente: ${err.message}` };
      }
    },
  },

  subagent_status: {
    kind: 'agent',
    description: 'Consulta el estado y recoge el informe de un subagente iniciado con run_subagent background:true.',
    parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
    commandFor: (args) => `subagent status: ${args?.taskId || '?'}`,
    pathFor: () => null,
    async execute(args, ctx) {
      try {
        // eslint-disable-next-line global-require
        const manager = ctx.backgroundSubagentManager || require('./background-subagents').backgroundSubagentManager;
        const task = manager.status({ taskId: args?.taskId, runId: ctx.run?.id, project: ctx.project });
        const report = task.outcome
          ? `[SUBAGENTE ${task.agent}] ${task.status}\n${task.outcome.result}`
          : `[SUBAGENTE ${task.agent}] ${task.status}${task.error ? `\nError: ${task.error}` : ''}`;
        return { isError: task.status === 'error', summary: `${task.agent}: ${task.status}`, observation: report };
      } catch (err) {
        return { isError: true, summary: `subagent_status falló: ${err.message}`, observation: `Error consultando subagente: ${err.message}` };
      }
    },
  },

  subagent_stop: {
    kind: 'agent',
    description: 'Cancela cooperativamente un subagente background del mismo run y proyecto.',
    parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
    commandFor: (args) => `subagent stop: ${args?.taskId || '?'}`,
    pathFor: () => null,
    async execute(args, ctx) {
      try {
        // eslint-disable-next-line global-require
        const manager = ctx.backgroundSubagentManager || require('./background-subagents').backgroundSubagentManager;
        const task = manager.stop({ taskId: args?.taskId, runId: ctx.run?.id, project: ctx.project });
        return { isError: false, summary: `${task.agent}: ${task.status}`, observation: `Cancelación solicitada para ${task.taskId}; estado=${task.status}.` };
      } catch (err) {
        return { isError: true, summary: `subagent_stop falló: ${err.message}`, observation: `Error cancelando subagente: ${err.message}` };
      }
    },
  },

  update_plan: {
    kind: 'terminal',
    description: 'Actualiza el estado del plan aprobado (como TodoWrite): marca cada tarea del plan como pending, in_progress o completed a medida que avanzas. Llama a esta herramienta para poner una tarea en in_progress ANTES de empezarla y en completed al terminarla, ANTES de pasar a la siguiente. Pasa la lista COMPLETA de tareas del plan (id + title + status) en cada llamada. No toca archivos: solo refleja tu progreso en el checklist de la UI.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Id de la tarea (el mismo del plan).' },
              title: { type: 'string', description: 'Título de la tarea.' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: 'Estado actual de la tarea.' },
            },
            required: ['id', 'status'],
          },
          description: 'Lista completa de tareas del plan con su estado actual.',
        },
      },
      required: ['tasks'],
    },
    commandFor: () => 'update plan',
    pathFor: () => null,
    async execute(args) {
      const tasks = normalisePlanTasks(args?.tasks);
      if (!tasks) {
        return { isError: true, summary: 'tasks inválido', observation: 'Error: `tasks` debe ser un array de { id, title?, status } donde status ∈ pending|in_progress|completed.' };
      }
      if (!tasks.length) {
        return { isError: true, summary: 'tasks vacío', observation: 'Error: `tasks` no puede estar vacío. Pasa la lista completa de tareas del plan con su estado.' };
      }
      const inProgress = tasks.filter((t) => t.status === 'in_progress').length;
      const completed = tasks.filter((t) => t.status === 'completed').length;
      // planTasks is the signal the build loop reads to emit a plan_updated event
      // instead of a generic action_end (the tool touches no filesystem).
      return {
        isError: false,
        planTasks: tasks,
        summary: `plan: ${completed}/${tasks.length} completadas${inProgress ? `, ${inProgress} en curso` : ''}`,
        observation: `OK: plan actualizado (${completed}/${tasks.length} completadas${inProgress ? `, ${inProgress} en curso` : ''}). Sigue con la siguiente tarea pendiente.`,
      };
    },
  },

  browser_check: {
    kind: 'web',
    description: 'Abre la app en un navegador headless y reporta lo que VE EL USUARIO: si #root renderizó contenido, excepciones no capturadas, console.error, requests fallidos y el overlay de error de Vite. Úsalo tras dev_server_check cuando quieras confirmar que la app FUNCIONA de verdad (una página en blanco por excepción de runtime no aparece en los logs del servidor).',
    parameters: { type: 'object', properties: { waitMs: { type: 'number', description: 'Espera máxima a que el dev server esté listo (default 20000).' } }, required: [] },
    commandFor: () => 'browser check',
    pathFor: () => null,
    async execute(args, ctx) {
      const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
      // eslint-disable-next-line global-require
      const bc = require('./browser-check');
      try {
        // Ensure the dev server is up for THIS project (same contract as
        // dev_server_check) before pointing the browser at it.
        let status = await ctx.runner.devStatus();
        if (!status?.running || (status.project && status.project !== ctx.project)) {
          await ctx.runner.startDev(ctx.project);
        }
        const deadline = Date.now() + Math.min(Math.max(Number(args?.waitMs) || 20000, 2000), 60000);
        while (Date.now() < deadline) {
          status = await ctx.runner.devStatus();
          if (status?.ready || status?.error) break;
          await sleep(1500);
        }
        if (!status?.ready) {
          return { isError: true, summary: 'dev server no listo para el navegador', observation: `El dev server no llegó a estar listo${status?.error ? ` (${status.error})` : ''} — usa dev_server_check para el detalle de logs.` };
        }
        const url = bc.devUrlFor(ctx.env || process.env, status.port || 5173);
        const supportsVision = ctx.modelCapabilities?.supportsImages === true;
        const result = await bc.checkApp({
          url,
          env: ctx.env || process.env,
          captureScreenshot: supportsVision,
        });
        const report = bc.formatObservation(result, url, {
          supportsVision,
          provider: ctx.modelProvider || 'anthropic',
        });
        if (result.unavailable) {
          return { isError: false, summary: 'navegador no disponible (informacional)', observation: report };
        }
        return { isError: !result.ok, summary: result.ok ? 'la app renderiza sin errores de runtime' : `runtime con problemas (${result.errors.length} errores${result.overlay ? ' + overlay' : ''}${result.rendered ? '' : ', sin render'})`, observation: report };
      } catch (err) {
        return { isError: false, summary: `browser_check no disponible: ${err.message}`, observation: `No pude verificar en navegador (${err.message}). Continúa con dev_server_check/type_check.` };
      }
    },
  },

  repo_map: {
    kind: 'file_read',
    description: 'Mapa RANKEADO del repositorio (estilo Aider): por archivo, sus símbolos exportados y cuántos archivos lo importan (←N), con los más centrales arriba. Úsalo al INICIO de un turno sobre un proyecto existente para orientarte sin leer todo; luego read_file solo lo que vayas a editar.',
    parameters: { type: 'object', properties: {}, required: [] },
    commandFor: () => 'repo_map',
    pathFor: () => null,
    async execute(_args, ctx) {
      // eslint-disable-next-line global-require
      const { buildRepoMap } = require('./repo-map');
      try {
        const map = await buildRepoMap({ runner: ctx.runner, project: ctx.project });
        if (!map) {
          return { isError: false, summary: 'workspace sin fuentes que mapear', observation: 'El workspace aún no tiene archivos fuente que mapear (o el runner no respondió). Usa list_files para el inventario plano.' };
        }
        return { isError: false, summary: 'mapa del repo generado', observation: map };
      } catch (err) {
        return { isError: false, summary: `repo_map no disponible: ${err.message}`, observation: `No pude generar el mapa (${err.message}). Usa list_files/grep_search para orientarte.` };
      }
    },
  },

  github_checks: {
    kind: 'web',
    description: 'Estado de CI/checks en GitHub para el repositorio de este proyecto, con la cuenta GitHub conectada del usuario. Úsalo DESPUÉS de publicar un PR (o cuando el usuario pregunte si el CI pasó) para leer cada check con su estado, conclusión y enlace; en los fallos de GitHub Actions incluye los pasos que fallaron. Por defecto mira la rama de este run (run/<id>); acepta `ref` (rama o SHA) o `pr` (número). No modifica nada.',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Rama o SHA a consultar. Por defecto la rama run/<id> de este run.' },
        pr: { type: 'number', description: 'Número de pull request; se consulta su HEAD y su estado de merge.' },
        repository: { type: 'string', description: 'owner/repo. Por defecto el repositorio del proyecto.' },
      },
      required: [],
    },
    commandFor: (args) => `github_checks ${args?.pr ? `#${args.pr}` : (args?.ref || 'run branch')}`,
    pathFor: () => null,
    async execute(args, ctx) {
      // eslint-disable-next-line global-require
      const checks = require('./github-checks');
      return checks.githubChecksTool(args || {}, ctx || {});
    },
  },

  use_skill: {
    kind: 'file_read',
    description: 'Carga un playbook (skill) con el estándar de calidad para un tipo de trabajo ANTES de construirlo: landing-profesional, crud-entidades, dashboard-kpis, auth-basica, formularios-validados, ecommerce-catalogo, portfolio-personal, app-empresarial, debug-runtime, más los .md del proyecto en .sira/skills/. Sin nombre (o con nombre desconocido) devuelve el catálogo completo. Úsalo al inicio de la tarea correspondiente y sigue el playbook.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'Nombre del skill (p.ej. landing-profesional). Omite para listar.' } }, required: [] },
    commandFor: (args) => `use_skill ${args?.name || '(listar)'}`,
    pathFor: (args) => (args?.name ? `.skills/${args.name}` : null),
    async execute(args, ctx) {
      // Lazy require keeps module-load order flexible (mirrors run_subagent).
      // eslint-disable-next-line global-require
      const skills = require('./skills');
      let workspaceSkills = [];
      try {
        workspaceSkills = await skills.loadWorkspaceSkills({ runner: ctx.runner, project: ctx.project });
      } catch { /* best-effort — builtins always available */ }
      // The user's Biblioteca (skills saved from chat) is reachable here too,
      // so a playbook learned in /agentes applies to codex builds.
      let userSkills = [];
      try {
        userSkills = skills.loadUserSkills({ userId: ctx.userId || null });
      } catch { /* best-effort */ }
      const name = String(args?.name || '').trim().toLowerCase();
      if (name) {
        const skill = skills.getSkill(name, workspaceSkills, userSkills);
        if (skill) {
          return { isError: false, summary: `skill ${skill.name} cargado`, observation: `${skill.body}\n\nAplica este playbook al trabajo actual.` };
        }
      }
      const catalog = skills.formatCatalog(workspaceSkills, userSkills);
      return {
        isError: false,
        summary: name ? `skill "${name}" no existe — catálogo devuelto` : 'catálogo de skills',
        observation: `${name ? `No hay un skill llamado "${name}". ` : ''}Skills disponibles:\n${catalog}\nLlama use_skill con el nombre exacto para cargar su playbook.`,
      };
    },
  },

  mcp_list_tools: {
    kind: 'agent',
    description: 'Descubre las herramientas de servidores MCP habilitados en .sira/mcp.json. Cada servidor se valida con la política MCP y falla de forma aislada. Devuelve nombres mcp__servidor__tool para usarlos con mcp_call.',
    parameters: { type: 'object', properties: {}, required: [] },
    commandFor: () => 'mcp list tools',
    pathFor: () => '.sira/mcp.json',
    async execute(args, ctx) {
      // eslint-disable-next-line global-require
      return require('./mcp-tools').executeMcpList(args, ctx);
    },
  },

  mcp_call: {
    kind: 'agent',
    description: 'Ejecuta una herramienta MCP namespaced descubierta previamente con mcp_list_tools. Los argumentos deben respetar el input schema mostrado en el catálogo.',
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'Nombre exacto mcp__servidor__tool.' },
        arguments: { type: 'object', additionalProperties: true },
      },
      required: ['tool'],
    },
    commandFor: (args) => `mcp call: ${args?.tool || '?'}`,
    pathFor: () => '.sira/mcp.json',
    async execute(args, ctx) {
      // eslint-disable-next-line global-require
      return require('./mcp-tools').executeMcpCall(args, ctx);
    },
  },

  inspect_database: {
    kind: 'database',
    description: 'Inspecciona el esquema de base de datos del proyecto (Prisma). Devuelve el provider, los modelos/tablas con sus campos y los enums, para rastrear y razonar sobre la base de datos antes de generar o modificar código que la use. No requiere conexión viva.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Ruta al schema (por defecto prisma/schema.prisma).' } }, required: [] },
    commandFor: (args) => `inspect db: ${args?.path || 'prisma/schema.prisma'}`,
    pathFor: (args) => args?.path || 'prisma/schema.prisma',
    async execute(args, ctx) {
      const path = args?.path || 'prisma/schema.prisma';
      let content;
      try {
        const out = await ctx.runner.readFile(ctx.project, path);
        content = out?.content ?? '';
      } catch (err) {
        // Missing schema is the common case (project has no DB yet) — return it
        // as informational, NOT an error, so the agent can decide to create one.
        return { isError: false, summary: `sin base de datos en ${path}`, observation: `No se encontró un esquema en ${path} (el proyecto aún no tiene base de datos, o el schema vive en otra ruta — pasa "path" para apuntar a ella). Detalle: ${err.message}` };
      }
      if (!content.trim()) {
        return { isError: false, summary: `${path} vacío`, observation: `El archivo ${path} está vacío — el proyecto aún no define una base de datos.` };
      }
      const schema = parsePrismaSchema(content);
      if (!schema.models.length && !schema.provider) {
        return { isError: false, summary: `${path} sin modelos`, observation: `${path} no parece un schema Prisma con modelos. Contenido (recortado):\n${summarise(content, 1200)}` };
      }
      const text = formatSchema(schema);
      return { isError: false, summary: summarise(text), models: schema.models.length, observation: summarise(text, 8000) };
    },
  },
};

/**
 * Run-worktree seam (CODEX_RUN_WORKTREES, default OFF): translate a
 * workspace-relative tool path into the run's isolated worktree
 * (`.sira-worktrees/wt-<runId>/<path>`) so N concurrent runs of one project
 * stop sharing a working tree. Today build tools hand `args.path` straight to
 * `ctx.runner.*(ctx.project, path)`, which the runner resolves against the
 * workspace root — this helper is the single choke point tool executes can
 * adopt to prefix those paths. Identity (the exact input path) whenever:
 *   - the flag is off (default) or ctx has no run id, or
 *   - the runner is already run-scoped (`runner.scope` — the worktree is
 *     resolved runner-side and prefixing again would double-map it), or
 *   - the path is absolute or contains `..` (left untouched for each tool's
 *     own validation to reject).
 */
function resolveToolPath(ctx, relPath) {
  if (relPath == null) return relPath;
  const path = String(relPath);
  if (!path) return path;
  if (ctx?.runner?.scope) return path;
  if (/^[/\\]/.test(path) || path.split(/[\\/]/).includes('..')) return path;
  // eslint-disable-next-line global-require
  const { resolveRunCwd } = require('./git-workflow');
  const runCwd = resolveRunCwd({ runId: ctx?.run?.id, env: ctx?.env || process.env });
  return runCwd ? `${runCwd}/${path}` : path;
}

/** Registry projection for prompted-tool-calling: [{ name, description, parameters }]. */
function toolRegistry(names = Object.keys(TOOLS)) {
  return names.filter((n) => TOOLS[n]).map((name) => ({ name, description: TOOLS[name].description, parameters: TOOLS[name].parameters }));
}

function getTool(name) {
  return TOOLS[name] || null;
}

module.exports = {
  TOOLS,
  toolRegistry,
  getTool,
  lineCount,
  summarise,
  parsePrismaSchema,
  formatSchema,
  normalisePlanTasks,
  normalisePackageSpecs,
  resolveToolPath,
  PLAN_TASK_STATUSES,
};
