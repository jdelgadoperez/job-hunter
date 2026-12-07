import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, test, vi } from "vitest";
import { FakeFetcher, type FetchImpl, HttpFetcher } from "./fetcher";
import type { AllowedUrl } from "./ssrf-guard";

describe("FakeFetcher", () => {
  it("returns the canned response for a known url", async () => {
    const fetcher = new FakeFetcher({
      "https://example.com/a": {
        statusCode: 200,
        finalUrl: "https://example.com/a",
        bodyText: "ok",
      },
    });
    const res = await fetcher.fetch("https://example.com/a");
    expect(res.statusCode).toBe(200);
    expect(res.bodyText).toBe("ok");
  });

  it("returns a 404 for an unknown url", async () => {
    const fetcher = new FakeFetcher({});
    const res = await fetcher.fetch("https://example.com/missing");
    expect(res.statusCode).toBe(404);
  });
});

function response(status: number, body: string, location?: string): Response {
  const headers = new Headers();
  if (location) headers.set("location", location);
  return { status, headers, text: async () => body } as unknown as Response;
}

/** An `assertAllowed` stub that approves the URL and reports no addresses (IP-literal case: nothing
 *  to pin). Redirect-loop tests only care about the guard being called, not the pinning. */
function allow(url: string): AllowedUrl {
  return { hostname: new URL(url).hostname, addresses: [] };
}

describe("HttpFetcher redirect loop", () => {
  test("re-checks SSRF on every redirect hop", async () => {
    const assertAllowed = vi.fn(async (url: string) => allow(url));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(302, "", "https://internal.example/next"))
      .mockResolvedValueOnce(response(200, "ok"));
    const f = new HttpFetcher(1000, {
      fetchImpl: fetchImpl as unknown as FetchImpl,
      assertAllowed,
    });
    const res = await f.fetch("https://public.example/start");
    expect(res.statusCode).toBe(200);
    // guard ran for BOTH the initial URL and the redirect target
    expect(assertAllowed).toHaveBeenCalledTimes(2);
    expect(assertAllowed).toHaveBeenNthCalledWith(2, "https://internal.example/next");
  });

  test("a redirect to a blocked host is rejected by the per-hop guard", async () => {
    const assertAllowed = vi
      .fn<(url: string) => Promise<AllowedUrl>>()
      .mockResolvedValueOnce(allow("https://public.example/start")) // initial URL allowed
      .mockRejectedValueOnce(new Error("blocked: internal address")); // redirect target blocked
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(302, "", "http://169.254.169.254/"));
    const f = new HttpFetcher(1000, {
      fetchImpl: fetchImpl as unknown as FetchImpl,
      assertAllowed,
    });
    await expect(f.fetch("https://public.example/start")).rejects.toThrow(/blocked/);
  });

  test("pins the connection to the validated address via a dispatcher", async () => {
    const assertAllowed = vi.fn(
      async (url: string): Promise<AllowedUrl> => ({
        hostname: new URL(url).hostname,
        addresses: [{ address: "93.184.216.34", family: 4 }],
      }),
    );
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(200, "ok"));
    const f = new HttpFetcher(1000, {
      fetchImpl: fetchImpl as unknown as FetchImpl,
      assertAllowed,
    });
    await f.fetch("https://public.example/");
    // The request carried a dispatcher pinned to the validated address (closes the DNS-rebinding
    // TOCTOU). Without pinning, the underlying fetch would re-resolve DNS independently.
    const passedInit = fetchImpl.mock.calls[0]?.[1] as { dispatcher?: unknown };
    expect(passedInit.dispatcher).toBeDefined();
  });

  test("does not pin (no dispatcher) when the host is an IP literal", async () => {
    const assertAllowed = vi.fn(async (url: string) => allow(url));
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(200, "ok"));
    const f = new HttpFetcher(1000, {
      fetchImpl: fetchImpl as unknown as FetchImpl,
      assertAllowed,
    });
    await f.fetch("https://93.184.216.34/");
    const passedInit = fetchImpl.mock.calls[0]?.[1] as { dispatcher?: unknown };
    expect(passedInit.dispatcher).toBeUndefined();
  });

  test("does not follow redirects for non-GET methods", async () => {
    const assertAllowed = vi.fn(async (url: string) => allow(url));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(302, "", "https://elsewhere.example/"));
    const f = new HttpFetcher(1000, {
      fetchImpl: fetchImpl as unknown as FetchImpl,
      assertAllowed,
    });
    const res = await f.fetch("https://public.example/", { method: "POST", body: "x" });
    expect(res.statusCode).toBe(302); // returned as-is, not followed
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("throws after exceeding MAX_REDIRECTS", async () => {
    const assertAllowed = vi.fn(async (url: string) => allow(url));
    const fetchImpl = vi.fn(async () => response(302, "", "https://public.example/loop"));
    const f = new HttpFetcher(1000, {
      fetchImpl: fetchImpl as unknown as FetchImpl,
      assertAllowed,
    });
    await expect(f.fetch("https://public.example/loop")).rejects.toThrow(/too many redirects/);
  });
});

describe("HttpFetcher pinned DNS (real undici, loopback server)", () => {
  /** Serve one loopback HTTP endpoint that echoes the Host header it received. */
  async function withLoopbackServer(run: (port: number) => Promise<void>): Promise<void> {
    const server = createServer((req, res) => res.end(`host=${req.headers.host}`));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await run((server.address() as AddressInfo).port);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /** Approve any URL and pin it to loopback. `pinned.invalid` never resolves in real DNS, so a
   *  response proves the connection went to the pinned address, not a fresh lookup. */
  const pinToLoopback = async (url: string): Promise<AllowedUrl> => ({
    hostname: new URL(url).hostname,
    addresses: [{ address: "127.0.0.1", family: 4 }],
  });

  test("a clock tick between storing and picking the pinned record does not fail the lookup (#224)", async () => {
    // undici stores the pinned records and picks one within the same lookup. Advance the clock on
    // every read so a millisecond always passes in between: with a zero TTL the record counted as
    // expired and the request failed with "No DNS entries found", at random in live scans.
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => {
      now += 1;
      return now;
    });
    try {
      await withLoopbackServer(async (port) => {
        const f = new HttpFetcher(5000, { assertAllowed: pinToLoopback });
        const res = await f.fetch(`http://pinned.invalid:${port}/jobs`);
        expect(res.statusCode).toBe(200);
        // The connection went to the pinned address while keeping the original Host header.
        expect(res.bodyText).toBe(`host=pinned.invalid:${port}`);
      });
    } finally {
      clock.mockRestore();
    }
  });
});
