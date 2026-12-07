# OpenAI subscription limits plugin

## Status
Approved follow-up completed: display remaining quota (`100 - usedPercent`) with `N% left`, draining bars, green above 30%, yellow above 10% through 30%, red at or below 10%. RPC/API usage fields, timestamps and refresh behavior unchanged. Presentation helper, TUI label, boundary tests and README updated. Formatting, types, all 21 tests, package check and diff whitespace check passed. Small diff reviewed by main agent; live TUI not checked.

Follow-up completed: muted English `Updated at HH:mm:ss` below the usage block. Timestamp means last successful quota fetch as received by TUI, local timezone. Errors do not advance it; account changes clear it. Existing minute polling unchanged. Formatting, types and 21 tests passed; timezone formatting additionally checked under Asia/Kathmandu. Main agent reviewed the small diff. Live TUI acceptance not performed.

Implementation and independent review complete: APPROVED for the user-approved legacy OAuth scope. Git initialized on main and requested origin configured; no commit or push. Live acceptance remains outstanding.

## Context and decisions
- New project: no existing code, Git repository, tests, AGENTS.md or openspec/.
- Target OpenCode 2.4.5, TypeScript ESM npm package with server, TUI and RPC exports.
- User uses ChatGPT OAuth subscriptions and multiple named accounts.
- User approved displaying the block at the end of sidebar.content, not immediately after Context (host has no such anchor).
- User approved server-side use of OAuth credentials in memory to query subscription usage. Never expose or persist credentials in plugin data, logs, RPC or UI.
- Subsequent compatibility decision approved: only legacy Codex browser/headless OAuth may request WHAM quota. Standard token-sharing login has no supported quota API; show active name and unavailable status, never send its token to WHAM or substitute another account.
- No modification of installed OpenCode or global configuration. Installation remains a separate explicit action.
- Repository will be public: no secrets, real account data, local paths, private logs or machine artifacts in tracked files or npm package. Use synthetic fixtures and a package file allowlist.
- User requested Git initialization and origin configuration after implementation. No push.
- Internal ChatGPT usage endpoint is a compatibility risk; isolate parsing and fetching.

## Goals and acceptance
- Show the active OpenAI connection label and remaining percentage for returned quota windows.
- Filled bars with green/yellow/red semantic colors, percentages and reset countdowns.
- Refresh every minute, refresh on account changes, clear old data immediately; reject stale responses including A→B→A races.
- Loading and unavailable states never pretend to be 0% usage. API-key/no-account state must not show subscription quotas.
- Preserve existing sidebar content; remove timers and subscriptions on unload.
- Credentials stay server-side; only sanitized account metadata and usage snapshots cross RPC.
- Package can be installed on another device using that device/server's own OpenCode account.
- Simple GitHub Actions CI checks formatting, types, tests and package contents, without credentials.

## Approved preview
```text
Context
…built-in blocks…

OpenAI · Example account
5 hours
████████████░░░░ 75% left
Resets in 1h 20m
Week
█████░░░░░░░░░░░ 31% left
Resets in 3d 8h
```
Numbers illustrative. Window labels derive from response durations, not hardcoded assumptions.

## Work plan
1. Establish package metadata, pinned compatible SDK types, TypeScript and test/format commands.
2. Implement quota adapter and server RPC: resolve current OAuth connection, fixed HTTPS endpoint, bounded request, validate response, sanitized errors and account consistency.
3. Implement TUI state/controller and sidebar component: race-safe refresh, account events, reset text, bounded bars and cleanup.
4. Add fixture-driven tests for parsing/errors, refresh concurrency, switching, rename/logout and presentation. Add README for installation, development, architecture and endpoint risk.
5. Add CI and inspect packed artifact. Independent reviewer checks security, active-account correctness and requirements.
6. Run final checks and record evidence. Runtime acceptance with a real account must remain explicitly unverified unless performed safely with authorization.

## Questions and answers
- Language? TypeScript approved.
- Account type? ChatGPT subscription, multiple accounts.
- Placement? Existing Context sidebar, end of sidebar accepted after preview.
- Credential usage? Server-side in-memory usage approved.
- Distribution? npm package and basic GitHub CI requested; no publication requested.
- Approval? User explicitly approved preview and requested implementation.

## Verification
- [x] Formatting and typecheck (final integrated run and independent reviewer passed)
- [x] Unit and integration fixture tests (19 passing in final integrated run and independent review; mocked headless TUI checked by coder)
- [x] Package artifact check (eight files, entrypoints loaded under Bun by coder)
- [x] Independent review (APPROVED after server generation and OAuth compatibility corrections)
- [x] Public-repository and npm artifact sensitive-data inspection (reviewer found no sensitive data; package allowlist verified, lockfile public-registry-only)
- [ ] Live OpenCode TUI and real quota acceptance

## Implementation notes
- Source modules: server RPC registration and current-account checks (`index.ts`), quota HTTP/parser (`quota.ts`), sanitized RPC schema (`rpc.ts`), refresh lifecycle (`updates.ts`), presentation helpers (`presentation.ts`) and sidebar (`tui.tsx`).
- No live credentials or subscription requests used in development checks.
- Dependency audit reported 18 transitive advisories, including high/critical; reviewer assessing relevance and remediation before final delivery.
- Git-visible file listing checked: source, synthetic tests, package metadata, CI, README, sanitized design and ignore rules only. Dependency/cache/artifact/IDE/environment files excluded.

## Review findings and follow-up
- Server-side account generation required: ID checks alone miss A→B→A when TUI events arrive after the RPC response. Correction and regression test in progress.
- Standard token-sharing OAuth targets the OpenAI API resource; compatibility with the internal Codex usage endpoint is not established. Research the correct quota source before claiming support; narrowing supported authentication methods requires user approval.
- Research confirmed no supported SIWC quota API; user approved legacy-only bars and named unavailable state for SIWC. Safety guard and regression test implemented.
- Update direct validation dependency independently; do not force incompatible SDK transitive overrides.
- Reviewer independently passed initial format, typecheck, 17 fixture tests and package inspection; these do not prove live OAuth compatibility.
- Final independent review APPROVED; format, typecheck and all 19 tests independently passed. Final package contains eight intended files.
- Remaining checks: live OpenCode rendering with actual credentials, live internal endpoint, GitHub-hosted CI, and installation on another device. No publication or installation into the user's running host performed.
- Direct Valibot dependency upgraded to 1.6.0; known upstream SDK installer dependency advisories remain. No unsafe dependency overrides applied; post-upgrade advisory count not re-audited.
