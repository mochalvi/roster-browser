import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_FILTERS,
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
