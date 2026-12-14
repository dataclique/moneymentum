# Moneymentum

[![His name is Yang](https://img.youtube.com/vi/FoYC_8cutb0/0.jpg)](https://www.youtube.com/watch?v=FoYC_8cutb0)

Moneymentum is an institutional-grade quant toolkit for crypto portfolio
management. Define portfolios as proportions, not positions. Stage and simulate
before executing. Manage factor exposures, not symbols. Most crypto holders
cannot answer basic questions about their portfolio's factor exposure;
Moneymentum makes those exposures legible and adjustable.

## Status

- **Sleeves** under the portfolio panel menu supports local weekly drafts. See
  [Pear basket execution](#pear-basket-execution).
- **App entry** at `/` redirects to `/portfolio`.
- **Frontend rebalancer** at `/portfolio` (working, used daily): weight-based
  positions, cross-account leverage, staged trade preview, execution against
  Hyperliquid perps.
- **Frontend prototype** at `/prototype`: design reference for the target UI.
- **Backend** (active development): Rust + Axum API, Polars analytics,
  SQLite-backed ingestion runs and job queue. Ingests Hyperliquid
  open-high-low-close-volume (OHLCV) and funding rates on a built-in schedule
  (and on demand via
  `cargo run --bin moneymentum-ingest -- --config
  config.toml`); computes
  rolling beta to BTC and serves per-asset factor scores via
  `GET /factors/<timeframe>`.
- **Vault program** (planned): Anchor program on Solana for non-custodial
  managed deposits with two-phase withdrawal.

See [ROADMAP.md](./ROADMAP.md) for what's next.

## Documentation

| Doc                                                               | Purpose                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------ |
| [SPEC.md](./SPEC.md)                                              | Product vision and target architecture                       |
| [ROADMAP.md](./ROADMAP.md)                                        | Outcome epics ordered by priority                            |
| [GitHub issues](https://github.com/dataclique/moneymentum/issues) | Requirements, acceptance criteria, and sub-issues            |
| [CONTRIBUTING.md](./CONTRIBUTING.md)                              | Issue-based contributor workflow and completion requirements |
| [AGENTS.md](./AGENTS.md)                                          | Per-repo rules for AI coding agents                          |

## Quick start

### Prerequisites

- Nix with flakes enabled
- Direnv (recommended)

### Setup

```bash
git clone https://github.com/dataclique/moneymentum.git
cd moneymentum
direnv allow  # or: nix develop
```

### Frontend

Run from `frontend/`:

```bash
bun run typecheck   # type check
bun run lint        # eslint
bun run test        # vitest
bun run dev         # dev server on :5173
bun run build       # production bundle
```

### Backend

Run from repo root:

```bash
cargo check         # fast compilation verification
cargo test -q       # tests
cargo clippy        # lints (pedantic + nursery, panic-free)
cargo fmt           # format

cargo run --bin moneymentum -- --config config.toml
# on-demand candle + funding pull (no HTTP server):
cargo run --bin moneymentum-ingest -- --config config.toml
```

Configuration is loaded from a TOML file modeled on
[example.toml](./example.toml).

### Pre-commit

```bash
pre-commit run -a
```

All dependencies are managed through Nix. Do not use `bun install` or similar
directly.

### Running AI coding agents

Use any coding agent with direnv enabled in its command environment. Confirm
that it inherits the repository's Nix toolchain before running checks; an
integrated terminal and an agent's command runner may use different shells.
Agents follow [AGENTS.md](./AGENTS.md). No Nix wrapper is needed to launch the
agent itself.

## Infrastructure

Terraform provisions the server, then NixOS is bootstrapped onto it.

```bash
nix run .#tfCreateVars   # create + encrypt terraform vars
nix run .#tfInit
nix run .#tfPlan
nix run .#tfApply
nix run .#bootstrap      # bootstrap NixOS

nix run .#remote         # SSH
nix run .#tfEditVars
```

Infrastructure commands use age-encrypted state. The `-i` flag selects a custom
SSH identity (defaults to `~/.ssh/id_ed25519`).

`master` deploys automatically through the `Deploy` GitHub Actions workflow. The
workflow pins the SSH host key from `keys.nix`, resolves the host IP from
encrypted Terraform state, builds the frontend with Bun and cached dependencies,
runs `nix run .#deployServer` for NixOS and backend services, then runs
`nix run .#deployFrontend` to publish the static frontend files. The
`post-deploy-smoke-test` job verifies the public frontend and `/api/health`.

Manual deployment uses the same split flow:

```bash
nix develop --impure .#frontend --command bash -c 'cd frontend && bun install --frozen-lockfile && bun run build'
nix run .#deployServer
nix run .#deployFrontend
```

Set `DEPLOY_FRONTEND_URL` and `DEPLOY_HEALTH_URL` repository variables when the
public checks should use a domain or HTTPS instead of the raw droplet IP. Set
`DEPLOY_SMOKE_HOST` when the post-deploy smoke test needs an explicit `Host`
header, such as targeting a domain behind a load balancer; set
`DEPLOY_SMOKE_INSECURE` to `true` only when those frontend and `/api/health`
checks must skip TLS verification for self-signed certificates.

There is no standalone destroy command. To remove or reprovision resources, edit
`infra/main.tf`, inspect `nix run .#tfPlan`, then apply the reviewed plan.

## Pear basket execution

Open **+ → Sleeves** in the dashboard. Set gross USD and allocate a percentage
to each sleeve. Enter exact Hyperliquid symbols (including HIP-3 prefixes),
positive long and negative short percentages, and joint daily market and 2Y
return betas. Include hedge instruments in the same sleeve. Assign one basket
per sleeve. Copies and imported Pear templates start unallocated. Repeated
contracts in funded sleeves block trading. Drafts stay local to the browser.

Each addition takes a percentage of sleeve gross. The initial chase gets the
remainder. Optimization exchanges weight between pairs of instruments while
preserving signs, 100% gross and a $10 floor in every order. The score is the
sum of squared residual betas plus 0.01 times squared changes from normalized
starting weights. The discrete search can reach a local minimum. Review the
result before execution. Betas and dip percentages are user inputs.

Pear restricts cross-origin browser requests. Build the standalone Chromium
extension with the repository Nix shell active, from frontend:

```sh
bunx vite build --config pear/vite.config.mjs
```

Load frontend/dist/pear as an unpacked extension. Rebuild after a dashboard
build clears dist. Open the toolbar action. Use the editor directly or export a
dashboard draft and import its JSON file. These browser origins have separate
storage. The extension requests access only to the Pear gateway. Its API key
stays in page memory and is sent directly to Pear. Use a read key for imports. A
write key grants live trading access. Disconnect after use.

Select a Hyperliquid trade account. Save creates a new named template. Refitting
with Pear minimums includes reported USD buffers and a 1% sell slippage
estimate. Actual venue checks can differ. Confirm leverage, margin and open
orders on Pear. Review chase submits a single post-only basket on confirmation
and cancels any remainder after 60 seconds. Cancellation can leave partial
exposure. Verify fills and set the weighted mid from Pear. Review each addition
separately. The trigger adds by market order strictly below anchor × (1 − dip
/ 100) after a fully completed chase. Both additions use the same anchor. Cancel
unused orders on Pear at the weekly review.

Local attempt records prevent automatic resubmission in the same browser
profile. After an ambiguous response reconcile on Pear before clearing a record.
Clearing does not cancel anything. Other profiles and devices do not share this
guard. See the
[Pear API](https://docs.pear.garden/api-integration/api-specification).
