import { Check, Film, Loader2, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { resolveMediaUrl } from '../lib/api.ts';
import type { CatalogPost } from '../shared/types.ts';

interface CatalogCardProps {
  post: CatalogPost;
  selectionMode: boolean;
  selectedIndex: number; // -1 if not selected, 0-based order otherwise
  atLimit: boolean;
  sending: boolean;
  delivered: boolean;
  showCategory?: boolean;
  priority?: 'high' | 'eager' | 'lazy';
  directTelegramUrl: string | null;
  onToggleSelect: (postId: number) => void;
  onGetPost: (postId: number) => void;
}

export function CatalogCard({
  post,
  selectionMode,
  selectedIndex,
  atLimit,
  sending,
  delivered,
  showCategory = false,
  priority = 'lazy',
  directTelegramUrl,
  onToggleSelect,
  onGetPost,
}: CatalogCardProps) {
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const resolvedThumbUrl = resolveMediaUrl(post.thumbnailUrl);
  const isSelected = selectedIndex >= 0;
  const dimmedByLimit = selectionMode && atLimit && !isSelected;

  useEffect(() => {
    setImgError(false);
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setImgLoaded(true);
    } else {
      setImgLoaded(false);
    }
  }, [resolvedThumbUrl]);

  const handleCardClick = () => {
    if (selectionMode) {
      onToggleSelect(post.id);
    }
  };

  return (
    <article
      onClick={handleCardClick}
      className={[
        'group relative flex flex-col overflow-hidden rounded-2xl bg-white dark:bg-zinc-900 transition-all duration-200',
        isSelected
          ? 'ring-2 ring-sky-600 dark:ring-sky-500 shadow-sm'
          : 'border border-slate-200/90 dark:border-zinc-800 hover:border-slate-300 dark:hover:border-zinc-700',
        selectionMode ? 'cursor-pointer select-none' : '',
        dimmedByLimit ? 'opacity-55' : '',
      ].join(' ')}
    >
      {/* 16:9 Thumbnail */}
      <div className="relative aspect-video w-full overflow-hidden bg-slate-200 dark:bg-zinc-800">
        {resolvedThumbUrl && !imgError ? (
          <>
            {!imgLoaded && (
              <div
                aria-hidden="true"
                className="absolute inset-0 animate-pulse bg-slate-200 dark:bg-zinc-800"
              />
            )}
            <img
              ref={imgRef}
              src={resolvedThumbUrl}
              alt={post.title}
              loading={priority === 'lazy' ? 'lazy' : 'eager'}
              decoding="async"
              fetchPriority={
                priority === 'high' ? 'high' : priority === 'lazy' ? 'low' : 'auto'
              }
              referrerPolicy="no-referrer"
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgError(true)}
              className={[
                'h-full w-full object-cover transition-all duration-200 ease-out group-hover:scale-[1.03]',
                imgLoaded ? 'opacity-100' : 'opacity-0',
              ].join(' ')}
            />
          </>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-800 via-slate-900 to-zinc-950 px-4 text-center">
            <Film className="h-7 w-7 text-slate-500" strokeWidth={1.6} />
            <span className="mt-2 line-clamp-1 max-w-[85%] text-xs text-slate-400">
              {post.title}
            </span>
          </div>
        )}

        {/* Subtle bottom scrim only when selected to keep visual crisp */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-black/15"
        />

        {/* Bulk Selection Corner Toggle (44px touch hitbox) */}
        <button
          type="button"
          aria-label={isSelected ? `Deselect ${post.title}` : `Select ${post.title}`}
          aria-pressed={isSelected}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(post.id);
          }}
          className="absolute top-1 right-1 flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        >
          <span
            className={[
              'flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold transition-all duration-150 font-mono-num',
              isSelected
                ? 'bg-sky-600 text-white shadow-sm scale-105'
                : 'bg-black/45 text-white/90 backdrop-blur-sm ring-1 ring-white/40 group-hover:bg-black/65',
            ].join(' ')}
          >
            {isSelected ? (
              selectedIndex + 1
            ) : (
              <Check className="h-3.5 w-3.5 opacity-75" strokeWidth={2.4} />
            )}
          </span>
        </button>
      </div>

      {/* Card Body */}
      <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
        <h2
          title={post.title}
          className="line-clamp-3 text-[15px] font-medium leading-snug text-slate-900 dark:text-zinc-100"
        >
          {post.title}
        </h2>

        <div className="flex items-center justify-between gap-3 pt-0.5">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-slate-400 dark:text-zinc-500">
            <span className="font-mono-num shrink-0">#{post.id}</span>
            {showCategory && post.categoryName && (
              <>
                <span aria-hidden="true" className="shrink-0">
                  ·
                </span>
                <span className="truncate">{post.categoryName}</span>
              </>
            )}
          </div>

          {!selectionMode && directTelegramUrl ? (
            <a
              href={directTelegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white whitespace-nowrap shrink-0 transition-all duration-150 hover:bg-sky-700 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900"
            >
              <Send className="h-3.5 w-3.5" strokeWidth={2.2} />
              <span>Get</span>
            </a>
          ) : (
            <button
              type="button"
              disabled={sending}
              onClick={(e) => {
                e.stopPropagation();
                if (selectionMode) {
                  onToggleSelect(post.id);
                } else {
                  onGetPost(post.id);
                }
              }}
              className={[
                'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-semibold whitespace-nowrap shrink-0 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900 active:scale-[0.97]',
                selectionMode
                  ? isSelected
                    ? 'bg-sky-600 text-white hover:bg-sky-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700'
                  : delivered
                    ? 'bg-emerald-600 text-white'
                    : 'bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-60',
              ].join(' ')}
            >
              {selectionMode ? (
                isSelected ? (
                  <>
                    <Check className="h-4 w-4" strokeWidth={2.4} />
                    <span>Selected</span>
                  </>
                ) : (
                  <span>Select</span>
                )
              ) : sending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Sending</span>
                </>
              ) : delivered ? (
                <>
                  <Check className="h-4 w-4" strokeWidth={2.4} />
                  <span>Sent</span>
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" strokeWidth={2.2} />
                  <span>Get</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
