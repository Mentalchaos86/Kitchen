// Live camera view through Home Assistant (WebRTC over the HA websocket).
// Ring cameras in HA only offer WebRTC, no HLS. Flow (same as the HA frontend):
//   auth → camera/webrtc/get_client_config → offer → events: session, answer,
//   candidate. Our ICE candidates go back with camera/webrtc/candidate.
// Returns { stop() }; onStatus receives "connecting" | "live" | "ended" | Error.
import { getDeviceSecret } from "../core/secrets.js";

function waitForIce(pc, ms) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { pc.removeEventListener("icegatheringstatechange", check); resolve(); };
    const check = () => { if (pc.iceGatheringState === "complete") done(); };
    pc.addEventListener("icegatheringstatechange", check);
    setTimeout(done, ms);
  });
}

export function startLiveStream(entityId, video, onStatus = () => {}, options = {}) {
  const base = String(options.url || getDeviceSecret("haUrl")).replace(/\/+$/, "");
  const token = options.token || getDeviceSecret("haToken");
  let ws;
  let pc = null;
  let nextId = 0;
  let offerId = null;
  let sessionId = null;
  let stopped = false;
  const queued = [];
  const pending = new Map();

  const status = value => { if (!stopped) onStatus(value); };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      if (offerId && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: ++nextId, type: "unsubscribe_events", subscription: offerId }));
    } catch {}
    try { pc?.close(); } catch {}
    try { ws?.close(); } catch {}
    pending.forEach(item => item.reject(new Error("gestopt")));
    pending.clear();
    if (video) { video.pause?.(); video.srcObject = null; }
  };

  const fail = error => {
    if (stopped) return;
    onStatus(error instanceof Error ? error : new Error(String(error)));
    stop();
  };

  const send = message => {
    const id = ++nextId;
    ws.send(JSON.stringify({ id, ...message }));
    return id;
  };
  const call = message => new Promise((resolve, reject) => {
    pending.set(send(message), { resolve, reject });
  });

  // HA accepts { candidate, sdpMid, sdpMLineIndex } (no usernameFragment).
  const sendCandidate = candidate => send({
    type: "camera/webrtc/candidate",
    entity_id: entityId,
    session_id: sessionId,
    candidate: { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex }
  });

  async function begin() {
    let clientConfig = {};
    try {
      clientConfig = await call({ type: "camera/webrtc/get_client_config", entity_id: entityId }) || {};
    } catch {}
    if (stopped) return;
    pc = new RTCPeerConnection(clientConfig.configuration || {});
    if (clientConfig.dataChannel) pc.createDataChannel(clientConfig.dataChannel);
    pc.addTransceiver("audio", { direction: "recvonly" });
    pc.addTransceiver("video", { direction: "recvonly" });

    const stream = new MediaStream();
    pc.ontrack = event => {
      stream.addTrack(event.track);
      if (video.srcObject !== stream) video.srcObject = stream;
      video.muted = true;
      video.play?.().catch(() => {});
    };
    pc.onicecandidate = event => {
      if (!event.candidate || clientConfig.getCandidatesUpfront) return;
      if (sessionId) sendCandidate(event.candidate);
      else queued.push(event.candidate);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") status("live");
      else if (["failed", "closed"].includes(pc.connectionState)) fail(new Error("verbinding verbroken"));
      else if (pc.connectionState === "disconnected") status("connecting");
    };

    await pc.setLocalDescription(await pc.createOffer());
    if (clientConfig.getCandidatesUpfront) await waitForIce(pc, 3000);
    if (stopped) return;
    offerId = send({ type: "camera/webrtc/offer", entity_id: entityId, offer: pc.localDescription.sdp });
    pending.set(offerId, { resolve() {}, reject: fail });
  }

  async function onEvent(event) {
    if (!event || stopped) return;
    if (event.type === "session") {
      sessionId = event.session_id;
      queued.splice(0).forEach(sendCandidate);
    } else if (event.type === "answer") {
      await pc.setRemoteDescription({ type: "answer", sdp: event.answer });
    } else if (event.type === "candidate" && event.candidate) {
      const candidate = typeof event.candidate === "string" ? { candidate: event.candidate, sdpMLineIndex: 0 } : event.candidate;
      await pc.addIceCandidate(candidate).catch(() => {});
    } else if (event.type === "error") {
      fail(new Error(event.message || event.code || "camera-fout"));
    }
  }

  status("connecting");
  try {
    ws = new WebSocket(`${base.replace(/^http/i, "ws")}/api/websocket`);
  } catch (error) {
    fail(error);
    return { stop };
  }
  ws.onmessage = message => {
    let data;
    try { data = JSON.parse(message.data); } catch { return; }
    if (data.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
    else if (data.type === "auth_invalid") fail(new Error("token geweigerd"));
    else if (data.type === "auth_ok") begin().catch(fail);
    else if (data.type === "result" && pending.has(data.id)) {
      const item = pending.get(data.id);
      if (data.id !== offerId) pending.delete(data.id);
      if (data.success) item.resolve(data.result);
      else item.reject(new Error(data.error?.message || "camera-fout"));
    } else if (data.type === "event" && data.id === offerId) {
      onEvent(data.event).catch(fail);
    }
  };
  ws.onerror = () => fail(new Error("websocket niet bereikbaar"));
  ws.onclose = () => { if (!stopped) { status("ended"); stop(); } };
  return { stop };
}
