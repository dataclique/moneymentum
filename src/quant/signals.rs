//! Cross-sectional ranks for benchmark-hedged momentum and reversion.

use super::{Row, Settings};

pub(super) struct Signal {
    asset: String,
    beta: f64,
    trend: f64,
    path_z_score: f64,
}

pub(super) fn score(
    name: &str,
    asset: &[f64],
    index: &[f64],
    settings: &Settings,
) -> Option<Signal> {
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

    Some(Signal {
        asset: name.to_owned(),
        beta,
        trend,
        path_z_score,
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
    let (total, distance) = returns
        .iter()
        .try_fold((0., 0.), |(total, distance), &step| {
            let change = (step > -1.).then(|| step.ln_1p())?;
            Some((total + change, distance + change.abs()))
        })?;

    let trend = total.exp_m1() * total.abs() / distance;
    trend.is_finite().then_some(trend)
}

struct WealthPath {
    wealth: f64,
    mean: f64,
    squared_deviations: f64,
}

impl WealthPath {
    const START: Self = Self {
        wealth: 1.,
        mean: 0.,
        squared_deviations: 0.,
    };

    // Welford's update includes the level before each return, excluding terminal wealth.
    fn advance(self, (observation, change): (u32, &f64)) -> Self {
        let deviation = self.wealth - self.mean;
        let mean = self.mean + deviation / f64::from(observation);

        Self {
            wealth: self.wealth * (1. + change),
            mean,
            squared_deviations: deviation.mul_add(self.wealth - mean, self.squared_deviations),
        }
    }
}

fn terminal_z_score(returns: &[f64], count: u32) -> Option<f64> {
    let path = (1..=count)
        .zip(returns)
        .fold(WealthPath::START, WealthPath::advance);
    let deviation = (path.squared_deviations / f64::from(count - 1)).sqrt();
    let z_score = (path.wealth - path.mean) / deviation;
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

pub(super) fn blend(signals: Vec<Signal>) -> Vec<Row> {
    let trend: Vec<_> = signals.iter().map(|signal| signal.trend).collect();
    let path_scores: Vec<_> = signals.iter().map(|signal| signal.path_z_score).collect();

    let mut rows = signals
        .into_iter()
        .map(|signal| {
            let momentum = rank(&trend, signal.trend);
            let reversion = -rank(&path_scores, signal.path_z_score);
            Row {
                asset: signal.asset,
                beta: signal.beta,
                trend: signal.trend,
                path_z_score: signal.path_z_score,
                momentum,
                reversion,
                score: momentum.midpoint(reversion),
            }
        })
        .collect::<Vec<_>>();

    rows.sort_by(|left, right| {
        right
            .score
            .total_cmp(&left.score)
            .then(left.asset.cmp(&right.asset))
    });
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timeframe::Timeframe;

    #[test]
    fn trend_and_reversion_use_different_windows() {
        let settings = Settings {
            interval: Timeframe::OneHour,
            benchmark: "BTC".into(),
            beta: 4,
            momentum: 3,
            reversion: 2,
        };
        let index = [0.01, -0.01, 0., 0.];
        let row = score("X", &[0.01, -0.01, 0.1, -0.05], &index, &settings).unwrap();

        assert!((row.beta - 1.).abs() < 1e-12);
        assert!((row.path_z_score - (1.045 - 1.05) / 0.005_f64.sqrt()).abs() < 1e-10);
        assert!(
            (row.trend - 0.045 * 1.045_f64.ln() / (1.1_f64.ln() - 0.95_f64.ln())).abs() < 1e-10
        );
    }

    #[test]
    fn opposing_signals_cancel_and_ties_split_rank() {
        assert!((rank(&[1., 2., 2.], 2.) - 0.5).abs() < 1e-12);
        let signals = [(1., 1.), (2., 3.), (3., 2.)].map(|(trend, path_z_score)| Signal {
            asset: String::new(),
            beta: 0.,
            trend,
            path_z_score,
        });

        let scores = blend(signals.into())
            .into_iter()
            .map(|row| row.score)
            .collect::<Vec<_>>();
        assert!(
            scores
                .iter()
                .zip([0.5, 0., -0.5])
                .all(|(actual, expected)| (actual - expected).abs() < 1e-12)
        );
    }
}
