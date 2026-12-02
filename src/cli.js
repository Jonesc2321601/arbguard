#!/usr/bin/env node
// Entry point. One address in, one report out. Exit 2 means at least one number
// could not be measured, so a shell script can refuse to trade on a partial answer.
import { pathToFileURL } from "node:url";
import { ADDRESS_RE } from "./token.js";
import { WEIGHTS } from "./verdict.js";

export const USAGE = `arbguard 鈥?what a token will cost you to get out of, on Arbitrum One

  arbguard <token-address>
  arbguard <token-address> --json
  arbguard --mcp

Options
  --json        print the JSON result instead of the report
  --mcp         serve the Model Context Protocol on stdin/stdout
  --rpc <url>   override ARB_RPC
  --version     print the version
  --help        print this text

Exit codes
  0  every signal measured
  1  usage error
  2  one or more signals could not be measured (the report says which)
`;

export function parseArgs(argv) {
  const out = { address: null, json: false, mcp: false, rpc: null, help: false, version: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith("--") ? arg.split(/=(.*)/s) : [arg, undefined];
    const take = () => {
      const value = inline !== undefined ? inline : argv[i + 1];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      if (inline === undefined) i += 1;
      return value;
    };
    if (flag === "--json") out.json = true;
    else if (flag === "--mcp") out.mcp = true;
    else if (flag === "--help" || flag === "-h") out.help = true;
    else if (flag === "--version" || flag === "-v") out.version = true;
    else if (flag === "--rpc") out.rpc = take();
    else if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
    else if (out.address === null) out.address = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  return out;
}

export async function inspect(address, cfg) {
  const { readToken } = await import("./token.js");
  const { readPools } = await import("./pools.js");
  const { readHolders } = await import("./holders.js");
  const { scoreToken } = await import("./verdict.js");

  const token = await readToken(cfg, address);
  if (!token.onChain) {
    throw new Error(`${address} has no contract on Arbitrum One (${token.reason})`);
  }
  const [pools, holders] = await Promise.all([
    readPools(cfg, address).catch((error) => ({ error: error.message })),
    readHolders(cfg, address, { decimals: token.decimals ?? 18, totalSupplyRaw: token.totalSupplyRaw }).catch((error) => ({
      available: false,
      reason: error.message,
    })),
  ]);
  const usablePools = pools && !pools.error ? pools : null;
  const verdict = scoreToken({ pools: usablePools, token, holders });
  const sources = [
    ...token.sources,
    ...(usablePools ? [`GeckoTerminal pools @ ${address}`] : [`GeckoTerminal unavailable: ${pools?.error ?? "unknown"}`]),
    ...(holders?.available ? [`eth_getLogs Transfer window ${holders.window.fromBlock}-${holders.window.toBlock}`] : []),
  ];
  return {
    address,
    chain: "arbitrum-one",
    checkedAt: new Date().toISOString(),
    token,
    pools: usablePools ?? { error: pools?.error ?? "unavailable" },
    holders: holders ?? { available: false, reason: "unavailable" },
    verdict,
    weights: WEIGHTS,
    sources,
    transferTopic: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  };
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.version) {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    process.stdout.write(`arbguard ${pkg.version}\n`);
    return 0;
  }
  if (args.mcp) {
    const { serveMcp } = await import("./mcp.js");
    await serveMcp({ input: process.stdin, output: process.stdout });
    return 0;
  }
  if (!args.address) {
    process.stderr.write(USAGE);
    return 1;
  }
  if (!ADDRESS_RE.test(args.address)) {
    process.stderr.write(`not an EVM address: ${args.address}\n`);
    return 1;
  }
  const { loadEnv, readConfig } = await import("./env.js");
  const env = loadEnv(process.cwd());
  const cfg = readConfig(args.rpc ? { ...env, ARB_RPC: args.rpc } : env);
  const { renderReport, renderJson } = await import("./report.js");
  let result;
  try {
    result = await inspect(args.address, cfg);
  } catch (error) {
    process.stderr.write(`arbguard: ${error.message}\n`);
    return 2;
  }
  process.stdout.write(args.json ? renderJson(result) + "\n" : renderReport(result));
  return result.verdict.missing.length ? 2 : 0;
}

const invokedDirectly =
  process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`arbguard: ${error.message}\n`);
      process.exit(1);
    },
  );
}
