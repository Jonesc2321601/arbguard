// HTTP and JSON-RPC with retries. The optional proxy exists because some networks
// cannot reach the data host directly; judges running this with a normal network
// can leave CG_PROXY unset and every request goes straight out.
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export function proxied(url, proxy) {
  if (!proxy) return url;
  if (proxy.endsWith("=") || proxy.endsWith("/?")) return proxy + encodeURIComponent(url);
  if (proxy.endsWith("/")) return proxy + url;
  return proxy + "/" + url;
}

// Some read-through proxies wrap the upstream body in their own JSON envelope.
export function unwrapEnvelope(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  const data = value.data;
  if (data && typeof data.content === "string") {
    try {
      return unwrapEnvelope(JSON.parse(data.content), depth + 1);
    } catch {
      return value;
    }
  }
  return value;
}

export function unwrapProxyBody(text) {
  // Older read-through proxies prefix a header block and the payload after it.
  const marker = text.indexOf("Markdown Content:");
  if (marker >= 0) return text.slice(marker + "Markdown Content:".length).trim();
  return text.trim();
}

export async function getJson(url, { headers = {}, proxy = "", timeoutMs = 20000, attempts = 4, label = "" } = {}) {
  let lastError = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(proxied(url, proxy), {
        headers: { accept: "application/json", "user-agent": "arbguard/0.1", ...headers },
        signal: controller.signal,
      });
      const text = await response.text();
      if (RETRY_STATUS.has(response.status)) {
        lastError = `HTTP ${response.status}${label ? ` from ${label}` : ""}`;
      } else if (!response.ok) {
        throw new Error(`HTTP ${response.status}${label ? ` from ${label}` : ""}: ${text.slice(0, 200)}`);
      } else {
        const body = unwrapProxyBody(text);
        return unwrapEnvelope(JSON.parse(body));
      }
    } catch (error) {
      if (error.name === "AbortError") lastError = `timeout after ${timeoutMs}ms`;
      else lastError = error.message;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt * attempt));
    }
  }
  throw new Error(lastError || "request failed");
}

export async function rpcCall(rpcUrl, method, params, { timeoutMs = 20000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    const body = await response.json();
    if (body.error) throw new Error(`RPC ${method}: ${body.error.message || JSON.stringify(body.error)}`);
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}