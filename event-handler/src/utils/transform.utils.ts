import type {
  BaseAddress,
  FieldContainer,
  LineItem,
  Order,
} from '@commercetools/platform-sdk';
import type {
  IngridCartItem,
  IngridDeliveryAddress,
  IngridShippingDate,
} from '../client/ingrid/types/ingrid.client.type';
import { convertCentAmountToIngridAmount } from './money.utils';

/**
 * Transform an Ingrid delivery address to a commercetools base address.
 *
 * @param address - Ingrid delivery address
 *
 * @returns {BaseAddress}
 */
export const transformIngridAddressToCommercetoolsAddress = (
  address: IngridDeliveryAddress
): BaseAddress => {
  return {
    firstName: address.first_name,
    lastName: address.last_name,
    streetName: address.street,
    streetNumber: address.street_number,
    postalCode: address.postal_code,
    apartment: address.apartment_number,
    city: address.city,
    country: address.country,
    region: address.region,
    phone: address.phone,
    email: address.email,
  };
};

/**
 * Transform commercetools order line items to Ingrid cart items.
 *
 * @remarks
 * Mirrors `transformCommercetoolsLineItemToIngridCartItem` in the processor package (which does
 * the same for a cart's line items - commercetools' `LineItem` type is shared by `Cart` and
 * `Order`), except it deliberately leaves out `shipping_date`: that field is an estimate of when
 * an item will ship, computed from "now" plus the item's handling time, and is meant to be fixed
 * at checkout time. Recomputing it here (potentially after the order has already been placed)
 * would silently push the shipped promise later rather than reflect the one actually made to the
 * customer at checkout. A caller correcting an existing session's cart should reattach the
 * original `shipping_date` for items that are being kept, via `preserveRetainedShippingDates`.
 *
 * @param lineItems - commercetools order line items
 * @param locale - commercetools order locale
 *
 * @returns {IngridCartItem[]}
 */
export const transformCommercetoolsLineItemsToIngridCartItems = (
  lineItems: LineItem[],
  locale: string
): IngridCartItem[] =>
  lineItems.map((item) => transformLineItemToIngridCartItem(item, locale));

const transformLineItemToIngridCartItem = (
  item: LineItem,
  locale: string
): IngridCartItem => {
  const weight = findVariantAttributeValue(item, 'weight');
  const height = findVariantAttributeValue(item, 'height');
  const width = findVariantAttributeValue(item, 'width');
  const length = findVariantAttributeValue(item, 'length');

  return {
    attributes: transformCustomFieldsToIngridAttributes(
      item.custom?.fields ?? {}
    ),
    // item.price.value can be a HighPrecisionMoney, whose fractionDigits describes
    // preciseAmount, not centAmount; item.totalPrice is always CentPrecisionMoney, so its
    // fractionDigits reliably matches the currency's standard precision used by centAmount.
    discount: convertCentAmountToIngridAmount(
      calculateLineItemDiscount(item),
      item.totalPrice.fractionDigits
    ),
    image_url: getImageUrl(item),
    name: item.name[locale] ?? Object.values(item.name)[0] ?? '',
    // use "taxedPrice.totalGross" because Ingrid accepts tax inclusive price.
    price: convertCentAmountToIngridAmount(
      item.taxedPrice?.totalGross.centAmount ?? item.price.value.centAmount,
      item.totalPrice.fractionDigits
    ),
    quantity: item.quantity,
    sku: item.variant.sku ?? '',
    weight,
    dimensions: {
      height,
      width,
      length,
    },
  };
};

const findVariantAttributeValue = (
  item: LineItem,
  attributeName: string
): unknown =>
  item.variant.attributes?.find(
    (attr) => attr.name.toLocaleLowerCase() === attributeName
  )?.value;

const getImageUrl = (item: LineItem): string =>
  item.variant.images?.[0]?.url ||
  item.variant.assets?.[0]?.sources?.[0]?.uri ||
  '';

/**
 * Transform commercetools custom fields (from either a line item or the order/cart itself) to the
 * `ingridAttributes` string list Ingrid's cart/cart item `attributes` field expects.
 *
 * @param fields - commercetools custom fields
 *
 * @returns {string[]}
 */
export const transformCustomFieldsToIngridAttributes = (
  fields: FieldContainer
): string[] => {
  const ingridAttributes = fields.ingridAttributes;
  return Array.isArray(ingridAttributes) ? ingridAttributes : [];
};

/**
 * Computes an order's total discount - across all line items plus any discount on the order's
 * total price - in Ingrid's hundredths-of-major-unit convention.
 *
 * @remarks
 * Mirrors how the processor package computes this for a `Cart`: commercetools `Order` carries
 * the same `discountOnTotalPrice` field as `Cart` (it's a lump-sum discount on the order/cart
 * total, separate from and not folded into any per-line-item discount).
 *
 * @param order - commercetools order
 *
 * @returns {number} total discount across the order's line items and its total price
 */
export const calculateOrderTotalDiscount = (order: Order): number => {
  const totalLineItemsDiscount = order.lineItems.reduce(
    (acc, item) => acc + calculateLineItemDiscount(item),
    0
  );
  const totalDiscount =
    (order.discountOnTotalPrice?.discountedAmount.centAmount ?? 0) +
    totalLineItemsDiscount;
  return convertCentAmountToIngridAmount(
    totalDiscount,
    order.totalPrice.fractionDigits
  );
};

const calculateLineItemDiscount = (lineItem: LineItem): number => {
  // difference between normal price and discount, will be 0 if no discount is set
  const totalDiscountOnProduct =
    (lineItem.price.value.centAmount -
      (lineItem.price.discounted?.value.centAmount ??
        lineItem.price.value.centAmount)) *
    lineItem.quantity;

  let totalDiscountOnLineItem = 0;
  if (
    lineItem.discountedPricePerQuantity &&
    lineItem.discountedPricePerQuantity.length > 0
  ) {
    const totalDiscountedPrice = lineItem.discountedPricePerQuantity.reduce(
      (acc, item) =>
        acc + item.discountedPrice.value.centAmount * item.quantity,
      0
    );
    totalDiscountOnLineItem =
      (lineItem.price.discounted?.value.centAmount ??
        lineItem.price.value.centAmount) *
        lineItem.quantity -
      totalDiscountedPrice;
  }

  return totalDiscountOnProduct + totalDiscountOnLineItem;
};

/**
 * Computes an order's total value excluding shipping, in Ingrid's hundredths-of-major-unit
 * convention - mirrors how the Ingrid cart's own `total_value` is derived during checkout.
 *
 * @param order - commercetools order
 *
 * @returns {number} the order total minus shipping cost, floored at 0
 */
export const deductShippingCostFromOrderTotalPrice = (order: Order): number => {
  const shippingInfo = order.shippingInfo;
  const shippingCost = order.taxedPrice
    ? (shippingInfo?.taxedPrice?.totalGross.centAmount ??
      shippingInfo?.discountedPrice?.value.centAmount ??
      shippingInfo?.price.centAmount ??
      0)
    : (shippingInfo?.discountedPrice?.value.centAmount ??
      shippingInfo?.price.centAmount ??
      0);
  const totalOrderPrice =
    order.taxedPrice?.totalGross.centAmount ?? order.totalPrice.centAmount;
  return convertCentAmountToIngridAmount(
    Math.max(totalOrderPrice - shippingCost, 0),
    order.totalPrice.fractionDigits
  );
};

/**
 * Checks whether the item SKUs/quantities Ingrid has on file for a checkout session's cart
 * still match the line items of the commercetools order that was actually placed.
 *
 * @remarks
 * The cart Ingrid holds for a session is only ever pushed by a `/sessions/init` or
 * `/sessions/update` call made during checkout - if the commercetools cart changes afterwards
 * (e.g. an item removed) without a further call to Ingrid, the session's cart goes stale and
 * stays that way through session completion, since nothing else corrects it.
 *
 * @param ingridCartItems - items on the Ingrid checkout session's cart
 * @param orderLineItems - line items of the commercetools order that was placed
 *
 * @returns {boolean} true if the two item sets don't match (by SKU and quantity)
 */
export const isIngridCartStaleAgainstOrder = (
  ingridCartItems: IngridCartItem[],
  orderLineItems: LineItem[]
): boolean => {
  // commercetools SKUs are case-sensitive, but compare case-insensitively here since a casing
  // mismatch between what was sent to Ingrid and the order's own casing isn't a real staleness -
  // treating it as one would only trigger a harmless, unnecessary correction.
  const toSkuQuantityMap = (
    items: { sku: string; quantity: number }[]
  ): Map<string, number> =>
    items.reduce((map, item) => {
      const sku = item.sku.toLocaleLowerCase();
      map.set(sku, (map.get(sku) ?? 0) + item.quantity);
      return map;
    }, new Map<string, number>());

  const ingridSkus = toSkuQuantityMap(
    ingridCartItems.map((item) => ({
      sku: item.sku ?? '',
      quantity: item.quantity,
    }))
  );
  const orderSkus = toSkuQuantityMap(
    orderLineItems.map((item) => ({
      sku: item.variant.sku ?? '',
      quantity: item.quantity,
    }))
  );

  if (ingridSkus.size !== orderSkus.size) {
    return true;
  }

  for (const [sku, quantity] of orderSkus) {
    if (ingridSkus.get(sku) !== quantity) {
      return true;
    }
  }

  return false;
};

/**
 * Reattaches each retained item's `shipping_date` from the existing Ingrid cart onto its freshly
 * transformed counterpart, matching by SKU (case-insensitively, same as `isIngridCartStaleAgainstOrder`).
 *
 * @remarks
 * `transformCommercetoolsLineItemsToIngridCartItems` deliberately never sets `shipping_date`
 * (see its own doc comment) - so replacing a stale session's `items` with its output wholesale
 * would silently drop the already-committed dispatch date for every item that's actually being
 * kept, not just the ones that caused the staleness.
 *
 * @param newItems - freshly transformed items, built from the commercetools order
 * @param existingItems - items currently on the Ingrid session's cart
 *
 * @returns {IngridCartItem[]} `newItems` with `shipping_date` restored where a match was found
 */
export const preserveRetainedShippingDates = (
  newItems: IngridCartItem[],
  existingItems: IngridCartItem[]
): IngridCartItem[] => {
  const existingShippingDateBySku = new Map<string, IngridShippingDate>();
  existingItems.forEach((item) => {
    if (item.shipping_date) {
      existingShippingDateBySku.set(
        (item.sku ?? '').toLocaleLowerCase(),
        item.shipping_date
      );
    }
  });

  return newItems.map((item) => {
    const shippingDate = existingShippingDateBySku.get(
      item.sku.toLocaleLowerCase()
    );
    return shippingDate ? { ...item, shipping_date: shippingDate } : item;
  });
};
