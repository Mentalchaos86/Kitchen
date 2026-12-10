// Presence: who is home (HA "person" entities, see findPresence in
// homeassistant.js). Remembers when the house became empty and what happened
// meanwhile (doorbell rings, solar produced), so Home can show "Niemand thuis"
// and, once someone returns, a short "Welkom thuis" for config.homeOs.welcomeMinutes.
// Stored in localStorage so a reload of the TV does not lose it.
import { config } from "../core/config.js";
import { getHomeData } from "./homeassistant.js";

const KEY = "homehub.os.presence";
const MIN_AWAY_MS = 20 * 60000;   // shorter trips get no welcome

let state = read();

function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch { return {}; }
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
  window.dispatchEvent(new CustomEvent("homehub:presence-change"));
}

const welcomeMs = () => (config.homeOs?.welcomeMinutes ?? 15) * 60000;

// { mode: "away" | "welcome" | "home" | null, people, since, rings, solarKwh, awayMs, who }
export function getPresence() {
  const data = getHomeData();
  const presence = data?.mode === "live" ? data.presence : null;
  if (!presence) return null;
  const base = { people: presence.people, home: presence.home };
  if (!presence.anyoneHome && state.awaySince) {
    return { ...base, mode: "away", since: new Date(state.awaySince), rings: state.rings || [] };
  }
  if (state.welcome && Date.now() - state.welcome.at < welcomeMs()) {
    return { ...base, mode: "welcome", ...state.welcome, since: new Date(state.welcome.since), rings: state.welcome.rings || [] };
  }
  return { ...base, mode: "home" };
}

function update() {
  const data = getHomeData();
  const presence = data?.mode === "live" ? data.presence : null;
  if (!presence) return;
  const solar = data.energy?.counters?.solarKwh?.value;
  if (!presence.anyoneHome) {
    if (!state.awaySince) {
      // Use the moment the last person left, when HA knows it.
      const left = Math.max(...presence.people.map(person => person.since?.getTime() || 0));
      state = { awaySince: left > 0 ? left : Date.now(), rings: [], solarStart: Number.isFinite(solar) ? solar : null };
      save();
    }
    return;
  }
  if (state.awaySince) {
    const awayMs = Date.now() - state.awaySince;
    const welcome = awayMs >= MIN_AWAY_MS ? {
      at: Date.now(),
      since: state.awaySince,
      awayMs,
      rings: state.rings || [],
      who: presence.people.filter(person => person.home).map(person => person.name),
      solarKwh: Number.isFinite(solar) && Number.isFinite(state.solarStart) ? Math.max(0, solar - state.solarStart) : null
    } : null;
    state = welcome ? { welcome } : {};
    save();
  }
}

export function startPresence() {
  window.addEventListener("homehub:home-data-change", update);
  window.addEventListener("homehub:doorbell", event => {
    if (!state.awaySince) return;
    state.rings = [...(state.rings || []), { name: event.detail?.name || "Deurbel", at: (event.detail?.at ? new Date(event.detail.at) : new Date()).getTime() }].slice(-20);
    save();
  });
  update();
}
