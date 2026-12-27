'use strict';

// Shared by the browser and durable worker. Keep this module free of server
// imports. An explanation about editing is not permission to change a file.
const REVIEW = /^(?:(?:me )?(?:puedes|podrias)\s+)?(?:resum(?:e|ir)|analiz(?:a|ar)|revis(?:a|ar)|lee|leer|evalua|verifica|examina)\b/;
const REPORT = /\b(?:dime|indica(?:me)?|comenta(?:me)?|enumera|explica(?:me)?|identifica|senala(?:me)?|sugiere(?:me)?|detecta|riesgos?|recomendaciones?|sugerencias?|opinion|diagnostico|resumen|hallazgos?)\b/;
const EXPLANATION = /^(?:explica\b|describe\b|dime\s+(?:si|como|que)\b|no\s+(?:edites|reescribas|modifiques|cambies)\b)/;
const NO_CHANGE = /\b(?:sin (?:editar|modificar|cambiar|corregir|reescribir)|no (?:edites|modifiques|cambies|corrijas|reescribas|toques))\w*\b/;
const FULL_REVIEW = /\b(?:documento|archivo|informe|texto|libro|word|pdf|hoja|tabla|tesis|presentacion|excel|pptx?) (?:complet[oa]|enter[oa]|de principio a fin)[.!?]*$/;
// Mixed requests ("revisa el informe y corrige el título") still go to
// intent detection. Descriptive nouns like "mejoras" are not imperatives.
const CHANGE = /(?:[,;.]|\by\b|\be\b|\bluego\b|\bdespues\b)\s*(?:tambien\s+)?(?:cambia|edita|modifica|corrige|reemplaza|reescribe|elimina|agrega|anade|inserta|actualiza|mejora|arregla|completa|sustituye|borra|quita|traduce|haz|hazlo|hazme|aplica|exporta|crea|genera|guarda|convierte|devuelve|elabora|prepara|redacta|pasa|incorpora|adjunta|rellena|entrega|incluye|transforma|escribe|acepta|rechaza|resuelve|fusiona|resalta|marca|unifica|adapta)(?:r|me|le|lo|la|los|las|melo|mela)?\b/;

const CONTENT = /"[^"\r\n]*"|“[^“”\r\n]*”|«[^«»\r\n]*»|‘[^‘’\r\n]*’|'[^'\r\n]*'|`[^`\r\n]*`/gu;
const COMPARISON = /^(?:(?:me )?(?:puedes|podrias) )?(?:compara(?:r|me)?|contrasta(?:r|me)?)\b/;
const DOCUMENTS = /\b(?:archivos?|documentos?|informes?|version(?:es)?|copias?|original(?:es)?|word|docx|adjuntos?|textos?|ambos|ambas)\b/;
const TOPIC = /\b(?:contradiccion(?:es)?|inconsistencias?|discrepancias?|cambios?|diferencias?|comentarios?|errores?|mejoras?|correcciones|correccion)\b/;
const CONDITIONAL = /^(?:(?:dime|indicame|explicame) )?(?:que|donde|como|que (?:cambios?|modificaciones|mejoras|correcciones|comentarios?)|cuales (?:cambios|mejoras)) (?:cambiarias|modificarias|quitarias|corregirias|sugeririas|harias|mejorarias|anadirias|agregarias|pondrias|propondrias|recomendarias)\b/;
const FEEDBACK = /^(?:dame|dime|sugiere(?:me)?|indicame|enumera|identifica|explica(?:me)?) (?:tu |tus |las? |los? |que )?(?:comentarios?|observaciones|opinion|sugerencias?|recomendaciones?|cambios?|diferencias?|correcciones|mejoras?|contradicciones)\b/;
const OUTPUT = /\b(?:en|como|formato) (?:un |una )?(?:nuevo |nueva )?(?:docx?|word|pdf|excel|xlsx|pptx|powerpoint|archivo descargable)\b|\b(?:dame|quiero|necesito|devuelve(?:me)?|entrega(?:me)?) (?:el |la |un |una )?(?:nuev[oa] )?(?:copia|version|documento|archivo|word|docx|informe|pdf|excel|xlsx|pptx|powerpoint)\b/;
const WORD_REFERENCE = /\b(?:word|docx|documento|archivo|parrafo|copia|version)\b/;
const LATEST = /\b(?:(?:ultim[ao]|mas reciente|actual) (?:word|docx|documento|archivo|copia|version)|(?:word|docx|documento|archivo|copia|version) (?:actual|mas reciente|editad[ao]|corregid[ao]|modificad[ao]|actualizad[ao]))\b/;
const IDENTITY = /^no (?:cambies|cambiar|modifiques) nada[.!]*$/;
const KEEP_INTACT = /^no (?:cambies|cambiar|modifiques) nada(?:[;,.:]\s*| (?:y )?)/;
const CONFIRM = /^(?:(?:solo|solamente|unicamente) )?confirma(?:me)? (?:que|si) /;

function reviewCommand(text) {
  // Quoted passages can themselves contain imperatives, filenames or examples.
  return String(text || '').replace(CONTENT, value => /\.docx?.$/i.test(value) ? ' docx ' : ' contenido ')
    .toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^[¿¡]\s*/, '').replace(/^(?:por favor\s*[, :]?\s*)+/, '');
}

// Match the entire request. Without an explicit no-change instruction, the
// pronoun must refer back to something, e.g. "si lo lees" or "si puedes leerlo".
function confirmsReading(command) {
  const request = command.replace(KEEP_INTACT, '');
  const predicate = request.replace(CONFIRM, '');
  if (predicate === request) return false;
  if (/^(?:(?:lo|la) (?:lees|puedes leer)|puedes leer(?:lo|la))[.!?]*$/.test(predicate)) return true;
  return request !== command && /^(?:lees|puedes leer)[.!?]*$/.test(predicate);
}

function isReadingConfirmation(text) {
  return confirmsReading(reviewCommand(text));
}

function feedbackQuestion(command) {
  return CONDITIONAL.test(command) || /^(?:que|cuales) (?:comentarios|cambios|diferencias|correcciones|mejoras|contradicciones)\b/.test(command);
}

// A request for advice ("qué cambiarías y por qué") cannot be answered
// by searching the document for those words as though they were a fact.
function asksForDocumentAdvice(text) {
  const command = reviewCommand(text);
  return feedbackQuestion(command) && asksForFeedback(command);
}

function asksForFeedback(command) {
  if (CHANGE.test(command) || OUTPUT.test(command)) return false;
  if (confirmsReading(command)) return true;
  if (feedbackQuestion(command)) return true;
  if (COMPARISON.test(command) && DOCUMENTS.test(command)) return true;
  if (REVIEW.test(command) && WORD_REFERENCE.test(command) && (LATEST.test(command) || /\boriginal\b/.test(command))) return true;
  if (REVIEW.test(command) && (TOPIC.test(command) || NO_CHANGE.test(command) || REPORT.test(command) || FULL_REVIEW.test(command))) return true;
  if (FEEDBACK.test(command) && (NO_CHANGE.test(command) || /\b(?:sobre|acerca de|del?|en el chat)\b/.test(command))) return true;
  if (/^(?:(?:me )?(?:puedes|podrias) )?comenta(?:r)?\b/.test(command) &&
      (NO_CHANGE.test(command) || /\ben el chat\b/.test(command))) return true;
  return EXPLANATION.test(command) && !IDENTITY.test(command);
}

// A bare identity command retains its legacy behavior. Confirming readability
// in chat needs neither an editor nor a new document.
function isReviewOnlyRequest(text) {
  return asksForFeedback(reviewCommand(text));
}

function isReadOnlyDocumentReview(text) {
  const command = reviewCommand(text);
  return IDENTITY.test(command) || asksForFeedback(command);
}

// The client can defer a historical lookup. Only the server can choose
// a version, authorize it and read it. Explicit new attachments come first.
function wordReviewScope(text) {
  const command = reviewCommand(text);
  if (!asksForFeedback(command) || /\b(?:excel|xlsx|csv|pdf|presentacion|pptx?|powerpoint|spss|sav|imagen|web|internet|codigo)\b/.test(command)) return null;
  if (/\b(?:generaste|creaste|generado|generada)\b/.test(command)) return null;
  // Do not silently map a named file or a specific older revision to "latest".
  if (/\S\.docx\b/i.test(text) || /\b(?:version|copia)\s+(?:anterior|previa|[0-9]+)\b/.test(command)) return 'versions';
  if (/\boriginal\b/.test(command) && WORD_REFERENCE.test(command)) {
    if (!LATEST.test(command)) return 'original';
    return COMPARISON.test(command) || /\b(?:entre|diferencias|contradicciones)\b/.test(command) ? 'compare' : 'ambiguous';
  }
  if (LATEST.test(command) && WORD_REFERENCE.test(command)) return 'latest';
  if (COMPARISON.test(command)) return /\b(?:versiones|word|docx)\b/.test(command) ? 'versions' : null;
  if (/\b(?:word|docx)\b/.test(command)) return 'word';
  if (WORD_REFERENCE.test(command) || confirmsReading(command) ||
      /^(?:analiza (?:las )?contradicciones|que cambiarias)[.!?]*$/.test(command)) return 'implicit';
  return null;
}

module.exports = { isReadOnlyDocumentReview, isReviewOnlyRequest, isReadingConfirmation, asksForDocumentAdvice, wordReviewScope };
