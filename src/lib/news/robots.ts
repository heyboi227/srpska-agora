import { FeedError } from "./errors";
import { fetchFromPublisher, type Network } from "./fetch";

/**
 * robots.txt according to RFC 9309: the group that names our reader applies,
 * otherwise the group for everyone; the longest matching path wins, and on a
 * tie "allow" does. A site without the file allows everything.
 */

/** The RFC asks readers to accept at least 500 KiB. */
const MAX_ROBOTS_BYTES = 512 * 1024;

interface RobotsRule {
  allow: boolean;
  path: string;
}

interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

export interface RobotsVerdict {
  allowed: boolean;
  /** The line that decided, or null when no rule matched or the file does not exist. */
  rule: string | null;
}

function parseGroups(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | undefined;
  let collectingAgents = false;
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.split("#", 1)[0] ?? "";
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || !collectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
        collectingAgents = true;
      }
      current.agents.push(value.toLowerCase());
    } else if (key === "allow" || key === "disallow") {
      collectingAgents = false;
      // An empty "Disallow:" forbids nothing.
      if (current && value) current.rules.push({ allow: key === "allow", path: value });
    }
  }
  return groups;
}

/** Path patterns know "*" (anything) and a final "$" (end). No regular expression, so no backtracking. */
function pathMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const [first = "", ...rest] = parts;
  if (!path.startsWith(first)) return false;
  let position = first.length;
  for (const [index, part] of rest.entries()) {
    if (anchored && index === rest.length - 1) {
      return path.length - part.length >= position && path.endsWith(part);
    }
    const found = path.indexOf(part, position);
    if (found === -1) return false;
    position = found + part.length;
  }
  return !anchored || position === path.length;
}

/** The name robots.txt files know a reader by: "FeedReader/1.0" gives "feedreader". */
export function productToken(userAgent: string): string {
  const compatible = /\bcompatible;\s*([A-Za-z_-]+)/.exec(userAgent);
  const first = /^([A-Za-z_-]+)/.exec(userAgent);
  return (compatible?.[1] ?? first?.[1] ?? "").toLowerCase();
}

export function evaluateRobots(text: string, userAgent: string, path: string): RobotsVerdict {
  const groups = parseGroups(text);
  const token = productToken(userAgent);
  const named = groups.filter((group) => token !== "" && group.agents.includes(token));
  const applicable = named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"));
  let best: RobotsRule | undefined;
  for (const rule of applicable.flatMap((group) => group.rules)) {
    if (!pathMatches(rule.path, path)) continue;
    const longer = !best || rule.path.length > best.path.length;
    const tieBreak = best && rule.path.length === best.path.length && rule.allow;
    if (longer || tieBreak) best = rule;
  }
  if (!best) return { allowed: true, rule: null };
  return { allowed: best.allow, rule: `${best.allow ? "Allow" : "Disallow"}: ${best.path}` };
}

/** The site itself does not answer, so its feed would not either; robots.txt is not the news. */
const SITE_DOWN: ReadonlySet<string> = new Set([
  "timeout",
  "network",
  "dns",
  "tls",
  "blocked_address",
  "blocked_url",
]);

/**
 * Asks the publisher's robots.txt about one address. A missing file (a 4xx
 * answer) allows reading. When the server fails to produce the file the RFC
 * forbids assuming permission, so that throws `robots_unreachable`.
 */
export async function checkRobots(
  target: { url: string; domain: string; userAgent: string },
  network?: Network,
): Promise<RobotsVerdict> {
  const url = new URL(target.url);
  try {
    const response = await fetchFromPublisher(
      {
        url: new URL("/robots.txt", url).href,
        domain: target.domain,
        userAgent: target.userAgent,
        accept: "text/plain, */*;q=0.1",
        maxBytes: MAX_ROBOTS_BYTES,
      },
      network,
    );
    const text = response.body.toString("utf8");
    return evaluateRobots(text, target.userAgent, `${url.pathname}${url.search}`);
  } catch (error) {
    if (!(error instanceof FeedError) || SITE_DOWN.has(error.code)) throw error;
    const status = error.httpStatus ?? 0;
    const missing =
      (status >= 400 && status < 500 && status !== 429) ||
      error.code === "bad_redirect" ||
      error.code === "too_many_redirects";
    if (missing) return { allowed: true, rule: null };
    throw new FeedError("robots_unreachable", `robots.txt: ${error.code}, ${error.message}`, {
      httpStatus: error.httpStatus,
      retryAfterMs: error.retryAfterMs,
    });
  }
}
