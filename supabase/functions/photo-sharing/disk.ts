import { readLimitedBody } from "../_shared/request-body.ts";

const diskKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(?:[A-Za-z0-9][A-Za-z0-9._-]{0,249}|thumbnail\/preview\.webp)$/;
const diskProbeKey = /^probe\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const diskLimit = 8 * 1024 * 1024;
const capacityMaxAge = 600000;

type DiskConfig = {
  url?: string;
  token?: string;
  label?: string;
  host?: string;
  folder?: string;
  fetcher?: typeof fetch;
  clock?: () => number;
};

export async function readPhotoDiskCapacity(response: Response, now: number): Promise<number | null> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const capacity: { measuredAt?: unknown; availableBytes?: unknown } = JSON.parse(await readLimitedBody(response, 2048));
  const measured = typeof capacity?.measuredAt === "string" ? Date.parse(capacity.measuredAt) : NaN;
  if (typeof capacity?.availableBytes !== "number" || !Number.isSafeInteger(capacity.availableBytes) || capacity.availableBytes < 0 ||
      !Number.isFinite(measured) || measured > now + 60000 || now - measured > capacityMaxAge) return null;
  return capacity.availableBytes;
}

function diskDisplay(value: string | undefined, maxLength: number) {
  return typeof value === "string" && value.trim() && value.length <= maxLength &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value) ? value.trim() : null;
}

function privateDiskHost(host: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!match) return false;
  const [first, second] = match.slice(1).map(Number);
  return first === 10 || (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 100 && second >= 64 && second <= 127) ||
    host === "127.0.0.1";
}

// The private endpoint terminates on the existing web server, outside its public webroot.
// Hosted functions can leave it unconfigured, and never receive a disk capability.
export function createPhotoDisk({ url, token, label, host, folder, fetcher = fetch, clock = Date.now }: DiskConfig) {
  if (typeof url !== "string" || typeof token !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) return null;
  let base: URL;
  try { base = new URL(url); } catch (_) { return null; }
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/rsvp-photo-disk/" ||
      !(base.protocol === "https:" || (base.protocol === "http:" && privateDiskHost(base.hostname))))
    return null;
  const description = diskDisplay(label, 100) || "Private server folder";
  const fileHost = diskDisplay(host, 100);
  const fileFolder = diskDisplay(folder, 300);
  const headers = { Authorization: "Basic " + btoa("rsvp-photo:" + token), "Accept-Encoding": "identity" };
  let availability: Promise<boolean> | undefined, expires = 0, checkedAt: string | null = null;

  function request(method: string, key: string, body?: BodyInit, timeout = 45000) {
    return fetcher(new URL(key, base), {
      method, headers, body, redirect: "error", signal: AbortSignal.timeout(timeout),
    });
  }

  function checkKey(key: string) {
    if (typeof key !== "string" || !(diskKey.test(key) || diskProbeKey.test(key))) throw new Error("Invalid photo disk object");
  }

  async function checked(method: string, key: string, body?: BodyInit, timeout?: number) {
    const response = await request(method, key, body, timeout);
    await response.body?.cancel().catch(() => {});
    if (!response.ok && (method !== "DELETE" || response.status !== 404)) throw new Error("Photo disk unavailable");
  }

  async function probe() {
    const key = "probe/" + crypto.randomUUID();
    const marker = "RSVP";
    try {
      await checked("PUT", key, new TextEncoder().encode(marker), 5000);
      const response = await request("GET", key, undefined, 5000);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Photo disk read check failed");
      }
      if (await readLimitedBody(response, marker.length) !== marker) throw new Error("Photo disk read check failed");
    } finally {
      await checked("DELETE", key, undefined, 5000);
    }
    return true;
  }

  function available(force = false) {
    if (!availability || (expires !== Infinity && (force || clock() >= expires))) {
      expires = Infinity;
      availability = probe().catch(() => false).then(ready => {
        checkedAt = new Date(clock()).toISOString();
        expires = clock() + (ready ? 60000 : 5000);
        return ready;
      });
    }
    return availability;
  }

  async function capacity() {
    try {
      return await readPhotoDiskCapacity(await request("GET", "capacity.json", undefined, 5000), clock());
    } catch (_) { return null; }
  }

  return {
    label: description,
    available,
    async status(check = false) {
      const [writable, availableBytes] = await Promise.all([available(check), capacity()]);
      return { configured: true, writable, label: description, host: fileHost, folder: fileFolder, availableBytes, checkedAt };
    },
    async read(key: string, size: number) {
      checkKey(key);
      if (!Number.isSafeInteger(size) || size < 1 || size > diskLimit) throw new Error("Invalid photo disk size");
      const response = await request("GET", key);
      if (response.ok && response.body && Number(response.headers.get("content-length")) === size)
        return response.body;
      await response.body?.cancel().catch(() => {});
      throw new Error("Photo disk object unavailable");
    },
    async write(key: string, bytes: Uint8Array<ArrayBuffer>) {
      checkKey(key);
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > diskLimit)
        throw new Error("Invalid photo disk object");
      await checked("PUT", key, bytes);
    },
    async remove(key: string) {
      checkKey(key);
      await checked("DELETE", key);
    },
  };
}
