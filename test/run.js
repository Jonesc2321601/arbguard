import test from "node:test";
import assert from "node:assert/strict";
import { decodeUint, decodeString, decodeAddress, findPowers } from "../src/token.js";
import { netPositions, shareOfSupply, wordToAddress } from "../src/holders.js";
import { summarisePools } from "../src/pools.js";
import { scoreToken, WEIGHTS } from "../src/verdict.js";
import { renderReport, usd, pct, hours, bar } from "../src/report.js";
import { parseArgs, USAGE } from "../src/cli.js";
import { handle, TOOL_SPECS } from "../src/mcp.js";

const padded = (hex) => hex.padStart(64, "0");

test("decodeUint reads a padded word", () => {
  assert.equal(decodeUint("0x" + padded("1c")), 28n);
  assert.equal(decodeUint("0x"), null);
  assert.equal(decodeUint(undefined), null);
});

test("decodeString handles both ABI string layouts", () => {
  const long = "0x" + padded("20") + padded("3") + "4152420000000000000000000000000000000000000000000000000000000000";
  assert.equal(decodeString(long), "ARB");
  const short = "0x5553444300000000000000000000000000000000000000000000000000000000";
  assert.equal(decodeString(short), "USDC");
});

test("decodeAddress lowercases the last word and rejects zero", () => {
  assert.equal(
    decodeAddress("0x" + padded("912ce5722d70a1f1f43dd9de9dd5e98d5fd6e6b4")),
    "0x912ce5722d70a1f1f43dd9de9dd5e98d5fd6e6b4",
  );
  assert.equal(decodeAddress("0x" + padded("0")), null);
});

test("findPowers reports selectors that are present and nothing else", () => {
  const code = "0x6080604052" + "a0712d68" + "8456cb59" + "deadbeef";
  const names = findPowers(code).map((p) => p.name);
  assert.ok(names.includes("mint(uint256)"));
  assert.ok(names.includes("pause()"));
  assert.ok(!names.some((n) => n.startsWith("upgradeTo")));
});

test("wordToAddress ignores the zero address", () => {
  const word = "0x" + padded("0".repeat(24) + "bd21e7a5b26e3f2e4b9cd1a3a0f6cb5f0e2d1a44");
  assert.equal(wordToAddress(word), "0xbd21e7a5b26e3f2e4b9cd1a3a0f6cb5f0e2d1a44");
  assert.equal(wordToAddress("0x" + padded("0")), null);
});

test("netPositions nets flows, keeps mints out of holder ranks", () => {
  const word = (address) => "0x" + padded(address.slice(2));
  const a = "0x" + "a1".repeat(20);
  const b = "0x" + "b2".repeat(20);
  const zero = "0x" + padded("0");
  const logs = [
    { topics: [word(a), zero, word(a)], data: "0x" + padded("3e8") },
    { topics: [word(a), word(a), word(b)], data: "0x" + padded("1f4") },
    { topics: [word(a), word(b), word(a)], data: "0x" + padded("c8") },
  ];
  const { rows, mintedRaw } = netPositions(logs);
  assert.equal(mintedRaw, 1000n);
  const map = Object.fromEntries(rows.map((r) => [r.address, r.raw]));
  assert.equal(map[a], 1000n - 500n + 200n);
  assert.equal(map[b], 500n - 200n);
});

test("shareOfSupply returns null without a supply instead of zero", () => {
  const rows = [{ address: "0x1", raw: 10n }];
  assert.equal(shareOfSupply(rows, null, 10), null);
  assert.equal(shareOfSupply(rows, 100n, 10), 0.1);
});

test("pool summary prefers the token total reserve and takes the oldest age", () => {
  const now = Date.parse("2026-12-03T00:00:00Z");
  const payload = {
    data: [
      {
        id: "p1",
        attributes: {
          name: "ARB/USDC",
          reserve_in_usd: "100",
          total_reserve_in_usd: "900000",
          volume_usd: { h24: "1000" },
          transactions: { h24: { buys: 10, sells: 4 } },
          pool_created_at: "2026-12-02T18:00:00Z",
        },
      },
      {
        id: "p2",
        attributes: {
          name: "ARB/WETH",
          reserve_in_usd: "250",
          volume_usd: { h24: "500" },
          transactions: { h24: { buys: 5, sells: 9 } },
          pool_created_at: "2026-10-01T00:00:00Z",
        },
      },
    ],
  };
  const summary = summarisePools(payload, { now });
  assert.equal(summary.liquidityBasis, "token total_reserve_in_usd");
  assert.equal(summary.liquidityUsd, 900000);
  assert.equal(summary.deepestPoolUsd, 250);
  assert.equal(summary.oldestPoolHours, Math.round((now - Date.parse("2026-10-01T00:00:00Z")) / 3_600_000));
  assert.equal(summary.newestPoolHours, 6);
  assert.equal(summary.buys24h, 15);
});

test("weights sum to one", () => {
  const total = Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

test("a live mint selector pushes the verdict to the bottom band", () => {
  const result = scoreToken({
    token: {
      powers: [{ name: "mint(address,uint256)" }, { name: "upgradeTo(address)" }],
      owner: "0xabc",
      paused: false,
      totalSupply: 1e9,
      decimals: 18,
    },
    pools: { poolCount: 1, liquidityUsd: 12_000, deepestPoolUsd: 12_000, oldestPoolHours: 3, buys24h: 1, sells24h: 20 },
    holders: { available: true, top1Share: 0.7, top10Share: 0.95 },
  });
  assert.ok(result.score < 0.2, `expected a low score, got ${result.score}`);
  assert.equal(result.level, "extreme");
  assert.ok(result.reasons.some((r) => r.includes("mint")));
});

test("a fixed-supply token with deep pools scores as low risk", () => {
  const result = scoreToken({
    token: { powers: [], owner: null, paused: null, totalSupply: 1e9, decimals: 18 },
    pools: { poolCount: 3, liquidityUsd: 40_000_000, deepestPoolUsd: 20_000_000, oldestPoolHours: 24 * 400, buys24h: 900, sells24h: 800 },
    holders: { available: true, top1Share: 0.05, top10Share: 0.18 },
  });
  assert.ok(result.score > 0.85, `expected a high score, got ${result.score}`);
  assert.equal(result.level, "low");
  assert.equal(result.missing.length, 0);
});

test("unmeasured signals are named, never counted as good", () => {
  const result = scoreToken({
    token: { powers: [], owner: null, paused: null, totalSupply: 1e9, decimals: 18 },
    pools: null,
    holders: { available: false, reason: "429 from the node" },
  });
  assert.ok(result.missing.includes("liquidity"));
  assert.ok(result.missing.includes("net flow concentration"));
  assert.equal(result.measuredShare, 28);
  assert.ok(result.scoreOutOf100 < 35, `expected a cautious score, got ${result.scoreOutOf100}`);
  assert.notEqual(result.level, "low");
  assert.ok(result.reasons.some((r) => r.includes("guess")));
});

test("report prints the calls behind the numbers", () => {
  const result = {
    address: "0x912ce5722d70a1f1f43dd9de9dd5e98d5fd6e6b4",
    checkedAt: "2026-12-03T00:00:00.000Z",
    token: { name: "Arbitrum", symbol: "ARB", block: 123, powers: [], owner: null, paused: false, decimals: 18, totalSupply: 1e9 },
    pools: { poolCount: 2, liquidityUsd: 4_000_000, liquidityBasis: "token total_reserve_in_usd", deepestPoolUsd: 2_000_000, oldestPoolHours: 700, buys24h: 10, sells24h: 8 },
    holders: { available: true, top1Share: 0.02, top10Share: 0.1, window: { fromBlock: 1, toBlock: 2, blocks: 2 }, transferLogs: 5, walletsSeen: 3 },
    verdict: { scoreOutOf100: 90, level: "low", line: "nothing here stops you selling", parts: { depth: 1, supply: 1, control: 1, age: 1, flow: 1 }, measuredShare: 100, missing: [], reasons: ["clean"] },
    weights: WEIGHTS,
    sources: ["decimals() @ 0x912c block 123"],
    transferTopic: "0xddf252ad",
  };
  const text = renderReport(result);
  assert.ok(text.includes("Arbitrum (ARB)"));
  assert.ok(text.includes("0x912ce5722d70a1f1f43dd9de9dd5e98d5fd6e6b4"));
  assert.ok(text.includes("decimals() @ 0x912c block 123"));
  assert.ok(text.includes("What this tool cannot see"));
  assert.ok(!text.includes("null"));
});

test("formatters stay readable at both ends", () => {
  assert.equal(usd(4_000_000), "$4.00M");
  assert.equal(usd(900_000), "$900.0k");
  assert.equal(usd(null), "not measured");
  assert.equal(pct(0.1234), "12.34%");
  assert.equal(hours(60), "2.5 days");
  assert.equal(bar(0.5, 10), "#####.....");
});

test("parseArgs accepts both flag shapes", () => {
  assert.deepEqual(parseArgs(["0xabc"]).address, "0xabc");
  assert.equal(parseArgs(["--json", "0xabc"]).json, true);
  assert.equal(parseArgs(["--rpc=https://x", "0xabc"]).rpc, "https://x");
  assert.equal(parseArgs(["--rpc", "https://y", "0xabc"]).rpc, "https://y");
  assert.throws(() => parseArgs(["--nope"]), /unknown option/);
  assert.ok(USAGE.includes("Exit codes"));
});

test("MCP answers initialize, lists tools, refuses unknown methods", async () => {
  const init = await handle({ id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }, {});
  assert.equal(init.result.serverInfo.name, "arbguard");
  const list = await handle({ id: 2, method: "tools/list" }, {});
  assert.equal(list.result.tools.length, TOOL_SPECS.length);
  const missing = await handle({ id: 3, method: "nope" }, {});
  assert.equal(missing.error.code, -32601);
  const badTool = await handle({ id: 4, method: "tools/call", params: { name: "nope" } }, {});
  assert.equal(badTool.error.code, -32602);
  const badAddress = await handle({ id: 5, method: "tools/call", params: { name: "token_facts", arguments: { address: "nope" } } }, {});
  assert.equal(badAddress.error.code, -32602);
});