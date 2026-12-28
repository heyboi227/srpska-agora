import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { Network } from "@/lib/news/fetch";

interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export interface FakeSite {
  network: Network;
  requests: { path: string; headers: Record<string, string> }[];
  /** What the site answers at a path from now on. */
  answer(path: string, answer: Answer): void;
  /** Serves a feed at /rss, with 304 for a reader that already has this version. */
  feed(body: string, options?: { etag?: string }): void;
  count(path: string): number;
}

/** A publisher's site in memory, behind the same interface as node:https. */
export function fakeSite(): FakeSite {
  const answers = new Map<string, Answer>([["/robots.txt", { status: 404 }]]);
  const requests: FakeSite["requests"] = [];

  const request = (
    options: { path: string; headers: Record<string, string> },
    onResponse: (response: unknown) => void,
  ) => {
    const call = Object.assign(new EventEmitter(), {
      end() {
        requests.push({ path: options.path, headers: options.headers });
        const known = answers.get(options.path) ?? { status: 404 };
        const etag = known.headers?.etag;
        const fresh = etag !== undefined && options.headers["if-none-match"] === etag;
        const body = fresh ? "" : (known.body ?? "");
        const response = Object.assign(Readable.from([Buffer.from(body)]), {
          statusCode: fresh ? 304 : known.status,
          headers: { "content-type": "application/rss+xml", ...known.headers },
        });
        queueMicrotask(() => onResponse(response));
      },
    });
    return call;
  };

  return {
    network: {
      request: request as unknown as Network["request"],
      lookup: () => {
        throw new Error("the fake site needs no name lookup");
      },
      isAllowedAddress: () => true,
      port: 443,
    },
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
