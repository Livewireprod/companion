import express from "express";

export function startApi({ port, state, actions }) {
  const app = express();
  app.use(express.json());

  app.get("/health", (req, res) => {
    res.json({ ok: true, ts: new Date().toISOString() });
  });

  app.get("/state", (req, res) => {
    res.json(state);
  });

  app.get("/devices", (req, res) => {
    const items = Object.entries(state.devices || {}).map(([id, d]) => ({
      id,
      baseUrl: d?.baseUrl || "",
      model: d?.model || "",
      online: !!d?.online,
    }));
    res.json(items);
  });

  app.post("/devices/discover", async (req, res) => {
    try {
      const out = await actions.discoverDevices({
        deviceId: req.body?.deviceId,
        subnet: req.body?.subnet,
        start: req.body?.start,
        end: req.body?.end,
        timeoutMs: req.body?.timeoutMs,
      });
      res.json({ ok: true, result: out });
    } catch (err) {
      console.error("DISCOVER ERROR:", err);
      res.status(500).json({
        ok: false,
        error: err.message,
        stack: err.stack,
      });
    }
  });

  app.post("/devices/:id/reboot", async (req, res) => {
    
    try {
      const out = await actions.reboot(req.params.id);
       console.log(`Reboot accepted by device`);
      res.json({ ok: true, result: out });
    } catch (err) {
  console.error("REBOOT ERROR:", err);
  res.status(500).json({
    ok: false,
    error: err.message,
    stack: err.stack,
  });
}
  });

  app.post("/devices/:id/preset/:presetId", async (req, res) => {
    try {
      const out = await actions.setPreset(req.params.id, req.params.presetId);
      res.json({ ok: true, result: out });
    } catch (err) {
      console.error("PRESET ERROR:", err);
      res.status(500).json({
        ok: false,
        error: err.message,
        stack: err.stack,
      });
    }
  });

  app.post("/devices/:id/preset", async (req, res) => {
    try {
      const out = await actions.setPreset(req.params.id, req.body?.presetId);
      res.json({ ok: true, result: out });
    } catch (err) {
      console.error("PRESET ERROR:", err);
      res.status(500).json({
        ok: false,
        error: err.message,
        stack: err.stack,
      });
    }
  });

  app.listen(port, "0.0.0.0", () => {
    console.log(`HTTP: http://0.0.0.0:${port}`);
  });
}
