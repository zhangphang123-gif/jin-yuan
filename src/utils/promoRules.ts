import { BannerSlide, CartItem } from '../types/store';
import { IMG_BAKKWA_CHARCOAL } from './productImages';

/**
 * Limited-time promotion:
 * Buy ANY 500g Bak Kwa -> Free 50g Crispy Pork Floss automatically in cart.
 * Active immediately until February 28, 2027 23:59:59 (Malaysia Time, UTC+8).
 */
export const BAKKWA_500G_PROMO_ID = 'banner-promo-bakkwa-500g-floss';
export const BAKKWA_500G_PROMO_END_ISO = '2027-02-28T23:59:59+08:00';
export const BAKKWA_500G_PROMO_END_LABEL_ZH = '2 月 28 日';
export const BAKKWA_500G_PROMO_END_LABEL_EN = 'Feb 28';

export const BAKKWA_500G_PROMO_TICKER_ZH =
  '🎁 限時優惠（即日起至 2 月 28 日止）：凡購買任何 500g 肉乾，購物車直接免費贈送 1 包 50g 招牌豬肉鬆！';
export const BAKKWA_500G_PROMO_TICKER_EN =
  '🎁 Limited Promo (Until Feb 28): Buy ANY 500g Bak Kwa & get 1 FREE 50g Crispy Pork Floss automatically in cart!';

export const BAKKWA_500G_PROMO_BANNER_SLIDE: BannerSlide = {
  id: BAKKWA_500G_PROMO_ID,
  title: '限時優惠：買任何 500g 肉乾，免費送 50g 豬肉鬆！',
  titleEn: 'Limited Promo: Buy Any 500g Bak Kwa, Get FREE 50g Pork Floss!',
  subtitle:
    '即日起至 2 月 28 日止 · 凡選購任何口味或造型 500g 炭烤肉乾，購物車自動免費附贈 1 包 50g 招牌豬肉鬆（買多送多）！',
  subtitleEn:
    'Valid now until Feb 28 · Buy any 500g Charcoal or Shaped Bak Kwa and receive 1 FREE 50g pack of Crispy Pork Floss automatically in your cart!',
  imageUrl: IMG_BAKKWA_CHARCOAL,
  badge: '🎁 限時優惠 · 至 2 月 28 日止',
  badgeEn: '🎁 Limited Promo · Until Feb 28',
  ctaText: '立即選購 500g 肉乾 🥩',
  ctaTextEn: 'Shop 500g Bak Kwa 🥩',
  ctaAction: 'category',
  ctaTarget: 'bakkwa',
  active: true,
  expiresAt: BAKKWA_500G_PROMO_END_ISO,
};

export function isBakKwa500gFlossPromoActive(now: Date = new Date()): boolean {
  const endMs = Date.parse(BAKKWA_500G_PROMO_END_ISO);
  if (Number.isNaN(endMs)) return false;
  return now.getTime() <= endMs;
}

export function isBannerSlideExpired(slide: BannerSlide, now: Date = new Date()): boolean {
  if (slide.id === BAKKWA_500G_PROMO_ID && !isBakKwa500gFlossPromoActive(now)) {
    return true;
  }
  if (!slide.expiresAt) return false;
  const endMs = Date.parse(slide.expiresAt);
  if (Number.isNaN(endMs)) return false;
  return now.getTime() > endMs;
}

/**
 * Matches any Bak Kwa cart item whose selected weight variant is 500g.
 */
export function isCartItem500gBakKwa(item: CartItem): boolean {
  if (!item?.product || item.product.category !== 'bakkwa') return false;
  const rawWeight = (item.weightVariant || item.product.unitWeight || '').trim().toLowerCase();
  if (!rawWeight) return false;
  // Ensure we match 500g specifically (e.g. "500g", "500 g", "500g · ...") and not multi-spec unpicked strings
  if (rawWeight.includes('/')) {
    return false;
  }
  return /(?:^|[^0-9])500\s*g(?:$|[^a-z0-9])/i.test(rawWeight);
}

export function countEligible500gBakKwaPacks(cartItems: CartItem[]): number {
  return cartItems.reduce((total, item) => {
    if (isCartItem500gBakKwa(item)) {
      return total + Math.max(0, Number(item.quantity) || 0);
    }
    return total;
  }, 0);
}

export interface BakKwa500gPromoSummary {
  active: boolean;
  eligiblePacks: number;
  freeFlossCount: number;
  giftLabel: string;
}

export function getBakKwa500gPromoSummary(
  cartItems: CartItem[],
  lang: 'zh' | 'en',
  now: Date = new Date()
): BakKwa500gPromoSummary {
  const active = isBakKwa500gFlossPromoActive(now);
  if (!active) {
    return {
      active: false,
      eligiblePacks: 0,
      freeFlossCount: 0,
      giftLabel: '',
    };
  }

  const eligiblePacks = countEligible500gBakKwaPacks(cartItems);
  const freeFlossCount = eligiblePacks;
  if (freeFlossCount <= 0) {
    return {
      active: true,
      eligiblePacks: 0,
      freeFlossCount: 0,
      giftLabel: '',
    };
  }

  const giftLabel =
    lang === 'en'
      ? `50g Crispy Pork Floss × ${freeFlossCount} (Free with 500g Bak Kwa · Until ${BAKKWA_500G_PROMO_END_LABEL_EN})`
      : `50g 招牌豬肉鬆 × ${freeFlossCount} 包（買 500g 肉乾限時贈送 · 至 ${BAKKWA_500G_PROMO_END_LABEL_ZH} 止）`;

  return {
    active: true,
    eligiblePacks,
    freeFlossCount,
    giftLabel,
  };
}

/**
 * Splits a combined order.freeGiftName string (joined by " + ") into individual gift items
 * for clean display in admin packing lists, packing slip PDFs, and WhatsApp notifications.
 */
export function splitOrderFreeGifts(freeGiftName?: string | null): string[] {
  if (!freeGiftName) return [];
  return freeGiftName
    .split(/\s+\+\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
