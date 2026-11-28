import { compareNonNegativeInt64 } from './int64.js';

// Disponibilidade do catálogo. Campos nulos ou ausentes significam que o estoque
// não foi informado: o produto é tratado como disponível e o servidor valida a sacola.
export function isSoldOut(product) {
  return product?.inStock === false;
}

export function getStockRefusalMessage(product, requestedQuantity) {
  if (isSoldOut(product)) {
    return 'Produto esgotado.';
  }
  if (compareNonNegativeInt64(requestedQuantity, product?.availableQuantity) === 1) {
    return 'A quantidade excede a disponibilidade atual do estoque.';
  }
  return null;
}
