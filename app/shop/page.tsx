import { storefrontProduct } from "@/lib/storefront-product";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import ProductGrid from "@/components/ProductGrid";

export default async function ShopPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const input = Number((await searchParams).page);
  const page = Number.isInteger(input) && input > 0 && input <= 1000000 ? input : 1;
  const size = 24;
  const products = await prisma.product.findMany({
    where: { active: true },
    select: storefrontProduct,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * size,
    take: size + 1,
  });

  return (
    <main className="min-h-screen bg-white">
      <div className="section-grounded py-12 sm:py-16">
        <div className="border-b border-stone/10 pb-6">
          <p className="eyebrow">Collection</p>
          <h1 className="mt-1 font-display text-4xl font-semibold tracking-tight text-ink sm:text-5xl">
            Shop all
          </h1>
          <p className="mt-2 font-sans text-sm text-stone">
            Premium lifestyle & activewear — built for every journey.
          </p>
        </div>

        <div className="mt-10">
          <ProductGrid products={products.slice(0, size)} />
          {(page > 1 || products.length > size) && (
            <nav aria-label="Shop pages" className="mt-10 flex justify-center gap-6">
              {page > 1 && <Link href={`/shop?page=${page - 1}`}>Previous</Link>}
              <span aria-current="page">Page {page}</span>
              {products.length > size && <Link href={`/shop?page=${page + 1}`}>Next</Link>}
            </nav>
          )}
        </div>
      </div>
    </main>
  );
}