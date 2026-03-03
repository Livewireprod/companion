import { n6Request } from "./n6auth.js";

export async function getServerInfo(baseUrl) {
  const res = await n6Request(baseUrl, "/api/sys/server_info.json");
  if (!res.ok) throw new Error(`server_info HTTP ${res.status}`);
  return res.data; 
}

export async function rebootDevice(baseUrl) {
  const res = await n6Request(baseUrl, "/api/sys/reboot.json");
  if (!res.ok) throw new Error(`reboot HTTP ${res.status}`);

  if (res.data?.result !== "ok") {
    throw new Error(res.data?.msg || "reboot failed");
  }

  return res.data;
}

export async function getDecoderCurrentStatus(baseUrl) {
  const res = await n6Request(baseUrl, "/api/decoder/current/status.json");
  if (!res.ok) throw new Error(`decoder_current_status HTTP ${res.status}`);
  return res.data; 
}

// Preset list + current flag
export async function getDecoderPresetStatus(baseUrl) {
  const res = await n6Request(baseUrl, "/api/decoder/preset/status.json");
  if (!res.ok) throw new Error(`decoder_preset_status HTTP ${res.status}`);
  return res.data;
}

// Switch current output to a preset (0-9)
export async function setDecoderCurrentPreset(baseUrl, id) {
  const value = String(id);
  const attempts = [];
  const pushAttempt = (method, query = {}, jsonBody = null) => {
    attempts.push({ path: "/api/decoder/current/set.json", method, query, jsonBody });
  };

  // Guard: this API only works when decoder mode is ready.
  try {
    const mode = await n6Request(baseUrl, "/api/mode/status.json");
    if (mode.ok && mode.data?.result === "ok") {
      const m = mode.data?.data?.mode;
      const s = mode.data?.data?.status;
      if (m !== "decoder" || s !== "ready") {
        throw new Error(`mode/status not ready for decoder switch: mode=${m} status=${s}`);
      }
    }
  } catch (err) {
    throw new Error(`decoder preset switch blocked by mode check: ${err?.message || String(err)}`);
  }

  // Common id/index forms first.
  pushAttempt("GET", { id: value });
  pushAttempt("GET", { preset_id: value });
  pushAttempt("GET", { index: value });
  pushAttempt("POST", { id: value });
  pushAttempt("POST", { preset_id: value });
  pushAttempt("POST", { index: value });
  pushAttempt("POST", {}, { id: value });
  pushAttempt("POST", {}, { preset_id: value });
  pushAttempt("POST", {}, { index: value });

  // Firmware variants may require source fields instead of preset id.
  try {
    const ps = await getDecoderPresetStatus(baseUrl);
    const list = Array.isArray(ps?.data) ? ps.data : [];
    const preset =
      list.find((p) => String(p?.id ?? "") === value) ||
      list.find((p) => Number(p?.id) === Number(value)) ||
      null;

    if (preset) {
      const url = preset?.url ?? (preset?.ip && preset?.port ? `${preset.ip}:${preset.port}` : null);
      const name = preset?.name ?? "";
      const group = preset?.group ?? "";

      // Per API doc: if id is omitted, name + url must be provided together.
      if (name && url) {
        pushAttempt("GET", { name: String(name), url: String(url) });
        pushAttempt("POST", { name: String(name), url: String(url) });
        pushAttempt("POST", {}, { name: String(name), url: String(url) });
      }
      if (name && url && group) {
        pushAttempt("GET", { name: String(name), url: String(url), group: String(group) });
        pushAttempt("POST", { name: String(name), url: String(url), group: String(group) });
        pushAttempt("POST", {}, { name: String(name), url: String(url), group: String(group) });
      }

      const sourceFields = [
        ["url", url],
        ["uri", url],
        ["input_url", url],
        ["target_url", url],
        ["ip", preset?.ip],
        ["port", preset?.port],
        ["name", preset?.name],
        ["channel_name", preset?.channel_name],
        ["device_name", preset?.device_name],
      ].filter(([, v]) => v !== undefined && v !== null && String(v) !== "");

      for (const [k, v] of sourceFields) {
        pushAttempt("GET", { [k]: String(v) });
        pushAttempt("POST", { [k]: String(v) });
        pushAttempt("POST", {}, { [k]: String(v) });
      }

      if (preset?.ip && preset?.port) {
        pushAttempt("GET", { ip: String(preset.ip), port: String(preset.port) });
        pushAttempt("POST", { ip: String(preset.ip), port: String(preset.port) });
        pushAttempt("POST", {}, { ip: String(preset.ip), port: String(preset.port) });
      }
    }
  } catch {
    // Keep core id-based attempts even if preset metadata lookup fails.
  }

  const errors = [];

  for (const a of attempts) {
    try {
      const res = await n6Request(baseUrl, a.path, {
        method: a.method,
        query: a.query,
        jsonBody: a.jsonBody,
      });
      if (!res.ok) {
        errors.push(`${a.method} ${a.path} ${JSON.stringify(a.query)} HTTP ${res.status}`);
        continue;
      }

      // Some firmware returns HTTP 200 with empty body for set operations.
      if (res.data == null) {
        return { result: "ok", msg: "empty-response", via: `${a.method} ${a.path}` };
      }

      if (res.data?.result === "ok") {
        return { ...res.data, via: `${a.method} ${a.path}` };
      }

      errors.push(
        `${a.method} ${a.path} ${JSON.stringify(a.query)} API ${res.data?.result || "error"}${res.data?.msg ? `: ${res.data.msg}` : ""}`
      );
    } catch (err) {
      errors.push(`${a.method} ${a.path} ${JSON.stringify(a.query)} ${err?.message || String(err)}`);
    }
  }

  throw new Error(`decoder preset switch failed; attempts: ${errors.join(" | ")}`);
}
