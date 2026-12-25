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
   24.5% per name. Wide no-trade bands (4% to add, 6% to trim) keep the
   ~30 bps round-trip cost from eating the edge: 6- and 8-bar rotation
   whipsawed badly in local tests.
3. **Asymmetric continuous exposure.** Exposure is a clipped linear
   function of the median 12-bar return and breadth, de-risking about
   twice as fast as it re-risks (18% floor, 98% cap). A severe confirmed
   downtrend retreats to the two strongest defensive names at 25%.
4. **Rare brakes.** A median 6-bar crash below -3.5% cuts every position
   to 40% of its size between rotations; a 10% portfolio drawdown scales
   rotation exposure by 0.6. Milder interim rules hurt in testing and
   were deliberately left out.

Everything is deterministic: no clock, environment or randomness, stable
tie-breaking, sorted order emission — two runs give byte-identical logs.

## Layout

- `main.ts` — the bot (entrypoint; runs as `node main.ts`, Node >= 22.18).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim.
- `.makefun/owner.json` — wallet claim file for the GitHub entry route.
- `LICENSE` — MIT.

## Local testing

Graded locally with the official kit CLI (`grade-local`, process driver,
isolated environment) on the published 136-bar dev window, and checked
with an independent simulator (next-open fills, 10 bps fee + 5 bps
slippage per side) over rolling 72-hour windows of the dev data and its
sign-flipped mirror. The dev window is a broad downtrend (buy-and-hold
about -8.6%), so parameters were chosen for balance across the real and
mirrored windows — margin over buy-and-hold in both directions — rather
than for the dev score alone; neighbouring parameter values were checked
to behave similarly, so the design does not sit on a tuned cliff.
