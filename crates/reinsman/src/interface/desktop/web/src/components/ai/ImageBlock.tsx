import { ImageOff, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { cn } from "@/ui/utils";
import { focusOnMount } from "@/ui/focus-on-mount";

/** Full-screen image preview. The native modal keeps focus inside and restores it on close. */
export function ImageLightbox({ src, alt, caption, onClose }: {
  src: string;
  alt: string;
  caption?: string | null;
  onClose: () => void;
}) {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={undefined}
      className="fixed inset-0 m-0 flex h-dvh max-h-none w-screen max-w-none flex-col items-center justify-center gap-3 rounded-none border-0 bg-scrim-max p-6 text-on-scrim backdrop:bg-scrim"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        ref={focusOnMount}
        aria-label="Close preview"
        onClick={onClose}
        className="absolute top-4 right-4 z-10 bg-scrim-strong text-on-scrim hover:bg-on-scrim/20"
      >
        <X className="size-5" />
      </Button>
      <img src={src} alt={alt} className="min-h-0 max-w-full flex-1 object-contain" />
      {caption || alt ? (
        <p className="max-w-full shrink-0 truncate text-caption">{caption || alt}</p>
      ) : null}
    </Dialog>
  );
}

/** Shared image interaction for drafts, sent attachments and assistant output. */
export function ImageBlock({ src, alt, caption, className, imageClassName, thumbnail = false }: {
  src: string;
  alt: string;
  caption?: string | null;
  className?: string;
  imageClassName?: string;
  thumbnail?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;
  if (!src) return null;
  return (
    <span className={cn("my-2 block min-w-0 max-w-full", className)}>
      {failed ? (
        <span role="status" className="flex min-h-20 items-center gap-2 rounded-control border border-line bg-inset p-3 text-caption text-muted">
          <ImageOff className="size-4 shrink-0" />
          <span className="max-w-48 truncate">{alt || "Image unavailable"}</span>
        </span>
      ) : (
        <Button
          variant="ghost"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }}
          title={alt || "Click to preview"}
          aria-label={`Preview image${alt ? `: ${alt}` : ""}`}
          className="block h-auto max-w-full cursor-zoom-in overflow-hidden rounded-card border border-line bg-inset p-0 hover:border-ink/30"
        >
          <img
            src={src}
            alt={alt}
            loading="lazy"
            onError={() => setFailedSrc(src)}
            className={cn(thumbnail ? "size-24 object-cover" : "max-h-96 max-w-full object-contain", imageClassName)}
          />
        </Button>
      )}
      {caption && !thumbnail ? <span className="mt-1 block text-caption text-muted">{caption}</span> : null}
      {open && !failed ? <ImageLightbox src={src} alt={alt} caption={caption} onClose={() => setOpen(false)} /> : null}
    </span>
  );
}
