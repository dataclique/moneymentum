//! Read a Hyperliquid contracts.csv snapshot and write one Pear candidate per underlying.

use polars::prelude::{
    CsvReadOptions, CsvWriter, DataFrame, PolarsError, SerReader, SerWriter, df,
};
use rust_decimal::Decimal;
use std::collections::{BTreeMap, BTreeSet};
use std::env::args_os;
use std::fs::File;
use std::io;
use thiserror::Error;

const ALIASES: &str = include_str!("../../config/perp-aliases.toml");

type Candidates = BTreeMap<String, Candidate>;

#[derive(Clone)]
struct Candidate {
    contract: String,
    open_interest_usd: Decimal,
}

#[derive(Debug, Error)]
enum SelectionError {
    #[error("usage: perp_defaults contracts.csv")]
    MissingPath,
    #[error(transparent)]
    Aliases(#[from] toml::de::Error),
    #[error("missing {column} on row {row}")]
    MissingField { column: &'static str, row: usize },
    #[error("invalid contract, open interest or mark")]
    InvalidContract,
    #[error("ambiguous underlying label")]
    DuplicateIdentity,
    #[error("open interest overflow")]
    NotionalOverflow,
    #[error("no confirmed Pear markets")]
    NoMarkets,
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Polars(#[from] PolarsError),
    #[error(transparent)]
    Decimal(#[from] rust_decimal::Error),
}

fn main() -> Result<(), SelectionError> {
    let path = args_os().nth(1).ok_or(SelectionError::MissingPath)?;
    let contracts = CsvReadOptions::default()
        .with_infer_schema_length(Some(0))
        .into_reader_with_file_handle(File::open(path)?)
        .finish()?;

    let picks = select_contracts(&contracts)?;
    let mut output = df!(
        "underlying" => picks.keys().map(String::as_str).collect::<Vec<_>>(),
        "contract" => picks.values().map(|pick| pick.contract.as_str()).collect::<Vec<_>>(),
        "open_interest_usd" => picks.values().map(|pick| pick.open_interest_usd.to_string()).collect::<Vec<_>>()
    )?;

    CsvWriter::new(io::stdout()).finish(&mut output)?;
    Ok(())
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Identity<'snapshot> {
    Known(&'snapshot str),
    BuilderTicker(&'snapshot str),
}

struct Listing<'snapshot> {
    identity: Identity<'snapshot>,
    candidate: Candidate,
    oracle: Option<Decimal>,
}

fn select_contracts(contracts: &DataFrame) -> Result<Candidates, SelectionError> {
    let aliases = toml::from_str::<BTreeMap<String, String>>(ALIASES)?;
    let pear = contracts.column("pear")?.str()?;
    let mut listings = (0..contracts.height())
        .filter(|&index| pear.get(index) == Some("confirmed"))
        .map(|index| listing(contracts, &aliases, index))
        .collect::<Result<Vec<_>, _>>()?;

    if listings.is_empty() {
        return Err(SelectionError::NoMarkets);
    }

    listings.sort_by(|left, right| left.identity.cmp(&right.identity));
    let groups = listings.chunk_by(|left, right| left.identity == right.identity);
    let reserved = listings
        .iter()
        .filter_map(|listing| match listing.identity {
            Identity::Known(name) => Some(name),
            Identity::BuilderTicker(_) => None,
        })
        .collect::<BTreeSet<_>>();

    groups
        .flat_map(|group| defaults(group, &reserved))
        .try_fold(Candidates::new(), |mut picks, (name, candidate)| {
            if picks.insert(name, candidate).is_some() {
                return Err(SelectionError::DuplicateIdentity);
            }
            Ok(picks)
        })
}

fn listing<'snapshot>(
    contracts: &'snapshot DataFrame,
    aliases: &'snapshot BTreeMap<String, String>,
    index: usize,
) -> Result<Listing<'snapshot>, SelectionError> {
    let field = |column: &'static str| {
        contracts
            .column(column)?
            .str()?
            .get(index)
            .ok_or(SelectionError::MissingField {
                column,
                row: index + 2,
            })
    };
    let optional = |column| -> Result<Option<&str>, PolarsError> {
        if contracts.get_column_index(column).is_none() {
            return Ok(None);
        }
        Ok(contracts
            .column(column)?
            .str()?
            .get(index)
            .map(str::trim)
            .filter(|text| !text.is_empty()))
    };

    let contract = field("contract")?.trim();
    let quantity: Decimal = field("openInterest")?.parse()?;
    let mark: Decimal = field("markPx")?.parse()?;
    if quantity < Decimal::ZERO || mark <= Decimal::ZERO || contract.is_empty() {
        return Err(SelectionError::InvalidContract);
    }

    let identity =
        match optional("underlying")?.or_else(|| aliases.get(contract).map(String::as_str)) {
            Some(name) => Identity::Known(name),
            None => match contract.split_once(':') {
                Some(("", _) | (_, "")) => return Err(SelectionError::InvalidContract),
                Some((_, ticker)) => Identity::BuilderTicker(ticker),
                None => Identity::Known(contract),
            },
        };

    Ok(Listing {
        identity,
        oracle: optional("oraclePx")?.map(str::parse).transpose()?,
        candidate: Candidate {
            contract: contract.to_owned(),
            open_interest_usd: quantity
                .checked_mul(mark)
                .ok_or(SelectionError::NotionalOverflow)?,
        },
    })
}

// A ticker alone is insufficient. Require every builder quote to agree within 1%.
fn consistent_quotes(group: &[Listing<'_>]) -> bool {
    let Some(first) = group.first().and_then(|listing| listing.oracle) else {
        return false;
    };
    let bounds = group
        .iter()
        .try_fold((first, first), |(low, high), listing| {
            let price = listing.oracle?;
            Some((low.min(price), high.max(price)))
        });

    bounds
        .is_some_and(|(low, high)| low > Decimal::ZERO && high - low <= low / Decimal::ONE_HUNDRED)
}

fn defaults(group: &[Listing<'_>], reserved: &BTreeSet<&str>) -> Vec<(String, Candidate)> {
    let Some(winner) = group.iter().max_by(|left, right| {
        let left = &left.candidate;
        let right = &right.candidate;
        left.open_interest_usd
            .cmp(&right.open_interest_usd)
            .then_with(|| right.contract.cmp(&left.contract))
    }) else {
        return Vec::new();
    };

    let name = match winner.identity {
        Identity::Known(name) => name.to_owned(),
        Identity::BuilderTicker(ticker) if group.len() > 1 && consistent_quotes(group) => {
            if reserved.contains(ticker) {
                format!("builder:{ticker}")
            } else {
                ticker.to_owned()
            }
        }
        Identity::BuilderTicker(_) => {
            return group
                .iter()
                .map(|listing| {
                    let candidate = &listing.candidate;
                    (candidate.contract.clone(), candidate.clone())
                })
                .collect();
        }
    };

    vec![(name, winner.candidate.clone())]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_aliases_across_units_and_breaks_ties_by_name() {
        for names in [["xyz:SKHY", "io:SKHX"], ["io:SKHX", "xyz:SKHY"]] {
            let contracts = df!(
                "contract" => names,
                "pear" => ["confirmed"; 2],
                "openInterest" => ["2", "1"],
                "markPx" => ["1", "2"]
            )
            .unwrap();
            let picks = select_contracts(&contracts).unwrap();
            assert_eq!(picks.len(), 1);
            assert_eq!(picks.get("SK HYNIX").unwrap().contract, "io:SKHX");
        }
    }

    #[test]
    fn separates_inconsistent_or_missing_quotes() {
        let contracts = df!(
            "contract" => ["a:ONE", "b:ONE", "a:TWO", "b:TWO"],
            "pear" => ["confirmed"; 4],
            "oraclePx" => ["10", "50", "20", ""],
            "openInterest" => ["2"; 4],
            "markPx" => ["1"; 4]
        )
        .unwrap();
        assert_eq!(select_contracts(&contracts).unwrap().len(), 4);
    }

    #[test]
    fn prefers_dollar_open_interest_over_contract_count() {
        let contracts = df!(
            "contract" => ["xyz:ANT", "io:ANTH"],
            "pear" => ["confirmed"; 2],
            "openInterest" => ["3", "1"],
            "markPx" => ["100", "2000"]
        )
        .unwrap();
        let picks = select_contracts(&contracts).unwrap();
        let winner = picks.get("ANTHROPIC").unwrap();
        assert_eq!(winner.contract, "io:ANTH");
        assert_eq!(winner.open_interest_usd, Decimal::from(2000));
    }

    #[test]
    fn rejects_invalid_marks() {
        let contracts = df!(
            "contract" => ["BTC"],
            "pear" => ["confirmed"],
            "openInterest" => ["2"],
            "markPx" => ["0"]
        )
        .unwrap();
        assert!(matches!(
            select_contracts(&contracts),
            Err(SelectionError::InvalidContract)
        ));
    }

    #[test]
    fn discovers_builder_listings_and_preserves_native_collisions() {
        let contracts = df!(
            "contract" => ["new:AAA", "other:AAA", "AAA", "skip:AAA"],
            "pear" => ["confirmed", "confirmed", "confirmed", "unknown"],
            "oraclePx" => ["10"; 4],
            "openInterest" => ["1", "3", "2", "500"],
            "markPx" => ["10"; 4]
        )
        .unwrap();

        let picks = select_contracts(&contracts).unwrap();
        assert_eq!(picks.len(), 2);
        assert_eq!(picks.get("AAA").unwrap().contract, "AAA");
        assert_eq!(picks.get("builder:AAA").unwrap().contract, "other:AAA");
    }

    #[test]
    fn explicit_identity_handles_aliases_and_ticker_collisions() {
        let contracts = df!(
            "contract" => ["new:BBB", "other:CCC", "new:DDD", "other:DDD"],
            "pear" => ["confirmed"; 4],
            "underlying" => ["Issuer", "Issuer", "Alpha", "Beta"],
            "oraclePx" => ["20", "500", "40", "40"],
            "openInterest" => ["2", "1", "1", "1"],
            "markPx" => ["20", "500", "40", "40"]
        )
        .unwrap();

        let picks = select_contracts(&contracts).unwrap();
        assert_eq!(picks.len(), 3);
        assert_eq!(picks.get("Issuer").unwrap().contract, "other:CCC");
    }
}
