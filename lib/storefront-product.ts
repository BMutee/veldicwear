import type { Prisma } from "@prisma/client";

// Only these fields may cross the server boundary for product cards.
export const storefrontProduct = {
  id: true,
  name: true,
  price: true,
  image: true,
  compareAtPrice: true,
  featured: true,
  stock: true,
  variants: { select: { id: true, size: true, color: true, stock: true, price: true } },
  images: { select: { url: true } },
} satisfies Prisma.ProductSelect;
