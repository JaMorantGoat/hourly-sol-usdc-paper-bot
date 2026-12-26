// Hourly SOL/USDC Paper Trading Challenge (Dec 25) — make.fun bounty entry.
// https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc
//
// Strategy: "asymmetric exposure, patient rotation".
//
// The final window is 72 hourly bars with no warm-up assumed, long-only,
// 25% per-name cap, ~15 bps cost per side, and a prize only for beating
// an equal-weight buy-and-hold of all seven symbols. That shapes the bot:
//
//  - Participate from the start, but not fully: the first tradable bar
//    puts 60% of equity into a defensive-tilted sleeve of the whole
//    universe (SOL/WETH/JITOSOL heavier). Full investment on bar one is
//    buy-and-hold with extra steps; waiting for a signal forfeits a
//    rising window. 60% is the compromise the local rolling-window and
//    sign-flipped-mirror tests favoured (see README).
//  - Rotate patiently: targets are recomputed only every 12 bars.
//    In local tests, 6- and 8-bar rebalancing whipsawed badly — hourly
//    momentum is mostly noise and every round trip costs ~30 bps —
//    while 12-bar rotation with wide no-trade bands kept turnover near
//    40 fills over the 136-bar dev window.
//  - Exposure is continuous and asymmetric: it is a clipped linear
//    function of the median 12-bar return and breadth (how many symbols
//    are up over 12 bars), falling roughly three times as fast in a
//    downtrend as it rises in an uptrend. A confirmed severe downtrend
//    (median 12-bar return below -1.5% with breadth confirming) retreats
//    to the two strongest defensive names at 25% exposure. The retreat
//    threshold was originally -2.5%: on the dev window that never fired
//    until the median 12-bar return was already -6.9%, a full rotation
//    after breadth had gone 0/7 at -2.1%, so the bot rode the crash at
//    momentum weights. -1.5% fires one rotation earlier; in the local
//    rolling/mirror simulator thresholds from -1.25% to -2% and down
//    slopes 11-18 all behaved similarly and beat the original, so this
//    is a plateau, not a tuned point.
//  - Selection is volatility-adjusted momentum (6/12/24-bar returns,
//    each scaled by realised hourly volatility), top 4, with stickiness:
//    a held name still ranked in the top 6 stays, which avoids paying
//    to swap near-equal names. Weights tilt defensive and scale with
//    inverse square-root volatility, capped at 24.5% per name.
//  - One interim brake: if the median 6-bar return is below -3.5%
//    between rotations, every position is cut to 60% of its size.
//    Earlier triggers hurt in both the dev window and its mirror, so
//    this one is deliberately rare; but cutting to 40% (the original
//    size) sold too much near the trough and paid the round trip to
//    rebuild at the next rotation — 60% kept the protection and
//    improved the rolling-window mean margin in local tests.
//  - A 10% portfolio-drawdown brake scales rotation exposure by 0.6.
//
// Order plumbing: sells are sent first and the buys they fund go out on
// the next bar (a sell's proceeds cannot fund a same-reply buy). The
// no-trade bands are asymmetric like the exposure: adds need a
// 6%-of-equity gap (slow to re-risk, most hourly momentum is noise and
// every add pays ~15 bps), trims only a 3% gap (fast to de-risk when a
// rotation cuts a target), exits are always full. In the local
// rolling-72h + sign-flipped-mirror simulator this swap of the original
// 4%/6% bands improved both the dev window and the median margin over
// buy-and-hold across windows, with neighbouring band widths similar.
// Everything is deterministic — no clock, environment or randomness,
// universe-order tie-breaking, sorted order emission — so the two
// grading executions produce byte-identical action logs.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const DEFENSIVE: ReadonlySet<string> = new Set(['SOL', 'WETH', 'JITOSOL']);
const INITIAL_EXPOSURE = 0.6;
const MAX_NAME_WEIGHT = 0.245;
const ADD_BAND = 0.06;
const TRIM_BAND = 0.03;
const BUY_SLIPPAGE_BPS = 400;
const SELL_SLIPPAGE_BPS = 600;

const history = new Map<string, number[]>();
let queuedTarget: Map<string, number> | null = null;
let queuedForce = false;
let opened = false;
let filledOrders = 0;
let peakEquityUsd = 0;

function latestPrice(state: BarsState, symbol: string): number | null {
  const close = state.close(symbol);
  const info = state.symbols.get(symbol);
  if (close === null || info === undefined) return null;
  return Number(close) / 10 ** info.price_scale;
}

function pricedSymbols(state: BarsState): string[] {
  return state.hello.symbols.map((s) => s.symbol).filter((s) => latestPrice(state, s) !== null);
}

function horizonReturn(symbol: string, bars: number): number {
  const closes = history.get(symbol) ?? [];
  const lookback = Math.min(bars, closes.length - 1);
  if (lookback <= 0) return 0;
  return closes[closes.length - 1] / closes[closes.length - 1 - lookback] - 1;
}

function hourlyVolatility(symbol: string): number {
  const closes = history.get(symbol) ?? [];
  const lookback = Math.min(24, closes.length - 1);
  if (lookback < 3) return 0.01;
  const logReturns: number[] = [];
  for (let i = closes.length - lookback; i < closes.length; i++) {
    logReturns.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = logReturns.reduce((sum, r) => sum + r, 0) / logReturns.length;
  const variance =
    logReturns.reduce((sum, r) => sum + (r - mean) * (r - mean), 0) / logReturns.length;
  return Math.max(Math.sqrt(variance), 0.002);
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function momentumScore(symbol: string): number {
  const vol = hourlyVolatility(symbol);
  return (
    0.35 * (horizonReturn(symbol, 6) / (vol * Math.sqrt(6))) +
    0.45 * (horizonReturn(symbol, 12) / (vol * Math.sqrt(12))) +
    0.2 * (horizonReturn(symbol, 24) / (vol * Math.sqrt(24)))
  );
}

/** Target weights (fraction of equity) for a rotation bar. */
function rotationTarget(state: BarsState, drawdownBrake: boolean): Map<string, number> {
  const symbols = pricedSymbols(state);
  const ranked = [...symbols].sort((a, b) => momentumScore(b) - momentumScore(a));
  const rankOf = new Map(ranked.map((symbol, index) => [symbol, index]));
  const median12 = medianOf(symbols.map((s) => horizonReturn(s, 12)));
  const breadth = symbols.filter((s) => horizonReturn(s, 12) > 0).length;

  // Asymmetric exposure: de-risk about three times as fast as re-risk.
  let exposure =
    0.68 + 14 * Math.min(median12, 0) + 5 * Math.max(median12, 0) + 0.05 * (breadth - 3.5);
  exposure = Math.max(0.18, Math.min(0.98, exposure));
  if (drawdownBrake) exposure *= 0.6;

  let candidates = ranked.slice(0, 4);
  for (const held of state.positions.keys()) {
    if ((rankOf.get(held) ?? 99) < 6 && !candidates.includes(held)) candidates.push(held);
  }
  if (median12 < -0.015) {
    candidates = ranked.filter((s) => DEFENSIVE.has(s)).slice(0, 2);
    exposure = Math.min(exposure, 0.25);
  }
  if (candidates.length === 0) candidates = ranked.slice(0, 2);

  const rawWeight = new Map<string, number>();
  for (const symbol of candidates) {
    const tilt = DEFENSIVE.has(symbol) ? 1.25 : 0.9;
    rawWeight.set(symbol, tilt / Math.sqrt(hourlyVolatility(symbol)));
  }
  const rawTotal = [...rawWeight.values()].reduce((sum, w) => sum + w, 0);
  const target = new Map<string, number>();
  for (const symbol of candidates) {
    target.set(symbol, Math.min(MAX_NAME_WEIGHT, (exposure * rawWeight.get(symbol)!) / rawTotal));
  }
  // Hand cap overflow to the names still below the cap.
  for (let pass = 0; pass < 4; pass++) {
    const placed = [...target.values()].reduce((sum, w) => sum + w, 0);
    const uncapped = candidates.filter((s) => target.get(s)! < MAX_NAME_WEIGHT - 0.001);
    if (exposure - placed < 0.002 || uncapped.length === 0) break;
    for (const symbol of uncapped) {
      target.set(
        symbol,
        Math.min(MAX_NAME_WEIGHT, target.get(symbol)! + (exposure - placed) / uncapped.length),
      );
    }
  }
  return target;
}

/** The opening sleeve: whole universe, defensive-tilted, 60% invested. */
function openingTarget(state: BarsState): Map<string, number> {
  const symbols = pricedSymbols(state);
  const share = new Map(symbols.map((s) => [s, DEFENSIVE.has(s) ? 0.19 : 0.1075]));
  const total = [...share.values()].reduce((sum, w) => sum + w, 0);
  return new Map([...share].map(([s, w]) => [s, (INITIAL_EXPOSURE * w) / total]));
}

function equityUsd(state: BarsState): number {
  return Number(state.equity) / 10 ** state.hello.capital.quote_scale;
}

function heldUsd(state: BarsState, symbol: string): number {
  const position = state.positions.get(symbol);
  if (position === undefined) return 0;
  return Number(state.value(symbol, position.qty)) / 10 ** state.hello.capital.quote_scale;
}

function buyOrders(
  state: BarsState,
  target: Map<string, number>,
  force: boolean,
): OrderInput[] {
  const equity = equityUsd(state);
  const scale = 10 ** state.hello.capital.quote_scale;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let cashLeft = state.cash;
  const orders: OrderInput[] = [];
  for (const symbol of [...target.keys()].sort()) {
    const gapUsd = target.get(symbol)! * equity - heldUsd(state, symbol);
    if (gapUsd <= (force ? 25 : Math.max(40, ADD_BAND * equity))) continue;
    let notional = BigInt(Math.floor(gapUsd * scale));
    const room = state.weightRoom(symbol);
    if (notional > room) notional = room;
    if (notional > cashLeft) notional = cashLeft;
    if (notional < minNotional) continue;
    cashLeft -= notional;
    orders.push({
      side: 'buy',
      symbol,
      notional_quote_units: notional,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
  }
  return orders;
}

function sellOrders(
  state: BarsState,
  target: Map<string, number>,
  force: boolean,
): OrderInput[] {
  const equity = equityUsd(state);
  const orders: OrderInput[] = [];
  for (const symbol of [...state.positions.keys()].sort()) {
    const position = state.positions.get(symbol)!;
    const currentUsd = heldUsd(state, symbol);
    const wantedUsd = (target.get(symbol) ?? 0) * equity;
    if (!target.has(symbol)) {
      orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
    } else if (
      currentUsd > 0 &&
      currentUsd - wantedUsd > (force ? 25 : Math.max(40, TRIM_BAND * equity))
    ) {
      const fractionPpm = BigInt(
        Math.floor(((currentUsd - wantedUsd) / currentUsd) * 1_000_000),
      );
      const qty = (position.qty * fractionPpm) / 1_000_000n;
      if (qty > 0n) {
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }
  }
  return orders;
}

/** Send sells now, queue the buys they fund for the next bar. */
function moveToward(
  state: BarsState,
  target: Map<string, number>,
  force = false,
): OrderInput[] {
  const sells = sellOrders(state, target, force);
  if (sells.length > 0) {
    queuedTarget = target;
    queuedForce = force;
    return sells;
  }
  return buyOrders(state, target, force);
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (info === undefined) continue;
      const close = Number(BigInt(bar.c)) / 10 ** info.price_scale;
      // A zero/negative close (empty pool print) would poison every
      // log-return, volatility and momentum score with NaN/Infinity;
      // skip it and keep the last real price as the latest history.
      if (!(close > 0)) continue;
      const closes = history.get(bar.symbol) ?? [];
      closes.push(close);
      history.set(bar.symbol, closes);
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledOrders++;
    }
    if (state.warmingUp) return [];

    const rel = state.seq - state.warmupBars;
    const equity = equityUsd(state);
    peakEquityUsd = Math.max(peakEquityUsd, equity);
    const drawdownBrake = peakEquityUsd > 0 && 1 - equity / peakEquityUsd > 0.1;

    if (!opened) {
      if (pricedSymbols(state).length === 0) return [];
      opened = true;
      const barsSeen = Math.max(
        ...pricedSymbols(state).map((s) => (history.get(s) ?? []).length),
      );
      // With a real warm-up the momentum signal already exists; use it.
      if (barsSeen >= 13) return moveToward(state, rotationTarget(state, drawdownBrake));
      return buyOrders(state, openingTarget(state), false);
    }

    // Retry opening buys the market refused while still nearly flat.
    if (rel <= 2 && queuedTarget === null) {
      const invested = [...state.positions.keys()].reduce(
        (sum, s) => sum + heldUsd(state, s),
        0,
      );
      if (equity > 0 && invested / equity < 0.45) {
        const retries = buyOrders(state, openingTarget(state), false);
        if (retries.length > 0) return retries;
      }
    }

    if (queuedTarget !== null) {
      const target = queuedTarget;
      const force = queuedForce;
      queuedTarget = null;
      queuedForce = false;
      return buyOrders(state, target, force);
    }

    if (rel >= 12 && rel % 12 === 0) {
      // No priced symbols: an empty target would liquidate everything
      // into a data gap. Hold positions until prices return.
      if (pricedSymbols(state).length === 0) return [];
      return moveToward(state, rotationTarget(state, drawdownBrake));
    }

    // Catastrophic interim brake: cut every position to 60% of its size.
    if (rel >= 6 && rel % 6 === 0 && state.positions.size > 0) {
      const symbols = pricedSymbols(state);
      const median6 = medianOf(symbols.map((s) => horizonReturn(s, 6)));
      const invested = [...state.positions.keys()].reduce(
        (sum, s) => sum + heldUsd(state, s),
        0,
      );
      if (median6 < -0.035 && equity > 0 && invested / equity > 0.35) {
        const cut = new Map<string, number>();
        for (const symbol of state.positions.keys()) {
          cut.set(symbol, (0.6 * heldUsd(state, symbol)) / equity);
        }
        return sellOrders(state, cut, true);
      }
    }

    // Guardrail insurance: the minimum is 8 trades; if fills were
    // refused all window, force one late rotation without bands.
    if (rel === 66 && filledOrders < 10) {
      return moveToward(state, rotationTarget(state, drawdownBrake), true);
    }

    return [];
  },
});
