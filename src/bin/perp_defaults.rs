//! Read a Hyperliquid contracts.csv snapshot and write one Pear candidate per underlying.
use rust_decimal::Decimal;
use std::collections::BTreeMap;

use polars::prelude::{CsvReadOptions, CsvWriter, SerReader, SerWriter, df};
use std::error::Error;
use std::fs::File;

type Candidates = BTreeMap<String, (Decimal, String)>;

fn underlying(contract: &str) -> &str {
    // Explicit aliases only. Native STX is Stacks, while builder STX is Seagate.
    match contract {
        "xyz:ANT" | "para:ANTH" | "io:ANTH" => "ANTHROPIC",
        "xyz:SKHX" | "xyz:SKHY" | "io:SKHX" => "SK HYNIX",
        "xyz:STX" | "para:STX" => "SEAGATE",
        _ => match contract.split_once(':') {
            Some((
                "xyz" | "io" | "para",
                name @ ("NVDA" | "INTC" | "META" | "AAPL" | "GOOGL" | "AMD" | "MU" | "SNDK"
                | "CRCL" | "EWY" | "DRAM" | "AVGO" | "NBIS" | "SMH" | "UNITREE" | "SOXL"
                | "IREN" | "NET" | "CRWD" | "RDDT" | "AAOI" | "LRCX" | "GLW" | "TTWO"
                | "SMCI" | "SOXS" | "COHR"),
            )) => name,
            _ => contract,
        },
    }
}

fn consider(
    picks: &mut Candidates,
    name: &str,
    qty: Decimal,
    mark: Decimal,
) -> Result<(), &'static str> {
    if qty < Decimal::ZERO || mark <= Decimal::ZERO || name.is_empty() {
        return Err("invalid contract, open interest or mark");
    }
    let usd = qty.checked_mul(mark).ok_or("open interest overflow")?;
    let key = underlying(name);
    if picks
        .get(key)
        .is_none_or(|(old, symbol)| usd > *old || (usd == *old && name < symbol.as_str()))
    {
        picks.insert(key.to_owned(), (usd, name.to_owned()));
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let path = std::env::args_os()
        .nth(1)
        .ok_or("usage: perp_defaults contracts.csv")?;
    let table = CsvReadOptions::default()
        .with_infer_schema_length(Some(0))
        .into_reader_with_file_handle(File::open(path)?)
        .finish()?;
    let mut picks = Candidates::new();
    for i in 0..table.height() {
        let field = |key: &str| -> Result<&str, Box<dyn Error>> {
            table
                .column(key)?
                .str()?
                .get(i)
                .ok_or_else(|| format!("missing {key} on row {}", i + 2).into())
        };
        if field("pear")? == "confirmed" {
            consider(
                &mut picks,
                field("contract")?,
                field("openInterest")?.parse()?,
                field("markPx")?.parse()?,
            )?;
        }
    }
    if picks.is_empty() {
        return Err("no confirmed Pear markets".into());
    }
    let mut result = df!(
        "underlying" => picks.keys().map(String::as_str).collect::<Vec<_>>(),
        "contract" => picks.values().map(|(_, name)| name.as_str()).collect::<Vec<_>>(),
        "open_interest_usd" => picks.values().map(|(usd, _)| usd.to_string()).collect::<Vec<_>>()
    )?;
    CsvWriter::new(std::io::stdout()).finish(&mut result)?;
    Ok(())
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
            assert_eq!(picks.get("SK HYNIX").unwrap().1, "io:SKHX");
            assert!(consider(&mut picks, "xyz:SKHX", Decimal::ONE, Decimal::ZERO).is_err());
        }
    }

    #[test]
    fn defaults_use_notional_and_preserve_unrelated_tickers() {
        let mut picks = Candidates::new();
        for (name, qty, mark) in [
            ("xyz:NVDA", 3, 10),
            ("io:NVDA", 4, 5),
            ("STX", 1, 1),
            ("para:STX", 2, 5),
            ("xyz:ANT", 3, 100),
            ("io:ANTH", 1, 2000),
            ("para:ANTH", 1, 100),
        ] {
            consider(&mut picks, name, Decimal::from(qty), Decimal::from(mark)).unwrap();
        }
        assert_eq!(picks.len(), 4);
        assert_eq!(picks.get("NVDA").unwrap().1, "xyz:NVDA");
        assert_eq!(picks.get("ANTHROPIC").unwrap().1, "io:ANTH");
    }
}
