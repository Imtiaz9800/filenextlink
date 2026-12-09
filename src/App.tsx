import { Check, CheckSquare, Copy, ExternalLink, Menu, Search, Send, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BulkActionBar } from './components/BulkActionBar.tsx';
import { CatalogCard } from './components/CatalogCard.tsx';
import { CategoryBar } from './components/CategoryBar.tsx';
import { Pagination } from './components/Pagination.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Toast, type ToastItem } from './components/Toast.tsx';
import { apiUrl } from './lib/api.ts';
import {
  getTelegramInitData,
  getTelegramWebApp,
  hapticNotify,
  hapticSelect,
  initTelegramMiniApp,
  isInsideTelegramMiniApp,
} from './lib/telegram.ts';
import {
  applyThemeToDocument,
  resolveInitialTheme,
  saveAndApplyTheme,
  type ThemeMode,
} from './lib/theme.ts';
import {
  type CatalogCategory,
  type CatalogPost,
  type DeliverResponse,
  MAX_BULK_SELECTION,
  type PaginatedPostsResponse,
} from './shared/types.ts';

const PAGE_SIZE = 24;

interface PendingTelegramLink {
  url: string;
  count: number;
  message: string;
}

export default function App() {
  const [posts, setPosts] = useState<CatalogPost[]>([]);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('category');
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  });
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [inTelegram, setInTelegram] = useState(false);

  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalCatalogPosts, setTotalCatalogPosts] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => resolveInitialTheme());

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const [sendingPostIds, setSendingPostIds] = useState<Set<number>>(new Set());
  const [deliveredPostIds, setDeliveredPostIds] = useState<Set<number>>(new Set());
  const [bulkSending, setBulkSending] = useState(false);

  const [pendingLink, setPendingLink] = useState<PendingTelegramLink | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const [toast, setToast] = useState<ToastItem | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef(0);
  const fetchSeqRef = useRef(0);

  const showToast = useCallback(
    (
      kind: ToastItem['kind'],
      message: string,
      opts?: { actionUrl?: string; actionLabel?: string; durationMs?: number },
    ) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastSeqRef.current += 1;
      setToast({
        id: toastSeqRef.current,
        kind,
        message,
        actionUrl: opts?.actionUrl,
        actionLabel: opts?.actionLabel,
      });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, opts?.durationMs ?? (opts?.actionUrl ? 10000 : 3200));
    },
    [],
  );

  // Sync document theme class on initial mount
  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  // Sync with Telegram Mini App runtime when opened inside Telegram
  useEffect(() => {
    const cleanup = initTelegramMiniApp((syncedTheme) => {
      setTheme(syncedTheme);
    });
    setInTelegram(isInsideTelegramMiniApp());
    return cleanup;
  }, []);

  const handleChangeTheme = useCallback((nextTheme: ThemeMode) => {
    hapticSelect();
    setTheme(nextTheme);
    saveAndApplyTheme(nextTheme);
  }, []);

  // Debounce catalog search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchPosts = useCallback(
    async (query: string, categoryId: number | null, targetPage: number) => {
      const reqId = ++fetchSeqRef.current;
      setLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          limit: String(PAGE_SIZE),
        });
        if (query) {
          params.set('q', query);
        }
        if (categoryId !== null) {
          params.set('category', String(categoryId));
        }

        const resp = await fetch(apiUrl(`/api/posts?${params.toString()}`));
        if (!resp.ok) {
          throw new Error('Could not load catalog');
        }

        const data = (await resp.json()) as PaginatedPostsResponse;
        if (reqId !== fetchSeqRef.current) {
          return;
        }
        setPosts(data.items);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
        setPage(data.page);
        setTotal(data.total);
        if (categoryId === null && !query) {
          setTotalCatalogPosts(data.total);
        }
        if (data.botUsername) {
          setBotUsername(data.botUsername);
        }
      } catch {
        if (reqId !== fetchSeqRef.current) {
          return;
        }
        setError('Unable to load catalog right now.');
      } finally {
        if (reqId === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    setPage(1);
    void fetchPosts(debouncedQuery, selectedCategoryId, 1);
  }, [debouncedQuery, selectedCategoryId, fetchPosts]);

  const handleSelectCategory = useCallback((categoryId: number | null) => {
    hapticSelect();
    setSelectedCategoryId(categoryId);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (categoryId === null) {
        url.searchParams.delete('category');
      } else {
        url.searchParams.set('category', String(categoryId));
      }
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  const handleResetHome = useCallback(() => {
    setSearchInput('');
    handleSelectCategory(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [handleSelectCategory]);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const maxPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const clamped = Math.min(maxPages, Math.max(1, nextPage));
      if (clamped === page) return;
      hapticSelect();
      void fetchPosts(debouncedQuery, selectedCategoryId, clamped);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [debouncedQuery, selectedCategoryId, fetchPosts, page, total],
  );

  const handleToggleSelectMode = () => {
    hapticSelect();
    if (selectionMode) {
      setSelectionMode(false);
      setSelectedIds([]);
    } else {
      setSelectionMode(true);
    }
  };

  const handleTogglePostSelection = useCallback(
    (postId: number) => {
      setSelectedIds((prev) => {
        if (prev.includes(postId)) {
          hapticSelect();
          const next = prev.filter((id) => id !== postId);
          if (next.length === 0) {
            setSelectionMode(false);
          }
          return next;
        }
        if (prev.length >= MAX_BULK_SELECTION) {
          hapticNotify('warning');
          showToast('info', `Maximum ${MAX_BULK_SELECTION} posts per batch`);
          return prev;
        }
        hapticSelect();
        setSelectionMode(true);
        return [...prev, postId];
      });
    },
    [showToast],
  );

  const handleClearSelection = () => {
    hapticSelect();
    setSelectedIds([]);
    setSelectionMode(false);
  };

  const handleDeliveryOutcome = useCallback(
    (data: DeliverResponse) => {
      if (data.mode === 'deeplink' && data.deepLink) {
        if (isInsideTelegramMiniApp()) {
          const tg = getTelegramWebApp();
          if (tg?.openTelegramLink) {
            tg.openTelegramLink(data.deepLink);
            showToast('info', data.message);
            return;
          }
        }
        setCopiedLink(false);
        setPendingLink({
          url: data.deepLink,
          count: data.deliveredCount,
          message: data.message,
        });
        return;
      }

      hapticNotify('success');
      showToast('success', data.message);
    },
    [showToast],
  );

  const handleGetSinglePost = useCallback(
    async (postId: number) => {
      setSendingPostIds((prev) => new Set(prev).add(postId));

      try {
        const initData = getTelegramInitData();
        const resp = await fetch(apiUrl('/api/deliver'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(initData ? { 'X-Telegram-Init-Data': initData } : {}),
          },
          body: JSON.stringify({ postId, ...(initData ? { initData } : {}) }),
        });

        const data = (await resp.json()) as DeliverResponse & { error?: string };
        if (!resp.ok) {
          hapticNotify('error');
          showToast('error', data.error || data.message || 'Could not deliver post.');
          return;
        }

        if (data.mode === 'telegram' || data.mode === 'preview') {
          setDeliveredPostIds((prev) => new Set(prev).add(postId));
          window.setTimeout(() => {
            setDeliveredPostIds((prev) => {
              const next = new Set(prev);
              next.delete(postId);
              return next;
            });
          }, 2200);
        }

        handleDeliveryOutcome(data);
      } catch {
        hapticNotify('error');
        showToast('error', 'Network error while sending post.');
      } finally {
        setSendingPostIds((prev) => {
          const next = new Set(prev);
          next.delete(postId);
          return next;
        });
      }
    },
    [handleDeliveryOutcome, showToast],
  );

  const handleDeliverBulk = async () => {
    if (selectedIds.length === 0 || bulkSending) return;

    setBulkSending(true);
    try {
      const initData = getTelegramInitData();
      const resp = await fetch(apiUrl('/api/deliver/bulk'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(initData ? { 'X-Telegram-Init-Data': initData } : {}),
        },
        body: JSON.stringify({
          postIds: selectedIds.slice(0, MAX_BULK_SELECTION),
          ...(initData ? { initData } : {}),
        }),
      });

      const data = (await resp.json()) as DeliverResponse & { error?: string };
      if (!resp.ok) {
        hapticNotify('error');
        showToast('error', data.error || data.message || 'Bulk delivery failed.');
        return;
      }

      handleDeliveryOutcome(data);
      setSelectedIds([]);
      setSelectionMode(false);
    } catch {
      hapticNotify('error');
      showToast('error', 'Network error while sending batch.');
    } finally {
      setBulkSending(false);
    }
  };

  const handleCopyDeepLink = async () => {
    if (!pendingLink) return;
    try {
      await navigator.clipboard.writeText(pendingLink.url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      showToast('error', 'Could not copy link');
    }
  };

  const atLimit = selectedIds.length >= MAX_BULK_SELECTION;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const activeCategoryName =
    selectedCategoryId !== null
      ? (categories.find((c) => c.id === selectedCategoryId)?.name ?? 'Category')
      : 'All Videos';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100 lg:flex">
      <Sidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        categories={categories}
        selectedCategoryId={selectedCategoryId}
        totalCatalogPosts={totalCatalogPosts}
        onSelectCategory={handleSelectCategory}
        onResetHome={handleResetHome}
        selectionMode={selectionMode}
        selectedCount={selectedIds.length}
        onToggleSelectMode={handleToggleSelectMode}
        botUsername={botUsername}
        inTelegram={inTelegram}
        theme={theme}
        onChangeTheme={handleChangeTheme}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact 3-Zone Sticky Header (56px) */}
        <header className="sticky top-0 z-30 h-14 border-b border-slate-200/80 bg-white/90 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/90">
          <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-3 px-4 sm:gap-6 sm:px-6 lg:px-8">
            {/* Zone 1: Mobile Sidebar Trigger + Brand / Desktop Section Title */}
            <div className="flex min-w-0 items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  hapticSelect();
                  setSidebarOpen(true);
                }}
                aria-label="Open menu"
                aria-expanded={sidebarOpen}
                className="-ml-1.5 flex h-11 w-11 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 lg:hidden"
              >
                <Menu className="h-5 w-5" strokeWidth={2} />
              </button>

              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  handleResetHome();
                }}
                className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 lg:hidden"
              >
                Filenext
              </a>

              <h1 className="hidden font-display text-base font-semibold tracking-tight text-slate-900 dark:text-zinc-100 truncate max-w-[200px] lg:block">
                {activeCategoryName}
              </h1>
            </div>

            {/* Zone 2: Clean Search Bar */}
            <div className="relative flex-1 max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-zinc-500"
                strokeWidth={2}
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search..."
                aria-label="Search catalog"
                className="h-10 w-full rounded-xl border border-slate-200 bg-slate-100/75 pl-9 pr-9 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-sky-500"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Zone 3: Bulk Select Mode Toggle */}
            <button
              type="button"
              onClick={handleToggleSelectMode}
              className={[
                'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-sm font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
                selectionMode
                  ? 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <CheckSquare className="h-4 w-4" strokeWidth={2} />
              <span>{selectionMode ? 'Cancel' : 'Select'}</span>
            </button>
          </div>
        </header>

        <Toast toast={toast} onDismiss={() => setToast(null)} />

        {/* Main Catalog Grid */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 pb-24 sm:px-6 sm:py-7 lg:px-8">
          <CategoryBar
            categories={categories}
            selectedCategoryId={selectedCategoryId}
            onSelectCategory={handleSelectCategory}
          />

          {loading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div className="aspect-video w-full animate-pulse bg-slate-200 dark:bg-zinc-800" />
                  <div className="space-y-3 p-3.5">
                    <div className="h-4 w-4/5 animate-pulse rounded bg-slate-200 dark:bg-zinc-800" />
                    <div className="flex items-center justify-between pt-1">
                      <div className="h-3 w-10 animate-pulse rounded bg-slate-100 dark:bg-zinc-800" />
                      <div className="h-10 w-20 animate-pulse rounded-xl bg-slate-200 dark:bg-zinc-800" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
        ) : error ? (
          <div className="mx-auto flex max-w-sm flex-col items-center justify-center py-20 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
              {error}
            </p>
            <button
              type="button"
              onClick={() => void fetchPosts(debouncedQuery, selectedCategoryId, page)}
              className="mt-4 inline-flex min-h-[42px] items-center justify-center rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700"
            >
              Retry
            </button>
          </div>
        ) : posts.length === 0 ? (
          <div className="mx-auto flex max-w-sm flex-col items-center justify-center py-24 text-center">
            <p className="text-base font-medium text-slate-800 dark:text-zinc-200">
              {debouncedQuery
                ? `No results for "${debouncedQuery}"`
                : selectedCategoryId !== null
                  ? 'No posts in this category yet'
                  : 'No posts available'}
            </p>
            {(debouncedQuery || selectedCategoryId !== null) && (
              <div className="mt-3 flex items-center gap-4">
                {debouncedQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    className="text-sm font-medium text-sky-600 hover:text-sky-700 dark:text-sky-400"
                  >
                    Clear search
                  </button>
                )}
                {selectedCategoryId !== null && (
                  <button
                    type="button"
                    onClick={() => handleSelectCategory(null)}
                    className="text-sm font-medium text-sky-600 hover:text-sky-700 dark:text-sky-400"
                  >
                    Show all categories
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {posts.map((post, index) => {
                const directTelegramUrl =
                  !inTelegram && botUsername
                    ? `https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}`
                    : null;

                return (
                  <CatalogCard
                    key={post.id}
                    post={post}
                    selectionMode={selectionMode}
                    selectedIndex={selectedIds.indexOf(post.id)}
                    atLimit={atLimit}
                    sending={sendingPostIds.has(post.id)}
                    delivered={deliveredPostIds.has(post.id)}
                    showCategory={selectedCategoryId === null && categories.length > 0}
                    priority={index < 4 ? 'high' : index < 8 ? 'eager' : 'lazy'}
                    directTelegramUrl={directTelegramUrl}
                    onToggleSelect={handleTogglePostSelection}
                    onGetPost={handleGetSinglePost}
                  />
                );
              })}
            </div>

            <Pagination
              currentPage={page}
              totalPages={totalPages}
              loading={loading}
              onPageChange={handlePageChange}
            />
          </>
        )}
        </main>
      </div>

      <BulkActionBar
        selectedCount={selectedIds.length}
        sending={bulkSending}
        onClear={handleClearSelection}
        onDeliverBulk={handleDeliverBulk}
      />

      {/* Open-in-Telegram Modal for browser bulk delivery or first-time Start */}
      <AnimatePresence>
        {pendingLink && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setPendingLink(null)}
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 backdrop-blur-xs sm:items-center"
          >
            <motion.div
              initial={{ y: 20, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 20, opacity: 0 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="flex items-start justify-between gap-3">
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100">
                  Receive in Telegram
                </h2>
                <button
                  type="button"
                  onClick={() => setPendingLink(null)}
                  aria-label="Close"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="mt-2 text-sm text-slate-600 dark:text-zinc-400">
                {pendingLink.message}. Tap the button below and press Start in Telegram to receive{' '}
                {pendingLink.count === 1 ? 'this post' : `all ${pendingLink.count} posts`}.
              </p>

              <div className="mt-5 flex flex-col gap-2.5">
                <a
                  href={pendingLink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setPendingLink(null)}
                  className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-sky-700"
                >
                  <Send className="h-4 w-4" />
                  <span>Open in Telegram</span>
                  <ExternalLink className="h-3.5 w-3.5 opacity-80" />
                </a>

                <button
                  type="button"
                  onClick={() => void handleCopyDeepLink()}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-600" />
                      <span>Link copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      <span>Copy Telegram link</span>
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
