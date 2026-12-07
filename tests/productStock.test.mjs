import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_INT64 } from '../src/services/int64.js';
import { getProductById, listProducts } from '../src/services/productService.js';
import { getStockRefusalMessage, isSoldOut } from '../src/services/productStock.js';

const baseProduct = '"id":42,"name":"Cuia artesanal","description":"Cuia de porongo",' +
  '"convertedPrice":75,"price":75,"active":true,"productType":"MULTI_UNIT"';

async function withApi(fetchImpl, callback) {
  const previousUrl = process.env.EXPO_PUBLIC_API_URL;
  const previousFetch = globalThis.fetch;
  process.env.EXPO_PUBLIC_API_URL = 'https://gateway.example';
  globalThis.fetch = fetchImpl;

  try {
    await callback();
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) {
      delete process.env.EXPO_PUBLIC_API_URL;
    } else {
      process.env.EXPO_PUBLIC_API_URL = previousUrl;
    }
  }
}

function jsonResponse(body) {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function fetchProduct(extraFields) {
  let product;
  await withApi(
    async () => jsonResponse(`{${baseProduct}${extraFields}}`),
    async () => {
      product = await getProductById('42');
    },
  );
  return product;
}

test('catalog products expose availability and preserve Long quantities', async () => {
  const available = await fetchProduct(`,"availableQuantity":${MAX_INT64},"inStock":true`);
  assert.equal(available.inStock, true);
  assert.equal(available.availableQuantity, MAX_INT64);
  assert.equal(isSoldOut(available), false);

  const soldOut = await fetchProduct(',"availableQuantity":0,"inStock":false');
  assert.equal(soldOut.inStock, false);
  assert.equal(soldOut.availableQuantity, '0');
  assert.equal(isSoldOut(soldOut), true);
});

test('null or absent availability keeps the product available without a limit', async () => {
  for (const fields of ['', ',"availableQuantity":null,"inStock":null']) {
    const product = await fetchProduct(fields);
    assert.equal(product.inStock, null);
    assert.equal(product.availableQuantity, null);
    assert.equal(isSoldOut(product), false);
    assert.equal(getStockRefusalMessage(product, 999), null);
  }
});

test('catalog rejects malformed availability values', async () => {
  for (const fields of [
    ',"inStock":"false"',
    ',"availableQuantity":-1',
    ',"availableQuantity":1.5',
  ]) {
    await assert.rejects(fetchProduct(fields), /resposta de catálogo inválida/);
  }
});

test('stock refusal blocks sold out products and quantities above availability', () => {
  assert.equal(
    getStockRefusalMessage({ inStock: false, availableQuantity: '0' }, 1),
    'Produto esgotado.',
  );

  const product = { inStock: true, availableQuantity: '3' };
  assert.equal(getStockRefusalMessage(product, 3), null);
  assert.match(getStockRefusalMessage(product, 4), /excede a disponibilidade/);
});

test('catalog listing sends inStock only when the filter is enabled', async () => {
  const urls = [];
  await withApi(
    async (url) => {
      urls.push(new URL(url));
      return jsonResponse('{"content":[],"number":0,"totalPages":0,"totalElements":0}');
    },
    async () => {
      await listProducts({});
      await listProducts({ inStock: false });
      await listProducts({ inStock: true, page: 1 });
    },
  );

  assert.equal(urls[0].searchParams.has('inStock'), false);
  assert.equal(urls[1].searchParams.has('inStock'), false);
  assert.equal(urls[2].searchParams.get('inStock'), 'true');
  assert.equal(urls[2].searchParams.get('page'), '1');
});
