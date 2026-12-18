import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { cart, cartWithShippingAddress } from '../../mock/mock-cart';
import {
  isIngridCartStaleAgainstCart,
  transformCommercetoolsCartToIngridPayload,
} from '../../../src/services/helpers/transformCommercetoolsToIngridDTOs';
import type { IngridCartItem } from '../../../src/clients/ingrid/types/ingrid.client.type';
import { CustomError } from '../../../src/libs/fastify/errors';
import { Cart } from '@commercetools/platform-sdk';

describe('transformCommercetoolsToIngridDTOs', () => {
  beforeEach(() => {
    jest.setTimeout(10000);
    jest.resetAllMocks();
  });

  test('transform cart without shipping address successfully', async () => {
    const payload = transformCommercetoolsCartToIngridPayload(cart);
    expect(payload).toBeDefined();
    expect(payload.cart).toBeDefined();
    expect(payload.cart.total_value).toBeDefined();
    expect(payload.cart.total_value).toEqual(2599);
    expect(payload.cart.total_discount).toBeDefined();
    expect(payload.cart.cart_id).toBeDefined();
    expect(payload.cart.cart_id).toEqual(cart.id);
    expect(payload.cart.items).toBeDefined();
    expect(payload.cart.items.length).toEqual(1);
    expect(payload.cart.items[0]).toBeDefined();
    expect(payload.cart.items[0]?.sku).toBeDefined();
    expect(payload.cart.items[0]?.sku).toEqual('LPC-011');

    expect(payload.locales).toBeDefined();
    expect(payload.locales.length).toEqual(1);
    expect(payload.locales[0]).toEqual('de-DE');
    expect(payload.purchase_country).toBeDefined();
    expect(payload.purchase_country).toEqual('DE');
    expect(payload.purchase_currency).toBeDefined();
    expect(payload.purchase_currency).toEqual('EUR');
  });

  test('transform cart with shipping address successfully', async () => {
    const payload = transformCommercetoolsCartToIngridPayload(cartWithShippingAddress);
    expect(payload).toBeDefined();
    expect(payload.cart).toBeDefined();
    expect(payload.cart.total_value).toBeDefined();
    expect(payload.cart.total_value).toEqual(2599);
    expect(payload.cart.items).toBeDefined();
    expect(payload.cart.items.length).toEqual(1);
    expect(payload.cart.items[0]).toBeDefined();
    expect(payload.cart.items[0]?.sku).toBeDefined();
    expect(payload.cart.items[0]?.sku).toEqual('LPC-011');

    expect(payload.locales).toBeDefined();
    expect(payload.locales.length).toEqual(1);
    expect(payload.locales[0]).toEqual('de-DE');
    expect(payload.purchase_country).toBeDefined();
    expect(payload.purchase_country).toEqual('DE');
    expect(payload.purchase_currency).toBeDefined();
    expect(payload.purchase_currency).toEqual('EUR');
    expect(payload.prefill_delivery_address).toBeDefined();
    expect(payload.prefill_delivery_address?.external_id).toEqual('dummy-address-id');
    expect(payload.prefill_delivery_address?.address_lines.length).toEqual(1);
    expect(payload.prefill_delivery_address?.address_lines[0]).toEqual('Adams-Lehmann-Straße 44');
    expect(payload.prefill_delivery_address?.city).toEqual('Munich');
    expect(payload.prefill_delivery_address?.country).toEqual('DE');
    expect(payload.prefill_delivery_address?.first_name).toEqual('dummy-first-name');
    expect(payload.prefill_delivery_address?.last_name).toEqual('dummy-last-name');
    expect(payload.prefill_delivery_address?.street).toEqual('Adams-Lehmann-Straße');
    expect(payload.prefill_delivery_address?.street_number).toEqual('44');
    expect(payload.prefill_delivery_address?.postal_code).toEqual('80797');
    expect(payload.prefill_delivery_address?.region).toBeUndefined();
    expect(payload.prefill_delivery_address?.phone).toEqual('+49012345678901');
    expect(payload.prefill_delivery_address?.email).toEqual('test@test.de');
    expect(payload.prefill_delivery_address?.company_name).toEqual('Commercetools GmbH');
    expect(payload.cart.total_discount).toBeDefined();
    expect(payload.cart.cart_id).toBeDefined();
    expect(payload.cart.cart_id).toEqual(cartWithShippingAddress.id);
  });

  test('should throw error when cart is empty', async () => {
    const emptyCart = {
      ...cart,
      lineItems: [],
    };

    expect(() => transformCommercetoolsCartToIngridPayload(emptyCart)).toThrow(CustomError);
    expect(() => transformCommercetoolsCartToIngridPayload(emptyCart)).toThrow('Cart is empty');
  });

  test('should calculate total discount correctly', async () => {
    // Create a properly typed cart with discounts
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const cartWithDiscount: Cart = {
      ...cart,
      discountOnTotalPrice: {
        discountedAmount: {
          type: 'centPrecision',
          currencyCode: 'EUR',
          centAmount: 500,
          fractionDigits: 2,
        },
        includedDiscounts: [
          {
            discountedAmount: {
              type: 'centPrecision',
              currencyCode: 'EUR',
              centAmount: 500,
              fractionDigits: 2,
            },
            discount: {
              typeId: 'cart-discount',
              id: 'test-cart-discount-id',
            },
          },
        ],
      },
      lineItems: [
        {
          ...lineItem,
          price: {
            ...lineItem.price,
            value: {
              ...lineItem.price.value,
              centAmount: 3198,
            },
            discounted: {
              value: {
                ...lineItem.price.value,
                centAmount: 2599,
              },
              discount: {
                id: 'test-discount-id',
                typeId: 'product-discount',
              },
            },
          },
        },
      ],
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithDiscount);
    expect(payload.cart.total_discount).toEqual(1099); // 500 (cart discount) + 599 (line item discount)
  });

  test('should use the line item totalPrice fractionDigits, not a high-precision price value fractionDigits', async () => {
    // item.price.value can be a HighPrecisionMoney, whose fractionDigits describes preciseAmount
    // (e.g. 4 decimals for a per-unit price), not centAmount, which is still in the currency's
    // standard minor units. item.totalPrice is always CentPrecisionMoney and must be used instead.
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const cartWithHighPrecisionPrice: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          price: {
            ...lineItem.price,
            value: {
              type: 'highPrecision',
              currencyCode: 'EUR',
              centAmount: 1000, // €10.00, in standard EUR cents
              fractionDigits: 4,
              preciseAmount: 100000,
            },
          },
          totalPrice: {
            type: 'centPrecision',
            currencyCode: 'EUR',
            centAmount: 1000,
            fractionDigits: 2,
          },
        },
      ],
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithHighPrecisionPrice);

    // with the bug, this would be 10 (1000 * 10 ** (2 - 4)) instead of 1000.
    expect(payload.cart.items[0]?.price).toEqual(1000);
    expect(payload.cart.items[0]?.discount).toEqual(0);
  });

  test('should clamp a negative cart total (after shipping deduction) to zero', async () => {
    // A cart-level voucher can discount the merchandise total close to or below the shipping
    // cost, which would otherwise make total_value negative; Ingrid rejects that outright with
    // "invalid request: cart.total_value must be non negative value" (PITP-8215).
    const cartWithShippingCostExceedingTotal: Cart = {
      ...cart,
      shippingInfo: {
        shippingMethodName: 'Standard Shipping',
        price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 5000, fractionDigits: 2 },
        shippingRate: {
          price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 5000, fractionDigits: 2 },
          tiers: [],
        },
        shippingMethodState: 'MatchesCart',
      },
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithShippingCostExceedingTotal);

    // cart total (2599) - shipping cost (5000) would be -2401; it must be floored at 0 instead.
    expect(payload.cart.total_value).toEqual(0);
  });

  test('should leave cart total unchanged when there is no shippingInfo', async () => {
    const cartWithoutShippingInfo: Cart = {
      ...cart,
      shippingInfo: undefined,
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithoutShippingInfo);

    expect(payload.cart.total_value).toEqual(2599);
  });

  test('should deduct the shipping price when shipping is not discounted', async () => {
    const cartWithUndiscountedShipping: Cart = {
      ...cart,
      totalPrice: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 3099, fractionDigits: 2 },
      shippingInfo: {
        shippingMethodName: 'Standard Shipping',
        price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 500, fractionDigits: 2 },
        shippingRate: {
          price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 500, fractionDigits: 2 },
          tiers: [],
        },
        shippingMethodState: 'MatchesCart',
      },
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithUndiscountedShipping);

    expect(payload.cart.total_value).toEqual(2599); // 3099 - 500
  });

  test('should deduct the discounted shipping cost, not the undiscounted price, when shipping is discounted (PITP-8215)', async () => {
    // Production case: a 100% shipping discount makes shippingInfo.price (1699, undiscounted)
    // deducted from a total that already contains the discounted shipping (0), giving -1149
    // instead of the correct 550. shippingInfo.discountedPrice.value reflects the real deduction.
    const cartWithFreeShipping: Cart = {
      ...cart,
      taxedPrice: {
        totalNet: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 550, fractionDigits: 2 },
        totalGross: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 550, fractionDigits: 2 },
        taxPortions: [],
      },
      shippingInfo: {
        shippingMethodName: 'Standard Shipping',
        price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1699, fractionDigits: 2 },
        discountedPrice: {
          value: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 0, fractionDigits: 2 },
          includedDiscounts: [],
        },
        shippingRate: {
          price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1699, fractionDigits: 2 },
          tiers: [],
        },
        shippingMethodState: 'MatchesCart',
      },
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithFreeShipping);

    expect(payload.cart.total_value).toEqual(550); // 550 - 0, not 550 - 1699
  });

  test('should prefer the taxed shipping price over discountedPrice when both are present and the cart total is tax inclusive', async () => {
    const cartWithTaxedShipping: Cart = {
      ...cart,
      totalPrice: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1000, fractionDigits: 2 },
      taxedPrice: {
        totalNet: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1100, fractionDigits: 2 },
        totalGross: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1200, fractionDigits: 2 },
        taxPortions: [],
      },
      shippingInfo: {
        shippingMethodName: 'Standard Shipping',
        price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1000, fractionDigits: 2 },
        discountedPrice: {
          value: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 500, fractionDigits: 2 },
          includedDiscounts: [],
        },
        taxedPrice: {
          totalNet: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 550, fractionDigits: 2 },
          totalGross: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 600, fractionDigits: 2 },
          taxPortions: [],
        },
        shippingRate: {
          price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1000, fractionDigits: 2 },
          tiers: [],
        },
        shippingMethodState: 'MatchesCart',
      },
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithTaxedShipping);

    expect(payload.cart.total_value).toEqual(600); // 1200 (taxedPrice.totalGross) - 600 (shipping taxedPrice.totalGross), not - 500
  });

  test('should not deduct the gross shipping price when the cart total is not tax inclusive', async () => {
    // Guards against mixing a gross (tax-inclusive) shippingInfo.taxedPrice with a cart total
    // that excludes that shipping tax (ctCart.taxedPrice unset), which would understate total_value.
    const cartWithoutTaxedPrice: Cart = {
      ...cart,
      totalPrice: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1000, fractionDigits: 2 },
      taxedPrice: undefined,
      shippingInfo: {
        shippingMethodName: 'Standard Shipping',
        price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1000, fractionDigits: 2 },
        discountedPrice: {
          value: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 500, fractionDigits: 2 },
          includedDiscounts: [],
        },
        taxedPrice: {
          totalNet: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 550, fractionDigits: 2 },
          totalGross: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 600, fractionDigits: 2 },
          taxPortions: [],
        },
        shippingRate: {
          price: { type: 'centPrecision', currencyCode: 'EUR', centAmount: 1000, fractionDigits: 2 },
          tiers: [],
        },
        shippingMethodState: 'MatchesCart',
      },
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartWithoutTaxedPrice);

    expect(payload.cart.total_value).toEqual(500); // 1000 - 500 (discountedPrice.value), not 1000 - 600 (gross taxedPrice.totalGross)
  });

  test('should convert ISK amounts (fractionDigits 0) to Ingrid hundredths-of-major-unit format', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const cartIsk: Cart = {
      ...cart,
      totalPrice: {
        type: 'centPrecision',
        currencyCode: 'ISK',
        centAmount: 9000, // 9.000 kr
        fractionDigits: 0,
      },
      discountOnTotalPrice: {
        discountedAmount: {
          type: 'centPrecision',
          currencyCode: 'ISK',
          centAmount: 1000, // 1.000 kr cart-level discount
          fractionDigits: 0,
        },
        includedDiscounts: [],
      },
      lineItems: [
        {
          ...lineItem,
          price: {
            ...lineItem.price,
            value: {
              type: 'centPrecision',
              currencyCode: 'ISK',
              centAmount: 9000,
              fractionDigits: 0,
            },
            discounted: {
              value: {
                type: 'centPrecision',
                currencyCode: 'ISK',
                centAmount: 8000, // 1.000 kr line item discount
                fractionDigits: 0,
              },
              discount: { id: 'test-discount-id', typeId: 'product-discount' },
            },
          },
          totalPrice: {
            type: 'centPrecision',
            currencyCode: 'ISK',
            centAmount: 9000,
            fractionDigits: 0,
          },
        },
      ],
    };

    const payload = transformCommercetoolsCartToIngridPayload(cartIsk);

    // Ingrid always prices in hundredths of the major unit: 9.000 kr must be sent as 900000, not 9000.
    expect(payload.cart.total_value).toEqual(900000);
    // (1.000 kr cart discount + 1.000 kr line item discount) * 100
    expect(payload.cart.total_discount).toEqual(200000);
    expect(payload.cart.items[0]?.price).toEqual(900000);
    expect(payload.cart.items[0]?.discount).toEqual(100000);
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithProductDimension', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          variant: {
            ...lineItem.variant,
            attributes: [
              { name: 'height', value: 10 },
              { name: 'width', value: 20 },
              { name: 'length', value: 30 },
            ],
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0].dimensions).toBeDefined();
    expect(result.cart.items[0].dimensions?.length).toStrictEqual(30);
    expect(result.cart.items[0].dimensions?.height).toStrictEqual(10);
    expect(result.cart.items[0].dimensions?.width).toStrictEqual(20);
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithProductWeight', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          variant: {
            ...lineItem.variant,
            attributes: [{ name: 'weight', value: 10000 }],
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0].weight).toBeDefined();
    expect(result.cart.items[0].weight).toStrictEqual(10000);
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithCustomFields', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          custom: {
            type: {
              typeId: 'type',
              id: '678941e6-ffcd-42d6-815e-3eb6fe798a94',
            },
            fields: {
              blockedDeliveryCountries: 'UK',
              isOutOfStock: false,
              expectedDeliveryDate: '2023-10-01T00:00:00Z',
              handlingTime: 5,
              ingridAttributes: ['bulky', 'fragile'],
            },
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0]?.attributes).toBeDefined();
    expect(result.cart.items[0]?.attributes?.length).toStrictEqual(2);
    expect(result.cart.items[0]?.attributes?.[0]).toStrictEqual('bulky');
    expect(result.cart.items[0]?.attributes?.[1]).toStrictEqual('fragile');
    expect(result.cart.items[0]?.shipping_date).toBeDefined();

    const fiveDaysLater = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    const start = new Date(fiveDaysLater.setHours(0, 0, 0, 0)).toISOString();
    const end = new Date(fiveDaysLater.setHours(23, 59, 59, 999)).toISOString();

    expect(result.cart.items[0]?.shipping_date).toEqual({
      start,
      end,
    });
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithCustomFields and handlingTime is 0', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          custom: {
            type: {
              typeId: 'type',
              id: '678941e6-ffcd-42d6-815e-3eb6fe798a94',
            },
            fields: {
              blockedDeliveryCountries: 'UK',
              isOutOfStock: false,
              expectedDeliveryDate: '2023-10-01T00:00:00Z',
              handlingTime: 0,
              ingridAttributes: ['prescription'],
            },
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0]?.attributes).toBeDefined();
    expect(result.cart.items[0]?.attributes?.length).toStrictEqual(1);
    expect(result.cart.items[0]?.attributes?.[0]).toStrictEqual('prescription');
    expect(result.cart.items[0]?.shipping_date).toBeDefined();

    const today = new Date(Date.now() + 0 * 24 * 60 * 60 * 1000);
    const start = new Date(today.setHours(0, 0, 0, 0)).toISOString();
    const end = new Date(today.setHours(23, 59, 59, 999)).toISOString();

    expect(result.cart.items[0]?.shipping_date).toEqual({
      start,
      end,
    });
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithCustomFields and handlingTime is "0" in text format', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          custom: {
            type: {
              typeId: 'type',
              id: '678941e6-ffcd-42d6-815e-3eb6fe798a94',
            },
            fields: {
              blockedDeliveryCountries: 'UK',
              isOutOfStock: false,
              expectedDeliveryDate: '2023-10-01T00:00:00Z',
              handlingTime: '0',
              ingridAttributes: ['hazmat'],
            },
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0]?.attributes).toBeDefined();
    expect(result.cart.items[0]?.attributes?.length).toStrictEqual(1);
    expect(result.cart.items[0]?.attributes?.[0]).toStrictEqual('hazmat');
    expect(result.cart.items[0]?.shipping_date).toBeDefined();

    const today = new Date(Date.now() + 0 * 24 * 60 * 60 * 1000);
    const start = new Date(today.setHours(0, 0, 0, 0)).toISOString();
    const end = new Date(today.setHours(23, 59, 59, 999)).toISOString();

    expect(result.cart.items[0]?.shipping_date).toEqual({
      start,
      end,
    });
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithCustomFields and handlingTime is undefined', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          custom: {
            type: {
              typeId: 'type',
              id: '678941e6-ffcd-42d6-815e-3eb6fe798a94',
            },
            fields: {
              blockedDeliveryCountries: 'UK',
              isOutOfStock: false,
              expectedDeliveryDate: '2023-10-01T00:00:00Z',
              handlingTime: undefined,
              ingridAttributes: ['SendAsLetter'],
            },
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0]?.attributes).toBeDefined();
    expect(result.cart.items[0]?.attributes?.length).toStrictEqual(1);
    expect(result.cart.items[0]?.attributes?.[0]).toStrictEqual('SendAsLetter');
    expect(result.cart.items[0]?.shipping_date).toBeUndefined();
  });

  test('transformCommercetoolsLineItemToIngridCartItemWithoutIngridAttributes', async () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }
    const cartWithLineItemCustomFields: Cart = {
      ...cart,
      lineItems: [
        {
          ...lineItem,
          custom: {
            type: {
              typeId: 'type',
              id: '678941e6-ffcd-42d6-815e-3eb6fe798a94',
            },
            fields: {
              blockedDeliveryCountries: 'UK',
              isOutOfStock: false,
              expectedDeliveryDate: '2023-10-01T00:00:00Z',
              handlingTime: 5,
            },
          },
        },
      ],
    };
    const result = transformCommercetoolsCartToIngridPayload(cartWithLineItemCustomFields);

    expect(result.cart.items[0]?.attributes).toBeDefined();
    expect(result.cart.items[0]?.attributes?.length).toStrictEqual(0);
    expect(result.cart.items[0]?.shipping_date).toBeDefined();
  });
});

describe('isIngridCartStaleAgainstCart', () => {
  const makeIngridItem = (sku: string, quantity: number): IngridCartItem => ({
    sku,
    quantity,
    name: 'Test Product',
    price: 1000,
    discount: 0,
  });

  test('should return false when Ingrid cart items match the commercetools cart line items', () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const result = isIngridCartStaleAgainstCart([makeIngridItem(lineItem.variant.sku!, lineItem.quantity)], [lineItem]);

    expect(result).toStrictEqual(false);
  });

  test('should return true when the SKU differs even though price and quantity are unchanged', () => {
    // mirrors a product swap on the cart that nets out to the same total - price alone
    // can't catch this, since Ingrid's total_value would still match
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const result = isIngridCartStaleAgainstCart([makeIngridItem('DIFFERENT-SKU', lineItem.quantity)], [lineItem]);

    expect(result).toStrictEqual(true);
  });

  test('should return true when quantity differs for the same SKU', () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const result = isIngridCartStaleAgainstCart(
      [makeIngridItem(lineItem.variant.sku!, lineItem.quantity + 1)],
      [lineItem],
    );

    expect(result).toStrictEqual(true);
  });

  test('should return true when the Ingrid cart has an extra item not present on the commercetools cart', () => {
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const result = isIngridCartStaleAgainstCart(
      [makeIngridItem(lineItem.variant.sku!, lineItem.quantity), makeIngridItem('EXTRA-SKU', 1)],
      [lineItem],
    );

    expect(result).toStrictEqual(true);
  });

  test('should return true when SKUs only differ by case', () => {
    // commercetools SKUs are case-sensitive, so a casing-only difference is a genuine drift,
    // not a false positive to be normalized away
    const lineItem = cart.lineItems[0];
    if (!lineItem) {
      throw new Error('Test setup error: cart.lineItems[0] is undefined');
    }

    const result = isIngridCartStaleAgainstCart(
      [makeIngridItem(lineItem.variant.sku!.toLowerCase(), lineItem.quantity)],
      [lineItem],
    );

    expect(result).toStrictEqual(true);
  });
});
