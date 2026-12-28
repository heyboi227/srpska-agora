import { isIP } from "node:net";

/**
 * Links and hosts. Everything the reader fetches, and every link it stores and
 * later shows, must stay on the publisher's own domain.
 */

const MAX_URL_CHARS = 1000;

/** Query parameters that only say where a click came from. */
const TRACKING_PARAMS =
  /^(utm_[a-z_]+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|ref_src)$/i;

/** "https://www.stat.gov.rs/" gives "stat.gov.rs": the publisher's site without "www.". */
export function publisherDomain(websiteUrl: string): string {
  return new URL(websiteUrl).hostname.toLowerCase().replace(/^www\./, "");
}

export function isOnDomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return false;
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * The one address an article is stored under: https, the publisher's usual
 * host name, no fragment and no tracking parameters. Returns null for anything
 * that is not an ordinary link to the publisher's own site.
 */
export function canonicalArticleUrl(raw: string, websiteUrl: string): string | null {
  const text = raw.trim();
  if (text.length === 0 || text.length > MAX_URL_CHARS) return null;
  const website = new URL(websiteUrl);
  let url: URL;
  try {
    url = new URL(text, website);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  const domain = publisherDomain(websiteUrl);
  if (!isOnDomain(url.hostname, domain)) return null;

  url.protocol = "https:";
  if (url.hostname.replace(/^www\./, "") === domain) url.hostname = website.hostname;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  if ([...url.searchParams.keys()].length === 0) url.search = "";
  // The bare home page is not an article.
  if (url.pathname === "/" && url.search === "") return null;
  const result = url.toString();
  return result.length > MAX_URL_CHARS ? null : result;
}
