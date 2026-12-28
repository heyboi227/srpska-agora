import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { Writable, type Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { isPublicAddress } from "./address";
import { FeedError, toFeedError } from "./errors";
import { isOnDomain } from "./url";

/**
 * Downloads one small text file from a publisher's own domain.
 *
 * The rules that keep this safe hold for every hop, redirects included: HTTPS
 * on the default port, a host inside the publisher's domain, and a name that
 * resolves only to public addresses. The check runs inside the connection's own
 * name lookup, so the address that was checked is the address that is used; a
 * second lookup that answers differently cannot slip in between.
 */

export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_RETRY_AFTER_MS = 24 * 3_600_000;
const MAX_VALIDATOR_CHARS = 300;

export interface FetchRequest {
  url: string;
  /** The publisher's domain; no hop may leave it. */
  domain: string;
  userAgent: string;
  accept: string;
  /** Validators from the previous read; when present, 304 is a valid answer. */
  etag?: string | null;
  lastModified?: string | null;
  maxBytes?: number;
  /** For the whole exchange, redirects included. */
  timeoutMs?: number;
}

export interface FetchResponse {
  status: 200 | 304;
  body: Buffer;
  contentType: string | null;
  etag: string | null;
  lastModified: string | null;
}

type AddressLookup = (
  hostname: string,
  options: { all: true; family?: number | undefined; hints?: number | undefined },
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** The parts of the network stack that tests replace. */
export interface Network {
  request: typeof https.request;
  lookup: AddressLookup;
  isAllowedAddress: (address: string) => boolean;
  port: number;
}

export const PUBLIC_INTERNET: Network = {
  request: https.request,
  lookup: (hostname, options, callback) => dnsLookup(hostname, options, callback),
  isAllowedAddress: isPublicAddress,
  port: 443,
};

function guardedLookup(network: Network): LookupFunction {
  return (hostname, options, callback) => {
    const family = typeof options.family === "number" ? options.family : undefined;
    network.lookup(
      hostname,
      { all: true, family, hints: options.hints },
      (error, addresses) => {
        if (error) return callback(error, "");
        const refused = addresses.find(({ address }) => !network.isAllowedAddress(address));
        const first = addresses[0];
        if (refused || !first) {
          const reason = refused
            ? `${hostname} resolves to ${refused.address}, which is not a public address`
            : `${hostname} resolves to no address`;
          return callback(new FeedError("blocked_address", reason), "");
        }
        if (options.all) return callback(null, addresses);
        callback(null, first.address, first.family);
      },
    );
  };
}

/** Checks an address before a connection is opened to it. */
function checkUrl(raw: string, domain: string, redirect: boolean): URL {
  const code = redirect ? "bad_redirect" : "blocked_url";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FeedError(code, `not an address: ${raw.slice(0, 200)}`);
  }
  if (url.protocol !== "https:") throw new FeedError(code, `not https: ${url.href}`);
  if (url.port || url.username || url.password) {
    throw new FeedError(code, `port or credentials in the address: ${url.host}`);
  }
  if (!isOnDomain(url.hostname, domain)) {
    throw new FeedError(code, `${url.hostname} is outside ${domain}`);
  }
  return url;
}

function get(
  url: URL,
  headers: Record<string, string>,
  network: Network,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = network.request(
      {
        method: "GET",
        host: url.hostname,
        port: network.port,
        path: `${url.pathname}${url.search}`,
        headers,
        lookup: guardedLookup(network),
        signal,
        // One connection per request: nothing is reused that was not checked here.
        agent: false,
      },
      resolve,
    );
    request.on("error", reject);
    request.end();
  });
}

function decompressor(encoding: string): Transform | null {
  switch (encoding) {
    case "":
    case "identity":
      return null;
    case "gzip":
    case "x-gzip":
      return createGunzip();
    case "br":
      return createBrotliDecompress();
    default:
      throw new FeedError("bad_encoding", `unknown content encoding: ${encoding.slice(0, 40)}`);
  }
}

/** Reads the body and counts bytes after decompression, so a zip bomb stops at the limit. */
async function readBody(
  response: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) {
        done(new FeedError("too_large", `more than ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
      done();
    },
  });
  const unpack = decompressor(
    (response.headers["content-encoding"] ?? "").trim().toLowerCase(),
  );
  if (unpack) await pipeline(response, unpack, sink, { signal });
  else await pipeline(response, sink, { signal });
  return Buffer.concat(chunks);
}

/** "120" or an HTTP date, as milliseconds from now, at most a day. */
export function parseRetryAfter(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  const text = value.trim();
  const ms = /^\d{1,9}$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

const validator = (value: string | undefined): string | null =>
  value && value.length <= MAX_VALIDATOR_CHARS ? value : null;

export async function fetchFromPublisher(
  request: FetchRequest,
  network: Network = PUBLIC_INTERNET,
): Promise<FetchResponse> {
  const signal = AbortSignal.timeout(request.timeoutMs ?? FETCH_TIMEOUT_MS);
  const headers: Record<string, string> = {
    "user-agent": request.userAgent,
    accept: request.accept,
    "accept-encoding": "gzip, br",
  };
  if (request.etag) headers["if-none-match"] = request.etag;
  if (request.lastModified) headers["if-modified-since"] = request.lastModified;

  let response: IncomingMessage | undefined;
  try {
    let url = checkUrl(request.url, request.domain, false);
    for (let hop = 0; ; hop += 1) {
      response = await get(url, headers, network, signal);
      const status = response.statusCode ?? 0;

      if (status === 200) {
        return {
          status,
          body: await readBody(response, request.maxBytes ?? MAX_FEED_BYTES, signal),
          contentType: response.headers["content-type"] ?? null,
          etag: validator(response.headers.etag),
          lastModified: validator(response.headers["last-modified"]),
        };
      }

      // Every other answer is judged by its headers alone; the body is dropped.
      response.destroy();
      if (status === 304 && (request.etag || request.lastModified)) {
        return {
          status,
          body: Buffer.alloc(0),
          contentType: null,
          etag: validator(response.headers.etag) ?? request.etag ?? null,
          lastModified:
            validator(response.headers["last-modified"]) ?? request.lastModified ?? null,
        };
      }
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        if (hop >= MAX_REDIRECTS) {
          throw new FeedError("too_many_redirects", `more than ${MAX_REDIRECTS} redirects`);
        }
        const next = URL.canParse(location, url) ? new URL(location, url).href : location;
        url = checkUrl(next, request.domain, true);
        continue;
      }
      throw new FeedError(`http_${status}`, `the server answered with status ${status}`, {
        httpStatus: status,
        retryAfterMs: parseRetryAfter(response.headers["retry-after"], Date.now()),
      });
    }
  } catch (error) {
    throw toFeedError(error, signal.aborted);
  } finally {
    response?.destroy();
  }
}
