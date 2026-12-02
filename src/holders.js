// Holder concentration from transfer logs. Arbitrum exposes no holder index, so this
// walks the Transfer topic backwards from the head in fixed chunks until the time
// budget runs out, then reports what that window can see. The window is printed with
// the answer: a wallet that has not moved inside it is missing, and the tool says so
// rather than printing a fake zero.
import { rpcCall } from "./http.js";

export const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export function wordToAddress(word) {
  if (typeof word !== "string" || word.length < 66) return null;
  const address = "0x" + word.slice(26).toLowerCase();
  return /^0x0{40}$/.test(address) ? null : address;
}

// Net position per wallet over the scanned logs: inflow minus outflow. Mints are the
// transfers whose source is the zero address, and they are reported separately
// because they are supply events, not holder concentration.
export function netPositions(logs) {
  const balances = new Map();
  let mintedRaw = 0n;
  let burnedRaw = 0n;
  for (const log of logs) {
    const topics = log.topics || [];
    if (topics.length < 3) continue;
    const from = wordToAddress(topics[1]);
    const to = wordToAddress(topics[2]);
    const value = BigInt(log.data && log.data !== "0x" ? log.data : "0x0");
    if (!from) mintedRaw += value;
    else balances.set(from, (balances.get(from) ?? 0n) - value);
    if (!to) burnedRaw += value;
    else balances.set(to, (balances.get(to) ?? 0n) + value);
  }
  const rows = [...balances.entries()]
    .filter(([, net]) => net > 0n)
    .map(([address, net]) => ({ address, raw: net }))
    .sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
  return { rows, mintedRaw, burnedRaw };
}

export function shareOfSupply(rows, totalSupplyRaw, count) {
  if (!totalSupplyRaw || totalSupplyRaw <= 0n) return null;
  const top = rows.slice(0, count).reduce((sum, row) => sum + row.raw, 0n);
  return Number((top * 10_000n) / totalSupplyRaw) / 10_000;
}

async function queryLogs(cfg, token, from, to) {
  const raw = await rpcCall(
    cfg.rpcUrl,
    "eth_getLogs",
    [
      {
        address: token,
        topics: [TRANSFER_TOPIC],
        fromBlock: "0x" + from.toString(16),
        toBlock: "0x" + to.toString(16),
      },
    ],
    { timeoutMs: cfg.timeoutMs },
  );
  return Array.isArray(raw) ? raw : [];
}

// One chunk, with one retry at half width. Nodes cap both the block range and the
// number of results, and the two limits differ per host, so the code discovers the
// width instead of assuming it.
async function scanChunk(cfg, token, to, chunkBlocks) {
  const widths = [chunkBlocks, Math.floor(chunkBlocks / 2), Math.floor(chunkBlocks / 8)].filter((n) => n >= 50);
  let lastError = "";
  for (const width of widths) {
    const from = Math.max(0, to - width + 1);
    try {
      const logs = await queryLogs(cfg, token, from, to);
      return { ok: true, logs, from, to, width };
    } catch (error) {
      lastError = error.message;
    }
  }
  return { ok: false, reason: lastError, to };
}

export async function readHolders(cfg, address, { decimals = 18, totalSupplyRaw = null } = {}) {
  const latest = Number(BigInt(await rpcCall(cfg.rpcUrl, "eth_blockNumber", [], { timeoutMs: cfg.timeoutMs })));
  const deadline = Date.now() + cfg.scanBudgetMs;
  const logs = [];
  const failures = [];
  let oldestScanned = null;
  let chunks = 0;
  let cursor = latest;
  while (chunks < cfg.maxChunks && Date.now() < deadline && cursor > 0) {
    const chunk = await scanChunk(cfg, address, cursor, cfg.chunkBlocks);
    chunks += 1;
    if (chunk.ok) {
      logs.push(...chunk.logs);
      oldestScanned = chunk.from;
      cursor = chunk.from - 1;
    } else {
      failures.push(`blocks up to ${chunk.to}: ${chunk.reason}`);
      cursor -= cfg.chunkBlocks;
    }
  }
  if (!logs.length && failures.length) {
    return {
      available: false,
      reason: failures[0],
      failures,
      window: { fromBlock: oldestScanned, toBlock: latest },
    };
  }
  const fromBlock = oldestScanned ?? latest;
  const { rows, mintedRaw, burnedRaw } = netPositions(logs);
  const scale = 10 ** decimals;
  const supplyRaw = totalSupplyRaw === null ? null : BigInt(totalSupplyRaw);
  const money = (raw) => Number(raw) / scale;
  return {
    available: true,
    window: { fromBlock, toBlock: latest, blocks: latest - fromBlock + 1, chunks },
    transferLogs: logs.length,
    walletsSeen: rows.length,
    mintedInWindow: money(mintedRaw),
    burnedInWindow: money(burnedRaw),
    top1Share: shareOfSupply(rows, supplyRaw, 1),
    top10Share: shareOfSupply(rows, supplyRaw, 10),
    top: rows.slice(0, 10).map((row) => ({ address: row.address, amount: money(row.raw) })),
    failures,
  };
}