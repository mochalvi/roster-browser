//! Tauri commands for Roster's account layer.
//!
//! Thin wrappers over `account_manager` plus Donut's profile launcher. The heavy
//! engines (refresh over CDP, encrypted export/import, browser import) land in
//! later iterations; this file is the first verified slice: list accounts, open
//! one signed-in, and edit an account's tags/note.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::account_manager::{
  open_account_url, parse_account_info, parse_account_plan, parse_list_accounts,
  remap_imported_accounts, AccountManager, AntigravityStatus, GoogleAccount, ListAccountEntry,
};
use crate::browser_runner::BrowserRunner;
use crate::launch_gate::FingerprintGate;
use crate::profile::ProfileManager;
use crate::roster_pack::{pack, unpack, ProfileBlob, RosterBundle};

/// Google's own endpoint for "which accounts are signed in here", read with the
/// profile's cookies. `json=standard` returns the array `parse_list_accounts`
/// expects.
const LIST_ACCOUNTS_URL: &str =
  "https://accounts.google.com/ListAccounts?listPages=0&json=standard&source=ChromiumBrowser";

/// Ask Google which accounts a profile is signed into, by reading the profile's
/// cookies and calling `ListAccounts` directly.
///
/// Offline `Preferences` cannot see web logins (Wayfern disables Chrome's own
/// sign-in, so `account_info` stays empty), and driving the browser to fetch it
/// is blocked behind Wayfern's paid automation. So Roster decrypts the profile's
/// own Google cookies (Donut's `os_crypt`) and makes the same POST Chromium's
/// `GaiaAuthFetcher::StartListAccounts` makes — `Origin: www.google.com`, a
/// one-space form body to force a POST. No browser launch needed.
#[tauri::command]
pub async fn sync_profile_live(profile_id: String) -> Result<Vec<GoogleAccount>, String> {
  let uuid = uuid::Uuid::parse_str(&profile_id).map_err(|_| "PROFILE_NOT_FOUND".to_string())?;
  let profile = ProfileManager::instance()
    .lookup_profile(&uuid)
    .map_err(|e| e.to_string())?
    .ok_or("PROFILE_NOT_FOUND")?;

  // shortcut: a proxied/VPN profile's ListAccounts call must go out its proxy,
  // not the real IP; routing reqwest through the profile proxy is not wired yet,
  // so such profiles are skipped (never leaked). Upgrade: add proxy routing.
  if profile.proxy_id.is_some() || profile.vpn_id.is_some() {
    return Err("PROXY_ROUTING_NOT_SUPPORTED".to_string());
  }

  let entries = fetch_list_accounts(&profile_id).await;
  AccountManager::instance().apply_profile_refresh(
    &profile_id,
    &entries?,
    crate::proxy_manager::now_secs(),
  )
}

/// Live-Sync every direct (un-proxied) Wayfern profile and return all accounts.
/// A freshly created profile has no tracked accounts yet, so this iterates
/// Donut's profiles directly rather than the ones Roster already knows.
#[tauri::command]
pub async fn sync_all_accounts_live() -> Result<Vec<GoogleAccount>, String> {
  let profiles = ProfileManager::instance()
    .list_profiles()
    .map_err(|e| e.to_string())?;
  for profile in profiles.into_iter().filter(|p| p.browser == "wayfern") {
    // One profile failing (not logged in, proxied, no cookies) must not abort
    // the rest; its accounts simply stay as they were.
    let _ = sync_profile_live(profile.id.to_string()).await;
  }
  AccountManager::instance().list()
}

/// Keep sessions from going stale: open each direct Wayfern profile briefly at
/// a Google page (headless) so Chromium refreshes and persists its session
/// cookies, then close it. Returns how many profiles were refreshed.
///
/// shortcut: sequential, ~18s per profile, un-proxied profiles only (a proxied
/// launch is gated the same as Sync). Upgrade: schedule it and bound it.
#[tauri::command]
pub async fn keep_alive_all(app_handle: tauri::AppHandle) -> Result<usize, String> {
  let profiles = ProfileManager::instance()
    .list_profiles()
    .map_err(|e| e.to_string())?;
  let mut refreshed = 0usize;
  for profile in profiles.into_iter().filter(|p| p.browser == "wayfern") {
    if profile.proxy_id.is_some() || profile.vpn_id.is_some() {
      continue;
    }
    // Already open means already warm; leave it alone.
    if profile
      .process_id
      .is_some_and(crate::proxy_storage::is_process_running)
    {
      refreshed += 1;
      continue;
    }
    let launched = BrowserRunner::instance()
      .launch_browser_with_debugging(
        app_handle.clone(),
        &profile,
        Some("https://myaccount.google.com/".to_string()),
        None,
        true,
        &FingerprintGate::Enforce,
      )
      .await;
    if let Ok(running) = launched {
      // Let the page load so Chromium rotates and flushes the session cookies.
      tokio::time::sleep(Duration::from_secs(18)).await;
      let _ = crate::browser_runner::kill_browser_profile(app_handle.clone(), running).await;
      refreshed += 1;
    }
  }
  Ok(refreshed)
}

const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
  (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";

/// Decrypt the profile's Google cookies and POST ListAccounts, exactly as
/// Chromium does, then read each account's Google AI plan from Google's own
/// account menu. Returns the signed-in accounts.
async fn fetch_list_accounts(profile_id: &str) -> Result<Vec<ListAccountEntry>, String> {
  let cookie_header = google_cookie_header(profile_id).await?;
  let client = reqwest::Client::builder()
    .build()
    .map_err(|e| e.to_string())?;
  let resp = client
    .post(LIST_ACCOUNTS_URL)
    .header("Origin", "https://www.google.com")
    .header("Content-Type", "application/x-www-form-urlencoded")
    .header("User-Agent", CHROME_UA)
    .header("Cookie", &cookie_header)
    .body(" ") // one space forces a POST, as Chromium does
    .send()
    .await
    .map_err(|e| format!("request failed: {e}"))?;

  let status = resp.status();
  let body = resp.text().await.map_err(|e| format!("read body: {e}"))?;
  if !status.is_success() {
    return Err(format!("ListAccounts HTTP {status}"));
  }
  let mut entries = parse_list_accounts(&body);
  for entry in &mut entries {
    match fetch_plan(&client, &cookie_header, entry).await {
      PlanRead::Plan(plan) => entry.plan = Some(plan),
      // ListAccounts still lists an account whose session has ended.
      PlanRead::SignedOut => entry.valid = false,
      // The plan stays None, which keeps the last known one.
      PlanRead::Unread => {}
    }
  }
  Ok(entries)
}

/// What Google's account menu answered for one account.
enum PlanRead {
  Plan(String),
  /// Google refused the session: the account needs a fresh login.
  SignedOut,
  /// Nothing usable (network, server error, another account's header).
  Unread,
}

/// One account's plan from the account-menu widget Google shows at the avatar,
/// selected by authuser index and confirmed against the email in its header.
/// A failed read is tried once more; a 401 is not, since Google answers it to
/// an account whose session needs a fresh login, every time.
async fn fetch_plan(
  client: &reqwest::Client,
  cookie_header: &str,
  entry: &ListAccountEntry,
) -> PlanRead {
  let url = format!(
    "https://ogs.google.com/u/{}/widget/account?cn=account&origin=https%3A%2F%2Fwww.google.com&hl=en",
    entry.authuser_index
  );
  for attempt in 0..2 {
    if attempt > 0 {
      tokio::time::sleep(Duration::from_millis(800)).await;
    }
    let Ok(resp) = client
      .get(&url)
      .header("User-Agent", CHROME_UA)
      .header("Cookie", cookie_header)
      .send()
      .await
    else {
      continue;
    };
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
      return PlanRead::SignedOut;
    }
    if !resp.status().is_success() {
      continue;
    }
    let Ok(body) = resp.text().await else {
      continue;
    };
    if let Some(plan) = parse_account_plan(&body, &entry.email) {
      return PlanRead::Plan(plan);
    }
  }
  PlanRead::Unread
}

/// The profile's google.com cookies as one `Cookie` header value.
async fn google_cookie_header(profile_id: &str) -> Result<String, String> {
  let pid = profile_id.to_string();
  let result = tokio::task::spawn_blocking(move || {
    crate::cookie_manager::CookieManager::read_cookies(&pid)
  })
  .await
  .map_err(|e| e.to_string())??;

  // Build the Cookie header from google.com cookies, deduping by name (the same
  // auth cookie appears under several google subdomains). Header values must be
  // ASCII, so a stray binary value is skipped rather than breaking the request.
  let mut jar: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
  for domain in &result.domains {
    // Browser-style domain match: only genuine google.com hosts, so a lookalike
    // cookie (e.g. "google.com.evil.example") is never merged in and sent along.
    let host = domain.domain.trim_start_matches('.');
    if host != "google.com" && !host.ends_with(".google.com") {
      continue;
    }
    for cookie in &domain.cookies {
      if cookie.value.is_empty() || !cookie.name.is_ascii() || !cookie.value.is_ascii() {
        continue;
      }
      jar.insert(cookie.name.clone(), cookie.value.clone());
    }
  }
  if jar.is_empty() {
    return Err("NO_GOOGLE_COOKIES".to_string());
  }
  Ok(
    jar
      .iter()
      .map(|(k, v)| format!("{k}={v}"))
      .collect::<Vec<_>>()
      .join("; "),
  )
}

/// Read the accounts a profile currently holds from its on-disk Chromium
/// `Preferences`. Returns an empty list (not an error) when the profile has
/// never launched, so a freshly created slot refreshes to "no accounts yet".
fn read_profile_preferences(profile_id: &str) -> Vec<crate::account_manager::ListAccountEntry> {
  let data_dir = ProfileManager::instance()
    .get_profiles_dir()
    .join(profile_id)
    .join("profile");
  let prefs = {
    let with_default = data_dir.join("Default").join("Preferences");
    if with_default.exists() {
      with_default
    } else {
      data_dir.join("Preferences")
    }
  };
  match std::fs::read_to_string(&prefs) {
    Ok(body) => parse_account_info(&body),
    Err(_) => Vec::new(),
  }
}

/// Every Google account Roster tracks, for the account dashboard.
#[tauri::command]
pub async fn list_google_accounts() -> Result<Vec<GoogleAccount>, String> {
  AccountManager::instance().list()
}

/// Open a browser straight into `account_id`, signed in as that account.
///
/// Resolves the account's slot profile and launches it at
/// `google.com/?authuser=<index>`. If the profile is already running, Donut's
/// launcher opens the URL in a new tab of the same window instead of a second
/// process (one profile directory cannot be run twice).
#[tauri::command]
pub async fn open_google_account(
  app_handle: tauri::AppHandle,
  account_id: String,
) -> Result<(), String> {
  let account = find_account(&account_id)?;
  let url = open_account_url(account.authuser_index);
  launch_account_profile(app_handle, &account, url).await
}

/// Open Google's Antigravity appeal page in the account's own profile, signed
/// in as that account. A closed browser is started first and the page opened
/// once it is up, rather than handed to the launch itself.
#[tauri::command]
pub async fn open_antigravity_appeal(
  app_handle: tauri::AppHandle,
  account_id: String,
) -> Result<(), String> {
  let account = find_account(&account_id)?;
  let url = crate::antigravity::appeal_page_url(account.authuser_index);
  open_in_front(app_handle, &account, url).await
}

/// Open `url` in the account's profile as the tab in front.
async fn open_in_front(
  app_handle: tauri::AppHandle,
  account: &GoogleAccount,
  url: String,
) -> Result<(), String> {
  let profile = account_profile(account)?;
  let running = BrowserRunner::instance()
    .check_browser_status(app_handle.clone(), &profile)
    .await
    .map_err(|e| e.to_string())?;
  if !running {
    crate::browser_runner::launch_browser_profile(app_handle.clone(), profile, None, None).await?;
    // Tabs restored from the last session come up first, so the page opens
    // after them and ends up in front.
    tokio::time::sleep(Duration::from_millis(1500)).await;
  }
  launch_account_profile(app_handle, account, url).await
}

/// Take a logged-out account off the list, with its agy session unless another
/// profile still lists the same account. Nothing is revoked at Google.
#[tauri::command]
pub async fn remove_google_account(account_id: String) -> Result<Vec<GoogleAccount>, String> {
  let removed = AccountManager::instance().hide(&account_id)?;
  let accounts = AccountManager::instance().list()?;
  if !accounts
    .iter()
    .any(|a| a.email.eq_ignore_ascii_case(&removed.email))
  {
    crate::agy::remove(&removed.email)?;
  }
  Ok(accounts)
}

#[tauri::command]
pub async fn list_agy_sessions() -> Result<Vec<crate::agy::AgySessionInfo>, String> {
  crate::agy::list_info()
}

/// Read fresh before each use, since a profile can get a proxy at any time. An
/// account counts as direct only if every profile listing it, removed rows
/// included, is still there and has no proxy or VPN.
fn routed_accounts() -> Result<crate::agy::RoutedAccounts, String> {
  let profiles = ProfileManager::instance()
    .list_profiles()
    .map_err(|e| e.to_string())?;
  let direct: std::collections::HashSet<String> = profiles
    .iter()
    .filter(|p| p.proxy_id.is_none() && p.vpn_id.is_none())
    .map(|p| p.id.to_string())
    .collect();
  let (in_direct, elsewhere): (Vec<_>, Vec<_>) = AccountManager::instance()
    .list_with_removed()?
    .into_iter()
    .partition(|a| direct.contains(&a.profile_id));
  let mut direct_only: std::collections::HashSet<String> =
    in_direct.iter().map(|a| a.email.to_lowercase()).collect();
  for account in &elsewhere {
    direct_only.remove(&account.email.to_lowercase());
  }
  Ok(crate::agy::RoutedAccounts {
    direct_only,
    // An account whose profile is missing or unreadable may have had a proxy.
    any: direct.len() < profiles.len() || !elsewhere.is_empty(),
  })
}

/// The sessions in a chosen file, or in pasted text when there is no file.
fn agy_source(
  path: Option<String>,
  text: Option<String>,
) -> Result<Vec<crate::agy::FileSession>, String> {
  let text = match path {
    Some(path) => crate::agy::read_file(&path)?,
    None => text.unwrap_or_default(),
  };
  crate::agy::parse_sessions(&text)
}

/// How many agy sessions a file holds, before anything is stored.
#[tauri::command]
pub async fn preview_agy_import(
  path: Option<String>,
  text: Option<String>,
) -> Result<usize, String> {
  Ok(agy_source(path, text)?.len())
}

#[tauri::command]
pub async fn import_agy_sessions(
  path: Option<String>,
  text: Option<String>,
) -> Result<crate::agy::AgyImport, String> {
  crate::agy::import(agy_source(path, text)?, &routed_accounts()?).await
}

/// Test one account's agy session now. The appeal page is asked first: it
/// confirms the account is still at its position in the profile, and a banned
/// account's session is not used.
async fn test_agy(account: &GoogleAccount) -> Result<crate::agy::Verdict, String> {
  if crate::agy::clients().is_empty() {
    return Err("AGY_CLIENT_MISSING".to_string());
  }
  if !routed_accounts()?.may_ask(Some(&account.email)) {
    return Err("PROXY_ROUTING_NOT_SUPPORTED".to_string());
  }
  let mut client = antigravity_client(&account.profile_id).await?;
  let session = client.open(account.authuser_index, &account.email).await;
  note_needs_login(account, session.as_ref().err());
  let eligibility = client
    .eligibility(&session?, account.authuser_index)
    .await?;
  if eligibility == crate::antigravity::Eligibility::Restricted {
    return Err("AGY_ACCOUNT_BANNED".to_string());
  }
  crate::agy::check(&account.email, crate::proxy_manager::now_secs())
    .await?
    .ok_or_else(|| "AGY_NO_SESSION".to_string())
}

#[tauri::command]
pub async fn check_agy_session(account_id: String) -> Result<crate::agy::AgyState, String> {
  let _guard = RunGuard::acquire()?;
  Ok(test_agy(&find_account(&account_id)?).await?.state)
}

/// Open Google's verification for one account, in its own profile and as that
/// account. The link is always a new one, since how long one lasts is unknown.
/// The steps on that page are the account owner's to do. Returns the state just
/// read: anything but `Verify` means there was nothing to open.
#[tauri::command]
pub async fn open_agy_verification(
  app_handle: tauri::AppHandle,
  account_id: String,
) -> Result<crate::agy::AgyState, String> {
  let _guard = RunGuard::acquire()?;
  let account = find_account(&account_id)?;
  let verdict = test_agy(&account).await?;
  if verdict.state == crate::agy::AgyState::Verify {
    let link = verdict.link.ok_or("AGY_NO_LINK")?;
    let url = crate::agy::link_for_account(&link, account.authuser_index);
    open_in_front(app_handle, &account, url).await?;
  }
  Ok(verdict.state)
}

#[tauri::command]
pub async fn get_agy_client_status() -> Result<crate::agy::AgyClientStatus, String> {
  Ok(crate::agy::client_status())
}

#[tauri::command]
pub async fn set_agy_custom_client(
  client_id: String,
  client_secret: String,
) -> Result<crate::agy::AgyClientStatus, String> {
  crate::agy::set_custom_client(&client_id, &client_secret)?;
  Ok(crate::agy::client_status())
}

static ANTIGRAVITY_RUNNING: AtomicBool = AtomicBool::new(false);
static ANTIGRAVITY_CANCEL: AtomicBool = AtomicBool::new(false);
/// Pause between accounts, so a run of many accounts does not look like a burst.
const ANTIGRAVITY_PACE: Duration = Duration::from_millis(1200);
/// A bulk appeal stops after this many failures in a row: Google refusing, or
/// the page having changed shape, is not something to keep hammering.
const MAX_CONSECUTIVE_ERRORS: usize = 3;

/// One account's line in a check or appeal run.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AntigravityRunItem {
  pub account_id: String,
  pub email: String,
  /// `None` when the account was read (or appealed); else why it was not.
  pub error: Option<String>,
  /// For an appeal: "submitted", "approved", "not_banned" or "skipped".
  pub outcome: Option<String>,
  /// For a check: why the account's agy session could not be tested.
  pub agy_error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AntigravityRun {
  pub items: Vec<AntigravityRunItem>,
  /// Every account, after the run, so the dashboard redraws from one source.
  pub accounts: Vec<GoogleAccount>,
  pub cancelled: bool,
  /// An appeal run that gave up after repeated failures.
  pub stopped_on_errors: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
struct AntigravityProgress {
  done: usize,
  total: usize,
  email: String,
}

/// Marks a run in progress; a second run, from another window or a double
/// click, is refused instead of doubling the traffic.
struct RunGuard;

impl RunGuard {
  fn acquire() -> Result<Self, String> {
    if ANTIGRAVITY_RUNNING.swap(true, Ordering::SeqCst) {
      return Err("ANTIGRAVITY_RUN_IN_PROGRESS".to_string());
    }
    ANTIGRAVITY_CANCEL.store(false, Ordering::SeqCst);
    Ok(Self)
  }
}

impl Drop for RunGuard {
  fn drop(&mut self) {
    ANTIGRAVITY_RUNNING.store(false, Ordering::SeqCst);
  }
}

/// Stop the running check or appeal run after the account in flight.
#[tauri::command]
pub async fn cancel_antigravity_run() -> Result<(), String> {
  ANTIGRAVITY_CANCEL.store(true, Ordering::SeqCst);
  Ok(())
}

/// The selected accounts, in profile then position order, so each profile's
/// cookies are read once.
fn accounts_in_run_order(account_ids: &[String]) -> Result<Vec<GoogleAccount>, String> {
  let mut accounts: Vec<GoogleAccount> = AccountManager::instance()
    .list()?
    .into_iter()
    .filter(|a| account_ids.contains(&a.id))
    .collect();
  accounts.sort_by(|a, b| {
    a.profile_id
      .cmp(&b.profile_id)
      .then(a.authuser_index.cmp(&b.authuser_index))
  });
  Ok(accounts)
}

/// A client carrying one profile's cookies, or why there is none. Proxied
/// profiles are skipped, as in Sync: their traffic must not leave the real IP.
async fn antigravity_client(profile_id: &str) -> Result<crate::antigravity::Client, String> {
  let uuid = uuid::Uuid::parse_str(profile_id).map_err(|_| "PROFILE_NOT_FOUND".to_string())?;
  let profile = ProfileManager::instance()
    .lookup_profile(&uuid)
    .map_err(|e| e.to_string())?
    .ok_or("PROFILE_NOT_FOUND")?;
  if profile.proxy_id.is_some() || profile.vpn_id.is_some() {
    return Err("PROXY_ROUTING_NOT_SUPPORTED".to_string());
  }
  crate::antigravity::Client::new(crate::antigravity::cookie_header(profile_id).await?)
}

/// Read each account's Antigravity standing from Google's appeal page and
/// update its status. An account that cannot be read keeps its status.
/// `stale_days`: how long "Appeal sent" waits before it becomes "Appeal stale".
#[tauri::command]
pub async fn check_antigravity(
  app_handle: tauri::AppHandle,
  account_ids: Vec<String>,
  stale_days: u32,
) -> Result<AntigravityRun, String> {
  use tauri::Emitter;
  let _guard = RunGuard::acquire()?;
  let accounts = accounts_in_run_order(&account_ids)?;
  let total = accounts.len();
  let mut items = Vec::new();
  let mut client: Option<(String, Result<crate::antigravity::Client, String>)> = None;
  let mut cancelled = false;
  // One session serves every profile its account is in, so it is tested once.
  let mut agy_tested = std::collections::HashSet::new();
  let has_agy_client = !crate::agy::clients().is_empty();

  for (i, account) in accounts.iter().enumerate() {
    if ANTIGRAVITY_CANCEL.load(Ordering::SeqCst) {
      cancelled = true;
      break;
    }
    let _ = app_handle.emit(
      "antigravity-progress",
      AntigravityProgress {
        done: i,
        total,
        email: account.email.clone(),
      },
    );
    if client.as_ref().map(|(p, _)| p) != Some(&account.profile_id) {
      client = Some((
        account.profile_id.clone(),
        antigravity_client(&account.profile_id).await,
      ));
    }
    let result = match client.as_mut().map(|(_, c)| c) {
      Some(Ok(c)) => check_one(c, account, stale_days).await,
      Some(Err(e)) => Err(e.clone()),
      None => Err("PROFILE_NOT_FOUND".to_string()),
    };
    note_needs_login(account, result.as_ref().err());
    // Only an account the appeal page just found not banned is tested.
    let not_banned = result
      .as_ref()
      .is_ok_and(|a| a.antigravity == AntigravityStatus::Normal)
      && routed_accounts().is_ok_and(|r| r.may_ask(Some(&account.email)));
    let agy_error =
      if not_banned && has_agy_client && agy_tested.insert(account.email.to_lowercase()) {
        crate::agy::check(&account.email, crate::proxy_manager::now_secs())
          .await
          .err()
      } else {
        None
      };
    items.push(AntigravityRunItem {
      account_id: account.id.clone(),
      email: account.email.clone(),
      error: result.err(),
      outcome: None,
      agy_error,
    });
    if i + 1 < total {
      tokio::time::sleep(ANTIGRAVITY_PACE).await;
    }
  }

  Ok(AntigravityRun {
    items,
    accounts: AccountManager::instance().list()?,
    cancelled,
    stopped_on_errors: false,
  })
}

/// Show an account the appeal page found signed out as logged out right away;
/// the next Sync makes it active again once it is logged in.
fn note_needs_login(account: &GoogleAccount, error: Option<&String>) {
  if error.is_some_and(|e| e == "NEEDS_LOGIN") {
    if let Err(e) = AccountManager::instance().mark_logged_out(&account.id) {
      log::warn!("Logged-out status not saved err=\"{e}\"");
    }
  }
}

async fn check_one(
  client: &mut crate::antigravity::Client,
  account: &GoogleAccount,
  stale_days: u32,
) -> Result<GoogleAccount, String> {
  let session = client.open(account.authuser_index, &account.email).await?;
  let eligibility = client.eligibility(&session, account.authuser_index).await?;
  let now = crate::proxy_manager::now_secs();
  let (status, sent) = crate::antigravity::status_after_check(
    account.antigravity,
    account.appeal_sent_at,
    eligibility,
    now,
    stale_days,
  );
  AccountManager::instance().apply_antigravity(&account.id, status, sent, now)
}

/// Appeal the selected accounts on Google's appeal page, Terms of Service
/// acknowledged (the user confirmed that for these accounts in Roster). Only a
/// suspended, never-appealed account on a Plus-or-higher plan is appealed; each
/// is re-checked first, so an account that is active again is never appealed.
#[tauri::command]
pub async fn submit_antigravity_appeals(
  app_handle: tauri::AppHandle,
  account_ids: Vec<String>,
) -> Result<AntigravityRun, String> {
  use tauri::Emitter;
  let _guard = RunGuard::acquire()?;
  let accounts = accounts_in_run_order(&account_ids)?;
  let total = accounts.len();
  let mut items = Vec::new();
  let mut client: Option<(String, Result<crate::antigravity::Client, String>)> = None;
  let mut cancelled = false;
  let mut stopped_on_errors = false;
  let mut errors_in_a_row = 0usize;

  for (i, account) in accounts.iter().enumerate() {
    if ANTIGRAVITY_CANCEL.load(Ordering::SeqCst) {
      cancelled = true;
      break;
    }
    if errors_in_a_row >= MAX_CONSECUTIVE_ERRORS {
      stopped_on_errors = true;
      break;
    }
    let _ = app_handle.emit(
      "antigravity-progress",
      AntigravityProgress {
        done: i,
        total,
        email: account.email.clone(),
      },
    );
    if !crate::antigravity::can_appeal(account.antigravity, account.plan.as_deref()) {
      items.push(AntigravityRunItem {
        account_id: account.id.clone(),
        email: account.email.clone(),
        error: None,
        outcome: Some("skipped".to_string()),
        agy_error: None,
      });
      continue;
    }
    if client.as_ref().map(|(p, _)| p) != Some(&account.profile_id) {
      client = Some((
        account.profile_id.clone(),
        antigravity_client(&account.profile_id).await,
      ));
    }
    let result = match client.as_mut().map(|(_, c)| c) {
      Some(Ok(c)) => appeal_one(c, account).await,
      Some(Err(e)) => Err(e.clone()),
      None => Err("PROFILE_NOT_FOUND".to_string()),
    };
    note_needs_login(account, result.as_ref().err());
    match &result {
      Ok(_) => errors_in_a_row = 0,
      Err(_) => errors_in_a_row += 1,
    }
    let (outcome, error) = match result {
      Ok(o) => (Some(o.to_string()), None),
      Err(e) => (None, Some(e)),
    };
    items.push(AntigravityRunItem {
      account_id: account.id.clone(),
      email: account.email.clone(),
      error,
      outcome,
      agy_error: None,
    });
    if i + 1 < total {
      tokio::time::sleep(ANTIGRAVITY_PACE).await;
    }
  }

  Ok(AntigravityRun {
    items,
    accounts: AccountManager::instance().list()?,
    cancelled,
    stopped_on_errors,
  })
}

async fn appeal_one(
  client: &mut crate::antigravity::Client,
  account: &GoogleAccount,
) -> Result<&'static str, String> {
  use crate::antigravity::{status_after_submit, Eligibility, SubmitOutcome};
  let session = client.open(account.authuser_index, &account.email).await?;
  let now = crate::proxy_manager::now_secs();
  if client.eligibility(&session, account.authuser_index).await? == Eligibility::NotBanned {
    AccountManager::instance().apply_antigravity(
      &account.id,
      AntigravityStatus::Normal,
      None,
      now,
    )?;
    return Ok("not_banned");
  }
  let outcome = client.submit(&session, account.authuser_index).await?;
  let (status, sent) = status_after_submit(outcome, now);
  AccountManager::instance().apply_antigravity(&account.id, status, sent, now)?;
  Ok(match outcome {
    SubmitOutcome::Submitted => "submitted",
    SubmitOutcome::Approved => "approved",
    SubmitOutcome::NotBanned => "not_banned",
  })
}

/// Record the account's Antigravity standing (set by the user). Returns every
/// account so the dashboard can redraw from one source.
#[tauri::command]
pub async fn set_antigravity_status(
  account_id: String,
  status: AntigravityStatus,
) -> Result<Vec<GoogleAccount>, String> {
  AccountManager::instance().set_antigravity_status(
    &account_id,
    status,
    crate::proxy_manager::now_secs(),
  )
}

fn find_account(account_id: &str) -> Result<GoogleAccount, String> {
  AccountManager::instance()
    .list()?
    .into_iter()
    .find(|a| a.id == account_id)
    .ok_or_else(|| "ACCOUNT_NOT_FOUND".to_string())
}

/// The slot profile holding the account's session.
fn account_profile(account: &GoogleAccount) -> Result<crate::profile::BrowserProfile, String> {
  let profile_uuid =
    uuid::Uuid::parse_str(&account.profile_id).map_err(|_| "PROFILE_NOT_FOUND".to_string())?;
  ProfileManager::instance()
    .lookup_profile(&profile_uuid)
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "PROFILE_NOT_FOUND".to_string())
}

/// Launch (or reuse) the account's slot profile at `url`. If the profile is
/// already running, Donut opens the URL as a new tab in that window.
async fn launch_account_profile(
  app_handle: tauri::AppHandle,
  account: &GoogleAccount,
  url: String,
) -> Result<(), String> {
  let profile = account_profile(account)?;
  crate::browser_runner::launch_browser_profile(app_handle, profile, Some(url), None)
    .await
    .map(|_| ())
}

/// Re-read one profile's accounts from disk and reconcile them into the store.
/// Returns that profile's accounts after the refresh.
#[tauri::command]
pub async fn refresh_profile(profile_id: String) -> Result<Vec<GoogleAccount>, String> {
  let entries = read_profile_preferences(&profile_id);
  AccountManager::instance().apply_profile_refresh(
    &profile_id,
    &entries,
    crate::proxy_manager::now_secs(),
  )
}

/// Refresh every profile Roster tracks accounts for, and return all accounts.
/// Offline file reads, so there is no need to bound concurrency here; the
/// bounded, session-warming launch refresh is a separate path.
#[tauri::command]
pub async fn refresh_all_accounts() -> Result<Vec<GoogleAccount>, String> {
  let manager = AccountManager::instance();
  let now = crate::proxy_manager::now_secs();
  for (profile_id, _count) in manager.usage_by_profile()? {
    let entries = read_profile_preferences(&profile_id);
    manager.apply_profile_refresh(&profile_id, &entries, now)?;
  }
  manager.list()
}

/// Export the selected accounts and the slot profiles holding them to one
/// password-protected `.roster` file. Returns how many accounts were written.
///
/// Each distinct profile is exported with Donut's portable export (session data
/// included), then everything is sealed with `roster_pack`. Import is additive,
/// so moving to another machine brings these accounts in alongside whatever is
/// there; to keep a session off two machines at once, stop using the exported
/// accounts here after the move.
#[tauri::command]
pub async fn export_accounts(
  account_ids: Vec<String>,
  destination: String,
  password: String,
) -> Result<usize, String> {
  if password.is_empty() {
    return Err("PASSWORD_REQUIRED".to_string());
  }
  let selected: Vec<GoogleAccount> = AccountManager::instance()
    .list()?
    .into_iter()
    .filter(|a| account_ids.contains(&a.id))
    .collect();
  if selected.is_empty() {
    return Err("NO_ACCOUNTS_SELECTED".to_string());
  }

  let mut profile_ids: Vec<String> = selected.iter().map(|a| a.profile_id.clone()).collect();
  profile_ids.sort();
  profile_ids.dedup();

  // A profile archive holds live session cookies, so it must never land in the
  // world-readable shared temp dir under a predictable name. A private TempDir
  // is 0700 on Unix and drops (deleting its contents) on every exit path.
  let workdir = tempfile::Builder::new()
    .prefix("roster-export-")
    .tempdir()
    .map_err(|e| e.to_string())?;

  let mut profiles = Vec::new();
  for pid in &profile_ids {
    let tmp = workdir.path().join(format!("{pid}.donutprofile"));
    let tmp_str = tmp.to_string_lossy().to_string();
    let manifest =
      crate::profile::portable::export_profile(pid.clone(), tmp_str, Some(true)).await?;
    let archive = std::fs::read(&tmp).map_err(|e| e.to_string())?;
    profiles.push(ProfileBlob {
      profile_id: pid.clone(),
      name: manifest.profile_name,
      archive,
    });
  }

  let bundle = RosterBundle::new(selected, profiles);
  let count = bundle.accounts.len();
  let file = pack(&bundle, &password)?;
  std::fs::write(&destination, file).map_err(|e| e.to_string())?;
  Ok(count)
}

/// Import accounts and their profiles from a `.roster` file. The password is
/// verified (and the file decrypted whole) before anything is written, so a
/// wrong password or a corrupt file changes nothing. Additive: imported
/// profiles are created fresh and the accounts repointed at them. Returns how
/// many accounts were imported.
#[tauri::command]
pub async fn import_accounts(path: String, password: String) -> Result<usize, String> {
  let file = std::fs::read(&path).map_err(|e| e.to_string())?;
  // Fails here on a wrong password or tampering, before any profile is created.
  let bundle = unpack(&file, &password)?;

  // Session-bearing archives are staged in a private 0700 dir, not shared temp,
  // and the dir is removed on every exit path when it drops.
  let workdir = tempfile::Builder::new()
    .prefix("roster-import-")
    .tempdir()
    .map_err(|e| e.to_string())?;

  let mut id_map = std::collections::HashMap::new();
  for (index, blob) in bundle.profiles.iter().enumerate() {
    // The filename is an index, never `blob.profile_id`: that string comes from
    // the imported file and could carry `../` to escape the staging dir.
    let tmp = workdir.path().join(format!("{index}.donutprofile"));
    std::fs::write(&tmp, &blob.archive).map_err(|e| e.to_string())?;
    let new_profile = crate::profile::portable::import_profile_archive(
      tmp.to_string_lossy().to_string(),
      Some(blob.name.clone()),
    )
    .await?;
    id_map.insert(blob.profile_id.clone(), new_profile.id.to_string());
  }

  let accounts = remap_imported_accounts(&bundle.accounts, &id_map);
  let count = accounts.len();
  AccountManager::instance().add_accounts(accounts)?;
  Ok(count)
}
