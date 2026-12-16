import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import './index.css';
import { ToastProvider } from './components/ui';
import { ApiError } from './lib/api';
import { initErrorTracking } from './lib/error-tracking';
import { initTheme } from './lib/theme';
import { router } from './router';

initTheme();
void initErrorTracking();

/** A request that finds the session gone (expired, revoked elsewhere) sends the user to sign in again. */
function onAuthLost(err: unknown) {
  if (err instanceof ApiError && err.status === 401 && !location.pathname.startsWith('/login')) {
    queryClient.setQueryData(['me'], null);
    void router.navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  }
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onAuthLost }),
  mutationCache: new MutationCache({ onError: onAuthLost }),
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      staleTime: 10_000,
      refetchOnWindowFocus: true,
    },
  },
});

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing');
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
