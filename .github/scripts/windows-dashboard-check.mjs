// Load the running dashboard in the Chromium that setup installed and fail on any page or console
// error. Used by the Windows install workflow after the background service starts.
// Usage: node .github/scripts/windows-dashboard-check.mjs [url]
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:48373/";
const errors = [];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console error: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.url().includes("/api/") && response.status() >= 500) {
      errors.push(`HTTP ${response.status()} from ${response.url()}`);
    }
  });

  await page.goto(url, { waitUntil: "networkidle" });
  // The app shell renders the primary navigation once React has mounted and the API answered.
  const nav = page.locator('nav[aria-label="Primary"]').first();
  await nav.waitFor({ state: "attached", timeout: 15_000 });
  const links = await nav.locator("a, button").count();
  console.log(`Loaded ${url} (${await page.title()}): primary navigation with ${links} items.`);
  if (links === 0) errors.push("primary navigation rendered no items");
} finally {
  await browser.close();
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("No page or console errors.");
