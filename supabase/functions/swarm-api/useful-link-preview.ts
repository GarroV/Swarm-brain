import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import ipaddr from "npm:ipaddr.js@2.5.0";
import { parseHTML } from "npm:linkedom@0.18.15";

const DEADLINE_MS = 6000;
const HTML_BYTES = 512 * 1024;
const IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function publicAddress(address: string): boolean {
  try {
    const ip = ipaddr.process(address);
    return ip.range() === "unicast";
  } catch {
    return false;
  }
}

export function previewTarget(raw: string): URL {
  const url = new URL(raw);
  if (
    !["https:", "http:"].includes(url.protocol) || url.username || url.password ||
    (url.port && url.port !== "443" && url.port !== "80") || !url.hostname.includes(".")
  ) throw new Error("Unsupported preview target");
  return url;
}

type Resource = { bytes: Uint8Array; type: string; location?: string; status: number };

/** A validated DNS result is pinned to the connection; TLS still validates the original hostname. */
async function readResource(url: URL, maxBytes: number, signal: AbortSignal): Promise<Resource> {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const addresses = await Promise.race([lookup(url.hostname, { all: true }), aborted])
    .finally(() => signal.removeEventListener("abort", onAbort));
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
    throw new Error("Non-public target");
  }
  const pinned = addresses[0];
  return await new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, {
      agent: false,
      family: pinned.family,
      signal,
      headers: { "User-Agent": "Swarm-LinkPreview/1.0", Accept: "text/html,image/png,image/jpeg,image/webp,image/gif" },
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
    }, (res) => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      const type = (res.headers["content-type"] ?? "").split(";")[0].toLowerCase();
      const status = res.statusCode ?? 502;
      const location = res.headers.location;
      if (status >= 300 && status < 400) {
        res.destroy();
        resolve({ bytes: new Uint8Array(), type, status, location });
        return;
      }
      res.on("data", (chunk: Uint8Array) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy(new Error("Preview too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        resolve({ bytes, type, status });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function resource(raw: string, max: number): Promise<Resource & { url: URL }> {
  const signal = AbortSignal.timeout(DEADLINE_MS);
  let url = previewTarget(raw);
  for (let hop = 0; hop < 4; hop++) {
    const res = await readResource(url, max, signal);
    if (res.status >= 300 && res.status < 400 && res.location) {
      url = previewTarget(new URL(res.location, url).toString());
      continue;
    }
    if (res.status !== 200) throw new Error("Preview unavailable");
    return { ...res, url };
  }
  throw new Error("Too many redirects");
}

export function imageFromHtml(html: string, base: string): string | null {
  const { document } = parseHTML(html) as unknown as {
    document: { querySelector: (selector: string) => { getAttribute: (name: string) => string | null } | null };
  };
  const raw = document.querySelector('meta[property="og:image"]')?.getAttribute("content") ??
    document.querySelector('meta[name="twitter:image"]')?.getAttribute("content");
  if (!raw) return null;
  try {
    return previewTarget(new URL(raw, base).toString()).toString();
  } catch {
    return null;
  }
}

/** Preview failure never prevents saving a resource behind authentication or without Open Graph. */
export async function usefulLinkPreview(raw: string): Promise<string | null> {
  try {
    const page = await resource(raw, HTML_BYTES);
    if (page.type !== "text/html") return null;
    return imageFromHtml(new TextDecoder().decode(page.bytes), page.url.toString());
  } catch {
    return null;
  }
}

export async function usefulLinkImage(raw: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  try {
    const image = await resource(raw, IMAGE_BYTES);
    if (!IMAGE_TYPES.has(image.type)) return null;
    return image;
  } catch {
    return null;
  }
}
