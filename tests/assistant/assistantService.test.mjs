import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../../src/services/apiClient.js';
import {
  ASSISTANT_MAX_MESSAGE_LENGTH,
  AssistantNetworkError,
  countAssistantChars,
  getAssistantErrorMessage,
  getAssistantRetryAfterMs,
  InvalidAssistantResponseError,
  normalizeAssistantMessage,
  searchAssistant,
  truncateAssistantText,
} from '../../src/features/assistant/assistantService.js';
import { MAX_INT64 } from '../../src/services/int64.js';

const productJson = `{"id":${MAX_INT64},"name":"Erva-mate pura folha","description":"1 kg",` +
  '"price":32.9,"convertedPrice":32.9,"currency":"BRL","active":true,' +
  '"productType":"MULTI_UNIT","categoryId":1,"subcategoryId":2,' +
  '"images":[{"id":5,"url":"https://img.example/erva.jpg","isPrimary":true,"position":1}]}';

function jsonResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
}

async function withApi(fetchImpl, callback, env = {}) {
  const previous = {
    url: process.env.EXPO_PUBLIC_API_URL,
    mock: process.env.EXPO_PUBLIC_ASSISTANT_MOCK,
    fetch: globalThis.fetch,
  };
  process.env.EXPO_PUBLIC_API_URL = 'https://gateway.example';
  delete process.env.EXPO_PUBLIC_ASSISTANT_MOCK;
  Object.assign(process.env, env);
  globalThis.fetch = fetchImpl;
  try {
    await callback();
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [key, value] of [
      ['EXPO_PUBLIC_API_URL', previous.url],
      ['EXPO_PUBLIC_ASSISTANT_MOCK', previous.mock],
    ]) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('normalizeAssistantMessage trims and enforces the 300-character limit', () => {
  assert.equal(normalizeAssistantMessage('  cuia  '), 'cuia');
  assert.equal(normalizeAssistantMessage('   '), null);
  assert.equal(normalizeAssistantMessage(undefined), null);
  assert.equal(normalizeAssistantMessage('a'.repeat(ASSISTANT_MAX_MESSAGE_LENGTH)).length, 300);
  assert.equal(normalizeAssistantMessage('a'.repeat(ASSISTANT_MAX_MESSAGE_LENGTH + 1)), null);
});

test('normalizeAssistantMessage cleans text like the assistant-api', () => {
  // Controles viram espaço, espaços repetidos colapsam, pontas são removidas.
  assert.equal(normalizeAssistantMessage(' erva\n\tmate\u0000  pura '), 'erva mate pura');
  // O limite conta depois da limpeza: 301 caracteres com espaços duplos cabem.
  assert.equal(normalizeAssistantMessage('a '.repeat(150).replace(/ /g, '  ')).length, 299);
  // O back conta code points: 300 emojis (600 unidades UTF-16) são aceitos.
  assert.equal(countAssistantChars('🧉'.repeat(300)), 300);
  assert.ok(normalizeAssistantMessage('🧉'.repeat(300)));
  assert.equal(normalizeAssistantMessage('🧉'.repeat(301)), null);
  assert.equal(truncateAssistantText('🧉'.repeat(301)), '🧉'.repeat(300));
});

test('searchAssistant posts the message with Bearer token and maps products', async () => {
  await withApi(async (url, options) => {
    assert.equal(url, 'https://gateway.example/ws/assistant/search');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer customer-token');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.body, '{"message":"quero uma erva mate pura folha"}');
    return jsonResponse(
      `{"reply":"Bah, achei esta:","products":[${productJson}],"degraded":false}`,
    );
  }, async () => {
    const result = await searchAssistant('  quero uma erva mate pura folha ', 'customer-token');
    assert.equal(result.reply, 'Bah, achei esta:');
    assert.equal(result.degraded, false);
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].id, MAX_INT64);
    assert.equal(result.products[0].price, 32.9);
    assert.deepEqual(result.products[0].image, { uri: 'https://img.example/erva.jpg' });
  });
});

test('searchAssistant accepts the exact example from API.md and sends the cleaned message', async () => {
  const docExample = '{"reply":"Bah, tchê! Separei uma erva pura folha das boas pro teu chimarrão.",' +
    '"products":[{"id":1,"name":"Erva-mate pura folha 1 kg","brand":"Marca Gaúcha","model":"EM-01",' +
    '"description":"Erva moída grossa, sem açúcar.","currency":"BRL","price":32.9,' +
    '"image":"https://example.com/erva.jpg","images":[],"subcategoryId":1,' +
    '"subcategoryName":"Pura folha","categoryId":1,"categoryName":"Erva-mate",' +
    '"productType":"MULTI_UNIT","active":true,"environment":"Product API running in port 8000",' +
    '"promotionMessage":"Promoção Semana do Cliente","targetCurrency":"BRL","convertedPrice":32.9}],' +
    '"degraded":false}';
  await withApi(async (_url, options) => {
    assert.equal(options.body, '{"message":"erva mate pura folha"}');
    return jsonResponse(docExample);
  }, async () => {
    const result = await searchAssistant(' erva\nmate   pura folha ', 'customer-token');
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].id, '1');
    assert.equal(result.products[0].price, 32.9);
    assert.deepEqual(result.products[0].image, { uri: 'https://example.com/erva.jpg' });
  });
});

test('searchAssistant keeps degraded replies and skips malformed or duplicate products', async () => {
  await withApi(async () => jsonResponse(
    `{"reply":"Busca simples:","products":[${productJson},{"id":9},${productJson}],"degraded":true}`,
  ), async () => {
    const result = await searchAssistant('cuia', 'customer-token');
    assert.equal(result.degraded, true);
    assert.equal(result.reply, 'Busca simples:');
    assert.equal(result.products.length, 1);
  });
});

test('searchAssistant rejects invalid payloads and propagates HTTP errors', async () => {
  await withApi(async () => jsonResponse('{"products":[]}'), async () => {
    await assert.rejects(searchAssistant('cuia', 'customer-token'), InvalidAssistantResponseError);
  });
  await withApi(async () => jsonResponse('{"reply":"oi","products":{}}'), async () => {
    await assert.rejects(searchAssistant('cuia', 'customer-token'), InvalidAssistantResponseError);
  });
  for (const status of [401, 503]) {
    await withApi(async () => new Response('erro', { status }), async () => {
      await assert.rejects(
        searchAssistant('cuia', 'customer-token'),
        (error) => error instanceof ApiError && error.status === status,
      );
    });
  }
});

test('searchAssistant validates input before calling the API', async () => {
  let called = false;
  await withApi(async () => {
    called = true;
    return jsonResponse('{}');
  }, async () => {
    await assert.rejects(searchAssistant('   ', 'customer-token'), /1 a 300/);
    await assert.rejects(searchAssistant('a'.repeat(301), 'customer-token'), /1 a 300/);
    await assert.rejects(
      searchAssistant('cuia', null),
      (error) => error instanceof ApiError && error.status === 401,
    );
  });
  assert.equal(called, false);
});

test('searchAssistant maps network failures and timeouts, but rethrows caller aborts', async () => {
  await withApi(async () => {
    throw new TypeError('Network request failed');
  }, async () => {
    await assert.rejects(
      searchAssistant('cuia', 'customer-token'),
      (error) => error instanceof AssistantNetworkError && error.reason === 'network',
    );
  });

  const hangingFetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    });
  });
  await withApi(hangingFetch, async () => {
    await assert.rejects(
      searchAssistant('cuia', 'customer-token', { timeoutMs: 10 }),
      (error) => error instanceof AssistantNetworkError && error.reason === 'timeout',
    );

    const controller = new AbortController();
    const pending = searchAssistant('cuia', 'customer-token', { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error) => error.name === 'AbortError');
  });
});

test('mock mode simulates replies without calling the assistant endpoint', async () => {
  const calledUrls = [];
  await withApi(async (url) => {
    calledUrls.push(url);
    return new Response('down', { status: 503 });
  }, async () => {
    const result = await searchAssistant('cuia', 'customer-token');
    assert.equal(result.degraded, true);
    assert.equal(typeof result.reply, 'string');
    assert.deepEqual(result.products, []);
  }, { EXPO_PUBLIC_ASSISTANT_MOCK: 'degraded' });
  assert.ok(calledUrls.every((url) => !url.includes('/ws/assistant/search')));

  await withApi(async () => jsonResponse('{}'), async () => {
    await assert.rejects(
      searchAssistant('cuia', 'customer-token'),
      (error) => error instanceof ApiError && error.status === 503,
    );
  }, { EXPO_PUBLIC_ASSISTANT_MOCK: 'error' });
});

test('mock mode keeps the catalog availability of each product', async () => {
  const soldOut = productJson.replace('"active":true,', '"active":true,"inStock":false,"availableQuantity":0,');
  await withApi(async () => jsonResponse(
    `{"content":[${soldOut}],"number":0,"size":3,"totalElements":1,"totalPages":1,"first":true,"last":true}`,
  ), async () => {
    const { products } = await searchAssistant('erva', 'customer-token');
    assert.equal(products[0].inStock, false);
    assert.equal(products[0].availableQuantity, '0');
  }, { EXPO_PUBLIC_ASSISTANT_MOCK: 'ok' });
});

test('getAssistantErrorMessage gives friendly messages for each failure', () => {
  const apiError = (status, body = null) => new ApiError({ status }, body ?? '', body);
  assert.match(getAssistantErrorMessage(apiError(401)), /sessão expirou/);
  assert.match(getAssistantErrorMessage(apiError(403)), /só pra clientes/);
  // 429: usa a frase do back (texto simples), com fallback local.
  const backMessage = 'Bah, muitas buscas em pouco tempo, tchê! Espera um minutinho e tenta de novo.';
  assert.equal(getAssistantErrorMessage(apiError(429, backMessage)), backMessage);
  assert.match(getAssistantErrorMessage(apiError(429)), /minutinho/);
  assert.match(getAssistantErrorMessage(apiError(500)), /chimarrão/);
  assert.match(getAssistantErrorMessage(apiError(503)), /chimarrão/);
  assert.match(getAssistantErrorMessage(new AssistantNetworkError()), /conexão/);
  assert.match(getAssistantErrorMessage(new AssistantNetworkError('timeout')), /demorou/);
  assert.match(getAssistantErrorMessage(new TypeError('x')), /conexão/);
  assert.match(getAssistantErrorMessage(new InvalidAssistantResponseError()), /atravessada/);
});

test('getAssistantRetryAfterMs reads the Retry-After header of a 429 only', async () => {
  const now = Date.parse('2026-11-25T12:00:00Z');
  const error429 = (value) => new ApiError(
    { status: 429, headers: new Headers(value === undefined ? {} : { 'Retry-After': value }) },
    'Bah, muitas buscas',
    'Bah, muitas buscas',
  );
  assert.equal(getAssistantRetryAfterMs(error429('42'), now), 42_000);
  assert.equal(getAssistantRetryAfterMs(error429('Wed, 25 Nov 2026 12:00:30 GMT'), now), 30_000);
  assert.equal(getAssistantRetryAfterMs(error429('99999'), now), 5 * 60 * 1000);
  assert.equal(getAssistantRetryAfterMs(error429('0'), now), null);
  assert.equal(getAssistantRetryAfterMs(error429('abc'), now), null);
  assert.equal(getAssistantRetryAfterMs(error429(undefined), now), null);
  assert.equal(getAssistantRetryAfterMs(new ApiError({ status: 503 }, '', null), now), null);
  assert.equal(getAssistantRetryAfterMs(new TypeError('x'), now), null);

  // Ponta a ponta: o ApiError criado pelo apiClient guarda os headers da resposta.
  await withApi(async () => new Response('Bah, muitas buscas em pouco tempo, tchê!', {
    status: 429,
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Retry-After': '17' },
  }), async () => {
    await assert.rejects(searchAssistant('cuia', 'customer-token'), (error) => {
      assert.equal(getAssistantRetryAfterMs(error), 17_000);
      assert.equal(getAssistantErrorMessage(error), 'Bah, muitas buscas em pouco tempo, tchê!');
      return true;
    });
  });
});
