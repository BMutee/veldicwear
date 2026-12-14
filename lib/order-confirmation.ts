import type { Order, Prisma } from "@prisma/client";

export async function claimConfirmation(
  prisma: Pick<Prisma.TransactionClient, "order">,
  order: Pick<Order, "confirmationSentAt" | "email" | "id">,
  send: () => Promise<unknown>,
) {
  if (order.confirmationSentAt) return true;
  if (!order.email) return false;

  const now = new Date();
  const claim = await prisma.order.updateMany({
    where: {
      id: order.id,
      confirmationSentAt: null,
      OR: [
        { confirmationClaimedAt: null },
        { confirmationClaimedAt: { lt: new Date(now.getTime() - 300_000) } },
      ],
    },
    data: { confirmationClaimedAt: now },
  });
  if (!claim.count) {
    const current = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }, select: { confirmationSentAt: true },
    });
    return current.confirmationSentAt ? true : null;
  }

  const where = { id: order.id, confirmationClaimedAt: now };
  try {
    await send();
  } catch (error) {
    await prisma.order.updateMany({ where, data: { confirmationClaimedAt: null } });
    throw error;
  }
  await prisma.order.updateMany({
    where, data: { confirmationSentAt: new Date(), confirmationClaimedAt: null },
  });
  return true;
}
