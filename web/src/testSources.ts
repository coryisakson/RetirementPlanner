// Test-only: every non-test source file under src, as text, for the wording scans.
export const SOURCES = import.meta.glob(
  ["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test*.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;
