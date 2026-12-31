# Changelog

Roster Browser releases. Download them from
[Releases](https://github.com/mochalvi/roster-browser/releases). Roster is a fork
of [Donut Browser](https://github.com/zhom/donutbrowser); Donut's own history is
in its repository.

## v0.40.1 (2026-12-31)

- Fixed **Verify**, **Check again**, **Check Antigravity**, appeals and **Sync**
  failing with "Failed to open database" while the account's browser profile is
  open, for example after verifying another account in the same profile.

## v0.40.0 (2026-12-27)

- **Import agy sessions** from OmniRoute, 9router, sub2api, Antigravity-Manager
  or a template. Only the email, refresh token and project ID are kept,
  encrypted.
- **Check Antigravity** also tests the agy session of accounts that are not
  banned, and finds the ones Google wants verified. **Verify** opens Google's
  page in the right profile, as the right account.
- New filters: needs verification, out of quota, agy session (has, none, not
  tested, ended, without account) and duplicate accounts, with totals on top.
- Accounts that need login can be removed from the list. They come back once
  signed in again.
- Settings, Advanced: custom agy client.

## v0.39.1 (2026-12-11)

- Accounts already appealed (*Appeal sent* or *Appeal stale*) that are still
  restricted can be ticked and appealed again, with no waiting period. The
  confirmation lists when each was last appealed.

## v0.39.0 (2026-12-08)

- **Check Antigravity**: reads each account's Antigravity status from Google's
  appeal page, one account at a time, with progress and Cancel. Choose *Plus and
  higher* (faster) or *All accounts*.
- New status **Appeal stale**: appealed more than 3 / 7 / 14 days ago and still
  restricted. Shown in filters, the summary and sort.
- **Bulk appeals**: banned accounts on Plus or higher get a checkbox. *Submit
  appeal* sends them one by one after a Terms of Service confirmation,
  re-checking each account first and stopping after 3 errors in a row.
- New *Can be appealed* filter and an "Antigravity: checked … · appealed …"
  line on each account.

## v0.38.1 (2026-12-07)

- Fixed plan badges that kept an old plan when a Sync could not read it. Such a
  plan now shows dimmed with a `?` (e.g. `Pro?`).
- A failed plan read is retried once.

## v0.38.0 (2026-12-02)

- Each account shows its browser profile and position in it.
- Default order by profile, with numbers sorted as numbers.
- Filters for profile, plan, Antigravity status and session.
- Search several emails at once, separated by a comma or Enter.
- Selectable sort: profile, email, plan, Antigravity status or session status.
- Fixed the Linux AppImage build.

## v0.37.0 (2026-11-20)

- Google AI plan badge (Pro / Ultra / Free), read on every Sync.
- Antigravity status per account with an Appeal button that opens Google's
  appeal form in the account's own profile.
- Builds for Windows, macOS (Apple Silicon) and Linux.
- Removed browser profile import, and self-updates from Donut's feed.

## v0.36.0 (2026-11-18)

- First Roster release (Windows): an account-first dashboard on top of Donut
  Browser's profile engine.
