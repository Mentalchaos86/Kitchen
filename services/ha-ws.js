// One-off Home Assistant websocket call (things the REST API does not offer,
// such as the long-term statistics). Opens the socket, authenticates, sends
// one command, returns its result and closes. Read-only use only.
import { getDeviceSecret } from "../core/secrets.js";

export function haWsCall(message, timeoutMs = 15000) {
  const base = String(getDeviceSecret("haUrl") || "").replace(/\/+$/, "");
  const token = getDeviceSecret("haToken");
  if (!base || !token) return Promise.reject(new Error("Home Assistant niet gekoppeld"));
  return new Promise((resolve, reject) => {
    let ws;
    let done = false;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws?.close(); } catch {}
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error("websocket timeout")), timeoutMs);
    try {
      ws = new WebSocket(`${base.replace(/^http/i, "ws")}/api/websocket`);
    } catch (error) {
      finish(error);
      return;
    }
    ws.onerror = () => finish(new Error("websocket fout"));
    ws.onclose = () => finish(new Error("websocket gesloten"));
    ws.onmessage = event => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
      else if (data.type === "auth_invalid") finish(new Error("token geweigerd"));
      else if (data.type === "auth_ok") ws.send(JSON.stringify({ id: 1, ...message }));
      else if (data.type === "result" && data.id === 1) {
        if (data.success) finish(null, data.result);
        else finish(new Error(data.error?.message || "HA-fout"));
      }
    };
  });
}
