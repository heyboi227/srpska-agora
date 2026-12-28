import type { Network } from "@/lib/news/fetch";
import { networkOf, type Answer } from "@/lib/simulation/news/internet";

export interface FakeSite {
  network: Network;
  requests: { path: string; headers: Record<string, string> }[];
  /** What the site answers at a path from now on. */
  answer(path: string, answer: Answer): void;
  /** Serves a feed at /rss, with 304 for a reader that already has this version. */
  feed(body: string, options?: { etag?: string }): void;
  count(path: string): number;
}

/** A publisher's site in memory. */
export function fakeSite(): FakeSite {
  const answers = new Map<string, Answer>([["/robots.txt", { status: 404 }]]);
  const requests: FakeSite["requests"] = [];
  return {
    network: networkOf({
      resolve: () => "93.184.216.34",
      answer: ({ path, headers }) => {
        requests.push({ path, headers });
        const known = answers.get(path) ?? { status: 404 };
        const etag = known.headers?.etag;
        const fresh = etag !== undefined && headers["if-none-match"] === etag;
        return {
          status: fresh ? 304 : known.status,
          headers: { "content-type": "application/rss+xml", ...known.headers },
          body: fresh ? "" : known.body,
        };
      },
    }),
    requests,
    answer: (path, answer) => void answers.set(path, answer),
    feed: (body, options = {}) =>
      void answers.set("/rss", {
        status: 200,
        body,
        headers: options.etag ? { etag: options.etag } : {},
      }),
    count: (path) => requests.filter((entry) => entry.path === path).length,
  };
}
