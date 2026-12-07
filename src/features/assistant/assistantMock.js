import { ApiError } from '../../services/apiClient.js';
import { listProducts } from '../../services/productService.js';

// Resposta simulada do assistente, para testar a interface antes do back ficar pronto.
// Ative com EXPO_PUBLIC_ASSISTANT_MOCK no .env:
//   ok       → resposta normal com produtos reais do catálogo (GET /products)
//   degraded → resposta com degraded=true (busca simples, sem IA)
//   empty    → resposta sem produtos
//   error    → simula HTTP 503 para testar a mensagem de erro e o "tentar de novo"
//   ratelimit → simula HTTP 429 com Retry-After: 10 (contagem regressiva)
// Os produtos vêm do catálogo público real para que o card abra a tela do produto.

const MOCK_DELAY_MS = 1200;

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const abortError = () => {
      const error = new Error('Aborted');
      error.name = 'AbortError';
      return error;
    };
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

async function catalogProducts(message) {
  // A resposta simulada usa o formato cru da API (mapProduct roda depois no serviço),
  // então desfazemos o mapeamento de listProducts.
  const longestWord = message.split(/\s+/).reduce(
    (longest, word) => (word.length > longest.length ? word : longest),
    '',
  );
  for (const name of [longestWord || undefined, undefined]) {
    try {
      const { products } = await listProducts({ name, size: 3 });
      if (products.length > 0) {
        return products.map(({ id, name: productName, description, convertedPrice, originalPrice,
          active, productType, categoryId, subcategoryId, images, inStock, availableQuantity }) => ({
          id, name: productName, description, convertedPrice, price: originalPrice,
          active, productType, categoryId, subcategoryId, images, inStock, availableQuantity,
        }));
      }
    } catch {
      return [];
    }
  }
  return [];
}

export async function simulateAssistantSearch(message, mode, { signal } = {}) {
  await wait(MOCK_DELAY_MS, signal);

  if (mode === 'error') {
    throw new ApiError({ status: 503 }, '', null);
  }
  if (mode === 'ratelimit') {
    const body = 'Bah, muitas buscas em pouco tempo, tchê! Espera um minutinho e tenta de novo.';
    throw new ApiError({ status: 429, headers: new Headers({ 'Retry-After': '10' }) }, body, body);
  }
  if (mode === 'empty') {
    return {
      reply: 'Bah, procurei por tudo e não achei nada parecido. Que tal tentar com outras palavras?',
      products: [],
      degraded: false,
    };
  }

  const products = await catalogProducts(message);
  if (mode === 'degraded') {
    return {
      reply: 'O assistente tá descansando agora, mas fiz uma busca simples pra ti. Olha só o que encontrei:',
      products,
      degraded: true,
    };
  }
  return {
    reply: products.length > 0
      ? `Tri! Pra "${message}", separei umas opções que combinam contigo:`
      : 'Bah, não achei nada no catálogo pra isso. Tenta outra coisa, tchê!',
    products,
    degraded: false,
  };
}
