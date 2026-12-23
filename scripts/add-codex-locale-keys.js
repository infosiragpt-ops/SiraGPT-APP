#!/usr/bin/env node
/**
 * scripts/add-codex-locale-keys.js
 *
 * Adds the `codex` i18n namespace (Codex Agent V2 UI: timeline, cards,
 * composer, tabs, preview, files, errors, panel) to every
 * messages/<locale>.json. Spanish is the SOURCE; English is the base
 * fallback; the major locales get hand translations and every other locale
 * gets the English strings (next-intl deep-merges to en, so shipping en text
 * instead of holes keeps the drift checker green).
 *
 * Idempotent: re-running overwrites ONLY the `codex` namespace, preserving any
 * other keys (and manual edits to other namespaces) in each file.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const MESSAGES_DIR = path.resolve(__dirname, "..", "messages");

// Source of truth = Spanish. English mirrors it as the fallback base.
const ES = {
  "timeline": {
    "actions": "{count, plural, one {# acción} other {# acciones}}",
    "scrollToLatest": "Ir a lo último",
    "running": "En curso",
    "done": "Listo",
    "error": "Error",
    "reasoning": "Razonando",
    "durationSeconds": "({seconds} s)",
    "unknownTool": "herramienta desconocida: {name}"
  },
  "plan": {
    "title": "Plan propuesto",
    "waiting": "esperando aprobación",
    "approved": "aprobado",
    "approve": "Aprobar y construir",
    "adjust": "Ajustar",
    "pages": "Páginas",
    "components": "Componentes",
    "tasks": "Tareas"
  },
  "checkpoint": {
    "rollback": "Rollback here",
    "changes": "Changes",
    "viewPreview": "View preview",
    "confirmTitle": "¿Hacer rollback a este checkpoint?",
    "confirmBody": "Se descartarán todos los cambios posteriores a este commit en el workspace. Esta acción no se puede deshacer.",
    "confirm": "Hacer rollback",
    "cancel": "Cancelar",
    "diffTitle": "Cambios · +{additions} −{deletions} · {files} archivos",
    "truncated": "Diff truncado (muy largo).",
    "rolledBack": "Rollback al checkpoint {sha}",
    "rollbackFailed": "El rollback falló",
    "export": "Copiar a mi disco",
    "exported": "{count} archivos copiados a {path}",
    "exportedHint": "En tu disco:",
    "exportFailed": "No se pudo copiar a disco"
  },
  "summary": {
    "workedFor": "Trabajó {duration}",
    "timeWorked": "Tiempo",
    "workDone": "Trabajo",
    "itemsRead": "Leído",
    "codeChanged": "Código",
    "agentUsage": "Uso del agente",
    "estimated": "estimado",
    "actions": "{count, plural, one {# acción} other {# acciones}}",
    "lines": "{count, plural, one {# línea} other {# líneas}}",
    "usageDetail": "Detalle de uso",
    "model": "Modelo",
    "inputTokens": "Tokens de entrada",
    "outputTokens": "Tokens de salida",
    "inputCost": "Costo de entrada",
    "outputCost": "Costo de salida",
    "totalCost": "Costo total",
    "thisRun": "Esta ejecución",
    "sessionUsage": "Sesión",
    "sessionRuns": "{count, plural, one {# ejecución} other {# ejecuciones}}"
  },
  "actionRequired": {
    "title": "Acción requerida de su parte",
    "copy": "Copiar",
    "copied": "¡Copiado!",
    "blockedCapabilities": "Capacidades bloqueadas:",
    "remediate": "Remediar"
  },
  "composer": {
    "filesPlan": "Solo se preparará un plan. Escribe qué necesitas para pedir una construcción.",
    "filesTooLong": "La selección supera el límite de {limit, number} caracteres. Adjunta archivos de texto más pequeños.",
    "planTooLong": "Reduce el pedido y sus adjuntos en al menos {count, number} caracteres para que quepan las instrucciones del proyecto.",
    "removeFile": "Quitar {name}",
    "deliveryUnknown": "Envío sin confirmar. Revisa el proyecto antes de repetir el pedido.",
    "earlierDraft": "El pedido anterior no pudo iniciarse. Se conserva en esta pestaña.",
    "otherDraft": "Tienes otro borrador en este proyecto.",
    "swapDrafts": "Intercambiar borradores",
    "draftCount": "Hay {count} borradores pendientes.",
    "nextDraft": "Siguiente borrador",
    "restoreDraft": "Recuperar borrador",
    "discardDraft": "Descartar el anterior",
    "reading": "Leyendo adjuntos…",
    "placeholder": "Describe lo que quieres construir o cambiar…",
    "placeholderApps": "Describe tu aplicación, quién la usará y qué necesita hacer…",
    "plan": "Plan",
    "planTooltip": "Genera solo el plan. Espera tu aprobación para empezar a construir.",
    "send": "Enviar",
    "stop": "Detener",
    "dictate": "Dictar",
    "stopDictation": "Detener dictado",
    "attach": "Adjuntar archivo",
    "tierEco": "Eco",
    "tierStandard": "Estándar",
    "tierPower": "Power",
    "tierEcoDesc": "Para tareas rápidas y sencillas",
    "tierStandardDesc": "Equilibrio calidad/costo",
    "tierPowerDesc": "Máxima capacidad",
    "free": "gratis"
  },
  "tabs": {
    "preview": "Preview",
    "agent": "Agent",
    "web": "Web",
    "connections": "Conexiones",
    "checklist": "Checklist",
    "files": "Archivos"
  },
  "preview": {
    "start": "▶ Iniciar / Recargar",
    "hint": "Levanta el dev server de este proyecto y carga la vista previa."
  },
  "files": {
    "title": "Código",
    "refresh": "Actualizar",
    "loading": "Cargando…",
    "empty": "Aún no hay archivos en el workspace.",
    "none": "Selecciona un archivo para ver su contenido."
  },
  "permission": {
    "title": "Aprobación de herramienta",
    "execute": "Ejecutar {name}",
    "allowed": "Aprobada una vez",
    "denied": "Denegada",
    "deny": "Denegar",
    "allow": "Permitir una vez",
    "review": "Solicitar autorización de nuevo",
    "unconfirmed": "No se pudo confirmar la decisión anterior. La herramienta sigue en pausa.",
    "conflict": "Hay decisiones incompatibles. El permiso no es válido.",
    "error": "No se pudo confirmar el permiso. Consulta el estado de la tarea."
  },
  "errors": {
    "recoverRun": "No se confirmó el envío. Revisa la ejecución del proyecto antes de volver a intentarlo.",
    "createProject": "No se pudo crear el proyecto",
    "startRun": "No se pudo iniciar la corrida",
    "approvePlan": "No se pudo aprobar el plan",
    "stopRun": "No se pudo detener la corrida",
    "loadDiff": "No se pudo cargar el diff",
    "openPreview": "No se pudo abrir el preview",
    "readFile": "No se pudo leer {name}"
  },
  "panel": {
    "newProject": "Nuevo",
    "selectProject": "Selecciona un proyecto…",
    "loading": "Cargando…",
    "emptyDescribe": "Describe qué quieres construir para proponer un plan.",
    "emptySelect": "Crea o selecciona un proyecto para empezar.",
    "filesHint": "El árbol de archivos del workspace se abre desde el editor de /code.",
    "webUnavailable": "El preview aún no está disponible. Ábrelo desde un checkpoint.",
    "openInTab": "Abrir en pestaña nueva",
    "checklistEmpty": "Aún no hay un plan aprobado con tareas.",
    "defaultProjectName": "Proyecto {n}",
    "defaultAppName": "Nueva app {n}",
    "appsTitle": "APPS",
    "newApp": "Nueva app",
    "disabledTitle": "APPS aún no está activo",
    "disabledBody": "El motor Codex V2 está apagado en este entorno. Activa CODEX_AGENT_V2 para construir apps con chat, runs y preview real.",
    "forbiddenTitle": "Acceso restringido",
    "forbiddenBody": "Tu cuenta no está autorizada para ejecutar APPS en producción. Pide acceso de admin o agrega tu usuario al allowlist.",
    "agentComputer": {
      "title": "Computadora del agente",
      "status": {
        "live": "En vivo",
        "starting": "Pensando…",
        "error": "Error",
        "idle": "En espera"
      },
      "dock": {
        "browser": "Navegador",
        "files": "Archivos",
        "terminal": "Terminal",
        "desktop": "Escritorio",
        "openLabel": "Abrir {app}",
        "focusedBrowser": "Chrome enfocado en la computadora del agente",
        "focusedOther": "{app} enfocado",
        "unavailable": "La computadora del agente no está disponible aquí"
      },
      "routines": {
        "toggle": "Rutinas",
        "active": "activa",
        "mejoraConstanteName": "Mejora constante chat y code",
        "mejoraConstanteSchedule": "cada 3 h",
        "mejoraConstanteNext": "en curso",
        "avisarTiendasName": "Avisar tiendas iPhone/Android",
        "avisarTiendasSchedule": "9:32 / 15:32 días laborables",
        "avisarTiendasNext": "programada"
      },
      "loginHandoff": {
        "title": "Inicia sesión en el equipo",
        "instruction": "Inicia sesión en este sitio",
        "neverSees": "SiraGPT no ve tu contraseña",
        "ready": "Listo",
        "captchaTitle": "Completa el captcha en el equipo",
        "captchaInstruction": "Hay un captcha. Tómalo tú.",
        "otpTitle": "Completa la verificación en el equipo",
        "otpInstruction": "Ingresa el código 2FA en esta computadora",
        "paymentTitle": "Completa el pago en el equipo",
        "paymentInstruction": "Paga en esta computadora. SiraGPT no ve tus datos."
      }
    }
  }
};

const EN = {
  "timeline": {
    "actions": "{count, plural, one {# action} other {# actions}}",
    "scrollToLatest": "Scroll to latest",
    "running": "Running",
    "done": "Done",
    "error": "Error",
    "reasoning": "Reasoning",
    "durationSeconds": "({seconds}s)",
    "unknownTool": "unknown tool: {name}"
  },
  "plan": {
    "title": "Proposed plan",
    "waiting": "waiting for approval",
    "approved": "approved",
    "approve": "Approve and build",
    "adjust": "Adjust",
    "pages": "Pages",
    "components": "Components",
    "tasks": "Tasks"
  },
  "checkpoint": {
    "rollback": "Rollback here",
    "changes": "Changes",
    "viewPreview": "View preview",
    "confirmTitle": "Roll back to this checkpoint?",
    "confirmBody": "All changes made after this commit will be discarded from the workspace. This cannot be undone.",
    "confirm": "Roll back",
    "cancel": "Cancel",
    "diffTitle": "Changes · +{additions} −{deletions} · {files} files",
    "truncated": "Diff truncated (too long).",
    "rolledBack": "Rolled back to checkpoint {sha}",
    "rollbackFailed": "Rollback failed",
    "export": "Copy to my disk",
    "exported": "{count} files copied to {path}",
    "exportedHint": "On your disk:",
    "exportFailed": "Could not copy to disk"
  },
  "summary": {
    "workedFor": "Worked for {duration}",
    "timeWorked": "Time worked",
    "workDone": "Work done",
    "itemsRead": "Items read",
    "codeChanged": "Code changed",
    "agentUsage": "Agent Usage",
    "estimated": "estimated",
    "actions": "{count, plural, one {# action} other {# actions}}",
    "lines": "{count, plural, one {# line} other {# lines}}",
    "usageDetail": "Usage detail",
    "model": "Model",
    "inputTokens": "Input tokens",
    "outputTokens": "Output tokens",
    "inputCost": "Input cost",
    "outputCost": "Output cost",
    "totalCost": "Total cost",
    "thisRun": "This run",
    "sessionUsage": "Session",
    "sessionRuns": "{count, plural, one {# run} other {# runs}}"
  },
  "actionRequired": {
    "title": "Action required from you",
    "copy": "Copy",
    "copied": "Copied!",
    "blockedCapabilities": "Blocked capabilities:",
    "remediate": "Fix it"
  },
  "composer": {
    "filesPlan": "Files alone create a plan for review. Describe what you want to build to request a build.",
    "filesTooLong": "The selection exceeds the {limit, number} character limit. Attach smaller text files.",
    "planTooLong": "Shorten the request and its attachments by at least {count, number} characters to leave room for project instructions.",
    "removeFile": "Remove {name}",
    "deliveryUnknown": "Delivery unconfirmed. Check the project before repeating the request.",
    "earlierDraft": "The previous request could not start. Your draft is still in this tab.",
    "otherDraft": "You have another draft for this project.",
    "swapDrafts": "Swap drafts",
    "draftCount": "You have {count} pending drafts.",
    "nextDraft": "Next draft",
    "restoreDraft": "Restore draft",
    "discardDraft": "Discard previous draft",
    "reading": "Reading attachments…",
    "placeholder": "Describe what you want to build or change…",
    "placeholderApps": "Describe your app, who will use it and what they need to do…",
    "plan": "Plan",
    "planTooltip": "Create a plan only. Wait for your approval before building.",
    "send": "Send",
    "stop": "Stop",
    "dictate": "Dictate",
    "stopDictation": "Stop dictation",
    "attach": "Attach file",
    "tierEco": "Eco",
    "tierStandard": "Standard",
    "tierPower": "Power",
    "tierEcoDesc": "For quick, simple tasks",
    "tierStandardDesc": "Quality/cost balance",
    "tierPowerDesc": "Maximum capability",
    "free": "free"
  },
  "tabs": {
    "preview": "Preview",
    "agent": "Agent",
    "web": "Web",
    "connections": "Connections",
    "checklist": "Checklist",
    "files": "Files"
  },
  "preview": {
    "start": "▶ Start / Reload",
    "hint": "Boots this project's dev server and loads the preview."
  },
  "files": {
    "title": "Code",
    "refresh": "Refresh",
    "loading": "Loading…",
    "empty": "No files in the workspace yet.",
    "none": "Select a file to view its content."
  },
  "permission": {
    "title": "Tool approval",
    "execute": "Run {name}",
    "allowed": "Allowed once",
    "denied": "Denied",
    "deny": "Deny",
    "allow": "Allow once",
    "review": "Request approval again",
    "unconfirmed": "Could not confirm the previous decision. The tool is still paused.",
    "conflict": "There are conflicting decisions. The permission is invalid.",
    "error": "Could not confirm permission. Check the task status."
  },
  "errors": {
    "recoverRun": "We could not confirm the request. Check the project run before trying again.",
    "createProject": "Could not create the project",
    "startRun": "Could not start the run",
    "approvePlan": "Could not approve the plan",
    "stopRun": "Could not stop the run",
    "loadDiff": "Could not load the diff",
    "openPreview": "Could not open the preview",
    "readFile": "Could not read {name}"
  },
  "panel": {
    "newProject": "New",
    "selectProject": "Select a project…",
    "loading": "Loading…",
    "emptyDescribe": "Describe what you want to build to propose a plan.",
    "emptySelect": "Create or select a project to start.",
    "filesHint": "The workspace file tree opens from the /code editor.",
    "webUnavailable": "The preview is not available yet. Start it from a checkpoint or the Run button.",
    "openInTab": "Open in new tab",
    "checklistEmpty": "No approved plan with tasks yet.",
    "defaultProjectName": "Project {n}",
    "defaultAppName": "New app {n}",
    "appsTitle": "APPS",
    "newApp": "New app",
    "disabledTitle": "APPS is not active yet",
    "disabledBody": "The Codex V2 engine is off in this environment. Enable CODEX_AGENT_V2 to build apps with chat, runs, and real preview.",
    "forbiddenTitle": "Restricted access",
    "forbiddenBody": "Your account is not authorized to run APPS in production. Ask for admin access or add your user to the allowlist.",
    "agentComputer": {
      "title": "Agent computer",
      "status": {
        "live": "Live",
        "starting": "Thinking…",
        "error": "Error",
        "idle": "Waiting"
      },
      "dock": {
        "browser": "Browser",
        "files": "Files",
        "terminal": "Terminal",
        "desktop": "Desktop",
        "openLabel": "Open {app}",
        "focusedBrowser": "Chrome focused on the agent's computer",
        "focusedOther": "{app} focused",
        "unavailable": "The agent's computer is not available here"
      },
      "routines": {
        "toggle": "Routines",
        "active": "active",
        "mejoraConstanteName": "Continuous chat and code improvement",
        "mejoraConstanteSchedule": "every 3 h",
        "mejoraConstanteNext": "in progress",
        "avisarTiendasName": "Notify iPhone and Android stores",
        "avisarTiendasSchedule": "9:32 / 3:32 PM weekdays",
        "avisarTiendasNext": "scheduled"
      },
      "loginHandoff": {
        "title": "Sign in on the computer",
        "instruction": "Sign in to this site",
        "neverSees": "SiraGPT cannot see your password",
        "ready": "Done",
        "captchaTitle": "Complete the captcha on the computer",
        "captchaInstruction": "There is a captcha. Take it yourself.",
        "otpTitle": "Complete verification on the computer",
        "otpInstruction": "Enter the 2FA code on this computer",
        "paymentTitle": "Complete payment on the computer",
        "paymentInstruction": "Pay on this computer. SiraGPT cannot see your details."
      }
    }
  }
};

// Hand translations for the major locales (the rest fall back to EN).
const TRANSLATIONS = {
  es: ES,
  en: EN,
  pt: {
    ...EN,
    composer: { ...EN.composer,
      filesPlan: "Somente anexos geram um plano para revisão. Descreva o que você quer construir para iniciar o desenvolvimento.",
      filesTooLong: "A seleção excede o limite de {limit, number} caracteres. Anexe arquivos de texto menores.",
      planTooLong: "Reduza o pedido e os anexos em pelo menos {count, number} caracteres para incluir as instruções do projeto.",
      removeFile: "Remover {name}",
      deliveryUnknown: "Envio não confirmado. Confira o projeto antes de repetir o pedido.",
      earlierDraft: "Não foi possível iniciar o pedido anterior. O rascunho continua nesta aba.",
      otherDraft: "Você tem outro rascunho neste projeto.",
      swapDrafts: "Trocar rascunhos",
      draftCount: "Você tem {count} rascunhos pendentes.",
      nextDraft: "Próximo rascunho",
      restoreDraft: "Recuperar rascunho",
      discardDraft: "Descartar o anterior",
      reading: "Lendo anexos…",
      placeholder: "Descreva o que deseja criar ou mudar…",
      placeholderApps: "Descreva seu aplicativo, quem vai usá-lo e quais tarefas precisa realizar…",
      plan: "Plano", planTooltip: "Gera apenas o plano e aguarda sua aprovação para começar a desenvolver.",
      tierEcoDesc: "Para tarefas rápidas e simples", send: "Enviar", stop: "Parar" },
    plan: { ...EN.plan, approve: "Aprovar e construir", adjust: "Ajustar" },
  },
  fr: {
    ...EN,
    plan: { ...EN.plan, approve: "Approuver et construire", adjust: "Ajuster" },
    composer: { ...EN.composer,
      filesPlan: "Les fichiers seuls produisent un plan à vérifier. Décrivez votre projet pour en demander la réalisation.",
      filesTooLong: "La sélection dépasse la limite de {limit, number} caractères. Joignez des fichiers texte plus petits.",
      planTooLong: "Raccourcissez la demande et les pièces jointes d’au moins {count, number} caractères pour faire de la place aux consignes du projet.",
      removeFile: "Retirer {name}",
      deliveryUnknown: "Envoi non confirmé. Vérifiez le projet avant de renouveler la demande.",
      earlierDraft: "La demande précédente n’a pas pu démarrer. Le brouillon reste dans cet onglet.",
      otherDraft: "Vous avez un autre brouillon dans ce projet.",
      swapDrafts: "Échanger les brouillons",
      draftCount: "Vous avez {count} brouillons en attente.",
      nextDraft: "Brouillon suivant",
      restoreDraft: "Récupérer le brouillon",
      discardDraft: "Supprimer le précédent",
      reading: "Lecture des pièces jointes…",
      placeholder: "Décrivez ce que vous souhaitez créer ou modifier…",
      placeholderApps: "Décrivez votre application, son public et ses fonctionnalités…",
      planTooltip: "Crée uniquement le plan et attend votre accord pour commencer le développement.",
      tierEcoDesc: "Pour les tâches courtes et simples", send: "Envoyer", stop: "Arrêter" },
  },
};

function main() {
  const files = fs.readdirSync(MESSAGES_DIR).filter((f) => f.endsWith(".json")).sort();
  let updated = 0;
  for (const file of files) {
    const locale = file.replace(/.json$/, "");
    const filePath = path.join(MESSAGES_DIR, file);
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    data.codex = TRANSLATIONS[locale] || EN;
    fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}
`, "utf8");
    updated += 1;
  }
  console.log(`[add-codex-locale-keys] codex namespace written to ${updated} locale files`);
}

if (require.main === module) main();

module.exports = { ES, EN, TRANSLATIONS };
