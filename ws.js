import { WebSocketServer } from "ws";

export function createWSS({ port, state, handleCommand }) {
  const wss = new WebSocketServer({
    host: "0.0.0.0",
    port,
    perMessageDeflate: false,
  });
  console.log(`WS: ws://0.0.0.0:${port}`);

  function getPrimaryDevice() {
    const id = state.primaryDeviceId;
    return state.devices?.[id] || state.kilo || {};
  }

  function getIpFromBaseUrl(baseUrl) {
    try {
      return new URL(baseUrl || "").hostname || "";
    } catch {
      return "";
    }
  }

  function addDeviceFields(payload) {
    const devices = state.devices || {};
    for (const [id, d] of Object.entries(devices)) {
      const prefix = `${id}_`;
      payload[`${prefix}online`] = d?.online ? 1 : 0;
      payload[`${prefix}bitrate`] = d?.telemetry?.bitrate ?? 0;
      payload[`${prefix}frameRate`] = d?.telemetry?.frameRate ?? 0;
      payload[`${prefix}resolution`] = d?.telemetry?.resolution ?? "";
      payload[`${prefix}baseurl`] = d?.baseUrl ?? "";
      payload[`${prefix}presetId`] = d?.currentPreset ?? 0;
      payload[`${prefix}presetName`] = d?.currentName ?? "";
      payload[`${prefix}presetOnline`] = d?.telemetry?.presetOnline ?? "";
      payload[`${prefix}presetUrl`] = d?.telemetry?.presetUrl ?? "";
      payload[`${prefix}discoverSubnet`] = d?.discovery?.subnet ?? "";
      payload[`${prefix}discoverIp`] = getIpFromBaseUrl(d?.baseUrl);
      payload[`${prefix}discoverCount`] = d?.discovery?.count ?? 0;
      payload[`${prefix}discoverIps`] = Array.isArray(d?.discovery?.ips) ? d.discovery.ips.join(",") : "";
      payload[`${prefix}discoverLastAt`] = d?.discovery?.lastAt ?? "";
      payload[`${prefix}discoverLastError`] = d?.discovery?.lastError ?? "";
      payload[`${prefix}lastPollAt`] = d?.lastPollAt ?? "";
      payload[`${prefix}lastError`] = d?.lastError ?? "";
    }
  }

  function buildPayload() {
    const d = getPrimaryDevice();
    const discoveredIps = Array.isArray(d?.discovery?.ips) ? d.discovery.ips : [];
    const payload = {
      primaryDeviceId: state.primaryDeviceId ?? "",
      online: d?.online ? 1 : 0,
      bitrate: d?.telemetry?.bitrate ?? 0,
      frameRate: d?.telemetry?.frameRate ?? 0,
      lastPollAt: d?.lastPollAt ?? state.lastPollAt ?? "",
      lastError: d?.lastError ?? state.lastError ?? "",
      resolution: d?.telemetry?.resolution ?? "",
      baseurl: d?.baseUrl ?? "",
      presetId: d?.currentPreset ?? 0,
      presetName: d?.currentName ?? "",
      presetOnline: d?.telemetry?.presetOnline ?? "",
      presetUrl: d?.telemetry?.presetUrl ?? "",
      discoverSubnet: d?.discovery?.subnet ?? "",
      discoverIp: getIpFromBaseUrl(d?.baseUrl),
      discoverCount: d?.discovery?.count ?? 0,
      discoverIps: discoveredIps.join(","),
      discoverLastAt: d?.discovery?.lastAt ?? "",
      discoverLastError: d?.discovery?.lastError ?? "",
    };
    addDeviceFields(payload);
    return payload;
  }

  function sendState(ws) {
    const data = buildPayload();
    ws.send(JSON.stringify({ type: "STATE", data, ...data }));
  }

  function broadcastState() {
    const payload = JSON.stringify(buildPayload());

    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  }

  wss.on("connection", (ws, req) => {
    console.log("Connected:", req.socket.remoteAddress);

    state.clients += 1;
    console.log(" Clients:", state.clients);

    broadcastState();

    ws.on("message", async (buf) => {
      try {
        const msg = JSON.parse(buf.toString());
        console.log(" CMD:", msg);
        await handleCommand(ws, msg, { sendState, broadcastState });
      } catch (err) {
        console.error("Invalid message:", err.message);
      }
    });

    ws.on("error", (err) => {
      console.error(
        `WS client error (${req.socket.remoteAddress}):`,
        err?.message || String(err)
      );
    });

    ws.on("close", (code, reasonBuf) => {
      state.clients -= 1;
      const reason = reasonBuf ? reasonBuf.toString() : "";
      console.log(
        ` Disconnected: ${req.socket.remoteAddress} code=${code}${
          reason ? ` reason=${reason}` : ""
        }`
      );
    });
  });

  wss.on("error", (err) => {
    console.error("WS server error:", err?.message || String(err));
  });

  return { wss, sendState, broadcastState };
}
