import type { Prisma } from "@prisma/client";

export function paymentAmounts(currency: string | null, rate?: string) {
  const code = currency?.toUpperCase();
  if (code !== "USD" && code !== "CAD") throw new Error("Unsupported charge currency");
  const value = Number(rate);
  return {
    currency: code as "USD" | "CAD",
    exchangeRateUsed: code === "USD" ? 1 : Number.isFinite(value) && value > 0 ? value : null,
  };
}

export class InventoryAllocationError extends Error {}

type StockLine = {
  variantId?: string;
  productId: string;
  size: string;
  color: string | null;
  quantity: number;
};

export async function deductStock(db: Prisma.TransactionClient, lines: StockLine[]) {
  // Use a consistent lock order when simultaneous carts overlap.
  const sorted = [...lines].sort((a, b) =>
    a.productId.localeCompare(b.productId) ||
    a.size.localeCompare(b.size) ||
    (a.color ?? "").localeCompare(b.color ?? "")
  );
  for (const { productId, variantId, size, color, quantity } of sorted) {
    const product = await db.product.findUniqueOrThrow({
      where: { id: productId },
      select: { trackInventory: true, sellOutOfStock: true },
    });
    if (!product.trackInventory || product.sellOutOfStock) continue;

    const stock = { gte: quantity };
    const data = { stock: { decrement: quantity } };
    const result = await db.productVariant.updateMany({
      where: { productId, stock, ...(variantId ? { id: variantId } : { size, color }) },
      data,
    });
    if (result.count === 1) continue;
    if (!result.count && !variantId && size === "N/A" && !color) {
      const fallback = await db.product.updateMany({
        where: { id: productId, variants: { none: {} }, stock },
        data,
      });
      if (fallback.count === 1) continue;
    }
    throw new InventoryAllocationError("Unable to allocate inventory for paid order");
  }
}

export function asUsd(amount: number, order: { currency: string; exchangeRateUsed: unknown }) {
  if (order.currency === "USD") return amount;
  const rate = Number(order.exchangeRateUsed);
  return Number.isFinite(rate) && rate > 0 ? amount / rate : null;
}

// The first transaction must have rolled back before retrying in review mode.
export async function savePaidOrder<T>(save: (review: boolean) => Promise<T>) {
  try {
    return await save(false);
  } catch (error) {
    if (!(error instanceof InventoryAllocationError)) throw error;
    return save(true);
  }
}
