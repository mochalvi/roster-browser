// Takes docs/screenshot.png for the README: the accounts page at Full HD
// (1920x1080), with a mocked backend and demo accounts only.
//
//   pnpm dev                              in another terminal
//   node scripts/readme-screenshot.mjs    [--out=FILE] [--theme=dark]
//
// Uses Google Chrome, or the browser in BROWSER_PATH.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const flag = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ??
  fallback;
const out = path.resolve(
  flag("out", path.join(HERE, "../docs/screenshot.png")),
);
const theme = flag("theme", "light");

/** Runs in the page: every name and address here is invented. */
function demo() {
  const now = Math.floor(Date.now() / 1000);
  const HOUR = 3600;
  const DAY = 24 * HOUR;
  const profiles = ["Slot 1", "Slot 2", "Slot 3"].map((name, i) => ({
    id: `slot-${i + 1}`,
    name,
    browser: "wayfern",
    version: "146.0.7680.31",
    release_type: "stable",
    created_at: now - 30 * DAY,
    tags: [],
    wayfern_config: { os: "windows" },
  }));
  const rows = [
    // name, email, slot, plan, status, antigravity, agy session
    ["Aurora Labs", "aurora.labs", 1, "Ultra", "Active", "Normal", "Ok"],
    ["Jordan Mills", "jordan.mills", 1, "Pro", "Active", "Normal", "Verify"],
    ["Northwind Media", "northwind.media", 1, "Pro", "Active", "Banned", null],
    ["PT Sinar Demo", "sinar.demo", 1, "Free", "LoggedOut", "Normal", "Login"],
    ["Casey Tan", "casey.tan", 2, "Pro", "Active", "AppealSent", null],
    ["Jordan Mills", "jordan.mills", 2, "Pro", "Active", "Normal", "Verify"],
    [
      "Bright Studio",
      "bright.studio",
      2,
      "Plus",
      "Active",
      "Normal",
      "Limited",
    ],
    ["Dewi Pratama", "dewi.pratama", 3, "Ultra", "Active", "AppealStale", null],
    ["Riverside Cafe", "riverside.cafe", 3, "Free", "Active", "Normal", null],
  ];
  const slots = {};
  const accounts = rows.map(
    ([name, email, slot, plan, status, antigravity], i) => {
      slots[slot] = (slots[slot] ?? -1) + 1;
      return {
        id: `demo-${i}`,
        email: `${email}@example.com`,
        display_name: name,
        avatar_url: null,
        profile_id: `slot-${slot}`,
        authuser_index: slots[slot],
        status,
        last_refresh: now - 120 * (i + 1),
        tags: [],
        note: null,
        plan,
        plan_checked_at: now - 120 * (i + 1),
        antigravity,
        antigravity_since: antigravity === "Normal" ? null : now - 5 * DAY,
        antigravity_checked_at: now - 2 * HOUR,
        appeal_sent_at: antigravity.startsWith("Appeal")
          ? now - (antigravity === "AppealStale" ? 9 : 2) * DAY
          : null,
      };
    },
  );
  const sessions = new Map(
    rows
      .filter((row) => row[6])
      .map((row) => [
        row[1],
        {
          email: `${row[1]}@example.com`,
          state: row[6],
          checked_at: now - 2 * HOUR,
        },
      ]),
  );
  Object.assign(window.__HANDLERS__, {
    list_browser_profiles: () => profiles,
    list_google_accounts: () => accounts,
    list_agy_sessions: () => [...sessions.values()],
    get_agy_client_status: { bundled: true, custom: false },
  });
  window.__TAURI_OS_PLUGIN_INTERNALS__ = {
    ...window.__TAURI_OS_PLUGIN_INTERNALS__,
    platform: "windows",
    os_type: "windows",
    family: "windows",
    arch: "x86_64",
  };
  // The dev server's own badge is not part of the app.
  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "nextjs-portal{display:none!important}";
    document.head.append(style);
  });
}

const executablePath = process.env.BROWSER_PATH;
const browser = await chromium.launch(
  executablePath ? { executablePath } : { channel: "chrome" },
);
try {
  const context = await browser.newContext({
    // 1920x1080 pixels, with text large enough to read in the README.
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 4 / 3,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  await context.addInitScript({
    content: `window.__CLIP_DEMO__ = ${JSON.stringify({ theme })};`,
  });
  for (const file of ["demo-data.js", "page-init.js"]) {
    await context.addInitScript({ path: path.join(HERE, "clips", file) });
  }
  await context.addInitScript(demo);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("page error:", error.message));
  await page.goto("http://localhost:12341/", { timeout: 240000 });
  const row = page.getByText("aurora.labs@example.com").first();
  if (!(await row.isVisible().catch(() => false))) {
    const rail = page.locator('[data-coach="rail-googleAccounts"]');
    await rail
      .or(page.getByRole("button", { name: "Accounts" }))
      .first()
      .click({
        timeout: 60000,
      });
  }
  await row.waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out });
  console.log(`Saved ${out}`);
} finally {
  await browser.close();
}
