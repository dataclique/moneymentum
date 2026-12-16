use crate::persistence::{Projection, Store};

use std::sync::Arc;

use crate::hyperliquid::{HistoryMode, Hyperliquid};
use crate::market_catalog::MarketCatalog;
use crate::market_enablement::MarketEnablement;

pub(crate) struct IngestionServices {
    pub(crate) candles: crate::candle::CandleStore,
    pub(crate) history_mode: HistoryMode,
    pub(crate) hyperliquid: Arc<dyn Hyperliquid>,
    pub(crate) funding: crate::funding::FundingStore,
    pub(crate) max_concurrent_requests: usize,
    pub(crate) market_catalog: Arc<Store<MarketCatalog>>,
    pub(crate) market_catalog_projection: Arc<Projection<MarketCatalog>>,
    pub(crate) market_enablement_projection: Arc<Projection<MarketEnablement>>,
}
