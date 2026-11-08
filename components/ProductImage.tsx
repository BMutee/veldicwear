import Image from "next/image";

type Props = {
  image: string;
  name: string;
};

export default function ProductImage({
  image,
  name,
}: Props) {
  return (
    <div className="relative h-96 w-full overflow-hidden rounded-xl">
      <Image
        src={image}
        alt={name}
        fill
        priority
        sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 25vw"
        className="object-cover"
      />
    </div>
  );
}