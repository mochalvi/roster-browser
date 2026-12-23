/**
 * What the account dashboard shows: which accounts match the search and the
 * filters, and in what order. Pure functions, so they are tested on their own
 * (account-view.test.mjs) and the dashboard only wires them to state.
 */
import type { AccountStatus, GoogleAccount } from "./accounts";

export type SortKey = "profile" | "email" | "plan" | "antigravity" | "status";

/** Active, needs a login (logged out or needs verification), or never checked. */
export type SessionGroup = "active" | "needsLogin" | "unknown";

export const ALL = "all";
/** The plan filter value for an account whose plan has not been read yet. */
export const UNKNOWN_PLAN = "unknown";
/** The Antigravity filter value for accounts that can be appealed now. */
export const APPEALABLE = "appealable";

/** A plan of Plus or higher: Free and unread plans are not appealed. */
export function planIsPaid(plan: string | null): boolean {
  return plan !== null && plan.trim() !== "" && plan.toLowerCase() !== "free";
}

/**
 * Restricted (banned, or appealed and still restricted) on a paid plan
 * (mirrors `antigravity::can_appeal`). An earlier appeal does not block another.
 */
export function canAppeal(account: GoogleAccount): boolean {
  return account.antigravity !== "Normal" && planIsPaid(account.plan);
}

/**
 * The accounts "Check Antigravity" reads. Skipping Free keeps a large roster
 * quick; an account whose plan is not read yet is checked, since it may be paid.
 */
export function accountsToCheck(
  accounts: GoogleAccount[],
  skipFree: boolean,
): GoogleAccount[] {
  return skipFree
    ? accounts.filter((a) => a.plan?.toLowerCase() !== "free")
    : accounts;
}

export interface AccountFilters {
  profileId: string;
  plan: string;
  antigravity: string;
  session: string;
}

export const NO_FILTERS: AccountFilters = {
  profileId: ALL,
  plan: ALL,
  antigravity: ALL,
  session: ALL,
};

/**
 * The search box takes several terms at once, separated by commas or line
 * breaks (Enter, or a column pasted from a spreadsheet). Each term is matched
 * on its own and an account matching any of them is shown.
 */
export function searchTerms(query: string): string[] {
  return query
    .split(/[,\r\n]+/)
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean);
}

export function sessionGroup(status: AccountStatus): SessionGroup {
  if (status === "Active") return "active";
  if (status === "Unknown") return "unknown";
  return "needsLogin";
}

/** A session problem or an Antigravity ban: both need the user to act. */
export function needsAttention(account: GoogleAccount): boolean {
  return (
    sessionGroup(account.status) === "needsLogin" ||
    account.antigravity === "Banned" ||
    account.antigravity === "AppealStale"
  );
}

/**
 * A plan the latest Sync did not read: Google's menu answered nothing usable
 * (often a 401 for an account whose session needs a fresh login), so the
 * badge shows the last known plan, which may have changed since.
 */
export function planIsStale(account: GoogleAccount): boolean {
  return (
    account.plan !== null &&
    account.last_refresh !== null &&
    account.plan_checked_at !== account.last_refresh
  );
}

function matchesSearch(
  account: GoogleAccount,
  profileName: string,
  terms: string[],
): boolean {
  if (terms.length === 0) return true;
  const haystack = [
    account.email,
    account.display_name ?? "",
    account.plan ?? "",
    profileName,
    ...account.tags,
  ].map((s) => s.toLowerCase());
  return terms.some((term) => haystack.some((s) => s.includes(term)));
}

function matchesFilters(account: GoogleAccount, f: AccountFilters): boolean {
  if (f.profileId !== ALL && account.profile_id !== f.profileId) return false;
  if (f.plan !== ALL && (account.plan ?? UNKNOWN_PLAN) !== f.plan) return false;
  if (f.antigravity === APPEALABLE) {
    if (!canAppeal(account)) return false;
  } else if (f.antigravity !== ALL && account.antigravity !== f.antigravity) {
    return false;
  }
  if (f.session !== ALL && sessionGroup(account.status) !== f.session) {
    return false;
  }
  return true;
}

// Highest plan first; anything Google may add later sits between Plus and Free.
function planRank(plan: string | null): number {
  if (plan === null) return 6;
  const p = plan.toLowerCase();
  if (p === "ultra") return 0;
  if (p.startsWith("ultra")) return 1;
  if (p === "pro") return 2;
  if (p === "plus") return 3;
  if (p === "free") return 5;
  return 4;
}

// Problems first: they are what the user sorts by these columns to find.
const ANTIGRAVITY_RANK: Record<string, number> = {
  Banned: 0,
  AppealStale: 1,
  AppealSent: 2,
  Normal: 3,
};
// A "Normal" never read from Google sorts last: it is a default, not a finding.
function antigravityRank(account: GoogleAccount): number {
  const rank = ANTIGRAVITY_RANK[account.antigravity] ?? 9;
  return account.antigravity === "Normal" &&
    (account.antigravity_checked_at ?? null) === null
    ? rank + 1
    : rank;
}

const SESSION_RANK: Record<SessionGroup, number> = {
  needsLogin: 0,
  unknown: 1,
  active: 2,
};

const byText = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/**
 * Filter, search, then sort. Every sort falls back to profile name, then the
 * account's position in that profile, then email, so the order is stable and
 * "Profile 2" sorts before "Profile 10".
 */
export function visibleAccounts(
  accounts: GoogleAccount[],
  profileNames: Record<string, string>,
  query: string,
  filters: AccountFilters,
  sortKey: SortKey,
): GoogleAccount[] {
  const terms = searchTerms(query);
  const nameOf = (a: GoogleAccount) => profileNames[a.profile_id] ?? "";
  const byProfile = (a: GoogleAccount, b: GoogleAccount) =>
    byText(nameOf(a), nameOf(b)) ||
    a.authuser_index - b.authuser_index ||
    byText(a.email, b.email);
  const primary: Record<
    SortKey,
    (a: GoogleAccount, b: GoogleAccount) => number
  > = {
    profile: () => 0,
    email: (a, b) => byText(a.email, b.email),
    plan: (a, b) => planRank(a.plan) - planRank(b.plan),
    antigravity: (a, b) => antigravityRank(a) - antigravityRank(b),
    status: (a, b) =>
      SESSION_RANK[sessionGroup(a.status)] -
      SESSION_RANK[sessionGroup(b.status)],
  };
  return accounts
    .filter(
      (a) => matchesFilters(a, filters) && matchesSearch(a, nameOf(a), terms),
    )
    .sort((a, b) => primary[sortKey](a, b) || byProfile(a, b));
}

/** The plans present in the list, for the plan filter, highest first. */
export function planOptions(accounts: GoogleAccount[]): string[] {
  const plans = new Set(accounts.map((a) => a.plan ?? UNKNOWN_PLAN));
  return [...plans].sort(
    (a, b) =>
      planRank(a === UNKNOWN_PLAN ? null : a) -
        planRank(b === UNKNOWN_PLAN ? null : b) || byText(a, b),
  );
}
