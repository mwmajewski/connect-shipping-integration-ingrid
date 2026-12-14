import { Request, Response } from 'express';
import { createApiRoot } from '../client/commercetools/create.client';
import CustomError from '../errors/custom.error';
import { logger } from '../utils/logger.utils';
import PubSubValidator from '../utils/validate_requests.utils';
import IngridApiClient from '../client/ingrid/ingrid.client';
import { readConfiguration } from '../utils/config.utils';
import type { IngridCompleteSessionRequestPayload } from '../client/ingrid/types/ingrid.client.type';
import { DecodedMessageType } from '../types/index.types';
import {
  changeShipmentState,
  setShippingAddress,
  setTransportOrderId,
} from '../client/commercetools/update.client';
import { SHIPMENT_STATE } from '../client/commercetools/types/commercetools.client.type';
import type { IngridCompleteSessionResponse } from '../client/ingrid/types/ingrid.client.type';
import { isValidIngridSessionId } from '../utils/ingrid-session-id.utils';
import {
  calculateOrderTotalDiscount,
  deductShippingCostFromOrderTotalPrice,
  isIngridCartStaleAgainstOrder,
  preserveRetainedShippingDates,
  transformCommercetoolsLineItemsToIngridCartItems,
  transformCustomFieldsToIngridAttributes,
  transformIngridAddressToCommercetoolsAddress,
} from '../utils/transform.utils';

/**
 * Tells apart a transient shipping-address write failure (network error/timeout, a commercetools
 * 5xx, a rate limit, or a conflict retry that was exhausted) from a permanent one (commercetools
 * rejected the address data itself, which won't change on retry).
 *
 * @remarks
 * This matters because a transient failure must not be swallowed here: letting the handler carry
 * on to a terminal shipment state would let the guard at the top of this handler skip every
 * future redelivery of this message, permanently leaving the address missing or stale with no
 * path left to retry it.
 */
const isRetryableAddressWriteFailure = (error: unknown): boolean => {
  const cause = error instanceof CustomError ? error.cause : error;
  const statusCode = (cause as { statusCode?: number } | undefined)?.statusCode;
  return (
    statusCode === undefined ||
    statusCode >= 500 ||
    statusCode === 409 ||
    statusCode === 429
  );
};

/**
 * Commercetools rejects a `setShippingAddress` action with this message when the address already
 * matches the order's current one - not a real failure, just a no-op (e.g. a Pub/Sub redelivery
 * after a prior invocation already wrote the same address).
 */
const isAddressAlreadyUpToDate = (error: unknown): boolean =>
  error instanceof Error &&
  /'shippingAddress' has no changes/i.test(error.message);

/**
 * Exposed event POST endpoint.
 * Receives the Pub/Sub message and works with it
 *
 * @param {Request} request The express request
 * @param {Response} response The express response
 * @returns
 */
export const post = async (request: Request, response: Response) => {
  const body = PubSubValidator.validateRequestBody(request);
  const message = PubSubValidator.validateMessageFormat(body);
  const decodedData =
    PubSubValidator.decodeMessageData<DecodedMessageType>(message);

  const orderId = PubSubValidator.validateDecodedMessage(decodedData);
  if (orderId === 'RESOURCE_CREATED_MESSAGE') {
    const loggingMessage =
      'Message for subscription created. Skip processing message.';
    logger.info(loggingMessage);
    return response.status(202).send(loggingMessage);
  }
  logger.info(
    `processing shipping session completion for order ID : ${orderId}`
  );

  let commercetoolsOrder;
  try {
    commercetoolsOrder = await createApiRoot()
      .orders()
      .withId({ ID: orderId })
      .get({
        queryArgs: {
          expand: 'cart',
        },
      })
      .execute()
      .then((res) => res.body);
  } catch (error) {
    throw new CustomError(
      502,
      `Failed to fetch order ${orderId} from commercetools. ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error instanceof Error ? error : new Error(String(error)),
      }
    );
  }

  if (
    commercetoolsOrder.shipmentState === SHIPMENT_STATE.READY ||
    commercetoolsOrder.shipmentState === SHIPMENT_STATE.CANCELED
  ) {
    // This message may be a Pub/Sub redelivery of one already processed (Pub/Sub is
    // at-least-once) - a prior invocation already reached a terminal shipment state, so
    // reprocessing would at best repeat work and at worst race the already-committed result.
    const loggingMessage = `Shipment state for order ID ${orderId} is already ${commercetoolsOrder.shipmentState}, skipping reprocessing.`;
    logger.info(loggingMessage);
    return response.status(204).send({
      orderId,
      shipmentState: commercetoolsOrder.shipmentState,
    });
  }

  const ingridSessionId =
    commercetoolsOrder.cart?.obj?.custom?.fields?.ingridSessionId;

  // the cart's ingridSessionId custom field is writable through the commercetools public API
  // and must not be forwarded to the Ingrid API as if it were a real session ID
  if (!ingridSessionId || !isValidIngridSessionId(ingridSessionId)) {
    throw new CustomError(
      202,
      ` Ingrid session ID not found for the order with ID ${commercetoolsOrder.id}.`
    );
  }

  const apiSecret = readConfiguration().ingridApiKey;
  const environment = readConfiguration().ingridEnvironment;

  const ingridOpts = {
    apiSecret,
    environment,
  };

  const ingridClient = new IngridApiClient(ingridOpts);

  // The cart Ingrid has on file for this session was only ever pushed by a /sessions/init or
  // /sessions/update call during checkout - if the commercetools cart changed afterwards (e.g.
  // an item removed) without a further call to Ingrid, completing the session now would freeze
  // that stale item list into Ingrid's order summary even though the order actually placed is
  // different.
  try {
    const orderLineItems = commercetoolsOrder.lineItems ?? [];
    const sessionBeforeComplete =
      await ingridClient.getCheckoutSession(ingridSessionId);
    if (
      isIngridCartStaleAgainstOrder(
        sessionBeforeComplete.session.cart.items,
        orderLineItems
      )
    ) {
      logger.warn(
        `Ingrid session ${ingridSessionId} cart for order ID ${orderId} is stale compared to the commercetools order, correcting before completing.`
      );
      await ingridClient.updateCheckoutSession({
        checkout_session_id: ingridSessionId,
        cart: {
          ...sessionBeforeComplete.session.cart,
          items: preserveRetainedShippingDates(
            transformCommercetoolsLineItemsToIngridCartItems(
              orderLineItems,
              commercetoolsOrder.locale ?? 'en'
            ),
            sessionBeforeComplete.session.cart.items
          ),
          total_value:
            deductShippingCostFromOrderTotalPrice(commercetoolsOrder),
          total_discount: calculateOrderTotalDiscount(commercetoolsOrder),
          attributes: transformCustomFieldsToIngridAttributes(
            commercetoolsOrder.custom?.fields ?? {}
          ),
        },
      });
    }
  } catch (error) {
    // A network error/timeout or an Ingrid 5xx (CustomError 502, see ingrid.client.ts) is
    // transient and might resolve on retry - don't risk silently completing with a stale cart,
    // throw so the whole message is retried (same as a retryable shipping address write failure
    // below). Anything else (a permanent Ingrid rejection, e.g. a malformed payload, or an
    // unexpected failure in the comparison itself) won't succeed on retry, so log it and
    // proceed to complete with whatever cart Ingrid already has rather than blocking order
    // processing entirely.
    if (error instanceof CustomError && error.statusCode === 502) {
      throw error;
    }
    logger.error(
      `Failed to verify/correct Ingrid session ${ingridSessionId} cart for order ID ${orderId} before completion: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const payLoad: IngridCompleteSessionRequestPayload = {
    checkout_session_id: ingridSessionId,
    external_id: commercetoolsOrder.orderNumber,
  };

  let ingridResponse: IngridCompleteSessionResponse | undefined = undefined;
  let completeCheckoutSessionError: Error | undefined = undefined;

  try {
    ingridResponse = await ingridClient.completeCheckoutSession(payLoad);
  } catch (error) {
    if (error instanceof CustomError) {
      logger.error(
        `Error while completing ingrid session for order ID ${orderId}: ${error.message}`
      );
    }
    completeCheckoutSessionError = error as Error;

    // The complete call can fail locally (e.g. a timeout) or be rejected (e.g. a 409)
    // while Ingrid actually already completed the session - check the session's real
    // status before deciding the completion failed and cancelling the order's shipment.
    try {
      const sessionResponse =
        await ingridClient.getCheckoutSession(ingridSessionId);
      if (sessionResponse.session.status === 'COMPLETE') {
        logger.info(
          `Ingrid session ${ingridSessionId} for order ID ${orderId} is already COMPLETE despite the completion error, proceeding as successful.`
        );
        ingridResponse = sessionResponse;
        completeCheckoutSessionError = undefined;
      }
    } catch (lookupError) {
      logger.error(
        `Failed to verify Ingrid session status for order ID ${orderId} after completion error: ${lookupError instanceof Error ? lookupError.message : String(lookupError)}`
      );
    }
  }

  if (ingridResponse) {
    const transportOrderId = ingridResponse.session.delivery_groups[0]?.tos_id;
    const existingTransportOrderId = commercetoolsOrder.shippingCustomFields
      ?.fields?.ingridTransportOrderId as string | undefined;
    let updatedCommercetoolsOrder;

    if (ingridResponse.session.status === 'COMPLETE') {
      // The cart's shippingAddress may be stale by the time the order was created - the cart can
      // go out of sync with the address the customer actually completed the Ingrid checkout with
      // for more than one reason, so the completed Ingrid session is the source of truth for the
      // final address regardless of cause. Written before the transport order ID below so that
      // nothing watching for the transport order ID (e.g. an export to Visma) can ever observe it
      // without the matching address already in place.
      const deliveryAddress =
        ingridResponse.session.delivery_groups[0]?.addresses?.delivery_address;
      if (deliveryAddress) {
        try {
          updatedCommercetoolsOrder = await setShippingAddress(
            orderId,
            commercetoolsOrder.version,
            transformIngridAddressToCommercetoolsAddress(deliveryAddress)
          );
        } catch (error) {
          if (isRetryableAddressWriteFailure(error)) {
            throw error;
          }
          if (isAddressAlreadyUpToDate(error)) {
            logger.info(
              `Shipping address for order ID ${orderId} already matches the Ingrid delivery address, no update needed.`
            );
          } else {
            // A permanent rejection (e.g. invalid address data) won't succeed on retry - log it
            // and continue so it doesn't block the transport order ID and shipment state updates
            // below.
            logger.error(
              `Failed to update shipping address for order ID ${orderId}: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      } else {
        logger.error(
          `Failed to get delivery address from Ingrid session ${ingridSessionId} for order ID ${orderId}, shipping address not updated.`
        );
      }
    }

    if (transportOrderId) {
      logger.info(
        `Update transport order ID for the order ID ${commercetoolsOrder.id}: ${transportOrderId}.`
      );
      updatedCommercetoolsOrder = await setTransportOrderId(
        readConfiguration().ingridShippingCustomTypeKey,
        orderId,
        updatedCommercetoolsOrder
          ? updatedCommercetoolsOrder.version
          : commercetoolsOrder.version,
        transportOrderId
      );
    }

    if (
      ingridResponse.session.status === 'COMPLETE' &&
      !transportOrderId &&
      !existingTransportOrderId
    ) {
      // Ingrid reports the session as COMPLETE but hasn't produced a transport order ID yet -
      // marking the shipment Ready now would leave the order without one, and it isn't a
      // permanent failure either since the session did complete, so ask for a retry instead
      // (e.g. a redelivered message) once the transport order ID becomes available.
      throw new CustomError(
        502,
        `Ingrid session ${ingridSessionId} for order ID ${orderId} is COMPLETE but has no transport order ID yet.`
      );
    }

    if (ingridResponse.session.status === 'COMPLETE') {
      const updateOrderResult = await changeShipmentState(
        orderId,
        updatedCommercetoolsOrder
          ? updatedCommercetoolsOrder.version
          : commercetoolsOrder.version,
        SHIPMENT_STATE.READY
      );
      logger.info(
        `complete ingrid session successfully with transport order ID ${transportOrderId ?? existingTransportOrderId}: ${JSON.stringify(ingridResponse)}`
      );
      logger.info(
        `Update commercetools cart shipment state as ready. (orderId: ${updateOrderResult.id})`
      );
    } else {
      const updateOrderResult = await changeShipmentState(
        orderId,
        updatedCommercetoolsOrder
          ? updatedCommercetoolsOrder.version
          : commercetoolsOrder.version,
        SHIPMENT_STATE.CANCELED
      );
      logger.info(
        `complete ingrid session failed with transport order ID ${transportOrderId}: ${JSON.stringify(ingridResponse)}`
      );
      logger.info(
        `Update commercetools cart shipment state as canceled. (orderId: ${updateOrderResult.id})`
      );
    }
    return response.status(204).send({
      ingridSessionId: ingridResponse.session.checkout_session_id,
      status: ingridResponse.session.status,
    });
  }

  // A retryable failure (network error/timeout or Ingrid 5xx) leaves the
  // shipment state untouched so a redelivered message can still complete it;
  // anything else (e.g. a bad session ID) is a permanent failure, so cancel.
  const isRetryable =
    completeCheckoutSessionError instanceof CustomError &&
    completeCheckoutSessionError.statusCode === 502;

  if (!isRetryable) {
    const updateOrderResult = await changeShipmentState(
      orderId,
      commercetoolsOrder.version,
      SHIPMENT_STATE.CANCELED
    );
    logger.info(
      `complete ingrid session failed: ${completeCheckoutSessionError?.message}`
    );
    logger.info(
      `Update commercetools cart shipment state as canceled. (orderId: ${updateOrderResult.id})`
    );
  }
  throw completeCheckoutSessionError;
};
