import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import { fakeServer, legacyLanding } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => {
  vi.restoreAllMocks();
  // @ts-expect-error -- remove the stub again
  delete window.matchMedia;
});

function open(phone: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: phone,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  fakeServer().addPlan("Synthetic plan");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} onOpenPlan={vi.fn()} />
    </QueryClientProvider>,
  );
}

test("on a phone the note, copy and export controls fold into one closed disclosure", async () => {
  open(true);
  const save = await screen.findByRole("button", { name: /^Save/ });
  const form = save.closest("form")!;
  const fold = form.querySelector("details.toolbar-more")!;
  expect(fold).not.toHaveAttribute("open");
  expect(fold.querySelector("summary")?.textContent).toMatch(/note, copy, export/);
  expect(fold.contains(screen.getByLabelText("Version note"))).toBe(true);
  expect(fold.contains(screen.getByRole("link", { name: "Export plan" }))).toBe(true);
  // The saved state stays outside the disclosure.
  expect(fold.contains(save)).toBe(false);
  expect(save).toHaveTextContent(/Saved|Save/);
});

test("on wider screens the same controls are open", async () => {
  open(false);
  const save = await screen.findByRole("button", { name: /^Save/ });
  expect(save.closest("form")!.querySelector("details.toolbar-more")).toHaveAttribute("open");
});
