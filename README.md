# Hourly SOL/USDC Paper Trading Bot — "asymmetric exposure, patient rotation"

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/JaMorantGoat/hourly-sol-usdc-paper-bot/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/JaMorantGoat/hourly-sol-usdc-paper-bot/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

Entry for the make.fun bounty
[Hourly SOL/USDC Paper Trading Challenge (Dec 25)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
(slug `u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc`).

TypeScript bot for the house `solana-bars-1h` / `agent-fun/bars-replay/v1`
replay: hourly bars across FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and
WIF, long-only, ranked by Net PnL on the final 72-hour forward window,
with a prize only for beating the equal-weight buy-and-hold baseline
(guardrails: at least 8 trades, max drawdown at most 25%).

## Strategy

See the header of `main.ts` for the full rules. In short:

1. **Opening sleeve.** 60% of equity into the whole universe on the first
   tradable bar, tilted to SOL/WETH/JITOSOL — participate in a rising
   window without being buy-and-hold. With a warm-up of 12+ bars the bot
   skips the sleeve and rotates straight to its signal target.
2. **Patient 12-bar rotation.** Volatility-adjusted 6/12/24-bar momentum
   ranks the universe; the top 4 (plus any held name still in the top 6)
   are held with defensive-tilted inverse-volatility weights, capped at
   24.5% per name. The no-trade bands are asymmetric like the exposure:
   6% of equity to add (slow to re-risk), only 3% to trim (fast to
   de-risk) — swapping the original 4%/6% bands improved both the dev
   window and the rolling-window margin over buy-and-hold. 6- and 8-bar
   rotation whipsawed badly in local tests.
3. **Asymmetric continuous exposure.** Exposure is a clipped linear
   function of the median 12-bar return and breadth, de-risking about
   three times as fast as it re-risks (18% floor, 98% cap). A severe
   confirmed downtrend (median 12-bar return below -1.5%) retreats to
   the two strongest defensive names at 25%. The original -2.5%
   threshold fired a full rotation too late on the dev window (breadth
   was already 0/7 at -2.1%; by the next rotation the median was -6.9%).
4. **Rare brakes.** A median 6-bar crash below -3.5% cuts every position
   to 60% of its size between rotations; a 10% portfolio drawdown scales
   rotation exposure by 0.6. Earlier interim triggers hurt in testing
   and were deliberately left out. Non-positive closes are skipped so a
   bad pool print cannot poison the volatility/momentum math with NaN,
   and a rotation with no priced symbols holds instead of liquidating
   into a data gap.

Everything is deterministic: no clock, environment or randomness, stable
tie-breaking, sorted order emission — two runs give byte-identical logs.

## Layout

- `main.ts` — the bot (entrypoint; runs as `node main.ts`, Node >= 22.18).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim.
- `.makefun/owner.json` — wallet claim file for the GitHub entry route.
- `LICENSE` — MIT.

## Local testing

Graded locally with the official kit CLI (`grade-local`, process driver)
on the published 136-bar dev window, and checked with an independent
simulator (next-open fills, 15 bps cost per side; calibrated to the
grader: same 41 trades and near-identical PnL/drawdown on the original
parameters) over 22 rolling 72-hour windows of the dev data and its
sign-flipped mirror. The dev window is a broad downtrend (buy-and-hold
about -8.5%), so parameters were chosen for balance across the real and
mirrored windows — margin over buy-and-hold in both directions — rather
than for the dev score alone; neighbouring parameter values were checked
to behave similarly, so the design does not sit on a tuned cliff.

Iteration log (grade-local, dev window): original parameters net PnL
-559.39 USDC, max drawdown 6.42%, 41 trades → asymmetric 6%/3% bands:
-371.42, 4.39%, 52 trades → severe-retreat threshold -1.5% and down
slope 14: -302.83, 3.42%, 48 trades → interim brake cut 60% plus
bad-print/data-gap guards (inert on the clean dev data, same action
log). In the simulator the same steps moved the rolling-72h windows
from beating buy-and-hold in 9/22 windows (median margin -31 USDC) to
11/22 (median margin ~0, mean +15 USDC).
