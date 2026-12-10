import {
  QueryClient,
  type InvalidateQueryFilters,
  type InvalidateOptions,
} from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { isTransientError, retryDelayMs } from "./lib/transient-errors";

/** Data shown on a screen is reused for this long when the screen is reopened. */
export const QUERY_STALE_MS = 20_000;
/** Returning to the app/tab refetches only data older than this. */
export const FOCUS_REFETCH_AFTER_MS = 120_000;

/**
 * Any write in the app invalidates its own queries. Previously every screen
 * re-read everything on mount, so a write on one tab (e.g. confirming a Bosta
 * transfer) showed up on every other tab. With caching, keep that guarantee:
 * an invalidation also marks every other cached query stale (without fetching
 * it now), so the next screen that shows it reads fresh data.
 */
class AppQueryClient extends QueryClient {
  invalidateQueries(filters?: InvalidateQueryFilters, options?: InvalidateOptions): Promise<void> {
    if (filters && (filters.queryKey || filters.predicate)) {
      void super.invalidateQueries({ refetchType: "none" });
    }
    return super.invalidateQueries(filters, options);
  }
}

export function createAppQueryClient() {
  return new AppQueryClient({
    defaultOptions: {
      queries: {
        staleTime: QUERY_STALE_MS,
        refetchOnWindowFocus: (query) =>
          Date.now() - query.state.dataUpdatedAt > FOCUS_REFETCH_AFTER_MS,
        refetchOnReconnect: true,
        // Retry only temporary database / network failures, with backoff and jitter,
        // so a database under pressure is not hit again immediately by every screen.
        retry: (failureCount, error) => failureCount < 2 && isTransientError(error),
        retryDelay: (attempt) => retryDelayMs(attempt),
      },
      // Writes are never retried automatically (a retried payment/receipt could post twice).
      mutations: { retry: false },
    },
  });
}

export const getRouter = () => {
  const queryClient = createAppQueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
