# arbguard

Give it an Arbitrum token address and it answers one question with five numbers: what leaving costs you,
whether supply can be minted, whether the rules can be swapped, how old the trade is, and who actually
net-bought inside the window it read. Every figure carries the call, the endpoint and the block it came from.

```
node src/cli.js 0x912CE59144191C1204E64559FE8253a0e49E6548
```

```
  Arbitrum (ARB)  0x912CE59144191C1204E64559FE8253a0e49E6548
  chain: Arbitrum One   block: 529505699

  WARN  81/100  tradeable, but the contract can change the rules under you

  What this costs you to exit
    liquidity            $3.15M  (sum of pool reserves)
    deepest pool         $1.35M
    oldest pool          1356.6 days
    24h flow             15279 buys / 16477 sells

  Can supply or trading be changed under you
    selectors present    upgradeTo(address), upgradeToAndCall(address,bytes)
    owner()              0xcf57572261c7c2bcf21ffd220ea7d1a27d40a827
    paused()             not measured

  Who holds it
    largest net inflow   0.02% of supply
    top 10 net inflows   0.07% of supply
    net of transfers inside the window, not balances
    scanned window       blocks 529405710-529505709 (100000 blocks, 14050 transfers)
    wallets seen         460
```

That is the whole report. Same run as JSON with `--json`, and the same five answers over stdio MCP with
`node src/mcp.js`.

## Why the numbers look like this

Most token checkers hand you a score and nothing else. A score is an average, and an average hides the thing
you needed to know. Two decisions follow from that.

**Unread stays unread.** If the log window cannot be read, flow concentration is not scored at all, the
breakdown says `not measured`, and the result is scaled by how much of the weight was actually measured.
A token with half its evidence missing cannot reach the top band by luck.

**One live privilege outranks the average.** A token with a mint, pause, blacklist or upgrade path is capped
at `WARN` however deep its pool is. ARB above scores 81 and still says somebody can change the rules,
because `upgradeTo` is present. USDG, whose pools are hours old, gets `OK 93` because nothing in the bytecode
can rewrite the token.

## Install

Needs Node 22.18 or newer. No dependencies.

```
git clone https://github.com/Jonesc2321601/arbguard
cd arbguard
cp .env.example .env      # optional; every value has a working default
node src/cli.js <address>
```

| Flag | Meaning |
| --- | --- |
| `--json` | Print the full result object instead of the report |
| `--mcp` | Serve the same tools over stdio MCP |
| `--rpc <url>` | Use another Arbitrum One RPC endpoint |
| `--help`, `--version` | Usage |

| Env | Default | Meaning |
| --- | --- | --- |
| `ARB_RPC` | `https://arb1.arbitrum.io/rpc` | Arbitrum One JSON-RPC |
| `CG_PROXY` | empty | Prefix for pool requests, for networks that cannot reach the API directly |
| `HTTP_TIMEOUT_MS` | `20000` | Per-request timeout |
| `ARB_CHUNK_BLOCKS` | `5000` | Starting `eth_getLogs` width; the scanner halves it when a node refuses |
| `ARB_MAX_CHUNKS` | `20` | How many windows to walk back |
| `ARB_SCAN_BUDGET_MS` | `30000` | Wall-clock budget for the transfer scan |

Exit codes: `0` every signal measured, `1` bad usage, `2` a signal was not measured.

## The five numbers, and where each one comes from

| Number | Read with | What it still cannot tell you |
| --- | --- | --- |
| Liquidity, deepest pool | `api.geckoterminal.com/api/v2/networks/arbitrum/tokens/{address}/pools`, token-level reserve preferred over summing pools | whether that depth is one market maker who can step away |
| Supply control | `eth_getCode` for selectors, `eth_call` for `owner()`, `paused()`, `decimals()`, `totalSupply()` | whether a selector is gated by a role this run cannot call |
| Flow concentration | `eth_getLogs` on `Transfer`, net inflows inside the scanned window | balances, and anything before the window |
| Pool age | `pool_created_at` from the same pools payload | when the token was first tradeable elsewhere |
| 24h order flow | `transactions.h24` buys and sells | which side is informed money |

The transfer scan is the honest part. Public Arbitrum nodes refuse wide `eth_getLogs` ranges, so the scanner
walks back from the head, halves the width when a node complains, and reports the window it actually read.
ARB needed 100,000 blocks and 20 requests; USDC is busy enough that a 6,250-block window already holds 26,885
transfers. Both numbers are printed next to the percentage, because a percentage without its window is a lie.

Selector presence is evidence that a function exists in the bytecode, not that anyone can call it. The report
says "selectors present" and puts the gated-role caveat in `What this tool cannot see`.

## How Arbitrum is used

- The chain is Arbitrum One (`42161`), and the default RPC is Arbitrum's own public endpoint.
- Contract reads are plain `eth_call` and `eth_getCode` against that chain: no indexer, no API key.
- The transfer scan is `eth_getLogs` with the standard ERC-20 `Transfer` topic, filtered to the token address.
- Pool data comes from GeckoTerminal's `arbitrum` network, which is the same pool set Arbitrum DEXes serve.
- Every address printed resolves in an Arbitrum explorer, so a reader can check any figure without trusting
  this tool.

## Over MCP

```
node src/mcp.js
```

Four tools: `token_facts`, `pool_depth`, `holder_concentration`, `verdict`. Each one returns the evidence it
read, including a `missing` reason instead of a number when a source refuses. An agent that calls
`token_facts` and gets `onChain: false` learns the address is not a token on Arbitrum, which is the answer.

## Tests

```
node test/run.js
```

16 offline assertions: selector detection, supply powers ranking, the damping rule (a half-measured token
cannot score high), the privilege cap, net-position arithmetic, the zero-window case, MCP error codes, and the
JSON shape. No network, no fixture wallets.

## What it refuses to do

- Score a signal it could not read.
- Call a token safe because the average came out high, when a privilege is live.
- Print a holder percentage it did not measure, or call net inflows "holdings".
- Publish a number without the call, the endpoint and the block behind it.

## Licence

MIT.