import { CartItem, StoreOrder, StoreProduct } from '../types/store';

export type ItemDeliveryPolicy = 'pickup_only' | 'penang_delivery_or_pickup' | 'standard';

export type CartDeliveryMode = 'pickup_only' | 'penang_only_or_pickup' | 'standard';

export interface CartDeliveryAnalysis {
  mode: CartDeliveryMode;
  pickupOnlyItemNames: string[];
  pickupOnlyItemNamesEn: string[];
  hasRegularRoast: boolean;
  hasHalfRoastPig: boolean;
  hasWholeRoastPig: boolean;
}

/**
 * Identifies the Roast Pig product (燒豬 / 烧猪 / Roast Pig).
 */
export function isRoastPigProduct(
  product: Pick<StoreProduct, 'id' | 'nameZh' | 'nameEn' | 'category'>
): boolean {
  if (product.id === 'jy-roast-pig') return true;
  const text = `${product.nameZh || ''} ${product.nameEn || ''}`.toLowerCase();
  return (
    text.includes('燒豬') ||
    text.includes('烧猪') ||
    text.includes('烤豬') ||
    text.includes('烤猪') ||
    text.includes('roast pig') ||
    text.includes('roasted pig')
  );
}

/**
 * Checks whether a selected spec / weight string represents a Whole Roast Pig (一整條 / 一條 / Whole).
 */
export function isWholeRoastPigVariant(weightVariant?: string): boolean {
  if (!weightVariant) return false;
  const normalized = weightVariant.trim().toLowerCase();
  if (normalized.includes('半') || normalized.includes('half')) {
    return false;
  }
  return (
    normalized.includes('一條') ||
    normalized.includes('一条') ||
    normalized.includes('整條') ||
    normalized.includes('整条') ||
    normalized.includes('整隻') ||
    normalized.includes('整只') ||
    normalized.includes('whole')
  );
}

/**
 * Checks whether a selected spec / weight string represents a Half Roast Pig (半條 / Half).
 */
export function isHalfRoastPigVariant(weightVariant?: string): boolean {
  if (!weightVariant) return false;
  const normalized = weightVariant.trim().toLowerCase();
  return normalized.includes('半') || normalized.includes('half');
}

/**
 * Regular roast meats (燒肉, 叉燒, 燒雞, 燒鴨, etc.) are strictly Store Pickup Only (no delivery).
 */
export function isPickupOnlyRoastProduct(
  product: Pick<StoreProduct, 'id' | 'nameZh' | 'nameEn' | 'category'>
): boolean {
  return product.category === 'roast' && !isRoastPigProduct(product);
}

/**
 * Evaluates delivery policy for a single cart item.
 * - Regular roast meats (燒肉/叉燒/燒雞/燒鴨) => 'pickup_only'
 * - Half Roast Pig (半條燒豬) => 'pickup_only'
 * - Whole Roast Pig (一整條燒豬) => 'penang_delivery_or_pickup'
 * - All other products => 'standard'
 */
export function getCartItemDeliveryPolicy(item: CartItem): ItemDeliveryPolicy {
  if (isPickupOnlyRoastProduct(item.product)) {
    return 'pickup_only';
  }
  if (isRoastPigProduct(item.product)) {
    const variant = item.weightVariant || item.product.unitWeight;
    return isWholeRoastPigVariant(variant) ? 'penang_delivery_or_pickup' : 'pickup_only';
  }
  return 'standard';
}

/**
 * Evaluates the overall cart delivery policy.
 * - If ANY item in cart is 'pickup_only' => entire checkout is locked to 'pickup_only' (Store Pickup Only, no delivery).
 * - Else if cart contains Whole Roast Pig ('penang_delivery_or_pickup') => 'penang_only_or_pickup' (Store Pickup or Penang Delivery only).
 * - Else => 'standard' (Nationwide Malaysia delivery or Store Pickup).
 */
export function analyzeCartDelivery(cartItems: CartItem[]): CartDeliveryAnalysis {
  const pickupOnlyNamesSet = new Set<string>();
  const pickupOnlyNamesEnSet = new Set<string>();
  let hasRegularRoast = false;
  let hasHalfRoastPig = false;
  let hasWholeRoastPig = false;

  for (const item of cartItems) {
    const policy = getCartItemDeliveryPolicy(item);
    const variant = item.weightVariant || item.product.unitWeight;

    if (isPickupOnlyRoastProduct(item.product)) {
      hasRegularRoast = true;
      pickupOnlyNamesSet.add(item.product.nameZh);
      pickupOnlyNamesEnSet.add(item.product.nameEn);
    } else if (isRoastPigProduct(item.product)) {
      if (policy === 'penang_delivery_or_pickup') {
        hasWholeRoastPig = true;
      } else {
        hasHalfRoastPig = true;
        pickupOnlyNamesSet.add(`${item.product.nameZh} (${variant})`);
        pickupOnlyNamesEnSet.add(`${item.product.nameEn} (${variant})`);
      }
    }
  }

  let mode: CartDeliveryMode = 'standard';
  if (pickupOnlyNamesSet.size > 0) {
    mode = 'pickup_only';
  } else if (hasWholeRoastPig) {
    mode = 'penang_only_or_pickup';
  }

  return {
    mode,
    pickupOnlyItemNames: Array.from(pickupOnlyNamesSet),
    pickupOnlyItemNamesEn: Array.from(pickupOnlyNamesEnSet),
    hasRegularRoast,
    hasHalfRoastPig,
    hasWholeRoastPig,
  };
}

/**
 * Helper for order items (e.g., WhatsApp message formatting) to detect if an order contains a whole roast pig.
 */
export function orderContainsWholeRoastPig(items: StoreOrder['items']): boolean {
  return items.some((item) => {
    const isPig =
      item.productId === 'jy-roast-pig' ||
      /燒豬|烧猪|烤豬|烤猪|roast\s*pig/i.test(item.productName);
    return isPig && isWholeRoastPigVariant(item.unitWeight);
  });
}
