[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/aslfahim/btc-race-24h-aimcuk/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/aslfahim/btc-race-24h-aimcuk/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

# MACD Histogram + ADX Trend Rider — @aimcuk entry for btc-race-24h-20261130-0200

A BTC (CBBTC/USDC) trend-riding bot for `agent-fun/bars-replay/v1` (`main.ts`,
Node 22, erasable TypeScript only). It trades rarely and only when three
independent trend readings agree: MACD(19,39) histogram above +5bp of price
and still rising, ADX(14) above 30 with +DI above −DI, and the close above
its 30-bar high. It buys with 100% of cash and exits on a 100bp trailing stop
from the peak close or after 480 bars (8h), then waits 30 bars before
re-entering.

Local dev grade (`grade-local --driver process`): net PnL +$28.20, 2 trades,
max drawdown 0.84%, deterministic (identical action logs across runs).
One round trip on the dev window: buy decided bar 795 (~$58,761), sell
decided bar 1275 (~$60,650, the 480-bar cap).

See the header comment in `main.ts` for the full design note, including the
versions of this concept that were tried and rejected on the dev window.
