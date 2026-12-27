//! Antigravity ("agy") sessions imported from 9router and similar tools, and
//! the one question only they can answer: does Google want this account
//! verified before Antigravity works again?
//!
//! Google's appeal page (`antigravity.rs`) tells banned from not banned, but not
//! "verify your account". That answer, and the link to do it, only come from the
//! API Antigravity itself uses, so this module calls it with the account's own
//! session. Using that session outside Antigravity is a reported suspension
//! trigger, so it is only done when the user asks for a check, one account at a
//! time, and only for accounts the appeal page has just found not banned.
//!
//! Only the email, refresh token and project id are kept, sealed with this
//! installation's vault key. Tokens never reach the frontend or a log, and are
//! never revoked: the tool they came from uses the same session.
//!
//! shortcut: `v1internal` is not a public API. An answer this module does not
//! know is an error that keeps the previous state, never a wrong state.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const LOAD_URL: &str = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const GENERATE_URL: &str = "https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent";
const UA: &str = "antigravity/hub/2.33.0 darwin/arm64";
const MODEL: &str = "gemini-3-flash";

const SESSIONS_MAGIC: &[u8; 6] = b"RSAGY\x01";
const CLIENT_MAGIC: &[u8; 6] = b"RSAGC\x01";
/// Written by build.rs; empty when the app was built without a client.
const BUNDLED_CLIENTS: &str = include_str!(concat!(env!("OUT_DIR"), "/agy_clients.json"));

/// What the last test of a session said.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum AgyState {
  /// Imported, never tested.
  #[default]
  Unknown,
  Ok,
  /// Google wants the account verified by its owner.
  Verify,
  Banned,
  /// Out of quota for now.
  Limited,
  /// The session has ended; a fresh export is needed.
  Login,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgySession {
  pub email: String,
  pub refresh_token: String,
  #[serde(default)]
  pub project_id: Option<String>,
  #[serde(default)]
  pub state: AgyState,
  #[serde(default)]
  pub checked_at: Option<u64>,
}

/// A session as the frontend sees it: no token.
#[derive(Debug, Clone, Serialize)]
pub struct AgySessionInfo {
  pub email: String,
  pub state: AgyState,
  pub checked_at: Option<u64>,
}

impl From<&AgySession> for AgySessionInfo {
  fn from(s: &AgySession) -> Self {
    Self {
      email: s.email.clone(),
      state: s.state,
      checked_at: s.checked_at,
    }
  }
}

/// One session as read from a file, before its owner is known for sure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileSession {
  pub refresh_token: String,
  pub email: Option<String>,
  pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyClient {
  #[serde(rename = "clientId")]
  pub client_id: String,
  #[serde(rename = "clientSecret")]
  pub client_secret: String,
  #[serde(default)]
  pub track: Option<String>,
}

// --- Reading a file -----------------------------------------------------------

/// A Google refresh token: `1//` then URL-safe characters.
fn is_google_refresh_token(token: &str) -> bool {
  token.strip_prefix("1//").is_some_and(|rest| {
    !rest.is_empty()
      && rest
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
  })
}

fn text_field<'a>(object: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
  keys
    .iter()
    .find_map(|k| object.get(*k).and_then(Value::as_str))
    .map(str::trim)
    .filter(|s| !s.is_empty())
}

fn add_token(out: &mut Vec<FileSession>, raw: &str, email: Option<&str>, project_id: Option<&str>) {
  let mut parts = raw.trim().split('|');
  let token = parts.next().unwrap_or_default();
  if !is_google_refresh_token(token) || out.iter().any(|s| s.refresh_token == token) {
    return;
  }
  let project = project_id
    .or_else(|| parts.next())
    .filter(|p| !p.is_empty());
  out.push(FileSession {
    refresh_token: token.to_string(),
    email: email.filter(|e| e.contains('@')).map(str::to_lowercase),
    project_id: project.map(str::to_string),
  });
}

fn walk(out: &mut Vec<FileSession>, value: &Value, email: Option<&str>, project: Option<&str>) {
  match value {
    Value::Array(items) => items.iter().for_each(|v| walk(out, v, email, project)),
    Value::Object(object) => {
      // Gemini and Vertex tokens look the same but belong to another client.
      if let Some(label) = text_field(object, &["platform", "provider", "type"]) {
        let label = label.to_lowercase();
        let other_google = label.contains("gemini") || label.contains("vertex");
        if other_google && !label.contains("antigravity") && !label.contains("agy") {
          return;
        }
      }
      let email = text_field(object, &["email"]).or(email);
      let project = text_field(object, &["projectId", "project_id"]).or(project);
      if let Some(token) = text_field(object, &["refreshToken", "refresh_token"]) {
        add_token(out, token, email, project);
        return;
      }
      object.values().for_each(|v| walk(out, v, email, project));
    }
    _ => {}
  }
}

/// Every Google session in an export of OmniRoute, 9router, sub2api or
/// Antigravity-Manager, in the template, or in a plain list of tokens. Anything
/// that is not a Google refresh token is passed over and never kept.
pub fn parse_sessions(text: &str) -> Result<Vec<FileSession>, String> {
  let text = text.trim_start_matches('\u{feff}');
  let mut out = Vec::new();
  match serde_json::from_str::<Value>(text) {
    Ok(value) => walk(&mut out, &value, None, None),
    Err(_) => text
      .lines()
      .for_each(|line| add_token(&mut out, line, None, None)),
  }
  if out.is_empty() {
    return Err("AGY_NO_SESSIONS".to_string());
  }
  Ok(out)
}

/// Read a chosen file. A database is told apart from a file with no sessions,
/// because the way out differs: export JSON instead.
pub fn read_file(path: &str) -> Result<String, String> {
  let bytes = std::fs::read(path).map_err(|_| "AGY_FILE_UNREADABLE".to_string())?;
  if bytes.starts_with(b"SQLite format 3") {
    return Err("AGY_FILE_IS_DATABASE".to_string());
  }
  String::from_utf8(bytes).map_err(|_| "AGY_NO_SESSIONS".to_string())
}

// --- Clients ------------------------------------------------------------------

fn parse_clients(text: &str) -> Vec<AgyClient> {
  serde_json::from_str::<Vec<AgyClient>>(text)
    .unwrap_or_default()
    .into_iter()
    .filter(|c| !c.client_id.is_empty() && !c.client_secret.is_empty())
    .collect()
}

fn custom_client_file() -> PathBuf {
  crate::app_dirs::settings_dir().join("agy_client.dat")
}

fn bundled_clients() -> Vec<AgyClient> {
  let clients = parse_clients(BUNDLED_CLIENTS);
  if !clients.is_empty() || !cfg!(debug_assertions) {
    return clients;
  }
  // A development build finds a file added after build.rs last ran.
  std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../agy-clients.json"))
    .map(|text| parse_clients(&text))
    .unwrap_or_default()
}

fn custom_clients() -> Vec<AgyClient> {
  match crate::vault::open(&custom_client_file(), CLIENT_MAGIC) {
    Ok(Some(text)) => parse_clients(&text),
    Ok(None) => Vec::new(),
    Err(e) => {
      log::warn!("Custom agy client not read err=\"{e}\"");
      Vec::new()
    }
  }
}

/// The user's own client first, then the ones the app was built with. Google
/// only accepts a token from the client that issued it, so they are all tried.
pub fn clients() -> Vec<AgyClient> {
  let mut all = custom_clients();
  all.extend(bundled_clients());
  all
}

#[derive(Debug, Clone, Serialize)]
pub struct AgyClientStatus {
  pub bundled: bool,
  pub custom: bool,
}

pub fn client_status() -> AgyClientStatus {
  AgyClientStatus {
    bundled: !bundled_clients().is_empty(),
    custom: !custom_clients().is_empty(),
  }
}

/// Keep a custom client, or forget it when both fields are empty.
pub fn set_custom_client(client_id: &str, client_secret: &str) -> Result<(), String> {
  let (id, secret) = (client_id.trim(), client_secret.trim());
  let file = custom_client_file();
  if id.is_empty() && secret.is_empty() {
    return match std::fs::remove_file(&file) {
      Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
      _ => Ok(()),
    };
  }
  if secret.is_empty() || !id.ends_with(".apps.googleusercontent.com") {
    return Err("AGY_CLIENT_INVALID".to_string());
  }
  let client = AgyClient {
    client_id: id.to_string(),
    client_secret: secret.to_string(),
    track: None,
  };
  let text = serde_json::to_string(&[client]).map_err(|e| e.to_string())?;
  crate::vault::seal(&file, CLIENT_MAGIC, &text)
}

// --- Store --------------------------------------------------------------------

static STORE_LOCK: Mutex<()> = Mutex::new(());

fn sessions_file() -> PathBuf {
  crate::app_dirs::settings_dir().join("agy_sessions.dat")
}

fn load() -> Result<Vec<AgySession>, String> {
  match crate::vault::open(&sessions_file(), SESSIONS_MAGIC)? {
    Some(text) => serde_json::from_str(&text).map_err(|e| e.to_string()),
    None => Ok(Vec::new()),
  }
}

/// Change the stored sessions under the lock and write them back.
fn update<T>(change: impl FnOnce(&mut Vec<AgySession>) -> T) -> Result<T, String> {
  let _g = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
  let mut sessions = load()?;
  let result = change(&mut sessions);
  let text = serde_json::to_string(&sessions).map_err(|e| e.to_string())?;
  crate::vault::seal(&sessions_file(), SESSIONS_MAGIC, &text)?;
  Ok(result)
}

pub fn list() -> Result<Vec<AgySession>, String> {
  let _g = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
  load()
}

pub fn list_info() -> Result<Vec<AgySessionInfo>, String> {
  Ok(list()?.iter().map(AgySessionInfo::from).collect())
}

pub fn find(email: &str) -> Result<Option<AgySession>, String> {
  Ok(
    list()?
      .into_iter()
      .find(|s| s.email.eq_ignore_ascii_case(email)),
  )
}

/// Forget a session here. It stays valid for the tool it came from.
pub fn remove(email: &str) -> Result<(), String> {
  if find(email)?.is_none() {
    return Ok(());
  }
  update(|sessions| sessions.retain(|s| !s.email.eq_ignore_ascii_case(email)))
}

/// Add sessions, one per email. A newer token replaces the old one, and an
/// "ended" state goes with the token it was about. Returns (added, updated).
fn merge(sessions: &mut Vec<AgySession>, incoming: Vec<AgySession>) -> (usize, usize) {
  let (mut added, mut updated) = (0, 0);
  for new in incoming {
    match sessions.iter_mut().find(|s| s.email == new.email) {
      Some(old) => {
        if old.refresh_token != new.refresh_token && old.state == AgyState::Login {
          old.state = AgyState::Unknown;
        }
        old.refresh_token = new.refresh_token;
        old.project_id = new.project_id.or(old.project_id.take());
        updated += 1;
      }
      None => {
        sessions.push(new);
        added += 1;
      }
    }
  }
  (added, updated)
}

/// Which accounts Google may be asked about. Requests here leave from the real
/// IP, so an account in a proxied or VPN profile must not be among them.
#[derive(Debug, Clone, Default)]
pub struct RoutedAccounts {
  /// Lower-case emails known to be in direct profiles only.
  pub direct_only: std::collections::HashSet<String>,
  /// Whether any profile uses a proxy or VPN.
  pub any: bool,
}

impl RoutedAccounts {
  /// Sync skips routed profiles, so an account Roster does not know, or a token
  /// with no email, may well be in one: with any such profile it is refused.
  ///
  /// shortcut: an email named by the file is believed, since only Google could
  /// confirm it. Upgrade: send these requests through the profile's proxy.
  pub fn may_ask(&self, email: Option<&str>) -> bool {
    !self.any || email.is_some_and(|e| self.direct_only.contains(&e.to_lowercase()))
  }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct AgyImport {
  pub added: usize,
  pub updated: usize,
  /// Ended tokens with no email: nobody can tell whose they are.
  pub unknown_owner: usize,
  /// Tokens another application issued.
  pub not_agy: usize,
  /// Could not ask Google whose token it is (network, or no client installed).
  pub unread: usize,
  /// No email, and asking Google could expose a proxied account's real IP.
  pub needs_email: usize,
  pub sessions: Vec<AgySessionInfo>,
}

/// Store the sessions of a file. A session that names its owner is stored as it
/// is; Google is only asked about the ones without an email, or about several
/// tokens claiming the same one, where the first that still works is kept.
pub async fn import(found: Vec<FileSession>, routed: &RoutedAccounts) -> Result<AgyImport, String> {
  let clients = clients();
  let http = http_client()?;
  let mut result = AgyImport::default();
  let mut keep: Vec<AgySession> = Vec::new();
  let mut fallback: Vec<AgySession> = Vec::new();
  let repeated = |email: &str| {
    found
      .iter()
      .filter(|s| s.email.as_deref() == Some(email))
      .count()
      > 1
  };
  let session = |file: &FileSession, email: String| AgySession {
    email,
    refresh_token: file.refresh_token.clone(),
    project_id: file.project_id.clone(),
    state: AgyState::Unknown,
    checked_at: None,
  };

  for file in &found {
    if let Some(email) = file.email.as_deref().filter(|e| !repeated(e)) {
      keep.push(session(file, email.to_string()));
      continue;
    }
    if !routed.may_ask(file.email.as_deref()) {
      match &file.email {
        Some(email) => fallback.push(session(file, email.clone())),
        None => result.needs_email += 1,
      }
      continue;
    }
    match exchange(&http, &clients, &file.refresh_token).await {
      Exchange::Token { email, .. } => match email.or_else(|| file.email.clone()) {
        Some(email) => keep.push(session(file, email)),
        None => result.unknown_owner += 1,
      },
      Exchange::NotAgy => result.not_agy += 1,
      other => match &file.email {
        Some(email) => fallback.push(session(file, email.clone())),
        None if matches!(other, Exchange::Login) => result.unknown_owner += 1,
        None => result.unread += 1,
      },
    }
  }
  let mut unique: Vec<AgySession> = Vec::new();
  for s in keep.into_iter().chain(fallback) {
    if !unique.iter().any(|u| u.email == s.email) {
      unique.push(s);
    }
  }
  if !unique.is_empty() {
    (result.added, result.updated) = update(|sessions| merge(sessions, unique))?;
  }
  result.sessions = list_info()?;
  Ok(result)
}

// --- Google's answers -----------------------------------------------------------

/// The verification link, only if it is Google's own sign-in host over HTTPS.
pub fn safe_link(link: &str) -> Option<url::Url> {
  let url = url::Url::parse(link).ok()?;
  (url.scheme() == "https"
    && url.host_str() == Some("accounts.google.com")
    && url.port().is_none()
    && url.username().is_empty()
    && url.password().is_none())
  .then_some(url)
}

/// The link for the account at `authuser_index` in its profile. Google sends it
/// with an empty `authuser`, which would open the profile's first account.
pub fn link_for_account(link: &url::Url, authuser_index: usize) -> String {
  let others: Vec<(String, String)> = link
    .query_pairs()
    .filter(|(k, _)| k != "authuser")
    .map(|(k, v)| (k.into_owned(), v.into_owned()))
    .collect();
  let mut url = link.clone();
  url
    .query_pairs_mut()
    .clear()
    .extend_pairs(others)
    .append_pair("authuser", &authuser_index.to_string());
  url.to_string()
}

/// What a test found out. `Err` is an answer that says nothing about the
/// account (network, server error, unknown model), so the old state stays.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
  pub state: AgyState,
  pub link: Option<url::Url>,
}

impl From<AgyState> for Verdict {
  fn from(state: AgyState) -> Self {
    Self { state, link: None }
  }
}

pub fn read_verdict(status: u16, body: &Value) -> Result<Verdict, String> {
  if status == 200 {
    return Ok(AgyState::Ok.into());
  }
  let error = &body["error"];
  let message = error["message"].as_str().unwrap_or_default().to_lowercase();
  let none = Vec::new();
  let details = error["details"].as_array().unwrap_or(&none);
  let info = details
    .iter()
    .find(|d| d["reason"] == "VALIDATION_REQUIRED");
  if info.is_some() || message.contains("verify your account") {
    let from_help = || {
      details
        .iter()
        .filter(|d| {
          d["@type"]
            .as_str()
            .is_some_and(|t| t.ends_with("google.rpc.Help"))
        })
        .filter_map(|d| d["links"].as_array())
        .flatten()
        .find(|l| {
          l["description"]
            .as_str()
            .is_some_and(|d| d.to_lowercase().contains("verify"))
        })
        .and_then(|l| l["url"].as_str())
    };
    let link = info
      .and_then(|d| d["metadata"]["validation_url"].as_str())
      .or_else(from_help)
      .and_then(safe_link);
    return Ok(Verdict {
      state: AgyState::Verify,
      link,
    });
  }
  if message.contains("terms of service") {
    return Ok(AgyState::Banned.into());
  }
  if status == 429 {
    return Ok(AgyState::Limited.into());
  }
  Err(format!("AGY_CHECK_FAILED_HTTP_{status}"))
}

/// The email inside an `id_token` Google just sent over TLS.
fn email_of(id_token: &str) -> Option<String> {
  let payload = id_token.split('.').nth(1)?;
  let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
    .decode(payload.trim_end_matches('='))
    .ok()?;
  let claims: Value = serde_json::from_slice(&bytes).ok()?;
  claims["email"].as_str().map(str::to_lowercase)
}

enum Exchange {
  Token {
    access_token: String,
    email: Option<String>,
    track: Option<String>,
  },
  /// `invalid_grant`: the session has ended.
  Login,
  /// No client here issued this token.
  NotAgy,
  Failed(String),
}

fn http_client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .timeout(Duration::from_secs(30))
    .build()
    .map_err(|e| e.to_string())
}

async fn exchange(http: &reqwest::Client, clients: &[AgyClient], refresh_token: &str) -> Exchange {
  if clients.is_empty() {
    return Exchange::Failed("AGY_CLIENT_MISSING".to_string());
  }
  for client in clients {
    let form = [
      ("client_id", client.client_id.as_str()),
      ("client_secret", client.client_secret.as_str()),
      ("refresh_token", refresh_token),
      ("grant_type", "refresh_token"),
    ]
    .map(|(k, v)| format!("{k}={}", urlencoding::encode(v)))
    .join("&");
    let sent = http
      .post(TOKEN_URL)
      .header("Content-Type", "application/x-www-form-urlencoded")
      .body(form)
      .send()
      .await;
    let Ok(resp) = sent else {
      return Exchange::Failed("AGY_NETWORK".to_string());
    };
    let status = resp.status().as_u16();
    let body: Value = resp.json().await.unwrap_or_default();
    if let Some(token) = body["access_token"].as_str() {
      return Exchange::Token {
        access_token: token.to_string(),
        email: body["id_token"].as_str().and_then(email_of),
        track: client.track.clone(),
      };
    }
    match body["error"].as_str() {
      Some("invalid_grant") => return Exchange::Login,
      Some("unauthorized_client") => {}
      Some("invalid_client") => return Exchange::Failed("AGY_CLIENT_REJECTED".to_string()),
      _ => return Exchange::Failed(format!("AGY_CHECK_FAILED_HTTP_{status}")),
    }
  }
  Exchange::NotAgy
}

async fn post(
  http: &reqwest::Client,
  url: &str,
  token: &str,
  track: Option<&str>,
  body: &Value,
) -> Result<(u16, Value), String> {
  let mut request = http
    .post(url)
    .bearer_auth(token)
    .header("User-Agent", UA)
    .json(body);
  if let Some(track) = track {
    request = request.header("X-Aicode-Account-Track", track);
  }
  // The error is not passed on: reqwest puts the URL in it, and nothing else useful.
  let resp = request
    .send()
    .await
    .map_err(|_| "AGY_NETWORK".to_string())?;
  let status = resp.status().as_u16();
  Ok((status, resp.json().await.unwrap_or_default()))
}

async fn test_session(session: &AgySession) -> Result<Verdict, String> {
  let http = http_client()?;
  let (token, track) = match exchange(&http, &clients(), &session.refresh_token).await {
    Exchange::Token {
      access_token,
      email,
      track,
    } => {
      if email.as_deref().is_some_and(|e| e != session.email) {
        // The file named the wrong owner. Testing on would report one
        // account's state as another's, and maybe touch a banned one.
        return Err("AGY_WRONG_OWNER".to_string());
      }
      (access_token, track)
    }
    Exchange::Login => return Ok(AgyState::Login.into()),
    Exchange::NotAgy => return Err("AGY_NOT_AGY".to_string()),
    Exchange::Failed(e) => return Err(e),
  };
  let track = track.as_deref();

  let (status, body) = post(
    &http,
    LOAD_URL,
    &token,
    track,
    &json!({ "metadata": { "ideType": 9, "platform": 3, "pluginType": 2 }, "mode": 1 }),
  )
  .await?;
  if status != 200 {
    // Google often says it here already, which saves the second request.
    if let Ok(verdict) = read_verdict(status, &body) {
      return Ok(verdict);
    }
  }
  let project = body["cloudaicompanionProject"]
    .as_str()
    .map(str::to_string)
    .or_else(|| session.project_id.clone());

  let (status, body) = post(
    &http,
    GENERATE_URL,
    &token,
    track,
    &json!({
      "project": project,
      "model": MODEL,
      "userAgent": "antigravity",
      "requestId": format!("agent-{}", uuid::Uuid::new_v4()),
      "request": {
        "contents": [{ "role": "user", "parts": [{ "text": "hi" }] }],
        "generationConfig": { "maxOutputTokens": 5 },
      },
    }),
  )
  .await?;
  read_verdict(status, &body)
}

/// Test the session of `email` and record the state. `None` when there is no
/// session for it. A failed test leaves the recorded state alone; a token that
/// turns out not to be this account's Antigravity session is dropped.
pub async fn check(email: &str, now: u64) -> Result<Option<Verdict>, String> {
  let Some(session) = find(email)? else {
    return Ok(None);
  };
  let result = test_session(&session).await;
  match &result {
    Ok(verdict) => update(|sessions| {
      if let Some(s) = sessions.iter_mut().find(|s| s.email == session.email) {
        s.state = verdict.state;
        s.checked_at = Some(now);
      }
    })?,
    Err(e) if e == "AGY_WRONG_OWNER" || e == "AGY_NOT_AGY" => remove(&session.email)?,
    Err(_) => {}
  }
  result.map(Some)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn emails(found: &[FileSession]) -> Vec<Option<&str>> {
    found.iter().map(|s| s.email.as_deref()).collect()
  }

  #[test]
  fn reads_only_the_antigravity_sessions_of_a_9router_backup() {
    let text = r#"{
      "settings": {"password": "x"},
      "apiKeys": [{"key": "sk-1"}],
      "providerConnections": [
        {"provider":"antigravity","email":" Andi@Gmail.com ","refreshToken":"1//aa-_1","projectId":"p1","accessToken":"ya29"},
        {"provider":"gemini-cli","email":"budi@gmail.com","refreshToken":"1//bb"},
        {"provider":"claude","email":"cici@gmail.com","refreshToken":"sk-ant-ort01-x"},
        {"provider":"antigravity","email":"dodi@gmail.com"}
      ]
    }"#;
    let got = parse_sessions(text).unwrap();
    assert_eq!(
      got,
      vec![FileSession {
        refresh_token: "1//aa-_1".into(),
        email: Some("andi@gmail.com".into()),
        project_id: Some("p1".into()),
      }]
    );
  }

  #[test]
  fn reads_the_other_formats() {
    let sub2api = r#"{"accounts":[{"platform":"antigravity","type":"oauth","credentials":{"refresh_token":"1//s","email":"s@gmail.com"}},
      {"platform":"gemini","type":"oauth","credentials":{"refresh_token":"1//g"}}]}"#;
    assert_eq!(
      emails(&parse_sessions(sub2api).unwrap()),
      [Some("s@gmail.com")]
    );
    let manager = r#"{"accounts":[{"email":"m@gmail.com","refresh_token":"1//m"}]}"#;
    assert_eq!(
      emails(&parse_sessions(manager).unwrap()),
      [Some("m@gmail.com")]
    );
    let template = r#"[{"email":"","refresh_token":"1//t"}]"#;
    assert_eq!(emails(&parse_sessions(template).unwrap()), [None]);
    let lines = parse_sessions("1//a|proj\r\n\r\n1//b\n1//a\nnot a token").unwrap();
    assert_eq!(lines.len(), 2, "a repeated token counts once");
    assert_eq!(lines[0].project_id.as_deref(), Some("proj"));
  }

  #[test]
  fn a_file_without_sessions_is_refused() {
    for text in ["", "{}", "hello", r#"[{"refresh_token":"1//..."}]"#] {
      assert_eq!(parse_sessions(text), Err("AGY_NO_SESSIONS".to_string()));
    }
  }

  fn session(email: &str, token: &str, state: AgyState) -> AgySession {
    AgySession {
      email: email.into(),
      refresh_token: token.into(),
      project_id: Some("p".into()),
      state,
      checked_at: None,
    }
  }

  #[test]
  fn importing_again_updates_the_token_and_never_doubles_an_account() {
    let mut stored = vec![
      session("a@gmail.com", "1//old", AgyState::Login),
      session("b@gmail.com", "1//b", AgyState::Verify),
    ];
    let mut newer = session("a@gmail.com", "1//new", AgyState::Unknown);
    newer.project_id = None;
    let counts = merge(
      &mut stored,
      vec![
        newer,
        session("b@gmail.com", "1//b", AgyState::Unknown),
        session("c@gmail.com", "1//c", AgyState::Unknown),
      ],
    );
    assert_eq!(counts, (1, 2));
    assert_eq!(stored.len(), 3);
    assert_eq!(stored[0].refresh_token, "1//new");
    assert_eq!(
      stored[0].state,
      AgyState::Unknown,
      "a new token has not ended"
    );
    assert_eq!(stored[0].project_id.as_deref(), Some("p"));
    assert_eq!(stored[1].state, AgyState::Verify, "a known state is kept");
  }

  fn verify_body(url: &str) -> Value {
    json!({"error": {"code": 403, "message": "Verify your account to continue.", "details": [
      {"@type": "type.googleapis.com/google.rpc.Help", "links": [{"description": "Verify your account", "url": url}]},
      {"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "VALIDATION_REQUIRED", "metadata": {"validation_url": url}}
    ]}})
  }

  #[test]
  fn reads_every_answer() {
    let state = |status, body: Value| read_verdict(status, &body).map(|v| v.state);
    assert_eq!(state(200, json!({})), Ok(AgyState::Ok));
    assert_eq!(state(429, json!({})), Ok(AgyState::Limited));
    assert_eq!(
      state(
        403,
        json!({"error": {"message": "This service has been disabled in this account for violation of Terms of Service."}})
      ),
      Ok(AgyState::Banned)
    );
    assert!(state(403, json!({"error": {"message": "other"}})).is_err());
    assert!(state(500, Value::Null).is_err());

    let url = "https://accounts.google.com/v3/signin/continue?plt=a%2Bb&authuser=";
    let verdict = read_verdict(403, &verify_body(url)).unwrap();
    assert_eq!(verdict.state, AgyState::Verify);
    assert!(verdict.link.is_some());

    let mut help_only = verify_body(url);
    help_only["error"]["details"].as_array_mut().unwrap().pop();
    assert!(read_verdict(403, &help_only).unwrap().link.is_some());

    let bad = read_verdict(
      403,
      &verify_body("https://accounts.google.com.evil.example/x"),
    );
    assert_eq!(
      bad.unwrap().link,
      None,
      "still needs verifying, link refused"
    );
  }

  #[test]
  fn only_googles_sign_in_host_is_opened() {
    assert!(safe_link("https://accounts.google.com/x").is_some());
    for bad in [
      "http://accounts.google.com/x",
      "https://accounts.google.com:8443/x",
      "https://user@accounts.google.com/x",
      "https://google.com/x",
      "javascript:alert(1)",
      "",
    ] {
      assert!(safe_link(bad).is_none(), "{bad}");
    }
  }

  #[test]
  fn the_link_opens_as_the_right_account() {
    let link = safe_link("https://accounts.google.com/c?plt=a%2Bb&authuser=&x=1").unwrap();
    assert_eq!(
      link_for_account(&link, 4),
      "https://accounts.google.com/c?plt=a%2Bb&x=1&authuser=4"
    );
  }

  #[test]
  fn reads_the_owner_from_the_id_token() {
    let claims =
      base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"email":"Andi@gmail.com"}"#);
    assert_eq!(
      email_of(&format!("h.{claims}.s")).as_deref(),
      Some("andi@gmail.com")
    );
    assert_eq!(email_of("garbage"), None);
  }

  #[test]
  fn google_is_not_asked_about_accounts_behind_a_proxy() {
    let direct = RoutedAccounts::default();
    assert!(direct.may_ask(Some("a@gmail.com")) && direct.may_ask(None));
    let routed = RoutedAccounts {
      direct_only: ["a@gmail.com".to_string()].into(),
      any: true,
    };
    assert!(routed.may_ask(Some("A@gmail.com")));
    assert!(
      !routed.may_ask(Some("b@gmail.com")),
      "not known to be direct"
    );
    assert!(!routed.may_ask(None), "it could be a proxied account's");
  }

  #[test]
  fn clients_without_a_secret_are_not_used() {
    let text = r#"[{"nama":"consumer","clientId":"a","clientSecret":"b"},{"clientId":"c","clientSecret":""}]"#;
    assert_eq!(parse_clients(text).len(), 1);
    assert!(parse_clients("").is_empty());
  }
}
