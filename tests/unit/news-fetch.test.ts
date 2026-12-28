import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type https from "node:https";
import type { AddressInfo } from "node:net";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isPublicAddress } from "@/lib/news/address";
import { FeedError } from "@/lib/news/errors";
import {
  fetchFromPublisher,
  parseRetryAfter,
  type FetchRequest,
  type Network,
} from "@/lib/news/fetch";
import { checkRobots, evaluateRobots, productToken } from "@/lib/news/robots";
import { canonicalArticleUrl, isOnDomain, publisherDomain } from "@/lib/news/url";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

let handler: Handler = (_request, response) => response.end();
let seen: { path: string; headers: http.IncomingHttpHeaders }[] = [];
const server = http.createServer((request, response) => {
  seen.push({ path: request.url ?? "", headers: request.headers });
  handler(request, response);
});
let network: Network;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  network = {
    // The local server has no certificate; everything above the socket is the real code.
    request: http.request as unknown as typeof https.request,
    lookup: (_hostname, _options, callback) =>
      callback(null, [{ address: "127.0.0.1", family: 4 }]),
    isAllowedAddress: () => true,
    port: (server.address() as AddressInfo).port,
  };
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  seen = [];
});

const fetchFeed = (overrides: Partial<FetchRequest> = {}, net: Network = network) =>
  fetchFromPublisher(
    {
      url: "https://www.vesti.example/rss",
      domain: "vesti.example",
      userAgent: "FeedReader/1.0",
      accept: "application/rss+xml",
      ...overrides,
    },
    net,
  );

async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => new Error("expected a failure"),
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(FeedError);
  return (error as FeedError).code;
}

describe("public addresses", () => {
  it.each([
    "8.8.8.8",
    "185.62.75.10",
    "2a00:1450:400d:80a::200e",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
  ])("accepts %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.9",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "64:ff9b::a00:1",
    "fc00::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "3fff::1",
    "localhost",
    "",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe("links and hosts", () => {
  it("keeps the publisher's domain and its subdomains only", () => {
    expect(publisherDomain("https://www.vesti.example/")).toBe("vesti.example");
    expect(isOnDomain("vesti.example", "vesti.example")).toBe(true);
    expect(isOnDomain("sport.vesti.example", "vesti.example")).toBe(true);
    expect(isOnDomain("vesti.example.evil.example", "vesti.example")).toBe(false);
    expect(isOnDomain("lazne-vesti.example", "vesti.example")).toBe(false);
    expect(isOnDomain("127.0.0.1", "127.0.0.1")).toBe(false);
  });

  it("gives one address per article", () => {
    const site = "https://www.vesti.example/";
    const canonical = "https://www.vesti.example/grad/most-otvoren";
    for (const variant of [
      "https://www.vesti.example/grad/most-otvoren",
      "http://vesti.example/grad/most-otvoren",
      "  https://www.vesti.example/grad/most-otvoren?utm_source=rss&utm_medium=feed#comments\n",
      "/grad/most-otvoren",
      "//vesti.example/grad/most-otvoren?fbclid=abc",
    ]) {
      expect(canonicalArticleUrl(variant, site)).toBe(canonical);
    }
    expect(canonicalArticleUrl("https://vesti.example/?p=12&utm_source=rss", site)).toBe(
      "https://www.vesti.example/?p=12",
    );
    expect(canonicalArticleUrl("https://sport.vesti.example/a", site)).toBe(
      "https://sport.vesti.example/a",
    );
  });

  it.each([
    "",
    "   ",
    "https://drugi-sajt.example/grad/most",
    "https://vesti.example.evil.example/a",
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "ftp://vesti.example/a",
    "https://user:pass@vesti.example/a",
    "https://vesti.example:8443/a",
    "https://127.0.0.1/a",
    "https://www.vesti.example/",
    `https://www.vesti.example/${"a".repeat(1100)}`,
  ])("refuses %s as an article link", (link) => {
    expect(canonicalArticleUrl(link, "https://www.vesti.example/")).toBeNull();
  });
});

describe("downloading", () => {
  it("connects to the address the lookup returned and sends only generic headers", async () => {
    handler = (_request, response) => {
      response.setHeader("etag", '"v1"');
      response.setHeader("last-modified", "Mon, 28 Dec 2026 07:00:00 GMT");
      response.setHeader("content-type", "application/rss+xml; charset=UTF-8");
      response.end("<rss/>");
    };
    const result = await fetchFeed();
    expect(result).toMatchObject({
      status: 200,
      contentType: "application/rss+xml; charset=UTF-8",
      etag: '"v1"',
      lastModified: "Mon, 28 Dec 2026 07:00:00 GMT",
    });
    expect(result.body.toString()).toBe("<rss/>");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toBe("/rss");
    expect(seen[0]?.headers).toEqual({
      "user-agent": "FeedReader/1.0",
      accept: "application/rss+xml",
      "accept-encoding": "gzip, br",
      host: expect.stringMatching(/^www\.vesti\.example/),
      connection: "close",
    });
  });

  it("asks only for changes and accepts 304", async () => {
    handler = (request, response) => {
      response.statusCode = request.headers["if-none-match"] === '"v1"' ? 304 : 200;
      response.end();
    };
    const result = await fetchFeed({
      etag: '"v1"',
      lastModified: "Mon, 28 Dec 2026 07:00:00 GMT",
    });
    expect(result).toMatchObject({
      status: 304,
      etag: '"v1"',
      lastModified: "Mon, 28 Dec 2026 07:00:00 GMT",
    });
    expect(seen[0]?.headers["if-modified-since"]).toBe("Mon, 28 Dec 2026 07:00:00 GMT");
  });

  it("does not accept 304 when it asked for the whole feed", async () => {
    handler = (_request, response) => {
      response.statusCode = 304;
      response.end();
    };
    expect(await codeOf(fetchFeed())).toBe("http_304");
  });

  it.each([
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
  ])("unpacks %s", async (encoding, compress) => {
    handler = (_request, response) => {
      response.setHeader("content-encoding", encoding);
      response.end(compress(Buffer.from("<rss>Čačak</rss>")));
    };
    expect((await fetchFeed()).body.toString("utf8")).toBe("<rss>Čačak</rss>");
  });

  it("stops at the size limit, also inside a compressed bomb", async () => {
    handler = (_request, response) => {
      response.setHeader("content-encoding", "gzip");
      response.end(gzipSync(Buffer.alloc(30 * 1024 * 1024)));
    };
    expect(await codeOf(fetchFeed())).toBe("too_large");
    handler = (_request, response) => response.end("x".repeat(2000));
    expect(await codeOf(fetchFeed({ maxBytes: 1000 }))).toBe("too_large");
  });

  it("reports damaged or unknown compression", async () => {
    handler = (_request, response) => {
      response.setHeader("content-encoding", "gzip");
      response.end("this is not gzip");
    };
    expect(await codeOf(fetchFeed())).toBe("bad_encoding");
    handler = (_request, response) => {
      response.setHeader("content-encoding", "zstd");
      response.end("?");
    };
    expect(await codeOf(fetchFeed())).toBe("bad_encoding");
  });

  it("gives up on a silent server and on one that never finishes", async () => {
    handler = () => {};
    expect(await codeOf(fetchFeed({ timeoutMs: 150 }))).toBe("timeout");
    handler = (_request, response) => {
      const timer = setInterval(() => response.write("x"), 20);
      response.on("close", () => clearInterval(timer));
    };
    expect(await codeOf(fetchFeed({ timeoutMs: 200 }))).toBe("timeout");
  });

  it("does not accept half a feed when the connection drops", async () => {
    handler = (_request, response) => {
      response.setHeader("content-length", "1000");
      response.write("<rss>");
      setTimeout(() => response.destroy(), 20);
    };
    expect(await codeOf(fetchFeed())).toBe("network");
  });

  it("maps a refused connection and an unknown name", async () => {
    expect(await codeOf(fetchFeed({}, { ...network, port: 1 }))).toBe("network");
    const unknown: Network = {
      ...network,
      lookup: (hostname, _options, callback) =>
        callback(
          Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
            code: "ENOTFOUND",
          }),
          [],
        ),
    };
    expect(await codeOf(fetchFeed({}, unknown))).toBe("dns");
  });

  it("reports error answers with the wait the publisher asks for", async () => {
    handler = (_request, response) => {
      response.statusCode = 503;
      response.setHeader("retry-after", "120");
      response.end("busy");
    };
    await expect(fetchFeed()).rejects.toMatchObject({
      code: "http_503",
      httpStatus: 503,
      retryAfterMs: 120_000,
    });
    handler = (_request, response) => {
      response.statusCode = 404;
      response.end();
    };
    await expect(fetchFeed()).rejects.toMatchObject({
      code: "http_404",
      retryAfterMs: undefined,
    });
  });
});

describe("staying on the publisher's public site", () => {
  it("refuses names that resolve inside the local network, even next to a public address", async () => {
    for (const answer of [
      ["127.0.0.1"],
      ["10.0.0.7"],
      ["169.254.169.254"],
      ["93.184.216.34", "192.168.0.10"],
      [],
    ]) {
      const guarded: Network = {
        ...network,
        isAllowedAddress: isPublicAddress,
        lookup: (_hostname, _options, callback) =>
          callback(
            null,
            answer.map((address) => ({ address, family: 4 })),
          ),
      };
      expect(await codeOf(fetchFeed({}, guarded))).toBe("blocked_address");
    }
    expect(seen).toHaveLength(0);
  });

  it.each([
    "http://www.vesti.example/rss",
    "https://drugi.example/rss",
    "https://www.vesti.example:8443/rss",
    "https://user:pass@www.vesti.example/rss",
    "https://127.0.0.1/rss",
    "https://[::1]/rss",
    "nije adresa",
  ])("refuses to open %s", async (url) => {
    expect(await codeOf(fetchFeed({ url }))).toBe("blocked_url");
    expect(seen).toHaveLength(0);
  });

  it("follows a few redirects inside the site", async () => {
    handler = (request, response) => {
      const next = {
        "/rss": "/rss/1",
        "/rss/1": "https://vesti.example/rss/2",
        "/rss/2": "https://sport.vesti.example/rss/3",
      }[request.url ?? ""];
      if (!next) {
        response.end("<rss/>");
        return;
      }
      response.statusCode = 302;
      response.setHeader("location", next);
      response.end();
    };
    expect((await fetchFeed()).body.toString()).toBe("<rss/>");
    expect(seen.map((request) => request.path)).toEqual(["/rss", "/rss/1", "/rss/2", "/rss/3"]);
  });

  it("gives up on a redirect loop", async () => {
    handler = (_request, response) => {
      response.statusCode = 301;
      response.setHeader("location", "/rss");
      response.end();
    };
    expect(await codeOf(fetchFeed())).toBe("too_many_redirects");
    expect(seen).toHaveLength(4);
  });

  it.each([
    "https://evil.example/rss",
    "http://www.vesti.example/rss",
    "https://127.0.0.1/latest/meta-data",
    "https://www.vesti.example:6379/",
    "file:///etc/passwd",
    "https://",
  ])("does not follow a redirect to %s", async (location) => {
    handler = (_request, response) => {
      response.statusCode = 302;
      response.setHeader("location", location);
      response.end();
    };
    expect(await codeOf(fetchFeed())).toBe("bad_redirect");
    expect(seen).toHaveLength(1);
  });

  it("checks the address again after a redirect", async () => {
    let lookups = 0;
    const rebinding: Network = {
      ...network,
      isAllowedAddress: (address) => address === "127.0.0.1",
      lookup: (_hostname, _options, callback) => {
        lookups += 1;
        callback(null, [{ address: lookups === 1 ? "127.0.0.1" : "10.0.0.1", family: 4 }]);
      },
    };
    handler = (_request, response) => {
      response.statusCode = 302;
      response.setHeader("location", "/drugi");
      response.end();
    };
    expect(await codeOf(fetchFeed({}, rebinding))).toBe("blocked_address");
    expect(seen).toHaveLength(1);
  });
});

describe("Retry-After", () => {
  const now = Date.parse("2026-12-28T08:00:00Z");
  it.each([
    ["60", 60_000],
    ["Mon, 28 Dec 2026 08:10:00 GMT", 600_000],
    ["999999999", 24 * 3_600_000],
    ["Mon, 28 Dec 2026 07:00:00 GMT", undefined],
    ["0", undefined],
    ["uskoro", undefined],
    [undefined, undefined],
  ])("reads %s", (value, expected) => {
    expect(parseRetryAfter(value, now)).toBe(expected);
  });
});

describe("robots.txt", () => {
  const allowed = (text: string, path = "/rss/all", agent = "FeedReader/1.0") =>
    evaluateRobots(text, agent, path).allowed;

  it("allows everything when nothing applies", () => {
    expect(allowed("")).toBe(true);
    expect(allowed("<!DOCTYPE html><html><body>404</body></html>")).toBe(true);
    expect(allowed("User-agent: *\nDisallow:")).toBe(true);
    expect(allowed("Disallow: /")).toBe(true);
    expect(allowed("User-agent: DrugiCitac\nDisallow: /")).toBe(true);
  });

  it("obeys the group for everyone and prefers the one that names the reader", () => {
    const text =
      "User-agent: *\nDisallow: /\n\nUser-agent: DrugiCitac\nUser-agent: FeedReader\nDisallow: /admin\n";
    expect(allowed(text)).toBe(true);
    expect(allowed(text, "/admin/x")).toBe(false);
    expect(allowed(text, "/rss/all", "Nepoznat/2")).toBe(false);
  });

  it("lets the longest match win, and allow on a tie", () => {
    expect(allowed("User-agent: *\nDisallow: /rss\nAllow: /rss/all")).toBe(true);
    expect(allowed("User-agent: *\nAllow: /rss\nDisallow: /rss/all")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /rss/all\nAllow: /rss/all")).toBe(true);
  });

  it("knows wildcards, the end sign, comments and other line endings", () => {
    expect(allowed("User-agent: *\r\nDisallow: /*/all$ # kanali\r\n")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /*/all$", "/rss/all/2")).toBe(true);
    expect(allowed("User-agent: *\nDisallow: /*.xml", "/feed.xml?x=1")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /rss$", "/rss")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /rss$")).toBe(true);
  });

  it("stays fast on patterns made of wildcards", () => {
    const pattern = `/${"*a".repeat(20_000)}b`;
    const started = performance.now();
    expect(allowed(`User-agent: *\nDisallow: ${pattern}`, `/${"a".repeat(20_000)}`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("finds the reader's name in its introduction", () => {
    expect(productToken("FeedReader/1.0")).toBe("feedreader");
    expect(productToken("Mozilla/5.0 (compatible; Citac/2.0; +https://x.example)")).toBe(
      "citac",
    );
    expect(productToken("  ")).toBe("");
  });

  it("reads the file from the feed's own host", async () => {
    handler = (request, response) => {
      expect(request.url).toBe("/robots.txt");
      response.end("User-agent: *\nDisallow: /rss\n");
    };
    const target = {
      url: "https://www.vesti.example/rss?x=1",
      domain: "vesti.example",
      userAgent: "FeedReader/1.0",
    };
    expect(await checkRobots(target, network)).toEqual({
      allowed: false,
      rule: "Disallow: /rss",
    });
  });

  it("treats a missing file as permission and a broken server as none", async () => {
    const target = {
      url: "https://www.vesti.example/rss",
      domain: "vesti.example",
      userAgent: "FeedReader/1.0",
    };
    for (const status of [400, 403, 404, 410]) {
      handler = (_request, response) => {
        response.statusCode = status;
        response.end();
      };
      expect(await checkRobots(target, network)).toEqual({ allowed: true, rule: null });
    }
    for (const status of [429, 500, 503]) {
      handler = (_request, response) => {
        response.statusCode = status;
        response.end();
      };
      expect(await codeOf(checkRobots(target, network))).toBe("robots_unreachable");
    }
    expect(await codeOf(checkRobots(target, { ...network, port: 1 }))).toBe("network");
  });
});
