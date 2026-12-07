import { useEffect, useState } from 'react';
import { Building2 } from 'lucide-react';

interface ProgressiveImageProps {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  aspectClass?: string;
  sizes?: string;
  width?: number;
  height?: number;
  priority?: boolean;
}

/**
 * Resolves local photography stems in `/images/campus/<slug>.jpg` into
 * responsive WebP and JPEG `srcSet` candidates so modern browsers fetch
 * right-sized WebP assets while keeping a deterministic JPEG fallback.
 */
function buildResponsiveSources(src: string): { webpSrcSet?: string; jpgSrcSet?: string } {
  if (!src.startsWith('/images/campus/') || !src.endsWith('.jpg')) {
    return {};
  }
  const stem = src.slice(0, -4);
  return {
    webpSrcSet: `${stem}-800.webp 800w, ${stem}-1280.webp 1280w`,
    jpgSrcSet: `${stem}-800.jpg 800w, ${stem}.jpg 1280w`,
  };
}

export function ProgressiveImage({
  src,
  alt,
  className = '',
  imgClassName = 'object-center',
  aspectClass = 'aspect-[4/3]',
  sizes = '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw',
  width = 1280,
  height = 800,
  priority = false,
}: ProgressiveImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setErrored(false);
  }, [src]);

  const { webpSrcSet, jpgSrcSet } = buildResponsiveSources(src);

  return (
    <div className={`relative overflow-hidden bg-[#EAE4D9] w-full ${aspectClass} ${className}`}>
      {!loaded && !errored && (
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-br from-[#EAE4D9] via-[#F4F0E8] to-[#DFD8CA] animate-pulse"
        />
      )}
      {errored ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#EAE4D9] text-stone-600 p-4 text-center">
          <Building2 className="w-7 h-7 opacity-60 shrink-0" />
          <span className="text-xs font-medium max-w-xs">{alt}</span>
        </div>
      ) : (
        <picture className="block w-full h-full">
          {webpSrcSet && <source type="image/webp" srcSet={webpSrcSet} sizes={sizes} />}
          {jpgSrcSet && <source type="image/jpeg" srcSet={jpgSrcSet} sizes={sizes} />}
          <img
            src={src}
            alt={alt}
            width={width}
            height={height}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding={priority ? 'sync' : 'async'}
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
            onError={() => setErrored(true)}
            className={`block w-full h-full object-cover ${imgClassName} transition-opacity duration-500 ${
              loaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </picture>
      )}
    </div>
  );
}
