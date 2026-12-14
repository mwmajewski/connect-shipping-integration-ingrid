import { describe, expect, test } from '@jest/globals';
import type { LineItem, Order } from '@commercetools/platform-sdk';
import type { IngridCartItem } from '../../src/client/ingrid/types/ingrid.client.type';
import {
  calculateOrderTotalDiscount,
  deductShippingCostFromOrderTotalPrice,
  isIngridCartStaleAgainstOrder,
  preserveRetainedShippingDates,
  transformCommercetoolsLineItemsToIngridCartItems,
  transformCustomFieldsToIngridAttributes,
} from '../../src/utils/transform.utils';

const buildLineItem = (overrides: Partial<LineItem> = {}): LineItem =>
  ({
    price: {
      value: {
        type: 'centPrecision',
        currencyCode: 'EUR',
        centAmount: 1000,
        fractionDigits: 2,
      },
    },
    quantity: 1,
    totalPrice: {
      type: 'centPrecision',
      currencyCode: 'EUR',
      centAmount: 1000,
      fractionDigits: 2,
    },
    ...overrides,
  }) as unknown as LineItem;

const buildOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    lineItems: [],
    totalPrice: {
      type: 'centPrecision',
      currencyCode: 'EUR',
      centAmount: 1000,
      fractionDigits: 2,
    },
    ...overrides,
  }) as unknown as Order;

describe('transform.utils', () => {
  describe('calculateOrderTotalDiscount', () => {
    test('shouldReturnZero_whenOrderHasNoDiscounts', () => {
      // given
      const order = buildOrder({ lineItems: [buildLineItem()] });

      // when
      const result = calculateOrderTotalDiscount(order);

      // then
      expect(result).toBe(0);
    });

    test('shouldIncludeLineItemDiscount_whenLineItemPriceIsDiscounted', () => {
      // given
      const order = buildOrder({
        lineItems: [
          buildLineItem({
            quantity: 2,
            price: {
              value: {
                type: 'centPrecision',
                currencyCode: 'EUR',
                centAmount: 1000,
                fractionDigits: 2,
              },
              discounted: {
                value: {
                  type: 'centPrecision',
                  currencyCode: 'EUR',
                  centAmount: 800,
                  fractionDigits: 2,
                },
              },
            } as LineItem['price'],
          }),
        ],
      });

      // when
      const result = calculateOrderTotalDiscount(order);

      // then: (1000 - 800) * 2 = 400 cents discount
      expect(result).toBe(400);
    });

    test('shouldIncludeDiscountOnTotalPrice_whenOrderHasOrderLevelDiscount', () => {
      // given
      const order = buildOrder({
        lineItems: [buildLineItem()],
        discountOnTotalPrice: {
          discountedAmount: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 250,
            fractionDigits: 2,
          },
        },
      } as Partial<Order>);

      // when
      const result = calculateOrderTotalDiscount(order);

      // then
      expect(result).toBe(250);
    });

    test('shouldSumLineItemAndOrderLevelDiscounts_whenBothArePresent', () => {
      // given
      const order = buildOrder({
        lineItems: [
          buildLineItem({
            price: {
              value: {
                type: 'centPrecision',
                currencyCode: 'EUR',
                centAmount: 1000,
                fractionDigits: 2,
              },
              discounted: {
                value: {
                  type: 'centPrecision',
                  currencyCode: 'EUR',
                  centAmount: 900,
                  fractionDigits: 2,
                },
              },
            } as LineItem['price'],
          }),
        ],
        discountOnTotalPrice: {
          discountedAmount: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 250,
            fractionDigits: 2,
          },
        },
      } as Partial<Order>);

      // when
      const result = calculateOrderTotalDiscount(order);

      // then: 100 (line item) + 250 (order-level) = 350
      expect(result).toBe(350);
    });

    test('shouldConvertToIngridHundredthsConvention_whenCurrencyHasFewerFractionDigits', () => {
      // given: ISK has fractionDigits 0, so a centAmount of 25 (25 kr) must convert to 2500
      const order = buildOrder({
        lineItems: [buildLineItem()],
        totalPrice: {
          type: 'centPrecision',
          currencyCode: 'ISK',
          centAmount: 1000,
          fractionDigits: 0,
        },
        discountOnTotalPrice: {
          discountedAmount: {
            type: 'centPrecision',
            currencyCode: 'ISK',
            centAmount: 25,
            fractionDigits: 0,
          },
        },
      } as Partial<Order>);

      // when
      const result = calculateOrderTotalDiscount(order);

      // then
      expect(result).toBe(2500);
    });
  });

  describe('isIngridCartStaleAgainstOrder', () => {
    test('shouldReturnFalse_whenCartMatchesOrderIgnoringSkuCase', () => {
      // given: the order's SKU is stored with different casing than what was sent to Ingrid
      const ingridCartItems = [
        { sku: 'sku-1', name: 'Item', quantity: 2, price: 1000 },
      ] as IngridCartItem[];
      const orderLineItems = [
        buildLineItem({ variant: { sku: 'SKU-1' }, quantity: 2 }),
      ] as unknown as LineItem[];

      // when
      const result = isIngridCartStaleAgainstOrder(
        ingridCartItems,
        orderLineItems
      );

      // then
      expect(result).toBe(false);
    });

    test('shouldReturnTrue_whenQuantityDiffers', () => {
      // given
      const ingridCartItems = [
        { sku: 'SKU-1', name: 'Item', quantity: 1, price: 1000 },
      ] as IngridCartItem[];
      const orderLineItems = [
        buildLineItem({ variant: { sku: 'SKU-1' }, quantity: 2 }),
      ] as unknown as LineItem[];

      // when
      const result = isIngridCartStaleAgainstOrder(
        ingridCartItems,
        orderLineItems
      );

      // then
      expect(result).toBe(true);
    });

    test('shouldReturnTrue_whenItemSetSizeDiffers', () => {
      // given: Ingrid still has a second item that was removed from the order after checkout
      const ingridCartItems = [
        { sku: 'SKU-1', name: 'Kept', quantity: 1, price: 1000 },
        { sku: 'SKU-2', name: 'Removed', quantity: 1, price: 500 },
      ] as IngridCartItem[];
      const orderLineItems = [
        buildLineItem({ variant: { sku: 'SKU-1' }, quantity: 1 }),
      ] as unknown as LineItem[];

      // when
      const result = isIngridCartStaleAgainstOrder(
        ingridCartItems,
        orderLineItems
      );

      // then
      expect(result).toBe(true);
    });

    test('shouldAggregateDuplicateSkus_whenSameSkuAppearsMultipleTimes', () => {
      // given: the order has two separate line items for the same SKU, Ingrid has one combined one
      const ingridCartItems = [
        { sku: 'SKU-1', name: 'Item', quantity: 3, price: 1000 },
      ] as IngridCartItem[];
      const orderLineItems = [
        buildLineItem({ variant: { sku: 'SKU-1' }, quantity: 1 }),
        buildLineItem({ variant: { sku: 'SKU-1' }, quantity: 2 }),
      ] as unknown as LineItem[];

      // when
      const result = isIngridCartStaleAgainstOrder(
        ingridCartItems,
        orderLineItems
      );

      // then
      expect(result).toBe(false);
    });

    test('shouldNotThrow_whenIngridCartItemHasNoSku', () => {
      // given: Ingrid's own response is not runtime-validated, so a missing sku must not crash
      // the comparison and silently skip the correction entirely
      const ingridCartItems = [
        { name: 'No sku', quantity: 1, price: 1000 },
      ] as unknown as IngridCartItem[];
      const orderLineItems = [
        buildLineItem({ variant: { sku: 'SKU-1' }, quantity: 1 }),
      ] as unknown as LineItem[];

      // when
      const call = () =>
        isIngridCartStaleAgainstOrder(ingridCartItems, orderLineItems);

      // then
      expect(call).not.toThrow();
      expect(call()).toBe(true);
    });
  });

  describe('deductShippingCostFromOrderTotalPrice', () => {
    test('shouldDeductTaxInclusiveShippingCost_whenOrderHasTaxedPrice', () => {
      // given
      const order = buildOrder({
        taxedPrice: {
          totalGross: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 10000,
            fractionDigits: 2,
          },
        },
        shippingInfo: {
          taxedPrice: {
            totalGross: {
              type: 'centPrecision',
              currencyCode: 'EUR',
              centAmount: 2000,
              fractionDigits: 2,
            },
          },
        },
      } as Partial<Order>);

      // when
      const result = deductShippingCostFromOrderTotalPrice(order);

      // then
      expect(result).toBe(8000);
    });

    test('shouldDeductDiscountedShippingPrice_whenOrderHasNoTaxedPrice', () => {
      // given
      const order = buildOrder({
        totalPrice: {
          type: 'centPrecision',
          currencyCode: 'EUR',
          centAmount: 10000,
          fractionDigits: 2,
        },
        shippingInfo: {
          discountedPrice: {
            value: {
              type: 'centPrecision',
              currencyCode: 'EUR',
              centAmount: 1500,
              fractionDigits: 2,
            },
          },
        },
      } as Partial<Order>);

      // when
      const result = deductShippingCostFromOrderTotalPrice(order);

      // then
      expect(result).toBe(8500);
    });

    test('shouldFloorAtZero_whenShippingCostExceedsOrderTotal', () => {
      // given
      const order = buildOrder({
        totalPrice: {
          type: 'centPrecision',
          currencyCode: 'EUR',
          centAmount: 500,
          fractionDigits: 2,
        },
        shippingInfo: {
          price: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 1000,
            fractionDigits: 2,
          },
        },
      } as Partial<Order>);

      // when
      const result = deductShippingCostFromOrderTotalPrice(order);

      // then
      expect(result).toBe(0);
    });
  });

  describe('transformCommercetoolsLineItemsToIngridCartItems', () => {
    test('shouldTransformLineItemFields_whenLineItemHasFullData', () => {
      // given
      const lineItem = buildLineItem({
        name: { 'en-US': 'Full Item' },
        quantity: 2,
        variant: {
          sku: 'FULL-SKU',
          attributes: [
            { name: 'weight', value: 1.5 },
            { name: 'height', value: 10 },
            { name: 'width', value: 20 },
            { name: 'length', value: 30 },
          ],
          images: [{ url: 'https://example.com/image.jpg' }],
        },
        price: {
          value: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 1000,
            fractionDigits: 2,
          },
          discounted: {
            value: {
              type: 'centPrecision',
              currencyCode: 'EUR',
              centAmount: 800,
              fractionDigits: 2,
            },
          },
        } as LineItem['price'],
        taxedPrice: {
          totalGross: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 1600,
            fractionDigits: 2,
          },
        } as LineItem['taxedPrice'],
        custom: {
          fields: { ingridAttributes: ['gift-wrap'] },
        } as LineItem['custom'],
      });

      // when
      const result = transformCommercetoolsLineItemsToIngridCartItems(
        [lineItem],
        'en-US'
      );

      // then
      expect(result).toEqual([
        {
          sku: 'FULL-SKU',
          name: 'Full Item',
          quantity: 2,
          price: 1600,
          discount: 400,
          image_url: 'https://example.com/image.jpg',
          attributes: ['gift-wrap'],
          weight: 1.5,
          dimensions: { height: 10, width: 20, length: 30 },
        },
      ]);
    });

    test('shouldFallBackToListPrice_whenLineItemHasNoTaxedPrice', () => {
      // given
      const lineItem = buildLineItem({
        name: { 'en-US': 'Plain Item' },
        variant: { sku: 'PLAIN-SKU' },
      });

      // when
      const result = transformCommercetoolsLineItemsToIngridCartItems(
        [lineItem],
        'en-US'
      );

      // then
      expect(result[0].price).toBe(1000);
    });
  });

  describe('preserveRetainedShippingDates', () => {
    test('shouldReattachShippingDate_whenItemIsRetainedBySkuIgnoringCase', () => {
      // given
      const shippingDate = { start: '2026-01-01', end: '2026-01-03' };
      const newItems = [
        { sku: 'sku-1', name: 'Item', quantity: 1, price: 1000 },
      ] as IngridCartItem[];
      const existingItems = [
        {
          sku: 'SKU-1',
          name: 'Item',
          quantity: 1,
          price: 1000,
          shipping_date: shippingDate,
        },
      ] as IngridCartItem[];

      // when
      const result = preserveRetainedShippingDates(newItems, existingItems);

      // then
      expect(result[0].shipping_date).toEqual(shippingDate);
    });

    test('shouldLeaveItemUnchanged_whenNoMatchingExistingItemHasShippingDate', () => {
      // given: a newly added item has no counterpart on the existing (stale) Ingrid cart
      const newItems = [
        { sku: 'NEW-SKU', name: 'New Item', quantity: 1, price: 1000 },
      ] as IngridCartItem[];
      const existingItems = [
        {
          sku: 'OTHER-SKU',
          name: 'Other',
          quantity: 1,
          price: 500,
          shipping_date: { start: '2026-01-01', end: '2026-01-03' },
        },
      ] as IngridCartItem[];

      // when
      const result = preserveRetainedShippingDates(newItems, existingItems);

      // then
      expect(result).toEqual(newItems);
      expect(result[0].shipping_date).toBeUndefined();
    });
  });

  describe('transformCustomFieldsToIngridAttributes', () => {
    test('shouldReturnEmptyArray_whenFieldsHaveNoIngridAttributes', () => {
      // given
      const fields = {};

      // when
      const result = transformCustomFieldsToIngridAttributes(fields);

      // then
      expect(result).toEqual([]);
    });

    test('shouldReturnIngridAttributes_whenFieldsHaveIngridAttributesArray', () => {
      // given
      const fields = { ingridAttributes: ['foo', 'bar'] };

      // when
      const result = transformCustomFieldsToIngridAttributes(fields);

      // then
      expect(result).toEqual(['foo', 'bar']);
    });
  });
});
