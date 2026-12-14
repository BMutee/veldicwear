import { after } from "next/server";
import { deductStock, savePaidOrder, paymentAmounts } from "./order-processing";
import type Stripe from "stripe";
import { stripe } from "./stripe";
import { prisma } from "@/lib/prisma";

import { incrementCouponUsage } from "@/lib/coupon";
import { cjFulfillOrder } from "@/lib/cj-fulfillment";

/**
 * Create (or find) an order from a Stripe Checkout Session.
 *
 * When `linkingUserId` is provided (typically from the success-page handler
 * where the browser session cookie IS available), the order will be linked
 * to that user if it wasn't already linked via Stripe session metadata.
 */
export async function createOrderFromStripeSession(
  session: Stripe.Checkout.Session,
  linkingUserId?: string | null,
) {
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

  const sessionId = session.id;
  const orderNumber = `ORD-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const orderTotal = (session.amount_total ?? 0) / 100;
  const firstName = (session.metadata?.customer_name ?? "").split(" ")[0] || "";
  const lastName = (session.metadata?.customer_name ?? "").split(" ").slice(1).join(" ") || "";
  const emailAddress = session.metadata?.customer_email ?? session.customer_details?.email ?? "";
  const phone = session.metadata?.customer_phone ?? session.customer_details?.phone ?? "";
  const shippingAddress = session.metadata?.shipping_address ?? "";
  const requestedUserId = session.metadata?.user_id ?? session.client_reference_id ?? linkingUserId ?? null;

  // Prefer the structured shipping blob. The legacy comma-joined string shifts
  // every field after an optional apartment (e.g. "12 Main St, Apt 4, Edmonton,
  // Canada, T6K" would yield city="Apt 4", country="Edmonton"), so only fall
  // back to positional splitting for sessions created before it existed.
  let structuredShipping: { address?: string; apartment?: string; city?: string; country?: string; postalCode?: string } | null = null;
  if (session.metadata?.shipping_json) {
    try {
      structuredShipping = JSON.parse(session.metadata.shipping_json);
    } catch {
      structuredShipping = null;
    }
  }
  const [legacyAddress, legacyCity, legacyCountry, legacyPostalCode] = shippingAddress
    .split(",")
    .map((value) => value.trim());
  const address = [structuredShipping?.address?.trim(), structuredShipping?.apartment?.trim()].filter(Boolean).join(", ") || legacyAddress || "";
  const city = structuredShipping?.city?.trim() || legacyCity || "";
  const country = structuredShipping?.country?.trim() || legacyCountry || "";
  const postalCode = structuredShipping?.postalCode?.trim() || legacyPostalCode || "";

  // The ID comes from server-created Stripe metadata/client_reference_id.
  // `linkingUserId` is an extra fallback from the success-page handler where
  // the browser session cookie is available (the checkout API sometimes fails
  // to detect the session). Confirm the user still exists in the DB first.
  const linkedUser = requestedUserId
    ? await prisma.user.findUnique({ where: { id: requestedUserId }, select: { id: true } })
    : null;
  const userId = linkedUser?.id ?? null;

  // Check if order already exists for this Stripe session. A webhook and the
  // success page may race; never create a second order. If an old attempt made
  // the order before the user link was available, safely fill that missing link.
  const findOrder = () => prisma.order.findUnique({
    where: { stripeSessionId: sessionId },
    include: { items: true },
  });
  function existingResult(existingOrder: NonNullable<Awaited<ReturnType<typeof findOrder>>>) {
    const order = existingOrder;
    return { order, created: false, items: order.items, emailAddress: order.email, orderNumber: order.orderNumber, orderTotal: order.total, paymentIntentId };
  }
  const existingOrder = await findOrder();
  if (existingOrder) {
    const order = !existingOrder.userId && userId
      ? await prisma.order.update({ where: { id: existingOrder.id }, data: { userId }, include: { items: true } })
      : existingOrder;
    return existingResult(order);
  }

  // Fetch line items from Stripe
  const lineItems = await stripe.checkout.sessions.listLineItems(sessionId, {
    limit: 100,
    expand: ["data.price.product"],
  });

  const saveOrder = (review: boolean) => prisma.$transaction(async (tx) => {
    const items: {
      variantId?: string;
      name: string;
      size: string;
      color: string | null;
      quantity: number;
      price: number;
      productId: string;
    }[] = [];

    let shippingProtectionAmount: number | null = null;
    for (const item of lineItems.data) {
      // Skip shipping protection — it's tracked via order.hasShippingProtection
      if (item.description === "Shipping Protection") {
        shippingProtectionAmount = item.amount_subtotal / 100;
        continue;
      }

      // Recover product name + size. The most reliable source is `product_data.name`
      // because we encode size there on the checkout side. Stripe's `description` on
      // a line item comes from `product_data.description` and may be present.
      //
      // The name carries a trailing "(Size: X)" or "(Size: X, Color: Y)" marker.
      // Each capture excludes the comma/close-paren so size never swallows the
      // colour — previously `[^)]+` produced size="S, Color: Black Zone2", which
      // broke variant lookups both here and in CJ fulfillment.
      const stripeProduct = item.price?.product;
      const metadata = stripeProduct && typeof stripeProduct === "object" && !stripeProduct.deleted ? stripeProduct.metadata : null;
      const rawName =
        stripeProduct && typeof stripeProduct === "object" && !stripeProduct.deleted && stripeProduct.name
          ? stripeProduct.name
          : item.description ?? "Product";

      const markerMatch = rawName.match(/\(Size:\s*([^,)]+)(?:,\s*Color:\s*([^)]+))?\)/i);
      const itemName = markerMatch ? rawName.slice(0, markerMatch.index).trim() : rawName;
      const itemSize = metadata?.size ||
        markerMatch?.[1]?.trim() ||
        item.description?.match(/Size:\s*([^,)]+)/)?.[1]?.trim() ||
        "N/A";

      // Extract color from the same "(Size: X, Color: Y)" marker or the description.
      // Falls back to null (NOT "N/A") — null means "no color for this product".
      const itemColor = metadata?.variantId ? metadata.color || null :
        markerMatch?.[2]?.trim() ||
        item.description?.match(/Color:\s*([^,)]+)/i)?.[1]?.trim() ||
        null;

      const itemPrice = (item.price?.unit_amount ?? 0) / 100;
      // Sessions created before line metadata was introduced only have a name.
      let productId = metadata?.productId;
      if (!productId) {
        const matches = await tx.product.findMany({
          where: { name: itemName }, select: { id: true }, take: 2,
        });
        if (matches.length !== 1) throw new Error("Order product could not be uniquely matched");
        productId = matches[0].id;
      }

      items.push({
        variantId: metadata?.variantId,
        name: itemName,
        size: itemSize,
        color: itemColor,
        quantity: item.quantity ?? 1,
        price: itemPrice,
        productId,
      });
    }

    if (!items.length || lineItems.has_more) throw new Error("Incomplete checkout items");
    const hasShippingProtection = session.metadata?.shipping_protection === "1";

    const saved = await tx.order.create({
      include: { items: true },
      data: {
        id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        orderNumber,
        firstName,
        lastName,
        email: emailAddress,
        phone,
        country: country ?? "",
        city: city ?? "",
        address: address ?? "",
        postalCode: postalCode ?? "",
        paymentMethod: "Stripe",
        total: orderTotal,
        ...paymentAmounts(session.currency, session.metadata?.exchange_rate_used),
        couponCode: session.metadata?.coupon_code ?? null,
        status: review ? "Inventory Review" : "Ordered",
        hasShippingProtection,
        shippingProtectionAmount,
        stripeSessionId: sessionId,
        ...(userId ? { userId } : {}),
        items: {
          create: items.map((item) => ({
            id: `oi-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
            name: item.name,
            size: item.size,
            color: item.color,
            quantity: item.quantity,
            price: item.price,
            productId: item.productId,
          })),
        },
      },
    });

    if (!review) await deductStock(tx, items);
    if (saved.couponCode && !(await incrementCouponUsage(saved.couponCode, tx))) {
      // Payment has already settled. A reached usage cap must not lose the order.
      console.warn("Coupon usage limit reached for paid order", saved.id);
    }
    return saved;
  }, { timeout: 15000 });

  // A captured payment must remain visible even when the last unit sold
  // during checkout. Roll back every deduction before saving for review.
  const order = await savePaidOrder(saveOrder).catch(async (error) => {
    if (error?.code === "P2002") {
      const winner = await findOrder();
      if (winner) return existingResult(winner);
    }
    throw error;
  });
  if ("created" in order) return order;

  if (order.status !== "Inventory Review") {
    after(async () => {
      try {
        await cjFulfillOrder(order.id);
      } catch {
        console.error("CJ fulfillment failed for order", order.id);
      }
    });
  }

  return { order, created: true, items: order.items, emailAddress, orderNumber, orderTotal, paymentIntentId };
}
