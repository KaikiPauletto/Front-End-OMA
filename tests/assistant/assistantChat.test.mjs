import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ASSISTANT_GREETING,
  assistantChatReducer as reduce,
  canSendAssistantMessage,
  createInitialChatState,
  getAssistantCooldownSeconds,
  isAssistantBusy,
} from '../../src/features/assistant/assistantChat.js';

const product = { id: '7', name: 'Cuia', price: 80 };

function typed(text) {
  return reduce(createInitialChatState(), { type: 'draftChanged', text });
}

test('initial state shows only the greeting and is idle', () => {
  const state = createInitialChatState();
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].text, ASSISTANT_GREETING);
  assert.equal(isAssistantBusy(state), false);
  assert.equal(canSendAssistantMessage(state), false);
});

test('draft is capped at 300 characters and blank drafts cannot be sent', () => {
  assert.equal(typed('a'.repeat(400)).draft.length, 300);
  // Conta como o back (code points): 300 emojis cabem e não são cortados ao meio.
  assert.equal(typed('🧉'.repeat(305)).draft, '🧉'.repeat(300));
  assert.equal(canSendAssistantMessage(typed('🧉'.repeat(300))), true);
  const blank = typed('   ');
  assert.equal(canSendAssistantMessage(blank), false);
  assert.equal(reduce(blank, { type: 'send' }), blank);
});

test('sending the draft adds the user message, clears the field and starts loading', () => {
  const state = reduce(typed('  erva mate  '), { type: 'send' });
  assert.equal(state.draft, '');
  assert.equal(state.messages.at(-1).role, 'user');
  assert.equal(state.messages.at(-1).text, 'erva mate');
  assert.equal(isAssistantBusy(state), true);
  assert.equal(state.pending.text, 'erva mate');
});

test('a suggestion chip sends its own text and keeps the typed draft', () => {
  const state = reduce(typed('rascunho'), { type: 'send', text: 'Cuias' });
  assert.equal(state.pending.text, 'Cuias');
  assert.equal(state.draft, 'rascunho');
});

test('nothing can be sent while a reply is pending', () => {
  const sending = reduce(typed('erva'), { type: 'send' });
  const withDraft = reduce(sending, { type: 'draftChanged', text: 'outra' });
  assert.equal(canSendAssistantMessage(withDraft), false);
  assert.equal(reduce(withDraft, { type: 'send' }), withDraft);
  assert.equal(reduce(withDraft, { type: 'send', text: 'Cuias' }), withDraft);
});

test('a reply (degraded or not) is appended with its products and ends loading', () => {
  const sending = reduce(typed('cuia'), { type: 'send' });
  const { requestId } = sending.pending;
  const done = reduce(sending, {
    type: 'received',
    requestId,
    result: { reply: 'Busca simples:', products: [product], degraded: true },
  });
  const reply = done.messages.at(-1);
  assert.equal(isAssistantBusy(done), false);
  assert.equal(reply.kind, 'reply');
  assert.equal(reply.text, 'Busca simples:');
  assert.equal(reply.degraded, true);
  assert.deepEqual(reply.products, [product]);
  assert.equal(canSendAssistantMessage(reduce(done, { type: 'draftChanged', text: 'bomba' })), true);
});

test('responses for a stale request are ignored', () => {
  const sending = reduce(typed('cuia'), { type: 'send' });
  const stale = sending.pending.requestId + 99;
  assert.equal(
    reduce(sending, { type: 'received', requestId: stale, result: { reply: 'x', products: [] } }),
    sending,
  );
  assert.equal(reduce(sending, { type: 'failed', requestId: stale, message: 'x' }), sending);
});

test('a failure shows an error bubble that can be retried without duplicating the question', () => {
  const sending = reduce(typed('cuia'), { type: 'send' });
  const failed = reduce(sending, {
    type: 'failed',
    requestId: sending.pending.requestId,
    message: 'Bah, a conexão caiu.',
  });
  const errorBubble = failed.messages.at(-1);
  assert.equal(isAssistantBusy(failed), false);
  assert.equal(errorBubble.kind, 'error');
  assert.equal(errorBubble.retryText, 'cuia');

  const retrying = reduce(failed, { type: 'retry', messageId: errorBubble.id });
  assert.equal(isAssistantBusy(retrying), true);
  assert.equal(retrying.pending.text, 'cuia');
  assert.notEqual(retrying.pending.requestId, sending.pending.requestId);
  assert.equal(retrying.messages.some((message) => message.kind === 'error'), false);
  assert.equal(retrying.messages.filter((message) => message.role === 'user').length, 1);

  // A resposta da tentativa antiga não vale mais.
  assert.equal(
    reduce(retrying, {
      type: 'received',
      requestId: sending.pending.requestId,
      result: { reply: 'velha', products: [] },
    }),
    retrying,
  );
  assert.equal(reduce(retrying, { type: 'retry', messageId: errorBubble.id }), retrying);
});

test('closing the modal while waiting drops the unanswered question back into the field', () => {
  const sending = reduce(typed('cuia de porongo'), { type: 'send' });
  const cancelled = reduce(sending, { type: 'cancelled' });
  assert.equal(isAssistantBusy(cancelled), false);
  assert.equal(cancelled.draft, 'cuia de porongo');
  assert.equal(cancelled.messages.length, 1);
  assert.equal(
    reduce(cancelled, { type: 'received', requestId: sending.pending.requestId, result: { reply: 'x' } }),
    cancelled,
  );
  const idle = createInitialChatState();
  assert.equal(reduce(idle, { type: 'cancelled' }), idle);
});

test('reset returns to the greeting', () => {
  const sending = reduce(typed('cuia'), { type: 'send' });
  assert.deepEqual(reduce(sending, { type: 'reset' }), createInitialChatState());
});

test('a 429 with Retry-After blocks sending, chips and retry until the wait ends', () => {
  const t0 = 1_000_000;
  const sending = reduce(typed('cuia'), { type: 'send', now: t0 });
  const failed = reduce(sending, {
    type: 'failed',
    requestId: sending.pending.requestId,
    message: 'Bah, muitas buscas em pouco tempo, tchê!',
    retryAfterMs: 42_000,
    now: t0,
  });
  const errorId = failed.messages.at(-1).id;
  const withDraft = reduce(failed, { type: 'draftChanged', text: 'bomba' });

  assert.equal(failed.cooldownUntil, t0 + 42_000);
  assert.equal(getAssistantCooldownSeconds(failed, t0 + 1), 42);
  assert.equal(canSendAssistantMessage(withDraft, 'bomba', t0 + 41_999), false);
  assert.equal(reduce(withDraft, { type: 'send', now: t0 + 10_000 }), withDraft);
  assert.equal(reduce(withDraft, { type: 'send', text: 'Cuias', now: t0 + 10_000 }), withDraft);
  assert.equal(reduce(failed, { type: 'retry', messageId: errorId, now: t0 + 41_999 }), failed);

  assert.equal(getAssistantCooldownSeconds(failed, t0 + 42_000), 0);
  assert.equal(canSendAssistantMessage(withDraft, 'bomba', t0 + 42_000), true);
  const retrying = reduce(failed, { type: 'retry', messageId: errorId, now: t0 + 42_000 });
  assert.equal(isAssistantBusy(retrying), true);
});

test('failures without Retry-After do not start a wait', () => {
  const sending = reduce(typed('cuia'), { type: 'send', now: 5 });
  const failed = reduce(sending, {
    type: 'failed', requestId: sending.pending.requestId, message: 'erro', retryAfterMs: null, now: 5,
  });
  assert.equal(failed.cooldownUntil, null);
  assert.equal(getAssistantCooldownSeconds(failed, 6), 0);
});
