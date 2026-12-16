# Moneymentum

[![His name is Yang](https://img.youtube.com/vi/FoYC_8cutb0/0.jpg)](https://www.youtube.com/watch?v=FoYC_8cutb0)

Moneymentum is an institutional-grade quant toolkit for crypto portfolio
management. Define portfolios as proportions, not positions. Stage and simulate
before executing. Manage factor exposures, not symbols. Most crypto holders
cannot answer basic questions about their portfolio's factor exposure;
Moneymentum makes those exposures legible and adjustable.

## Local database

Enter the development shell and run `devenv up`. Leave it running while you use
the backend or run Rust tests. PostgreSQL 17 listens on a private Unix socket in
the checkout. The shell sets `PGHOST`, `DATABASE_URL` and `TEST_DATABASE_URL`.
Connect with `psql -X -U moneymentum -d moneymentum`.

The first start provisions separate `moneymentum` and `moneymentum_test`
databases. Server and ingest startup apply the Event Sorcery and application
migrations. The cutover starts empty and leaves existing SQLite files untouched.
Hyperliquid candles are retained as events per interval. PostgreSQL updates
`candle_projection` in the append transaction. To rebuild this read model from
events, run `SELECT rebuild_candle_projection();`. Funding follows the same
pattern with `funding_projection` and `SELECT rebuild_funding_projection();`.
Ingestion does not require a data directory.

## Status

- **+ Sleeve** in Portfolio creates target baskets with wallet sync. See
  [Portfolio sleeves](#portfolio-sleeves).
- **App entry** at `/` redirects to `/portfolio`.
- **Portfolio** is a research scratchpad for intended positions. Saving a basket
  does not place orders or import live positions.
- **Frontend prototype** at `/prototype`: design reference for the target UI.
- **Backend** (active development): Rust + Axum API, Polars analytics,
  PostgreSQL-backed ingestion runs and job queue. Ingests Hyperliquid
  open-high-low-close-volume (OHLCV) and funding rates on a built-in schedule
  (and on demand via
  `cargo run --bin moneymentum-ingest -- --config
  config.toml`); computes
  rolling beta to BTC and serves per-asset factor scores via
  `GET /factors/<timeframe>`.
- **Vault program** (planned): Anchor program on Solana for non-custodial
  managed deposits with two-phase withdrawal.

## Documentation

| Doc                                  | Purpose                                                      |
| ------------------------------------ | ------------------------------------------------------------ |
| [SPEC.md](./SPEC.md)                 | Product vision and target architecture                       |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Issue-based contributor workflow and completion requirements |
| [AGENTS.md](./AGENTS.md)             | Per-repo rules for AI coding agents                          |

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

## Application deployment

A push to `master` or a manual `Deploy` dispatch on `master` requests a release
through GitHub Actions. Review the commit and approve `shared-production` to
build and activate the application over IAP. Both triggers use the same release
profile, strict SSH host verification and rollback checks.

The workflow refuses activation if generation links exist without an active
profile or the latest generation is not active. This keeps the current release
as the rollback target for upgrades. After deployment it checks the exact build
before probing the local service. If initial activation fails and the host is
reachable, it stops the service and removes both the profile and its first
generation only if they still identify that build. After activation, the
workflow checks the public health response, mounted script URL and served
JavaScript against the build. A public probe failure fails the job without
reverting an otherwise healthy local release.

The shared release targets `https://dataclique.tech/moneymentum/`. The HTTPS
proxy must strip `/moneymentum/` before forwarding to the loopback server,
including for API requests and assets. There is no public IP fallback. The
standalone frontend build still targets `/`.

The host owner imports `moneymentum.nixosModules.application` into the system
configuration first. The module requires `/mnt/data`, reserves `/mnt/data/prod`
for Moneymentum, and serves the frontend and `/api/` on `127.0.0.1:8080`. Keep
the backend port 8000 behind the host firewall. Public ingress and TLS belong to
the host owner. No data is copied from the existing deployment.

The host operator manages cloud provisioning. The application profile switches
the API, production configuration and frontend together. Profile rollback does
not undo database writes. Use `nix run .#rekey` to update application secret
recipients.

## Market data ingestion

The backend checks 15m, 1h, 1d and 1w candles and hourly funding at startup and
every minute. Missing or stale archives and interrupted jobs use the same Apalis
queue as scheduled ingestion. A running job owns its interval. Retry attempts
wait five minutes from the previous start unless it was abandoned. The sleeve
panel polls for missing daily candles and funding automatically.

### Reading ingestion logs

- Is this a historical backfill or an hourly update? The ingestion plan splits
  markets into already current, backfill (no checkpoint or forced history), and
  incremental (refresh from a checkpoint).
- What has reached PostgreSQL? Ingestion progress counts markets only after
  their batches commit. Row counts include overlapping observations.
- What remains after a timeout? The interruption summary counts markets without
  a confirmed commit. Recovery checks the stored timestamps again, so the next
  plan can skip markets already current.

## Portfolio sleeves

Portfolio is a research scratchpad. Select **+ Sleeve**, set gross USD and
allocate a percentage. Search for a contract, toggle Long or Short, and enter a
positive weight or dollar amount. Include hedges in the same sleeve. Tab moves
from ticker to weight to the next ticker. Outside inputs use j/k to move, w for
weight, n for notional, a for asset, s for side, l for a new leg and d to remove
a leg. The table shows intended baskets only. Saving a template places no
orders. Duplicate and imported baskets start unallocated. Repeated funded
contracts block Pear saves.

**Connect wallet** opens the wallet picker, requests a signature for a
single-use challenge and continues to Pear authorization. **Sync draft to
Moneymentum** in the portfolio menu writes a PostgreSQL revision. **Load
Moneymentum draft** retrieves the synced revision. Export local changes before
reloading a conflicting version. Local drafts use separate browser storage per
wallet. Import guest or legacy drafts explicitly. For HTTPS set the service
environment variable `MONEYMENTUM_ORIGIN` to the exact public origin without a
trailing slash. Loopback HTTP works in development. The backend applies the
PostgreSQL migrations on startup.

**Optimize** estimates market and para:2Y betas jointly using matched completed
daily simple returns with an intercept. Rates exposure is to the contract
return. Preview searches whole percentage weights by pair exchanges, preserving
sides and reducing squared residual betas plus 0.01 times squared weight drift.
This is a local search. Apply commits the preview to the browser draft.

Each basket addition has a share, horizon and target touch frequency. The chase
gets the remainder. For each complete rolling window the estimator measures the
largest decline from its starting signed geometric basket ratio across daily
closes. The selected dip was reached in at least the target fraction of windows.
The preview applies it to current mids. Overlapping windows are dependent. Daily
touches cannot establish intraday fills.

Sizing checks every entry against the larger of $10 and the instrument minimum,
with 1% short slippage, quantity step rounding and the reported buffer. The
optional split adjustment minimizes squared dollar changes subject to those
floors. Recheck the live minimum in Pear as prices move.

Pear authorization uses OAuth with PKCE. A single Hyperliquid account is
selected automatically. Choose one if several are linked. Confirm **Save to
Pear** on each sleeve to create its own basket. The write grant also permits
trading at Pear. The backend relays short-lived OAuth credentials without
persisting them. Wallet keys remain in the wallet.

Pear baskets load automatically. A unique match on assets and sides shows
**Live** and **Target** in the same sleeve. Unmatched baskets appear as separate
sleeves. In the live view, enter a signed percentage to scale all remaining
quantities together or close the whole position. Draft edits cannot replace live
components. **Review chase** opens just the initial entry of a new sleeve.
Trigger orders remain separate in Pear. Review the account, amounts and deadline
action before confirming. Global settings beside the theme control apply to
future chases. By default the chase threshold is 0.10% with a two-second
cooldown. After two minutes the remainder fills at market subject to slippage.
Opening or increasing a basket checks isolated leverage against a 3× default
cap. Review any reductions before confirming. They apply to the account's market
and can persist even if the chase fails. Cross margin is unchanged.

Keep the page open for execution tracking. Returning to the same account resumes
tracking from this browser. After a complete open or scale, Moneymentum requests
initial-weight auto-rebalance and checks Pear's response. The estimated minimum
drift is the largest buffered leg minimum divided by current gross, rounded up
to a basis point. Check partial fills and unconfirmed automation in Pear.
