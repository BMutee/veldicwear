import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { confirmByEmail } from "@/lib/confirm-by-email";
import { auth } from "@/lib/auth-server";
import { createOrderFromStripeSession } from "@/lib/createOrderFromStripeSession";
import { createOrderTrackingToken } from "@/lib/order-tracking";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const sessionId = body.sessionId;

    if (!sessionId || typeof sessionId !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid session ID." },
        { status: 400 },
      );
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (!session || session.object !== "checkout.session") {
      return NextResponse.json(
        { error: "Unable to retrieve checkout session." },
        { status: 404 },
      );
    }

    const paymentStatus = session.payment_status;
    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? null;

    if (paymentStatus !== "paid") {
      return NextResponse.json(
        {
          error: "Payment was not completed.",
          paymentStatus,
          paymentIntentId,
        },
        { status: 402 },
      );
    }

    // Detect the current user from the browser session (available on this
    // redirect-back request, unlike the checkout API which sometimes fails).
    // Pass as linkingUserId so createOrderFromStripeSession has a fallback
    // when Stripe session metadata lacks user info.
    const authSession = await auth.api.getSession({ headers: request.headers });
    const linkingUserId = authSession?.user?.id ?? null;

    // Use shared helper — idempotent via stripeSessionId check
    const result = await createOrderFromStripeSession(session, linkingUserId);
    const trackingToken = createOrderTrackingToken(result.order.id);

    const emailSent = await confirmByEmail(result.order).catch(() => {
      console.error("Order confirmation email failed", result.order.id);
      return false;
    });

    return NextResponse.json({
      orderId: result.order.id,
      orderNumber: result.orderNumber,
      email: result.emailAddress,
      sent: emailSent,
      message: result.created ? "Order created and confirmed." : "Order was already confirmed.",
      stripePaymentId: paymentIntentId,
      paymentStatus,
      trackingToken,
      order: {
        id: result.order.id,
        orderNumber: result.orderNumber,
        firstName: result.order.firstName,
        lastName: result.order.lastName,
        email: result.order.email,
        phone: result.order.phone,
        country: result.order.country,
        city: result.order.city,
        address: result.order.address,
        postalCode: result.order.postalCode,
        total: result.order.total,
        currency: result.order.currency,
        shippingProtectionAmount: result.order.shippingProtectionAmount,
        status: result.order.status,
        hasShippingProtection: result.order.hasShippingProtection,
        createdAt: result.order.createdAt,
        items: result.items.map((item: { name: string; size: string; color?: string | null; quantity: number; price: number }) => ({
          name: item.name,
          size: item.size,
          color: item.color ?? null,
          quantity: item.quantity,
          price: item.price,
        })),
      },
    });
  } catch {
    return NextResponse.json({ error: "Unable to confirm order." }, { status: 500 });
  }
}
