# ADR 0001: event-sorcery as the persistence foundation

- Status: Approved
- Date: 2026-06-18

## Context

At the time of this decision, the backend no longer used event sourcing. The
switch away from a singleton ingestion aggregate removed all
`cqrs-es`/`sqlite-es` usage and replaced it with a plain `ingestion_runs` ledger
-- specifically because the singleton aggregate got stuck reporting `Running`
forever after a crash, forcing unsafe database resets.

Consequences of that history that shape this decision:

- The `events`, `snapshots`, and `ingestion_view` migrations are **orphaned** --
  no code writes them and the tables are empty. The orphaned `snapshots` table
  is even missing the `snapshot_version` column the current schema needs.
- Persisted state today: `ingestion_runs` (raw sqlx), the apalis `Jobs` table
  (apalis-sql 0.7), and file-based parquet/CSV (`markets.csv` holds the
  operator-edited `disable` flag; Open-High-Low-Close-Volume (OHLCV) and funding
  are parquet). **Portfolio state is not persisted** -- target/current weights
  arrive in request bodies; `/beta`, `/risk`, `/portfolio/compare`,
  `/portfolio/simulate`, `/portfolio/exposure` are stateless analytics.

**The goal (from the maintainer):** make
[`event-sorcery`](https://github.com/dataclique/event-sorcery) (v0.2.0-rc2) the
persistence foundation, with **portfolio management as the centerpiece** --
persisted target portfolios (needed later for auto-rebalancing), historic
performance, performance predictions, enabled/disabled markets, and ingestion
lifecycle -- and the model must be **extensible to multiple instruments and
venues** (the SPEC's dual-abstraction principle: abstract both data sources and
execution venues).

**event-sorcery in one paragraph.** A Rust event-sourcing library wrapping
cqrs-es 0.5 plus a SQLite event store. Consumers implement `EventSourced` on a
domain type (associated `Id`/`Event`/`Command`/`Error`/`Jobs`/`Materialized`;
pure `originate`/`evolve`/`initialize`/`transition` methods). `StoreBuilder`
wires exactly one `Store` per aggregate at startup and auto-wires a `Projection`
for `Materialized = Table` aggregates. Side effects go through durable apalis
`Job`s enqueued in the same transaction as the events. `CompactionPolicy` is
`Retain` (keep every event forever) or `CompactAfterSnapshot` (reclaim
pre-snapshot events). The schema registry is itself an event-sourced aggregate
(no extra table) and clears stale snapshots on a `SCHEMA_VERSION` bump.

## Decision

Adopt event-sorcery as the persistence foundation, with these load-bearing
choices:

1. **Decompose the domain by event permanence.** This maps one-to-one onto
   event-sorcery's compaction model and is the spine of the design:
   - **Audit aggregates** (`Retain`) own intentional acts whose replay _is_ the
     history: `Portfolio` (+ its persisted target), `MarketEnablement`,
     `IngestionRun`, `RebalanceExecution`.
   - **Observational aggregates** (`CompactAfterSnapshot`) cache external state
     the system does not author: `MarketCatalog`, `VenuePositions`,
     `PerformancePrediction`. The lone exception is `NavSnapshot`, which stays
     `Retain` because it is the replayable input to historic performance.

2. **Portfolio is the first-class centerpiece and the first domain aggregate.**
   A pure, I/O-free struct entity that owns durable manager intent: identity,
   lifecycle, and the **persisted target** as an immutable `TargetRevised`
   stream of signed weights + a leverage multiplier (SPEC: "portfolios as
   proportions, not positions"), validated abs-sum-to-1 at the command boundary.
   This is the server-side source of truth the future auto-rebalancer reads.

3. **Instruments and venues are value objects, never aggregate keys or bare
   strings.** Every event that names an asset carries an `InstrumentRef`
   (`Perp{venue,symbol}` | `Spot{venue,symbol}` | `NativeAsset{chain,symbol}`)
   and every venue is a `VenueRef`. Adding Jupiter spot, Derive options, or a
   read-only chain is **one variant + one adapter** with zero change to the
   portfolio command/event surface. This is how the dual abstraction is enforced
   structurally rather than by convention.

4. **Net Asset Value (NAV) and historic performance are projection-backed read
   models, never event-writing aggregates.** NAV is derived, not decided.
   Historic performance rebuilds deterministically by folding the retained
   `TargetRevised`, `RebalanceSettled`, and `NavComputed` streams.

5. **Ingestion is re-event-sourced without stuck runs.** Per-run identity (never
   a singleton), a monotone terminal state machine, the "one running" invariant
   enforced by a **same-transaction DB UNIQUE constraint** on the command path
   (not a racy projection read), and an **unconditional bounded startup
   reconciler** that abandons every still-running stream _before_ `/ingest` is
   accepted.

6. **The semver-major dependency upgrade lands first, as a dependency-only
   change**, before any aggregate, so the first domain PR is reviewable for
   correctness rather than fused with a runtime-wide migration and a live worker
   swap.

## Domain model

| Aggregate               | Kind          | Materialized | Compaction           | Id keys on                               | Purpose                                                                                     |
| ----------------------- | ------------- | ------------ | -------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| `Portfolio`             | audit         | Table        | Retain               | `PortfolioId(Uuid)`                      | Identity, lifecycle, and the persisted target (signed weights + leverage). The centerpiece. |
| `MarketEnablement`      | audit         | Table        | Retain               | `(VenueRef, Symbol)`                     | Operator enable/disable decisions (the `markets.csv` disable flag).                         |
| `MarketCatalog`         | observational | Table        | CompactAfterSnapshot | `VenueRef`                               | Exchange-listed universe + per-market metadata, refreshed each ingestion.                   |
| `IngestionRun`          | audit         | Table        | Retain               | `IngestionRunId`                         | Per-run ingestion lifecycle (replaces the raw `ingestion_runs` ledger).                     |
| `VenuePositions`        | observational | Table        | CompactAfterSnapshot | `(PortfolioId, VenueRef)`                | Current on-venue positions per portfolio per venue.                                         |
| `NavSnapshot`           | observational | Table        | **Retain**           | `PortfolioId`                            | Time-stamped cross-venue NAV with gross/net + prices. Feeds historic performance.           |
| `RebalanceExecution`    | audit         | Table        | Retain               | `RebalanceId(Uuid)` under `PortfolioId`  | The audit record of an executed rebalance: routed plan + per-leg fills.                     |
| `PerformancePrediction` | observational | Table        | CompactAfterSnapshot | `PredictionId(Uuid)` under `PortfolioId` | Forward projections over a target revision, scored against realized performance.            |

Plus two **projection-backed read models** (not aggregates): `target_revision`
history (a projection over `Portfolio`'s `TargetRevised` stream) and
`performance_history` (folds `TargetRevised` + `RebalanceSettled` +
`NavComputed`).

### Key events per aggregate

- **Portfolio**: `PortfolioOpened{name, base_currency}`,
  `TargetRevised{weights: Vec<(InstrumentRef, SignedWeight)>, leverage,
  rationale}`,
  `PortfolioRenamed`, `CustodyBound{custody}` (deferred), `PortfolioArchived`.
  Lifecycle is a `status` **field** (not separate Live variants) so
  `$.Live.status` generated columns work on the view.
- **MarketEnablement**: `MarketDisabledByOperator{reason}`,
  `MarketEnabledByOperator`.
- **MarketCatalog**: `VenueUniverseObserved{markets, observed_at}`,
  `MarketDelisted{symbol, observed_at}` (adapter-derived diff).
- **IngestionRun**: `IngestionRunStarted`, `IngestionRunCompleted`,
  `IngestionRunFailed`, `IngestionRunAbandoned` (emitted only by the startup
  reconciler).
- **VenuePositions**:
  `PositionsObserved{positions: Vec<ObservedPosition>,
  observation_id, observed_at}`
  (money fields decimal-encoded; `observation_id` minted by the job before the
  read for idempotent at-least-once redelivery).
- **NavSnapshot**:
  `NavComputed{total_nav_usd, gross_long/short/net,
  per_venue, priced_from, computation_id, oldest_input_observed_at,
  computed_at}`.
- **RebalanceExecution**:
  `RebalanceInitiated{target_revision_seq,
  planned_legs}`, `LegFilled`,
  `LegRejected`, `RebalanceSettled{outcome}`.
- **PerformancePrediction**: `PredictionIssued{model, horizon, projection}`,
  `PredictionRealized{realized_value, error, scored_at}`.

### Cross-cutting design

- **Instruments (data-source half of the dual abstraction).** `InstrumentRef` is
  embedded in payloads, never an aggregate key. Today only `Perp{Hyperliquid,_}`
  and `NativeAsset{Bitcoin,_}` (the read-only BTC of `readonly_portfolio.rs`)
  exist; both are justified by shipped code. The `Option{...}` variant is
  **deliberately deferred** out of the permanent event model until an options
  venue and its conventions (American/European, settlement, multiplier) are real
  -- committing strike/expiry/kind into immutable history now is an unmigratable
  bet (You Aren't Gonna Need It, or YAGNI, applied to event types).
- **Venues (execution half).** Each venue contributes in exactly two pluggable
  places, both keyed on `VenueRef`: an **ingest adapter** (venue state ->
  `Record*` command, via a job) and an **execute adapter** (`ExecuteLegJob`
  dispatches a routed leg). Neither the event vocabulary nor the NAV/risk
  projections branch on which venue it is. Read-only venues (a BTC address)
  register only an ingest adapter and surface as `tradability = ReadOnly`.
- **Target portfolio.** Persisted as `Portfolio`'s `TargetRevised` stream. This
  moves target weights off the request body (where `/risk`, `/simulate`,
  `/compare` read them today) into durable server-side state -- the prerequisite
  the maintainer named for auto-rebalancing. A coexistence period keeps the
  request-body inputs working for ad-hoc staged scenarios during cutover.
- **Enabled markets.** Two cleanly separated streams: `MarketEnablement` (audit)
  for operator decisions, `MarketCatalog` (observational) for the exchange
  universe. The tradable set = catalog listings MINUS operator disables, joined
  over two projections -- replacing `build_markets_frame`'s left-join with a
  structural guarantee that a refresh never clobbers an operator disable. (Note:
  the real consumer is the _ingestion universe selection_ in `refresh_markets`;
  the screener applies no disable filter today.)
- **NAV / historic performance / predictions.** NAV is an observational-but-
  `Retain` aggregate folded from the latest `VenuePositions`, carrying an
  `oldest_input_observed_at` staleness signal so a dead adapter yields
  explicitly-stale NAV rather than a confident wrong number. Historic
  performance is a rebuildable projection over retained streams. Predictions
  persist model forecasts over a referenced target revision and close the loop
  against realized performance.

## Integration mechanics

**Dependency.** event-sorcery's crates carry package version `0.1.0` but are
released under git tag `0.2.0-rc2`, so a crates.io version dep is impossible --
git+tag is mandatory. Depend on `event-sorcery` only (it re-exports what it
needs from `sqlite-es`/`cqrs-es`); keep all event-sourcing surface behind its
API.

```toml
event-sorcery = { git = "https://github.com/dataclique/event-sorcery", tag = "0.2.0-rc2" }
```

**Forced upgrades** (event-sorcery pins these; they are semver-incompatible with
ours, so they are unavoidable, not optional):

| Dep                   | From   | To                          | Why                                                                                          |
| --------------------- | ------ | --------------------------- | -------------------------------------------------------------------------------------------- |
| `sqlx`                | 0.8.6  | 0.9.0                       | `StoreBuilder::new(pool)` takes a sqlx 0.9 `SqlitePool`; our single shared pool must be 0.9. |
| `apalis`              | 0.7.4  | `=1.0.0-rc.9`               | event-sorcery's jobs ride apalis 1.0-rc on the 0.9 pool.                                     |
| `apalis-sql` (sqlite) | 0.7.4  | `apalis-sqlite =1.0.0-rc.8` | The SQLite backend split into `apalis-sqlite` in 1.0-rc.                                     |
| `cqrs-es`             | (none) | `0.5.0`                     | Add **only** if a cqrs-es type leaks into app/test code; pin to match.                       |

**apalis consolidation.** apalis-sql 0.7 stores the job payload as `job TEXT`;
apalis-sqlite 1.0-rc stores it as `job BLOB`. One `Jobs` table cannot satisfy
both, and two sqlx majors cannot share a pool. So the existing `IngestionJob`
worker **consolidates onto event-sorcery's single apalis 1.0-rc stack** -- there
is exactly one apalis in the tree afterward. In-flight 0.7 jobs are not migrated
(ingestion jobs are short-lived, re-triggerable via `POST /ingest`, and the
startup reconciler fails any orphaned run); the migration creates the 1.0-rc
`Jobs` table fresh.

**Migration reconciliation** (forward-only; all affected tables are empty):

1. `DROP TABLE IF EXISTS ingestion_view` (unused after the switch to the
   ingestion ledger).
2. Reconcile the event store to event-sorcery's canonical schema -- `events`
   already matches; recreate `snapshots` with the missing
   `snapshot_version BIGINT NOT NULL DEFAULT 0`. Net effect equals
   event-sorcery's `init` migration.
3. Create the apalis-sqlite 1.0-rc `Jobs` table (BLOB) as consumer-owned Data
   Definition Language (DDL), replacing the runtime `SqliteStorage::setup` probe
   and the `set_ignore_missing` ordering hack (no second migrator competes for
   `_sqlx_migrations` anymore).

**Startup wiring** (`app()` in `src/lib.rs`): one sqlx 0.9 pool -> plain
forward-only `sqlx::migrate!` -> build exactly one `Store` per aggregate via
`StoreBuilder` (schema reconcile + stale-snapshot clearing happen inside
`build()`) -> inject each `Store`/`Projection` into the Axum router via
`.with_state` -> spawn the single apalis 1.0-rc `Monitor`. Production reads go
through `Projection::load/
load_all/filter`, never raw SQL on the event/view
tables.

## Consequences

- The sqlx + apalis upgrade is semver-breaking and touches the live ingestion
  worker; isolating it as a dependency-only first epic keeps later PRs
  reviewable, but the whole foundation blocks on it landing green.
- Money in event payloads (positions, NAV, fills) is a decimal-encoded type from
  the first event version, because events are permanent and `f64` cannot
  represent decimal amounts exactly. Deferring would make the decimal switch a
  historical-event rewrite.
- The `Option` instrument variant is excluded from the permanent event model
  until an options venue is real.
- Composite keys (`MarketId`, `(PortfolioId, VenueRef)`) get an explicit,
  collision-free `Display`/`FromStr` encoding gated by a property test before
  any stream is written -- a delimiter collision corrupts an append-only log
  irreversibly.
- The "one running ingestion" invariant stays as strong as today (409 Conflict)
  via a same-transaction DB UNIQUE constraint; the startup reconciler is an
  unconditional bounded pass that completes before `/ingest` is accepted, so a
  crash-and-fast-restart cannot wedge a run -- preventing stuck runs.
- `NavSnapshot` is `Retain` (not compacted) because reactors and `rebuild_all`
  replay events, not snapshots; historic performance can always be rebuilt.
- Server-side venue position reads are **net-new** work (positions arrive in the
  `/portfolio/exposure` request body today; only the UBTC price is fetched
  server-side), so the positions/NAV epic builds adapters and runs a coexistence
  period -- it is not a refactor.
- Struct entities with a `status` field (`Portfolio`, `IngestionRun`) get
  `$.Live.status` generated columns; enum/nested-collection entities
  (`VenuePositions`, `MarketCatalog`) filter via `Projection::load` + Rust-side
  filter. This shape decision is committed per aggregate up front to avoid a
  later `SCHEMA_VERSION` bump that clears snapshots.

## Rejected alternatives

- **MarketCatalog/MarketEnablement as the first beachhead.** Its only write
  trigger is the ingestion refresh flow, so it is not the self-contained slice
  it appears to be, and the "screener depends on the tradable filter"
  justification is false (`tradable_from_frame` is consumed only inside
  `refresh_markets`).
- **IngestionRun as the first beachhead.** It is the single highest-risk
  aggregate (a stuck run can block all subsequent ingestion) and forces the
  hardest correctness design when we are currently least familiar with the
  framework. It lands after Portfolio on a proven foundation.
- **Concurrency guards via reading an eventually-consistent projection.**
  Unsound -- pure handlers cannot read projections and the view lags the stream,
  so two concurrent commands can both pass. Strictly weaker than the DB UNIQUE
  constraint that ships today.
- **Compacting the NAV stream** with the performance projection as the only
  history backstop -- strands irreplaceable history in a non-authoritative
  table.
- **NAV or historic performance as event-writing aggregates** -- they are
  derived rollups, not decisions; an anti-pattern.
- **Keeping apalis 0.7 alongside event-sorcery's apalis 1.0-rc** by co-managing
  one `Jobs` table -- impossible (TEXT vs BLOB job column; two sqlx majors
  cannot share a pool).

## Integration constraints

The portfolio and ingestion aggregates share one event store and compatible sqlx
and apalis versions. Portfolio revisions and the tradable market universe supply
cross-venue valuation. Retained NAV snapshots support historical performance and
prediction scoring. Rebalance audit records distinguish venue-routed legs.

## Amendment (2026-07-01): ingestion job enqueue is atomic with the Started event

The original ingestion implementation used `IngestionRun` with `type Jobs =
Nil`
and enqueued the ingestion job from the `/ingest` handler with a separate
`SqliteStorage::push`, run _after_ `create_run` committed the `Started` event.
That is not atomic: a crash or a push failure in the window between the
committed `Started` event and the enqueue leaves a run stuck `Running` with no
job behind it. Because the recovery reconciler only sweeps at startup, the "one
running" slot then stays wedged until the next restart -- the same failure mode
as the original singleton aggregate. It also contradicted this ADR's own
principle that "side effects go through durable apalis `Job`s enqueued in the
same transaction as the events."

The correction aligns the implementation with that principle: `IngestionRun`
declares `type Jobs = jobs![IngestionJob]` and enqueues the job from
`initialize` through the `JobQueue` handle. event-sorcery flushes that buffer on
the event store's own connection _inside_ the event-commit transaction, so the
job is queued if and only if the `Started` event commits -- there is no orphan
window, and the handler no longer has a push to compensate for. The `Start`
command carries the `IngestionRunId` (the handler does not receive the aggregate
id) so `initialize` can address the job. The worker moves off the raw
`SqliteStorage`/`WorkerBuilder` wiring onto event-sorcery's `JobBackend` +
`build_supervised_worker!`, which polls the `IngestionJob::KIND` queue the
enqueue side writes and applies the shared retry/backoff/circuit-breaker policy.

Consequence for tests: event-sorcery's `test-support` gates a 4-argument `work`
handler that pulls a `FailureInjector` from worker data, so the crate gains a
forwarded `test-support` feature (enabled for the whole `cargo test` graph via a
self dev-dependency) and the worker registers an idle `FailureInjector` under
that feature. Production builds omit it entirely.
