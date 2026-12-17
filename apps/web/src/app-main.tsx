// Pertama: matikan JIT zod sebelum modul lain membuat skema (CSP produksi melarang eval)
import "./lib/zod-jitless";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { ConfirmProvider } from "./components/ui/confirm-dialog";
import { isUnauthorized, shouldRetryQuery } from "./lib/api";
import { clearApiCache } from "./pwa/register";
import { createAppRouter } from "./router";
import "./styles.css";

// Sesi habis di tengah jalan -> kembali ke login
function onAuthError(e: unknown) {
  if (isUnauthorized(e) && !window.location.pathname.startsWith("/login")) {
    queryClient.clear();
    void clearApiCache();
    void router.navigate({ to: "/login", search: { redirect: window.location.pathname + window.location.search } });
  }
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onAuthError }),
  mutationCache: new MutationCache({ onError: onAuthError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: shouldRetryQuery,
    },
  },
});

const router = createAppRouter(queryClient);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ConfirmProvider>
        <RouterProvider router={router} />
      </ConfirmProvider>
      <Toaster richColors position="top-right" closeButton />
    </QueryClientProvider>
  </StrictMode>,
);
