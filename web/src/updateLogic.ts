import type { UpdateAvailable, UpdateCheck } from "./api";

export const SKIP_KEY = "rp.update.skippedVersion";
export const REMIND_KEY = "rp.update.remindAfter";
export const REMIND_MS = 24 * 3600 * 1000;

export interface UpdatePrefs {
  skipped: string | null;
  remindUntil: number | null;
}

export function readPrefs(): UpdatePrefs {
  const until = Number(window.localStorage.getItem(REMIND_KEY));
  return {
    skipped: window.localStorage.getItem(SKIP_KEY),
    remindUntil: Number.isFinite(until) && until > 0 ? until : null,
  };
}

export function isAvailable(check: UpdateCheck | undefined): check is UpdateAvailable {
  return !!check && "newer" in check && check.newer && !!check.latest;
}

/** The chip shows for a newer version unless it was skipped or the 24 h snooze is still running. */
export function shouldShowBanner(
  check: UpdateCheck | undefined,
  prefs: UpdatePrefs,
  now: number,
): boolean {
  if (!isAvailable(check)) return false;
  if (prefs.skipped === check.latest) return false;
  return prefs.remindUntil === null || now >= prefs.remindUntil;
}

/** The exact command a Docker install runs to update, for the host the browser is on. */
export function dockerUpdateCommand(userAgent: string, imageTag: string | undefined): string {
  const latest = imageTag === "latest";
  if (/windows/i.test(userAgent)) {
    return `& $HOME\\RetirementPlanner\\update.ps1${latest ? " -Channel latest" : ""}`;
  }
  return `sh ~/RetirementPlanner/update.sh${latest ? " --channel latest" : ""}`;
}

/** Only https links are rendered (the value comes from a remote response). */
export function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
