import { fireEvent, render, screen, within } from "@testing-library/react";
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

// UX I-S5: at every width the note, copy, undo, discard and export controls sit in one closed
// menu beside "Save as version N"; the save-state line stays outside it.
for (const phone of [true, false]) {
  test(`${phone ? "phone" : "wider screens"}: one closed save menu, the state line outside it`, async () => {
    open(phone);
    const save = await screen.findByRole("button", { name: "Save as version 2" });
    const toggle = screen.getByRole("button", { name: "More save options" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const menu = document.getElementById("save-menu")!;
    expect(menu).not.toBeVisible();
    fireEvent.click(toggle);
    expect(menu).toBeVisible();
    for (const name of ["Add a note…", /Make a copy/, "Undo last change", "Export a backup file"])
      expect(within(menu).getByRole("button", { name })).toBeInTheDocument();
    expect(menu.contains(save)).toBe(false);
    expect(menu.contains(screen.getByTestId("save-chip"))).toBe(false);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });
}
