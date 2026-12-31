"use client";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IconType } from "react-icons";
import {
  LuCircleHelp,
  LuDownload,
  LuExternalLink,
  LuFlag,
  LuHeartPulse,
  LuRefreshCw,
  LuSearch,
  LuShieldAlert,
  LuShieldCheck,
  LuTrash2,
  LuTriangleAlert,
  LuUpload,
} from "react-icons/lu";
import { AgyImportDialog } from "@/components/agy-import-dialog";
import { LoadingButton } from "@/components/loading-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  type AccountFilters,
  AGY_ONLY,
  ALL,
  APPEALABLE,
  accountContext,
  accountsToCheck,
  canAppeal,
  DUPLICATES,
  isDuplicate,
  LIMITED,
  NO_FILTERS,
  needsAttention,
  needsVerification,
  planIsStale,
  planOptions,
  type SortKey,
  searchTerms,
  sessionGroup,
  sessionOf,
  sessionsWithoutAccount,
  UNKNOWN_PLAN,
  VERIFY,
  visibleAccounts,
} from "@/lib/account-view";
import {
  type AccountStatus,
  type AntigravityProgress,
  type AntigravityRun,
  type AntigravityStatus,
  cancelAntigravityRun,
  checkAntigravity,
  exportAccounts,
  type GoogleAccount,
  importAccounts,
  keepAliveAll,
  listGoogleAccounts,
  openAntigravityAppeal,
  openGoogleAccount,
  setAntigravityStatus,
  submitAntigravityAppeals,
  syncAllAccountsLive,
} from "@/lib/accounts";
import {
  type AgyClientStatus,
  type AgySession,
  type AgyState,
  agyErrorText,
  checkAgySession,
  getAgyClientStatus,
  listAgySessions,
  openAgyVerification,
  removeGoogleAccount,
} from "@/lib/agy";
import { translateBackendError } from "@/lib/backend-errors";
import { showSuccessToast, showToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

const SORTS: Record<SortKey, string> = {
  profile: "Sort: Profile",
  email: "Sort: Email",
  plan: "Sort: Plan",
  antigravity: "Sort: Antigravity",
  status: "Sort: Session",
};

const SESSIONS: Record<string, string> = {
  active: "Active",
  needsLogin: "Needs login",
  unknown: "Not checked",
};

const STATUS: Record<AccountStatus, { label: string; dot: string }> = {
  Active: { label: "Active", dot: "bg-emerald-500" },
  NeedsVerification: { label: "Needs verification", dot: "bg-amber-500" },
  LoggedOut: { label: "Logged out", dot: "bg-red-500" },
  Unknown: { label: "Not checked", dot: "bg-muted-foreground/40" },
};

const ANTIGRAVITY: Record<AntigravityStatus, string> = {
  Normal: "Antigravity OK",
  Banned: "Antigravity banned",
  AppealSent: "Appeal sent",
  AppealStale: "Appeal stale",
};

const AGY_FILTERS: Record<string, string> = {
  has: "agy.filter.has",
  none: "agy.filter.none",
  untested: "agy.filter.untested",
  ended: "agy.filter.ended",
  [AGY_ONLY]: "agy.filter.only",
};

const AGY_STATES: Record<AgyState, string> = {
  Unknown: "agy.state.unknown",
  Ok: "agy.state.ok",
  Verify: "agy.state.verify",
  Banned: "agy.state.banned",
  Limited: "agy.state.limited",
  Login: "agy.state.login",
};

/** What each button does, for the help dialog, in the order they appear. */
const HELP: { icon: IconType; name: string; text: string }[] = [
  {
    icon: LuRefreshCw,
    name: "Sync",
    text: "Asks Google which accounts are signed in, then updates each account's session status and plan. Does not open a browser.",
  },
  {
    icon: LuHeartPulse,
    name: "Keep Alive",
    text: "Opens each profile in the background for a few seconds so Google keeps its sessions active, then runs Sync. Takes about half a minute per profile.",
  },
  {
    icon: LuShieldCheck,
    name: "Check Antigravity",
    text: "Reads each account's Antigravity status (OK or banned) from Google's appeal page. Nothing is submitted.",
  },
  {
    icon: LuTriangleAlert,
    name: "Problems only",
    text: "Shows only accounts that need action: logged out, needs verification, banned, or appeal stale. Click again to show all.",
  },
  {
    icon: LuUpload,
    name: "Export",
    text: "Saves all accounts and their profiles, including login sessions, to one password-protected .roster file.",
  },
  {
    icon: LuDownload,
    name: "Import",
    text: "Adds the accounts and profiles from a .roster file. What you already have is kept.",
  },
  {
    icon: LuFlag,
    name: "Submit appeal",
    text: "Sends Google's appeal for the accounts you ticked, after you confirm. Appears when a restricted account is on Plus or higher.",
  },
  {
    icon: LuFlag,
    name: "Page",
    text: "Opens Google's appeal page as that account, starting its browser first if it is closed. Appears when Antigravity is not OK.",
  },
  {
    icon: LuExternalLink,
    name: "Open",
    text: "Opens the browser profile signed in as that account.",
  },
];

/** Why an account could not be checked or appealed, in words. */
const RUN_ERRORS: Record<string, string> = {
  NEEDS_LOGIN: "session needs a fresh login",
  ACCOUNT_MISMATCH: "account order changed, run Sync first",
  PROXY_ROUTING_NOT_SUPPORTED: "proxied profile, skipped",
  COOKIES_BUSY: "browser is starting or closing, try again",
  NO_GOOGLE_COOKIES: "no Google session in this profile",
  UNEXPECTED_RESPONSE: "Google answered in an unexpected format",
  ANTIGRAVITY_RUN_IN_PROGRESS: "a check or appeal is already running",
};

const runError = (e: string) => RUN_ERRORS[e] ?? e;

/** How long "Appeal sent" waits before it turns "Appeal stale". */
const STALE_DAY_CHOICES = [3, 7, 14];
const STALE_DAYS_KEY = "roster.appealStaleDays";

function savedStaleDays(): number {
  const n = Number(globalThis.localStorage?.getItem(STALE_DAYS_KEY));
  return STALE_DAY_CHOICES.includes(n) ? n : 7;
}

function agoDays(epochSeconds: number): string {
  const days = Math.floor((Date.now() / 1000 - epochSeconds) / 86400);
  return days <= 0 ? "today" : `${days}d ago`;
}

function relativeTime(epochSeconds: number | null): string {
  if (!epochSeconds) return "never refreshed";
  const diff = Date.now() / 1000 - epochSeconds;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function initial(account: GoogleAccount): string {
  return (account.display_name || account.email || "?").charAt(0).toUpperCase();
}

export function AccountDashboard() {
  const [accounts, setAccounts] = useState<GoogleAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [openingPage, setOpeningPage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [warming, setWarming] = useState(false);
  const [profileNames, setProfileNames] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<AccountFilters>(NO_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>("profile");
  const { t } = useTranslation();

  // Imported agy sessions, and what testing one can still find out.
  const [sessions, setSessions] = useState<AgySession[]>([]);
  const [agyClient, setAgyClient] = useState<AgyClientStatus | null>(null);
  const [agyImportOpen, setAgyImportOpen] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<GoogleAccount | null>(null);
  const context = useMemo(
    () => accountContext(accounts, sessions),
    [accounts, sessions],
  );

  const setFilter = (key: keyof AccountFilters) => (value: string) =>
    setFilters((f) => ({ ...f, [key]: value }));

  async function load() {
    // Profile names label each account; a failure here only hides the labels.
    invoke<BrowserProfile[]>("list_browser_profiles")
      .then((profiles) =>
        setProfileNames(
          Object.fromEntries(profiles.map((p) => [p.id, p.name])),
        ),
      )
      .catch(() => {});
    getAgyClientStatus()
      .then(setAgyClient)
      .catch(() => {});
    void loadSessions();
    try {
      setAccounts(await listGoogleAccounts());
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    } finally {
      setLoading(false);
    }
  }

  async function loadSessions() {
    try {
      setSessions(await listAgySessions());
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    }
  }

  /** Test one session again, or open Google's verification for it. */
  async function testAgy(account: GoogleAccount, verify: boolean) {
    setTesting(account.id);
    try {
      const state = await (verify ? openAgyVerification : checkAgySession)(
        account.id,
      );
      if (verify && state === "Verify") {
        showSuccessToast(t("agy.verify.opened"), {
          description: t("agy.verify.openedHint", { email: account.email }),
        });
      } else if (state === "Ok") {
        showSuccessToast(t("agy.verify.ok", { email: account.email }));
      } else {
        showToast({
          type: "error",
          title:
            state === "Verify" ? t("agy.verify.notDone") : t(AGY_STATES[state]),
          description: account.email,
        });
      }
    } catch (e) {
      showToast({
        type: "error",
        title: agyErrorText(t, e) ?? runError(String(e)),
        description: account.email,
      });
    } finally {
      setTesting(null);
      void loadSessions();
    }
  }

  async function removeAccount(account: GoogleAccount) {
    setRemoving(null);
    try {
      setAccounts(await removeGoogleAccount(account.id));
      showSuccessToast(t("agy.remove.done", { email: account.email }));
    } catch (e) {
      showToast({
        type: "error",
        title: agyErrorText(t, e) ?? translateBackendError(t, e),
      });
    }
    void loadSessions();
  }

  async function sync() {
    setSyncing(true);
    try {
      // Reads each profile's cookies and asks Google who is signed in.
      setAccounts(await syncAllAccountsLive());
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    } finally {
      setSyncing(false);
    }
  }

  async function keepAlive() {
    setWarming(true);
    try {
      const n = await keepAliveAll();
      // Re-sync so the list reflects the just-refreshed sessions: statuses are
      // re-checked and each row's timestamp flips to "just now" — the visible
      // proof that keep-alive ran.
      setAccounts(await syncAllAccountsLive());
      showSuccessToast(`Refreshed ${n} profile${n === 1 ? "" : "s"}`);
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    } finally {
      setWarming(false);
    }
  }

  async function changeAntigravity(
    account: GoogleAccount,
    status: AntigravityStatus,
  ) {
    try {
      setAccounts(await setAntigravityStatus(account.id, status));
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    }
  }

  async function openAppealPage(account: GoogleAccount) {
    setOpeningPage(account.id);
    try {
      await openAntigravityAppeal(account.id);
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    } finally {
      setOpeningPage(null);
    }
  }

  // "Check Antigravity" and bulk appeals: one run at a time, with progress.
  const [helpOpen, setHelpOpen] = useState(false);
  const [checkOpen, setCheckOpen] = useState(false);
  const [skipFree, setSkipFree] = useState(true);
  const [staleDays, setStaleDays] = useState(7);
  const [agRun, setAgRun] = useState<
    (AntigravityProgress & { mode: "check" | "appeal" }) | null
  >(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [appealConfirm, setAppealConfirm] = useState(false);

  useEffect(() => {
    setStaleDays(savedStaleDays());
    const unlisten = listen<AntigravityProgress>(
      "antigravity-progress",
      (event) => setAgRun((run) => (run ? { ...run, ...event.payload } : run)),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  function chooseStaleDays(days: number) {
    setStaleDays(days);
    globalThis.localStorage?.setItem(STALE_DAYS_KEY, String(days));
  }

  function failures(run: AntigravityRun): string | undefined {
    const failed = run.items.flatMap((i) => {
      const reason = i.error
        ? runError(i.error)
        : i.agy_error && (agyErrorText(t, i.agy_error) ?? i.agy_error);
      return reason ? [{ email: i.email, reason }] : [];
    });
    if (failed.length === 0) return undefined;
    const shown = failed.slice(0, 3).map((i) => `${i.email}: ${i.reason}`);
    return [
      ...shown,
      ...(failed.length > 3 ? [`and ${failed.length - 3} more`] : []),
    ].join("\n");
  }

  async function runCheck() {
    const targets = accountsToCheck(accounts, skipFree);
    setCheckOpen(false);
    if (targets.length === 0) return;
    setAgRun({ mode: "check", done: 0, total: targets.length, email: "" });
    try {
      const run = await checkAntigravity(
        targets.map((a) => a.id),
        staleDays,
      );
      setAccounts(run.accounts);
      const tested = await listAgySessions();
      setSessions(tested);
      const now = accountContext(run.accounts, tested);
      const read = run.items.filter((i) => !i.error).length;
      const ids = new Set(run.items.map((i) => i.account_id));
      const banned = run.accounts.filter(
        (a) => ids.has(a.id) && a.antigravity === "Banned",
      ).length;
      const verify = run.accounts.filter(
        (a) => ids.has(a.id) && needsVerification(a, now),
      ).length;
      const title = `${run.cancelled ? "Stopped. " : ""}Checked ${read} of ${targets.length} accounts · ${banned} banned · ${t("agy.summary.verify", { n: verify })}`;
      const description = failures(run);
      if (description) {
        showToast({ type: "error", title, description });
      } else {
        showSuccessToast(title);
      }
    } catch (e) {
      showToast({ type: "error", title: runError(String(e)) });
    } finally {
      setAgRun(null);
    }
  }

  async function runAppeals() {
    const ids = accounts
      .filter((a) => selected.has(a.id) && canAppeal(a))
      .map((a) => a.id);
    setAppealConfirm(false);
    if (ids.length === 0) return;
    setAgRun({ mode: "appeal", done: 0, total: ids.length, email: "" });
    try {
      const run = await submitAntigravityAppeals(ids);
      setAccounts(run.accounts);
      setSelected(new Set());
      const count = (o: string) =>
        run.items.filter((i) => i.outcome === o).length;
      const parts = [
        `${count("submitted")} sent`,
        count("approved") > 0 && `${count("approved")} approved on the spot`,
        count("not_banned") > 0 && `${count("not_banned")} were not banned`,
      ].filter(Boolean);
      const title = run.stopped_on_errors
        ? `Stopped after repeated errors · ${parts.join(" · ")}`
        : `${run.cancelled ? "Stopped. " : ""}Appeals: ${parts.join(" · ")}`;
      const description = failures(run);
      if (description || run.stopped_on_errors) {
        showToast({ type: "error", title, description });
      } else {
        showSuccessToast(title);
      }
    } catch (e) {
      showToast({ type: "error", title: runError(String(e)) });
    } finally {
      setAgRun(null);
    }
  }

  // Password-gated export/import. `transfer` holds which flow is open and the
  // file path already chosen; the dialog only collects the password.
  const [transfer, setTransfer] = useState<{
    mode: "export" | "import";
    path: string;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  async function startExport() {
    const path = await saveDialog({
      filters: [{ name: "Roster", extensions: ["roster"] }],
      defaultPath: "accounts.roster",
    });
    if (path) {
      setPassword("");
      setTransfer({ mode: "export", path });
    }
  }

  async function startImport() {
    const path = await openDialog({
      filters: [{ name: "Roster", extensions: ["roster"] }],
      multiple: false,
    });
    if (typeof path === "string") {
      setPassword("");
      setTransfer({ mode: "import", path });
    }
  }

  async function confirmTransfer() {
    if (!transfer || !password) return;
    setBusy(true);
    try {
      if (transfer.mode === "export") {
        const n = await exportAccounts(
          accounts.map((a) => a.id),
          transfer.path,
          password,
        );
        showSuccessToast(`Exported ${n} account${n === 1 ? "" : "s"}`);
      } else {
        const n = await importAccounts(transfer.path, password);
        showSuccessToast(`Imported ${n} account${n === 1 ? "" : "s"}`);
        await sync();
      }
      setTransfer(null);
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    } finally {
      setBusy(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load only on mount
  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(
    () =>
      visibleAccounts(
        problemsOnly
          ? accounts.filter(
              (a) => needsAttention(a) || needsVerification(a, context),
            )
          : accounts,
        profileNames,
        query,
        filters,
        sortKey,
        context,
      ),
    [accounts, profileNames, query, filters, sortKey, problemsOnly, context],
  );

  // Profiles that hold accounts, in the same name order the list uses.
  const profileOptions = useMemo(
    () =>
      [...new Set(accounts.map((a) => a.profile_id))]
        .map((id) => ({ id, name: profileNames[id] ?? id.slice(0, 8) }))
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true }),
        ),
    [accounts, profileNames],
  );
  const plans = useMemo(() => planOptions(accounts), [accounts]);
  const searching = searchTerms(query).length > 0;
  const filtering =
    searching || problemsOnly || Object.values(filters).some((v) => v !== ALL);

  async function onOpen(account: GoogleAccount) {
    setOpening(account.id);
    try {
      await openGoogleAccount(account.id);
    } catch (e) {
      showToast({ type: "error", title: translateBackendError(t, e) });
    } finally {
      setOpening(null);
    }
  }

  const problemCount = accounts.filter(
    (a) => needsAttention(a) || needsVerification(a, context),
  ).length;
  const verifyCount = accounts.filter((a) =>
    needsVerification(a, context),
  ).length;
  const orphans = sessionsWithoutAccount(accounts, sessions);
  const uniqueCount = new Set(accounts.map((a) => a.email.toLowerCase())).size;
  const toggleFilter = (key: keyof AccountFilters, value: string) =>
    setFilters((f) => ({ ...f, [key]: f[key] === value ? ALL : value }));
  const agCount = (st: AntigravityStatus) =>
    accounts.filter((a) => a.antigravity === st).length;
  const appealable = filtered.filter(canAppeal);
  const reappeals = appealable.filter((a) => a.antigravity !== "Banned").length;
  const chosen = accounts.filter((a) => selected.has(a.id) && canAppeal(a));
  const checkTargets = accountsToCheck(accounts, skipFree).length;

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-4 p-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Accounts</h1>
        <p className="text-sm text-muted-foreground">
          {accounts.length} Google account{accounts.length === 1 ? "" : "s"}
          {problemCount > 0 ? ` · ${problemCount} need attention` : ""}
          {filtering ? ` · showing ${filtered.length}` : ""}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            {t("agy.summary.unique", { n: uniqueCount })}
          </span>
          {(
            [
              ["duplicates", DUPLICATES, "duplicates", context.duplicates.size],
              ["antigravity", VERIFY, "verify", verifyCount],
              ["agy", "has", "sessions", sessions.length - orphans.length],
              ["agy", AGY_ONLY, "orphans", orphans.length],
            ] as const
          ).map(([key, value, label, n]) => (
            <Button
              key={label}
              size="sm"
              variant={filters[key] === value ? "default" : "outline"}
              className="h-6 px-2 text-xs"
              aria-pressed={filters[key] === value}
              disabled={n === 0 && filters[key] !== value}
              onClick={() => toggleFilter(key, value)}
            >
              {t(`agy.summary.${label}`, { n })}
            </Button>
          ))}
        </div>
        {(agCount("Banned") > 0 ||
          agCount("AppealSent") > 0 ||
          agCount("AppealStale") > 0) && (
          <p className="text-xs text-muted-foreground">
            Antigravity: {agCount("Banned")} banned · {agCount("AppealSent")}{" "}
            appeal sent · {agCount("AppealStale")} appeal stale
          </p>
        )}
      </header>

      <div className="flex flex-wrap items-start gap-2">
        <div className="relative basis-full">
          <LuSearch className="absolute top-2.5 left-2 size-4 text-muted-foreground" />
          <Textarea
            className="max-h-32 min-h-9 resize-none py-2 pl-8"
            rows={Math.min(4, query.split("\n").length)}
            placeholder="Search email, name, profile or tag — several at once: separate with a comma or Enter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search accounts"
          />
        </div>
        <LoadingButton
          variant="outline"
          className="h-9"
          isLoading={syncing}
          onClick={() => void sync()}
        >
          <LuRefreshCw className="size-4" />
          Sync
        </LoadingButton>
        <LoadingButton
          variant="outline"
          className="h-9"
          isLoading={warming}
          onClick={() => void keepAlive()}
          title="Open each profile briefly so Google keeps the session alive"
        >
          <LuHeartPulse className="size-4" />
          Keep Alive
        </LoadingButton>
        <Button
          variant="outline"
          disabled={agRun !== null}
          onClick={() => setCheckOpen(true)}
          title="Read each account's Antigravity status from Google's appeal page"
        >
          <LuShieldCheck className="size-4" />
          Check Antigravity
        </Button>
        <Button
          variant={problemsOnly ? "default" : "outline"}
          onClick={() => setProblemsOnly((v) => !v)}
        >
          <LuTriangleAlert className="size-4" />
          Problems only
        </Button>
        <Button variant="outline" onClick={() => void startExport()}>
          <LuUpload className="size-4" />
          Export
        </Button>
        <Button variant="outline" onClick={() => void startImport()}>
          <LuDownload className="size-4" />
          Import
        </Button>
        <Button variant="outline" onClick={() => setAgyImportOpen(true)}>
          <LuDownload className="size-4" />
          {t("agy.import.title")}
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="ml-auto"
          onClick={() => setHelpOpen(true)}
          aria-label="Help"
          title="What each button does"
        >
          <LuCircleHelp className="size-4" />
        </Button>
      </div>

      {agRun && (
        <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
          <span className="font-medium">
            {agRun.mode === "check"
              ? "Checking Antigravity"
              : "Sending appeals"}{" "}
            {Math.min(agRun.done + 1, agRun.total)}/{agRun.total}
          </span>
          <span className="truncate text-muted-foreground">{agRun.email}</span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto h-7 text-xs"
            onClick={() => void cancelAntigravityRun()}
          >
            Cancel
          </Button>
        </div>
      )}

      {appealable.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/40 px-3 py-2 text-xs">
          <span>
            {appealable.length} restricted account
            {appealable.length === 1 ? "" : "s"} on Plus or higher can be
            appealed
            {reappeals > 0 ? ` (${reappeals} again)` : ""}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto h-7 text-xs"
            onClick={() =>
              setSelected(
                chosen.length === appealable.length
                  ? new Set()
                  : new Set(appealable.map((a) => a.id)),
              )
            }
          >
            {chosen.length === appealable.length ? "Clear" : "Select all"}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            className="h-7 text-xs"
            disabled={chosen.length === 0 || agRun !== null}
            onClick={() => setAppealConfirm(true)}
          >
            <LuFlag className="size-3.5" />
            Submit appeal ({chosen.length})
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={filters.profileId}
          onValueChange={setFilter("profileId")}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-44 text-xs"
            aria-label="Filter by profile"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="text-xs">
              All profiles
            </SelectItem>
            {profileOptions.map((p) => (
              <SelectItem key={p.id} value={p.id} className="text-xs">
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filters.plan} onValueChange={setFilter("plan")}>
          <SelectTrigger
            size="sm"
            className="h-8 w-32 text-xs"
            aria-label="Filter by plan"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="text-xs">
              All plans
            </SelectItem>
            {plans.map((plan) => (
              <SelectItem key={plan} value={plan} className="text-xs">
                {plan === UNKNOWN_PLAN ? "Plan not read" : plan}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filters.antigravity}
          onValueChange={setFilter("antigravity")}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-40 text-xs"
            aria-label="Filter by Antigravity status"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="text-xs">
              All Antigravity
            </SelectItem>
            <SelectItem value={APPEALABLE} className="text-xs">
              Can be appealed
            </SelectItem>
            <SelectItem value={VERIFY} className="text-xs">
              {t("agy.state.verify")}
            </SelectItem>
            <SelectItem value={LIMITED} className="text-xs">
              {t("agy.state.limited")}
            </SelectItem>
            {(Object.keys(ANTIGRAVITY) as AntigravityStatus[]).map((s) => (
              <SelectItem key={s} value={s} className="text-xs">
                {ANTIGRAVITY[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filters.session} onValueChange={setFilter("session")}>
          <SelectTrigger
            size="sm"
            className="h-8 w-36 text-xs"
            aria-label="Filter by session status"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="text-xs">
              All sessions
            </SelectItem>
            {Object.entries(SESSIONS).map(([value, label]) => (
              <SelectItem key={value} value={value} className="text-xs">
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filters.agy} onValueChange={setFilter("agy")}>
          <SelectTrigger
            size="sm"
            className="h-8 w-40 text-xs"
            aria-label={t("agy.filter.label")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="text-xs">
              {t("agy.filter.all")}
            </SelectItem>
            {Object.entries(AGY_FILTERS).map(([value, label]) => (
              <SelectItem key={value} value={value} className="text-xs">
                {t(label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
          <SelectTrigger
            size="sm"
            className="ml-auto h-8 w-40 text-xs"
            aria-label="Sort accounts"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(SORTS) as SortKey[]).map((k) => (
              <SelectItem key={k} value={k} className="text-xs">
                {SORTS[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtering && (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 text-xs"
            onClick={() => {
              setFilters(NO_FILTERS);
              setQuery("");
              setProblemsOnly(false);
            }}
          >
            Clear
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Loading…
          </p>
        ) : filters.agy === AGY_ONLY ? (
          orphans.map((s) => (
            <div
              key={s.email}
              className="flex items-center gap-3 rounded-lg border border-dashed p-3 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{s.email}</span>
              <span className="text-muted-foreground text-xs">
                {t("agy.notInBrowser")}
              </span>
            </div>
          ))
        ) : filtered.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {accounts.length === 0
              ? "No accounts yet. Add one to get started."
              : "No accounts match this filter."}
          </p>
        ) : (
          filtered.map((account) => {
            const status = STATUS[account.status];
            const agy = sessionOf(account, context);
            const verify = needsVerification(account, context);
            return (
              <div
                key={account.id}
                className="flex items-center gap-3 rounded-lg border bg-card p-3"
              >
                <Checkbox
                  aria-label={`Select ${account.email} for appeal`}
                  disabled={!canAppeal(account)}
                  className={canAppeal(account) ? "" : "invisible"}
                  checked={selected.has(account.id) && canAppeal(account)}
                  onCheckedChange={(on) =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      if (on === true) next.add(account.id);
                      else next.delete(account.id);
                      return next;
                    })
                  }
                />
                {account.avatar_url ? (
                  // biome-ignore lint/performance/noImgElement: Tauri app, no next/image
                  <img
                    src={account.avatar_url}
                    alt=""
                    className="size-9 rounded-full object-cover"
                  />
                ) : (
                  <div className="flex size-9 items-center justify-center rounded-full bg-muted font-medium text-sm">
                    {initial(account)}
                  </div>
                )}

                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span className="max-w-full truncate font-medium text-sm">
                      {account.display_name || account.email}
                    </span>
                    <Badge
                      variant={
                        account.plan &&
                        account.plan !== "Free" &&
                        !planIsStale(account)
                          ? "default"
                          : "outline"
                      }
                      className={cn(
                        "shrink-0 text-[10px]",
                        planIsStale(account) &&
                          "border-dashed text-muted-foreground",
                      )}
                      title={
                        !account.plan
                          ? "Plan not read yet — run Sync"
                          : planIsStale(account)
                            ? "Last known plan — the latest Sync could not read it from Google's account menu, so it may have changed. Re-login this account if it keeps happening."
                            : "Google AI plan, read from Google's account menu"
                      }
                    >
                      {account.plan ?? "?"}
                      {planIsStale(account) && "?"}
                    </Badge>
                    {agy && (
                      <Badge
                        variant="secondary"
                        className="shrink-0 text-[10px]"
                        title={t("agy.filter.has")}
                      >
                        agy
                      </Badge>
                    )}
                    {isDuplicate(account, context) && (
                      <Badge
                        variant="outline"
                        className="shrink-0 border-amber-500 text-[10px] text-amber-600"
                      >
                        {t("agy.duplicate")}
                      </Badge>
                    )}
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    {account.email}
                  </span>
                  <span
                    className="truncate text-muted-foreground text-xs"
                    title="The browser profile this account is signed in to, and its position there"
                  >
                    Profile: {profileNames[account.profile_id] ?? "—"} · #
                    {account.authuser_index + 1}
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    Antigravity:{" "}
                    {account.antigravity_checked_at
                      ? `checked ${relativeTime(account.antigravity_checked_at)}`
                      : "not checked yet"}
                    {account.appeal_sent_at &&
                    (account.antigravity === "AppealSent" ||
                      account.antigravity === "AppealStale")
                      ? ` · appealed ${agoDays(account.appeal_sent_at)}`
                      : ""}
                  </span>
                  {agy && (
                    <span
                      className={cn(
                        "truncate text-xs",
                        verify
                          ? "font-medium text-amber-600"
                          : "text-muted-foreground",
                      )}
                    >
                      agy: {t(AGY_STATES[agy.state])}
                      {agy.checked_at
                        ? ` · checked ${relativeTime(agy.checked_at)}`
                        : ""}
                    </span>
                  )}
                  {account.tags.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {account.tags.map((tag) => (
                        <Badge
                          key={tag}
                          variant="secondary"
                          className="text-[10px]"
                        >
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className="flex items-center gap-1.5 text-muted-foreground text-xs"
                    title={status.label}
                  >
                    <span className={`size-2 rounded-full ${status.dot}`} />
                    {status.label}
                  </span>
                  <span className="hidden text-muted-foreground text-xs sm:inline">
                    {relativeTime(account.last_refresh)}
                  </span>
                  <Select
                    value={account.antigravity}
                    onValueChange={(v) =>
                      void changeAntigravity(account, v as AntigravityStatus)
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="Antigravity status"
                      className={`h-8 w-40 text-xs ${
                        account.antigravity === "Banned" ||
                        account.antigravity === "AppealStale"
                          ? "border-red-500 text-red-600"
                          : account.antigravity === "AppealSent"
                            ? "border-amber-500 text-amber-600"
                            : ""
                      }`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(ANTIGRAVITY) as AntigravityStatus[]).map(
                        (s) => (
                          <SelectItem key={s} value={s} className="text-xs">
                            {ANTIGRAVITY[s]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                  {account.antigravity !== "Normal" && (
                    <LoadingButton
                      size="sm"
                      variant="outline"
                      className="h-8"
                      isLoading={openingPage === account.id}
                      disabled={openingPage !== null}
                      onClick={() => void openAppealPage(account)}
                      title="Open Google's appeal page in this account's profile, starting its browser first if it is closed"
                    >
                      <LuFlag className="size-4" />
                      Page
                    </LoadingButton>
                  )}
                  {verify && (
                    <>
                      <LoadingButton
                        size="sm"
                        className="h-8"
                        isLoading={testing === account.id}
                        disabled={testing !== null || agRun !== null}
                        onClick={() => void testAgy(account, true)}
                        title={t("agy.verify.hint")}
                      >
                        <LuShieldAlert className="size-4" />
                        {t("agy.verify.button")}
                      </LoadingButton>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8"
                        disabled={testing !== null || agRun !== null}
                        onClick={() => void testAgy(account, false)}
                      >
                        {t("agy.verify.recheck")}
                      </Button>
                    </>
                  )}
                  {sessionGroup(account.status) === "needsLogin" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8"
                      onClick={() => setRemoving(account)}
                      aria-label={t("agy.remove.label", {
                        email: account.email,
                      })}
                      title={t("agy.remove.title")}
                    >
                      <LuTrash2 className="size-4" />
                    </Button>
                  )}
                  <LoadingButton
                    size="sm"
                    className="h-8"
                    isLoading={opening === account.id}
                    onClick={() => void onOpen(account)}
                  >
                    <LuExternalLink className="size-4" />
                    Open
                  </LoadingButton>
                </div>
              </div>
            );
          })
        )}
      </div>

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>What each button does</DialogTitle>
            <DialogDescription>
              Statuses are from the last Sync or Check Antigravity. Run them
              again for the current state.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto text-sm">
            {[
              ...HELP,
              {
                icon: LuDownload,
                name: t("agy.import.title"),
                text: t("agy.import.description"),
              },
              {
                icon: LuShieldAlert,
                name: t("agy.verify.button"),
                text: t("agy.verify.hint"),
              },
              {
                icon: LuTrash2,
                name: t("agy.remove.title"),
                text: t("agy.remove.help"),
              },
            ].map(({ icon: Icon, name, text }) => (
              <li key={name} className="flex gap-3">
                <Icon className="mt-0.5 size-4 shrink-0" />
                <div className="flex flex-col gap-0.5">
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground text-xs">{text}</span>
                </div>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      <Dialog open={checkOpen} onOpenChange={setCheckOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Check Antigravity</DialogTitle>
            <DialogDescription>
              Reads each account's status from Google's appeal page, one account
              at a time. No appeal is submitted.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-col gap-1.5">
              <span className="font-medium text-xs">Accounts</span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={skipFree ? "default" : "outline"}
                  onClick={() => setSkipFree(true)}
                >
                  Plus and higher (faster)
                </Button>
                <Button
                  size="sm"
                  variant={skipFree ? "outline" : "default"}
                  onClick={() => setSkipFree(false)}
                >
                  All accounts
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="font-medium text-xs">
                "Appeal sent" becomes "Appeal stale" after
              </span>
              <div className="flex gap-2">
                {STALE_DAY_CHOICES.map((d) => (
                  <Button
                    key={d}
                    size="sm"
                    variant={staleDays === d ? "default" : "outline"}
                    onClick={() => chooseStaleDays(d)}
                  >
                    {d} days
                  </Button>
                ))}
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              {checkTargets} account{checkTargets === 1 ? "" : "s"} · about{" "}
              {Math.max(1, Math.ceil((checkTargets * 3) / 60))} min
            </p>
            {sessions.length > 0 && (
              <p className="text-muted-foreground text-xs">
                {agyClient && !agyClient.bundled && !agyClient.custom
                  ? t("agy.errors.clientMissing")
                  : t("agy.checkNote")}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCheckOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={checkTargets === 0}
              onClick={() => void runCheck()}
            >
              <LuShieldCheck className="size-4" />
              Check {checkTargets}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AgyImportDialog
        open={agyImportOpen}
        onOpenChange={setAgyImportOpen}
        onImported={(result) => setSessions(result.sessions)}
      />

      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("agy.remove.title")}</DialogTitle>
            <DialogDescription>
              {t("agy.remove.description", { email: removing?.email ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              {t("common.buttons.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => removing && void removeAccount(removing)}
            >
              {t("agy.remove.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={appealConfirm} onOpenChange={setAppealConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Submit {chosen.length} Antigravity appeal
              {chosen.length === 1 ? "" : "s"}
            </DialogTitle>
            <DialogDescription>
              For each account below, Roster submits Google's appeal with the
              Antigravity Terms of Service and the Google Privacy Policy
              acknowledged, as the appeal page requires. Accounts marked
              "appealed" get a new appeal on top of the earlier one. Each
              account is checked again first and is skipped if it is no longer
              suspended.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-48 overflow-y-auto text-xs">
            {chosen.map((a) => (
              <li key={a.id} className="truncate">
                {a.email} · {a.plan}
                {a.appeal_sent_at
                  ? ` · appealed ${agoDays(a.appeal_sent_at)}`
                  : ""}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAppealConfirm(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void runAppeals()}>
              <LuFlag className="size-4" />I agree, submit {chosen.length}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={transfer !== null}
        onOpenChange={(o) => !o && setTransfer(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {transfer?.mode === "export"
                ? "Export accounts"
                : "Import accounts"}
            </DialogTitle>
            <DialogDescription>
              {transfer?.mode === "export"
                ? "Choose a password. You will need it to import this file on another computer."
                : "Enter the password this file was exported with."}
            </DialogDescription>
          </DialogHeader>
          <Input
            type="password"
            autoFocus
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void confirmTransfer();
            }}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setTransfer(null)}>
              Cancel
            </Button>
            <LoadingButton
              isLoading={busy}
              disabled={!password}
              onClick={() => void confirmTransfer()}
            >
              {transfer?.mode === "export" ? "Export" : "Import"}
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
