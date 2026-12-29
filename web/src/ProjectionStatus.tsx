import { plainError } from "./errors";

/** What a results page shows while it has no projection to draw: the background run is pending, it
 * failed, or nothing was requested yet. With a result it renders nothing (the header shows a rerun). */
export default function ProjectionStatus({
  hasResult,
  pending,
  error,
  onRun,
  what,
}: {
  hasResult: boolean;
  /** The run mutation is in flight. */
  pending: boolean;
  /** The last run's error, if it failed. */
  error: Error | null;
  onRun: () => void;
  /** What the page will show once there is a result ("the year table"). */
  what: string;
}) {
  if (hasResult) return null;
  if (pending) {
    return (
      <p className="muted needs-run" role="status">
        <span className="spinner" aria-hidden="true" /> Calculating the projection...
      </p>
    );
  }
  if (error) {
    return (
      <p className="needs-run" role="status">
        <span className="error">The projection did not finish: {plainError(error)}</span>{" "}
        <button type="button" className="secondary" onClick={onRun}>
          Re-run
        </button>
      </p>
    );
  }
  return (
    <p className="muted needs-run">
      <button type="button" className="secondary" onClick={onRun}>
        Run projection
      </button>{" "}
      to see {what}.
    </p>
  );
}
