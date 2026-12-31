import type { CitedSource } from "@/lib/queries/citations";
import { formatBelgradeDate } from "@/lib/time";
import { Badge } from "./ui/badge";

/** The sources of a contribution, each with the sentences that it supports. */
export function CitationList({
  sources,
  compact = false,
}: {
  sources: CitedSource[];
  compact?: boolean;
}) {
  if (sources.length === 0) return null;
  return (
    <section
      aria-label="Izvori"
      className={
        compact
          ? "mt-2 text-xs"
          : "mt-4 rounded-md border border-border bg-surface-muted p-3 text-sm"
      }
    >
      {!compact && <h4 className="mb-2 font-semibold">Izvori</h4>}
      <ol className="flex flex-col gap-1.5">
        {sources.map((source) => (
          <li
            key={source.id}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 break-words"
          >
            <span className="font-medium">{source.publisher}</span>
            {source.isFixture && <Badge variant="warn">fikstura</Badge>}
            <a href={source.canonicalUrl} rel="noopener noreferrer nofollow" target="_blank">
              {source.title}
            </a>
            <span className="text-text-muted">({formatBelgradeDate(source.publishedAt)})</span>
            {source.sentences.length > 0 && (
              <span className="w-full text-text-muted">
                Podržava: {source.sentences.map((sentence) => `„${sentence}“`).join(" ")}
              </span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
