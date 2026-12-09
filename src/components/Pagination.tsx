import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  currentPage: number;
  totalPages: number;
  loading?: boolean;
  onPageChange: (page: number) => void;
}

function getPageSlots(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  const pages: Array<number | 'ellipsis'> = [1];

  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);

  if (left > 2) {
    pages.push('ellipsis');
  }

  for (let p = left; p <= right; p++) {
    pages.push(p);
  }

  if (right < total - 1) {
    pages.push('ellipsis');
  }

  pages.push(total);
  return pages;
}

export function Pagination({
  currentPage,
  totalPages,
  loading = false,
  onPageChange,
}: PaginationProps) {
  if (totalPages <= 1) return null;

  const slots = getPageSlots(currentPage, totalPages);

  return (
    <nav
      aria-label="Pagination"
      className="mt-8 flex items-center justify-center gap-1.5 sm:gap-2"
    >
      <button
        type="button"
        disabled={loading || currentPage <= 1}
        onClick={() => onPageChange(currentPage - 1)}
        aria-label="Previous page"
        className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 disabled:pointer-events-none disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
      >
        <ChevronLeft className="h-4 w-4" />
        <span className="hidden sm:inline">Prev</span>
      </button>

      {/* Mobile compact page indicator */}
      <span className="inline-flex min-h-[44px] items-center px-3 text-sm font-medium text-slate-600 dark:text-zinc-300 font-mono-num sm:hidden">
        {currentPage} / {totalPages}
      </span>

      {/* Desktop & tablet numbered pages */}
      <div className="hidden sm:flex items-center gap-1.5">
        {slots.map((slot, idx) =>
          slot === 'ellipsis' ? (
            <span
              key={`ellipsis-${idx}`}
              aria-hidden="true"
              className="flex h-10 w-8 items-center justify-center text-sm text-slate-400 dark:text-zinc-500 select-none"
            >
              …
            </span>
          ) : (
            <button
              key={slot}
              type="button"
              disabled={loading}
              aria-current={slot === currentPage ? 'page' : undefined}
              onClick={() => onPageChange(slot)}
              className={[
                'inline-flex h-10 min-w-[40px] items-center justify-center rounded-xl px-3 text-sm font-semibold font-mono-num whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
                slot === currentPage
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              {slot}
            </button>
          ),
        )}
      </div>

      <button
        type="button"
        disabled={loading || currentPage >= totalPages}
        onClick={() => onPageChange(currentPage + 1)}
        aria-label="Next page"
        className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 disabled:pointer-events-none disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
      >
        <span className="hidden sm:inline">Next</span>
        <ChevronRight className="h-4 w-4" />
      </button>
    </nav>
  );
}
