const path = require('path');
const os = require('os');
const { runAdvancedDocumentPipeline } = require('../document-pipeline/advanced-document-pipeline');
const { renderPreview } = require('../doc-preview');
const { saveArtifact, EXTENSION_TO_MIME } = require('./task-tools');
const persistence = require('./agent-task-persistence');

function documentPrompt({ goal, finalText, policy }) {
  return [
    `Solicitud del usuario: ${goal || 'Crear documento profesional'}`,
    `Formato requerido: ${policy?.format || 'docx'}`,
    `Plantilla/paleta: ${policy?.template || 'business'}`,
    '',
    'Contenido base validado por el agente:',
    finalText || 'Genera un documento profesional con estructura ejecutiva, secciones claras, tablas cuando aporten valor y cierre accionable.',
  ].join('\n');
}

async function generateAutoDocument({
  task,
  goal,
  finalText,
  policy,
  signal,
  emit,
} = {}) {
  if (!policy || policy.mode === 'chat_only') return null;
  const owner = task?.userId;
  if (typeof owner !== 'string' || !owner || owner.trim() !== owner) {
    throw Object.assign(new Error('No se pudo confirmar la cuenta del documento.'), { code: 'missing_artifact_owner' });
  }
  const format = policy.format || 'docx';
  const template = policy.template || 'business';
  const complexity = policy.complexity || 'standard';

  emit?.({
    type: 'checkpoint',
    label: 'Generación automática de documento',
    status: 'running',
    payload: { format, template, mode: policy.mode },
  });

  // A completed answer (including a transcript) is the actual document
  // body. Keep it separate from the brief. Sending it through another
  // generation pass can omit facts, tables or the end of a recording.
  const body = typeof finalText === 'string' ? finalText.trim() : '';
  const useBody = ['docx', 'pdf', 'md', 'markdown', 'html'].includes(format)
    && !require('../document-followup-context').INTERNAL.isDocumentDeliveryBoilerplate(body);
  const result = await runAdvancedDocumentPipeline({
    prompt: useBody ? (goal || 'Documento') : documentPrompt({ goal, finalText, policy }),
    suppliedContent: useBody ? body : undefined,
    format,
    template,
    complexity,
    outputDir: path.join(os.tmpdir(), 'siragpt-agent-documents'),
    maxRepairAttempts: 2,
    storeByCaller: true,
    signal,
  });

  signal?.throwIfAborted?.();
  const mime = result.artifact?.mime || EXTENSION_TO_MIME[format] || 'application/octet-stream';
  const filename = result.artifact?.filename || `siragpt_document.${format}`;
  const artifact = saveArtifact({
    filename,
    base64: result.buffer.toString('base64'),
    mime,
    ownerUserId: owner,
    chatId: task.chatId,
    validation: result.validation,
  });

  let previewHtml = null;
  if (['docx', 'xlsx', 'csv'].includes(format)) {
    try {
      const preview = await renderPreview(format, result.buffer.toString('base64'));
      previewHtml = preview?.html || null;
    } catch (err) {
      emit?.({
        type: 'quality_gate',
        gate: 'preview',
        passed: false,
        summary: 'Vista previa no disponible.',
      });
    }
  }

  const gatePayload = {
    format,
    checks: result.validation?.checks || {},
    attempts: result.attempts?.length || 1,
    sizeBytes: artifact.sizeBytes,
  };
  emit?.({
    type: 'quality_gate',
    gate: 'artifact_validation',
    label: `Validación ${format.toUpperCase()}`,
    passed: Boolean(result.validation?.passed),
    score: result.validation?.overallScore ?? null,
    summary: result.plan?.draft ? 'Plantilla editable con datos pendientes de completar.'
      : result.validation?.passed
      ? 'Archivo comprobado antes de la entrega.'
      : 'Documento generado con advertencias de validación.',
    payload: gatePayload,
  });
  if ((result.attempts?.length || 0) > 1) {
    emit?.({
      type: 'repair_attempt',
      attempt: result.attempts.length - 1,
      status: result.validation?.passed ? 'resolved' : 'warning',
      message: 'La pipeline regeneró el documento tras una validación técnica.',
    });
  }
  emit?.({
    type: 'file_artifact',
    artifact: {
      id: artifact.id,
      filename: artifact.filename,
      format: artifact.format || format,
      mime: artifact.mime,
      sizeBytes: artifact.sizeBytes,
      downloadUrl: artifact.downloadUrl,
      previewHtml,
      ...(result.plan?.draft ? { draft: true } : {}),
      validation: result.validation,
    },
  });

  await persistence.persistGeneratedArtifact({
    artifact: { ...artifact, validation: result.validation },
    task,
    previewHtml,
    validation: result.validation,
  });

  return { artifact, previewHtml, validation: result.validation, result };
}

module.exports = {
  generateAutoDocument,
};
