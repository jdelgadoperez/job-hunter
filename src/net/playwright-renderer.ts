import type { PageRenderer } from "@app/discovery/connectors/browser";
import { assertAllowedUrl, BlockedUrlError } from "@app/net/ssrf-guard";
import { withTimeout } from "@app/net/with-timeout";

type Browser = Awaited<ReturnType<typeof import("playwright").chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
type Route = Parameters<Parameters<Page["route"]>[1]>[0];
type RouteResponse = Awaited<ReturnType<Route["fetch"]>>;

/** Redirect hops we'll follow per navigation before refusing — matches HttpFetcher's cap. */
const MAX_REDIRECTS = 5;

/** Best-effort extra wait after `load` for a page to go network-idle, giving an SPA time to finish
 *  its post-load data fetch and inject JSON-LD before we read page.content(). Short and independent
 *  of `timeoutMs` — see the comment on `load()` for why we don't make the whole render wait on this. */
const SETTLE_IDLE_MS = 3_000;

/**
 * Decide how to handle an intercepted browser request. Main-frame navigations (the initial load,
 * HTTP redirects, and client-side document navigation) are re-validated against the SSRF guard, so a
 * public careers page can't redirect or navigate the browser onto an internal address (127.0.0.1,
 * 169.254.169.254 metadata, LAN). Sub-resource requests (scripts, images, XHR) are let through
 * unchecked — they can't turn the returned page.content() into internal-resource HTML the way a
 * navigation can, and validating each would add a DNS lookup per asset.
 *
 * Extracted as a pure function so the decision is unit-testable without launching a real browser.
 */
export async function screenNavigation(
  url: string,
  isNavigation: boolean,
  assertAllowed: (u: string) => Promise<unknown> = assertAllowedUrl,
): Promise<"continue" | "abort"> {
  if (!isNavigation) return "continue";
  try {
    await assertAllowed(url);
    return "continue";
  } catch (error) {
    if (error instanceof BlockedUrlError) return "abort";
    throw error;
  }
}

/** What `routeNavigation` needs from a fetched response — status + headers to walk redirects. */
export interface InterceptedResponse {
  status(): number;
  headers(): { [key: string]: string };
}

/**
 * The structural slice of a Playwright `Route` that `routeNavigation` uses. Playwright's real
 * `Route` satisfies it directly; unit tests exercise the handler with a fake, no browser required.
 */
export interface InterceptedRoute<R extends InterceptedResponse = InterceptedResponse> {
  request(): { url(): string; isNavigationRequest(): boolean };
  continue(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
  fetch(options: { url: string; maxRedirects: number }): Promise<R>;
  fulfill(options: { response: R }): Promise<void>;
}

/**
 * Intercept one browser request. Sub-resources pass through; navigations follow their redirect
 * chain under the SSRF guard, aborting if any hop targets an internal address.
 *
 * This handler runs on a promise detached from `load()`'s try/catch and from `withTimeout`'s race,
 * so a rejection here surfaces as an unhandled rejection and kills the whole scan process — which
 * is how a single `route.fetch()` "socket hang up" on an ad-tracker iframe once took down a
 * 1100-company crawl at company 808. It must therefore never reject: any failure fails just this
 * one request (best-effort abort — the page may already be closing) and the render carries on
 * without it, degrading to a per-company warning at worst.
 */
export async function routeNavigation<R extends InterceptedResponse>(
  route: InterceptedRoute<R>,
  screen: typeof screenNavigation = screenNavigation,
): Promise<void> {
  try {
    const request = route.request();
    if (!request.isNavigationRequest()) {
      await route.continue();
      return;
    }
    let current = request.url();
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if ((await screen(current, true)) === "abort") {
        await route.abort("blockedbyclient");
        return;
      }
      const response = await route.fetch({ url: current, maxRedirects: 0 });
      const status = response.status();
      const location = response.headers().location;
      if (status >= 300 && status < 400 && location) {
        current = new URL(location, current).href;
        continue;
      }
      await route.fulfill({ response });
      return;
    }
    // Exhausted the redirect budget without reaching a terminal response — refuse rather than loop.
    await route.abort("blockedbyclient");
  } catch {
    await route.abort("failed").catch(() => {});
  }
}

/**
 * Production `PageRenderer` backed by Playwright/Chromium. This is an integration-bound edge
 * (a real browser + live network), so rendering is exercised only by the opt-in smoke scripts; the
 * launch and dispose handling is unit-tested against a fake Playwright.
 * Requires `npx playwright install chromium chromium-headless-shell`.
 *
 * One Chromium process is launched lazily on the first render and reused for every subsequent
 * render in the scan (a fresh `page` per call keeps requests isolated). `dispose()` closes it once
 * at the end of discovery, amortizing the ~300ms–1s launch cost across the whole run instead of
 * paying it per company. If Chromium dies partway through, the next render launches a new one.
 */
export class PlaywrightRenderer implements PageRenderer {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;

  constructor(private readonly timeoutMs = 30_000) {}

  async render(url: string): Promise<string> {
    // Refuse internal targets before spinning up a browser. Redirects and client-side navigation
    // encountered mid-render are re-checked by the route handler in load(), so a public page can't
    // bounce us onto an internal address after this initial check.
    await assertAllowedUrl(url);
    const browser = await this.getBrowser();
    const work = this.load(browser, url);
    work.catch(() => {});
    return await withTimeout(work, this.timeoutMs, `Render ${url}`);
  }

  /** Close the shared browser. Safe to call when none was ever launched, or when the launch
   *  failed (the render that needed it already reported that). Called once after a scan. */
  async dispose(): Promise<void> {
    const browser = this.browser ?? (await this.launching?.catch(() => null));
    this.browser = null;
    this.launching = null;
    if (browser) await browser.close();
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (this.browser) {
      // Chromium crashed or was killed since the last render: forget it so this render launches a
      // new one, instead of every later render in the scan failing on the dead browser.
      this.browser = null;
      this.launching = null;
    }
    // Coalesce concurrent calls onto a single launch.
    this.launching ??= this.launch();
    return await this.launching;
  }

  private async launch(): Promise<Browser> {
    try {
      const { chromium } = await import("playwright");
      // Set here, once per launch, so a render resuming late can't put a dead browser back.
      this.browser = await chromium.launch({ timeout: this.timeoutMs });
      return this.browser;
    } catch (error) {
      // Forget the failed launch so the next render tries again: Chromium can be slow to start on a
      // machine that is waking up or busy, and that mustn't fail the rest of the scan's renders.
      this.launching = null;
      throw error;
    }
  }

  private async load(browser: Browser, url: string): Promise<string> {
    const page = await browser.newPage();
    try {
      // Re-check every navigation the browser attempts against the SSRF guard. Chromium follows HTTP
      // redirects internally and does NOT re-fire this handler for the redirect target (neither
      // `route.continue()` nor `route.fulfill()` of a 3xx re-enters interception), so we must follow
      // the whole chain ourselves: fetch each hop with `maxRedirects: 0`, validate the `Location`
      // before following it, and only fulfill the terminal (non-redirect) response. Client-side
      // navigation (JS `location=`, meta refresh) re-enters as a fresh navigation request and is
      // validated the same way. This closes the gap where render()'s initial guard only saw the
      // first URL and a public careers page could bounce us onto an internal address (127.0.0.1,
      // 169.254.169.254 metadata, LAN).
      await page.route("**/*", (route: Route) => routeNavigation<RouteResponse>(route));
      // Waiting on `networkidle` for the main goto (500ms of zero in-flight requests) sounds like the
      // right signal for "the SPA finished rendering," but pages with a persistent chat widget,
      // analytics beacon, or ad tracker (in practice, a meaningful share of real careers pages) never
      // go fully idle — they burn the entire `timeoutMs` budget even though their job content rendered
      // in the first second or two. Playwright's own docs mark `networkidle` DISCOURAGED for exactly
      // this reason. `load` is a bounded, reliable signal instead: after it fires, make a best-effort,
      // short, independent attempt at network-idle (catching its own timeout) so an SPA that finishes
      // its post-load data fetch quickly still gets read at the more complete "truly idle" point, while
      // a chatty-but-loaded page just proceeds after the short grace window instead of hanging.
      await page.goto(url, { waitUntil: "load", timeout: this.timeoutMs });
      await page.waitForLoadState("networkidle", { timeout: SETTLE_IDLE_MS }).catch(() => {});
      return await page.content();
    } finally {
      // A route handler still awaiting route.fetch() for another in-flight request when the page
      // closes throws TargetClosedError on its own detached promise — outside this try/catch and
      // outside withTimeout's race — which Node surfaces as an unhandled rejection and crashes the
      // whole scan process. unrouteAll's 'ignoreErrors' discards exactly those in-flight failures.
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.close();
    }
  }
}
