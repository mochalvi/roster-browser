//! Antigravity standing, read from and appealed through Google's own appeal
//! page, `antigravity.google.com/u/<n>/appeal`.
//!
//! Roster makes the same two web calls that page makes, with the profile's
//! browser session: `GetAppealEligibility` (is this account suspended?) and
//! `SubmitAppeal`. It never touches Antigravity's OAuth API, whose use from a
//! third-party tool is itself a documented suspension trigger.
//!
//! shortcut: these are undocumented web RPCs (batchexecute), found in the page's
//! own JavaScript. Every parser here answers `None` on anything unexpected, so a
//! reshaped page leaves an account's status as it was (shown as unconfirmed)
//! rather than writing a wrong one. Upgrade: an official API, if Google ships one.

use std::time::Duration;

use crate::account_manager::AntigravityStatus;

const HOST: &str = "antigravity.google.com";
const ELIGIBILITY_RPC: &str = "x1XYxc";
const SUBMIT_RPC: &str = "UA1Goc";
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
  (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";
const DAY_SECS: u64 = 86_400;

/// What `GetAppealEligibility` says about an account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Eligibility {
  NotBanned,
  Restricted,
}

/// What `SubmitAppeal` answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubmitOutcome {
  /// Accepted for review.
  Submitted,
  /// The account was not suspended after all.
  NotBanned,
  /// Approved on the spot.
  Approved,
}

/// The tokens the appeal page carries for its own RPCs, plus the email it is
/// signed in as (to make sure `/u/<n>` is the account we think it is).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageSession {
  pub email: Option<String>,
  pub at: String,
  pub sid: String,
  pub bl: String,
  /// e.g. `/u/3/_/GoogleAntigravity/`
  pub rpc_base: String,
}

pub fn appeal_page_url(authuser_index: usize) -> String {
  format!("https://{HOST}/u/{authuser_index}/appeal?hl=en")
}

/// One string value from the page's `WIZ_global_data`, JSON-unescaped.
fn wiz_value(html: &str, key: &str) -> Option<String> {
  let marker = format!("\"{key}\":\"");
  let start = html.find(&marker)? + marker.len();
  let rest = &html[start..];
  let mut end = None;
  let mut escaped = false;
  for (i, c) in rest.char_indices() {
    match c {
      _ if escaped => escaped = false,
      '\\' => escaped = true,
      '"' => {
        end = Some(i);
        break;
      }
      _ => {}
    }
  }
  serde_json::from_str::<String>(&format!("\"{}\"", &rest[..end?])).ok()
}

/// Read the page's RPC tokens. `None` when the page is not a signed-in appeal
/// page (a sign-in redirect or an error page carries no `at` token).
pub fn parse_page_session(html: &str) -> Option<PageSession> {
  let rpc_base = wiz_value(html, "eptZe").filter(|b| b.starts_with('/') && b.ends_with('/'))?;
  Some(PageSession {
    email: wiz_value(html, "oPEP7c").filter(|e| e.contains('@')),
    at: wiz_value(html, "SNlM0e").filter(|t| !t.is_empty())?,
    sid: wiz_value(html, "FdrFJe")?,
    bl: wiz_value(html, "cfb2h")?,
    rpc_base,
  })
}

pub fn batch_url(session: &PageSession, authuser_index: usize, rpc: &str, reqid: u32) -> String {
  format!(
    "https://{HOST}{}data/batchexecute?rpcids={rpc}&source-path=%2Fu%2F{authuser_index}%2Fappeal&f.sid={}&bl={}&hl=en&_reqid={reqid}&rt=c",
    session.rpc_base,
    urlencoding::encode(&session.sid),
    urlencoding::encode(&session.bl),
  )
}

pub fn batch_body(rpc: &str, payload: &str, at: &str) -> String {
  let freq = serde_json::json!([[[rpc, payload, null, "generic"]]]).to_string();
  format!(
    "f.req={}&at={}",
    urlencoding::encode(&freq),
    urlencoding::encode(at)
  )
}

/// The decoded payload of `rpc` in a batchexecute response: the body is
/// `)]}'` then length-prefixed JSON chunks, one of which is
/// `[["wrb.fr","<rpc>","<payload JSON>",...]]`.
pub fn parse_rpc_payload(body: &str, rpc: &str) -> Option<serde_json::Value> {
  body.lines().find_map(|line| {
    let line = line.trim();
    if !line.starts_with('[') {
      return None;
    }
    let chunk: serde_json::Value = serde_json::from_str(line).ok()?;
    chunk.as_array()?.iter().find_map(|item| {
      let item = item.as_array()?;
      if item.first()?.as_str()? != "wrb.fr" || item.get(1)?.as_str()? != rpc {
        return None;
      }
      serde_json::from_str(item.get(2)?.as_str()?).ok()
    })
  })
}

fn first_enum(payload: &serde_json::Value) -> Option<i64> {
  payload.as_array()?.first()?.as_i64()
}

/// `[1]` = not banned, `[2]` = restricted (Google's `AppealEligibilityState`).
pub fn parse_eligibility(payload: &serde_json::Value) -> Option<Eligibility> {
  match first_enum(payload)? {
    1 => Some(Eligibility::NotBanned),
    2 => Some(Eligibility::Restricted),
    _ => None,
  }
}

/// `[1]` submitted, `[2]` not banned, `[3]` approved (`SubmitAppealOutcome`).
pub fn parse_submit_outcome(payload: &serde_json::Value) -> Option<SubmitOutcome> {
  match first_enum(payload)? {
    1 => Some(SubmitOutcome::Submitted),
    2 => Some(SubmitOutcome::NotBanned),
    3 => Some(SubmitOutcome::Approved),
    _ => None,
  }
}

/// An appeal for a plan of Plus or higher only; Free and unread plans are not
/// appealed.
pub fn plan_is_paid(plan: Option<&str>) -> bool {
  plan.is_some_and(|p| !p.trim().is_empty() && !p.trim().eq_ignore_ascii_case("free"))
}

/// Whether an account may be appealed now: restricted (banned, or appealed
/// before and still restricted) on a paid plan. An earlier appeal does not
/// block another one; the submit re-checks the account first.
pub fn can_appeal(status: AntigravityStatus, plan: Option<&str>) -> bool {
  status != AntigravityStatus::Normal && plan_is_paid(plan)
}

/// The status after a check. A restricted account that was appealed stays
/// "Appeal sent" for `stale_days`, then becomes "Appeal stale"; an appeal is
/// never assumed lost, so a later check that finds it active makes it Normal.
/// Returns the status and the appeal time to keep.
pub fn status_after_check(
  current: AntigravityStatus,
  appeal_sent_at: Option<u64>,
  eligibility: Eligibility,
  now: u64,
  stale_days: u32,
) -> (AntigravityStatus, Option<u64>) {
  match eligibility {
    Eligibility::NotBanned => (AntigravityStatus::Normal, None),
    Eligibility::Restricted => match appeal_sent_at {
      Some(sent) if now.saturating_sub(sent) > u64::from(stale_days) * DAY_SECS => {
        (AntigravityStatus::AppealStale, Some(sent))
      }
      Some(sent) => (AntigravityStatus::AppealSent, Some(sent)),
      // Marked appealed by hand before appeal times were kept: trust it.
      None
        if matches!(
          current,
          AntigravityStatus::AppealSent | AntigravityStatus::AppealStale
        ) =>
      {
        (current, None)
      }
      None => (AntigravityStatus::Banned, None),
    },
  }
}

pub fn status_after_submit(outcome: SubmitOutcome, now: u64) -> (AntigravityStatus, Option<u64>) {
  match outcome {
    SubmitOutcome::Submitted => (AntigravityStatus::AppealSent, Some(now)),
    SubmitOutcome::NotBanned | SubmitOutcome::Approved => (AntigravityStatus::Normal, None),
  }
}

// --- Network ----------------------------------------------------------------

/// Cookies a browser would send to `antigravity.google.com`: host-only cookies
/// of that host and domain cookies of it or a parent (`.google.com`). A
/// host-specific cookie wins over a parent-domain one of the same name.
pub async fn cookie_header(profile_id: &str) -> Result<String, String> {
  let pid = profile_id.to_string();
  let result =
    tokio::task::spawn_blocking(move || crate::cookie_manager::CookieManager::read_cookies(&pid))
      .await
      .map_err(|e| e.to_string())??;
  let mut jar: std::collections::BTreeMap<String, (usize, String)> = Default::default();
  for domain in &result.domains {
    for cookie in &domain.cookies {
      let d = cookie.domain.trim_start_matches('.');
      let matches =
        d == HOST || (cookie.domain.starts_with('.') && HOST.ends_with(&format!(".{d}")));
      if !matches || cookie.value.is_empty() || !cookie.name.is_ascii() || !cookie.value.is_ascii()
      {
        continue;
      }
      let specificity = d.len();
      match jar.get(&cookie.name) {
        Some((s, _)) if *s >= specificity => {}
        _ => {
          jar.insert(cookie.name.clone(), (specificity, cookie.value.clone()));
        }
      }
    }
  }
  if jar.is_empty() {
    return Err("NO_GOOGLE_COOKIES".to_string());
  }
  Ok(
    jar
      .iter()
      .map(|(k, (_, v))| format!("{k}={v}"))
      .collect::<Vec<_>>()
      .join("; "),
  )
}

pub struct Client {
  http: reqwest::Client,
  cookie: String,
  reqid: u32,
}

impl Client {
  pub fn new(cookie: String) -> Result<Self, String> {
    let http = reqwest::Client::builder()
      .timeout(Duration::from_secs(30))
      .build()
      .map_err(|e| e.to_string())?;
    Ok(Self {
      http,
      cookie,
      reqid: 100_000,
    })
  }

  /// Load `/u/<n>/appeal` and confirm it is signed in as `email`.
  pub async fn open(&self, authuser_index: usize, email: &str) -> Result<PageSession, String> {
    let resp = self
      .http
      .get(appeal_page_url(authuser_index))
      .header("User-Agent", UA)
      .header("Cookie", &self.cookie)
      .send()
      .await
      .map_err(|e| format!("request failed: {e}"))?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
      return Err("NEEDS_LOGIN".to_string());
    }
    if !resp.status().is_success() {
      return Err(format!("appeal page HTTP {}", resp.status()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    let session = parse_page_session(&html).ok_or("NEEDS_LOGIN")?;
    let same_account = session
      .email
      .as_deref()
      .is_some_and(|e| e.eq_ignore_ascii_case(email));
    if !same_account {
      // `/u/<n>` is another account: Google renumbered, a Sync will fix it.
      return Err("ACCOUNT_MISMATCH".to_string());
    }
    Ok(session)
  }

  async fn rpc(
    &mut self,
    session: &PageSession,
    authuser_index: usize,
    rpc: &str,
    payload: &str,
  ) -> Result<serde_json::Value, String> {
    self.reqid += 100_000;
    let resp = self
      .http
      .post(batch_url(session, authuser_index, rpc, self.reqid))
      .header("User-Agent", UA)
      .header("Cookie", &self.cookie)
      .header("Origin", format!("https://{HOST}"))
      .header("X-Same-Domain", "1")
      .header("X-Goog-AuthUser", authuser_index.to_string())
      .header(
        "Content-Type",
        "application/x-www-form-urlencoded;charset=UTF-8",
      )
      .body(batch_body(rpc, payload, &session.at))
      .send()
      .await
      .map_err(|e| format!("request failed: {e}"))?;
    if !resp.status().is_success() {
      return Err(format!("{rpc} HTTP {}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    parse_rpc_payload(&body, rpc).ok_or_else(|| "UNEXPECTED_RESPONSE".to_string())
  }

  pub async fn eligibility(
    &mut self,
    session: &PageSession,
    authuser_index: usize,
  ) -> Result<Eligibility, String> {
    let payload = self
      .rpc(session, authuser_index, ELIGIBILITY_RPC, "[]")
      .await?;
    parse_eligibility(&payload).ok_or_else(|| "UNEXPECTED_RESPONSE".to_string())
  }

  /// Submit the appeal, with the Terms of Service acknowledged (the page's
  /// checkbox, which the user ticked in Roster's confirmation dialog).
  pub async fn submit(
    &mut self,
    session: &PageSession,
    authuser_index: usize,
  ) -> Result<SubmitOutcome, String> {
    let payload = self
      .rpc(session, authuser_index, SUBMIT_RPC, "[true]")
      .await?;
    parse_submit_outcome(&payload).ok_or_else(|| "UNEXPECTED_RESPONSE".to_string())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use AntigravityStatus::*;

  // Trimmed from a real signed-in /u/0/appeal page (tokens replaced).
  const PAGE: &str = r#"<script>window.WIZ_global_data = {"FdrFJe":"6009940329093055432","SNlM0e":"AKlEn5jX:1765100000000","cfb2h":"boq_antigravity-external-web_20261204.18_p0","eptZe":"/u/0/_/GoogleAntigravity/","oPEP7c":"andi@gmail.com","qwAQke":"GoogleAntigravity"};</script>"#;

  // A real GetAppealEligibility response for a suspended account.
  const RESTRICTED: &str = ")]}'\n\n109\n[[\"wrb.fr\",\"x1XYxc\",\"[2]\",null,null,null,\"generic\"],[\"di\",108],[\"af.httprm\",107,\"-8314681045602939003\",34]]\n25\n[[\"e\",4,null,null,145]]\n";

  #[test]
  fn reads_the_page_tokens_and_signed_in_email() {
    let s = parse_page_session(PAGE).expect("a signed-in page");
    assert_eq!(s.email.as_deref(), Some("andi@gmail.com"));
    assert_eq!(s.at, "AKlEn5jX:1765100000000");
    assert_eq!(s.rpc_base, "/u/0/_/GoogleAntigravity/");
    let url = batch_url(&s, 0, ELIGIBILITY_RPC, 1);
    assert!(url.starts_with(
      "https://antigravity.google.com/u/0/_/GoogleAntigravity/data/batchexecute?rpcids=x1XYxc&"
    ));
    assert!(url.contains("bl=boq_antigravity-external-web_20261204.18_p0"));
  }

  #[test]
  fn a_signed_out_page_has_no_session() {
    let anon = PAGE.replace(r#""SNlM0e":"AKlEn5jX:1765100000000","#, "");
    assert_eq!(parse_page_session(&anon), None);
    assert_eq!(parse_page_session("<html>Sign in</html>"), None);
  }

  #[test]
  fn escaped_values_are_unescaped() {
    assert_eq!(
      wiz_value(r#"{"k":"a=b\"c"}"#, "k").as_deref(),
      Some("a=b\"c")
    );
  }

  #[test]
  fn the_request_body_carries_the_rpc_and_token() {
    let body = batch_body(SUBMIT_RPC, "[true]", "tok:1");
    assert!(body.starts_with(
      "f.req=%5B%5B%5B%22UA1Goc%22%2C%22%5Btrue%5D%22%2Cnull%2C%22generic%22%5D%5D%5D"
    ));
    assert!(body.ends_with("&at=tok%3A1"));
  }

  #[test]
  fn reads_eligibility_from_a_real_response() {
    let payload = parse_rpc_payload(RESTRICTED, ELIGIBILITY_RPC).expect("payload");
    assert_eq!(parse_eligibility(&payload), Some(Eligibility::Restricted));
    let active = RESTRICTED.replace("\"[2]\"", "\"[1]\"");
    let payload = parse_rpc_payload(&active, ELIGIBILITY_RPC).unwrap();
    assert_eq!(parse_eligibility(&payload), Some(Eligibility::NotBanned));
  }

  #[test]
  fn anything_unexpected_reads_as_unknown() {
    assert_eq!(parse_rpc_payload(RESTRICTED, SUBMIT_RPC), None, "other rpc");
    assert_eq!(parse_rpc_payload("<html>500</html>", ELIGIBILITY_RPC), None);
    let empty = RESTRICTED.replace("\"[2]\"", "\"[]\"");
    let payload = parse_rpc_payload(&empty, ELIGIBILITY_RPC).unwrap();
    assert_eq!(parse_eligibility(&payload), None, "unspecified state");
    assert_eq!(parse_eligibility(&serde_json::json!([7])), None);
  }

  #[test]
  fn reads_every_submit_outcome() {
    for (raw, want) in [
      (1, SubmitOutcome::Submitted),
      (2, SubmitOutcome::NotBanned),
      (3, SubmitOutcome::Approved),
    ] {
      assert_eq!(parse_submit_outcome(&serde_json::json!([raw])), Some(want));
    }
    assert_eq!(parse_submit_outcome(&serde_json::json!([])), None);
  }

  #[test]
  fn only_paid_plans_can_be_appealed() {
    assert!(can_appeal(Banned, Some("Pro")));
    assert!(can_appeal(Banned, Some("Plus")));
    assert!(can_appeal(Banned, Some("Ultra")));
    assert!(!can_appeal(Banned, Some("Free")));
    assert!(!can_appeal(Banned, None), "plan not read");
    assert!(can_appeal(AppealSent, Some("Pro")), "appeal again");
    assert!(can_appeal(AppealStale, Some("Pro")), "appeal again");
    assert!(!can_appeal(AppealStale, Some("Free")));
    assert!(!can_appeal(Normal, Some("Pro")));
  }

  #[test]
  fn a_check_maps_google_state_to_roster_status() {
    let day = DAY_SECS;
    let now = 100 * day;
    // Active always wins and clears the appeal.
    assert_eq!(
      status_after_check(AppealSent, Some(now - day), Eligibility::NotBanned, now, 7),
      (Normal, None)
    );
    // Restricted, never appealed.
    assert_eq!(
      status_after_check(Normal, None, Eligibility::Restricted, now, 7),
      (Banned, None)
    );
    // Restricted, appealed 2 days ago: still waiting.
    assert_eq!(
      status_after_check(
        AppealSent,
        Some(now - 2 * day),
        Eligibility::Restricted,
        now,
        7
      ),
      (AppealSent, Some(now - 2 * day))
    );
    // Restricted, appealed 8 days ago with a 7-day limit: stale.
    assert_eq!(
      status_after_check(
        AppealSent,
        Some(now - 8 * day),
        Eligibility::Restricted,
        now,
        7
      ),
      (AppealStale, Some(now - 8 * day))
    );
    // Exactly at the limit is not yet stale.
    assert_eq!(
      status_after_check(
        AppealSent,
        Some(now - 3 * day),
        Eligibility::Restricted,
        now,
        3
      )
      .0,
      AppealSent
    );
    // Set to "Appeal sent" by hand with no time kept: trusted.
    assert_eq!(
      status_after_check(AppealSent, None, Eligibility::Restricted, now, 7),
      (AppealSent, None)
    );
  }

  #[test]
  fn a_submit_records_when_the_appeal_went_in() {
    assert_eq!(
      status_after_submit(SubmitOutcome::Submitted, 42),
      (AppealSent, Some(42))
    );
    assert_eq!(
      status_after_submit(SubmitOutcome::Approved, 42),
      (Normal, None)
    );
    assert_eq!(
      status_after_submit(SubmitOutcome::NotBanned, 42),
      (Normal, None)
    );
  }
}
