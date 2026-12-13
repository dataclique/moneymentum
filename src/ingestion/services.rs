use event_sorcery::{Projection, Store};
use std::path::PathBuf;
use std::sync::Arc;

use crate::hyperliquid::{HistoryMode, Hyperliquid};
use crate::market_catalog::MarketCatalog;
use crate::market_enablement::MarketEnablement;

pub(crate) struct IngestionServices {
    pub(crate) history_mode: HistoryMode,
    pub(crate) hyperliquid: Arc<dyn Hyperliquid>,
    pub(crate) data_dir: PathBuf,
    pub(crate) max_concurrent_requests: usize,
    pub(crate) market_catalog: Arc<Store<MarketCatalog>>,
    pub(crate) market_catalog_projection: Arc<Projection<MarketCatalog>>,
    pub(crate) market_enablement_projection: Arc<Projection<MarketEnablement>>,
}
