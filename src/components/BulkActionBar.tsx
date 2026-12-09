import { Loader2, Send, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { MAX_BULK_SELECTION } from '../shared/types.ts';

interface BulkActionBarProps {
  selectedCount: number;
  sending: boolean;
  onClear: () => void;
  onDeliverBulk: () => void;
}

export function BulkActionBar({
  selectedCount,
  sending,
  onClear,
  onDeliverBulk,
}: BulkActionBarProps) {
  return (
    <AnimatePresence>
      {selectedCount > 0 && (
        <motion.div
          initial={{ y: 28, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 28, opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="pointer-events-none fixed inset-x-0 bottom-3 z-40 px-4 lg:pl-64"
        >
          <div className="pointer-events-auto mx-auto flex h-[58px] max-w-xl items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white/95 px-3.5 shadow-lg shadow-slate-900/10 backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/95 dark:shadow-black/40">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={onClear}
                aria-label="Clear selection"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                <X className="h-4 w-4" />
              </button>

              <span className="truncate text-sm font-medium text-slate-900 dark:text-zinc-100 font-mono-num">
                {selectedCount} / {MAX_BULK_SELECTION} selected
              </span>
            </div>

            <button
              type="button"
              disabled={sending}
              onClick={onDeliverBulk}
              className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white whitespace-nowrap transition-all duration-150 hover:bg-sky-700 active:scale-[0.98] disabled:opacity-65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900"
            >
              {sending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Sending...</span>
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" strokeWidth={2.2} />
                  <span>
                    Get {selectedCount} {selectedCount === 1 ? 'Post' : 'Posts'}
                  </span>
                </>
              )}
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
