// Configuration comes from the environment or a .env beside the working directory.
// Nothing here is required: every missing value falls back to a public default.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function loadEnv(cwd = process.cwd()) {
  const env = { ...process.env };
  let text;
  try {
    text = readFileSync(join(cwd, ".env"), "utf8");
  } catch {
    return env;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
  return env;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function readConfig(env = process.env) {
  return {
    rpcUrl: env.ARB_RPC || "https://arb1.arbitrum.io/rpc",
    proxy: env.CG_PROXY || "",
    timeoutMs: positiveInt(env.HTTP_TIMEOUT_MS, 20000),
    chunkBlocks: positiveInt(env.HOLDER_CHUNK_BLOCKS, 5000),
    maxChunks: positiveInt(env.HOLDER_MAX_CHUNKS, 20),
    scanBudgetMs: positiveInt(env.HOLDER_SCAN_BUDGET_MS, 30000),
  };
}