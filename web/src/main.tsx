import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { retryUnlessNotFound } from "./queryRetry";
import "./styles.css";
import "./chat.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryUnlessNotFound } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
