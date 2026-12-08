import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test, vi } from "vitest";
import { HttpFetcher } from "./fetcher";
import type { AllowedUrl } from "./ssrf-guard";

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
