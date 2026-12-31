import { useEffect, useState } from "react";
import { ImageOff } from "lucide-react";

// Tries each address of the same picture in turn, then a neutral placeholder.
export function NftImage({ urls, alt }: { urls: string[]; alt: string }) {
  const [index, setIndex] = useState(0);
  const key = urls.join("\n");
  useEffect(() => setIndex(0), [key]);

  const url = urls[index];
  return (
    <span className="nft-image">
      {url ? (
        <img
          key={url}
          src={url}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setIndex((current) => current + 1)}
        />
      ) : (
        <ImageOff size={20} strokeWidth={1.5} aria-hidden="true" />
      )}
    </span>
  );
}
