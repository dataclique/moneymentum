//! Read a Hyperliquid contracts.csv snapshot and write one Pear candidate per underlying.

use polars::prelude::{
    CsvReadOptions, CsvWriter, DataFrame, PolarsError, SerReader, SerWriter, df,
};
use rust_decimal::Decimal;
use std::collections::BTreeMap;
use std::env::args_os;
use std::fs::File;
use std::io;
use thiserror::Error;

const SHARED_TICKERS: &[&str] = &[
    "NVDA", "INTC", "META", "AAPL", "GOOGL", "AMD", "MU", "SNDK", "CRCL", "EWY", "DRAM", "AVGO",
    "NBIS", "SMH", "UNITREE", "SOXL", "IREN", "NET", "CRWD", "RDDT", "AAOI", "LRCX", "GLW", "TTWO",
    "SMCI", "SOXS", "COHR",
];

type Candidates = BTreeMap<String, Candidate>;

struct Candidate {
    contract: String,
    open_interest_usd: Decimal,
}

#[derive(Debug, Error)]
enum SelectionError {
    #[error("usage: perp_defaults contracts.csv")]
    MissingPath,
    #[error("missing {column} on row {row}")]
    MissingField { column: &'static str, row: usize },
    #[error("invalid contract, open interest or mark")]
    InvalidContract,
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

fn select_contracts(contracts: &DataFrame) -> Result<Candidates, SelectionError> {
    let mut picks = Candidates::new();

    for row_index in 0..contracts.height() {
        let field =
            |column: &'static str| {
                contracts.column(column)?.str()?.get(row_index).ok_or(
                    SelectionError::MissingField {
                        column,
                        row: row_index + 2,
                    },
                )
            };

        if field("pear")? != "confirmed" {
            continue;
        }

        consider(
            &mut picks,
            field("contract")?,
            field("openInterest")?.parse()?,
            field("markPx")?.parse()?,
        )?;
    }

    if picks.is_empty() {
        return Err(SelectionError::NoMarkets);
    }

    Ok(picks)
}

fn consider(
    picks: &mut Candidates,
    contract: &str,
    open_interest: Decimal,
    mark_price: Decimal,
) -> Result<(), SelectionError> {
    if open_interest < Decimal::ZERO || mark_price <= Decimal::ZERO || contract.is_empty() {
        return Err(SelectionError::InvalidContract);
    }

    let open_interest_usd = open_interest
        .checked_mul(mark_price)
        .ok_or(SelectionError::NotionalOverflow)?;
    let underlying = underlying(contract);

    if picks.get(underlying).is_none_or(|current| {
        open_interest_usd > current.open_interest_usd
            || (open_interest_usd == current.open_interest_usd
                && contract < current.contract.as_str())
    }) {
        picks.insert(
            underlying.to_owned(),
            Candidate {
                contract: contract.to_owned(),
                open_interest_usd,
            },
        );
    }

    Ok(())
}

fn underlying(contract: &str) -> &str {
    // Explicit aliases only. Native STX is Stacks, while builder STX is Seagate.
    match contract {
        "xyz:ANT" | "para:ANTH" | "io:ANTH" => "ANTHROPIC",
        "xyz:SKHX" | "xyz:SKHY" | "io:SKHX" => "SK HYNIX",
        "xyz:STX" | "para:STX" => "SEAGATE",
        _ => shared_ticker(contract).unwrap_or(contract),
    }
}

fn shared_ticker(contract: &str) -> Option<&str> {
    let (venue, ticker) = contract.split_once(':')?;

    (matches!(venue, "xyz" | "io" | "para") && SHARED_TICKERS.contains(&ticker)).then_some(ticker)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_notional_has_a_stable_winner() {
        for names in [["xyz:SKHY", "io:SKHX"], ["io:SKHX", "xyz:SKHY"]] {
            let mut picks = Candidates::new();

            for name in names {
                consider(&mut picks, name, Decimal::ONE, Decimal::ONE).unwrap();
            }

            assert_eq!(picks.get("SK HYNIX").unwrap().contract, "io:SKHX");
            assert!(consider(&mut picks, "xyz:SKHX", Decimal::ONE, Decimal::ZERO).is_err());
        }
    }

    #[test]
    fn defaults_use_notional_and_preserve_unrelated_tickers() {
        let mut picks = Candidates::new();
        for (name, quantity, mark) in [
            ("xyz:NVDA", 3, 10),
            ("io:NVDA", 4, 5),
            ("STX", 1, 1),
            ("para:STX", 2, 5),
            ("xyz:ANT", 3, 100),
            ("io:ANTH", 1, 2000),
            ("para:ANTH", 1, 100),
        ] {
            consider(
                &mut picks,
                name,
                Decimal::from(quantity),
                Decimal::from(mark),
            )
            .unwrap();
        }

        assert_eq!(picks.len(), 4);
        assert_eq!(picks.get("NVDA").unwrap().contract, "xyz:NVDA");
        assert_eq!(picks.get("ANTHROPIC").unwrap().contract, "io:ANTH");
    }
}
