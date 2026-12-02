// Read the ERC-20 facts that matter and the four selectors that decide whether
// supply or trading can still be changed under you. Every answer carries the call
// that produced it so a reader can re-run it.
import { rpcCall } from "./http.js";

export const SELECTORS = {
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
  symbol: "0x95d89b41",
  name: "0x06fdde03",
  owner: "0x8da5cb5b",
  paused: "0x5c975abb",
  balanceOf: "0x70a08231",
  allowance: "0xdd62ed3e",
};

// Function selectors as they appear in deployed bytecode when the function is
// dispatchable. Presence is evidence a function exists, not proof it can be called:
// a modifier may still refuse, and this tool says so instead of implying otherwise.
export const POWERS = [
  { selector: "a0712d68", name: "mint(uint256)", risk: "supply can grow" },
  { selector: "40c10f19", name: "mint(address,uint256)", risk: "supply can grow" },
  { selector: "e30443bc", name: "mint(address,uint256,bytes)", risk: "supply can grow" },
  { selector: "02c11f86", name: "mintTokens(uint256)", risk: "supply can grow" },
  { selector: "8456cb59", name: "pause()", risk: "transfers can be stopped" },
  { selector: "f9f92be4", name: "blacklist(address)", risk: "a wallet can be blocked" },
  { selector: "fe575a87", name: "isBlacklisted(address)", risk: "blacklist present" },
  { selector: "3659cfe6", name: "upgradeTo(address)", risk: "logic can be replaced" },
  { selector: "4f1ef286", name: "upgradeToAndCall(address,bytes)", risk: "logic can be replaced" },
  { selector: "1f2f7f28", name: "setFee(uint256)", risk: "fees can be changed" },
  { selector: "defb62c8", name: "setTaxFeePercent(uint256)", risk: "fees can be changed" },
  { selector: "8da5cb5b", name: "owner()", risk: "central owner present" },
];

const ARG_RE = /^0x[0-9a-fA-F]*$/;
export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export function decodeUint(hex) {
  if (typeof hex !== "string" || !ARG_RE.test(hex) || hex.length < 3) return null;
  return BigInt(hex);
}

export function decodeString(hex) {
  if (typeof hex !== "string" || !ARG_RE.test(hex) || hex.length < 3) return null;
  const body = hex.slice(2);
  if (body.length < 128) {
    // Legacy short-string ABI encoding: bytes32 padded.
    const raw = body.slice(0, 64).replace(/(00)+$/, "");
    return hexToUtf8(raw);
  }
  const length = Number(BigInt("0x" + body.slice(64, 128)));
  if (!Number.isFinite(length) || length === 0) return null;
  return hexToUtf8(body.slice(128, 128 + length * 2));
}

function hexToUtf8(hex) {
  if (!hex || hex.length % 2 !== 0) return null;
  const bytes = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  const text = new TextDecoder("utf-8", { fatal: false })
    .decode(new Uint8Array(bytes))
    .replace(/\u0000+$/g, "")
    .trim();
  return text || null;
}

export function decodeAddress(hex) {
  if (typeof hex !== "string" || hex.length < 42) return null;
  const body = hex.slice(2);
  const word = body.slice(Math.max(0, body.length - 64));
  const address = "0x" + word.slice(24).toLowerCase();
  if (/^0x0{40}$/.test(address)) return null;
  return address;
}

export function findPowers(code) {
  if (typeof code !== "string" || code.length < 4) return [];
  const haystack = code.toLowerCase();
  return POWERS.filter((power) => haystack.includes(power.selector));
}

async function call(rpcUrl, to, data, timeoutMs) {
  return rpcCall(rpcUrl, "eth_call", [{ to, data }, "latest"], { timeoutMs });
}

export async function readToken(cfg, address) {
  if (!ADDRESS_RE.test(address)) throw new Error(`not an EVM address: ${address}`);
  const [code, blockNumber] = await Promise.all([
    rpcCall(cfg.rpcUrl, "eth_getCode", [address, "latest"], { timeoutMs: cfg.timeoutMs }),
    rpcCall(cfg.rpcUrl, "eth_blockNumber", [], { timeoutMs: cfg.timeoutMs }),
  ]);
  if (!code || code === "0x") {
    return { address, onChain: false, reason: "no contract at this address" };
  }
  const at = (label) => `${label} @ ${address} block ${Number(BigInt(blockNumber))}`;
  const read = async (name, data) => {
    try {
      return { value: await call(cfg.rpcUrl, address, data, cfg.timeoutMs), endpoint: at(name) };
    } catch (error) {
      return { value: null, endpoint: at(name), reason: error.message };
    }
  };
  const [decimals, supply, symbol, name, owner, paused] = await Promise.all([
    read("decimals()", SELECTORS.decimals),
    read("totalSupply()", SELECTORS.totalSupply),
    read("symbol()", SELECTORS.symbol),
    read("name()", SELECTORS.name),
    read("owner()", SELECTORS.owner),
    read("paused()", SELECTORS.paused),
  ]);
  const decimalsValue = decimals.value ? Number(decodeUint(decimals.value) ?? 18n) : null;
  const supplyRaw = supply.value ? decodeUint(supply.value) : null;
  return {
    address,
    onChain: true,
    decimals: decimalsValue,
    totalSupply: supplyRaw === null ? null : Number(supplyRaw) / 10 ** (decimalsValue ?? 18),
    // The raw integer keeps holder shares exact; the display number above loses
    // precision past 15 digits, which is not good enough to divide a supply by.
    totalSupplyRaw: supplyRaw === null ? null : supplyRaw.toString(),
    symbol: symbol.value ? decodeString(symbol.value) : null,
    name: name.value ? decodeString(name.value) : null,
    owner: owner.value ? decodeAddress(owner.value) : null,
    ownerCallAnswered: Boolean(owner.value && owner.value !== "0x"),
    paused: paused.value ? decodeUint(paused.value) === 1n : null,
    codeSize: (code.length - 2) / 2,
    powers: findPowers(code),
    block: Number(BigInt(blockNumber)),
    sources: [decimals, supply, symbol, name, owner, paused]
      .filter((item) => item.value !== null)
      .map((item) => item.endpoint),
    failures: [decimals, supply, symbol, name, owner, paused]
      .filter((item) => item.value === null)
      .map((item) => `${item.endpoint} failed: ${item.reason}`),
  };
}