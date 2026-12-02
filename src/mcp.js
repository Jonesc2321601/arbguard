// stdio Model Context Protocol. Four tools, each one returns the measurement plus
// the call behind it, and a failed read comes back as {missing:true, reason} instead
// of an error, so a model sees the gap and has to say so.
import { loadEnv, readConfig } from "./env.js";
import { readToken, ADDRESS_RE } from "./token.js";
import { readPools } from "./pools.js";
import { readHolders } from "./holders.js";
import { scoreToken, WEIGHTS } from "./verdict.js";

const ADDRESS_SCHEMA = {
  type: "object",
  properties: {
    address: { type: "string", description: "ERC-20 token address on Arbitrum One (0x + 40 hex characters)" },
  },
  required: ["address"],
  additionalProperties: false,
};

export const TOOL_SPECS = [
  {
    name: "token_facts",
    description:
      "Read decimals, total supply, symbol, name, owner, paused flag and the privileged function selectors present in a token's deployed bytecode. Selector presence is evidence the function exists, not proof it can be called.",
    inputSchema: ADDRESS_SCHEMA,
    run: async (cfg, args) => {
      const token = await readToken(cfg, args.address);
      if (!token.onChain) return { missing: true, reason: token.reason, address: args.address };
      return token;
    },
  },
  {
    name: "pool_depth",
    description:
      "Liquidity, deepest pool, pool age and 24h buy/sell counts for a token, from GeckoTerminal's public Arbitrum pool list.",
    inputSchema: ADDRESS_SCHEMA,
    run: (cfg, args) => readPools(cfg, args.address),
  },
  {
    name: "holder_concentration",
    description:
      "Top wallet and top 10 share of supply inside a scanned block window, computed from Transfer logs. The window is returned with the answer because wallets quiet outside it are invisible.",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string" },
        lookback_blocks: { type: "number", description: "how many recent blocks to scan (default from config)" },
      },
      required: ["address"],
      additionalProperties: false,
    },
    run: async (cfg, args) => {
      const token = await readToken(cfg, args.address);
      const scoped = args.lookback_blocks
        ? { ...cfg, lookbackBlocks: args.lookback_blocks }
        : cfg;
      return readHolders(scoped, args.address, { decimals: token.decimals ?? 18, totalSupplyRaw: token.totalSupplyRaw });
    },
  },
  {
    name: "verdict",
    description:
      "Run every check and return a 0-100 score, the verdict word, the weighted parts, and the list of signals that could not be measured.",
    inputSchema: ADDRESS_SCHEMA,
    run: async (cfg, args) => {
      const token = await readToken(cfg, args.address);
      if (!token.onChain) return { missing: true, reason: token.reason, address: args.address };
      const [pools, holders] = await Promise.all([
        readPools(cfg, args.address).catch((error) => ({ error: error.message })),
        readHolders(cfg, args.address, { decimals: token.decimals ?? 18, totalSupplyRaw: token.totalSupplyRaw }).catch((error) => ({
          available: false,
          reason: error.message,
        })),
      ]);
      const verdict = scoreToken({ pools: pools && !pools.error ? pools : null, token, holders });
      return { address: args.address, token, pools, holders, verdict, weights: WEIGHTS };
    },
  },
];

function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function fail(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handle(message, cfg) {
  const { id, method, params } = message;
  if (method === "initialize") {
    return ok(id, {
      protocolVersion: params?.protocolVersion ?? "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "arbguard", version: "0.1.0" },
    });
  }
  if (method === "ping") return ok(id, {});
  if (method === "tools/list") {
    return ok(id, {
      tools: TOOL_SPECS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    });
  }
  if (method === "tools/call") {
    const spec = TOOL_SPECS.find((tool) => tool.name === params?.name);
    if (!spec) return fail(id, -32602, `unknown tool: ${params?.name}`);
    const args = params?.arguments ?? {};
    if (spec.inputSchema.required?.includes("address") && !ADDRESS_RE.test(args.address ?? "")) {
      return fail(id, -32602, "address must be 0x followed by 40 hex characters");
    }
    try {
      const value = await spec.run(cfg, args);
      return ok(id, { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
    } catch (error) {
      return ok(id, {
        content: [{ type: "text", text: JSON.stringify({ missing: true, reason: error.message }) }],
        isError: false,
      });
    }
  }
  return fail(id, -32601, `method not found: ${method}`);
}

export async function serveMcp({ input, output, cfg } = {}) {
  const resolved = cfg ?? readConfig(loadEnv(process.cwd()));
  let buffer = "";
  input.setEncoding("utf8");
  for await (const chunk of input) {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        output.write(JSON.stringify(fail(null, -32700, "parse error")) + "\n");
        continue;
      }
      const reply = await handle(message, resolved);
      output.write(JSON.stringify(reply) + "\n");
    }
  }
}
