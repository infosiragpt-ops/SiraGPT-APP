// BigInt serialization utility for JSON responses
const { publicTaskMetadata, publicTaskState, chatProgressMeta } = require('../services/agents/task-presentation');
const { publicAgentMetadata } = require('../services/agent-harness/trace-values');

/**
 * Custom JSON stringifier that converts BigInt to string
 */
function replaceBigInt(key, value) {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

const AGENT_TASK_STATE_BLOCK_RE = /```agent-task-state\s*\n([\s\S]*?)\n```/g;

// A code example in the user's own prompt is never a history marker.
function isUserText(message) {
  return typeof message.role === 'string' && message.role.toUpperCase() === 'USER';
}

function isTaskMessage(message) {
  if (!message || isUserText(message)) return false;
  const metadata = message.metadata;
  if (typeof metadata !== 'string') return metadata?.source === 'agent-task';
  try { return JSON.parse(metadata)?.source === 'agent-task'; } catch { return false; }
}

function normalizeAgentTaskStateContent(content, fromTask = false) {
  if (typeof content !== 'string' || !content.includes('```agent-task-state')) {
    return content;
  }
  return content.replace(AGENT_TASK_STATE_BLOCK_RE, (fullMatch, jsonText) => {
    try {
      const parsed = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return fullMatch;
      }
      if (fromTask) {
        return '```agent-task-state\n' + JSON.stringify(publicTaskState(parsed)) + '\n```';
      }
      // Before the compact history format, ordinary chat deliveries also
      // carried the entire runtime profile. Preserve their file handoffs.
      if (parsed.meta?.runtime?.name === 'openclaw-level') {
        const delivered = publicTaskState(parsed);
        delivered.meta = chatProgressMeta(parsed.meta);
        return '```agent-task-state\n' + JSON.stringify(delivered) + '\n```';
      }
      let changed = false;
      const normalized = { ...parsed };
      for (const field of ['steps', 'artifacts', 'approvals', 'qualityGates', 'repairs']) {
        if (!Array.isArray(normalized[field])) {
          normalized[field] = [];
          changed = true;
        }
      }
      if (!changed) return fullMatch;
      return `\`\`\`agent-task-state\n${JSON.stringify(normalized)}\n\`\`\``;
    } catch {
      return fullMatch;
    }
  });
}

/**
 * Convert BigInt fields to strings in an object recursively
 */
function serializeBigIntFields(obj) {
  if (obj === null || obj === undefined) {
    return obj;
  }
  
  if (Array.isArray(obj)) {
    return obj.map(item => serializeBigIntFields(item));
  }
  
  if (typeof obj === 'object' && obj.constructor === Object) {
    const serialized = {};
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'agentMetadata') {
        serialized[key] = serializeBigIntFields(publicAgentMetadata(value));
      } else if (key === 'metadata' && isTaskMessage(obj)) {
        serialized[key] = publicTaskMetadata(value);
      } else if (typeof value === 'bigint') {
        serialized[key] = Number(value); // Convert to number for smaller values
      } else if (typeof value === 'object') {
        serialized[key] = serializeBigIntFields(value);
      } else if (key === 'content' && typeof value === 'string' && !isUserText(obj)) {
        serialized[key] = normalizeAgentTaskStateContent(value, isTaskMessage(obj));
      } else {
        serialized[key] = value;
      }
    }
    return serialized;
  }
  
  if (typeof obj === 'bigint') {
    return Number(obj); // Convert to number for smaller values
  }
  
  return obj;
}

/**
 * Safe JSON stringify that handles BigInt
 */
function safeStringify(obj, space = 0) {
  return JSON.stringify(obj, replaceBigInt, space);
}

/**
 * Express middleware to handle BigInt serialization
 */
function bigintSerializerMiddleware(req, res, next) {
  const originalJson = res.json;
  
  res.json = function(obj) {
    const serialized = serializeBigIntFields(obj);
    return originalJson.call(this, serialized);
  };
  
  next();
}

/**
 * Convert user object BigInt fields to numbers
 */
function serializeUser(user) {
  if (!user) return user;
  
  return {
    ...user,
    apiUsage: user.apiUsage ? Number(user.apiUsage) : 0,
    monthlyLimit: user.monthlyLimit ? Number(user.monthlyLimit) : 0,
    monthlyCallLimit: user.monthlyCallLimit ? Number(user.monthlyCallLimit) : 0
  };
}

/**
 * Convert message object BigInt fields to numbers
 */
function serializeMessage(message) {
  if (!message) return message;
  
  const serialized = {
    ...message,
    ...(isTaskMessage(message) ? { metadata: publicTaskMetadata(message.metadata) } : {}),
    ...(message.agentMetadata ? { agentMetadata: publicAgentMetadata(message.agentMetadata) } : {}),
    tokens: message.tokens ? Number(message.tokens) : null
  };
  if (typeof message.content === 'string' && !isUserText(message)) {
    serialized.content = normalizeAgentTaskStateContent(message.content, isTaskMessage(message));
  }
  return serialized;
}

/**
 * Convert chat with messages BigInt fields to numbers
 */
function serializeChat(chat) {
  if (!chat) return chat;
  
  return {
    ...chat,
    messages: chat.messages ? chat.messages.map(serializeMessage) : [],
    user: chat.user ? serializeUser(chat.user) : chat.user
  };
}

module.exports = {
  replaceBigInt,
  serializeBigIntFields,
  safeStringify,
  bigintSerializerMiddleware,
  serializeUser,
  serializeMessage,
  serializeChat
};