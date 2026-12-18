import { CustomError } from '../../libs/fastify/errors';
import { convertCentAmountToIngridAmount } from './money';
import type { Cart, FieldContainer, LineItem } from '@commercetools/platform-sdk';
import type {
  IngridCart,
  IngridCartItem,
  IngridCreateSessionRequestPayload,
  IngridDeliveryAddress,
  IngridShippingDate,
} from '../../clients/ingrid/types/ingrid.client.type';
import { appLogger } from '../../libs/logger';

/**
 * Transform commercetools cart to ingrid cart
 *
 * @param {Cart} ctCart - commercetools cart
 *
 * @returns {IngridCreateSessionRequestPayload} ingrid cart
 *
 * @throws {CustomError} When cart is empty
 */
export const transformCommercetoolsCartToIngridPayload = (
  ctCart: Cart,
  voucherCodes?: string[],
): IngridCreateSessionRequestPayload => {
  if (ctCart.lineItems.length === 0) {
    throw new CustomError({
      message: 'Cart is empty',
      code: 'CART_IS_EMPTY',
      httpErrorStatus: 400,
    });
  }

  const transformedCart = transformCommercetoolsCartToIngridCart(ctCart, voucherCodes);

  const payload: IngridCreateSessionRequestPayload = {
    cart: transformedCart,
    locales: [ctCart.locale!],
    purchase_country: ctCart.shippingAddress?.country ?? ctCart.country!,
    purchase_currency: ctCart.totalPrice.currencyCode,
  };

  if (ctCart.shippingAddress) {
    const deliveryAddress: IngridDeliveryAddress = {
      external_id: ctCart.shippingAddress.id ?? '',
      address_lines: [`${ctCart.shippingAddress.streetName ?? ''} ${ctCart.shippingAddress.streetNumber ?? ''}`],
      apartment_number: ctCart.shippingAddress.apartment ?? '',
      city: ctCart.shippingAddress.city ?? '',
      country: ctCart.shippingAddress.country ?? '',
      first_name: ctCart.shippingAddress.firstName ?? '',
      last_name: ctCart.shippingAddress.lastName ?? '',
      street: ctCart.shippingAddress.streetName ?? '',
      street_number: ctCart.shippingAddress.streetNumber ?? '',
      postal_code: ctCart.shippingAddress.postalCode ?? '',
      region: ctCart.shippingAddress.region ?? undefined,
      phone: ctCart.shippingAddress.phone ?? '',
      email: ctCart.shippingAddress.email ?? '',
      company_name: ctCart.shippingAddress.company,
    };

    payload.prefill_delivery_address = deliveryAddress;
  }
  return payload;
};

/**
 * Convert commercetools cart to ingrid cart
 *
 * @param {Cart} ctCart - commercetools cart
 *
 * @returns {IngridCart} ingrid cart
 */
const transformCommercetoolsCartToIngridCart = (ctCart: Cart, voucherCodes?: string[]): IngridCart => {
  const totalLineItemsDiscount = calculateTotalLineItemsDiscount(ctCart.lineItems);

  // on current items, discountOnTotalPrice is undefined
  const totalDiscount = convertCentAmountToIngridAmount(
    (ctCart.discountOnTotalPrice?.discountedAmount.centAmount ?? 0) + totalLineItemsDiscount,
    ctCart.totalPrice.fractionDigits,
  );

  const lineItems = transformCommercetoolsLineItemsToIngridCartItems(ctCart.lineItems, ctCart.locale!, ctCart.id);
  const ingridCart: IngridCart = {
    total_value: deductShippingCostFromCartTotalPrice(ctCart),
    total_discount: totalDiscount,
    items: lineItems,
    cart_id: ctCart.id,
    attributes: transformCommercetoolsCustomFieldsToIngridCustomFields(ctCart.custom?.fields ?? {}),
  };
  if (voucherCodes && voucherCodes.length > 0) {
    ingridCart.vouchers = voucherCodes;
  }
  return ingridCart;
};

/**
 * Checks whether an Ingrid checkout session's cart items have drifted from a commercetools
 * cart's current line items, by SKU and quantity.
 *
 * @remarks
 * `update()` only pushes a full cart refresh to Ingrid when the compared total price differs,
 * which misses a same-priced product swap (e.g. one SKU replaced by another of equal price,
 * or a cart edit that happens to net out to the same total) - this catches those cases too, so
 * `update()` can push a cart refresh to Ingrid on item drift even when the price matches.
 *
 * @param ingridCartItems - items currently on the Ingrid checkout session's cart
 * @param cartLineItems - the commercetools cart's current line items
 *
 * @returns {boolean} true if the two item sets don't match (by SKU and quantity)
 */
export const isIngridCartStaleAgainstCart = (ingridCartItems: IngridCartItem[], cartLineItems: LineItem[]): boolean => {
  // commercetools SKUs are case-sensitive and distinct SKUs can differ only by case, so compare
  // them as-is - the payload sent to Ingrid preserves the cart's own SKU casing too.
  const toSkuQuantityMap = (items: { sku: string; quantity: number }[]): Map<string, number> =>
    items.reduce((map, item) => {
      const sku = item.sku;
      map.set(sku, (map.get(sku) ?? 0) + item.quantity);
      return map;
    }, new Map<string, number>());

  const ingridSkus = toSkuQuantityMap(
    ingridCartItems.map((item) => ({
      sku: item.sku ?? '',
      quantity: item.quantity,
    })),
  );
  const cartSkus = toSkuQuantityMap(
    cartLineItems.map((item) => ({
      sku: item.variant.sku ?? '',
      quantity: item.quantity,
    })),
  );

  if (ingridSkus.size !== cartSkus.size) {
    return true;
  }

  for (const [sku, quantity] of cartSkus) {
    if (ingridSkus.get(sku) !== quantity) {
      return true;
    }
  }

  return false;
};

export const deductShippingCostFromCartTotalPrice = (ctCart: Cart): number => {
  const shippingInfo = ctCart.shippingInfo;
  // deduct the shipping cost the cart total actually contains: a shipping cart discount lowers
  // "taxedPrice" and "discountedPrice", while "price" stays at the undiscounted amount.
  // Only use "taxedPrice.totalGross" (tax inclusive) when the cart total below is also tax
  // inclusive ("ctCart.taxedPrice" set); otherwise it would deduct a gross amount from a total
  // that may not include that shipping tax.
  const shippingCost = ctCart.taxedPrice
    ? (shippingInfo?.taxedPrice?.totalGross.centAmount ??
      shippingInfo?.discountedPrice?.value.centAmount ??
      shippingInfo?.price.centAmount ??
      0)
    : (shippingInfo?.discountedPrice?.value.centAmount ?? shippingInfo?.price.centAmount ?? 0);
  const totalCartPrice = ctCart.taxedPrice?.totalGross.centAmount ?? ctCart.totalPrice.centAmount; // use "taxedPrice.totalGross" because Ingrid accepts tax inclusive price.
  // a cart-level voucher can discount the merchandise total close to or below the shipping cost;
  // Ingrid rejects a negative cart.total_value outright, so floor it at 0 rather than send that.
  return convertCentAmountToIngridAmount(Math.max(totalCartPrice - shippingCost, 0), ctCart.totalPrice.fractionDigits);
};

/**
 * Convert commercetools line items to ingrid cart items
 *
 * @param {LineItem[]} items - commercetools line items
 * @param {string} locale - commercetools locale
 * @param {string} cartId - commercetools cart id, for log correlation
 *
 * @returns {IngridCartItem[]} ingrid cart items
 */
const transformCommercetoolsLineItemsToIngridCartItems = (
  items: LineItem[],
  locale: string,
  cartId: string,
): IngridCartItem[] => {
  return items.map((item) => transformCommercetoolsLineItemToIngridCartItem(item, locale, cartId));
};

/**
 * Convert commercetools line item to ingrid cart item
 *
 * @param {LineItem} item - commercetools line item
 * @param {string} locale - commercetools locale
 * @param {string} cartId - commercetools cart id, for log correlation
 *
 * @returns {IngridCartItem} ingrid cart item
 */
const transformCommercetoolsLineItemToIngridCartItem = (
  item: LineItem,
  locale: string,
  cartId: string,
): IngridCartItem => {
  const imageUrl = getImageUrl(item);
  const lineItemDiscount = calculateLineItemDiscount(item);

  const weight = item.variant.attributes?.find((attr) => attr.name.toLocaleLowerCase() === 'weight')?.value;
  const height = item.variant.attributes?.find((attr) => attr.name.toLocaleLowerCase() === 'height')?.value;
  const width = item.variant.attributes?.find((attr) => attr.name.toLocaleLowerCase() === 'width')?.value;
  const length = item.variant.attributes?.find((attr) => attr.name.toLocaleLowerCase() === 'length')?.value;
  const shippingDate: IngridShippingDate | undefined = transformCommercetoolsHandlingTimeToShippingDate(
    cartId,
    item.id,
    item.custom?.fields ?? {},
  ); // item.custom.fields may be undefined
  const ingridCartItem: IngridCartItem = {
    attributes: transformCommercetoolsCustomFieldsToIngridCustomFields(item.custom?.fields ?? {}), // item.custom.fields may be undefined
    // item.price.value can be a HighPrecisionMoney, whose fractionDigits describes
    // preciseAmount, not centAmount; item.totalPrice is always CentPrecisionMoney, so its
    // fractionDigits reliably matches the currency's standard precision used by centAmount.
    discount: convertCentAmountToIngridAmount(lineItemDiscount, item.totalPrice.fractionDigits),
    image_url: imageUrl,
    name: item.name[locale]!,
    shipping_date: shippingDate,
    // use "taxedPrice.totalGross" because Ingrid accepts tax inclusive price.
    price: convertCentAmountToIngridAmount(
      item.taxedPrice?.totalGross.centAmount ?? item.price.value.centAmount,
      item.totalPrice.fractionDigits,
    ),
    quantity: item.quantity,
    sku: item.variant.sku!,
    weight,
    dimensions: {
      height,
      width,
      length,
    },
  };

  return ingridCartItem;
};

/**
 * Transform commercetools custom fields to ingrid custom fields
 *
 * @param {FieldContainer} fields - commercetools field container
 *
 * @returns {string[]} array of strings from ingridAttributes field, or empty array if not present
 */
const transformCommercetoolsCustomFieldsToIngridCustomFields = (fields: FieldContainer): string[] => {
  const ingridAttributes = fields.ingridAttributes;

  // Check if ingridAttributes exists and is an array
  if (Array.isArray(ingridAttributes)) {
    return ingridAttributes;
  }

  return [];
};

/**
 * Transform handling time stored inside commercetools line item custom fields to ingrid shipping date
 *
 * @param {string} cartId - commercetools cart id, for log correlation
 * @param {string} lineItemId - commercetools line item id
 * @param {FieldContainer} fields - commercetools field container
 *
 * @returns {IngridShippingDate|undefined} ingrid shipping date or undefined if handling time is not found in commercetools line item custom fields
 */
const transformCommercetoolsHandlingTimeToShippingDate = (
  cartId: string,
  lineItemId: string,
  fields: FieldContainer,
): IngridShippingDate | undefined => {
  const numberOfHandlingDays = Object.entries(fields)
    .filter(([key, _value]) => key.toLowerCase() === 'handlingtime')
    .map(([_, value]) => value)[0]; // numberOfHandlingDays would be undefined if not found

  if (isNaN(Number(numberOfHandlingDays)) || Number(numberOfHandlingDays) < 0) {
    appLogger.error(`Invalid handling time for cart ${cartId}, line item ${lineItemId}: ${numberOfHandlingDays}`);
    return undefined;
  }

  const shippingDate = new Date(Date.now() + 1000 * 60 * 60 * 24 * Number(numberOfHandlingDays));
  const shippingDateStartTime = new Date(shippingDate.setHours(0, 0, 0, 0)); // Set to start of the day
  const shippingDateEndTime = new Date(shippingDate.setHours(23, 59, 59, 999)); // Set to end of the day

  const ingridShippingDate: IngridShippingDate = {
    end: shippingDateEndTime.toISOString(),
    start: shippingDateStartTime.toISOString(),
  };

  appLogger.info(
    `[HANDLING-TIME]: Cart ${cartId}, line item ${lineItemId} using handlingTime ${Number(numberOfHandlingDays)} day(s), shipping_date ${ingridShippingDate.start} - ${ingridShippingDate.end}.`,
  );

  return ingridShippingDate;
};

/**
 * Get image url
 *
 * @param {LineItem} item - commercetools line item
 *
 * @returns {string} image url or empty string if no image url is found
 */
const getImageUrl = (item: LineItem): string => {
  const image_url = item.variant.images?.[0]?.url || item.variant.assets?.[0]?.sources?.[0]?.uri;
  if (!image_url) {
    return '';
  }
  return image_url;
};

/**
 * Calculate total line item discount
 *
 * @param {LineItem[]} items - commercetools line items
 *
 * @returns {number} total line item discount
 */
const calculateTotalLineItemsDiscount = (items: LineItem[]): number => {
  return items.reduce((acc, item) => {
    return acc + calculateLineItemDiscount(item);
  }, 0);
};

/**
 * Calculate line item discount
 *
 * @param {LineItem} lineItem - commercetools line item
 *
 * @returns {number} line item discount
 */
const calculateLineItemDiscount = (lineItem: LineItem): number => {
  // difference between normal price and discount, will be 0 if no discount is set
  const totalDiscountOnProduct =
    (lineItem.price.value.centAmount -
      (lineItem.price.discounted?.value.centAmount ?? lineItem.price.value.centAmount)) *
    lineItem.quantity;

  let totalDiscountOnLineItem = 0;
  if (lineItem.discountedPricePerQuantity && lineItem.discountedPricePerQuantity.length > 0) {
    const totalDiscountedPrice = lineItem.discountedPricePerQuantity.reduce((acc, item) => {
      return acc + item.discountedPrice.value.centAmount * item.quantity;
    }, 0);
    totalDiscountOnLineItem =
      (lineItem.price.discounted?.value.centAmount ?? lineItem.price.value.centAmount) * lineItem.quantity -
      totalDiscountedPrice;
  }

  return totalDiscountOnProduct + totalDiscountOnLineItem;
};
