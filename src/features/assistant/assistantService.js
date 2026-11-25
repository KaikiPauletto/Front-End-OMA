import { ApiError, apiRequest } from '../../services/apiClient.js';
import { simulateAssistantSearch } from './assistantMock.js';
import { parseJsonPreservingInt64 } from '../../services/losslessJson.js';
import { mapProduct } from '../../services/productService.js';

export const ASSISTANT_MAX_MESSAGE_LENGTH = 300;
export const ASSISTANT_TIMEOUT_MS = 30000;

export class InvalidAssistantResponseError extends Error {
  constructor() {
    super('A API retornou uma resposta inválida do assistente.');
    this.name = 'InvalidAssistantResponseError';
  }
}

export class AssistantNetworkError extends Error {
  constructor(reason = 'network') {
    super(reason === 'timeout'
      ? 'O assistente demorou demais para responder.'
      : 'Não foi possível falar com o assistente.');
    this.name = 'AssistantNetworkError';
    this.reason = reason;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Mesma limpeza do assistant-api (AssistantController.cleanMessage): caracteres de
// controle viram espaço, espaços repetidos viram um só e as pontas são removidas.
export function cleanAssistantMessage(text) {
  if (typeof text !== 'string') {
    return '';
  }
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x1F\x7F]/g, ' ').replace(/[ \t\n\x0B\f\r]+/g, ' ').trim();
}

// O back conta code points (um emoji vale 1), não unidades UTF-16 como String.length.
export function countAssistantChars(text) {
  return typeof text === 'string' ? Array.from(text).length : 0;
}

export function truncateAssistantText(text, max = ASSISTANT_MAX_MESSAGE_LENGTH) {
  const value = typeof text === 'string' ? text : '';
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

// Valida o limite do contrato (1 a 300 caracteres depois da limpeza).
// Retorna a mensagem limpa, ou null quando ela não pode ser enviada.
export function normalizeAssistantMessage(text) {
  const message = cleanAssistantMessage(text);
  const length = countAssistantChars(message);
  if (length === 0 || length > ASSISTANT_MAX_MESSAGE_LENGTH) {
    return null;
  }
  return message;
}

function mapAssistantProducts(products) {
  // O back sempre manda um array (até 8 itens); null/ausente é tratado como [] por segurança.
  if (products === undefined || products === null) {
    return [];
  }
  if (!Array.isArray(products)) {
    throw new InvalidAssistantResponseError();
  }

  // Um produto malformado não deve esconder a resposta inteira: ele é ignorado.
  const seenIds = new Set();
  return products.flatMap((product) => {
    try {
      const mapped = mapProduct(product);
      if (seenIds.has(mapped.id)) {
        return [];
      }
      seenIds.add(mapped.id);
      return [mapped];
    } catch {
      return [];
    }
  });
}

export function mapAssistantResponse(response) {
  if (!isRecord(response) || typeof response.reply !== 'string' || !response.reply.trim()) {
    throw new InvalidAssistantResponseError();
  }
  return {
    reply: response.reply.trim(),
    products: mapAssistantProducts(response.products),
    degraded: response.degraded === true,
  };
}

function getMockMode() {
  // Acesso estático: o Expo só embute variáveis EXPO_PUBLIC_ escritas assim.
  const mode = process.env.EXPO_PUBLIC_ASSISTANT_MOCK?.trim().toLowerCase();
  return mode && !['0', 'false', 'off'].includes(mode) ? mode : null;
}

export async function searchAssistant(text, token, { signal, timeoutMs = ASSISTANT_TIMEOUT_MS } = {}) {
  const message = normalizeAssistantMessage(text);
  if (!message) {
    throw new Error(
      `Escreva uma mensagem de 1 a ${ASSISTANT_MAX_MESSAGE_LENGTH} caracteres.`,
    );
  }
  if (typeof token !== 'string' || !token.trim()) {
    throw new ApiError({ status: 401 }, '', null);
  }

  const mockMode = getMockMode();
  if (mockMode) {
    return mapAssistantResponse(await simulateAssistantSearch(message, mockMode, { signal }));
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort();
  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener('abort', forwardAbort);
  }

  try {
    const response = await apiRequest(
      '/ws/assistant/search',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message }),
        signal: controller.signal,
      },
      { includeStatus: true, parseJson: parseJsonPreservingInt64 },
    );
    if (response.status !== 200) {
      throw new InvalidAssistantResponseError();
    }
    return mapAssistantResponse(response.data);
  } catch (error) {
    if (error instanceof ApiError || error instanceof InvalidAssistantResponseError) {
      throw error;
    }
    if (signal?.aborted) {
      // Cancelado por quem chamou (ex.: modal fechado): repassa o AbortError.
      throw error;
    }
    throw new AssistantNetworkError(timedOut ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

export function isAssistantAbort(error, signal) {
  return Boolean(signal?.aborted) || error?.name === 'AbortError';
}

const MAX_RETRY_AFTER_MS = 5 * 60 * 1000;

// Espera pedida pelo back no 429 (cabeçalho Retry-After, em segundos ou data HTTP).
// Retorna milissegundos, ou null quando não há espera a respeitar.
export function getAssistantRetryAfterMs(error, now = Date.now()) {
  if (!(error instanceof ApiError) || error.status !== 429) {
    return null;
  }
  const raw = error.headers?.get?.('retry-after')?.trim();
  if (!raw) {
    return null;
  }
  let ms = null;
  if (/^\d+$/.test(raw)) {
    ms = Number(raw) * 1000;
  } else {
    const date = Date.parse(raw);
    ms = Number.isNaN(date) ? null : date - now;
  }
  if (ms === null || ms <= 0) {
    return null;
  }
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

export function getAssistantErrorMessage(error) {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return 'Bah, tua sessão expirou, tchê. Entra de novo na conta e tenta outra vez.';
    }
    if (error.status === 400) {
      return 'Não consegui entender essa pergunta, vivente. Tenta escrever de outro jeito.';
    }
    if (error.status === 403) {
      return 'Bah, o assistente de busca é só pra clientes, tchê. Entra com uma conta de cliente.';
    }
    if (error.status === 429) {
      // O back já manda uma frase no tom certo (limite de 10 buscas por minuto).
      return typeof error.body === 'string' && error.body.trim()
        ? error.body.trim()
        : 'Calma, tchê! Muitas buscas em pouco tempo. Espera um minutinho e tenta de novo.';
    }
    if (error.status >= 500) {
      return 'Bah, o assistente tá tomando um chimarrão e não respondeu. Tenta de novo daqui a pouco.';
    }
    return 'Não deu pra buscar agora, tchê. Tenta de novo.';
  }
  if (error instanceof InvalidAssistantResponseError) {
    return 'Bah, veio uma resposta atravessada do servidor. Tenta de novo.';
  }
  if (error instanceof AssistantNetworkError && error.reason === 'timeout') {
    return 'Bah, o assistente demorou mais que chimarrão de domingo. Tenta de novo.';
  }
  return 'Bah, tchê, parece que a conexão caiu. Confere a internet e tenta de novo.';
}
