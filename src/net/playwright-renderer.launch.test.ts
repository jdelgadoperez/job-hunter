import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlaywrightRenderer } from "./playwright-renderer";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("playwright", () => ({ chromium: { launch } }));

// An IP literal, so the SSRF guard needs no DNS lookup.
const URL_A = "http://93.184.215.14/careers";
const LAUNCH_TIMEOUT = "browserType.launch: Timeout 30000ms exceeded.";

function fakeBrowser() {
  return {
    newPage: async () => ({
      route: async () => {},
      goto: async () => null,
      waitForLoadState: async () => {},
      content: async () => "<html>jobs</html>",
      unrouteAll: async () => {},
      close: async () => {},
    }),
    close: vi.fn(async () => {}),
  };
}

const timeOut = async () => {
  throw new Error(LAUNCH_TIMEOUT);
};

beforeEach(() => {
  launch.mockReset();
});

describe("PlaywrightRenderer browser launch", () => {
  it("shares one launch between concurrent renders, and reuses the browser", async () => {
    launch.mockResolvedValue(fakeBrowser());
    const renderer = new PlaywrightRenderer();
    await Promise.all([renderer.render(URL_A), renderer.render(URL_A)]);
    await renderer.render(URL_A);
    expect(launch).toHaveBeenCalledOnce();
  });

  it("launches again on the next render after a launch timed out", async () => {
    launch.mockImplementationOnce(timeOut).mockResolvedValue(fakeBrowser());
    const renderer = new PlaywrightRenderer();
    await expect(renderer.render(URL_A)).rejects.toThrow(LAUNCH_TIMEOUT);
    await expect(renderer.render(URL_A)).resolves.toBe("<html>jobs</html>");
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("fails every render waiting on a launch that timed out, and launches only once for them", async () => {
    launch.mockImplementation(timeOut);
    const renderer = new PlaywrightRenderer();
    const results = await Promise.allSettled([renderer.render(URL_A), renderer.render(URL_A)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(launch).toHaveBeenCalledOnce();
  });

  it("disposes quietly after a failed launch", async () => {
    launch.mockImplementation(timeOut);
    const renderer = new PlaywrightRenderer();
    await expect(renderer.render(URL_A)).rejects.toThrow(LAUNCH_TIMEOUT);
    await expect(renderer.dispose()).resolves.toBeUndefined();
  });

  it("disposes quietly while a launch that will fail is still pending", async () => {
    let failLaunch: (error: Error) => void = () => {};
    launch.mockImplementation(
      () =>
        new Promise((_, reject) => {
          failLaunch = reject;
        }),
    );
    const renderer = new PlaywrightRenderer();
    const render = expect(renderer.render(URL_A)).rejects.toThrow(LAUNCH_TIMEOUT);
    await vi.waitFor(() => expect(launch).toHaveBeenCalled());
    const disposed = expect(renderer.dispose()).resolves.toBeUndefined();
    failLaunch(new Error(LAUNCH_TIMEOUT));
    await Promise.all([render, disposed]);
  });

  it("closes the browser it launched", async () => {
    const browser = fakeBrowser();
    launch.mockResolvedValue(browser);
    const renderer = new PlaywrightRenderer();
    await renderer.render(URL_A);
    await renderer.dispose();
    expect(browser.close).toHaveBeenCalledOnce();
  });
});
