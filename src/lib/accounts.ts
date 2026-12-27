import { invoke } from "@tauri-apps/api/core";

/** Mirrors `account_manager::AccountStatus` (serde serializes the variant name). */
export type AccountStatus =
  | "Active"
  | "NeedsVerification"
  | "LoggedOut"
  | "Unknown";

/**
 * Mirrors `account_manager::AntigravityStatus`. "Check Antigravity" reads it
 * from Google's appeal page; the user can still set it by hand.
 */
export type AntigravityStatus =
  | "Normal"
  | "Banned"
  | "AppealSent"
  | "AppealStale";

/** Mirrors `account_manager::GoogleAccount`. */
export interface GoogleAccount {
  id: string;
  email: string;
  display_name: string | null;
  avatar_url: string | null;
  profile_id: string;
  authuser_index: number;
  status: AccountStatus;
  last_refresh: number | null;
  tags: string[];
  note: string | null;
  /** "Pro", "Ultra", ... from Google's account menu, "Free", or null if unread. */
  plan: string | null;
  /** When `plan` was last read from Google; behind `last_refresh` = not confirmed. */
  plan_checked_at: number | null;
  antigravity: AntigravityStatus;
  antigravity_since: number | null;
  /** When the status was last read from Google's appeal page. */
  antigravity_checked_at: number | null;
  /** When the appeal went in ("Appeal sent" turns "Appeal stale" after N days). */
  appeal_sent_at: number | null;
}

/** One account's line in a check or appeal run. */
export interface AntigravityRunItem {
  account_id: string;
  email: string;
  error: string | null;
  /** Appeals: "submitted", "approved", "not_banned" or "skipped". */
  outcome: string | null;
  /** Checks: why the account's agy session could not be tested. */
  agy_error: string | null;
}

export interface AntigravityRun {
  items: AntigravityRunItem[];
  accounts: GoogleAccount[];
  cancelled: boolean;
  stopped_on_errors: boolean;
}

/** Emitted as `antigravity-progress` before each account of a run. */
export interface AntigravityProgress {
  done: number;
  total: number;
  email: string;
}

export const listGoogleAccounts = () =>
  invoke<GoogleAccount[]>("list_google_accounts");

export const openGoogleAccount = (accountId: string) =>
  invoke<void>("open_google_account", { accountId });

export const setAntigravityStatus = (
  accountId: string,
  status: AntigravityStatus,
) => invoke<GoogleAccount[]>("set_antigravity_status", { accountId, status });

/** Opens Google's appeal page in the account's own profile, as that account. */
export const openAntigravityAppeal = (accountId: string) =>
  invoke<void>("open_antigravity_appeal", { accountId });

/** Reads each account's standing from Google's appeal page, one by one. */
export const checkAntigravity = (accountIds: string[], staleDays: number) =>
  invoke<AntigravityRun>("check_antigravity", { accountIds, staleDays });

/** Appeals the accounts, Terms of Service acknowledged by the user. */
export const submitAntigravityAppeals = (accountIds: string[]) =>
  invoke<AntigravityRun>("submit_antigravity_appeals", { accountIds });

/** Stops the running check or appeal after the account in flight. */
export const cancelAntigravityRun = () =>
  invoke<void>("cancel_antigravity_run");

export const refreshProfile = (profileId: string) =>
  invoke<GoogleAccount[]>("refresh_profile", { profileId });

export const refreshAllAccounts = () =>
  invoke<GoogleAccount[]>("refresh_all_accounts");

/** Live Sync: launches each profile and reads ListAccounts from Google. */
export const syncAllAccountsLive = () =>
  invoke<GoogleAccount[]>("sync_all_accounts_live");

export const syncProfileLive = (profileId: string) =>
  invoke<GoogleAccount[]>("sync_profile_live", { profileId });

/** Keep sessions warm: briefly open each profile at a Google page. */
export const keepAliveAll = () => invoke<number>("keep_alive_all");

export const exportAccounts = (
  accountIds: string[],
  destination: string,
  password: string,
) => invoke<number>("export_accounts", { accountIds, destination, password });

export const importAccounts = (path: string, password: string) =>
  invoke<number>("import_accounts", { path, password });
