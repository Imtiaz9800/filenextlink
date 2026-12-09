import type { CatalogCategory } from '../shared/types.ts';

interface CategoryBarProps {
  categories: CatalogCategory[];
  selectedCategoryId: number | null;
  onSelectCategory: (categoryId: number | null) => void;
}

export function CategoryBar({
  categories,
  selectedCategoryId,
  onSelectCategory,
}: CategoryBarProps) {
  if (categories.length === 0) {
    return null;
  }

  return (
    <nav aria-label="Categories" className="mb-4 sm:mb-5 lg:hidden">
      <div
        role="tablist"
        aria-label="Filter by category"
        className="no-scrollbar inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-slate-100/80 p-1 dark:border-zinc-800/80 dark:bg-zinc-900"
      >
        <button
          type="button"
          role="tab"
          aria-selected={selectedCategoryId === null}
          onClick={() => onSelectCategory(null)}
          className={[
            'inline-flex min-h-[38px] items-center justify-center rounded-lg px-3.5 text-sm font-medium whitespace-nowrap shrink-0 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
            selectedCategoryId === null
              ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/70 dark:bg-zinc-800 dark:text-white dark:ring-zinc-700/70'
              : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100',
          ].join(' ')}
        >
          All
        </button>

        {categories.map((category) => {
          const active = selectedCategoryId === category.id;
          return (
            <button
              key={category.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectCategory(category.id)}
              className={[
                'inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium whitespace-nowrap shrink-0 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500',
                active
                  ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/70 dark:bg-zinc-800 dark:text-white dark:ring-zinc-700/70'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100',
              ].join(' ')}
            >
              <span>{category.name}</span>
              {category.postCount > 0 && (
                <span
                  className={[
                    'font-mono-num text-xs',
                    active
                      ? 'text-slate-500 dark:text-zinc-400'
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
    </nav>
  );
}
