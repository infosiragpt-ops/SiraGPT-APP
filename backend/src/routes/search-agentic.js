/**
 * search-agentic — SSE endpoint that streams the agentic batched
 * academic search.
 *
 * With `background: true` and a chat, the search is a task of that chat instead:
 * 202 with its receipt, and it goes on with the page closed (chat-task.js).
 *
 *   POST /api/search/agentic
 *     body: {
 *       query:     string,                    // required, ≥ 2 chars
 *       chatId?:   string,                    // optional, will persist final markdown
 *       target?:   number,                    // total sources to collect, [10..1000], default 500
 *       batchSize?: number,                   // sources per batch, [5..50], default 10
 *       topK?:     number,                    // best-of selection size, [1..100], default 25
 *       providers?: string[],                 // subset of the registered worldwide scientific indexes
 *       language?: string                     // ISO 639-1 (filters Crossref/SciELO)
 *     }
 *
 * Wire format: SSE frames `data: <json>\n\n` of the events emitted
 * by services/searchBrain/agenticBatch.js. The frontend renders a
 * progress UI from `batch` events and prints `summary` markdown when
 * the run finishes.
 *
 * Auth: same JWT middleware the rest of the chat surface uses
 * (authenticateToken). check an owned, active chat before search and at commit.
 */

const express = require("express");
const { body, validationResult } = require("express-validator");
const { authenticateToken } = require("../middleware/auth");
const { runAgenticBatch, DEFAULT_PROVIDERS } = require("../services/searchBrain/agenticBatch");
const { REGISTRY } = require("../services/searchBrain/providers");
const { DISCIPLINE_IDS } = require("../services/research/research-discipline-router");

const prisma = (() => {
  try { return require("../config/database"); } catch { return null; }
})();
const { streamResearch } = require("../services/searchBrain/chat-stream");
const { searchInCloud } = require("../services/searchBrain/chat-task");

const router = express.Router();
const VALID_PROVIDERS = new Set(Object.keys(REGISTRY));

function pickProviders(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = [...new Set(raw.filter(p => typeof p === "string" && VALID_PROVIDERS.has(p)))];
  return out.length > 0 ? out : undefined;
}

function hasUsableEnvKey(...names) {
  return names.some((name) => {
    const value = process.env[name];
    return typeof value === "string" && value.trim() && !/^https?:\/\//i.test(value.trim());
  });
}

router.post(
  "/agentic",
  [
    body("query").isString().trim().isLength({ min: 2, max: 500 }).withMessage("query must be 2-500 chars"),
    body("chatId").optional().isString().trim().isLength({ min: 1, max: 200 }),
    body("idempotencyKey").optional().isString().matches(/^[A-Za-z0-9:._-]{1,200}$/),
    body("target").optional().isInt({ min: 10, max: 1000 }),
    body("batchSize").optional().isInt({ min: 5, max: 50 }),
    body("topK").optional().isInt({ min: 1, max: 100 }),
    body("providers").optional().isArray({ max: 32 }).bail().custom(values => values.every(p => VALID_PROVIDERS.has(p))),
    body("language").optional().isString().isLength({ min: 2, max: 8 }),
    body("discipline").optional().isIn(DISCIPLINE_IDS),
    body("mailto").optional().isString(),
    body("resolveDois").optional().isBoolean().toBoolean(),
    body("background").optional().isBoolean(),
    // Of a search in the chat, read with what was said before it.
    body("topic").optional().isString().trim().isLength({ min: 2, max: 500 }),
    body("others").optional().isBoolean({ strict: true }),
    // The question of a search that is made again, already in the chat.
    body("userMessageId").optional().isString().trim().isLength({ max: 200 }),
  ],
  authenticateToken,
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: "invalid_query" });

    const body = req.body;
    const answer = body.background === true && body.chatId ? searchInCloud : streamResearch;
    return answer(req, res, { prisma, runAgenticBatch, options: {
      query: body.query,
      target: body.target,
      batchSize: body.batchSize,
      topK: body.topK,
      providers: pickProviders(body.providers),
      language: body.language,
      discipline: body.discipline,
      resolveDois: body.resolveDois,
    } });
  }
);

router.get("/agentic/providers", (_req, res) => {
  res.json({
    providers: DEFAULT_PROVIDERS,
    descriptions: {
      wos:       "Web of Science (Clarivate Expanded API; requiere WOS_API_KEY y entitlement institucional)",
      scopus:    "Scopus (Elsevier Search API; requiere SCOPUS_API_KEY y entitlement institucional/comercial)",
      openalex:  "OpenAlex (240 M obras académicas, CC0)",
      scielo:    "SciELO (red Open Access de Latinoamérica/España/Portugal vía Crossref miembro 530)",
      semantic:  "Semantic Scholar (alta cobertura en STEM)",
      crossref:  "Crossref (registro autoritativo de DOIs)",
      pubmed:    "PubMed (biomédico, NCBI E-utilities)",
      europepmc: "Europe PMC (biomedicina y ciencias de la vida, texto completo cuando está disponible)",
      doaj:      "DOAJ (Directory of Open Access Journals)",
      redalyc:   "Redalyc (revistas científicas de América Latina, Caribe, España y Portugal)",
      arxiv:     "arXiv (preprints de física, matemáticas, computación y disciplinas afines)",
      dblp:      "DBLP (bibliografía mundial de informática)",
      datacite:  "DataCite (datasets, software, preprints y tesis con DOI)",
      biorxiv:   "bioRxiv (preprints de ciencias biológicas)",
      medrxiv:   "medRxiv (preprints de ciencias de la salud)",
      core:      "CORE (agregador mundial de publicaciones de acceso abierto; requiere CORE_API_KEY)",
    },
    configured: {
      wos: hasUsableEnvKey("WOS_API_KEY", "WEB_OF_SCIENCE_API_KEY"),
      scopus: Boolean(process.env.SCOPUS_API_KEY),
      openalex: true,
      semantic: true,
      pubmed: true,
      europepmc: true,
      doaj: true,
      scielo: true,
      crossref: true,
      redalyc: true,
      arxiv: true,
      dblp: true,
      datacite: true,
      biorxiv: true,
      medrxiv: true,
      core: Boolean(process.env.CORE_API_KEY),
    },
    keysConfigured: {
      wos: hasUsableEnvKey("WOS_API_KEY", "WEB_OF_SCIENCE_API_KEY"),
      scopus: Boolean(process.env.SCOPUS_API_KEY),
      openalex: Boolean(process.env.OPENALEX_API_KEY),
      semantic: Boolean(process.env.SEMANTIC_SCHOLAR_API_KEY || process.env.SEMANTIC_API_KEY || process.env.S2_API_KEY),
      pubmed: Boolean(process.env.NCBI_API_KEY || process.env.PUBMED_API_KEY),
      core: Boolean(process.env.CORE_API_KEY),
    },
  });
});

module.exports = router;
