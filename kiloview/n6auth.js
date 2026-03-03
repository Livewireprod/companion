const KILO_USER = process.env.KILO_USER || "admin";
const KILO_PASS = process.env.KILO_PASS || "admin";

// Token cache per base URL (supports multiple devices)
const tokenByBase = new Map();

async function getTokenForBase(baseUrl) {
  const cached = tokenByBase.get(baseUrl);
  if (cached) return cached;

  const url =
    `${baseUrl}/api/user/authorize.json` +
    `?user=${encodeURIComponent(KILO_USER)}` +
    `&password=${encodeURIComponent(KILO_PASS)}`;

  const res = await fetch(url, { method: "GET" });
  const json = await res.json();

  if (json?.result !== "ok" || !json?.data?.token) {
    throw new Error(
      `N6 authorize failed for ${baseUrl}: ${JSON.stringify(json)}`
    );
  }

  tokenByBase.set(baseUrl, json.data.token);
  console.log(`[N6] Authorized for ${baseUrl}`);
  return json.data.token;
}

/**
 * N6 request wrapper:
 * - ensures token per baseUrl
 * - sends Cookie: token=...
 * - supports query + JSON body
 * - invalidates token if API returns { result: "auth-failed" }
 *
 * Returns: { status, ok, data }
 */
export async function n6Request(baseUrl, apiPath, { method = "GET", query = {}, jsonBody = null } = {}) {
  const token = await getTokenForBase(baseUrl);

  const qs = new URLSearchParams(query).toString();
  const url = `${baseUrl}${apiPath}${qs ? `?${qs}` : ""}`;

  const headers = { Cookie: `token=${token}` };
  let body;

  if (jsonBody !== null) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(jsonBody);
  }

  const res = await fetch(url, { method, headers, body });

  // Some N6 endpoints return empty or non-JSON bodies even on success.
  const raw = await res.text();
  let data = null;
  if (raw && raw.trim()) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = { raw };
    }
  }

  // Kiloview sometimes reports auth failure in JSON rather than HTTP status
  if (data && typeof data === "object" && data?.result === "auth-failed") {
    tokenByBase.delete(baseUrl);
  }

  return { status: res.status, ok: res.ok, data };
}

