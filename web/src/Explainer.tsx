import { EXPLAINERS, sourceUrl } from "./help";

/** A collapsible "How this works" note for a section: what the plan does with the inputs, a source
 * link and the main simplifications. The content stays mounted while collapsed. */
export default function Explainer({ id }: { id: string }) {
  const entry = EXPLAINERS[id];
  if (!entry) return null;
  const url = sourceUrl(entry.sourceKey);
  return (
    <details className="explainer">
      <summary>How this works</summary>
      <p>{entry.body.join(" ")}</p>
      {url && (
        <p>
          <a href={url} target="_blank" rel="noopener noreferrer">
            Source
          </a>
        </p>
      )}
      {entry.simplifications && entry.simplifications.length > 0 && (
        <>
          <h4>Simplifications</h4>
          <ul>
            {entry.simplifications.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
