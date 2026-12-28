/**
 * Everything that can go wrong with a feed, as stable codes. The database keeps
 * the code, the administrator also sees the technical detail, and readers see
 * the Serbian explanation from `explain.ts`.
 */
export type FeedErrorCode =
  | "timeout"
  | "network"
  | "dns"
  | "tls"
  | "blocked_url"
  | "blocked_address"
  | "bad_redirect"
  | "too_many_redirects"
  | `http_${number}`
  | "too_large"
  | "bad_encoding"
  | "robots_disallowed"
  | "robots_unreachable"
  | "not_a_feed"
  | "empty_feed"
  | "no_usable_items"
  | "internal";

export interface FeedErrorDetails {
  httpStatus?: number;
  /** How long the publisher asked us to stay away. */
  retryAfterMs?: number;
}

export class FeedError extends Error {
  readonly code: FeedErrorCode;
  readonly httpStatus: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(code: FeedErrorCode, message: string, details: FeedErrorDetails = {}) {
    super(message);
    this.name = "FeedError";
    this.code = code;
    this.httpStatus = details.httpStatus;
    this.retryAfterMs = details.retryAfterMs;
  }
}

const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NODATA", "ENODATA", "ESERVFAIL"]);
const TLS_CODES =
  /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|EPROTO)/;
const DECOMPRESSION_CODES = /^(Z_|ERR__ERROR_|ERR_BROTLI|ERR_PADDING|BROTLI)/;

/** Turns an error from the network stack into a FeedError. */
export function toFeedError(error: unknown, timedOut: boolean): FeedError {
  if (error instanceof FeedError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const name = typeof code === "string" ? code : "";
  const text = error instanceof Error ? error.message : String(error);
  const message = `${name ? `${name}: ` : ""}${text}`.slice(0, 300);
  if (timedOut || name === "ETIMEDOUT") return new FeedError("timeout", message);
  if (DNS_CODES.has(name)) return new FeedError("dns", message);
  if (TLS_CODES.test(name)) return new FeedError("tls", message);
  if (DECOMPRESSION_CODES.test(name)) return new FeedError("bad_encoding", message);
  return new FeedError("network", message);
}
