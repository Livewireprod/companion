function createDeviceState({
  model = "N6",
  baseUrl = "",
  user = process.env.KILO_USER || "admin",
  pass = process.env.KILO_PASS || "admin",
} = {}) {
  return {
    model,
    baseUrl,
    user,
    pass,
    online: false,
    currentPreset: null,
    currentName: "",
    telemetry: {
      bitrate: null,
      frameRate: null,
      resolution: "",
      presetOnline: "",
      presetUrl: "",
    },
    discovery: {
      subnet: "",
      count: 0,
      ips: [],
      lastAt: "",
      lastError: "",
    },
    lastError: "",
    lastPollAt: null,
  };
}

function buildDevicesFromEnv() {
  const raw = process.env.KILO_DEVICES_JSON;
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) {
        const devices = {};
        for (const row of arr) {
          const id = String(row?.id || "").trim();
          if (!id) continue;
          devices[id] = createDeviceState({
            model: row?.model || "N6",
            baseUrl: row?.baseUrl || "",
            user: row?.user ?? process.env.KILO_USER ?? "admin",
            pass: row?.pass ?? process.env.KILO_PASS ?? "admin",
          });
        }
        if (Object.keys(devices).length > 0) return devices;
      }
    } catch {
      // fall back to single-device env vars
    }
  }

  return {
    kilo1: createDeviceState({
      model: process.env.KILO_MODEL || "N6",
      baseUrl: process.env.KILO_BASE_URL || "",
      user: process.env.KILO_USER || "admin",
      pass: process.env.KILO_PASS || "admin",
    }),
  };
}

const devices = buildDevicesFromEnv();
const primaryDeviceId = Object.keys(devices)[0] || "kilo1";

export const state = {
  clients: 0,
  devices,
  primaryDeviceId,
  // Backward-compatible alias used by existing UI variable mappings.
  kilo: devices[primaryDeviceId],
  lastPollAt: null,
  lastError: "",
};

