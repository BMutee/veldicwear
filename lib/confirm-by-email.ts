import type { Order, OrderItem } from "@prisma/client";
import { prisma } from "./prisma";
import { sendOrderConfirmationEmail } from "./email";
import { createOrderTrackingToken } from "./order-tracking";
import { claimConfirmation } from "./order-confirmation";

export function confirmByEmail(order: Order & { items: OrderItem[] }) {
  return claimConfirmation(prisma, order, () => sendOrderConfirmationEmail({
    to: order.email,
    orderId: order.id,
    orderNumber: order.orderNumber,
    currency: order.currency,
    orderTotal: order.total,
    trackingToken: createOrderTrackingToken(order.id),
    items: order.items,
  }));
}
