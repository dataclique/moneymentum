# Moneymentum

[![His name is Yang](https://img.youtube.com/vi/FoYC_8cutb0/0.jpg)](https://www.youtube.com/watch?v=FoYC_8cutb0)

Moneymentum is an institutional-grade quant toolkit for crypto portfolio
management. Define portfolios as proportions, not positions. Stage and simulate
before executing. Manage factor exposures, not symbols. Most crypto holders
cannot answer basic questions about their portfolio's factor exposure;
Moneymentum makes those exposures legible and adjustable.

## Status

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

GitButler comes from the pinned
[`dataclique/but.nix`](https://github.com/dataclique/but.nix) flake input, not a
local package copy. Update it with `nix flake update but`. The same input
supplies the `pr-stack-footer` package required by the contribution workflow.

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
