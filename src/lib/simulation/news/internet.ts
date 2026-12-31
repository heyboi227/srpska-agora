import { EventEmitter } from "node:events";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { isPublicAddress } from "@/lib/news/address";
import type { Network } from "@/lib/news/fetch";

/**
 * An internet in memory, behind the same interface as node:https. The feed
 * reader runs on it unchanged, with its own name lookup, address guard and
 * redirects, and nothing leaves the computer.
 */

export interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

/** Something breaks instead, with one of node's error codes: "ETIMEDOUT". */
export interface Break {
  breaks: string;
}

export interface Asked {
  host: string;
  path: string;
  headers: Record<string, string>;
}

export interface Internet {
  /** Where a name points at this moment. */
  resolve(host: string): string | Break;
  /** What the machine there says; called once for every connection that was opened. */
  answer(asked: Asked, address: string): Answer | Break;
}

const errorOf = ({ breaks }: Break) =>
  Object.assign(new Error("simulated network error"), { code: breaks });

/** Only what the reader uses of `https.request` and `dns.lookup`. */
export function networkOf({ resolve, answer }: Internet): Network {
  const request = (
    options: Asked & { lookup: LookupFunction },
    onResponse: (response: unknown) => void,
  ) => {
    const { host, path, headers, lookup } = options;
    const call = new EventEmitter();
    const connect = (address: string) => {
      const given = answer({ host, path, headers }, address);
      if ("breaks" in given) return void call.emit("error", errorOf(given));
      const body = Readable.from([Buffer.from(given.body ?? "")]);
      onResponse(
        Object.assign(body, { statusCode: given.status, headers: given.headers ?? {} }),
      );
    };
    const end = () => {
      // Like node, which asks for no name when the host is an address already.
      if (isIP(host)) return connect(host);
      lookup(host, { all: true }, (error, addresses) => {
        if (error) return void call.emit("error", error);
        connect(Array.isArray(addresses) ? (addresses[0]?.address ?? "") : addresses);
      });
    };
    return Object.assign(call, { end });
  };

  return {
    request: request as unknown as Network["request"],
    lookup: (host, _options, callback) => {
      const found = resolve(host);
      if (typeof found !== "string") return callback(errorOf(found), []);
      callback(null, [{ address: found, family: 4 }]);
    },
    isAllowedAddress: isPublicAddress,
    port: 443,
  };
}
