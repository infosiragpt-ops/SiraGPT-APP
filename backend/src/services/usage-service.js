const { encoding_for_model, get_encoding_name_for_model } = require("tiktoken");
const prisma = require("../config/database");

// Compiling a vocabulary for every count blocks the event loop. Keep only
// two WASM encoders per worker, keyed by tiktoken's canonical vocabulary.
// No prompt, model input, token array or count survives a call here.
const encoders = new Map();
const MAX_ENCODERS = 2;
const DEFAULT_TEXT_MODEL = "gpt-3.5-turbo";
// The encoder reads a run of blanks, letters or signs again for each of its characters:
// 40,000 empty cells took it ten seconds.
const LONG_RUN = /\s{600}|\p{L}{600}|[^\s\p{L}\p{N}]{600}/u;
const PART_OF_RUN = 512;
const NOT_SETTLED_BYTES = 256;
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

function releaseEncoder(name) {
    const encoder = encoders.get(name);
    encoders.delete(name);
    // A cleanup error must not mask the encoding error or poison the cache.
    try { encoder.free(); } catch { /* already unusable */ }
}

/**
 * The same tokens as `encoder.encode(text)`, with each long run read in parts. A part
 * ends where a token does: its last ones, that what follows could change, are read again.
 */
function countTokens(encoder, text) {
    let total = 0;
    let rest = text;
    for (let at = rest.search(LONG_RUN); at >= 0; at = rest.search(LONG_RUN)) {
        const part = rest.slice(0, at + PART_OF_RUN);
        const tokens = encoder.encode(part);
        let settled = tokens.length;
        let bytes = 0;
        let first = 0;
        // 0x80: the token starts inside a letter.
        while (bytes < NOT_SETTLED_BYTES || (first & 0xc0) === 0x80) {
            settled -= 1;
            const said = encoder.decode_single_token_bytes(tokens[settled]);
            bytes += said.length;
            first = said[0];
        }
        total += settled;
        rest = rest.slice(part.length - utf8.decode(encoder.decode(tokens.subarray(settled))).length);
    }
    return total + encoder.encode(rest).length;
}

function countText(text, model) {
    const name = get_encoding_name_for_model(model);
    let encoder = encoders.get(name);
    if (encoder) {
        encoders.delete(name); // Move this vocabulary to the most recent position.
    } else {
        if (encoders.size >= MAX_ENCODERS) releaseEncoder(encoders.keys().next().value);
        encoder = encoding_for_model(model);
    }
    encoders.set(name, encoder);
    try {
        return countTokens(encoder, text);
    } catch (error) {
        releaseEncoder(name);
        throw error;
    }
}

const usageService = {
    /**
     * Records the usage of a specific AI model for a user.
     */
    async recordUsage(userId, modelName, tokensUsed, costTotal) {
        try {
            // Save the ApiUsage row and bump the user counter atomically — a
            // failure between the two would leave the row-based and
            // counter-based usage views disagreeing.
            await prisma.$transaction([
                prisma.apiUsage.create({
                    data: {
                        userId,
                        model: modelName,
                        tokens: tokensUsed,
                        cost: costTotal,
                    },
                }),
                prisma.user.update({
                    where: { id: userId },
                    data: {
                        apiUsage: { increment: tokensUsed },
                    },
                }),
            ]);
        } catch (error) {
            console.error("Error recording usage:", error);
            throw new Error("Failed to record usage.");
        }
    },

    /**
     * Mapeo de nombres de modelo "lógicos" (los que viajan por nuestro chat
     * — claude-opus-4-7, deepseek-v4-flash, gemini-2.5-pro, gpt-5, …) al
     * encoder de tiktoken más cercano. tiktoken solo trae tokenizers de
     * OpenAI, así que para todo lo demás elegimos `cl100k_base` vía gpt-4
     * (suficientemente preciso para contar contexto en estimación gruesa)
     * y para variantes OpenAI nuevas las redirigimos al encoder base
     * conocido. Esto evita el ruido `Tiktoken model 'X' not found` en
     * producción sin perder precisión real (el conteo era un estimado
     * incluso cuando "funcionaba", porque para no-OpenAI no hay tokenizer
     * oficial en tiktoken).
     */
    _resolveTiktokenModel(modelName) {
        if (!modelName || typeof modelName !== 'string') return 'gpt-4';
        const m = modelName.toLowerCase();
        // OpenRouter o cualquier ruta tipo "vendor/model"
        if (m.includes('/')) return 'gpt-4';
        // Familias no-OpenAI: usamos el encoder de OpenAI como aproximación
        if (m.startsWith('claude-')) return 'gpt-4';
        if (m.startsWith('deepseek')) return 'gpt-4';
        if (m.startsWith('gemini')) return 'gpt-4';
        if (m.startsWith('llama') || m.startsWith('mistral') || m.startsWith('mixtral')) return 'gpt-4';
        if (m.startsWith('command') || m.startsWith('qwen') || m.startsWith('grok')) return 'gpt-4';
        // OpenAI nuevos (gpt-5, gpt-4.5, o3, o4, etc.) → cl100k base via gpt-4
        if (/^gpt-(5|6|7|4\.5|4o|4-1)/.test(m)) return 'gpt-4';
        if (/^o\d/.test(m)) return 'gpt-4';
        // Para el resto, intenta el nombre tal cual.
        return modelName;
    },

    warmDefaultTextEncoder() {
        countText("", this._resolveTiktokenModel(DEFAULT_TEXT_MODEL));
    },

    calculateTextTokens(text, modelName = DEFAULT_TEXT_MODEL) {
        const modelForTiktoken = this._resolveTiktokenModel(modelName);
        try {
            return countText(text, modelForTiktoken);
        } catch (err) {
            // Preserve the existing estimate for unsupported models or input.
            if (process.env.LOG_TIKTOKEN_FALLBACK === '1') {
                console.warn(`Tiktoken fallback for '${modelForTiktoken}' (from '${modelName}'): ${err?.message || err}`);
            }
            return Math.ceil(text.length / 4);
        }
    },

    /**
     * Calculates tokens for audio-based AI models (placeholder).
     */
    calculateAudioTokens(audioData) {
        if (audioData?.duration) {
            return Math.ceil(audioData.duration / 60) * 100; // 100 tokens/min
        }
        if (audioData?.textLength) {
            return this.calculateTextTokens(audioData.textLength);
        }
        return 500;
    },

    /**
     * Calculates tokens for video-based AI models (placeholder).
     */
    calculateVideoTokens(videoData) {
        if (videoData?.duration) {
            return Math.ceil(videoData.duration / 60) * 1000; // 1000 tokens/min
        }
        return 2000;
    },

    /**
     * Check if user has enough tokens.
     */
    async hasEnoughTokens(userId, requiredTokens) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: { availableTokens: true },
            });

            if (!user) {
                console.warn(`User with ID ${userId} not found.`);
                return false;
            }

            return user.availableTokens >= requiredTokens;
        } catch (error) {
            console.error("Error checking user tokens:", error);
            throw new Error("Failed to check user tokens.");
        }
    },

    /**
     * Deduct tokens from user balance.
     */
    async deductTokens(userId, tokensToDeduct) {
        try {
            await prisma.user.update({
                where: { id: userId },
                data: {
                    availableTokens: { decrement: tokensToDeduct },
                },
            });
        } catch (error) {
            console.error("Error deducting tokens:", error);
            throw new Error("Failed to deduct tokens.");
        }
    },
};

module.exports = usageService;
