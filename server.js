import "dotenv/config";

import { state } from "./state.js";
import { createWSS } from "./ws.js";
import { startPoller } from "./poller.js";
import { startApi } from "./api.js";

import {
  getServerInfo,
  rebootDevice,
  getDecoderCurrentStatus,
  getDecoderPresetStatus,
  setDecoderCurrentPreset
} from "./kiloview/n6endpoints.js";

const WS_PORT = Number(process.env.PORT || 3001);
const HTTP_PORT = Number(process.env.HTTP_PORT || 3002);
const POLL_MS = Number(process.env.POLL_MS || 1000);
const DISCOVER_ON_START = process.env.DISCOVER_ON_START !== "false";
const DISCOVER_INTERVAL_MS = Number(process.env.DISCOVER_INTERVAL_MS || 0);

console.log("KILO_BASE_URL =", process.env.KILO_BASE_URL || "(not set)");

function parseSubnetPrefix(v) {
  if (!v) return null;
  const m = String(v).trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  if ([a, b, c].some((n) => n < 0 || n > 255)) return null;
  return `${a}.${b}.${c}`;
}

function getPrefixFromBaseUrl(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname;
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    return `${m[1]}.${m[2]}.${m[3]}`;
  } catch {
    return null;
  }
}

async function discoverKiloviewDevices({
  subnetPrefix,
  start = 1,
  end = 254,
  timeoutMs = 800,
}) {
  if (!subnetPrefix) throw new Error("Missing subnet prefix (e.g. 192.168.20)");
  const prefix = parseSubnetPrefix(subnetPrefix);
  if (!prefix) throw new Error("Invalid subnet prefix");

  const from = Math.max(1, Number(start) || 1);
  const to = Math.min(254, Number(end) || 254);
  if (from > to) throw new Error("Invalid scan range");

  const ips = [];
  for (let i = from; i <= to; i += 1) ips.push(`${prefix}.${i}`);

  const found = [];
  const concurrency = 24;
  const user = process.env.KILO_USER || "admin";
  const pass = process.env.KILO_PASS || "admin";

  for (let i = 0; i < ips.length; i += concurrency) {
    const batch = ips.slice(i, i + concurrency);
    const out = await Promise.all(
      batch.map(async (ip) => {
        const baseUrl = `http://${ip}`;
        try {
          // First probe authorize endpoint so we can detect devices even when creds are wrong.
          const auth = await Promise.race([
            fetch(
              `${baseUrl}/api/user/authorize.json?user=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`
            ).then(async (r) => {
              const text = await r.text();
              try {
                return JSON.parse(text);
              } catch {
                return null;
              }
            }),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("timeout")), timeoutMs)
            ),
          ]);

          if (!auth || typeof auth !== "object" || !("result" in auth)) return null;

          // Found a device-like API endpoint but credentials failed.
          if (auth?.result !== "ok") {
            return {
              ip,
              baseUrl,
              model: "",
              serialNumber: "",
              deviceName: "",
              authOk: false,
              authResult: auth?.result || "",
              authMsg: auth?.msg || "",
            };
          }

          const info = await Promise.race([
            getServerInfo(baseUrl),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("timeout")), timeoutMs)
            ),
          ]);

          if (info?.result !== "ok") {
            return {
              ip,
              baseUrl,
              model: "",
              serialNumber: "",
              deviceName: "",
              authOk: true,
              authResult: "ok",
              authMsg: "server_info_failed",
            };
          }

          return {
            ip,
            baseUrl,
            model: info?.data?.model || "",
            serialNumber: info?.data?.serial_number || "",
            deviceName: info?.data?.device_name || "",
            authOk: true,
            authResult: "ok",
            authMsg: "",
          };
        } catch {
          return null;
        }
      })
    );

    for (const row of out) {
      if (row) found.push(row);
    }
  }

  return found;
}

function isCurrentFlag(v) {
  return v === true || v === 1 || v === "1" || v === "true";
}

function toNumberOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function getPresetId(p) {
  return p?.id ?? p?.preset_id ?? p?.presetId ?? p?.index ?? null;
}

function getPresetName(p) {
  return p?.name ?? p?.preset_name ?? p?.presetName ?? p?.title ?? null;
}

function getPresetList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];

  const candidates = [
    data.list,
    data.presets,
    data.items,
    data.preset_list,
    data.data,
  ];

  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }

  return [];
}

function norm(v) {
  return String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
}

function firstMatch(listA, listB) {
  for (const a of listA) {
    const na = norm(a);
    if (!na) continue;
    for (const b of listB) {
      const nb = norm(b);
      if (nb && na === nb) return true;
    }
  }
  return false;
}

function getDeviceEntries() {
  return Object.entries(state.devices || {});
}

function getPrimaryDeviceId() {
  const ids = Object.keys(state.devices || {});
  if (!state.primaryDeviceId || !state.devices?.[state.primaryDeviceId]) {
    state.primaryDeviceId = ids[0] || "kilo1";
  }
  return state.primaryDeviceId;
}

function syncLegacyAlias() {
  const primaryId = getPrimaryDeviceId();
  state.kilo = state.devices?.[primaryId] || state.kilo;
}

function getDeviceOrThrow(deviceId) {
  const id = deviceId || getPrimaryDeviceId();
  const d = state.devices?.[id];
  if (!d) throw new Error(`Unknown deviceId: ${id}`);
  return { id, device: d };
}

async function runDiscover({ deviceId, subnet, start, end, timeoutMs } = {}) {
  const { id, device } = getDeviceOrThrow(deviceId);
  const configuredPrefix = getPrefixFromBaseUrl(device.baseUrl);
  const prefix = parseSubnetPrefix(subnet) || configuredPrefix;
  if (!prefix) {
    throw new Error(
      `No subnet provided and device ${id} baseUrl is not an IPv4 address`
    );
  }

  console.log(
    `[DISCOVER:${id}] Requested on ${prefix}.x (${start ?? 1}-${end ?? 254})`
  );
  const devices = await discoverKiloviewDevices({
    subnetPrefix: prefix,
    start,
    end,
    timeoutMs,
  });

  device.discovery = {
    subnet: prefix,
    count: devices.length,
    ips: devices.map((d) => d.ip),
    lastAt: new Date().toISOString(),
    lastError: "",
  };

  console.log(`[DISCOVER:${id}] Complete: ${devices.length} device(s) found`);
  return {
    deviceId: id,
    subnet: prefix,
    range: {
      start: Math.max(1, Number(start) || 1),
      end: Math.min(254, Number(end) || 254),
    },
    count: devices.length,
    devices,
  };
}

async function handleCommand(ws, msg, helpers) {
  if (msg?.type === "GET_STATE") {
    helpers.sendState(ws);
    return;
  }

  if (msg?.type === "CMD" && typeof msg.id === "string") {
    const m = msg.id.match(/^preset_(\d+)$/);
    if (m) {
      try {
        const presetId = Number(m[1]);
        const { id, device } = getDeviceOrThrow(msg?.deviceId);
        if (!device.baseUrl) throw new Error(`Missing baseUrl for ${id}`);
        await setDecoderCurrentPreset(device.baseUrl, presetId);
        device.currentPreset = presetId;
        console.log(`[CMD:${id}] Switched to preset ${presetId}`);
      } catch (err) {
        console.error("Preset switch failed:", err?.message || String(err));
      }

      syncLegacyAlias();
      helpers.broadcastState();
      return;
    }

    if (msg.id === "discover_kiloview" || msg.id === "discover_devices") {
      try {
        const result = await runDiscover({
          deviceId: msg?.deviceId,
          subnet: msg?.subnet,
          start: msg?.start,
          end: msg?.end,
          timeoutMs: msg?.timeoutMs,
        });
        ws.send(JSON.stringify({ type: "DISCOVER_RESULT", ok: true, result }));
      } catch (err) {
        const text = err?.message || String(err);
        ws.send(JSON.stringify({ type: "DISCOVER_RESULT", ok: false, error: text }));
        try {
          const { device } = getDeviceOrThrow(msg?.deviceId);
          device.discovery = {
            ...(device.discovery || {}),
            lastAt: new Date().toISOString(),
            lastError: text,
          };
        } catch {
          // ignore
        }
      }

      syncLegacyAlias();
      helpers.broadcastState();
      return;
    }
  }
}

syncLegacyAlias();

const { broadcastState } = createWSS({
  port: WS_PORT,
  state,
  handleCommand,
});

startApi({
  port: HTTP_PORT,
  state,
  actions: {
    setPreset: async (deviceId, presetId) => {
      const { id, device } = getDeviceOrThrow(deviceId);

      const n = Number(presetId);
      if (!Number.isInteger(n) || n < 0 || n > 9) {
        throw new Error("presetId must be an integer 0-9");
      }

      const baseUrl = device.baseUrl;
      if (!baseUrl) throw new Error(`Missing baseUrl for ${id}`);

      console.log(`[API] Preset switch requested for ${id} -> ${n}`);
      const out = await setDecoderCurrentPreset(baseUrl, n);

      device.currentPreset = n;
      syncLegacyAlias();
      broadcastState();

      console.log(
        `[API] Preset switch accepted for ${id} -> ${n}:`,
        JSON.stringify(out)
      );
      return out;
    },
    discoverDevices: async ({ deviceId, subnet, start, end, timeoutMs } = {}) => {
      try {
        const out = await runDiscover({ deviceId, subnet, start, end, timeoutMs });
        syncLegacyAlias();
        return out;
      } catch (err) {
        const text = err?.message || String(err);
        try {
          const { device } = getDeviceOrThrow(deviceId);
          device.discovery = {
            ...(device.discovery || {}),
            lastAt: new Date().toISOString(),
            lastError: text,
          };
        } catch {
          // ignore
        }
        throw err;
      }
    },
    reboot: async (deviceId) => {
      const { id, device } = getDeviceOrThrow(deviceId);
      const baseUrl = device.baseUrl;
      if (!baseUrl) throw new Error(`Missing baseUrl for ${id}`);
      console.log(`[API] Reboot requested for ${id} (${baseUrl})`);
      const out = await rebootDevice(baseUrl);
      console.log(`[API] Reboot accepted for ${id}`);
      return out;
    },
  },
});

const lastOnlineById = new Map();
const loggedPresetShapeById = new Set();
const loggedCurrentShapeById = new Set();
const lastDiscoverRunAtById = new Map();
const discoverInFlightById = new Set();

async function maybeAutoDiscover() {
  for (const [deviceId, device] of getDeviceEntries()) {
    if (discoverInFlightById.has(deviceId)) continue;
    const now = Date.now();
    const lastRunAt = lastDiscoverRunAtById.get(deviceId) || 0;
    const neverRan = !device?.discovery?.lastAt;
    const dueStart = DISCOVER_ON_START && neverRan;
    const dueInterval =
      DISCOVER_INTERVAL_MS > 0 &&
      (lastRunAt === 0 || now - lastRunAt >= DISCOVER_INTERVAL_MS);
    if (!dueStart && !dueInterval) continue;

    discoverInFlightById.add(deviceId);
    try {
      await runDiscover({ deviceId });
    } catch (err) {
      device.discovery = {
        ...(device.discovery || {}),
        lastAt: new Date().toISOString(),
        lastError: err?.message || String(err),
      };
    } finally {
      lastDiscoverRunAtById.set(deviceId, Date.now());
      discoverInFlightById.delete(deviceId);
    }
  }
  syncLegacyAlias();
  broadcastState();
}

async function pollDevice(deviceId, device) {
  const nowIso = new Date().toISOString();
  device.lastPollAt = nowIso;
  device.lastError = "";
  const baseUrl = device.baseUrl;
  let currentDecoder = null;

  if (!baseUrl) {
    device.online = false;
    device.lastError = "No baseUrl configured";
    return;
  }

  if (!device.telemetry) {
    device.telemetry = { bitrate: 0, frameRate: 0, resolution: "", presetOnline: "", presetUrl: "" };
  }

  try {
    const info = await getServerInfo(baseUrl);
    if (info?.result !== "ok") throw new Error(info?.msg || "API error (server_info)");
    device.online = true;
    if (lastOnlineById.get(deviceId) !== true) {
      console.log(`[POLL:${deviceId}] Device back online`);
    }
    lastOnlineById.set(deviceId, true);
  } catch (err) {
    device.online = false;
    device.lastError = err?.message || String(err);
    if (lastOnlineById.get(deviceId) !== false) {
      console.log(`[POLL:${deviceId}] Device went offline:`, device.lastError);
    }
    lastOnlineById.set(deviceId, false);
    return;
  }

  try {
    const tel = await getDecoderCurrentStatus(baseUrl);
    if (tel?.result !== "ok") throw new Error(tel?.msg || "API error (decoder_current_status)");
    const d = tel.data || {};
    currentDecoder = d;
    if (!loggedCurrentShapeById.has(deviceId)) {
      // console.log(`[POLL:${deviceId}] decoder_current_status sample:`, JSON.stringify(d));
      loggedCurrentShapeById.add(deviceId);
    }

    device.telemetry.bitrate =
      d.bitrate ?? d.bitrate_kbps ?? d.out_bitrate ?? d.net_bitrate ?? 0;
    device.telemetry.frameRate =
      d.frame_rate ?? d.fps ?? d.frameRate ?? d.video_fps ?? 0;

    const width = d.width ?? d.video_width ?? d.out_width ?? d.resolution_w ?? null;
    const height = d.height ?? d.video_height ?? d.out_height ?? d.resolution_h ?? null;
    if (width && height) device.telemetry.resolution = `${width}x${height}`;
    else if (typeof d.resolution === "string") device.telemetry.resolution = d.resolution;
    else device.telemetry.resolution = "";
  } catch (err) {
    device.lastError = err?.message || String(err);
  }

  try {
    const ps = await getDecoderPresetStatus(baseUrl);
    if (ps?.result !== "ok") throw new Error(ps?.msg || "API error (decoder_preset_status)");
    const root = ps?.data;
    if (!loggedPresetShapeById.has(deviceId)) {
      // console.log(`[POLL:${deviceId}] decoder_preset_status sample:`, JSON.stringify(root));
      loggedPresetShapeById.add(deviceId);
    }

    const list = getPresetList(root);
    const curByFlag =
      list.find((p) => isCurrentFlag(p?.current) || isCurrentFlag(p?.is_current) || isCurrentFlag(p?.selected)) || null;
    const rootCurrentIdRaw =
      root?.current_id ??
      root?.currentId ??
      root?.current_preset ??
      root?.currentPreset ??
      ps?.current_id ??
      ps?.currentId ??
      ps?.current_preset ??
      ps?.currentPreset ??
      null;
    const rootCurrentId = toNumberOrNull(rootCurrentIdRaw);
    const curById = rootCurrentId === null ? null : list.find((p) => toNumberOrNull(getPresetId(p)) === rootCurrentId) || null;
    let cur = curByFlag || curById;

    if (!cur && currentDecoder) {
      const decoderId = toNumberOrNull(
        currentDecoder?.id ??
          currentDecoder?.preset_id ??
          currentDecoder?.presetId ??
          currentDecoder?.current_id ??
          currentDecoder?.currentPreset
      );
      if (decoderId !== null) {
        cur = list.find((p) => toNumberOrNull(getPresetId(p)) === decoderId) || null;
      }

      if (!cur) {
        const curUrlCandidates = [
          currentDecoder?.url,
          currentDecoder?.uri,
          currentDecoder?.source_url,
          currentDecoder?.target_url,
          currentDecoder?.input_url,
          currentDecoder?.address,
          currentDecoder?.ip && currentDecoder?.port ? `${currentDecoder.ip}:${currentDecoder.port}` : null,
        ];
        const curNameCandidates = [
          currentDecoder?.name,
          currentDecoder?.channel_name,
          currentDecoder?.device_name,
          currentDecoder?.stream_name,
          currentDecoder?.source_name,
        ];

        cur =
          list.find((p) => {
            const pUrlCandidates = [
              p?.url,
              p?.uri,
              p?.address,
              p?.ip && p?.port ? `${p.ip}:${p.port}` : null,
            ];
            const pNameCandidates = [p?.name, p?.channel_name, p?.device_name];
            return (
              firstMatch(curUrlCandidates, pUrlCandidates) ||
              firstMatch(curNameCandidates, pNameCandidates)
            );
          }) || null;
      }
    }

    let nextPresetId = device.currentPreset;
    let nextPresetName = device.currentName;
    if (cur) {
      const parsedId = toNumberOrNull(getPresetId(cur));
      if (parsedId !== null) nextPresetId = parsedId;
      const parsedName = getPresetName(cur);
      if (typeof parsedName === "string") nextPresetName = parsedName;
      else if (String(getPresetId(cur)) === "0") nextPresetName = "Blank";
    } else if (rootCurrentId !== null) {
      nextPresetId = rootCurrentId;
      const same = list.find((p) => toNumberOrNull(getPresetId(p)) === rootCurrentId) || null;
      const parsedName = getPresetName(same);
      if (typeof parsedName === "string") nextPresetName = parsedName;
    }

    device.currentPreset = nextPresetId;
    device.currentName = nextPresetName ?? "";
    device.telemetry.presetOnline = cur?.online ?? "";
    device.telemetry.presetUrl = cur?.url ?? cur?.uri ?? "";
  } catch (err) {
    device.lastError = err?.message || String(err);
  }
}

startPoller({
  intervalMs: POLL_MS,

  pollFn: async () => {
    const nowIso = new Date().toISOString();
    state.lastPollAt = nowIso;

    const entries = getDeviceEntries();
    await Promise.all(entries.map(([id, d]) => pollDevice(id, d)));

    syncLegacyAlias();
    const primary = state.devices?.[getPrimaryDeviceId()];
    state.lastError = primary?.lastError ?? "";
  },

  onTick: () => {
    broadcastState();
    void maybeAutoDiscover();
  },
});
