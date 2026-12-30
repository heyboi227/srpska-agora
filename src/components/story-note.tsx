import type { StoryNote as Note } from "@/lib/queries/stories";
import { formatBelgradeDateTime, formatRelative } from "@/lib/time";
import { Badge } from "./ui/badge";

/**
 * The forum's own note under a headline: what the publishers report, which of
 * them says it, and what they leave open. It is labelled as machine-written.
 */
export function StoryNote({ note, now }: { note: Note; now: Date }) {
  const publishers = [...new Set(note.points.flatMap((point) => point.publishers))];
  // A publisher who stands behind the whole note is named once, at the top.
  const only = publishers.length === 1 ? publishers[0] : null;
  return (
    <div className="rounded-md bg-surface-muted px-3 py-2 text-sm">
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-text-muted">
        <Badge variant="ai">AI beleška</Badge>
        <span>
          napisana{" "}
          <time
            dateTime={note.writtenAt.toISOString()}
            title={formatBelgradeDateTime(note.writtenAt)}
          >
            {formatRelative(note.writtenAt, now)}
          </time>
          {only && ` · izvor: ${only}`}
        </span>
      </p>
      <ul className="mt-1.5 flex flex-col gap-1.5">
        {note.points.map((point) => (
          <li key={point.text}>
            {point.text}
            {!only && (
              <span className="text-xs text-text-muted"> ({point.publishers.join(", ")})</span>
            )}
          </li>
        ))}
      </ul>
      {note.unclear && (
        <p className="mt-1.5 text-text-muted">
          <span className="font-medium">Šta nije jasno:</span> {note.unclear}
        </p>
      )}
      {note.textsChanged && (
        <p className="mt-1.5 text-xs text-text-muted">
          Izvor je posle ove beleške menjao tekst.
        </p>
      )}
    </div>
  );
}
