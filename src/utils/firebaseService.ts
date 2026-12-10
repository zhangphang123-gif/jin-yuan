import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  runTransaction
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { StoreProduct, StoreOrder, StoreSettings, OrderStatus, StoreReferral, OrderStockSyncResult } from '../types/store';
import { INITIAL_PRODUCTS, INITIAL_ORDERS, INITIAL_SETTINGS } from '../data/initialStoreData';
import { DEFAULT_STORE_CATEGORIES, isShapedBakKwa, sortCatalogProducts } from './productFilters';
import {
  BAKKWA_500G_PROMO_BANNER_SLIDE,
  BAKKWA_500G_PROMO_ID,
  BAKKWA_500G_PROMO_TICKER_ZH,
  isBakKwa500gFlossPromoActive,
} from './promoRules';

// Initialize primary Firestore/Admin Firebase App safely (specifically [DEFAULT], isolated from 'sheets-oauth')
const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);
export const auth = getAuth(app);

const configuredDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db =
  configuredDatabaseId && configuredDatabaseId !== '(default)'
    ? getFirestore(app, configuredDatabaseId)
    : getFirestore(app);

// Google Provider configuration (Basic identity scopes only so all authorized Gmails can sign in)
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Strictly authorized Store Manager Gmail allowlist
export const ALLOWED_ADMIN_EMAILS = [
  'zhangphang123@gmail.com',
  'jinyuanheng88@gmail.com',
] as const;

export function isAllowedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return (ALLOWED_ADMIN_EMAILS as readonly string[]).includes(email.trim().toLowerCase());
}

export function isAllowedAdminUser(user?: User | null): boolean {
  return Boolean(user && user.emailVerified && isAllowedAdminEmail(user.email));
}

// Strip undefined properties so Firestore setDoc/updateDoc never fails
export function sanitizeForFirestore<T>(data: T): T {
  return JSON.parse(JSON.stringify(data));
}

// Error Handling per Firebase Integration Skill
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isQuotaExceededError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('quota exceeded') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('resource-exhausted') ||
    lower.includes('free daily read units')
  );
}

/**
 * Strictly reject Base64 data URIs or temporary blob: URLs before writing to Firestore.
 * All user-uploaded photos must be uploaded to Cloudinary first and saved as short HTTPS URLs.
 */
export function isForbiddenLocalImageUrl(url?: string | null): boolean {
  if (!url) return false;
  const trimmed = url.trim().toLowerCase();
  return trimmed.startsWith('data:') || trimmed.startsWith('blob:');
}

export function assertValidImageUrlForFirestore(url: string | undefined | null, label = '圖片網址'): string {
  const clean = (url || '').trim();
  if (!clean) return '';
  if (isForbiddenLocalImageUrl(clean)) {
    throw new Error(
      `禁止將 Base64 編碼或暫存 blob 連結寫入 Firestore（${label}）。請改用 Cloudinary 上傳取得 https://res.cloudinary.com/... 網址！`
    );
  }
  return clean;
}

// ---------------------------------------------------------------------------
// 1. PRODUCTS (Single-Document Catalog Bundle + 5-Min Browser Cache — ZERO onSnapshot)
//    Reduces per-visitor Firestore reads from ~60 docs down to 1 doc (or 0 within 5 min).
// ---------------------------------------------------------------------------

const CATALOG_BUNDLE_DOC_ID = 'product_catalog_bundle';
const STOREFRONT_CACHE_KEY = 'jy_storefront_catalog_cache_v9';
const STOREFRONT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export interface ProductCatalogBundle {
  version: number;
  updatedAt: string;
  count: number;
  items: StoreProduct[];
}

export interface CachedStorefrontPayload {
  products: StoreProduct[];
  settings: StoreSettings;
  cachedAt: number;
  fromBundle?: boolean;
}

let lastProductFetchUsedBundle = false;
let inflightProductsFetch: Promise<StoreProduct[]> | null = null;

export function didLastProductFetchUseBundle(): boolean {
  return lastProductFetchUsedBundle;
}

export function readStorefrontCache(): CachedStorefrontPayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STOREFRONT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedStorefrontPayload>;
    if (
      !parsed ||
      typeof parsed.cachedAt !== 'number' ||
      Date.now() - parsed.cachedAt > STOREFRONT_CACHE_TTL_MS ||
      !Array.isArray(parsed.products) ||
      parsed.products.length === 0 ||
      !parsed.settings
    ) {
      return null;
    }
    if (parsed.fromBundle) {
      lastProductFetchUsedBundle = true;
    }
    return {
      products: sortCatalogProducts(parsed.products),
      settings: {
        ...INITIAL_SETTINGS,
        ...parsed.settings,
      },
      cachedAt: parsed.cachedAt,
      fromBundle: Boolean(parsed.fromBundle),
    };
  } catch {
    return null;
  }
}

export function writeStorefrontCache(products: StoreProduct[], settings: StoreSettings): void {
  if (typeof window === 'undefined' || products.length === 0) return;
  try {
    const payload: CachedStorefrontPayload = {
      products: sortCatalogProducts(products),
      settings,
      cachedAt: Date.now(),
      fromBundle: lastProductFetchUsedBundle,
    };
    window.localStorage.setItem(STOREFRONT_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function clearStorefrontCache(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STOREFRONT_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Keeps a product's base `price` and `unitWeight` strictly synchronized with its `specs`
 * whenever `specs` are defined, preventing stale display text like "250g / 500g / 1kg" or stale RM prices.
 */
export function normalizeProductSpecConsistency(product: StoreProduct): StoreProduct {
  if (!Array.isArray(product.specs) || product.specs.length === 0) {
    return product;
  }
  const cleanSpecs = product.specs
    .map((s) => ({
      spec: String(s.spec || '').trim(),
      price: Math.max(0, Number(s.price) || 0),
    }))
    .filter((s) => s.spec.length > 0);

  if (cleanSpecs.length === 0) {
    return product;
  }

  const derivedUnitWeight = cleanSpecs.map((s) => s.spec).join(' / ');
  const derivedPrice = cleanSpecs[0].price;

  if (
    product.unitWeight === derivedUnitWeight &&
    product.price === derivedPrice &&
    product.hasWeightOptions === true
  ) {
    return product;
  }

  return {
    ...product,
    unitWeight: derivedUnitWeight,
    price: derivedPrice,
    hasWeightOptions: true,
    specs: cleanSpecs,
  };
}

function buildCatalogBundlePayload(products: StoreProduct[]): ProductCatalogBundle {
  const sorted = sortCatalogProducts(products).map((rawProd) => {
    const prod = normalizeProductSpecConsistency(rawProd);
    return {
      ...prod,
      image: isForbiddenLocalImageUrl(prod.image) ? '' : prod.image,
      images: Array.isArray(prod.images)
        ? prod.images.filter((u) => u && !isForbiddenLocalImageUrl(u)).slice(0, 5)
        : undefined,
    };
  });

  return sanitizeForFirestore<ProductCatalogBundle>({
    version: 1,
    updatedAt: new Date().toISOString(),
    count: sorted.length,
    items: sorted,
  });
}

/**
 * Syncs the full product catalog into a single Firestore document (`settings/product_catalog_bundle`)
 * so storefront visitors read ONLY 1 document instead of scanning every product doc.
 * Admin-only (silently no-ops for non-admin sessions).
 */
export async function syncProductCatalogBundleToFirestore(
  products: StoreProduct[]
): Promise<void> {
  if (!isAllowedAdminUser(auth.currentUser)) {
    return;
  }
  const path = `settings/${CATALOG_BUNDLE_DOC_ID}`;
  try {
    const payload = buildCatalogBundlePayload(products);
    await setDoc(doc(db, 'settings', CATALOG_BUNDLE_DOC_ID), payload);
    lastProductFetchUsedBundle = true;
  } catch (err) {
    console.warn('Could not sync product catalog bundle:', err);
  }
}

export async function fetchProductsFromFirestore(options?: {
  forceCollectionScan?: boolean;
}): Promise<StoreProduct[]> {
  const forceCollectionScan = Boolean(options?.forceCollectionScan);

  if (!forceCollectionScan && inflightProductsFetch) {
    return inflightProductsFetch;
  }

  const runFetch = async (): Promise<StoreProduct[]> => {
    // 1. Fast 1-read path: read single bundled catalog document first
    if (!forceCollectionScan) {
      try {
        const bundleSnap = await getDoc(doc(db, 'settings', CATALOG_BUNDLE_DOC_ID));
        if (bundleSnap.exists()) {
          const bundleData = bundleSnap.data() as Partial<ProductCatalogBundle>;
          if (Array.isArray(bundleData.items) && bundleData.items.length > 0) {
            lastProductFetchUsedBundle = true;
            return sortCatalogProducts(bundleData.items);
          }
        }
      } catch (bundleErr) {
        // Fall back safely to collection scan if bundle doc is unavailable
        console.warn('Catalog bundle read skipped, falling back to products collection:', bundleErr);
      }
    }

    // 2. Fallback / Admin full collection scan
    const path = 'products';
    try {
      const snapshot = await getDocs(collection(db, path));
      const items: StoreProduct[] = [];
      snapshot.forEach((docSnap) => {
        items.push(docSnap.data() as StoreProduct);
      });
      lastProductFetchUsedBundle = false;
      return sortCatalogProducts(items);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  };

  if (forceCollectionScan) {
    return runFetch();
  }

  inflightProductsFetch = runFetch().finally(() => {
    inflightProductsFetch = null;
  });

  return inflightProductsFetch;
}

export async function saveProductToFirestore(product: StoreProduct): Promise<StoreProduct> {
  const path = `products/${product.id}`;
  try {
    const cleanMain = assertValidImageUrlForFirestore(product.image, '商品主圖');
    const rawImages =
      Array.isArray(product.images) && product.images.length > 0
        ? product.images
        : cleanMain
        ? [cleanMain]
        : [];
    const cleanImages = rawImages
      .map((img, i) => assertValidImageUrlForFirestore(img, `商品圖 #${i + 1}`))
      .filter(Boolean)
      .slice(0, 5);

    const normalizedProduct: StoreProduct = normalizeProductSpecConsistency({
      ...product,
      image: cleanMain || cleanImages[0] || '',
      images: cleanImages.length > 0 ? cleanImages : cleanMain ? [cleanMain] : [],
      updatedAt: new Date().toISOString(),
    });

    const payload = sanitizeForFirestore(normalizedProduct);
    await setDoc(doc(db, 'products', product.id), payload);
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('禁止將 Base64')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteProductFromFirestore(productId: string): Promise<void> {
  const path = `products/${productId}`;
  try {
    await deleteDoc(doc(db, 'products', productId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function updateProductStockInFirestore(productId: string, newStock: number): Promise<void> {
  const path = `products/${productId}`;
  try {
    await updateDoc(doc(db, 'products', productId), {
      stock: Math.max(0, newStock),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateProductPriceInFirestore(productId: string, newPrice: number): Promise<void> {
  const path = `products/${productId}`;
  try {
    await updateDoc(doc(db, 'products', productId), {
      price: Math.max(0, newPrice),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateProductHiddenInFirestore(productId: string, hidden: boolean): Promise<void> {
  const path = `products/${productId}`;
  try {
    await setDoc(
      doc(db, 'products', productId),
      {
        hidden: Boolean(hidden),
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateProductImageInFirestore(
  productId: string,
  imageUrl: string,
  existingImages?: string[]
): Promise<string[]> {
  const path = `products/${productId}`;
  try {
    const cleanUrl = assertValidImageUrlForFirestore(imageUrl, '商品主圖');
    if (!cleanUrl) {
      throw new Error('請提供有效的圖片網址。');
    }

    let prevImages = existingImages;
    if (!prevImages) {
      const snap = await getDoc(doc(db, 'products', productId));
      const existing = snap.exists() ? (snap.data() as StoreProduct) : null;
      prevImages =
        Array.isArray(existing?.images) && existing.images.length > 0
          ? existing.images
          : existing?.image
          ? [existing.image]
          : [];
    }

    const merged = [
      cleanUrl,
      ...prevImages
        .map((u) => (u || '').trim())
        .filter((u) => u && u !== cleanUrl && !isForbiddenLocalImageUrl(u)),
    ].slice(0, 5);

    const updatedAt = new Date().toISOString();
    await setDoc(
      doc(db, 'products', productId),
      {
        image: merged[0],
        images: merged,
        updatedAt,
      },
      { merge: true }
    );
    return merged;
  } catch (err) {
    if (err instanceof Error && (err.message.includes('禁止將 Base64') || err.message.includes('有效的圖片網址'))) {
      throw err;
    }
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateProductImagesInFirestore(
  productId: string,
  images: string[]
): Promise<string[]> {
  const path = `products/${productId}`;
  try {
    const cleanImages = images
      .map((u, idx) => assertValidImageUrlForFirestore(u, `商品輪播圖 #${idx + 1}`))
      .filter(Boolean)
      .slice(0, 5);

    if (cleanImages.length === 0) {
      throw new Error('請至少保留 1 張有效的圖片網址。');
    }

    const mainImage = cleanImages[0];
    const updatedAt = new Date().toISOString();

    await setDoc(
      doc(db, 'products', productId),
      {
        image: mainImage,
        images: cleanImages,
        updatedAt,
      },
      { merge: true }
    );
    return cleanImages;
  } catch (err) {
    if (err instanceof Error && (err.message.includes('禁止將 Base64') || err.message.includes('有效的圖片網址'))) {
      throw err;
    }
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// 2. ORDERS (One-time Cloud Firestore Read & Explicit Writes — ZERO onSnapshot)
// ---------------------------------------------------------------------------

let inflightOrdersFetch: Promise<StoreOrder[]> | null = null;

export async function fetchOrdersFromFirestore(): Promise<StoreOrder[]> {
  if (inflightOrdersFetch) {
    return inflightOrdersFetch;
  }

  inflightOrdersFetch = (async () => {
    const path = 'orders';
    try {
      const snapshot = await getDocs(collection(db, path));
      const list: StoreOrder[] = [];
      snapshot.forEach((docSnap) => {
        list.push(docSnap.data() as StoreOrder);
      });
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return list;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    } finally {
      inflightOrdersFetch = null;
    }
  })();

  return inflightOrdersFetch;
}

export async function createCustomerOrderInFirestore(order: StoreOrder): Promise<void> {
  const path = `orders/${order.id}`;
  try {
    if (order.paymentProofUrl) {
      assertValidImageUrlForFirestore(order.paymentProofUrl, '付款截圖網址');
    }

    const sanitizedOrder = sanitizeForFirestore({
      ...order,
      stockDeducted: false,
      items: order.items.map((item) => ({
        ...item,
        image: isForbiddenLocalImageUrl(item.image) ? '' : item.image,
      })),
    });

    // Save pending order to Firestore (stock is safely deducted when admin confirms the order)
    await setDoc(doc(db, 'orders', order.id), sanitizedOrder);
  } catch (err) {
    if (err instanceof Error && err.message.includes('禁止將 Base64')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

const STOCK_ACTIVE_ORDER_STATUSES: readonly OrderStatus[] = ['confirmed', 'shipped', 'completed'];

export async function updateOrderStatusInFirestore(
  orderId: string,
  status: OrderStatus
): Promise<OrderStockSyncResult> {
  const path = `orders/${orderId}`;
  try {
    const orderRef = doc(db, 'orders', orderId);
    const shouldBeDeducted = STOCK_ACTIVE_ORDER_STATUSES.includes(status);

    return await runTransaction(db, async (tx) => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error(`找不到訂單 #${orderId}`);
      }

      const orderData = orderSnap.data() as StoreOrder;
      const currentlyDeducted =
        typeof orderData.stockDeducted === 'boolean'
          ? orderData.stockDeducted
          : STOCK_ACTIVE_ORDER_STATUSES.includes(orderData.status);

      const updatedStocks: Record<string, number> = {};
      let stockAction: 'deducted' | 'restored' | 'none' = 'none';
      let totalUnitsChanged = 0;

      if (currentlyDeducted !== shouldBeDeducted) {
        // Aggregate item quantities per productId in case an order has multiple weight specs of the same product
        const qtyByProductId = new Map<string, number>();
        for (const item of orderData.items || []) {
          const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
          if (!item.productId || qty <= 0) continue;
          qtyByProductId.set(item.productId, (qtyByProductId.get(item.productId) || 0) + qty);
        }

        // Firestore transactions require all reads before any writes
        const productEntries = Array.from(qtyByProductId.entries());
        const productSnaps = await Promise.all(
          productEntries.map(([productId]) => tx.get(doc(db, 'products', productId)))
        );

        const nowIso = new Date().toISOString();
        const direction = shouldBeDeducted ? -1 : 1;

        productEntries.forEach(([productId, qty], idx) => {
          const prodSnap = productSnaps[idx];
          if (!prodSnap.exists()) return;
          const prodData = prodSnap.data() as StoreProduct;
          const currentStock = Math.max(0, Math.floor(Number(prodData.stock) || 0));
          const nextStock = Math.max(0, currentStock + direction * qty);
          tx.update(doc(db, 'products', productId), {
            stock: nextStock,
            updatedAt: nowIso,
          });
          updatedStocks[productId] = nextStock;
          totalUnitsChanged += qty;
        });

        stockAction = shouldBeDeducted ? 'deducted' : 'restored';
      }

      tx.update(orderRef, {
        status,
        stockDeducted: shouldBeDeducted,
      });

      return {
        status,
        stockDeducted: shouldBeDeducted,
        stockAction,
        updatedStocks,
        totalUnitsChanged,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateOrderTrackingInFirestore(
  orderId: string,
  trackingNumber: string
): Promise<void> {
  const path = `orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'orders', orderId), {
      trackingNumber: trackingNumber.trim(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markOrderSyncedInFirestore(orderId: string): Promise<void> {
  const path = `orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'orders', orderId), {
      syncedToGoogleSheets: true,
      sheetsSyncedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('Could not mark order synced:', err);
  }
}

// ---------------------------------------------------------------------------
// 3. STORE SETTINGS (One-time Cloud Firestore Read & Explicit Writes — ZERO onSnapshot)
// ---------------------------------------------------------------------------

const SETTINGS_DOC_ID = 'store_config';
let inflightSettingsFetch: Promise<StoreSettings> | null = null;

export async function fetchStoreSettingsFromFirestore(forceServer = false): Promise<StoreSettings> {
  if (!forceServer && inflightSettingsFetch) {
    return inflightSettingsFetch;
  }

  const runFetch = async (): Promise<StoreSettings> => {
    const path = `settings/${SETTINGS_DOC_ID}`;
    try {
      const docRef = doc(db, 'settings', SETTINGS_DOC_ID);
      const snapshot = forceServer ? await getDocFromServer(docRef) : await getDoc(docRef);
      if (!snapshot.exists()) {
        return { ...INITIAL_SETTINGS };
      }

      const raw = snapshot.data() as StoreSettings;
      const mergedBase: StoreSettings = {
        ...INITIAL_SETTINGS,
        ...raw,
        promoCodes:
          Array.isArray(raw.promoCodes) && raw.promoCodes.length > 0
            ? raw.promoCodes
            : INITIAL_SETTINGS.promoCodes,
        bannerSlides:
          Array.isArray(raw.bannerSlides) && raw.bannerSlides.length > 0
            ? raw.bannerSlides
            : INITIAL_SETTINGS.bannerSlides,
        categories:
          Array.isArray(raw.categories) && raw.categories.length > 0
            ? raw.categories
            : INITIAL_SETTINGS.categories,
      };
      return applyBakKwa500gPromoBannerIfNeeded(mergedBase);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  };

  if (forceServer) {
    return runFetch();
  }

  inflightSettingsFetch = runFetch().finally(() => {
    inflightSettingsFetch = null;
  });

  return inflightSettingsFetch;
}

export async function saveStoreSettingsToFirestore(
  settings: StoreSettings
): Promise<StoreSettings> {
  const path = `settings/${SETTINGS_DOC_ID}`;
  try {
    assertValidImageUrlForFirestore(settings.logoUrl, '店鋪 Logo');
    assertValidImageUrlForFirestore(settings.heroBannerUrl, '首頁橫幅');
    assertValidImageUrlForFirestore(settings.paymentQrCodeUrl, '收款 QR');
    assertValidImageUrlForFirestore(settings.brandStoryWorkshopImg, '品牌故事工坊圖片');
    assertValidImageUrlForFirestore(settings.brandStoryHeritageImg, '品牌故事傳承圖片');
    if (Array.isArray(settings.bannerSlides)) {
      settings.bannerSlides.forEach((slide, idx) => {
        assertValidImageUrlForFirestore(slide.imageUrl, `輪播橫幅 #${idx + 1}`);
      });
    }

    const safeSettings = sanitizeForFirestore({ ...settings });
    await setDoc(doc(db, 'settings', SETTINGS_DOC_ID), safeSettings);
    return safeSettings;
  } catch (err) {
    if (err instanceof Error && err.message.includes('禁止將 Base64')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function applyBakKwa500gPromoBannerIfNeeded(settings: StoreSettings): StoreSettings {
  if (settings.bakkwa500gPromoBannerSynced || !isBakKwa500gFlossPromoActive()) {
    return settings;
  }

  const currentSlides = Array.isArray(settings.bannerSlides) ? [...settings.bannerSlides] : [];
  const hasPromoSlide = currentSlides.some((s) => s.id === BAKKWA_500G_PROMO_ID);
  const nextSlides = hasPromoSlide
    ? currentSlides
    : [{ ...BAKKWA_500G_PROMO_BANNER_SLIDE }, ...currentSlides];

  const currentTickers = Array.isArray(settings.promoAnnouncements)
    ? [...settings.promoAnnouncements]
    : [];
  const hasPromoTicker = currentTickers.some((t) => t.includes('500g') && t.includes('2 月 28'));
  const nextTickers = hasPromoTicker
    ? currentTickers
    : [BAKKWA_500G_PROMO_TICKER_ZH, ...currentTickers];

  return {
    ...settings,
    bannerSlides: nextSlides,
    promoAnnouncements: nextTickers,
  };
}

export const NEWLY_ADDED_PRODUCT_IDS = [
  'jy-floss-pork-90g',
  'jy-floss-chicken-90g',
  'jy-tea-cake',
] as const;

export const SHAPED_BAKKWA_V38_PRICE = 38;
export const SHAPED_BAKKWA_V38_WEIGHT = '250g / 500g / 1kg';
export const SHAPED_BAKKWA_V38_SPECS: { spec: string; price: number }[] = [
  { spec: '250g', price: 38 },
  { spec: '500g', price: 76 },
  { spec: '1kg', price: 150 },
];
const SHAPED_BAKKWA_1KG_V150_PRICE = 150;

function withShapedBakKwa1kgPrice150(prod: StoreProduct): StoreProduct {
  const existingSpecs = Array.isArray(prod.specs) && prod.specs.length > 0 ? prod.specs : SHAPED_BAKKWA_V38_SPECS;
  let updated1kg = false;
  const nextSpecs = existingSpecs.map((item) => {
    const normalizedSpec = (item.spec || '').trim().toLowerCase().replace(/\s+/g, '');
    if (normalizedSpec === '1kg' || normalizedSpec === '1000g') {
      updated1kg = true;
      return { ...item, price: SHAPED_BAKKWA_1KG_V150_PRICE };
    }
    return { ...item };
  });
  if (!updated1kg) {
    nextSpecs.push({ spec: '1kg', price: SHAPED_BAKKWA_1KG_V150_PRICE });
  }
  return normalizeProductSpecConsistency({
    ...prod,
    hasWeightOptions: true,
    specs: nextSpecs,
  });
}

const FLAVOR_BAKKWA_V42_PRICE = 42;
const FLAVOR_BAKKWA_V42_WEIGHT = '300g / 500g / 1kg';
const FLAVOR_BAKKWA_V42_SPECS = [
  { spec: '300g', price: 42 },
  { spec: '500g', price: 68 },
  { spec: '1kg', price: 136 },
];

const FLOSS_250G_V30_PRICE = 30;
const FLOSS_DEFAULT_SPECS: { spec: string; price: number }[] = [
  { spec: '90g(罐)', price: 12 },
  { spec: '180g', price: 18 },
  { spec: '250g', price: 30 },
];

export function isTargetPorkOrChickenFloss(product: StoreProduct): boolean {
  if (product.id === 'jy-floss-pork-90g' || product.id === 'jy-floss-chicken-90g') {
    return false;
  }
  if (product.id === 'jy-floss-pork' || product.id === 'jy-floss-chicken') {
    return true;
  }
  if (product.category !== 'floss') return false;
  if (!Array.isArray(product.specs) || product.specs.length === 0) return false;
  const has300gSpec = product.specs.some(
    (s) => (s.spec || '').trim().toLowerCase().replace(/\s+/g, '') === '300g'
  );
  if (!has300gSpec) return false;
  const text = `${product.nameZh || ''} ${product.nameEn || ''}`.toLowerCase();
  return (
    product.meatType === 'pork' ||
    product.meatType === 'chicken' ||
    text.includes('豬肉鬆') ||
    text.includes('猪肉松') ||
    text.includes('豬肉絲') ||
    text.includes('雞肉鬆') ||
    text.includes('鸡肉松') ||
    text.includes('雞肉絲') ||
    text.includes('pork floss') ||
    text.includes('chicken floss')
  );
}

function withFloss250gPrice30(prod: StoreProduct): StoreProduct {
  const existingSpecs =
    Array.isArray(prod.specs) && prod.specs.length > 0 ? prod.specs : FLOSS_DEFAULT_SPECS;
  let replaced = false;
  const nextSpecs = existingSpecs.map((item) => {
    const normalizedSpec = (item.spec || '').trim().toLowerCase().replace(/\s+/g, '');
    if (normalizedSpec === '300g' || normalizedSpec === '250g') {
      replaced = true;
      return { ...item, spec: '250g', price: FLOSS_250G_V30_PRICE };
    }
    return { ...item };
  });
  if (!replaced) {
    nextSpecs.push({ spec: '250g', price: FLOSS_250G_V30_PRICE });
  }
  return normalizeProductSpecConsistency({
    ...prod,
    hasWeightOptions: true,
    specs: nextSpecs,
  });
}

export function isBlackPepperOrMalaBakKwa(product: StoreProduct): boolean {
  if (product.id === 'jy-bakkwa-black-pepper' || product.id === 'jy-bakkwa-spicy-mala') {
    return true;
  }
  if (product.category !== 'bakkwa') return false;
  const text = `${product.nameZh || ''} ${product.nameEn || ''}`.toLowerCase();
  return (
    text.includes('黑胡椒') ||
    text.includes('black pepper') ||
    text.includes('麻辣') ||
    text.includes('mala')
  );
}

export function applyShapedBakKwaPricingIfNeeded(
  products: StoreProduct[],
  settings: StoreSettings
): StoreProduct[] {
  if (products.length === 0) {
    return products;
  }
  if (!settings.shapedBakKwaPriceV38Synced) {
    return products.map((prod) =>
      isShapedBakKwa(prod)
        ? {
            ...prod,
            price: SHAPED_BAKKWA_V38_PRICE,
            unitWeight: SHAPED_BAKKWA_V38_WEIGHT,
            hasWeightOptions: true,
            specs: SHAPED_BAKKWA_V38_SPECS.map((s) => ({ ...s })),
          }
        : prod
    );
  }
  if (!settings.shapedBakKwa1kgV150Synced) {
    return products.map((prod) => (isShapedBakKwa(prod) ? withShapedBakKwa1kgPrice150(prod) : prod));
  }
  return products;
}

export function applyFlavorBakKwaPricingAndNormalize(
  products: StoreProduct[],
  settings: StoreSettings
): StoreProduct[] {
  if (products.length === 0) return products;

  return products.map((prod) => {
    let nextProd = prod;
    if (!settings.flavorBakKwaPriceV42Synced && isBlackPepperOrMalaBakKwa(prod)) {
      nextProd = {
        ...prod,
        price: FLAVOR_BAKKWA_V42_PRICE,
        unitWeight: FLAVOR_BAKKWA_V42_WEIGHT,
        hasWeightOptions: true,
        specs: FLAVOR_BAKKWA_V42_SPECS.map((s) => ({ ...s })),
      };
    }
    return normalizeProductSpecConsistency(nextProd);
  });
}

export function applyFloss250gPricingIfNeeded(
  products: StoreProduct[],
  settings: StoreSettings
): StoreProduct[] {
  if (settings.floss250gV30Synced || products.length === 0) {
    return products;
  }
  return products.map((prod) =>
    isTargetPorkOrChickenFloss(prod) ? withFloss250gPrice30(prod) : prod
  );
}

export function mergePendingNewReleaseProducts(
  cloudProducts: StoreProduct[],
  cloudSettings: StoreSettings
): StoreProduct[] {
  if (cloudProducts.length === 0) return cloudProducts;

  const syncedSet = new Set(cloudSettings.autoSyncedProductIds || []);
  const existingIds = new Set(cloudProducts.map((p) => p.id));
  const pendingAdd = INITIAL_PRODUCTS.filter(
    (p) =>
      (NEWLY_ADDED_PRODUCT_IDS as readonly string[]).includes(p.id) &&
      !existingIds.has(p.id) &&
      !syncedSet.has(p.id)
  );

  const combined = pendingAdd.length > 0 ? [...cloudProducts, ...pendingAdd] : cloudProducts;
  const withShapedPricing = applyShapedBakKwaPricingIfNeeded(combined, cloudSettings);
  const withFlossPricing = applyFloss250gPricingIfNeeded(withShapedPricing, cloudSettings);
  const withFlavorAndNormalized = applyFlavorBakKwaPricingAndNormalize(withFlossPricing, cloudSettings);
  return sortCatalogProducts(withFlavorAndNormalized);
}

export async function autoSyncFlavorBakKwaAndNormalizeIfNeeded(
  currentProducts: StoreProduct[],
  currentSettings: StoreSettings
): Promise<{
  updatedCount: number;
  products: StoreProduct[];
  settings: StoreSettings;
} | null> {
  if (
    !isAllowedAdminUser(auth.currentUser) ||
    currentProducts.length === 0 ||
    currentSettings.flavorBakKwaPriceV42Synced
  ) {
    return null;
  }

  // Read live products directly from collection so we fix any stale Firestore unitWeight/price fields accurately
  const snapshot = await getDocs(collection(db, 'products'));
  const liveProducts: StoreProduct[] = [];
  snapshot.forEach((d) => liveProducts.push(d.data() as StoreProduct));
  const sourceProducts = liveProducts.length > 0 ? liveProducts : currentProducts;

  const batch = writeBatch(db);
  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  const nextProducts = sourceProducts.map((prod) => {
    const isTargetFlavor = isBlackPepperOrMalaBakKwa(prod);
    const candidate: StoreProduct = isTargetFlavor
      ? {
          ...prod,
          price: FLAVOR_BAKKWA_V42_PRICE,
          unitWeight: FLAVOR_BAKKWA_V42_WEIGHT,
          hasWeightOptions: true,
          specs: FLAVOR_BAKKWA_V42_SPECS.map((s) => ({ ...s })),
        }
      : prod;

    const normalized = normalizeProductSpecConsistency(candidate);
    const didChange =
      isTargetFlavor ||
      normalized.unitWeight !== prod.unitWeight ||
      normalized.price !== prod.price;

    if (!didChange) return prod;

    updatedCount += 1;
    const updatedProd: StoreProduct = {
      ...normalized,
      updatedAt: nowIso,
    };
    batch.set(
      doc(db, 'products', prod.id),
      sanitizeForFirestore({
        price: updatedProd.price,
        unitWeight: updatedProd.unitWeight,
        hasWeightOptions: updatedProd.hasWeightOptions,
        specs: updatedProd.specs,
        updatedAt: nowIso,
      }),
      { merge: true }
    );
    return updatedProd;
  });

  const sortedNextProducts = sortCatalogProducts(nextProducts);
  const nextSettings = sanitizeForFirestore<StoreSettings>({
    ...currentSettings,
    flavorBakKwaPriceV42Synced: true,
  });

  batch.set(
    doc(db, 'settings', SETTINGS_DOC_ID),
    { flavorBakKwaPriceV42Synced: true },
    { merge: true }
  );
  batch.set(
    doc(db, 'settings', CATALOG_BUNDLE_DOC_ID),
    buildCatalogBundlePayload(sortedNextProducts)
  );
  await batch.commit();
  lastProductFetchUsedBundle = true;

  return {
    updatedCount,
    products: sortedNextProducts,
    settings: nextSettings,
  };
}

export async function autoSyncShapedBakKwaPricingIfNeeded(
  currentProducts: StoreProduct[],
  currentSettings: StoreSettings
): Promise<{
  updatedCount: number;
  products: StoreProduct[];
  settings: StoreSettings;
} | null> {
  const needsFullSync = !currentSettings.shapedBakKwaPriceV38Synced;
  const needs1kg150Sync = !currentSettings.shapedBakKwa1kgV150Synced;

  if (
    !isAllowedAdminUser(auth.currentUser) ||
    currentProducts.length === 0 ||
    (!needsFullSync && !needs1kg150Sync)
  ) {
    return null;
  }

  // Read live products directly from Firestore so we preserve any custom edits on non-1kg specs
  const snapshot = await getDocs(collection(db, 'products'));
  const liveProducts: StoreProduct[] = [];
  snapshot.forEach((d) => liveProducts.push(d.data() as StoreProduct));
  const sourceProducts = liveProducts.length > 0 ? liveProducts : currentProducts;

  const batch = writeBatch(db);
  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  const nextProducts = sourceProducts.map((prod) => {
    if (!isShapedBakKwa(prod)) return prod;
    updatedCount += 1;
    const baseUpdated: StoreProduct = needsFullSync
      ? {
          ...prod,
          price: SHAPED_BAKKWA_V38_PRICE,
          unitWeight: SHAPED_BAKKWA_V38_WEIGHT,
          hasWeightOptions: true,
          specs: SHAPED_BAKKWA_V38_SPECS.map((s) => ({ ...s })),
        }
      : withShapedBakKwa1kgPrice150(prod);

    const updatedProd: StoreProduct = {
      ...baseUpdated,
      updatedAt: nowIso,
    };
    batch.set(
      doc(db, 'products', prod.id),
      sanitizeForFirestore({
        price: updatedProd.price,
        unitWeight: updatedProd.unitWeight,
        hasWeightOptions: true,
        specs: updatedProd.specs,
        updatedAt: nowIso,
      }),
      { merge: true }
    );
    return updatedProd;
  });

  const sortedNextProducts = sortCatalogProducts(nextProducts);
  const nextSettings = sanitizeForFirestore<StoreSettings>({
    ...currentSettings,
    shapedBakKwaPriceV38Synced: true,
    shapedBakKwa1kgV150Synced: true,
  });

  batch.set(
    doc(db, 'settings', SETTINGS_DOC_ID),
    {
      shapedBakKwaPriceV38Synced: true,
      shapedBakKwa1kgV150Synced: true,
    },
    { merge: true }
  );
  batch.set(
    doc(db, 'settings', CATALOG_BUNDLE_DOC_ID),
    buildCatalogBundlePayload(sortedNextProducts)
  );
  await batch.commit();
  lastProductFetchUsedBundle = true;

  return {
    updatedCount,
    products: sortedNextProducts,
    settings: nextSettings,
  };
}

export async function autoSyncFloss250gPricingIfNeeded(
  currentProducts: StoreProduct[],
  currentSettings: StoreSettings
): Promise<{
  updatedCount: number;
  products: StoreProduct[];
  settings: StoreSettings;
} | null> {
  if (
    !isAllowedAdminUser(auth.currentUser) ||
    currentProducts.length === 0 ||
    currentSettings.floss250gV30Synced
  ) {
    return null;
  }

  const snapshot = await getDocs(collection(db, 'products'));
  const liveProducts: StoreProduct[] = [];
  snapshot.forEach((d) => liveProducts.push(d.data() as StoreProduct));
  const sourceProducts = liveProducts.length > 0 ? liveProducts : currentProducts;

  const batch = writeBatch(db);
  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  const nextProducts = sourceProducts.map((prod) => {
    if (!isTargetPorkOrChickenFloss(prod)) return prod;
    updatedCount += 1;
    const updatedProd: StoreProduct = {
      ...withFloss250gPrice30(prod),
      updatedAt: nowIso,
    };
    batch.set(
      doc(db, 'products', prod.id),
      sanitizeForFirestore({
        price: updatedProd.price,
        unitWeight: updatedProd.unitWeight,
        hasWeightOptions: true,
        specs: updatedProd.specs,
        updatedAt: nowIso,
      }),
      { merge: true }
    );
    return updatedProd;
  });

  const sortedNextProducts = sortCatalogProducts(nextProducts);
  const nextSettings = sanitizeForFirestore<StoreSettings>({
    ...currentSettings,
    floss250gV30Synced: true,
  });

  batch.set(
    doc(db, 'settings', SETTINGS_DOC_ID),
    { floss250gV30Synced: true },
    { merge: true }
  );
  batch.set(
    doc(db, 'settings', CATALOG_BUNDLE_DOC_ID),
    buildCatalogBundlePayload(sortedNextProducts)
  );
  await batch.commit();
  lastProductFetchUsedBundle = true;

  return {
    updatedCount,
    products: sortedNextProducts,
    settings: nextSettings,
  };
}

export async function autoSyncNewReleaseProductsIfNeeded(
  currentProducts: StoreProduct[],
  currentSettings: StoreSettings
): Promise<{
  addedCount: number;
  products: StoreProduct[];
  settings: StoreSettings;
} | null> {
  if (!isAllowedAdminUser(auth.currentUser) || currentProducts.length === 0) {
    return null;
  }

  const syncedSet = new Set(currentSettings.autoSyncedProductIds || []);
  const pendingCheckIds = (NEWLY_ADDED_PRODUCT_IDS as readonly string[]).filter(
    (id) => !syncedSet.has(id)
  );
  const needsTeaCategorySync = !currentSettings.teaSeriesSynced;
  const needsPromoBannerSync =
    !currentSettings.bakkwa500gPromoBannerSynced && isBakKwa500gFlossPromoActive();

  if (pendingCheckIds.length === 0 && !needsTeaCategorySync && !needsPromoBannerSync) {
    return null;
  }

  const existingSnaps = await Promise.all(
    pendingCheckIds.map((id) => getDoc(doc(db, 'products', id)))
  );
  const existingInDb = new Set<string>();
  existingSnaps.forEach((snap) => {
    if (snap.exists()) existingInDb.add(snap.id);
  });

  const existingMap = new Map(currentProducts.map((p) => [p.id, p]));
  const productsToInsert = INITIAL_PRODUCTS.filter(
    (p) => pendingCheckIds.includes(p.id) && !existingInDb.has(p.id)
  );

  const batch = writeBatch(db);
  const nowIso = new Date().toISOString();

  for (const prod of productsToInsert) {
    const cleanMain = assertValidImageUrlForFirestore(prod.image, '商品主圖');
    const cleanImages = (Array.isArray(prod.images) && prod.images.length > 0 ? prod.images : [cleanMain])
      .map((img, i) => assertValidImageUrlForFirestore(img, `商品圖 #${i + 1}`))
      .filter(Boolean)
      .slice(0, 5);
    const normalized = sanitizeForFirestore<StoreProduct>({
      ...prod,
      image: cleanMain || cleanImages[0] || '',
      images: cleanImages,
      updatedAt: nowIso,
    });
    batch.set(doc(db, 'products', prod.id), normalized);
    existingMap.set(prod.id, normalized);
  }

  const nextSyncedIds = Array.from(
    new Set([...(currentSettings.autoSyncedProductIds || []), ...NEWLY_ADDED_PRODUCT_IDS])
  );

  // Ensure the new Tea series category is persisted in settings.categories if missing
  let nextCategories = currentSettings.categories;
  if (needsTeaCategorySync) {
    const baseCategories =
      Array.isArray(currentSettings.categories) && currentSettings.categories.length > 0
        ? [...currentSettings.categories]
        : [...DEFAULT_STORE_CATEGORIES];
    if (!baseCategories.some((cat) => cat.id === 'tea')) {
      const defaultTea = DEFAULT_STORE_CATEGORIES.find((cat) => cat.id === 'tea');
      if (defaultTea) {
        const seasonalIdx = baseCategories.findIndex((cat) => cat.id === 'seasonal');
        if (seasonalIdx >= 0) {
          baseCategories.splice(seasonalIdx, 0, { ...defaultTea });
        } else {
          baseCategories.push({ ...defaultTea });
        }
      }
      nextCategories = baseCategories.map((cat, idx) => ({ ...cat, sortOrder: idx + 1 }));
    } else {
      nextCategories = baseCategories;
    }
  }

  const promoAppliedSettings = needsPromoBannerSync
    ? applyBakKwa500gPromoBannerIfNeeded(currentSettings)
    : currentSettings;

  const nextSettings = sanitizeForFirestore<StoreSettings>({
    ...promoAppliedSettings,
    autoSyncedProductIds: nextSyncedIds,
    teaSeriesSynced: true,
    bakkwa500gPromoBannerSynced: needsPromoBannerSync
      ? true
      : currentSettings.bakkwa500gPromoBannerSynced,
    ...(nextCategories ? { categories: nextCategories } : {}),
  });

  const sortedNextProducts = sortCatalogProducts(Array.from(existingMap.values()));
  batch.set(
    doc(db, 'settings', SETTINGS_DOC_ID),
    sanitizeForFirestore({
      autoSyncedProductIds: nextSyncedIds,
      teaSeriesSynced: true,
      ...(needsPromoBannerSync
        ? {
            bakkwa500gPromoBannerSynced: true,
            bannerSlides: promoAppliedSettings.bannerSlides,
            promoAnnouncements: promoAppliedSettings.promoAnnouncements,
          }
        : {}),
      ...(nextCategories ? { categories: nextCategories } : {}),
    }),
    { merge: true }
  );
  batch.set(doc(db, 'settings', CATALOG_BUNDLE_DOC_ID), buildCatalogBundlePayload(sortedNextProducts));
  await batch.commit();
  lastProductFetchUsedBundle = true;

  return {
    addedCount: productsToInsert.length,
    products: sortedNextProducts,
    settings: nextSettings,
  };
}

/**
 * Explicit manual action ONLY (called when admin clicks the restore button).
 * Atomically inserts missing pre-configured Jin Yuan products into Firestore
 * WITHOUT overwriting any existing products, custom settings, or inserting fake orders.
 */
export async function restoreStarterProductsToFirestore(): Promise<{
  addedCount: number;
  products: StoreProduct[];
  initializedSettings?: StoreSettings;
}> {
  if (!isAllowedAdminUser(auth.currentUser)) {
    throw new Error('僅限授權管理員可將預設商品寫入雲端資料庫。');
  }

  try {
    const existingSnap = await getDocs(collection(db, 'products'));
    const existingMap = new Map<string, StoreProduct>();
    existingSnap.forEach((d) => {
      existingMap.set(d.id, d.data() as StoreProduct);
    });

    const settingsSnap = await getDocFromServer(doc(db, 'settings', SETTINGS_DOC_ID));
    const shouldInitSettings = !settingsSnap.exists();

    const batch = writeBatch(db);
    const nowIso = new Date().toISOString();
    let addedCount = 0;

    for (const prod of INITIAL_PRODUCTS) {
      if (!existingMap.has(prod.id)) {
        const cleanMain = assertValidImageUrlForFirestore(prod.image, '商品主圖');
        const cleanImages = (Array.isArray(prod.images) && prod.images.length > 0 ? prod.images : [cleanMain])
          .map((img, i) => assertValidImageUrlForFirestore(img, `商品圖 #${i + 1}`))
          .filter(Boolean)
          .slice(0, 5);
        const normalized = sanitizeForFirestore<StoreProduct>({
          ...prod,
          image: cleanMain || cleanImages[0] || '',
          images: cleanImages,
          updatedAt: nowIso,
        });
        batch.set(doc(db, 'products', prod.id), normalized);
        existingMap.set(prod.id, normalized);
        addedCount += 1;
      }
    }

    let initializedSettings: StoreSettings | undefined;
    if (shouldInitSettings) {
      initializedSettings = sanitizeForFirestore({
        ...INITIAL_SETTINGS,
        autoSyncedProductIds: [...NEWLY_ADDED_PRODUCT_IDS],
        shapedBakKwaPriceV38Synced: true,
        shapedBakKwa1kgV150Synced: true,
        flavorBakKwaPriceV42Synced: true,
        floss250gV30Synced: true,
        teaSeriesSynced: true,
        bakkwa500gPromoBannerSynced: true,
      });
      batch.set(doc(db, 'settings', SETTINGS_DOC_ID), initializedSettings);
    } else {
      const existingSettings = settingsSnap.data() as StoreSettings;
      const mergedSyncedIds = Array.from(
        new Set([...(existingSettings.autoSyncedProductIds || []), ...NEWLY_ADDED_PRODUCT_IDS])
      );
      batch.set(
        doc(db, 'settings', SETTINGS_DOC_ID),
        { autoSyncedProductIds: mergedSyncedIds },
        { merge: true }
      );
    }

    const sortedAllProducts = sortCatalogProducts(Array.from(existingMap.values()));
    batch.set(doc(db, 'settings', CATALOG_BUNDLE_DOC_ID), buildCatalogBundlePayload(sortedAllProducts));
    await batch.commit();
    lastProductFetchUsedBundle = true;

    return {
      addedCount,
      products: sortedAllProducts,
      initializedSettings,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'products');
  }
}

/**
 * Explicit manual action ONLY (never called automatically on load or auth change).
 * Restores starter products, settings, and demo orders when admin clicks Reset.
 */
export async function resetCatalogToDefaultsInFirestore(): Promise<{
  products: StoreProduct[];
  settings: StoreSettings;
  orders: StoreOrder[];
}> {
  if (!isAllowedAdminUser(auth.currentUser)) {
    throw new Error('僅限授權管理員可執行重置預設資料。');
  }
  const savedProducts: StoreProduct[] = [];
  for (const p of INITIAL_PRODUCTS) {
    savedProducts.push(await saveProductToFirestore(p));
  }
  const sortedProducts = sortCatalogProducts(savedProducts);
  await syncProductCatalogBundleToFirestore(sortedProducts);
  const savedSettings = await saveStoreSettingsToFirestore({
    ...INITIAL_SETTINGS,
    autoSyncedProductIds: [...NEWLY_ADDED_PRODUCT_IDS],
    shapedBakKwaPriceV38Synced: true,
    shapedBakKwa1kgV150Synced: true,
    flavorBakKwaPriceV42Synced: true,
    floss250gV30Synced: true,
    teaSeriesSynced: true,
    bakkwa500gPromoBannerSynced: true,
  });
  for (const o of INITIAL_ORDERS) {
    await createCustomerOrderInFirestore(o);
  }
  return {
    products: sortedProducts,
    settings: savedSettings,
    orders: INITIAL_ORDERS,
  };
}

// ---------------------------------------------------------------------------
// 3B. REFERRALS & AFFILIATE AGENTS (One-time Admin Read & Explicit Writes — ZERO onSnapshot)
// ---------------------------------------------------------------------------

let inflightReferralsFetch: Promise<StoreReferral[]> | null = null;

export async function fetchReferralsFromFirestore(): Promise<StoreReferral[]> {
  if (inflightReferralsFetch) {
    return inflightReferralsFetch;
  }

  inflightReferralsFetch = (async () => {
    const path = 'referrals';
    try {
      const snapshot = await getDocs(collection(db, path));
      const list: StoreReferral[] = [];
      snapshot.forEach((docSnap) => {
        list.push(docSnap.data() as StoreReferral);
      });
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return list;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    } finally {
      inflightReferralsFetch = null;
    }
  })();

  return inflightReferralsFetch;
}

export async function saveReferralToFirestore(referral: StoreReferral): Promise<StoreReferral> {
  const cleanCode = referral.code.trim();
  if (!/^[a-zA-Z0-9]{2,32}$/.test(cleanCode)) {
    throw new Error('專屬推廣代號僅限 2–32 位英文字母或數字，不可包含空格或符號。');
  }
  const cleanName = referral.name.trim().slice(0, 100);
  if (!cleanName) {
    throw new Error('請輸入推廣員姓名或備註。');
  }

  const normalizedId = cleanCode.toLowerCase();
  const path = `referrals/${normalizedId}`;
  try {
    const nowIso = new Date().toISOString();
    const payloadObj: StoreReferral = {
      id: normalizedId,
      code: cleanCode,
      name: cleanName,
      active: referral.active !== false,
      createdAt: referral.createdAt || nowIso,
      updatedAt: nowIso,
    };

    if (
      typeof referral.commissionRate === 'number' &&
      Number.isFinite(referral.commissionRate)
    ) {
      payloadObj.commissionRate = Math.min(100, Math.max(0, Number(referral.commissionRate)));
    }

    const payload = sanitizeForFirestore(payloadObj);
    await setDoc(doc(db, 'referrals', normalizedId), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteReferralFromFirestore(referralId: string): Promise<void> {
  const path = `referrals/${referralId}`;
  try {
    await deleteDoc(doc(db, 'referrals', referralId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function syncReferralDirectoryToSettings(
  referrals: StoreReferral[]
): Promise<Record<string, string>> {
  const directory: Record<string, string> = {};
  for (const r of referrals) {
    if (r.active !== false && r.code && r.name) {
      directory[r.code.toLowerCase()] = r.name;
    }
  }
  const path = `settings/${SETTINGS_DOC_ID}`;
  try {
    await setDoc(
      doc(db, 'settings', SETTINGS_DOC_ID),
      { referralDirectory: directory },
      { merge: true }
    );
    return directory;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// 4. ADMIN AUTHENTICATION (Firebase Auth — Strictly 2 Authorized Gmails)
// ---------------------------------------------------------------------------

export async function adminLoginWithEmail(email: string, pass: string): Promise<User> {
  if (!isAllowedAdminEmail(email)) {
    throw new Error('此信箱無管理權限，僅限授權店長 Gmail 帳號進入後台。');
  }
  const res = await signInWithEmailAndPassword(auth, email, pass);
  if (!isAllowedAdminUser(res.user)) {
    await signOut(auth);
    throw new Error('請改用 Google 一鍵登入以驗證授權店長 Gmail 帳號。');
  }
  return res.user;
}

export async function adminRegisterWithEmail(_email: string, _pass: string): Promise<User> {
  throw new Error('後台已關閉自行註冊，僅限授權店長 Gmail 透過 Google 登入。');
}

export async function adminLoginWithGoogle(): Promise<User> {
  const res = await signInWithPopup(auth, googleProvider);
  if (!isAllowedAdminUser(res.user)) {
    const attemptedEmail = res.user.email || '';
    await signOut(auth);
    throw new Error(
      `帳號 ${attemptedEmail || ''} 無權限進入後台，僅限授權店長 Gmail 登入。`
    );
  }
  return res.user;
}

export async function adminLogout(): Promise<void> {
  await signOut(auth);
}

export function onAdminAuthStateChanged(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, async (user) => {
    if (user && !isAllowedAdminUser(user)) {
      try {
        await signOut(auth);
      } catch {
        // Ignore signOut cleanup errors
      }
      callback(null);
      return;
    }
    callback(user);
  });
}
