import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeDesktopStatus } from "./api";
import ClaudeConnect from "./ClaudeConnect";
import { HELP } from "./help";

afterEach(() => vi.unstubAllGlobals());

const status = (over: Partial<ClaudeDesktopStatus> = {}): ClaudeDesktopStatus => ({
  supported: true,
  config_path: "C:/Users/a/AppData/Roaming/Claude/claude_desktop_config.json",
  connected: false,
  claude_found: true,
  ...over,
});

function mockApi(initial: ClaudeDesktopStatus | number, after?: ClaudeDesktopStatus | string) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(method);
      if (method === "GET") {
        return typeof initial === "number"
          ? new Response("{}", { status: initial })
          : new Response(JSON.stringify(initial));
      }
      return typeof after === "string"
        ? new Response(JSON.stringify({ detail: after }), { status: 409 })
        : new Response(JSON.stringify(after));
    }),
  );
  return calls;
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ClaudeConnect />
    </QueryClientProvider>,
  );
}

test("the card is hidden when the install does not support it", async () => {
  const calls = mockApi(status({ supported: false, config_path: null }));
  renderCard();
  await waitFor(() => expect(calls).toEqual(["GET"]));
  expect(screen.queryByText("Connect Claude")).toBeNull();
  expect(screen.queryByRole("button", { name: /Connect to Claude Desktop/ })).toBeNull();
});

test("the card is hidden when the status request fails", async () => {
  const calls = mockApi(409);
  renderCard();
  await waitFor(() => expect(calls).toEqual(["GET"]));
  expect(screen.queryByText("Connect Claude")).toBeNull();
});

test("not connected: the button connects and the restart steps appear", async () => {
  const calls = mockApi(status(), status({ connected: true }));
  renderCard();
  fireEvent.click(await screen.findByRole("button", { name: "Connect to Claude Desktop" }));
  expect(await screen.findByText(/Close Claude Desktop completely/)).toHaveTextContent(
    "Add a Roth IRA with $40,000 to my plan.",
  );
  expect(calls).toEqual(["GET", "POST"]);
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  expect(screen.queryByText(/does not seem to be installed/)).toBeNull();
});

test("connected: Disconnect removes the connection", async () => {
  const calls = mockApi(status({ connected: true }), status({ connected: false }));
  renderCard();
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
  await screen.findByRole("button", { name: "Connect to Claude Desktop" });
  expect(calls).toEqual(["GET", "DELETE"]);
  expect(screen.queryByText(/Close Claude Desktop completely/)).toBeNull();
});

test("Claude Desktop not found: a gentle note, and connecting is still offered", async () => {
  mockApi(status({ claude_found: false }));
  renderCard();
  expect(await screen.findByText(/does not seem to be installed/)).toHaveTextContent(
    "you can connect now and install it later",
  );
  expect(screen.getByRole("button", { name: "Connect to Claude Desktop" })).toBeEnabled();
});

test("a refusal from the server is shown", async () => {
  mockApi(status(), "Claude Desktop's settings file is not valid JSON, so it was left unchanged.");
  renderCard();
  fireEvent.click(await screen.findByRole("button", { name: "Connect to Claude Desktop" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("not valid JSON");
});

test("the help text is short", () => {
  expect(HELP["claude.connect"].short.length).toBeLessThanOrEqual(240);
});
