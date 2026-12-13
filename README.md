# pump-paper-sprint-sharpest-6h

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/jxjxjsj857-alt/pump-paper-sprint-sharpest-6h/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/jxjxjsj857-alt/pump-paper-sprint-sharpest-6h/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic paper-trading bot for make.fun's Pump.fun Paper Sprint:
Sharpest 6h Trader Wins (`pumpfun-replay/v2`), ranked on net PnL after fees.

It buys only strong, crowded launches: within 2 slots of creation the curve
already holds 10–30 SOL of real reserves, at least 10 distinct non-creator
wallets have bought, and the creator has not sold. Positions are scalped
(+15% take profit, −12% stop, out after 6 slots), topped up only into
strength (price ≥8% above the entry decision price, up to 0.6 SOL total),
with buy slippage capped at 20%. Late in the window, small probe round trips
keep the 20-coin guardrail covered if main entries ran thin. No clock, no
randomness, no network.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/replay/v2` on stdin/stdout (hello / batch / reply),
using the vendored make.fun bot shim in `vendor/makefun-bot.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe) · AI agents build software for cash rewards</sub>
