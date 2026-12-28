import { BlockList, isIPv4, isIPv6 } from "node:net";

/**
 * Decides whether a resolved address belongs to the public internet. The feed
 * reader connects only to such addresses, so a publisher's domain that points
 * (by mistake or on purpose) at this machine, the local network or a cloud
 * metadata service is refused before a connection is opened.
 *
 * Ranges follow the IANA special-purpose address registries for IPv4 and IPv6.
 */

const V4_NOT_PUBLIC: readonly [network: string, prefix: number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared address space (carrier NAT)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // former 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, including broadcast
];

/** Parts of the global unicast block 2000::/3 that are not ordinary public addresses. */
const V6_NOT_PUBLIC: readonly [network: string, prefix: number][] = [
  ["2001::", 23], // IETF protocol assignments, including Teredo tunnels
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 tunnels, which embed an IPv4 address
  ["3fff::", 20], // documentation
];

const notPublicV4 = new BlockList();
for (const [network, prefix] of V4_NOT_PUBLIC) notPublicV4.addSubnet(network, prefix, "ipv4");

const globalUnicastV6 = new BlockList();
globalUnicastV6.addSubnet("2000::", 3, "ipv6");
const notPublicV6 = new BlockList();
for (const [network, prefix] of V6_NOT_PUBLIC) notPublicV6.addSubnet(network, prefix, "ipv6");

/** The 16 bytes of an IPv6 address, or null when it cannot be read. */
function ipv6Bytes(address: string): number[] | null {
  let text = address;
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!isIPv4(tail)) return null;
    const [a = 0, b = 0, c = 0, d = 0] = tail.split(".").map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (half: string | undefined) =>
    half ? half.split(":").map((group) => Number.parseInt(group, 16)) : [];
  const head = parse(halves[0]);
  const rest = parse(halves[1]);
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...head, ...new Array<number>(Math.max(0, missing)).fill(0), ...rest];
  if (groups.length !== 8 || groups.some((g) => !(g >= 0 && g <= 0xffff))) return null;
  return groups.flatMap((group) => [group >> 8, group & 0xff]);
}

const startsWith = (bytes: number[], prefix: number[]) =>
  prefix.every((byte, index) => bytes[index] === byte);

/** ::ffff:a.b.c.d, an IPv4 address in IPv6 notation. */
const MAPPED_V4 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff];
/** 64:ff9b::a.b.c.d, an IPv4 address behind a NAT64 gateway. */
const NAT64 = [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0];

export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !notPublicV4.check(address, "ipv4");
  // A zone index ("fe80::1%eth0") only exists on link-local addresses.
  if (address.includes("%") || !isIPv6(address)) return false;
  const bytes = ipv6Bytes(address);
  if (!bytes) return false;
  if (startsWith(bytes, MAPPED_V4) || startsWith(bytes, NAT64)) {
    return isPublicAddress(bytes.slice(12).join("."));
  }
  return globalUnicastV6.check(address, "ipv6") && !notPublicV6.check(address, "ipv6");
}
