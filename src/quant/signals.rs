//! Cross-sectional ranks for benchmark-hedged momentum and reversion.

use super::{Row, Settings};

pub(super) fn score(name: &str, asset: &[f64], index: &[f64], settings: &Settings) -> Option<Row> {
    let beta = estimate_beta(asset, index, settings.beta);
    let hedged = asset
        .iter()
        .zip(index)
        .rev()
        .take(settings.momentum as usize)
        .rev()
        .map(|(asset_return, index_return)| asset_return - beta * index_return)
        .collect::<Vec<_>>();

    let trend = efficient_return(&hedged)?;
    let recent_start = hedged.len().checked_sub(settings.reversion as usize)?;
    let path_z_score = terminal_z_score(hedged.get(recent_start..)?, settings.reversion)?;

    Some(Row {
        asset: name.to_owned(),
        beta,
        trend,
        path_z_score,
        momentum: 0.,
        reversion: 0.,
        score: 0.,
    })
}

fn estimate_beta(asset: &[f64], index: &[f64], count: u32) -> f64 {
    let mean = index.iter().sum::<f64>() / f64::from(count);
    let variance = index
        .iter()
        .map(|benchmark_return| (benchmark_return - mean).powi(2))
        .sum::<f64>();
    let covariance = asset
        .iter()
        .zip(index)
        .map(|(asset_return, benchmark_return)| asset_return * (benchmark_return - mean))
        .sum::<f64>();

    covariance / variance
}

fn efficient_return(returns: &[f64]) -> Option<f64> {
    let mut total = 0.;
    let mut distance = 0.;

    for &hedged_return in returns {
        if hedged_return <= -1. {
            return None;
        }

        let log_return = hedged_return.ln_1p();
        total += log_return;
        distance += log_return.abs();
    }

    let trend = total.exp_m1() * total.abs() / distance;
    trend.is_finite().then_some(trend)
}

// Compare the terminal wealth with the preceding path levels using Welford's sample variance.
fn terminal_z_score(returns: &[f64], count: u32) -> Option<f64> {
    let mut wealth = 1.;
    let mut mean = 0.;
    let mut squared_deviations = 0.;

    for (observation, hedged_return) in (1..=count).zip(returns) {
        let deviation: f64 = wealth - mean;
        mean += deviation / f64::from(observation);
        squared_deviations = deviation.mul_add(wealth - mean, squared_deviations);
        wealth *= 1. + hedged_return;
    }

    let deviation = (squared_deviations / f64::from(count - 1)).sqrt();
    let z_score = (wealth - mean) / deviation;
    z_score.is_finite().then_some(z_score)
}

fn rank(values: &[f64], target: f64) -> f64 {
    let balance = values
        .iter()
        .map(|observation| {
            if *observation < target {
                1.
            } else if *observation > target {
                -1.
            } else {
                0.
            }
        })
        .sum::<f64>();

    balance / f64::from(u32::try_from(values.len() - 1).unwrap_or(u32::MAX))
}

pub(super) fn blend(rows: &mut [Row]) {
    let trend: Vec<_> = rows.iter().map(|row| row.trend).collect();
    let path_scores: Vec<_> = rows.iter().map(|row| row.path_z_score).collect();

    for row in rows.iter_mut() {
        row.momentum = rank(&trend, row.trend);
        row.reversion = -rank(&path_scores, row.path_z_score);
        row.score = row.momentum.midpoint(row.reversion);
    }

    rows.sort_by(|left, right| {
        right
            .score
            .total_cmp(&left.score)
            .then(left.asset.cmp(&right.asset))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opposing_signals_cancel_and_ties_split_rank() {
        assert!((rank(&[1., 2., 2.], 2.) - 0.5).abs() < 1e-12);
        let mut rows = [(1., 1.), (2., 3.), (3., 2.)].map(|(trend, path_z_score)| Row {
            asset: String::new(),
            beta: 0.,
            trend,
            path_z_score,
            momentum: 0.,
            reversion: 0.,
            score: 0.,
        });

        blend(&mut rows);
        let scores = rows.map(|row| row.score);
        assert!(
            scores
                .iter()
                .zip([0.5, 0., -0.5])
                .all(|(actual, expected)| (actual - expected).abs() < 1e-12)
        );
    }
}
