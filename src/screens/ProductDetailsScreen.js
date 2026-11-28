import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton } from '../components/AppButton';
import { CartAddedBar } from '../components/CartAddedBar';
import { InventoryOperationModal } from '../components/InventoryOperationModal';
import { ProductImage } from '../components/ProductImage';
import { ProductCard } from '../components/ProductCard';
import { ProductAdminActions } from '../components/ProductAdminActions';
import { ProductDeactivationModal } from '../components/ProductDeactivationModal';
import { ProductEditModal } from '../components/ProductEditModal';
import { SectionTitle } from '../components/SectionTitle';
import { useAuth } from '../contexts/AuthContext';
import { useCart } from '../contexts/CartContext';
import { useProductCatalog } from '../contexts/ProductCatalogContext';
import { useSellerProducts } from '../contexts/SellerProductsContext';
import {
  getAvailableProducts,
  getProductPrice,
} from '../data/products';
import { getCategoryLabel } from '../data/categories';
import { ApiError } from '../services/apiClient';
import {
  adjustProductInventory,
  getProductInventory,
  InvalidInventoryResponseError,
  listProductInventoryMovements,
  registerInventoryEntry,
  registerInventoryExit,
  registerProductInventory,
  setLowStockThreshold,
} from '../services/inventoryService';
import { isDefinitiveMutationStatus } from '../services/postOutcome';
import {
  normalizeNonNegativeInt64,
  normalizePositiveInt64,
  normalizeSignedInt64,
} from '../services/int64';
import {
  getAdminProductById,
  getProductById,
  setProductActive as setRemoteProductActive,
  updateProduct as updateRemoteProduct,
  uploadProductImage,
} from '../services/productService';
import { getStockRefusalMessage, isSoldOut } from '../services/productStock.js';
import { colors } from '../theme/colors';
import { formatCurrency } from '../utils/formatCurrency';

const productMovementTypes = [
  { value: 'all', label: 'Todos' },
  { value: 'ENTRY', label: 'Entradas' },
  { value: 'MANUAL_EXIT', label: 'Saídas' },
  { value: 'ADJUSTMENT', label: 'Ajustes' },
  { value: 'RESERVATION_CONFIRMATION', label: 'Reservas' },
];

function formatInventoryQuantity(value) {
  const normalized = normalizeNonNegativeInt64(value);
  return normalized?.replace(/\B(?=(\d{3})+(?!\d))/g, '.') ?? '—';
}

function formatInventoryDelta(value) {
  const normalized = normalizeSignedInt64(value);
  if (normalized === null) {
    return '—';
  }
  const negative = normalized.startsWith('-');
  const digits = negative ? normalized.slice(1) : normalized;
  return `${negative ? '−' : '+'}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

function formatInventoryTimestamp(value) {
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime())
    ? ''
    : timestamp.toLocaleString('pt-BR');
}

function getInventoryErrorMessage(error) {
  if (error instanceof ApiError) {
    if (error.status === 404) {
      return 'Estoque ainda não registrado para este produto.';
    }
    if (error.status === 401) {
      return 'Sua sessão de administrador expirou. Entre novamente para consultar o estoque.';
    }
    if (error.status === 403) {
      return 'Sua conta não tem autorização para consultar este estoque.';
    }
    return `Não foi possível carregar o estoque (HTTP ${error.status}).`;
  }

  if (error instanceof InvalidInventoryResponseError) {
    return 'A API retornou dados de estoque inválidos ou incompatíveis.';
  }

  if (
    error instanceof Error &&
    (error.message.startsWith('API não configurada.') ||
      error.message.startsWith('Sua sessão não está válida.'))
  ) {
    return error.message;
  }

  return 'Falha de comunicação ao carregar o estoque. Verifique a conexão e tente novamente.';
}

function getInventoryOperationErrorMessage(error, operation) {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return 'Sua sessão de administrador expirou. Entre novamente.';
    }
    if (error.status === 403) {
      return 'Sua conta não tem autorização para esta operação.';
    }
    if (error.status === 404) {
      return 'O registro de estoque não foi encontrado. Atualize os dados antes de continuar.';
    }
    if (error.status === 409) {
      return 'A operação conflita com o saldo atual ou com o tipo do produto. Atualize os dados e revise a operação.';
    }
    if (error.status === 400) {
      return error.message || 'Os dados da operação foram rejeitados pela API.';
    }
    if (error.status === 502 || error.status === 503 || error.status >= 500) {
      return `Não foi possível confirmar a operação de ${operation}. Consulte o saldo e o histórico antes de qualquer nova tentativa.`;
    }
    return `A operação de ${operation} não foi concluída (HTTP ${error.status}).`;
  }

  if (error instanceof InvalidInventoryResponseError) {
    return 'A API retornou dados incompatíveis. A operação não pode ser considerada confirmada.';
  }
  return `Falha de comunicação durante a operação de ${operation}. O resultado pode ser incerto; não repita antes de reconciliar.`;
}

function getMovementTypeLabel(type) {
  const labels = {
    ENTRY: 'Entrada',
    MANUAL_EXIT: 'Saída manual',
    ADJUSTMENT: 'Ajuste',
    RESERVATION_CONFIRMATION: 'Confirmação de reserva',
  };
  return labels[type] ?? type;
}

export function ProductDetailsScreen({ navigation, route }) {
  const { user, token } = useAuth();
  const isAdministrator = user?.role === 'ADMINISTRADOR';
  const isCustomer = user?.role === 'CLIENTE';
  const isAdminOrigin = isAdministrator && route.params?.source === 'admin';
  const { products: catalogProducts, updateProduct: updateCatalogProduct } = useProductCatalog();
  const { products: sellerProducts, updateProduct: updateSellerProduct } = useSellerProducts();
  const productId = route.params?.productId;
  const catalogProduct = isAdminOrigin
    ? null
    : catalogProducts.find((item) => item.id === productId);
  const sellerProduct = isAdminOrigin
    ? null
    : sellerProducts.find((item) => item.id === productId);
  const [apiProduct, setApiProduct] = useState(null);
  const [apiProductAdminOrigin, setApiProductAdminOrigin] = useState(false);
  const [apiLoading, setApiLoading] = useState(false);
  const [apiError, setApiError] = useState('');
  const [selectedImageId, setSelectedImageId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [inventoryState, setInventoryState] = useState(null);
  const [inventoryReloadKey, setInventoryReloadKey] = useState(0);
  const [inventoryMovementState, setInventoryMovementState] = useState(null);
  const [inventoryMovementPage, setInventoryMovementPage] = useState(0);
  const [inventoryMovementReloadKey, setInventoryMovementReloadKey] = useState(0);
  const [movementTypeFilter, setMovementTypeFilter] = useState('all');
  const [movementFromInput, setMovementFromInput] = useState('');
  const [movementToInput, setMovementToInput] = useState('');
  const [appliedMovementFilters, setAppliedMovementFilters] = useState({});
  const [movementFilterError, setMovementFilterError] = useState('');
  const [inventoryOperation, setInventoryOperation] = useState(null);
  const [inventoryOperationError, setInventoryOperationError] = useState('');
  const [isInventoryOperationSaving, setIsInventoryOperationSaving] = useState(false);
  const [inventoryOperationUncertain, setInventoryOperationUncertain] = useState(false);
  const [reconciliationStatus, setReconciliationStatus] = useState('idle');
  const [reconciliationError, setReconciliationError] = useState('');
  const inventoryOperationLock = useRef(false);
  const remoteProduct = apiProduct?.id === String(productId) &&
    apiProductAdminOrigin === isAdminOrigin
    ? apiProduct
    : null;
  const product = catalogProduct ?? sellerProduct ?? remoteProduct;
  const productImages = Array.isArray(product?.images) ? product.images : [];
  const primaryImage = productImages.find((image) => image.isPrimary) ?? productImages[0] ?? null;
  const displayedImage = productImages.find((image) => image.id === selectedImageId) ?? primaryImage;
  const displayedImageSource = displayedImage ? { uri: displayedImage.url } : product?.image;
  const isRemoteProduct = isAdminOrigin || (!catalogProduct && !sellerProduct);
  const isPublicApiProduct = Boolean(remoteProduct) && !isAdminOrigin && isCustomer;
  const isSellerProduct = !catalogProduct && Boolean(sellerProduct);
  const isAdminProductLoaded = Boolean(remoteProduct);
  const adminProductType = remoteProduct?.productType;
  const currentInventoryState = inventoryState?.productId === String(productId)
    ? inventoryState
    : null;
  const inventoryStatus = currentInventoryState?.status ?? 'loading';
  const currentInventoryMovementState = inventoryMovementState?.productId === String(productId)
    ? inventoryMovementState
    : null;
  const [variantId, setVariantId] = useState(product?.variants?.[0]?.id ?? null);
  const [addingToCart, setAddingToCart] = useState(false);
  const [addToCartMessage, setAddToCartMessage] = useState('');
  const [cartConfirmationVisible, setCartConfirmationVisible] = useState(
    Boolean(route.params?.justAdded) && isCustomer && !isAdminOrigin,
  );
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [deactivationModalVisible, setDeactivationModalVisible] = useState(false);
  const [productStatusError, setProductStatusError] = useState('');
  const [isUpdatingProductStatus, setIsUpdatingProductStatus] = useState(false);
  const productStatusLock = useRef(false);
  const {
    addItem,
    items: cartItems,
    itemCount,
    status: cartStatus,
    error: cartError,
    isMutating: isCartMutating,
    reconciliationRequired,
    refreshCart,
  } = useCart();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    let active = true;
    if (catalogProduct || sellerProduct || productId === undefined || productId === null) {
      setApiProduct(null);
      setApiError('');
      setApiLoading(false);
      return () => {
        active = false;
      };
    }

    setApiProduct(null);
    setApiError('');
    setApiLoading(true);
    const fetchProduct = isAdminOrigin
      ? getAdminProductById(productId, token)
      : getProductById(productId);
    fetchProduct
      .then((result) => {
        if (active) {
          setApiProduct(result);
          setApiProductAdminOrigin(isAdminOrigin);
        }
      })
      .catch((loadError) => {
        if (active) {
          setApiError(loadError instanceof Error ? loadError.message : 'Não foi possível carregar o produto.');
        }
      })
      .finally(() => {
        if (active) {
          setApiLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [productId, catalogProduct?.id, sellerProduct?.id, isAdminOrigin, token, reloadKey]);

  useEffect(() => {
    let active = true;

    if (!isAdminOrigin || !isAdminProductLoaded) {
      setInventoryState(null);
      return () => {
        active = false;
      };
    }

    const requestedProductId = String(productId);
    if (typeof token !== 'string' || !token.trim()) {
      setInventoryState({
        productId: requestedProductId,
        status: 'error',
        message: 'Sua sessão não está válida. Entre novamente como administrador.',
      });
      return () => {
        active = false;
      };
    }

    setInventoryState({ productId: requestedProductId, status: 'loading' });
    getProductInventory(productId, adminProductType, token)
      .then((inventory) => {
        if (active) {
          setInventoryState({
            productId: requestedProductId,
            status: 'success',
            inventory,
          });
        }
      })
      .catch((error) => {
        if (active) {
          setInventoryState({
            productId: requestedProductId,
            status: 'error',
            httpStatus: error instanceof ApiError ? error.status : null,
            message: getInventoryErrorMessage(error),
          });
        }
      });

    return () => {
      active = false;
    };
  }, [
    isAdminOrigin,
    isAdminProductLoaded,
    productId,
    adminProductType,
    token,
    inventoryReloadKey,
  ]);

  useEffect(() => {
    let active = true;
    const requestedProductId = String(productId);
    if (
      !isAdminOrigin ||
      !isAdminProductLoaded ||
      !token ||
      currentInventoryState?.status !== 'success'
    ) {
      setInventoryMovementState(null);
      return () => {
        active = false;
      };
    }

    setInventoryMovementState({
      productId: requestedProductId,
      status: 'loading',
    });
    listProductInventoryMovements(productId, token, {
      ...appliedMovementFilters,
      page: inventoryMovementPage,
      size: 5,
    })
      .then((result) => {
        if (active) {
          setInventoryMovementState({
            productId: requestedProductId,
            status: 'success',
            ...result,
          });
        }
      })
      .catch((error) => {
        if (active) {
          setInventoryMovementState({
            productId: requestedProductId,
            status: 'error',
            message: getInventoryErrorMessage(error),
          });
        }
      });

    return () => {
      active = false;
    };
  }, [
    isAdminOrigin,
    isAdminProductLoaded,
    productId,
    token,
    currentInventoryState?.status,
    appliedMovementFilters,
    inventoryMovementPage,
    inventoryMovementReloadKey,
  ]);

  useEffect(() => {
    if (!inventoryOperationUncertain || reconciliationStatus === 'done') {
      return undefined;
    }

    return navigation.addListener('beforeRemove', (event) => {
      event.preventDefault();
    });
  }, [navigation, inventoryOperationUncertain, reconciliationStatus]);

  const variant = product?.variants?.find((item) => item.id === variantId)
    ?? product?.variants?.[0]
    ?? null;
  const availableProducts = useMemo(
    () => (isRemoteProduct ? [] : getAvailableProducts(catalogProducts)),
    [catalogProducts, isRemoteProduct],
  );
  const similarProducts = useMemo(
    () => availableProducts
      .filter((item) => item.id !== product?.id && item.category === product?.category)
      .slice(0, 20),
    [availableProducts, product?.category, product?.id],
  );
  const otherProducts = useMemo(
    () => availableProducts
      .filter((item) => item.category !== product?.category)
      .slice(0, 20),
    [availableProducts, product?.category],
  );

  useEffect(() => {
    setVariantId(product?.variants?.[0]?.id ?? null);
    setCartConfirmationVisible(Boolean(route.params?.justAdded) && isCustomer && !isAdminOrigin);
    setAddToCartMessage('');
  }, [product?.id, route.params?.justAdded, isCustomer, isAdminOrigin]);

  useEffect(() => {
    setSelectedImageId(primaryImage?.id ?? null);
  }, [product?.id, product?.images, primaryImage?.id]);

  useEffect(() => {
    if (isAdministrator && route.params?.editOnOpen) {
      setEditModalVisible(true);
      navigation.setParams({ editOnOpen: false });
    }
  }, [isAdministrator, navigation, route.params?.editOnOpen]);

  if (
    isRemoteProduct &&
    productId !== undefined &&
    productId !== null &&
    !remoteProduct
  ) {
    return (
      <View style={styles.notFound}>
        {apiLoading || !apiError ? (
          <>
            <ActivityIndicator color={colors.forest} />
            <Text style={styles.stateText}>Carregando produto...</Text>
          </>
        ) : (
          <>
            <Text style={styles.notFoundText}>Não foi possível carregar o produto.</Text>
            <Text style={styles.stateText}>{apiError}</Text>
            <Pressable onPress={() => setReloadKey((key) => key + 1)}>
              <Text style={styles.backLink}>Tentar novamente</Text>
            </Pressable>
          </>
        )}
        <Pressable onPress={() => navigation.goBack()}>
          <Text style={styles.backLink}>Voltar</Text>
        </Pressable>
      </View>
    );
  }

  if (!product) {
    return (
      <View style={styles.notFound}>
        <Text style={styles.notFoundText}>Produto não encontrado.</Text>
        <Pressable onPress={() => navigation.goBack()}>
          <Text style={styles.backLink}>Voltar</Text>
        </Pressable>
      </View>
    );
  }

  const unitPrice = getProductPrice(product, variant);
  // Na visão administrativa, o saldo consultado no inventário é mais recente
  // que o retrato recebido junto com o produto.
  const adminInventory = isAdminOrigin && inventoryStatus === 'success'
    ? currentInventoryState.inventory
    : null;
  const soldOut = adminInventory
    ? normalizeNonNegativeInt64(adminInventory.availableQuantity) === '0'
    : isSoldOut(product);
  const cartItemForProduct = cartItems.find((item) => item.productId === String(product.id));
  const isOutOfStock = soldOut ||
    normalizeNonNegativeInt64(cartItemForProduct?.availableQuantity) === '0';
  const nextCartQuantity = product.productType === 'SINGLE_UNIT'
    ? 1
    : (cartItemForProduct?.quantity ?? 0) + 1;
  const isAtStockLimit = !isOutOfStock &&
    Boolean(getStockRefusalMessage(product, nextCartQuantity));
  const canAddToCart = isPublicApiProduct &&
    product.active !== false &&
    !isOutOfStock &&
    !isAtStockLimit &&
    cartStatus === 'ready' &&
    !isCartMutating &&
    !reconciliationRequired &&
    !addingToCart;

  async function handleAdd() {
    if (!isPublicApiProduct || isOutOfStock || isAtStockLimit || addingToCart || isCartMutating) {
      return;
    }

    setAddingToCart(true);
    setAddToCartMessage('');
    try {
      const result = await addItem(product, null, 1);
      if (result?.ok) {
        setCartConfirmationVisible(true);
      } else {
        setAddToCartMessage(result?.message ?? 'Não foi possível adicionar. Tente novamente.');
      }
    } catch (error) {
      setAddToCartMessage(
        error instanceof Error ? error.message : 'Não foi possível adicionar. Tente novamente.',
      );
    } finally {
      setAddingToCart(false);
    }
  }

  async function handleSaveEdits(editedProduct, imageAssets, onImageUploaded) {
    if (isRemoteProduct) {
      for (const imageAsset of imageAssets ?? []) {
        await uploadProductImage(product.id, imageAsset, token);
        onImageUploaded?.(imageAsset);
      }
      await updateRemoteProduct(product.id, editedProduct, token);
      setEditModalVisible(false);
      setCartConfirmationVisible(false);
      setReloadKey((key) => key + 1);
      return;
    }

    const updates = { ...editedProduct };
    if (product.variants?.length && variant) {
      updates.variants = product.variants.map((item) => (
        item.id === variant.id ? { ...item, price: editedProduct.price } : item
      ));
    }

    const updateProduct = isSellerProduct ? updateSellerProduct : updateCatalogProduct;
    if (!updateProduct(product.id, updates)) {
      throw new Error('O produto não foi encontrado no catálogo.');
    }

    setEditModalVisible(false);
    setCartConfirmationVisible(false);
  }

  async function updateProductStatus(active) {
    if (productStatusLock.current) {
      return false;
    }

    productStatusLock.current = true;
    setIsUpdatingProductStatus(true);
    setProductStatusError('');

    try {
      if (isRemoteProduct) {
        const updatedProduct = await setRemoteProductActive(product.id, active, token);
        setApiProduct((currentProduct) => (
          currentProduct?.id === String(product.id)
            ? { ...currentProduct, active: updatedProduct.active }
            : currentProduct
        ));
      } else {
        const updateProduct = isSellerProduct ? updateSellerProduct : updateCatalogProduct;
        if (!updateProduct(product.id, { active })) {
          setProductStatusError('Não foi possível atualizar o produto. Tente novamente.');
          return false;
        }
      }

      setCartConfirmationVisible(false);
      return true;
    } catch (error) {
      if (isRemoteProduct) {
        throw error;
      }
      setProductStatusError(
        error instanceof Error ? error.message : 'Não foi possível atualizar o produto.',
      );
      return false;
    } finally {
      productStatusLock.current = false;
      setIsUpdatingProductStatus(false);
    }
  }

  async function toggleProductStatus() {
    if (product.active === false) {
      try {
        await updateProductStatus(true);
      } catch (error) {
        setProductStatusError(error?.status === 409
          ? 'Não é possível reativar este produto enquanto a categoria ou subcategoria estiver inativa.'
          : error instanceof Error
            ? error.message
            : 'Não foi possível ativar o produto.');
      }
      return;
    }

    setProductStatusError('');
    setDeactivationModalVisible(true);
  }

  async function confirmProductDeactivation() {
    if (!await updateProductStatus(false)) {
      return false;
    }

    setDeactivationModalVisible(false);
    return true;
  }

  function openInventoryOperation(operation) {
    if (
      !isAdminOrigin ||
      (currentInventoryState?.status !== 'success' && operation !== 'registration') ||
      inventoryOperationUncertain ||
      inventoryOperationLock.current
    ) {
      return;
    }

    setInventoryOperationError('');
    setInventoryOperation(operation);
  }

  async function confirmInventoryOperation(operation, payload) {
    if (
      inventoryOperationLock.current ||
      inventoryOperationUncertain ||
      !isAdminOrigin ||
      typeof token !== 'string' ||
      !token.trim()
    ) {
      return { ok: false };
    }

    const operationKeys = {
      registration: 'inventoryRegistration',
      entry: 'inventoryEntry',
      exit: 'inventoryExit',
      adjustment: 'inventoryAdjustment',
      threshold: 'inventoryThreshold',
    };
    inventoryOperationLock.current = true;
    setIsInventoryOperationSaving(true);
    setInventoryOperationError('');

    try {
      let updatedInventory;
      if (operation === 'registration') {
        updatedInventory = await registerProductInventory(
          productId,
          adminProductType,
          token,
        );
      } else if (operation === 'entry') {
        updatedInventory = await registerInventoryEntry(
          productId,
          adminProductType,
          payload.quantity,
          payload.reason,
          token,
        );
      } else if (operation === 'exit') {
        updatedInventory = await registerInventoryExit(
          productId,
          adminProductType,
          payload.quantity,
          payload.reason,
          token,
        );
      } else if (operation === 'adjustment') {
        updatedInventory = await adjustProductInventory(
          productId,
          adminProductType,
          payload.newQuantity,
          payload.reason,
          token,
        );
      } else {
        updatedInventory = await setLowStockThreshold(
          productId,
          adminProductType,
          payload.threshold,
          token,
        );
      }

      setInventoryState({
        productId: String(productId),
        status: 'success',
        inventory: updatedInventory,
      });
      setInventoryOperationError('');
      setInventoryOperationUncertain(false);
      if (['entry', 'exit', 'adjustment'].includes(operation)) {
        setInventoryMovementPage(0);
        setInventoryMovementReloadKey((key) => key + 1);
      }
      return { ok: true };
    } catch (error) {
      const isDefinitiveRejection = error instanceof ApiError &&
        isDefinitiveMutationStatus(error.status, operationKeys[operation]);
      setInventoryOperationError(getInventoryOperationErrorMessage(error, operation));
      if (!isDefinitiveRejection) {
        setInventoryOperationUncertain(true);
        setReconciliationStatus('idle');
        setReconciliationError('');
      }
      return { ok: false, uncertain: !isDefinitiveRejection };
    } finally {
      inventoryOperationLock.current = false;
      setIsInventoryOperationSaving(false);
    }
  }

  async function reconcileInventoryOperation() {
    if (reconciliationStatus === 'loading') {
      return;
    }
    setReconciliationStatus('loading');
    setReconciliationError('');

    try {
      const inventory = await getProductInventory(productId, adminProductType, token);
      setInventoryState({
        productId: String(productId),
        status: 'success',
        inventory,
      });
      const movements = await listProductInventoryMovements(productId, token, {
        page: 0,
        size: 5,
      });
      setInventoryMovementPage(0);
      setInventoryMovementState({
        productId: String(productId),
        status: 'success',
        ...movements,
      });
      setInventoryMovementReloadKey((key) => key + 1);
      setReconciliationStatus('done');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setInventoryState({
          productId: String(productId),
          status: 'error',
          httpStatus: 404,
          message: getInventoryErrorMessage(error),
        });
        setInventoryMovementState(null);
        setReconciliationStatus('done');
        return;
      }
      setReconciliationError(getInventoryErrorMessage(error));
      setReconciliationStatus('error');
    }
  }

  function finishInventoryReconciliation() {
    if (reconciliationStatus !== 'done') {
      return;
    }
    setInventoryOperationUncertain(false);
    setInventoryOperationError('');
    setInventoryOperation(null);
    setReconciliationStatus('idle');
    setReconciliationError('');
  }

  function applyProductMovementFilters() {
    if (movementFromInput && (
      Number.isNaN(Date.parse(movementFromInput)) ||
      !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(movementFromInput)
    )) {
      setMovementFilterError('A data inicial deve usar o formato ISO-8601.');
      return;
    }
    if (movementToInput && (
      Number.isNaN(Date.parse(movementToInput)) ||
      !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(movementToInput)
    )) {
      setMovementFilterError('A data final deve usar o formato ISO-8601.');
      return;
    }

    setMovementFilterError('');
    setInventoryMovementPage(0);
    setAppliedMovementFilters({
      movementType: movementTypeFilter === 'all' ? undefined : movementTypeFilter,
      from: movementFromInput.trim() || undefined,
      to: movementToInput.trim() || undefined,
    });
  }

  async function handleAddRecommendation(recommendedProduct) {
    try {
      const result = await addItem(recommendedProduct);
      if (!result?.ok) {
        Alert.alert('Não foi possível adicionar', result?.message ?? 'Tente novamente.');
      }
    } catch (error) {
      Alert.alert(
        'Não foi possível adicionar',
        error instanceof Error ? error.message : 'Tente novamente.',
      );
    }
  }

  function openProduct(recommendedProduct) {
    navigation.navigate('ProductDetails', { productId: recommendedProduct.id });
  }

  function openProductEditor(recommendedProduct) {
    navigation.navigate('ProductDetails', {
      productId: recommendedProduct.id,
      editOnOpen: true,
    });
  }

  return (
    <View style={styles.screen}>
      <ScrollView showsVerticalScrollIndicator={false}>
        <View style={[styles.artwork, { backgroundColor: product.backdrop || colors.surfaceMuted }]}>
          <ProductImage
            source={displayedImageSource}
            style={styles.productImage}
            fallbackEmoji={product.emoji || '🧉'}
            accessibilityLabel={product.name}
          />
          <Pressable onPress={() => navigation.goBack()} style={[styles.backButton, { top: insets.top + 12 }]}>
            <Ionicons name="arrow-back" size={21} color={colors.forest} />
          </Pressable>
          {product.type === 'UNITÁRIO' ? (
            <View style={styles.uniqueTag}>
              <Text style={styles.uniqueText}>PEÇA ÚNICA</Text>
            </View>
          ) : null}
        </View>
        {productImages.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.productImageGallery}
            accessibilityLabel="Imagens do produto"
          >
            {productImages.map((image, index) => (
              <Pressable
                key={image.id}
                accessibilityRole="button"
                accessibilityLabel={`${image.isPrimary ? 'Imagem principal' : `Imagem ${index + 1}`} do produto`}
                accessibilityState={{ selected: image.id === displayedImage?.id }}
                onPress={() => setSelectedImageId(image.id)}
                style={[
                  styles.productImageThumbnail,
                  image.id === displayedImage?.id && styles.productImageThumbnailSelected,
                ]}
              >
                <ProductImage
                  source={{ uri: image.url }}
                  style={styles.productImageThumbnailImage}
                  resizeMode="cover"
                  accessibilityLabel={`${product.name} - imagem ${index + 1}`}
                />
                {image.isPrimary ? (
                  <Text style={styles.primaryImageLabel}>Principal</Text>
                ) : null}
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        <View style={styles.content}>
          <Text style={styles.category}>
            {(product.categoryName || getCategoryLabel(product.category)).toUpperCase()}
          </Text>
          <Text style={styles.name}>{product.name}</Text>
          {product.brand || product.model ? (
            <Text style={styles.metadata}>
              {[product.brand, product.model].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          <Text style={styles.price}>{formatCurrency(unitPrice)}</Text>
          {!isRemoteProduct ? (
            <Text style={styles.demoPriceLabel}>Preço demonstrativo</Text>
          ) : null}
          <Text style={styles.description}>{product.description}</Text>

          {product.variants?.length ? (
            <View style={styles.options}>
              <Text style={styles.optionTitle}>Acabamento</Text>
              <View style={styles.variantList}>
                {product.variants.map((item) => {
                  const selected = variant?.id === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => {
                        setVariantId(item.id);
                      }}
                      style={[styles.variant, selected && styles.variantSelected]}
                    >
                      <Text style={[styles.variantText, selected && styles.variantTextSelected]}>
                        {item.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {isRemoteProduct ? (
            <View style={styles.availability}>
              <Ionicons
                name={product.active === false || soldOut ? 'close-circle' : 'checkmark-circle'}
                size={17}
                color={product.active === false || soldOut ? colors.danger : colors.forestLight}
              />
              <Text style={[
                styles.availabilityText,
                (product.active === false || soldOut) && styles.unavailableText,
              ]}>
                {product.active === false
                  ? 'Produto desativado'
                  : soldOut
                    ? 'Esgotado: sem unidades disponíveis no momento.'
                    : 'Produto ativo no catálogo'}
              </Text>
            </View>
          ) : (
            <View style={styles.availability}>
              <Ionicons name="information-circle-outline" size={17} color={colors.muted} />
              <Text style={[styles.availabilityText, styles.demoAvailabilityText]}>
                Produto demonstrativo fora do catálogo persistente.
              </Text>
            </View>
          )}
          <Text style={styles.typeDescription}>
            {product.type === 'UNITÁRIO'
              ? 'Peça individual: quantidade limitada a 1 unidade.'
              : 'Produto por quantidade. Disponibilidade sujeita à confirmação.'}
          </Text>

          {isAdminOrigin ? (
            <View style={styles.inventorySection}>
              <View style={styles.inventoryCard}>
                <Text style={[styles.optionTitle, styles.inventoryTitle]}>Estoque</Text>
                {inventoryStatus === 'loading' ? (
                  <View style={styles.inventoryState}>
                    <ActivityIndicator color={colors.forest} />
                    <Text style={styles.inventoryStateText}>Carregando estoque...</Text>
                  </View>
                ) : inventoryStatus === 'error' ? (
                  <View style={styles.inventoryState}>
                    <Text style={styles.inventoryErrorText}>
                      {currentInventoryState.message}
                    </Text>
                    {currentInventoryState.httpStatus === 404 ? (
                      <AppButton
                        title="Registrar no inventário"
                        onPress={() => openInventoryOperation('registration')}
                        style={styles.inventoryActionButton}
                      />
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setInventoryReloadKey((key) => key + 1)}
                      style={styles.inventoryRetry}
                    >
                      <Text style={styles.inventoryRetryText}>
                        {currentInventoryState.httpStatus === 404
                          ? 'Consultar novamente'
                          : 'Tentar novamente'}
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <>
                    {[
                      ['Quantidade física', currentInventoryState.inventory.quantityOnHand],
                      ['Quantidade reservada', currentInventoryState.inventory.quantityReserved],
                      ['Quantidade disponível', currentInventoryState.inventory.availableQuantity],
                      ['Limite de estoque baixo', currentInventoryState.inventory.lowStockThreshold],
                    ].map(([label, value]) => (
                      <View key={label} style={styles.inventoryRow}>
                        <Text style={styles.inventoryLabel}>{label}</Text>
                        <Text style={styles.inventoryValue}>
                          {formatInventoryQuantity(value)}
                        </Text>
                      </View>
                    ))}
                    <View
                      style={[
                        styles.inventoryLowStock,
                        currentInventoryState.inventory.lowStock
                          ? styles.inventoryLowStockActive
                          : styles.inventoryLowStockNormal,
                      ]}
                    >
                      <Ionicons
                        name={currentInventoryState.inventory.lowStock
                          ? 'warning-outline'
                          : 'checkmark-circle-outline'}
                        size={16}
                        color={currentInventoryState.inventory.lowStock
                          ? colors.danger
                          : colors.forest}
                      />
                      <Text
                        style={[
                          styles.inventoryLowStockText,
                          currentInventoryState.inventory.lowStock
                            ? styles.inventoryLowStockTextActive
                            : styles.inventoryLowStockTextNormal,
                        ]}
                      >
                        {currentInventoryState.inventory.lowStock
                          ? 'Estoque baixo'
                          : 'Sem alerta de estoque baixo'}
                      </Text>
                    </View>
                    {formatInventoryTimestamp(currentInventoryState.inventory.updatedAt) ? (
                      <Text style={styles.inventoryUpdatedAt}>
                        Atualizado em {formatInventoryTimestamp(currentInventoryState.inventory.updatedAt)}
                      </Text>
                    ) : null}
                    <View style={styles.inventoryActions}>
                      {[
                        ['entry', 'Entrada', 'add-circle-outline'],
                        ['exit', 'Saída manual', 'remove-circle-outline'],
                        ['adjustment', 'Ajustar saldo', 'options-outline'],
                        ['threshold', 'Limite baixo', 'warning-outline'],
                      ].map(([operation, title, icon]) => (
                        <AppButton
                          key={operation}
                          title={title}
                          variant="outline"
                          size="small"
                          icon={icon}
                          disabled={inventoryOperationUncertain || isInventoryOperationSaving}
                          onPress={() => openInventoryOperation(operation)}
                          style={styles.inventoryActionButton}
                          textStyle={styles.inventoryActionText}
                        />
                      ))}
                    </View>
                  </>
                )}
              </View>
              {inventoryStatus === 'success' ? (
                <View style={styles.inventoryMovementsCard}>
                  <Text style={styles.inventoryMovementTitle}>Histórico de movimentações</Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.inventoryMovementFilters}
                  >
                    {productMovementTypes.map((option) => (
                      <Pressable
                        key={option.value}
                        accessibilityRole="button"
                        accessibilityState={{ selected: movementTypeFilter === option.value }}
                        onPress={() => setMovementTypeFilter(option.value)}
                        style={[
                          styles.inventoryMovementFilter,
                          movementTypeFilter === option.value && styles.inventoryMovementFilterSelected,
                        ]}
                      >
                        <Text style={[
                          styles.inventoryMovementFilterText,
                          movementTypeFilter === option.value && styles.inventoryMovementFilterTextSelected,
                        ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  <View style={styles.inventoryMovementDates}>
                    <TextInput
                      accessibilityLabel="Data inicial das movimentações ISO-8601"
                      onChangeText={setMovementFromInput}
                      placeholder="De: 2026-11-20T00:00:00Z"
                      style={[styles.inventoryMovementInput, styles.inventoryMovementDateInput]}
                      value={movementFromInput}
                    />
                    <TextInput
                      accessibilityLabel="Data final das movimentações ISO-8601"
                      onChangeText={setMovementToInput}
                      placeholder="Até: 2026-11-20T23:59:59Z"
                      style={[styles.inventoryMovementInput, styles.inventoryMovementDateInput]}
                      value={movementToInput}
                    />
                  </View>
                  {movementFilterError ? (
                    <Text style={styles.inventoryErrorText}>{movementFilterError}</Text>
                  ) : null}
                  <AppButton
                    title="Filtrar histórico"
                    size="small"
                    onPress={applyProductMovementFilters}
                    style={styles.applyMovementFilters}
                  />

                  {!currentInventoryMovementState ||
                    currentInventoryMovementState.status === 'loading' ? (
                      <View style={styles.inventoryState}>
                        <ActivityIndicator color={colors.forest} />
                        <Text style={styles.inventoryStateText}>Carregando movimentações...</Text>
                      </View>
                    ) : currentInventoryMovementState.status === 'error' ? (
                      <View style={styles.inventoryState}>
                        <Text style={styles.inventoryErrorText}>
                          {currentInventoryMovementState.message}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setInventoryMovementReloadKey((key) => key + 1)}
                          style={styles.inventoryRetry}
                        >
                          <Text style={styles.inventoryRetryText}>Tentar carregar histórico</Text>
                        </Pressable>
                      </View>
                    ) : currentInventoryMovementState.items.length === 0 ? (
                      <Text style={styles.noInventoryMovements}>
                        Nenhuma movimentação encontrada para os filtros selecionados.
                      </Text>
                    ) : (
                      <>
                        {currentInventoryMovementState.items.map((movement) => (
                          <View key={String(movement.id)} style={styles.inventoryMovementRow}>
                            <View style={styles.inventoryMovementCopy}>
                              <Text style={styles.inventoryMovementLabel}>
                                {getMovementTypeLabel(movement.movementType)}
                                {' · '}
                                {formatInventoryTimestamp(movement.createdAt)}
                              </Text>
                              <Text style={styles.inventoryMovementReason}>
                                {movement.reason?.trim() || 'Sem motivo informado'}
                              </Text>
                            </View>
                            <Text style={[
                              styles.inventoryMovementDelta,
                              normalizeSignedInt64(movement.quantityDelta)?.startsWith('-')
                                ? styles.inventoryMovementDeltaNegative
                                : styles.inventoryMovementDeltaPositive,
                            ]}
                            >
                              {formatInventoryDelta(movement.quantityDelta)}
                            </Text>
                          </View>
                        ))}
                        {currentInventoryMovementState.totalPages > 1 ? (
                          <View style={styles.inventoryMovementPagination}>
                            <Pressable
                              accessibilityRole="button"
                              disabled={currentInventoryMovementState.page === 0}
                              onPress={() => setInventoryMovementPage((page) => Math.max(0, page - 1))}
                            >
                              <Text style={styles.inventoryMovementPageButton}>Anterior</Text>
                            </Pressable>
                            <Text style={styles.inventoryMovementPageLabel}>
                              {currentInventoryMovementState.page + 1} / {currentInventoryMovementState.totalPages}
                            </Text>
                            <Pressable
                              accessibilityRole="button"
                              disabled={currentInventoryMovementState.page + 1 >= currentInventoryMovementState.totalPages}
                              onPress={() => setInventoryMovementPage((page) => page + 1)}
                            >
                              <Text style={styles.inventoryMovementPageButton}>Próxima</Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </>
                    )}
                </View>
              ) : null}
            </View>
          ) : null}

          {!isRemoteProduct && isCustomer ? (
            <Text style={styles.demoCartNotice}>
              Produtos demonstrativos e variantes locais não podem ser adicionados à sacola persistente.
            </Text>
          ) : null}
        </View>

        {!isRemoteProduct && similarProducts.length > 0 ? (
          <View style={styles.recommendationSection}>
            <SectionTitle title="Produtos parecidos" />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.recommendationList}
            >
              {similarProducts.map((item) => (
                <ProductCard
                  key={item.id}
                  product={item}
                  layout="compact"
                  onPress={() => openProduct(item)}
                  onAddToCart={() => handleAddRecommendation(item)}
                  onEdit={() => openProductEditor(item)}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}

        {!isRemoteProduct && otherProducts.length > 0 ? (
          <View style={styles.recommendationSection}>
            <SectionTitle title="Você também pode gostar" />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.recommendationList}
            >
              {otherProducts.map((item) => (
                <ProductCard
                  key={item.id}
                  product={item}
                  layout="compact"
                  onPress={() => openProduct(item)}
                  onAddToCart={() => handleAddRecommendation(item)}
                  onEdit={() => openProductEditor(item)}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}
      </ScrollView>

      {isAdministrator ? (
        <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 14) }]}>
          <ProductAdminActions
            active={product.active !== false}
            error={productStatusError}
            isUpdating={isUpdatingProductStatus}
            onEdit={() => setEditModalVisible(true)}
            onToggleActive={toggleProductStatus}
          />
        </View>
      ) : isPublicApiProduct && !cartConfirmationVisible ? (
        <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 14) }]}>
          <View>
            <Text style={styles.totalLabel}>Valor unitário</Text>
            <Text style={styles.total}>{formatCurrency(unitPrice)}</Text>
            {isOutOfStock ? (
              <Text accessibilityRole="alert" style={styles.cartActionError}>
                Produto esgotado.
              </Text>
            ) : isAtStockLimit ? (
              <Text accessibilityRole="alert" style={styles.cartActionError}>
                Todas as unidades disponíveis já estão na sacola.
              </Text>
            ) : addToCartMessage && addToCartMessage !== cartError ? (
              <Text accessibilityRole="alert" style={styles.cartActionError}>
                {addToCartMessage}
              </Text>
            ) : null}
            {cartError ? (
              <>
                <Text style={styles.cartActionError}>{cartError}</Text>
                <Pressable onPress={refreshCart} accessibilityRole="button">
                  <Text style={styles.cartRetryText}>Tentar atualizar a sacola</Text>
                </Pressable>
              </>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={!canAddToCart}
            onPress={handleAdd}
            style={[styles.addButton, !canAddToCart && styles.disabledButton]}
          >
            {addingToCart || isCartMutating || ['loading', 'refreshing'].includes(cartStatus) ? (
              <ActivityIndicator size="small" color={colors.white} />
            ) : (
              <Ionicons name="bag-add-outline" size={18} color={colors.white} />
            )}
            <Text style={styles.addButtonText}>
              {addingToCart || isCartMutating
                ? 'Adicionando...'
                : isOutOfStock
                  ? 'Esgotado'
                  : ['loading', 'refreshing', 'idle'].includes(cartStatus)
                    ? 'Carregando sacola...'
                    : isAtStockLimit
                      ? 'Limite atingido'
                      : 'Adicionar ao carrinho'}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {isPublicApiProduct ? (
        <CartAddedBar
          visible={cartConfirmationVisible}
          itemCount={itemCount}
          onClose={() => setCartConfirmationVisible(false)}
          onContinue={() => { setCartConfirmationVisible(false); navigation.navigate('MainTabs', { screen: 'Carrinho' }); }}
        />
      ) : null}
      {isAdministrator ? (
        <>
          <ProductEditModal
            visible={editModalVisible}
            product={product}
            price={isRemoteProduct ? (product.originalPrice ?? unitPrice) : unitPrice}
            currency={product.currency || 'BRL'}
            remote={isRemoteProduct}
            onClose={() => setEditModalVisible(false)}
            onSave={handleSaveEdits}
          />
          <ProductDeactivationModal
            visible={deactivationModalVisible}
            onCancel={() => setDeactivationModalVisible(false)}
            onConfirm={confirmProductDeactivation}
          />
          {isAdminOrigin ? (
            <InventoryOperationModal
              visible={Boolean(inventoryOperation)}
              operation={inventoryOperation}
              inventory={currentInventoryState?.inventory ?? {}}
              productType={adminProductType}
              isSaving={isInventoryOperationSaving}
              error={inventoryOperationError}
              uncertain={inventoryOperationUncertain}
              reconciliationStatus={reconciliationStatus}
              reconciliationError={reconciliationError}
              onCancel={() => {
                if (!inventoryOperationUncertain) {
                  setInventoryOperation(null);
                  setInventoryOperationError('');
                }
              }}
              onConfirm={confirmInventoryOperation}
              onReconcile={reconcileInventoryOperation}
              onFinishReconciliation={finishInventoryReconciliation}
              onClearError={() => setInventoryOperationError('')}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  artwork: { height: 330, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  productImage: { width: '100%', height: '100%' },
  productImageGallery: { gap: 9, paddingHorizontal: 18, paddingVertical: 11 },
  productImageThumbnail: {
    width: 70,
    height: 70,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: 'transparent',
    overflow: 'hidden',
    position: 'relative',
  },
  productImageThumbnailSelected: { borderColor: colors.forest },
  productImageThumbnailImage: { width: '100%', height: '100%' },
  primaryImageLabel: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    color: colors.white,
    backgroundColor: 'rgba(0, 0, 0, 0.68)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 2,
    fontSize: 7,
    fontWeight: '700',
  },
  backButton: {
    position: 'absolute',
    top: 12,
    left: 20,
    width: 43,
    height: 43,
    borderRadius: 15,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  uniqueTag: {
    position: 'absolute',
    bottom: 22,
    borderRadius: 20,
    paddingHorizontal: 13,
    paddingVertical: 7,
    backgroundColor: colors.surface,
  },
  uniqueText: { color: colors.forest, fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  content: { padding: 18, paddingBottom: 30 },
  category: { color: colors.clay, fontSize: 10, fontWeight: '800', letterSpacing: 1.3 },
  name: { color: colors.ink, fontSize: 27, fontWeight: '800', marginTop: 7 },
  metadata: { color: colors.muted, fontSize: 12, marginTop: 6 },
  price: { color: colors.forest, fontSize: 21, fontWeight: '800', marginTop: 8 },
  demoPriceLabel: { color: colors.muted, fontSize: 10, marginTop: 2 },
  description: { color: colors.muted, fontSize: 14, lineHeight: 22, marginTop: 13 },
  options: { marginTop: 23 },
  optionTitle: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  variantList: { flexDirection: 'row', gap: 9, marginTop: 11 },
  variant: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 13,
    backgroundColor: colors.surface,
    paddingHorizontal: 15,
    paddingVertical: 10,
  },
  variantSelected: { borderColor: colors.forest, backgroundColor: colors.sage },
  variantText: { color: colors.ink, fontSize: 12, fontWeight: '600' },
  variantTextSelected: { color: colors.forest, fontWeight: '800' },
  availability: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 22 },
  availabilityText: { color: colors.forestLight, fontSize: 12, fontWeight: '700' },
  unavailableText: { color: colors.danger },
  demoAvailabilityText: { color: colors.muted },
  demoCartNotice: {
    color: colors.mutedStrong,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 14,
    padding: 11,
    borderRadius: 12,
    backgroundColor: colors.surfaceMuted,
  },
  typeDescription: { color: colors.muted, fontSize: 11, marginTop: 6 },
  inventorySection: { marginTop: 24 },
  inventoryCard: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: 14,
  },
  inventoryTitle: { marginBottom: 8 },
  inventoryState: { alignItems: 'center', paddingVertical: 8 },
  inventoryStateText: { color: colors.muted, fontSize: 12, marginTop: 9 },
  inventoryErrorText: { color: colors.danger, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  inventoryRetry: { paddingVertical: 10, paddingHorizontal: 12 },
  inventoryRetryText: { color: colors.forest, fontSize: 12, fontWeight: '800' },
  inventoryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  inventoryLabel: { color: colors.mutedStrong, fontSize: 12, flex: 1, marginRight: 12 },
  inventoryValue: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  inventoryLowStock: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginTop: 12,
  },
  inventoryLowStockActive: { backgroundColor: colors.clayLight },
  inventoryLowStockNormal: { backgroundColor: colors.sage },
  inventoryLowStockText: { fontSize: 11, fontWeight: '700' },
  inventoryLowStockTextActive: { color: colors.danger },
  inventoryLowStockTextNormal: { color: colors.forest },
  inventoryUpdatedAt: { color: colors.muted, fontSize: 10, marginTop: 12 },
  inventoryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 16,
  },
  inventoryActionButton: { flexGrow: 1, flexBasis: '47%', minHeight: 40 },
  inventoryActionText: { fontSize: 9 },
  inventoryMovementsCard: {
    marginTop: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: 14,
  },
  inventoryMovementTitle: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  inventoryMovementFilters: { flexDirection: 'row', gap: 7, paddingVertical: 12 },
  inventoryMovementFilter: {
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
  },
  inventoryMovementFilterSelected: {
    borderColor: colors.forest,
    backgroundColor: colors.sage,
  },
  inventoryMovementFilterText: { color: colors.mutedStrong, fontSize: 10, fontWeight: '700' },
  inventoryMovementFilterTextSelected: { color: colors.forest },
  inventoryMovementDates: { flexDirection: 'row', gap: 8 },
  inventoryMovementInput: {
    minHeight: 40,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingHorizontal: 9,
    color: colors.ink,
    backgroundColor: colors.surface,
    fontSize: 9,
  },
  inventoryMovementDateInput: { flex: 1, minWidth: 0 },
  applyMovementFilters: { alignSelf: 'flex-start', minHeight: 36, marginTop: 8 },
  noInventoryMovements: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    paddingVertical: 18,
  },
  inventoryMovementRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingVertical: 11,
  },
  inventoryMovementCopy: { flex: 1 },
  inventoryMovementLabel: { color: colors.ink, fontSize: 11, fontWeight: '700' },
  inventoryMovementReason: { color: colors.muted, fontSize: 10, lineHeight: 15, marginTop: 3 },
  inventoryMovementDelta: { fontSize: 14, fontWeight: '800' },
  inventoryMovementDeltaPositive: { color: colors.forest },
  inventoryMovementDeltaNegative: { color: colors.danger },
  inventoryMovementPagination: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 10,
  },
  inventoryMovementPageButton: { color: colors.forest, fontSize: 11, fontWeight: '800', padding: 6 },
  inventoryMovementPageLabel: { color: colors.muted, fontSize: 10, fontWeight: '700' },
  recommendationSection: { marginTop: 24, marginBottom: 8 },
  recommendationList: { paddingHorizontal: 18, gap: 12, paddingBottom: 8 },
  bottomBar: {
    paddingHorizontal: 18,
    paddingTop: 13,
    paddingBottom: 14,
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  totalLabel: { color: colors.muted, fontSize: 10 },
  total: { color: colors.forest, fontSize: 19, fontWeight: '800', marginTop: 2 },
  cartActionError: { color: colors.danger, fontSize: 9, lineHeight: 13, maxWidth: 170, marginTop: 3 },
  cartRetryText: { color: colors.forest, fontSize: 10, fontWeight: '700', marginTop: 2 },
  addButton: {
    minWidth: 168,
    height: 49,
    backgroundColor: colors.forest,
    borderRadius: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  disabledButton: { opacity: 0.45 },
  addButtonText: { color: colors.white, fontSize: 11, fontWeight: '800' },
  notFound: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  notFoundText: { color: colors.ink, fontSize: 16, fontWeight: '700' },
  stateText: { color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 10, paddingHorizontal: 24 },
  backLink: { color: colors.clay, marginTop: 12, fontWeight: '700' },
});
