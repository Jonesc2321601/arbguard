// Turn four measured things into one number with reasons attached. Anything the tool
// could not measure is named in `missing` and never counted as if it were fine.

export const WEIGHTS = {
  depth: 0.3,
  supply: 0.28,
  control: 0.22,
  age: 0.12,
  flow: 0.08,
};

export const VERDICTS = [
  { at: 0.75, level: "low", line: "nothing here stops you selling" },
  { at: 0.55, level: "medium", line: "tradeable, but somebody can change the rules" },
  { at: 0.35, level: "high", line: "the exit is thin or the supply is not fixed" },
  { at: 0, level: "extreme", line: "assume the money is gone if you buy" },
];

function logScore(value, good, bad) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= good) return 1;
  if (value <= bad) return 0;
  const span = Math.log10(good) - Math.log10(bad);
  return Math.min(1, Math.max(0, (Math.log10(value) - Math.log10(bad)) / span));
}

export function scoreToken({ pools, token, holders, now = Date.now() }) {
  const reasons = [];
  const missing = [];
  const parts = {};

  const liquidity = pools?.liquidityUsd ?? null;
  if (liquidity === null) {
    missing.push("liquidity");
    parts.depth = 0.35;
    reasons.push("no pool data reached this run, so depth is a guess");
  } else {
    const depthScore = logScore(liquidity, 5_000_000, 20_000);
    const deepest = pools.deepestPoolUsd;
    const deepestScore = deepest === null ? depthScore : logScore(deepest, 2_000_000, 10_000);
    parts.depth = 0.65 * depthScore + 0.35 * deepestScore;
    reasons.push(
      `$${Math.round(liquidity).toLocaleString("en-US")} of liquidity across ${pools.poolCount} pool(s), deepest $${Math.round(deepest ?? 0).toLocaleString("en-US")}`,
    );
  }

  // Supply control: a live mint authority outranks everything else here, because it
  // makes every other number provisional.
  const powers = new Set((token?.powers || []).map((p) => p.name));
  const mintable = [...powers].some((name) => name.startsWith("mint"));
  const pausable = powers.has("pause()") || token?.paused === true;
  const blacklist = [...powers].some((name) => name.toLowerCase().includes("blacklist"));
  const upgradeable = [...powers].some((name) => name.startsWith("upgradeTo"));
  const hasOwner = Boolean(token?.owner);
  let supplyScore = 1;
  if (mintable) {
    supplyScore -= 0.55;
    reasons.push("the contract carries a mint selector, so supply is not fixed");
  }
  if (hasOwner) {
    supplyScore -= 0.12;
    reasons.push(`an owner address is set (${token.owner})`);
  }
  if (pausable) {
    supplyScore -= 0.15;
    reasons.push("pause is present, so transfers can be stopped");
  }
  if (blacklist) {
    supplyScore -= 0.18;
    reasons.push("a blacklist selector is present");
  }
  if (upgradeable) {
    supplyScore -= 0.3;
    reasons.push("upgradeTo is present, so the logic can be replaced");
  }
  if (token?.paused === true) {
    supplyScore -= 0.3;
    reasons.push("the contract reports itself paused right now");
  }
  parts.supply = Math.max(0, supplyScore);

  const top10 = holders?.available ? holders.top10Share : null;
  const top1 = holders?.available ? holders.top1Share : null;
  if (top10 === null) {
    missing.push("net flow concentration");
    parts.control = 0.5;
    reasons.push("net flow concentration not measured; the log window could not be read");
  } else {
    parts.control = 1;
    if (top10 > 0.6) {
      parts.control -= 0.35;
      reasons.push(`the top 10 net inflows are ${(top10 * 100).toFixed(1)}% of supply inside the scanned window`);
    }
    if (top1 > 0.25) {
      parts.control -= 0.2;
      reasons.push(`one wallet net-bought ${(top1 * 100).toFixed(1)}% of supply inside the scanned window`);
    }
    parts.control = Math.max(0, parts.control);
  }

  const age = pools?.oldestPoolHours ?? null;
  if (age === null) {
    missing.push("pool age");
    parts.age = 0.4;
  } else if (age < 6) {
    parts.age = 0.1;
    reasons.push("oldest pool is under six hours old");
  } else if (age < 24) {
    parts.age = 0.35;
    reasons.push(`oldest pool is ${age.toFixed(1)} hours old`);
  } else if (age < 24 * 7) {
    parts.age = 0.6;
  } else if (age < 24 * 30) {
    parts.age = 0.85;
  } else {
    parts.age = 1;
  }

  const buys = pools?.buys24h ?? null;
  const sells = pools?.sells24h ?? null;
  if (buys === null || sells === null || buys + sells === 0) {
    missing.push("24h order flow");
    parts.flow = 0.5;
  } else {
    const buyShare = buys / (buys + sells);
    parts.flow = Math.min(1, Math.max(0, (buyShare - 0.35) / 0.3));
    reasons.push(`${buys} buys against ${sells} sells in the last 24h`);
  }

  const totalWeight = Object.keys(WEIGHTS).reduce((sum, key) => sum + WEIGHTS[key], 0);
  const missingFor = { depth: "liquidity", control: "net flow concentration", age: "pool age", flow: "24h order flow" };
  let score = 0;
  let measuredWeight = 0;
  for (const [key, weight] of Object.entries(WEIGHTS)) {
    // An estimated part is shown in the breakdown but never enters the score, so a
    // guessed number cannot make a token look safer than the evidence supports.
    if (missingFor[key] && missing.includes(missingFor[key])) continue;
    score += (parts[key] ?? 0) * weight;
    measuredWeight += weight;
  }
  const normalised = measuredWeight > 0 ? score / measuredWeight : 0;
  // A verdict built on half the evidence cannot be worth a full score. The result is
  // scaled by how much of the weight was actually measured, so a thin run lands in
  // the caution band by construction instead of by a special case.
  const coverage = totalWeight > 0 ? measuredWeight / totalWeight : 0;
  const damped = normalised * coverage;
  const verdict = VERDICTS.find((entry) => damped >= entry.at) || VERDICTS[VERDICTS.length - 1];

  // A score is an average, and an average can bury one decisive fact: a token whose
  // logic can be replaced or whose supply can be minted is never "nothing here stops
  // you selling", however deep the pool is. Those two findings cap the level at medium.
  let level = verdict.level;
  let line = verdict.line;
  if ((mintable || upgradeable || pausable || blacklist) && level === "low") {
    level = "medium";
    line = "tradeable, but the contract can change the rules under you";
    reasons.push("a live privilege outranks the average, so the verdict is capped at medium");
  }

  return {
    score: Math.round(damped * 1000) / 1000,
    scoreOutOf100: Math.round(damped * 100),
    level,
    line,
    parts,
    measuredShare: Math.round(coverage * 100),
    missing,
    reasons,
    at: new Date(now).toISOString(),
  };
}