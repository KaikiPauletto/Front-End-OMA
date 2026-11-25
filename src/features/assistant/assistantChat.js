import {
  normalizeAssistantMessage,
  truncateAssistantText,
} from './assistantService.js';

export const ASSISTANT_GREETING =
  'Buenas, tchê! Sou o assistente da OMA. Me conta o que tu procuras ' +
  'que eu encontro no catálogo pra ti.';

export const ASSISTANT_SUGGESTIONS = ['Erva mate', 'Cuias', 'Bombas', 'Presentes'];

// Estado do chat:
// - messages: bolhas exibidas (saudação, usuário, resposta, erro)
// - pending: requisição em andamento ({ requestId, text }) ou null
// - draft: texto do campo de mensagem
// - cooldownUntil: horário (ms) até o qual o back pediu espera (429 + Retry-After), ou null
//
// As ações send, retry e failed recebem `now` (Date.now()) para o reducer continuar puro.
export function createInitialChatState() {
  return {
    messages: [{ id: 'greeting', role: 'assistant', kind: 'greeting', text: ASSISTANT_GREETING }],
    pending: null,
    draft: '',
    nextId: 1,
    cooldownUntil: null,
  };
}

export function isAssistantBusy(state) {
  return state.pending !== null;
}

export function isAssistantCoolingDown(state, now = Date.now()) {
  return state.cooldownUntil !== null && now < state.cooldownUntil;
}

// Segundos restantes da espera pedida pelo back (0 quando não há espera).
export function getAssistantCooldownSeconds(state, now = Date.now()) {
  return isAssistantCoolingDown(state, now) ? Math.ceil((state.cooldownUntil - now) / 1000) : 0;
}

export function canSendAssistantMessage(state, text = state.draft, now = Date.now()) {
  return !isAssistantBusy(state) &&
    !isAssistantCoolingDown(state, now) &&
    normalizeAssistantMessage(text) !== null;
}

function startRequest(state, text, messages) {
  const requestId = state.nextId;
  return {
    ...state,
    messages,
    pending: { requestId, text },
    nextId: requestId + 1,
  };
}

export function assistantChatReducer(state, action) {
  switch (action.type) {
    case 'draftChanged':
      return {
        ...state,
        draft: truncateAssistantText(String(action.text ?? '')),
      };

    // action.text vem de um chip de sugestão; sem ele, envia o rascunho.
    case 'send': {
      const fromDraft = action.text === undefined;
      const text = normalizeAssistantMessage(fromDraft ? state.draft : action.text);
      if (isAssistantBusy(state) || isAssistantCoolingDown(state, action.now) || !text) {
        return state;
      }
      const userMessage = { id: `user-${state.nextId}`, role: 'user', kind: 'user', text };
      return {
        ...startRequest({ ...state, nextId: state.nextId + 1 }, text, [
          ...state.messages,
          userMessage,
        ]),
        draft: fromDraft ? '' : state.draft,
      };
    }

    case 'received': {
      if (state.pending?.requestId !== action.requestId) {
        return state;
      }
      const { reply, products, degraded } = action.result;
      return {
        ...state,
        pending: null,
        messages: [
          ...state.messages,
          {
            id: `reply-${action.requestId}`,
            role: 'assistant',
            kind: 'reply',
            text: reply,
            products: Array.isArray(products) ? products : [],
            degraded: degraded === true,
          },
        ],
      };
    }

    case 'failed': {
      if (state.pending?.requestId !== action.requestId) {
        return state;
      }
      const retryAfterMs = Number.isFinite(action.retryAfterMs) && action.retryAfterMs > 0
        ? action.retryAfterMs
        : null;
      return {
        ...state,
        pending: null,
        cooldownUntil: retryAfterMs !== null && Number.isFinite(action.now)
          ? action.now + retryAfterMs
          : null,
        messages: [
          ...state.messages,
          {
            id: `error-${action.requestId}`,
            role: 'assistant',
            kind: 'error',
            text: action.message,
            retryText: state.pending.text,
          },
        ],
      };
    }

    // Reenvia a pergunta de uma bolha de erro sem duplicar a mensagem do usuário.
    case 'retry': {
      const errorMessage = state.messages.find(
        (message) => message.id === action.messageId && message.kind === 'error',
      );
      if (isAssistantBusy(state) || isAssistantCoolingDown(state, action.now) || !errorMessage) {
        return state;
      }
      return startRequest(
        state,
        errorMessage.retryText,
        state.messages.filter((message) => message.id !== errorMessage.id),
      );
    }

    // Modal fechado durante a espera: descarta a pergunta sem resposta e
    // devolve o texto ao campo, para o usuário não perder o que escreveu.
    case 'cancelled': {
      if (!state.pending) {
        return state;
      }
      const lastMessage = state.messages[state.messages.length - 1];
      const dropLast = lastMessage?.kind === 'user' && lastMessage.text === state.pending.text;
      return {
        ...state,
        pending: null,
        messages: dropLast ? state.messages.slice(0, -1) : state.messages,
        draft: state.draft || state.pending.text,
      };
    }

    case 'reset':
      return createInitialChatState();

    default:
      return state;
  }
}
