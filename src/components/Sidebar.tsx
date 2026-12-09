import {
  CheckSquare,
  ExternalLink,
  Folder,
  LayoutGrid,
  Moon,
  Send,
  Sun,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect } from 'react';
import type { ThemeMode } from '../lib/theme.ts';
import type { CatalogCategory } from '../shared/types.ts';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  categories: CatalogCategory[];
  selectedCategoryId: number | null;
  totalCatalogPosts: number | null;
  onSelectCategory: (categoryId: number | null) => void;
  onResetHome: () => void;
  selectionMode: boolean;
  selectedCount: number;
  onToggleSelectMode: () => void;
  botUsername: string | null;
  inTelegram: boolean;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}

function SidebarContent({
  categories,
  selectedCategoryId,
  totalCatalogPosts,
  onSelectCategory,
  onResetHome,
  selectionMode,
  selectedCount,
  onToggleSelectMode,
  botUsername,
  inTelegram,
  theme,
  onChangeTheme,
  onClose,
  showCloseButton,
}: Omit<SidebarProps, 'open'> & { showCloseButton: boolean }) {
  const handlePickCategory = (categoryId: number | null) => {
    onSelectCategory(categoryId);
    onClose();
  };

  const handleHomeClick = () => {
    onResetHome();
    onClose();
  };

  const handleToggleBulk = () => {
    onToggleSelectMode();
    onClose();
  };

  return (
    <div className="flex h-full flex-col bg-white text-slate-900 dark:bg-zinc-900/95 dark:text-zinc-100">
      {/* Sidebar Brand Header */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200/80 px-4 dark:border-zinc-800/80">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            handleHomeClick();
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded-md"
        >
          Filenext
        </a>

        {showCloseButton && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sidebar"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Scrollable Navigation Body */}
      <nav
        aria-label="Catalog navigation"
        className="no-scrollbar flex-1 overflow-y-auto px-3 py-4 space-y-6"
      >
        {/* Primary Browse Section */}
        <div className="space-y-1">
          <p className="px-2.5 pb-1 text-xs font-medium text-slate-400 dark:text-zinc-500">
            Browse
          </p>

          <button
            type="button"
            onClick={() => handlePickCategory(null)}
            aria-current={selectedCategoryId === null ? 'page' : undefined}
            className={[
              'flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
              selectedCategoryId === null
                ? 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 dark:hover:text-white',
            ].join(' ')}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <LayoutGrid
                className={[
                  'h-4 w-4 shrink-0',
                  selectedCategoryId === null
                    ? 'text-sky-600 dark:text-sky-400'
                    : 'text-slate-400 dark:text-zinc-500',
                ].join(' ')}
                strokeWidth={2}
              />
              <span className="truncate">All Videos</span>
            </span>
            {totalCatalogPosts !== null && totalCatalogPosts > 0 && (
              <span
                className={[
                  'font-mono-num text-xs shrink-0',
                  selectedCategoryId === null
                    ? 'text-sky-600/80 dark:text-sky-400/80'
                    : 'text-slate-400 dark:text-zinc-500',
                ].join(' ')}
              >
                {totalCatalogPosts}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleBulk}
            aria-pressed={selectionMode}
            className={[
              'flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
              selectionMode
                ? 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 dark:hover:text-white',
            ].join(' ')}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <CheckSquare
                className={[
                  'h-4 w-4 shrink-0',
                  selectionMode
                    ? 'text-white dark:text-zinc-950'
                    : 'text-slate-400 dark:text-zinc-500',
                ].join(' ')}
                strokeWidth={2}
              />
              <span className="truncate">
                {selectionMode ? 'Exit Selection' : 'Select Multiple'}
              </span>
            </span>
            {selectionMode && selectedCount > 0 && (
              <span className="font-mono-num text-xs opacity-80 shrink-0">
                {selectedCount}
              </span>
            )}
          </button>
        </div>

        {/* Dynamic Categories Section */}
        {categories.length > 0 && (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-xs font-medium text-slate-400 dark:text-zinc-500">
              Categories
            </p>

            {categories.map((category) => {
              const active = selectedCategoryId === category.id;
              return (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => handlePickCategory(category.id)}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    'flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
                    active
                      ? 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400'
                      : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 dark:hover:text-white',
                  ].join(' ')}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Folder
                      className={[
                        'h-4 w-4 shrink-0',
                        active
                          ? 'text-sky-600 dark:text-sky-400'
                          : 'text-slate-400 dark:text-zinc-500',
                      ].join(' ')}
                      strokeWidth={2}
                    />
                    <span className="truncate">{category.name}</span>
                  </span>
                  {category.postCount > 0 && (
                    <span
                      className={[
                        'font-mono-num text-xs shrink-0',
                        active
                          ? 'text-sky-600/80 dark:text-sky-400/80'
                          : 'text-slate-400 dark:text-zinc-500',
                      ].join(' ')}
                    >
                      {category.postCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Telegram Bot Link (shown in standard web browsers when botUsername is available) */}
        {!inTelegram && botUsername && (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-xs font-medium text-slate-400 dark:text-zinc-500">
              Telegram
            </p>
            <a
              href={`https://t.me/${encodeURIComponent(botUsername)}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Send className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" strokeWidth={2} />
                <span className="truncate">Open Bot</span>
              </span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-zinc-500" />
            </a>
          </div>
        )}
      </nav>

      {/* Pinned Theme Switcher Footer */}
      <div className="shrink-0 border-t border-slate-200/80 p-3.5 dark:border-zinc-800/80">
        <p className="mb-2 px-1 text-xs font-medium text-slate-400 dark:text-zinc-500">
          Theme
        </p>
        <div
          role="group"
          aria-label="Theme mode"
          className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200/80 bg-slate-100/90 p-1 dark:border-zinc-800 dark:bg-zinc-950"
        >
          <button
            type="button"
            onClick={() => onChangeTheme('light')}
            aria-pressed={theme === 'light'}
            className={[
              'inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
              theme === 'light'
                ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/80'
                : 'text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100',
            ].join(' ')}
          >
            <Sun className="h-4 w-4 shrink-0" strokeWidth={2} />
            <span>Light</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTheme('dark')}
            aria-pressed={theme === 'dark'}
            className={[
              'inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
              theme === 'dark'
                ? 'bg-zinc-800 text-white shadow-xs ring-1 ring-zinc-700/80'
                : 'text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100',
            ].join(' ')}
          >
            <Moon className="h-4 w-4 shrink-0" strokeWidth={2} />
            <span>Dark</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  const { open, onClose } = props;

  // Close mobile drawer on Escape key & lock background scroll while open
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  return (
    <>
      {/* Desktop Persistent Sidebar */}
      <aside
        aria-label="Sidebar"
        className="hidden lg:block lg:w-64 lg:shrink-0 lg:border-r lg:border-slate-200/80 lg:dark:border-zinc-800/80"
      >
        <div className="sticky top-0 h-screen">
          <SidebarContent {...props} showCloseButton={false} />
        </div>
      </aside>

      {/* Mobile & Tablet Slide-Over Drawer */}
      <AnimatePresence>
        {open && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={onClose}
              aria-hidden="true"
              className="fixed inset-0 bg-black/50 backdrop-blur-xs"
            />
            <motion.aside
              role="dialog"
              aria-modal="true"
              aria-label="Sidebar navigation"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="fixed inset-y-0 left-0 z-10 w-72 max-w-[82vw] border-r border-slate-200/80 shadow-2xl dark:border-zinc-800/80"
            >
              <SidebarContent {...props} showCloseButton={true} />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
