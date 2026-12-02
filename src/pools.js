// Pool depth and trading flow for an Arbitrum token, from GeckoTerminal's public
// pool list. The token-level reserve wins when the host reports it, because summing
// pool reserves counts the paired asset too and doubles the number.
import { getJson } from "./http.js";

const HOST = "https://api.geckoterminal.com/api/v2";

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function hoursSince(iso, now) {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  return Math.max(0, (now - then) / 3_600_000);
}

export function summarisePools(payload, { now = Date.now() } = {}) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const pools = rows.map((row) => {
    const a = row.attributes || {};
    return {
      name: a.name || null,
      address: (row.id || "").replace(/^.*_/, "") || null,
      reserveUsd: number(a.reserve_in_usd),
      volume24h: number(a.volume_usd?.h24),
      buys24h: number(a.transactions?.h24?.buys),
      sells24h: number(a.transactions?.h24?.sells),
      ageHours: hoursSince(a.pool_created_at, now),
    };
  });
  const totalReserve = number(payload?.data?.[0]?.attributes?.total_reserve_in_usd);
  const priced = pools.filter((p) => p.reserveUsd !== null);
  const depth = priced.length
    ? priced.reduce((sum, p) => sum + p.reserveUsd, 0)
    : null;
  const deepest = priced.reduce((best, p) => (p.reserveUsd > (best?.reserveUsd ?? -1) ? p : best), null);
  const liquidity = totalReserve ?? depth;
  const ages = pools.map((p) => p.ageHours).filter((h) => h !== null);
  const volume = pools.reduce((sum, p) => sum + (p.volume24h ?? 0), 0) || null;
  const buys = pools.reduce((sum, p) => sum + (p.buys24h ?? 0), 0) || null;
  const sells = pools.reduce((sum, p) => sum + (p.sells24h ?? 0), 0) || null;
  return {
    poolCount: pools.length,
    liquidityUsd: liquidity,
    liquidityBasis: totalReserve !== null ? "token total_reserve_in_usd" : "sum of pool reserves",
    deepestPoolUsd: deepest?.reserveUsd ?? null,
    volume24h: volume,
    buys24h: buys,
    sells24h: sells,
    oldestPoolHours: ages.length ? Math.max(...ages) : null,
    newestPoolHours: ages.length ? Math.min(...ages) : null,
    pools: pools.slice(0, 5),
  };
}

export async function readPools(cfg, address) {
  const url = `${HOST}/networks/arbitrum/tokens/${address}/pools?page=1`;
  const payload = await getJson(url, {
    proxy: cfg.proxy,
    timeoutMs: cfg.timeoutMs,
    label: url,
  });
  return summarisePools(payload);
}