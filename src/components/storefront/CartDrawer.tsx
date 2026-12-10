import React, { useState } from 'react';
import { CartItem, PromoCode, StoreSettings } from '../../types/store';
import { DEFAULT_PROMO_CODES } from '../../data/initialStoreData';
import { useLanguage } from '../../context/LanguageContext';
import { analyzeCartDelivery, getCartItemDeliveryPolicy } from '../../utils/deliveryRules';
import { getBakKwa500gPromoSummary } from '../../utils/promoRules';
import { IMG_FLOSS } from '../../utils/productImages';
import { X, Trash2, ArrowRight, ShieldCheck, Tag, ShoppingBag, Gift, Truck, Check, MapPin, AlertTriangle } from 'lucide-react';

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  cartItems: CartItem[];
  onUpdateQuantity: (productId: string, quantity: number, weightVariant?: string) => void;
  onRemoveItem: (productId: string, weightVariant?: string) => void;
  onProceedToCheckout: (checkoutPromo: {
    discount: number;
    promoCode: string;
    freeShipping: boolean;
    freeGiftName?: string;
  }) => void;
  settings: StoreSettings;
}

export const CartDrawer: React.FC<CartDrawerProps> = ({
  isOpen,
  onClose,
  cartItems,
  onUpdateQuantity,
  onRemoveItem,
  onProceedToCheckout,
  settings,
}) => {
  const { lang, t } = useLanguage();
  const [promoInput, setPromoInput] = useState('');
  const [appliedPromoObj, setAppliedPromoObj] = useState<PromoCode | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);

  if (!isOpen) return null;

  const availablePromoCodes = (
    settings.promoCodes && settings.promoCodes.length > 0
      ? settings.promoCodes
      : DEFAULT_PROMO_CODES
  ).filter((p) => p.active);

  const subtotal = cartItems.reduce(
    (acc, item) => acc + (item.selectedPrice || item.product.price) * item.quantity,
    0
  );

  // Check if applied promo still meets minSpend
  const promoMeetsMin =
    appliedPromoObj && (!appliedPromoObj.minSpend || subtotal >= appliedPromoObj.minSpend);

  let discountAmount = 0;
  let promoFreeShipping = false;
  let promoGiftText = '';

  if (appliedPromoObj && promoMeetsMin) {
    if (appliedPromoObj.discountType === 'fixed') {
      discountAmount = Math.min(subtotal, Math.round(appliedPromoObj.discountValue));
    } else if (appliedPromoObj.discountType === 'percent') {
      discountAmount = Math.round((subtotal * appliedPromoObj.discountValue) / 100);
    }
    promoFreeShipping = Boolean(appliedPromoObj.freeShipping);
    if (appliedPromoObj.freeGiftName) {
      promoGiftText =
        lang === 'en' && appliedPromoObj.freeGiftNameEn
          ? appliedPromoObj.freeGiftNameEn
          : appliedPromoObj.freeGiftName;
    }
  }

  const deliveryAnalysis = analyzeCartDelivery(cartItems);
  const isPickupOnlyCart = deliveryAnalysis.mode === 'pickup_only';
  const isPenangDeliveryCart = deliveryAnalysis.mode === 'penang_only_or_pickup';

  const freeShippingThreshold = settings.freeShippingThreshold || 300;
  const remainingForFreeShipping = Math.max(0, freeShippingThreshold - subtotal);
  const isFreeShipping = remainingForFreeShipping === 0 || promoFreeShipping || isPickupOnlyCart;
  const shippingFee = subtotal === 0 || isFreeShipping ? 0 : settings.defaultShippingFee;
  const total = Math.max(0, subtotal - discountAmount + shippingFee);

  // Free floss promo: Spend RM 100 on cookies/pastries
  const cookiesSubtotal = cartItems
    .filter((i) => i.product.category === 'cookies')
    .reduce((acc, i) => acc + (itemPriceHelper(i)) * i.quantity, 0);
  const isCookiesPromoEnabled = settings.freeFlossPromoActive !== false;
  const isCookiesEligible = isCookiesPromoEnabled && cookiesSubtotal >= 100;
  const remainingForCookiesPromo = Math.max(0, 100 - cookiesSubtotal);

  function itemPriceHelper(i: CartItem) {
    return i.selectedPrice !== undefined ? i.selectedPrice : i.product.price;
  }

  // Limited-time promo (until Feb 28): Buy ANY 500g Bak Kwa -> Free 50g Crispy Pork Floss
  const bakKwa500gPromo = getBakKwa500gPromoSummary(cartItems, lang);

  const combinedFreeGifts = [
    bakKwa500gPromo.giftLabel,
    isCookiesEligible ? t('50g 招牌酥脆肉鬆 (年餅滿百贈品)', '50g Crispy Meat Floss (RM100 Cookies Promo)') : '',
    promoGiftText ? `${promoGiftText} (${appliedPromoObj?.code})` : '',
  ]
    .filter(Boolean)
    .join(' + ');

  const applyCodeByString = (rawCode: string) => {
    const cleanCode = rawCode.trim().toUpperCase();
    if (!cleanCode) return;

    const matched = availablePromoCodes.find((p) => p.code.toUpperCase() === cleanCode);
    if (!matched) {
      setAppliedPromoObj(null);
      setPromoError(t('無效或已停用的優惠碼', 'Invalid or inactive promo code'));
      return;
    }

    if (matched.minSpend && matched.minSpend > 0 && subtotal < matched.minSpend) {
      setAppliedPromoObj(null);
      setPromoError(
        t(
          `此優惠碼需消費滿 RM ${matched.minSpend} 方可使用（還差 RM ${matched.minSpend - subtotal}）`,
          `Minimum spend RM ${matched.minSpend} required (add RM ${matched.minSpend - subtotal} more)`
        )
      );
      return;
    }

    setPromoInput(matched.code);
    setAppliedPromoObj(matched);
    setPromoError(null);
  };

  const handleApplyPromo = (e: React.FormEvent) => {
    e.preventDefault();
    applyCodeByString(promoInput);
  };

  const handleClearPromo = () => {
    setPromoInput('');
    setAppliedPromoObj(null);
    setPromoError(null);
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-stone-950/50 backdrop-blur-xs no-print">
      <div className="absolute inset-y-0 right-0 max-w-full flex pl-6 sm:pl-10">
        <div className="w-screen max-w-md bg-white dark:bg-stone-900 shadow-2xl border-l border-stone-200 dark:border-stone-800 flex flex-col animate-in slide-in-from-right duration-300">
          
          {/* Header */}
          <div className="px-5 sm:px-6 py-4 sm:py-5 border-b border-stone-200 dark:border-stone-800 flex items-center justify-between bg-stone-50 dark:bg-stone-950">
            <div className="flex items-center gap-2">
              <ShoppingBag className="w-5 h-5 text-red-800 dark:text-red-400" />
              <h2 className="font-serif-brand text-lg font-bold text-stone-900 dark:text-stone-100">
                {t('購物車', 'Shopping Cart')}
              </h2>
              <span className="text-xs text-stone-500 font-mono">
                ({cartItems.reduce((acc, i) => acc + i.quantity, 0)} {t('件', 'items')})
              </span>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={t('關閉購物車', 'Close cart')}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-stone-200/90 dark:bg-stone-800 text-stone-800 dark:text-stone-100 hover:bg-stone-300 dark:hover:bg-stone-700 active:scale-95 transition shrink-0 cursor-pointer touch-manipulation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Delivery Policy / Free Shipping & Gift Progress Bar */}
          <div
            className={`px-5 sm:px-6 py-3.5 border-b text-xs space-y-2 ${
              isPickupOnlyCart
                ? 'bg-red-50/95 dark:bg-red-950/45 border-red-200 dark:border-red-900/60'
                : 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-200/70 dark:border-amber-800/40'
            }`}
          >
            {isPickupOnlyCart ? (
              <div className="flex items-start gap-2.5 text-red-900 dark:text-red-200">
                <AlertTriangle className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <p className="font-bold">
                    {t(
                      '⚠️ 此購物車含僅限自取燒臘，【只限門市自取，沒有送貨】！',
                      '⚠️ Cart contains pickup-only roast items — Store Pickup Only (No Delivery)!'
                    )}
                  </p>
                  <p className="text-[11px] text-red-800/90 dark:text-red-300/90">
                    {t(
                      `自取商品：${deliveryAnalysis.pickupOnlyItemNames.join('、')}。自取免運費 RM 0；若其他商品需要全馬送貨，請先移除自取燒臘分開下單。（一整條燒豬在檳城區可送貨）`,
                      `Pickup-only items: ${deliveryAnalysis.pickupOnlyItemNamesEn.join(', ')}. Store pickup is RM 0. Remove pickup-only items to order courier delivery for other goods. (Whole Roast Pig has Penang delivery)`
                    )}
                  </p>
                </div>
              </div>
            ) : isPenangDeliveryCart ? (
              <div className="flex items-start gap-2.5 text-amber-950 dark:text-amber-200">
                <Truck className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5 leading-relaxed">
                  <p className="font-bold">
                    {t(
                      '🍖 購物車含【一整條燒豬】：支援門市自取或【檳城區送貨】',
                      '🍖 Cart includes Whole Roast Pig: Store Pickup or Penang Delivery Only'
                    )}
                  </p>
                  <p className="text-[11px] opacity-90">
                    {t(
                      '僅限檳城地區（檳島／威省）送貨，外州恕不郵寄。',
                      'Delivery is available within Penang only; out-of-state courier is not available.'
                    )}
                  </p>
                </div>
              </div>
            ) : isFreeShipping ? (
              <p className="text-amber-950 dark:text-amber-200 font-bold flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>
                  {promoFreeShipping && remainingForFreeShipping > 0
                    ? t(`已套用優惠碼免運費 (${appliedPromoObj?.code})！`, `Free shipping unlocked via code (${appliedPromoObj?.code})!`)
                    : t(`恭喜！已達全馬快遞免運費 (滿 RM ${freeShippingThreshold})！`, `Congrats! Unlocked Free Malaysia Delivery (RM ${freeShippingThreshold}+)!`)}
                </span>
              </p>
            ) : (
              <div>
                <p className="text-stone-800 dark:text-stone-200 font-medium">
                  {t('全馬快遞滿', 'Free shipping over')}{' '}
                  <span className="font-mono font-bold text-red-900 dark:text-red-300">RM {freeShippingThreshold}</span>
                  {t(' 免運費，還差', ', add')}{' '}
                  <span className="font-mono font-black text-red-700 dark:text-red-400">
                    RM {remainingForFreeShipping}
                  </span>
                </p>
                <div className="w-full h-2 bg-stone-200 dark:bg-stone-800 rounded-full mt-1.5 overflow-hidden">
                  <div
                    className="h-full bg-red-700 transition-all duration-300"
                    style={{ width: `${Math.min(100, (subtotal / freeShippingThreshold) * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {/* Limited-Time Promo (Until Feb 28): Any 500g Bak Kwa -> Free 50g Pork Floss */}
            {bakKwa500gPromo.active && (
              <div
                className={`p-2.5 rounded-lg border text-xs font-bold ${
                  bakKwa500gPromo.freeFlossCount > 0
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200'
                    : 'bg-red-50/95 dark:bg-red-950/45 border-red-200/90 dark:border-red-800/70 text-red-900 dark:text-red-200'
                }`}
              >
                <div className="flex items-start gap-1.5 leading-snug">
                  <Gift className={`w-4 h-4 shrink-0 mt-0.5 ${bakKwa500gPromo.freeFlossCount > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`} />
                  {bakKwa500gPromo.freeFlossCount > 0 ? (
                    <span>
                      {t(
                        `已符合限時優惠！購買 ${bakKwa500gPromo.eligiblePacks} 份 500g 肉乾，已自動贈送 ${bakKwa500gPromo.freeFlossCount} 包「50g 招牌豬肉鬆」（優惠至 2 月 28 日止）！`,
                        `Promo Unlocked! ${bakKwa500gPromo.eligiblePacks}× 500g Bak Kwa in cart — FREE ${bakKwa500gPromo.freeFlossCount}× 50g Pork Floss added (Valid until Feb 28)!`
                      )}
                    </span>
                  ) : (
                    <span>
                      {t(
                        '🔥 限時優惠（至 2 月 28 日止）：凡購買任何 500g 肉乾，購物車直接免費送 1 包 50g 豬肉鬆！',
                        '🔥 Limited Promo (Until Feb 28): Buy ANY 500g Bak Kwa & get 1 FREE 50g Crispy Pork Floss automatically in cart!'
                      )}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Special Promo Note: RM 100 Cookies for 50g Floss */}
            {settings.freeFlossPromoActive !== false && (
              <div className="p-2 bg-white dark:bg-stone-900 rounded-lg border border-amber-300/80 dark:border-amber-800/60 text-xs text-amber-950 dark:text-amber-200 font-bold">
                <div className="flex items-center gap-1.5">
                  <span>🎁</span>
                  {isCookiesEligible ? (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      {t(`年餅已滿 RM ${cookiesSubtotal}，隨箱自動贈送 50g 招牌酥脆肉鬆！`, `RM ${cookiesSubtotal} cookies reached — Free 50g Crispy Floss included!`)}
                    </span>
                  ) : cookiesSubtotal > 0 ? (
                    <span>
                      {t('年餅已購', 'Cookies subtotal')} RM {cookiesSubtotal}，{t('還差', 'add')}{' '}
                      <span className="text-red-700 underline font-mono">RM {remainingForCookiesPromo}</span>{' '}
                      {t('即送 50g 肉鬆！', 'for Free 50g Floss!')}
                    </span>
                  ) : (
                    <span>
                      {t('購買傳統手工年餅滿 RM 100 即免費贈送 50g 招牌肉鬆！', 'Spend RM 100 on CNY Cookies & get Free 50g Crispy Meat Floss!')}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Items List */}
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
            {cartItems.length === 0 ? (
              <div className="py-16 text-center text-stone-400 dark:text-stone-500 space-y-3">
                <ShoppingBag className="w-12 h-12 mx-auto stroke-1 opacity-50" />
                <p className="text-base font-bold">{t('購物車目前是空的', 'Your cart is empty')}</p>
                <p className="text-xs text-stone-400">
                  {t(
                    '快去選購炭烤切片肉乾、金元寶造型肉乾、酥香肉鬆與金牌黃梨酥吧！',
                    'Browse our Charcoal Bak Kwa, Roast Meats, Floss, Cookies & Sausages!'
                  )}
                </p>
              </div>
            ) : (
              cartItems.map((item) => {
                const itemKey = `${item.productId}-${item.weightVariant || item.product.unitWeight}`;
                const itemPrice = itemPriceHelper(item);
                const itemWeight = item.weightVariant || item.product.unitWeight;
                const displayName = lang === 'en' ? item.product.nameEn : item.product.nameZh;
                const itemPolicy = getCartItemDeliveryPolicy(item);

                return (
                  <div
                    key={itemKey}
                    className="flex items-center gap-3.5 pb-4 border-b border-stone-100 dark:border-stone-800"
                  >
                    <img
                      src={item.product.image}
                      alt={displayName}
                      className="w-16 h-16 rounded-xl object-cover bg-stone-100 dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shrink-0"
                      referrerPolicy="no-referrer"
                    />

                    <div className="flex-1 min-w-0">
                      <h4 className="text-sm font-bold text-stone-900 dark:text-stone-100 truncate">
                        {displayName}
                      </h4>
                      <p className="text-xs text-stone-500 font-mono mt-0.5 font-medium flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-red-700 dark:text-red-400">RM {itemPrice}</span>
                        <span>/</span>
                        <span className="px-1.5 py-0.5 bg-stone-100 dark:bg-stone-800 rounded font-semibold text-stone-700 dark:text-stone-300">
                          {itemWeight}
                        </span>
                      </p>

                      {itemPolicy === 'pickup_only' && (
                        <div className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 text-[10px] font-bold border border-red-200/80 dark:border-red-900">
                          <MapPin className="w-3 h-3 shrink-0" />
                          <span>{t('僅限門市自取 · 無送貨', 'Store Pickup Only · No Delivery')}</span>
                        </div>
                      )}

                      {itemPolicy === 'penang_delivery_or_pickup' && (
                        <div className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 text-[10px] font-bold border border-amber-200/80 dark:border-amber-900">
                          <Truck className="w-3 h-3 shrink-0" />
                          <span>{t('門市自取 / 檳城區送貨', 'Pickup / Penang Delivery')}</span>
                        </div>
                      )}

                      <div className="flex items-center gap-2 mt-2">
                        <div className="flex items-center border border-stone-300 dark:border-stone-700 rounded-lg bg-white dark:bg-stone-900">
                          <button
                            onClick={() => onUpdateQuantity(item.productId, Math.max(1, item.quantity - 1), item.weightVariant)}
                            className="px-2.5 py-1 text-xs font-bold text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 cursor-pointer"
                          >
                            -
                          </button>
                          <span className="px-2.5 py-1 text-xs font-mono font-bold text-stone-900 dark:text-stone-100">
                            {item.quantity}
                          </span>
                          <button
                            onClick={() => onUpdateQuantity(item.productId, item.quantity + 1, item.weightVariant)}
                            className="px-2 py-0.5 text-xs text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 cursor-pointer"
                          >
                            +
                          </button>
                        </div>

                        <button
                          onClick={() => onRemoveItem(item.productId, item.weightVariant)}
                          className="p-1 text-stone-400 hover:text-red-600 transition-colors cursor-pointer"
                          title={t('刪除商品', 'Remove item')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="font-mono font-bold text-sm text-stone-900 dark:text-stone-100">
                        RM {itemPrice * item.quantity}
                      </span>
                    </div>
                  </div>
                );
              })
            )}

            {/* Auto-Included Free Gift Row in Cart when 500g Bak Kwa is selected (Valid until Feb 28) */}
            {bakKwa500gPromo.active && bakKwa500gPromo.freeFlossCount > 0 && (
              <div className="flex items-center gap-3.5 p-3 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/35 border border-emerald-300/90 dark:border-emerald-800/70">
                <div className="relative shrink-0">
                  <img
                    src={IMG_FLOSS}
                    alt={t('50g 招牌豬肉鬆贈品', 'Free 50g Crispy Pork Floss')}
                    className="w-14 h-14 rounded-xl object-cover border border-emerald-300 dark:border-emerald-700"
                    referrerPolicy="no-referrer"
                  />
                  <span className="absolute -top-1.5 -left-1.5 px-1.5 py-0.5 rounded-md bg-red-700 text-white text-[9px] font-black shadow-xs">
                    {t('贈品', 'FREE')}
                  </span>
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h4 className="text-sm font-bold text-emerald-950 dark:text-emerald-100">
                      {t('招牌酥脆豬肉鬆（50g 贈品）', 'Crispy Pork Floss (50g Gift)')}
                    </h4>
                  </div>
                  <p className="text-[11px] text-emerald-800 dark:text-emerald-300 mt-0.5 leading-snug">
                    {t(
                      '買任何 500g 肉乾自動免費附贈 · 限時至 2 月 28 日止',
                      'Auto-included with any 500g Bak Kwa · Valid until Feb 28'
                    )}
                  </p>
                  <div className="inline-flex items-center gap-1.5 mt-1.5 px-2 py-0.5 rounded-md bg-white dark:bg-stone-900 border border-emerald-300/80 dark:border-emerald-800 text-[11px] font-mono font-bold text-emerald-800 dark:text-emerald-300">
                    <Gift className="w-3 h-3 shrink-0" />
                    <span>
                      50g × {bakKwa500gPromo.freeFlossCount} {t('包', 'pack(s)')}
                    </span>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className="font-mono font-black text-sm text-emerald-700 dark:text-emerald-400 block">
                    RM 0
                  </span>
                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                    {t('免費贈送', 'FREE')}
                  </span>
                </div>
              </div>
            )}

            {/* Auto-Included Free Gift Row in Cart when Cookies reach RM 100+ */}
            {isCookiesEligible && (
              <div className="flex items-center gap-3.5 p-3 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/35 border border-emerald-300/90 dark:border-emerald-800/70">
                <div className="relative shrink-0">
                  <img
                    src={IMG_FLOSS}
                    alt={t('50g 招牌酥脆肉鬆（年餅滿百贈品）', 'Free 50g Crispy Meat Floss (Cookies Promo)')}
                    className="w-14 h-14 rounded-xl object-cover border border-emerald-300 dark:border-emerald-700"
                    referrerPolicy="no-referrer"
                  />
                  <span className="absolute -top-1.5 -left-1.5 px-1.5 py-0.5 rounded-md bg-red-700 text-white text-[9px] font-black shadow-xs">
                    {t('贈品', 'FREE')}
                  </span>
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h4 className="text-sm font-bold text-emerald-950 dark:text-emerald-100">
                      {t('招牌酥脆肉鬆（50g 年餅贈品）', 'Crispy Meat Floss (50g Cookies Gift)')}
                    </h4>
                  </div>
                  <p className="text-[11px] text-emerald-800 dark:text-emerald-300 mt-0.5 leading-snug">
                    {t(
                      `購買傳統手工年餅滿 RM 100 自動免費附贈（目前年餅小計 RM ${cookiesSubtotal}）`,
                      `Auto-included with RM 100+ handmade cookies (Cookies subtotal RM ${cookiesSubtotal})`
                    )}
                  </p>
                  <div className="inline-flex items-center gap-1.5 mt-1.5 px-2 py-0.5 rounded-md bg-white dark:bg-stone-900 border border-emerald-300/80 dark:border-emerald-800 text-[11px] font-mono font-bold text-emerald-800 dark:text-emerald-300">
                    <Gift className="w-3 h-3 shrink-0" />
                    <span>50g × 1 {t('包', 'pack')}</span>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className="font-mono font-black text-sm text-emerald-700 dark:text-emerald-400 block">
                    RM 0
                  </span>
                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                    {t('免費贈送', 'FREE')}
                  </span>
                </div>
              </div>
            )}

            {/* Auto-Included Free Gift Row in Cart when an active Promo Code includes a Free Gift */}
            {promoGiftText && (
              <div className="flex items-center gap-3.5 p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/35 border border-amber-300/90 dark:border-amber-800/70">
                <div className="w-12 h-12 rounded-xl bg-amber-100 dark:bg-amber-900/50 border border-amber-300 dark:border-amber-700 flex items-center justify-center shrink-0">
                  <Gift className="w-6 h-6 text-red-700 dark:text-amber-300" />
                </div>

                <div className="flex-1 min-w-0">
                  <h4 className="text-sm font-bold text-amber-950 dark:text-amber-100">
                    {promoGiftText}
                  </h4>
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5 leading-snug">
                    {t(
                      `優惠碼 ${appliedPromoObj?.code} 隨單免費贈品`,
                      `Free gift from promo code ${appliedPromoObj?.code}`
                    )}
                  </p>
                </div>

                <div className="text-right shrink-0">
                  <span className="font-mono font-black text-sm text-emerald-700 dark:text-emerald-400 block">
                    RM 0
                  </span>
                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                    {t('免費贈送', 'FREE')}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Footer & Checkout Area */}
          {cartItems.length > 0 && (
            <div className="p-5 sm:p-6 border-t border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-950 space-y-3.5">
              
              {/* Dynamic Promo Code Form */}
              <form onSubmit={handleApplyPromo} className="space-y-2">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Tag className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-stone-400" />
                    <input
                      type="text"
                      value={promoInput}
                      onChange={(e) => setPromoInput(e.target.value)}
                      placeholder={t('請輸入優惠碼', 'Enter promo code')}
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-stone-900 border border-stone-300 dark:border-stone-700 rounded-md text-stone-900 dark:text-stone-100 uppercase font-mono"
                    />
                  </div>
                  {appliedPromoObj ? (
                    <button
                      type="button"
                      onClick={handleClearPromo}
                      className="px-3 py-1.5 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md transition-colors cursor-pointer"
                    >
                      {t('移除', 'Clear')}
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="px-3 py-1.5 text-xs font-bold text-white bg-stone-800 hover:bg-stone-900 dark:bg-stone-700 rounded-md transition-colors cursor-pointer"
                    >
                      {t('套用', 'Apply')}
                    </button>
                  )}
                </div>

                {promoError && (
                  <p className="text-[11px] text-red-600 dark:text-red-400 font-semibold">
                    {promoError}
                  </p>
                )}

                {appliedPromoObj && !promoMeetsMin && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 font-semibold">
                    {t(
                      `優惠碼 ${appliedPromoObj.code} 需滿 RM ${appliedPromoObj.minSpend} 才會生效`,
                      `Code ${appliedPromoObj.code} requires RM ${appliedPromoObj.minSpend} minimum spend`
                    )}
                  </p>
                )}

                {appliedPromoObj && promoMeetsMin && (
                  <div className="p-2 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg text-[11px] text-emerald-800 dark:text-emerald-200 font-bold flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>
                      {t('已套用', 'Applied')} {appliedPromoObj.code}：
                      {lang === 'en' && appliedPromoObj.titleEn ? appliedPromoObj.titleEn : appliedPromoObj.titleZh}
                    </span>
                  </div>
                )}
              </form>

              {/* Unlocked Free Gift Alert */}
              {combinedFreeGifts && (
                <div className="p-2 bg-amber-50 dark:bg-amber-950/40 border border-amber-300/80 dark:border-amber-800 rounded-lg text-[11px] text-amber-950 dark:text-amber-200 font-bold flex items-center gap-1.5">
                  <Gift className="w-4 h-4 text-red-700 shrink-0" />
                  <span>{t('隨單免費贈送：', 'Included Free Gift: ')}{combinedFreeGifts}</span>
                </div>
              )}

              {/* Price Breakdown */}
              <div className="space-y-1.5 text-xs text-stone-600 dark:text-stone-400">
                <div className="flex justify-between">
                  <span>{t('商品小計 Subtotal', 'Subtotal')}</span>
                  <span className="font-mono text-stone-900 dark:text-stone-100">RM {subtotal}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-red-700 dark:text-red-400 font-medium">
                    <span>{t('優惠折扣 Discount', 'Promo Discount')} ({appliedPromoObj?.code})</span>
                    <span className="font-mono">-RM {discountAmount}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="flex items-center gap-1">
                    {isPickupOnlyCart
                      ? t('配送方式（僅限門市自取）', 'Delivery (Store Pickup Only)')
                      : isPenangDeliveryCart
                      ? t('運費（門市自取 / 檳城區送貨）', 'Delivery (Pickup / Penang Only)')
                      : t('快遞運費 (西馬 / 東馬)', 'Delivery Fee')}
                    {!isPickupOnlyCart && promoFreeShipping && promoMeetsMin && (
                      <span className="text-[10px] bg-blue-100 text-blue-800 px-1.5 rounded font-bold flex items-center gap-0.5">
                        <Truck className="w-2.5 h-2.5" />
                        {t('免運碼', 'Promo')}
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-stone-900 dark:text-stone-100">
                    {isPickupOnlyCart
                      ? t('自取免運 (RM 0)', 'Pickup Free (RM 0)')
                      : shippingFee === 0
                      ? t('免費 Free', 'Free')
                      : `RM ${shippingFee}`}
                  </span>
                </div>
                <div className="flex justify-between items-center text-sm font-bold text-stone-900 dark:text-stone-100 pt-2 border-t border-stone-200 dark:border-stone-800">
                  <span>{t('應付總額 Total', 'Total')}</span>
                  <span className="font-mono text-base text-red-800 dark:text-red-400">
                    RM {total}
                  </span>
                </div>
              </div>

              {/* Pre-Checkout Roast Delivery Reminder */}
              {isPickupOnlyCart && (
                <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-[11px] font-bold text-red-800 dark:text-red-200 flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" />
                  <span>
                    {t(
                      '提醒：本單含自取燒臘，結帳僅限門市自取，沒有送貨服務。',
                      'Note: Pickup-only roast item(s) in cart — checkout is Store Pickup Only.'
                    )}
                  </span>
                </div>
              )}

              {isPenangDeliveryCart && (
                <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 text-[11px] font-bold text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
                  <Truck className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                  <span>
                    {t(
                      '提醒：一整條燒豬僅支援門市自取或檳城區送貨（外州不送）。',
                      'Note: Whole Roast Pig supports Store Pickup or Penang Delivery only.'
                    )}
                  </span>
                </div>
              )}

              {/* Checkout Button */}
              <button
                onClick={() =>
                  onProceedToCheckout({
                    discount: discountAmount,
                    promoCode: appliedPromoObj && promoMeetsMin ? appliedPromoObj.code : '',
                    freeShipping: Boolean(promoFreeShipping && promoMeetsMin),
                    freeGiftName: combinedFreeGifts || undefined,
                  })
                }
                className="w-full py-3 px-4 text-xs font-semibold text-white bg-red-800 hover:bg-red-900 dark:bg-red-700 dark:hover:bg-red-600 rounded-lg transition-all flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-98"
              >
                <span>
                  {isPickupOnlyCart
                    ? t('前往結帳（僅限門市自取）', 'Checkout (Store Pickup Only)')
                    : t('前往結帳並上傳付款截圖', 'Proceed to Checkout & QR Payment')}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>

            </div>
          )}

        </div>
      </div>
    </div>
  );
};
