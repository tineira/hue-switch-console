<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# hue-switch-console

Shared agent rules (secrets, modes, reviews, cleanup) live in [agentic-os](https://github.com/tineira/agentic-os); this file keeps the profile below and this repo's own rules.

## Profile (agentic-os)

Agent rules: https://github.com/tineira/agentic-os (read `README.md` first). This profile overrides its defaults.

| Key | Value |
|---|---|
| Product copy language | en (all three repos; no new Spanish) |
| Working language (docs, code, commits) | English |
| Adversarial review | on (default; Tomas can override) — default pairs: see agentic-os `models/routing.md` |
| Threat model | The hosted console at hue.tineira.com for invited people, plus self-hosted consoles; it covers the two firmware repos too (Tomas, 2026-12-02; severity per agentic-os `rules/review.md` § Threat model and severity). **Who:** anyone on the internet (sign-in, sign-up modes, the device API); another console account; a stolen device API key; someone on the same LAN as a board during setup; topology text uploaded from a Bridge. **Out of scope:** the Hue Bridge itself (the console never talks to it), Vercel, Neon, Google and GitHub staff, a compromised developer PC. **At stake:** controlling or reading another account's switches, rooms and scenes; a device API key or console URL stored where another account or the LAN can take it; a firmware release reaching other people's boards broken or tampered with; the Wi-Fi credentials a board holds. **Low stakes:** UI and copy, the build guide's pictures |
| Backlog / status | Contributor-workable work: GitHub issues in each repo. Internal: Linear project "Hue Switch" (team Tineira, `TIN`). No backlog or status lists in docs |
| Specs and decisions | Cross-repo contract changes: a public GitHub issue from the "Contract change" template (`.github/ISSUE_TEMPLATE/contract-change.md`). Console-only and product specs, decisions and review reports: the maintainer's internal tracker. No specs, plans or mockups in the repo (`docs/archive/` is frozen; `npm run lint` checks) |
| Deploy | Vercel project "hue-switch-console", production on push to `main` (alias `hue.tineira.com`); docs-only pushes skip the build (`scripts/vercel-ignore.sh`) |
| Database | Neon Postgres (`DATABASE_URL`; any Postgres with `DATABASE_DRIVER=pg`), shared by localhost and prod: no (use a development database) |
| Migration commands | Schema in `db/schema.sql`, applied by the console at the first request; `npm run schema` regenerates `lib/generated/schema.ts` (commit both); `npm run migrate` applies it ahead of time |
| Verify (run the change) | agentic-os `rules/review.md` § Run the change. **Not on localhost:** no Playwright for login or `/setup` (worktrees have no working DB session; rule below). **Run it on production after the deploy** (`hue.tineira.com`): signed-in pages with Tomas's session, read-only. **Device API and schema:** `npm test` (vitest); `npm run push-from-bridge` needs a PC on the Bridge's LAN. **Can't run:** `/setup` (Web Serial: a person in Chrome with a board on USB) and anything on a real switch: a one-step check for Tomas |
| Local gate before push | `npm run lint` + `npm test` + `npx next typegen && npx tsc --noEmit` + `npm run build` |
| Branching | Direct push to `main` allowed (no PR required); the review and local gate still run before the push |
| Freezes | none |
| Related repos | Firmware: [`hue-round-switch`](https://github.com/tineira/hue-round-switch) (ESP32-S3 Round), [`hue-simple-switch`](https://github.com/tineira/hue-simple-switch) (ESP32-C6); this repo owns the contract ("Multi-repo" below) |
| Run scope (if a run is active) | none |

Vercel/Next.js commissioning UI. Not the Arduino firmware (`hue-simple-switch`).

- **English everywhere**, in all three repos: product UI (labels, errors, auth emails), docs, specs, READMEs, code comments, commit messages. Do not write new Spanish; translate Spanish you touch.
- Topology arrives from the LAN (switch or `push-from-bridge`); this app never calls the Hue Bridge.
- Secrets stay in `.env.local` — never commit it.
- Docs-only pushes (`docs/`, `*.md`, except `docs/changelog.md`) skip the Vercel build; `[skip deploy]` in a commit message skips any push (README, "Docs-only pushes"). In the firmware repos the release workflow skips docs too, and the tag is `[skip ci]`. A tag counts anywhere in the message, body included: never write one out unless you mean it (describe it as "the skip tag").
- Do not mix this tree with the Arduino sketchbook that holds the firmware repos.
- Read `docs/definitions.md` before implementing.
- `docs/` describes how shipped things work today. No `docs/specs/`, `docs/plans/`, `docs/prototypes/` or `docs/design/` (`scripts/check-docs-layout.mjs`, part of `npm run lint`); `docs/archive/` is frozen history, never added to.
- Scratch notes (`docs/_audit-*.md`, `docs/_review-*.md`, other `_*.md` working dumps) are not docs. Delete them once folded into a real doc or implemented. Do not commit them.
- Firmware images are not in this tree. Firmware CI uploads each release to `POST /api/firmware/<product>`, and `/firmware/<product>/manifest.json` serves the current one from the database. The wizard version is that release, not a label you invent. Pipeline: `README.md`, "Firmware release pipeline".
- Do **not** use local Playwright to verify login or `/setup`. Worktrees lack a working DB session; Web Serial needs a person in Chrome with USB. Check production after deploy. Playwright-against-localhost is expected to fail and is not a defect.

## Git (human owns)

Mode rules: see agentic-os rules/mode-interactive.md and rules/mode-run.md.

- `git commit` / `git push` only on explicit request in that moment.
- Local gate before a push (the real gate): `npm run lint`, `npm test`, `npx next typegen && npx tsc --noEmit`, and `npm run build`.
- After a `git push` to `main`, the turn is done when the Vercel **production** deploy for that SHA is Ready (alias `hue.tineira.com`). Do **not** wait for GitHub Actions.
- GitHub Actions `CI` is a backstop. Before your **next** push, check the latest `main` run. Red → fix first. Network flake → one `gh run rerun <id> --failed` (agentic-os base allows a single rerun of a transient failure) and move on.
- Commits that touch no app code may use `[skip ci] [skip deploy]` (see docs-only / ignoreCommand above); when both skip, there is nothing to wait for.

## Parallel sessions

Several Claude sessions can work in these repos at once. In the shared checkouts (this one and the firmware repos in the sketchbook), a branch switch moves every session's work onto that branch.

- Before every commit, run `git branch --show-current` and confirm it is the branch you mean.
- Do not switch branches, reset or stash in a shared checkout. Do other work in its own worktree (for firmware, name the last folder like the sketch: `git worktree add ../worktrees/<branch>/<repo> -b <branch> origin/main`). Remove it once merged.
- A session that edits another repo (a coordinating session doing a firmware checklist) does it in a worktree of that repo, never in the checkout another session may be using.
- Do not leave unpushed commits on `main` in a shared checkout. The next session to push either publishes them or gets stuck behind them. Work that waits for a batched deploy waits on its own branch (in a worktree), and joins `main` only when it is pushed.
- Before pushing, `git fetch` and rebase onto `origin/main`. Other sessions push from their worktrees, so `origin/main` moves under you.
- If you find commits on your branch that are not yours, do not push it. Tell the user.

## Multi-repo: this repo owns the contract

The product is three repos. This one is the hub.

| Repo | Role |
| --- | --- |
| [`hue-switch-console`](https://github.com/tineira/hue-switch-console) | Console, device API, contract docs, installer bins |
| [`hue-round-switch`](https://github.com/tineira/hue-round-switch) | XIAO ESP32-S3 + Round Display firmware (`product: "round"`) |
| [`hue-simple-switch`](https://github.com/tineira/hue-simple-switch) | XIAO ESP32-C6 wall-contact firmware (`product: "simple"`) |

The firmware repos live in the Arduino sketchbook (`arduino-cli config get directories.user`); the console can be anywhere. Local checkout paths on the maintainer's machine are in `AGENTS.local.md` (gitignored) when it exists; read it to find the sibling repos.

More switch firmwares may join; each gets a row here and the same `## Contract` section in its own AGENTS.md.

Licensing: community open source. The console is `AGPL-3.0-only`. Every firmware is MIT, and a new switch repo starts with an MIT `LICENSE` and a README "License" section. Hardware designs (board layouts, Gerbers, enclosures) are CERN-OHL-P-2.0 in a `hardware/LICENSE` of their own; their generator scripts stay MIT. Do not add dependencies that are incompatible with those licenses.

Source of truth for anything a switch and the console both depend on:

- `docs/device-api.md`: endpoints, auth, payloads, error codes.
- `docs/usb-protocol.md`: what Setup and the firmware say over USB (Improv, `HUESET`, `HUEGET`, `HUEPAIR`, `HUECLR`, `HUEBOOT`), the NVS it writes, flashing.
- `docs/definitions.md`: product model (recipes, channels, pages).
- `docs/round-pages.md`: Round pages behavior and their poll fields.
- `docs/changelog.md`: console release notes and each product intro. Firmware notes live in each firmware repo's `CHANGELOG.md` and arrive with the upload.
- `/firmware/<product>/manifest.json`: what `/setup` flashes, the product's current uploaded release.

Firmware repos implement these docs; they do not redefine them. A firmware session that needs a protocol change proposes it here, not in its own tree.

Switches share the **contract**, not code. Do not extract a library across all firmwares: the C6 (single core, tight RAM, no PSRAM) and the S3 (PSRAM, two cores) need different console, Hue and USB-setup layers. Code is shared per chip family, and only once a second switch on that chip exists (e.g. an S3 library pulled from Round when an S3 Simple starts).

### Cross-repo changes

A change is cross-repo if it touches a device endpoint, a payload field, NVS keys the console writes over USB (`HUESET`, Improv), or the installer. Order:

1. **Proposal.** A public GitHub issue in this repo from the "Contract change" template (`.github/ISSUE_TEMPLATE/contract-change.md`): problem, contract change, per-repo impact, acceptance. The user approves it before code. Each repo's part is its own issue in that repo, linked from the proposal.
2. **Console first, backward compatible.** Accept both old and new device behavior. Never ship a console that breaks boards already on the wall; they update by USB (or OTA, when it exists) on the user's schedule.
3. **Update the contract docs** (`docs/device-api.md`, `docs/usb-protocol.md`, …) in the same commit as the change.
4. **Each firmware** adopts the change and bumps `FIRMWARE_VERSION`.
5. **Retire the old path** only once no registered switch reports an older `firmware` (check `switches.firmware`), and only with the user's OK.

One session per repo does that repo's issue, reading that repo's AGENTS.md. A coordinating session (usually one in this repo) writes the proposal issue, opens or links one issue per repo, and closes each as its repo ships. It does not edit firmware trees itself unless the user says so. Flashing, USB and Web Serial are done by the user.
