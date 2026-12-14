import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { requireAdminApi } from "@/lib/admin-guard-api";

export async function GET(request: Request) {
  const { error } = await requireAdminApi();
  if (error) return error;

  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const search = url.searchParams.get("search");

  const where: Prisma.OrderWhereInput = {};

  if (status && status !== "all") {
    where.status = status;
  }

  if (search) {
    where.OR = [
      { email: { contains: search, mode: "insensitive" } },
      { orderNumber: { contains: search, mode: "insensitive" } },
      { firstName: { contains: search, mode: "insensitive" } },
      { lastName: { contains: search, mode: "insensitive" } },
    ];
  }

  const page = Number(url.searchParams.get("page") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 1000000) {
    return NextResponse.json({ error: "Invalid page" }, { status: 400 });
  }
  const size = 25;
  const orders = await prisma.order.findMany({
    where,
    skip: (page - 1) * size,
    take: size + 1,
    select: {
      id: true, orderNumber: true, firstName: true, lastName: true, email: true,
      total: true, currency: true, status: true, hasShippingProtection: true,
      cjFulfillmentStatus: true, createdAt: true,
      _count: { select: { items: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  return NextResponse.json({ orders: orders.slice(0, size), hasNext: orders.length > size });
}