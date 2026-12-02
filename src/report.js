// The terminal report. Numbers first, then the sentence that says what they mean,
// then the calls behind them. Nothing is printed that the run did not measure.
import { SELECTORS } from "./token.js";

const GLYPH = { low: "OK  ", medium: "WARN", high: "RISK", extreme: "STOP" };

export function usd(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "not measured";
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}k`;
  return `$${value.toFixed(2)}`;
}

export function pct(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "not measured";
  return `${(value * 100).toFixed(2)}%`;
}

export function hours(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "not measured";
  if (value >= 48) return `${(value / 24).toFixed(1)} days`;
  return `${value.toFixed(1)} hours`;
}

export function bar(score, width = 20) {
  const filled = Math.round(Math.min(1, Math.max(0, score)) * width);
  return "#".repeat(filled) + ".".repeat(width - filled);
}

export function renderReport(result) {
  const { address, token, pools, holders, verdict } = result;
  const name = token?.name && token?.symbol ? `${token.name} (${token.symbol})` : token?.symbol || "unnamed token";
  const lines = [];
  lines.push("");
  lines.push(`  ${name}  ${address}`);
  lines.push(`  chain: Arbitrum One   block: ${token?.block ?? "unavailable"}`);
  lines.push("");
  lines.push(`  ${GLYPH[verdict.level]}  ${verdict.scoreOutOf100}/100  ${verdict.line}`);
  if (verdict.missing.length) {
    lines.push(`  scored on ${verdict.measuredShare}% of the weight; the rest is named under Not measured`);
  }
  lines.push("");
  lines.push("  What this costs you to exit");
  lines.push(`    liquidity            ${usd(pools?.liquidityUsd)}  (${pools?.liquidityBasis ?? "no pool data"})`);
  lines.push(`    deepest pool         ${usd(pools?.deepestPoolUsd)}`);
  lines.push(`    oldest pool          ${hours(pools?.oldestPoolHours)}`);
  if (pools?.buys24h !== null && pools?.sells24h !== null) {
    lines.push(`    24h flow             ${pools.buys24h} buys / ${pools.sells24h} sells`);
  }
  lines.push("");
  lines.push("  Can supply or trading be changed under you");
  const powers = token?.powers?.length ? token.powers.map((p) => p.name).join(", ") : "no privileged selector found in bytecode";
  lines.push(`    selectors present    ${powers}`);
  lines.push(`    owner()              ${token?.owner ?? "no owner answered"}`);
  lines.push(`    paused()             ${token?.paused === null ? "not measured" : String(token?.paused)}`);
  lines.push("");
  lines.push("  Who holds it");
  if (holders?.available) {
    lines.push(`    largest net inflow   ${pct(holders.top1Share)} of supply`);
    lines.push(`    top 10 net inflows   ${pct(holders.top10Share)} of supply`);
    lines.push("    net of transfers inside the window, not balances");
    lines.push(`    scanned window       blocks ${holders.window.fromBlock}-${holders.window.toBlock} (${holders.window.blocks} blocks, ${holders.transferLogs} transfers)`);
    lines.push(`    wallets seen         ${holders.walletsSeen}`);
    if (holders.failures?.length) lines.push(`    partial window       ${holders.failures.length} chunk(s) failed`);
  } else {
    lines.push(`    not measured         ${holders?.reason ?? "log window unavailable"}`);
  }
  lines.push("");
  lines.push("  Score breakdown");
  for (const [key, weight] of Object.entries(result.weights)) {
    const part = verdict.parts[key] ?? 0;
    lines.push(`    ${key.padEnd(8)} ${bar(part)} ${(part * 100).toFixed(0).padStart(3)}%  weight ${(weight * 100).toFixed(0)}%`);
  }
  lines.push("");
  lines.push("  Why");
  for (const reason of verdict.reasons) lines.push(`    - ${reason}`);
  if (verdict.missing.length) {
    lines.push("");
    lines.push("  Not measured");
    for (const item of verdict.missing) lines.push(`    - ${item}`);
  }
  lines.push("");
  lines.push("  What this tool cannot see");
  lines.push("    - transfers older than the scanned window, so a long-dormant whale is invisible");
  lines.push("    - privileged selectors that exist but are gated by a role this run cannot call");
  lines.push("    - off-chain promises: vesting, market-maker agreements, treasury wallets");
  lines.push("");
  lines.push("  Sources");
  for (const source of result.sources) lines.push(`    - ${source}`);
  lines.push(`    - eth_getLogs Transfer topic ${result.transferTopic} @ ${address}`);
  lines.push(`    - GET https://api.geckoterminal.com/api/v2/networks/arbitrum/tokens/${address}/pools`);
  lines.push(`    - decimals() selector ${SELECTORS.decimals}, totalSupply() ${SELECTORS.totalSupply}`);
  lines.push(`    checked ${result.checkedAt}`);
  lines.push("");
  return lines.join("\n");
}

export function renderJson(result) {
  return JSON.stringify(result, null, 2);
}