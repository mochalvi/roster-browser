import assert from "node:assert/strict";
import test from "node:test";
import {
  APPEALABLE,
  accountsToCheck,
  canAppeal,
  NO_FILTERS,
  needsAttention,
  planIsStale,
  planOptions,
  searchTerms,
  visibleAccounts,
} from "./account-view.ts";

const acct = (email, profile_id, authuser_index, extra = {}) => ({
  id: email,
  email,
  display_name: null,
  avatar_url: null,
  profile_id,
  authuser_index,
  status: "Active",
  last_refresh: null,
  tags: [],
  note: null,
  plan: "Pro",
  plan_checked_at: null,
  antigravity: "Normal",
  antigravity_since: null,
  antigravity_checked_at: null,
  appeal_sent_at: null,
  ...extra,
});

const names = { p2: "Profile 2", p10: "Profile 10", pa: "Aspri" };
const list = [
  acct("zed@gmail.com", "p10", 0),
  acct("bob@gmail.com", "p2", 1, { plan: "Free", status: "LoggedOut" }),
  acct("amy@gmail.com", "p2", 0, { antigravity: "Banned", plan: "Ultra" }),
  acct("cat@gmail.com", "pa", 0, { plan: null, status: "Unknown" }),
];
const emails = (rows) => rows.map((a) => a.email);

test("default order is profile ascending, numerically, then position", () => {
  assert.deepEqual(
    emails(visibleAccounts(list, names, "", NO_FILTERS, "profile")),
    [
      "cat@gmail.com", // Aspri
      "amy@gmail.com", // Profile 2, #0
      "bob@gmail.com", // Profile 2, #1
      "zed@gmail.com", // Profile 10 sorts after Profile 2
    ],
  );
});

test("search takes several emails separated by comma or Enter", () => {
  assert.deepEqual(searchTerms(" zed@gmail.com, amy@gmail.com\r\n\nbob ,"), [
    "zed@gmail.com",
    "amy@gmail.com",
    "bob",
  ]);
  const rows = visibleAccounts(
    list,
    names,
    "zed@gmail.com\namy@gmail.com",
    NO_FILTERS,
    "profile",
  );
  assert.deepEqual(
    emails(rows),
    ["amy@gmail.com", "zed@gmail.com"],
    "matches any term, profile order",
  );
});

test("filters combine: profile, plan, antigravity and session", () => {
  const f = (over) => ({ ...NO_FILTERS, ...over });
  assert.deepEqual(
    emails(visibleAccounts(list, names, "", f({ profileId: "p2" }), "profile")),
    ["amy@gmail.com", "bob@gmail.com"],
  );
  assert.deepEqual(
    emails(visibleAccounts(list, names, "", f({ plan: "unknown" }), "profile")),
    ["cat@gmail.com"],
  );
  assert.deepEqual(
    emails(
      visibleAccounts(list, names, "", f({ antigravity: "Banned" }), "profile"),
    ),
    ["amy@gmail.com"],
  );
  assert.deepEqual(
    emails(
      visibleAccounts(list, names, "", f({ session: "needsLogin" }), "profile"),
    ),
    ["bob@gmail.com"],
  );
  assert.deepEqual(
    emails(
      visibleAccounts(
        list,
        names,
        "",
        f({ profileId: "p2", plan: "Pro" }),
        "profile",
      ),
    ),
    [],
  );
});

test("each sort key, with profile order breaking ties", () => {
  const by = (key) => emails(visibleAccounts(list, names, "", NO_FILTERS, key));
  assert.deepEqual(by("email"), [
    "amy@gmail.com",
    "bob@gmail.com",
    "cat@gmail.com",
    "zed@gmail.com",
  ]);
  assert.deepEqual(
    by("plan"),
    ["amy@gmail.com", "zed@gmail.com", "bob@gmail.com", "cat@gmail.com"],
    "Ultra, Pro, Free, unread",
  );
  assert.deepEqual(by("antigravity")[0], "amy@gmail.com", "banned first");
  assert.deepEqual(
    by("status"),
    ["bob@gmail.com", "cat@gmail.com", "amy@gmail.com", "zed@gmail.com"],
    "needs login, unknown, active",
  );
});

test("plan filter options list what exists, highest plan first", () => {
  assert.deepEqual(planOptions(list), ["Ultra", "Pro", "Free", "unknown"]);
});

test("a plan the latest Sync did not read is stale", () => {
  const synced = { last_refresh: 9, plan_checked_at: 9 };
  assert.equal(planIsStale(acct("a@gmail.com", "p", 0, synced)), false);
  assert.equal(
    planIsStale(
      acct("a@gmail.com", "p", 0, { last_refresh: 9, plan_checked_at: 5 }),
    ),
    true,
    "kept from an older Sync",
  );
  assert.equal(
    planIsStale(acct("a@gmail.com", "p", 0, { last_refresh: 9 })),
    true,
    "stored before read times were kept",
  );
  assert.equal(
    planIsStale(acct("a@gmail.com", "p", 0, { plan: null, last_refresh: 9 })),
    false,
    "no plan shows as unread, not stale",
  );
  assert.equal(planIsStale(acct("a@gmail.com", "p", 0)), false, "never synced");
});

test("a restricted account on Plus or higher can be appealed, again too", () => {
  const banned = (plan, extra = {}) =>
    acct("a@gmail.com", "p", 0, { antigravity: "Banned", plan, ...extra });
  assert.equal(canAppeal(banned("Pro")), true);
  assert.equal(canAppeal(banned("Plus")), true);
  assert.equal(canAppeal(banned("Ultra")), true);
  assert.equal(canAppeal(banned("Free")), false, "free is never appealed");
  assert.equal(canAppeal(banned(null)), false, "plan not read");
  assert.equal(canAppeal(banned("Pro", { antigravity: "AppealSent" })), true);
  assert.equal(canAppeal(banned("Pro", { antigravity: "AppealStale" })), true);
  assert.equal(
    canAppeal(banned("Free", { antigravity: "AppealStale" })),
    false,
  );
  assert.equal(canAppeal(acct("a@gmail.com", "p", 0)), false, "not banned");
});

test("the appealable filter shows exactly what can be appealed", () => {
  const rows = [
    acct("pro@gmail.com", "p", 0, { antigravity: "Banned", plan: "Pro" }),
    acct("free@gmail.com", "p", 1, { antigravity: "Banned", plan: "Free" }),
    acct("sent@gmail.com", "p", 2, { antigravity: "AppealSent" }),
    acct("ok@gmail.com", "p", 3),
  ];
  const f = { ...NO_FILTERS, antigravity: APPEALABLE };
  assert.deepEqual(emails(visibleAccounts(rows, {}, "", f, "profile")), [
    "pro@gmail.com",
    "sent@gmail.com",
  ]);
});

test("checking can skip free accounts but keeps unread plans", () => {
  const rows = [
    acct("pro@gmail.com", "p", 0),
    acct("free@gmail.com", "p", 1, { plan: "Free" }),
    acct("unread@gmail.com", "p", 2, { plan: null }),
  ];
  assert.deepEqual(emails(accountsToCheck(rows, true)), [
    "pro@gmail.com",
    "unread@gmail.com",
  ]);
  assert.equal(accountsToCheck(rows, false).length, 3);
});

test("antigravity sort: banned, stale, sent, checked OK, then unchecked", () => {
  const rows = [
    acct("unchecked@gmail.com", "p", 0),
    acct("ok@gmail.com", "p", 1, { antigravity_checked_at: 5 }),
    acct("sent@gmail.com", "p", 2, { antigravity: "AppealSent" }),
    acct("stale@gmail.com", "p", 3, { antigravity: "AppealStale" }),
    acct("banned@gmail.com", "p", 4, { antigravity: "Banned" }),
  ];
  assert.deepEqual(
    emails(visibleAccounts(rows, {}, "", NO_FILTERS, "antigravity")),
    [
      "banned@gmail.com",
      "stale@gmail.com",
      "sent@gmail.com",
      "ok@gmail.com",
      "unchecked@gmail.com",
    ],
  );
});

test("plus ranks between pro and free", () => {
  const rows = [
    acct("free@gmail.com", "p", 0, { plan: "Free" }),
    acct("plus@gmail.com", "p", 1, { plan: "Plus" }),
    acct("pro@gmail.com", "p", 2, { plan: "Pro" }),
  ];
  assert.deepEqual(planOptions(rows), ["Pro", "Plus", "Free"]);
});

test("logged-out accounts show under Needs login and Problems only", () => {
  const rows = [
    acct("ok@gmail.com", "p2", 0),
    acct("out@gmail.com", "p2", 1, { status: "LoggedOut" }),
    acct("verify@gmail.com", "p2", 2, { status: "NeedsVerification" }),
    acct("new@gmail.com", "p2", 3, { status: "Unknown" }),
    acct("ban@gmail.com", "p2", 4, { antigravity: "Banned" }),
    acct("sent@gmail.com", "p2", 5, { antigravity: "AppealSent" }),
    acct("stale@gmail.com", "p2", 6, { antigravity: "AppealStale" }),
  ];
  const needsLogin = { ...NO_FILTERS, session: "needsLogin" };
  assert.deepEqual(
    emails(visibleAccounts(rows, names, "", needsLogin, "profile")),
    ["out@gmail.com", "verify@gmail.com"],
  );
  const problems = rows.filter(needsAttention);
  assert.deepEqual(emails(problems), [
    "out@gmail.com",
    "verify@gmail.com",
    "ban@gmail.com",
    "stale@gmail.com",
  ]);
  assert.deepEqual(
    emails(visibleAccounts(problems, names, "", needsLogin, "profile")),
    ["out@gmail.com", "verify@gmail.com"],
  );
});
