/** Placeholder for a page's content (the menu stays in place around it). */
export function PageSkeleton() {
  return (
    <div data-testid="page-skeleton" role="status" aria-label="Loading page">
      <div className="skeleton-shimmer h-8 w-52 max-w-full rounded-lg" />
      <div className="skeleton-shimmer mt-2 h-4 w-72 max-w-full rounded" />
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((tile) => (
          <div key={tile} className="skeleton-shimmer h-28 rounded-2xl" />
        ))}
      </div>
      <div className="mt-4 grid gap-2">
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <div key={row} className="skeleton-shimmer h-11 rounded-lg" />
        ))}
      </div>
    </div>
  );
}
