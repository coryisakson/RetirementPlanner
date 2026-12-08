import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Vitest globals are off, so Testing Library does not unmount between tests by itself.
afterEach(cleanup);

// Tabs, collapsed sections and pins are remembered in localStorage and the URL hash: start each
// test from the defaults.
afterEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

// jsdom has no ResizeObserver; Recharts' ResponsiveContainer needs one to mount.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

// jsdom has no layout: window.scrollTo only logs "not implemented".
window.scrollTo = (() => {}) as typeof window.scrollTo;
