# Contributing to Roster Browser

Contributions are welcome. For a larger change, open an issue first so we can
agree on the approach before you spend time on it.

## Development setup

Requirements:

- Node.js (see `.node-version`) and pnpm
- Rust + Cargo (latest stable)
- [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)

```bash
git checkout -b feature/my-change
pnpm install
pnpm tauri dev
```

Nix users can run `nix run .#setup` instead of installing the tools by hand.

## Before you open a pull request

```bash
pnpm format && pnpm lint && pnpm test
```

- Biome checks the TypeScript, Clippy and rustfmt check the Rust.
- UI text changes go into every locale file in `src/i18n/locales/`.
- Use the theme CSS variables (`src/lib/themes.ts`) rather than fixed colours.
- Leave `pnpm-lock.yaml` and `Cargo.lock` alone unless the change is about
  dependencies.

## Pull requests

- Fill in the pull request template and link the issue (`Fixes #123`).
- Add a screenshot or short video for UI changes.
- Keep each pull request to one change.

## Architecture

- Frontend: Next.js (React), `src/`
- Backend: Tauri (Rust), `src-tauri/src/`
- Google accounts and Antigravity: `src-tauri/src/account_manager.rs`,
  `src-tauri/src/antigravity.rs`, `src/components/account-dashboard.tsx`
- Browser profiles, proxies and fingerprints come from
  [Donut Browser](https://github.com/zhom/donutbrowser); see
  [ROSTER_ARCHITECTURE.md](ROSTER_ARCHITECTURE.md) for what Roster adds.

## License

Roster is licensed under AGPL-3.0. By contributing you agree that your
contribution is released under the same license.
