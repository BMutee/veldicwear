import test from "node:test";
import assert from "node:assert/strict";
import { asUsd, deductStock, paymentAmounts, savePaidOrder, InventoryAllocationError } from "../lib/order-processing.ts";
import { claimConfirmation } from "../lib/order-confirmation.ts";

test("record the payment currency and use the locked rate for reporting", () => {
  const cad = paymentAmounts("cad", "1.350000");
  assert.equal(cad.currency, "CAD");
  assert.equal(asUsd(135, cad), 100);
  assert.equal(asUsd(135, paymentAmounts("usd", "1.35")), 135);
  assert.equal(asUsd(135, paymentAmounts("cad")), null);
  assert.throws(() => paymentAmounts("eur"));
});

const line = { productId: "shirt", size: "M", color: "black", quantity: 1 };
function inventory() {
  const rows = ["black", "white"].map(color => ({
    productId: "shirt", size: "M", color, stock: 3, id: color + "-M",
  }));
  const db = {
    product: { findUniqueOrThrow: async () => ({ trackInventory: true }) },
    productVariant: {
      async updateMany({ where: { stock, ...match }, data }) {
        const selected = rows.filter(row => row.stock >= stock.gte &&
          Object.entries(match).every(([key, value]) => row[key] === value));
        for (const row of selected) row.stock -= data.stock.decrement;
        return { count: selected.length };
      },
    },
  };
  return { db, rows };
}

test("legacy lines match both color and size, including repeated lines", async () => {
  const { db, rows } = inventory();
  await deductStock(db, [line, line]);
  assert.deepEqual(rows.map(row => row.stock), [1, 3]);
});

test("variant IDs survive a renamed color and insufficient stock fails", async () => {
  const { db, rows } = inventory();
  const selected = { ...line, variantId: "white-M", color: "ivory", quantity: 2 };
  await deductStock(db, [selected]);
  await assert.rejects(deductStock(db, [selected]), /inventory/);
  assert.deepEqual(rows.map(row => row.stock), [3, 1]);
});

function mailbox() {
  const row = { confirmationSentAt: null, confirmationClaimedAt: null };
  const order = { id: "sample", email: "test@example.com", confirmationSentAt: null };
  const db = { order: {
    async updateMany({ where, data }) {
      if (where.OR && (row.confirmationSentAt ||
          (row.confirmationClaimedAt && row.confirmationClaimedAt >= where.OR[1].confirmationClaimedAt.lt))) {
        return { count: 0 };
      }
      Object.assign(row, data);
      return { count: 1 };
    },
    async findUniqueOrThrow() { return row; },
  } };
  return { row, confirm: send => claimConfirmation(db, order, send) };
}

test("concurrent confirmation and webhook requests only send once", async () => {
  const { confirm } = mailbox();
  let sent = 0;
  const send = async () => { sent++; };
  await Promise.all([confirm(send), confirm(send)]);
  assert.equal(await confirm(send), true);
  assert.equal(sent, 1);
});

test("failed sends release the claim and abandoned claims expire", async () => {
  const { row, confirm } = mailbox();
  await assert.rejects(confirm(async () => { throw new Error("offline"); }));
  assert.equal(row.confirmationClaimedAt, null);
  row.confirmationClaimedAt = new Date(0);
  assert.equal(await confirm(async () => {}), true);
});

test("only stock conflicts move a paid order to review", async () => {
  const attempts = [];
  const saved = await savePaidOrder(async review => {
    attempts.push(review);
    if (!review) throw new InventoryAllocationError();
    return "Inventory Review";
  });
  assert.equal(saved, "Inventory Review");
  assert.deepEqual(attempts, [false, true]);
  await assert.rejects(savePaidOrder(async review => {
    assert.equal(review, false);
    throw new Error("database offline");
  }), /database offline/);
});
