// Home OS — Home screen (glass layout): status chips, camera or price chart,
// weather, energy ring, rooms, shortcuts, agenda + month, and a bottom dock.
import { $, escapeHtml } from "../core/dom.js";
import { getAgendaState } from "../core/state.js";
import { getFocusResult } from "../intelligence/context.js";
import { getHomeData } from "../services/homeassistant.js";
import { getHousehold } from "../services/household.js";
import { cheapestUpcoming, getPriceCurve, priceAdvice, priceAlarm } from "../services/energy-prices.js";
import { getRain } from "../services/rain.js";
import { getForecast, weatherLabel } from "../services/forecast.js";
import { icon } from "./os-icons.js";
import { priceChart } from "./os-views.js";
import { applianceMoment, awayHtml, batteryForecast, briefingHtml, eventHints, heroMode, lightsCheck, monthHtml, summaryHtml, welcomeHtml } from "./os-insights.js";
import { getPresence } from "../services/presence.js";
import { config } from "../core/config.js";
import { batteryState, count, dayLabel, decimal, euro, euroPerKwh, kw, timeNl } from "./os-format.js";

let monthEvents = null;
const LEVEL_NL = { low: "Laag", normal: "Normaal", high: "Hoog" };

// ---------- Shared helpers (also used by os-views.js) ----------

// One line about rain in the next two hours (Buienradar).
export function rainText(rain) {
  if (!rain) return null;
  if (rain.state === "dry") return { wet: false, text: "Droog de komende 2 uur" };
  if (rain.state === "raining") {
    return { wet: true, text: rain.until ? `Het regent · droog vanaf ${timeNl(rain.until)}` : "Het regent de komende 2 uur" };
  }
  const minutes = Math.max(0, Math.round((rain.from.getTime() - Date.now()) / 60000));
  return { wet: true, soon: minutes <= 60, text: minutes <= 5 ? "Regen begint zo" : `Regen over ${minutes} min (vanaf ${timeNl(rain.from)})` };
}

// The first upcoming waste pickup, e.g. "Morgen: GFT".
export function nextWaste(waste) {
  const first = (waste || [])[0];
  if (!first) return null;
  const sameDay = (waste || []).filter(item => item.date.getTime() === first.date.getTime()).map(item => item.name);
  return { date: first.date, label: dayLabel(first.date), names: sameDay.join(" + ") };
}

function live() {
  const data = getHomeData();
  return data?.mode === "live" ? data : null;
}

function demoBadge() {
  const data = getHomeData();
  if (!data || data.mode === "live") return "";
  return data.mode === "error"
    ? `<span class="os-badge is-error">GEEN VERBINDING</span>`
    : `<span class="os-badge">DEMO</span>`;
}

// One battery: that one. Several (e.g. 3 Solarbanks): average level, total power.
function mainBattery(energy) {
  const list = (energy?.batteries || []).filter(battery => Number.isFinite(battery.level));
  if (list.length <= 1) return list[0] || null;
  const powers = list.map(battery => battery.powerW).filter(Number.isFinite);
  return {
    name: "Batterijen",
    level: list.reduce((sum, battery) => sum + battery.level, 0) / list.length,
    powerW: powers.length ? powers.reduce((sum, watts) => sum + watts, 0) : null
  };
}

// "Saros 20 Flow Complete" → "Saros".
export function shortName(name) {
  return String(name || "Robot").split(/\s+/)[0];
}

// A good moment to vacuum: robot in the dock with a full battery, not run for
// 3+ days, daytime, and power is cheap or there is solar surplus.
export function vacuumTip(data) {
  const vacuum = data?.vacuum;
  if (!vacuum || vacuum.busy || vacuum.problems?.length) return null;
  if (!/charg|dock|idle/.test(vacuum.state) || !(vacuum.battery >= 80)) return null;
  const hour = new Date().getHours();
  if (hour < 8 || hour >= 21) return null;
  const days = vacuum.lastClean ? (Date.now() - vacuum.lastClean.getTime()) / 86400000 : 99;
  if (days < 3) return null;
  const energy = data.energy || {};
  const since = vacuum.lastClean ? `${Math.floor(days)} dagen niet gezogen` : "";
  if (Number.isFinite(energy.powerW) && energy.powerW < -300) return [`${kw(-energy.powerW)} zon over`, since].filter(Boolean).join(" · ");
  const advice = priceAdvice(getPriceCurve(energy.priceEur));
  if (advice?.level === "low") return ["stroom is goedkoop", since].filter(Boolean).join(" · ");
  return null;
}

// ---------- Status chips (top row) ----------

// Mirrors the existing countdown (Agenda top bar) so the next milestone shows on Home.
function milestone() {
  const label = $("countdownLabel")?.textContent?.trim();
  const value = $("countdownValue")?.textContent?.trim().toUpperCase();
  if (!label || !value || value.startsWith("--") || value === "ALL CLEAR") return null;
  const pretty = label.toLowerCase().replace(/(^|\s)\S/g, letter => letter.toUpperCase());
  let match;
  let when = value.toLowerCase();
  if (value === "HAPPENING NOW") when = "nu bezig";
  else if (value === "TODAY") when = "vandaag";
  else if (value === "TOMORROW") when = "morgen";
  else if ((match = value.match(/^IN (\d+) HOURS?$/))) when = `over ${match[1]} uur`;
  else if ((match = value.match(/^IN (\d+) DAYS?$/))) when = `over ${match[1]} ${match[1] === "1" ? "dag" : "dagen"}`;
  return { title: pretty, sub: when, emoji: $("countdownIcon")?.textContent?.trim() || "" };
}

function renderChips() {
  const root = $("osBanners");
  if (!root) return;
  const data = live();
  const chips = [];

  if (data) {
    const curve = getPriceCurve(data.energy?.priceEur);
    const advice = priceAdvice(curve);
    const alarm = priceAlarm(curve);
    const price = euroPerKwh(curve?.current?.price ?? data.energy?.priceEur);
    if (alarm?.now?.type === "negative") chips.push({ tone: "good", icon: "energy", title: "Negatieve stroomprijs", sub: `${price} · je krijgt geld · tot ${timeNl(alarm.now.until)}` });
    else if (alarm?.now?.type === "peak") chips.push({ tone: "bad", icon: "energy", title: "Dure piek: liever niets aanzetten", sub: `${price} · tot ${timeNl(alarm.now.until)}` });
    else if (advice?.level === "low") chips.push({ tone: "good", icon: "energy", title: "Stroom is goedkoop", sub: `${price} · tot ${timeNl(advice.until)}` });
    else if (advice?.level === "high") chips.push({ tone: "bad", icon: "energy", title: "Stroom is duur", sub: advice.from ? `${price} · goedkoper ${dayLabel(advice.from) === "Vandaag" ? "" : dayLabel(advice.from).toLowerCase() + " "}${timeNl(advice.from)}` : price });
    if (alarm?.next) chips.push({ tone: "good", icon: "energy", title: "Straks negatieve prijs", sub: `${dayLabel(alarm.next.from)} ${timeNl(alarm.next.from)}–${timeNl(alarm.next.to)}` });

    const vacuum = data.vacuum;
    if (vacuum?.problems?.length) chips.push({ tone: "warn", icon: "robot", title: `${shortName(vacuum.name)}: ${vacuum.problems[0]}`, sub: vacuum.problems.slice(1).join(" · ") || vacuum.label });
    else if (vacuum?.busy) chips.push({ tone: "accent", icon: "robot", title: `${shortName(vacuum.name)} ${vacuum.label.toLowerCase()}`, sub: [vacuum.room, vacuum.progress !== null && `${Math.round(vacuum.progress)}%`].filter(Boolean).join(" · ") || "bezig" });

    const waste = nextWaste(data.waste);
    const hour = new Date().getHours();
    if (waste && ((waste.label === "Morgen" && hour >= 12) || (waste.label === "Vandaag" && hour < 12))) {
      chips.push({ tone: "warn", icon: "trash", title: `${waste.names} aan de straat`, sub: waste.label });
    }

    const battery = mainBattery(data.energy);
    if (battery) {
      const power = Number.isFinite(battery.powerW) && Math.abs(battery.powerW) >= 20 ? ` · ${kw(Math.abs(battery.powerW))}` : "";
      const outlook = batteryForecast(data.energy);
      const sub = outlook && ["charging", "delivering"].includes(outlook.type) ? outlook.text : `${batteryState(battery.powerW)}${power}`;
      chips.push({ tone: battery.level >= 20 ? "good" : "bad", icon: "battery", title: `${battery.name} ${Math.round(battery.level)}%`, sub });
    }

    // Evening: lights still on (from config.homeOs.lightsCheckHour, default 22).
    const lights = lightsCheck(data);
    if (lights) chips.unshift({ tone: "warn", icon: "bulb", title: lights.title, sub: lights.text });

    // Nobody home (HA person tracking): always first, with the lights that are on.
    const presence = getPresence();
    if (presence?.mode === "away") {
      const on = (data.lights || []).filter(light => light.on).length;
      chips.unshift({ tone: on ? "warn" : "info", icon: "person", title: "Niemand thuis", sub: on ? count(on, "lamp nog aan", "lampen nog aan") : `sinds ${timeNl(presence.since)}` });
    }

    // Washing machine / dishwasher: start now (sun or cheap) or wait for a clearly cheaper moment.
    const moment = applianceMoment(data);
    if (moment?.type === "now" && moment.tone === "good") chips.push({ tone: "good", icon: "washer", title: "Goed moment voor was of vaat", sub: moment.reason });
    else if (moment?.type === "later" && moment.pct >= 20 && moment.saving >= 0.04 && moment.at - Date.now() < 12 * 3600000) {
      chips.push({ tone: "info", icon: "washer", title: `Was of vaat: wacht tot ${timeNl(moment.at)}`, sub: `${dayLabel(moment.at) === "Vandaag" ? "" : dayLabel(moment.at).toLowerCase() + " · "}${moment.reason}` });
    }
  }

  const rain = rainText(getRain());
  if (rain?.wet && (getRain()?.state === "raining" || rain.soon)) chips.push({ tone: "info", icon: "rain", title: "Regen", sub: rain.text });

  if (data) {
    const tip = vacuumTip(data);
    if (tip) chips.push({ tone: "good", icon: "robot", title: "Goed moment om te stofzuigen", sub: tip });
    // Evening: what the sun will bring tomorrow (Forecast.Solar in HA).
    const tomorrow = data.energy?.solarForecast?.tomorrowKwh;
    if (Number.isFinite(tomorrow) && new Date().getHours() >= 17) {
      const day = getForecast()?.days?.[1];
      chips.push({ tone: "info", icon: "sun", title: `Zon morgen ± ${decimal(tomorrow, 1)} kWh`, sub: day ? weatherLabel(day.code)[0] : "verwachting" });
    }
  }

  const next = nextEvents(1)[0];
  if (next) {
    const hint = eventHints(next)[0];
    chips.push({ tone: hint?.tone || "accent", icon: hint?.icon || "calendar", title: next.title || "Afspraak", sub: `${dayLabel(new Date(next.start))}${next.allDay ? "" : " · " + timeNl(new Date(next.start))}${hint ? " · " + hint.text : ""}` });
  }
  const focus = getFocusResult().focus;
  if (focus?.title && !["tomorrow", "future"].includes(focus.state)) chips.push({ tone: "accent", icon: "check", title: focus.title, sub: "Missie van vandaag" });
  const mile = milestone();
  if (mile) chips.push({ tone: "accent", icon: "calendar", title: mile.title, sub: mile.sub });

  // The next appointment and today's mission are often the same event.
  const seen = new Set();
  const unique = chips.filter(chip => {
    const key = chip.title.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  root.innerHTML = unique.slice(0, 5).map(chip => `
    <div class="os-chip-status is-${chip.tone}">
      <span class="os-chip-icon">${icon(chip.icon)}</span>
      <span class="os-chip-text"><strong>${escapeHtml(chip.title)}</strong><small>${escapeHtml(chip.sub || "")}</small></span>
    </div>`).join("");
}

// ---------- Hero: hourly price chart (cameras have their own tab) ----------

// Morning: briefing, evening: day summary (live data only), otherwise prices.
// Presence comes first: "Welkom thuis" for a while after coming home, and
// "Niemand thuis" while the house is empty. Early in the month: last month.
function renderHero() {
  const root = $("osCardHero");
  if (!root) return;
  const data = live();
  const presence = data ? getPresence() : null;
  let mode = presence?.mode === "welcome" || presence?.mode === "away" ? presence.mode : data ? heroMode() : "chart";
  const month = mode === "month" ? monthHtml() : "";
  if (mode === "month" && !month) mode = "chart";
  root.dataset.mode = mode;
  root.innerHTML = mode === "welcome" ? welcomeHtml(data, presence, eventsSource())
    : mode === "away" ? awayHtml(data, presence, eventsSource())
    : mode === "briefing" ? briefingHtml(data, eventsSource())
    : mode === "summary" ? summaryHtml(data, eventsSource())
    : mode === "month" ? month
    : priceChart(getHomeData()?.energy || {});
}

// Background mood: follows the price (cheap = green glow, expensive = red)
// and the time of day (night = deep blue). Read by home-os-glass.css.
function updateMood() {
  const data = live();
  const curve = data ? getPriceCurve(data.energy?.priceEur) : null;
  const alarm = priceAlarm(curve);
  const level = curve?.current?.level;
  const hour = new Date().getHours();
  const night = hour >= (config.homeOs?.nightStartHour ?? 20) || hour < (config.homeOs?.dayStartHour ?? 7);
  document.body.dataset.osMood = alarm?.now?.type === "negative" || level === "low" ? "cheap"
    : alarm?.now?.type === "peak" || level === "high" ? "expensive"
    : night ? "night" : "day";
}

// ---------- Weather ----------

function renderWeather() {
  const root = $("osCardWeather");
  if (!root) return;
  const forecast = getForecast();
  if (!forecast) {
    root.innerHTML = `<div class="os-empty">Weer laden…</div>`;
    return;
  }
  const [label, emoji] = weatherLabel(forecast.code);
  const today = forecast.days[0];
  const rain = rainText(getRain());
  const weekday = new Intl.DateTimeFormat("nl-NL", { weekday: "short" });
  root.innerHTML = `
    <div class="os-weather-now">
      <span class="os-weather-emoji">${emoji}</span>
      <span class="os-weather-temp">${Math.round(forecast.temperature)}°</span>
    </div>
    <div class="os-weather-label">${escapeHtml(label)}</div>
    <div class="os-weather-range">Max ${Math.round(today.max)}° · Min ${Math.round(today.min)}°</div>
    ${rain ? `<div class="os-weather-rain${rain.wet ? " is-wet" : ""}">${icon("rain")}${escapeHtml(rain.text)}</div>` : ""}
    <div class="os-weather-days">
      ${forecast.days.slice(1, 5).map(day => `
        <div class="os-weather-day">
          <span>${escapeHtml(weekday.format(day.date).replace(".", ""))}</span>
          <span class="os-weather-day-emoji">${weatherLabel(day.code)[1]}</span>
          <strong>${Math.round(day.max)}°</strong>
          <small>${Math.round(day.min)}°</small>
        </div>`).join("")}
    </div>`;
}

// ---------- Energy card: live flow + battery forecast + price ----------


function renderEnergy() {
  const root = $("osCardEnergy");
  if (!root) return;
  const data = getHomeData();
  const energy = data?.energy || {};
  const curve = getPriceCurve(energy.priceEur);
  const level = curve?.current?.level || null;
  const battery = mainBattery(energy);
  const cheapest = energy.cheapest || cheapestUpcoming(energy.priceEur);

  const forecast = batteryForecast(energy);
  const priceLine = Number.isFinite(energy.priceEur)
    ? `<div class="os-flow-price">${level ? `<i class="os-dot is-${level}"></i>` : ""}${euroPerKwh(energy.priceEur)}${level ? ` · ${LEVEL_NL[level]}` : ""}${cheapest ? ` · goedkoopst ${cheapest.day === "morgen" ? "morgen " : ""}${cheapest.from}` : ""}</div>`
    : "";

  root.innerHTML = `
    <div class="os-card-head"><h2>Energie</h2>${demoBadge()}</div>
    ${energyFlow(energy, battery)}
    ${forecast && forecast.type !== "idle" ? `<div class="os-flow-forecast">${icon("battery")}Batterijen ${escapeHtml(forecast.text)}</div>` : ""}
    ${priceLine}`;
}

// ---------- Energy flow (Zon / Batterij / Net → Huis) ----------
// Animated lines show where power goes right now; speed follows the power.
// Positions in % of the flow area, so it fits a tall or a wide card.
const FLOW = { sun: [50, 13], home: [50, 52], battery: [17, 80], grid: [83, 80] };

function flowLine(from, watts, toHome, color) {
  const [x1, y1] = FLOW[from];
  const [x2, y2] = FLOW.home;
  const active = Number.isFinite(watts) && Math.abs(watts) >= 20;
  const speed = Math.max(0.5, 2.6 - Math.abs(watts || 0) / 900).toFixed(2);
  return `<path class="os-flow-line${active ? " is-active" : ""}${active && !toHome ? " is-reverse" : ""}" d="M${x1} ${y1} L${x2} ${y2}" style="--flow-color:${color};--flow-speed:${speed}s"/>`;
}

function flowNode(key, iconName, label, value, active, color) {
  const [x, y] = FLOW[key];
  return `<div class="os-flow-node is-${key}${active ? " is-active" : ""}" style="left:${x}%;top:${y}%;--flow-color:${color}">
      <span class="os-flow-dot">${icon(iconName)}</span>
      <span class="os-flow-text"><strong>${escapeHtml(value)}</strong><small>${escapeHtml(label)}</small></span>
    </div>`;
}

function energyFlow(energy, battery) {
  const solar = Number.isFinite(energy.solarW) ? Math.max(0, energy.solarW) : null;
  const grid = Number.isFinite(energy.powerW) ? energy.powerW : null;            // + afname
  const store = battery && Number.isFinite(battery.powerW) ? battery.powerW : null; // + levert
  const parts = [solar, grid, store].filter(Number.isFinite);
  const home = parts.length ? Math.max(0, parts.reduce((sum, watts) => sum + watts, 0)) : null;
  const colors = { sun: "#ffc23a", battery: "#4cc38a", grid: grid !== null && grid < 0 ? "#4cc38a" : "#4a9df8", home: "#ff7a1a" };
  const gridLabel = grid === null ? "net" : grid < -20 ? "teruglevering" : grid > 20 ? "van het net" : "net";
  const batteryLabel = battery ? `${Math.round(battery.level)}% · ${batteryState(battery.powerW)}` : "batterij";
  return `
    <div class="os-flow" role="img" aria-label="Energiestroom: zon ${kw(solar)}, net ${kw(grid)}, batterij ${batteryLabel}, huis ${kw(home)}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        ${flowLine("sun", solar, true, colors.sun)}
        ${flowLine("battery", store, (store || 0) > 0, colors.battery)}
        ${flowLine("grid", grid, (grid || 0) > 0, colors.grid)}
      </svg>
      ${flowNode("sun", "sun", "zon", solar === null ? "—" : kw(solar), solar > 20, colors.sun)}
      ${flowNode("battery", "battery", batteryLabel, store === null ? "—" : kw(Math.abs(store)), Math.abs(store || 0) >= 20, colors.battery)}
      ${flowNode("grid", "energy", gridLabel, grid === null ? "—" : kw(Math.abs(grid)), Math.abs(grid || 0) >= 20, colors.grid)}
      ${flowNode("home", "home", "verbruik huis", home === null ? "—" : kw(home), true, colors.home)}
    </div>`;
}

// ---------- Rooms ----------

function roomIcon(name) {
  const text = name.toLowerCase();
  if (/keuken|kitchen/.test(text)) return ["utensils", "is-green"];
  if (/woon|living|lounge|zit/.test(text)) return ["sofa", "is-red"];
  if (/slaap|bed|kinder|baby/.test(text)) return ["bed", "is-purple"];
  if (/bad|bath|douche|toilet|wc/.test(text)) return ["bath", "is-blue"];
  if (/kantoor|werk|office|studeer|game/.test(text)) return ["desk", "is-yellow"];
  if (/hal|gang|entree|voor/.test(text)) return ["door", "is-teal"];
  return ["home", "is-orange"];
}

function renderRooms() {
  const root = $("osCardRooms");
  if (!root) return;
  const rooms = getHomeData()?.rooms || [];
  const rows = rooms.slice(0, 6).map(room => {
    const [iconName, tone] = roomIcon(room.name);
    return `
      <div class="os-room">
        <span class="os-room-icon ${tone}">${icon(iconName)}</span>
        <span class="os-room-name">${escapeHtml(room.name)}</span>
        ${room.lights ? `<span class="os-room-lights${room.lightsOn ? " is-on" : ""}">${icon("bulb")}${room.lightsOn}</span>` : ""}
        <span class="os-room-temp">${Number.isFinite(room.temperature) ? decimal(room.temperature) : "—"}</span>
      </div>`;
  }).join("");
  root.innerHTML = `
    <div class="os-card-head"><h2>Ruimtes</h2>${demoBadge()}</div>
    ${rows || `<div class="os-empty">Wijs in Home Assistant je lampen en sensoren toe aan ruimtes; dan verschijnen ze hier.</div>`}`;
}

// ---------- Shortcuts (lights and devices) ----------

function renderShortcuts() {
  const root = $("osCardShortcuts");
  if (!root) return;
  const data = getHomeData();
  const items = [
    ...(data?.lights || []).map(item => ({ ...item, icon: "bulb" })),
    ...(data?.devices || []).map(item => ({ ...item, icon: "plug" }))
  ].slice(0, 6);
  root.innerHTML = `
    <div class="os-card-head"><h2>Snelkoppelingen</h2></div>
    <div class="os-shortcut-grid">
      ${items.map(item => `
        <div class="os-shortcut${item.on ? " is-on" : ""}">
          ${icon(item.icon)}
          <span>${escapeHtml(item.name)}</span>
        </div>`).join("") || `<div class="os-empty">Nog geen lampen of apparaten.</div>`}
    </div>`;
}

// ---------- Agenda: next days + month ----------

function eventsSource() {
  if (monthEvents) return monthEvents;
  const agenda = getAgendaState();
  return agenda.events?.length ? agenda.events : agenda.today || [];
}

function nextEvents(limit) {
  const now = new Date();
  return eventsSource()
    .filter(event => new Date(event.end || event.start) > now)
    .sort((a, b) => new Date(a.start) - new Date(b.start))
    .slice(0, limit);
}

function eventTime(event) {
  if (event.allDay) return "Hele dag";
  const start = new Date(event.start);
  const end = new Date(event.end || event.start);
  return end > start ? `${timeNl(start)} – ${timeNl(end)}` : timeNl(start);
}

function renderAgenda() {
  const root = $("osCardAgenda");
  if (!root) return;
  const now = new Date();
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const events = eventsSource();

  const groups = [];
  let shown = 0;
  for (let offset = 0; offset < 7 && shown < 5; offset++) {
    const from = new Date(dayStart);
    from.setDate(from.getDate() + offset);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);
    const items = events
      .filter(event => new Date(event.start) < to && new Date(event.end || event.start) > (offset === 0 ? now : from))
      .sort((a, b) => (a.allDay === b.allDay ? new Date(a.start) - new Date(b.start) : a.allDay ? -1 : 1))
      .slice(0, 5 - shown);
    if (!items.length) continue;
    shown += items.length;
    groups.push(`
      <div class="os-agenda-day">${escapeHtml(dayLabel(from))}</div>
      ${items.map(event => `
        <div class="os-agenda-item" style="--event-color:${escapeHtml(event.color || "var(--os-accent)")}">
          <strong>${escapeHtml(event.title || "Afspraak")}</strong>
          <small>${escapeHtml([eventTime(event), ...eventHints(event).map(hint => hint.text)].join(" · "))}</small>
        </div>`).join("")}`);
  }

  // Month grid (Monday first) with a dot on days that have events.
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const gridStart = new Date(first);
  gridStart.setDate(1 - ((first.getDay() + 6) % 7));
  const busy = new Set();
  events.forEach(event => {
    const start = new Date(event.start);
    const end = new Date(event.end || event.start);
    for (let day = new Date(start.getFullYear(), start.getMonth(), start.getDate()); day < end || day.getTime() === new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime(); day.setDate(day.getDate() + 1)) {
      busy.add(day.toDateString());
      if (busy.size > 400) break;
    }
  });
  const cells = [];
  for (let index = 0; index < 42; index++) {
    const date = new Date(gridStart);
    date.setDate(gridStart.getDate() + index);
    if (index === 35 && date.getMonth() !== now.getMonth()) break;
    const classes = [
      date.getMonth() !== now.getMonth() ? "is-outside" : "",
      date.toDateString() === now.toDateString() ? "is-today" : "",
      busy.has(date.toDateString()) ? "is-busy" : ""
    ].filter(Boolean).join(" ");
    cells.push(`<span class="${classes}">${date.getDate()}</span>`);
  }
  const monthName = new Intl.DateTimeFormat("nl-NL", { month: "long", year: "numeric" }).format(now);
  const title = new Intl.DateTimeFormat("nl-NL", { weekday: "long", day: "numeric", month: "long" }).format(now);

  root.innerHTML = `
    <div class="os-agenda-list">
      <h2 class="os-agenda-title">${escapeHtml(title.charAt(0).toUpperCase() + title.slice(1))}</h2>
      ${groups.join("") || `<div class="os-empty">Geen afspraken de komende week.</div>`}
    </div>
    <div class="os-month">
      <div class="os-month-title">${escapeHtml(monthName.charAt(0).toUpperCase() + monthName.slice(1))}</div>
      <div class="os-month-grid">
        ${["ma", "di", "wo", "do", "vr", "za", "zo"].map(day => `<b>${day}</b>`).join("")}
        ${cells.join("")}
      </div>
    </div>`;
}

// ---------- Dock (bottom row) ----------

function renderDock() {
  const root = $("osDock");
  if (!root) return;
  const data = getHomeData();
  const household = getHousehold();
  const lights = data?.lights || [];
  const lightsOn = lights.filter(light => light.on).length;
  const temps = (data?.climate || []).map(item => item.value).filter(Number.isFinite);
  const average = temps.length ? temps.reduce((sum, value) => sum + value, 0) / temps.length : null;
  const waste = live() ? nextWaste(live().waste) : null;

  const item = (iconName, tone, title, sub) => `
    <div class="os-dock-item">
      <span class="os-chip-icon is-${tone}">${icon(iconName)}</span>
      <span class="os-chip-text"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(sub)}</small></span>
    </div>`;

  root.innerHTML = [
    item("bulb", lightsOn ? "accent" : "muted", lights.length ? count(lightsOn, "lamp aan", "lampen aan") : "Verlichting", lights.length ? `van ${lights.length} lampen` : "nog niet gekoppeld"),
    item("thermometer", "muted", average !== null ? `${decimal(average)} °C` : "Temperatuur", average !== null ? "gemiddeld binnen" : "nog geen sensoren"),
    item("trash", waste && ["Vandaag", "Morgen"].includes(waste.label) ? "warn" : "muted", waste ? waste.names : "Afval", waste ? waste.label : "geen ophaaldag bekend"),
    item("cart", household.shopping.length ? "accent" : "muted", "Boodschappen", household.shopping.length ? count(household.shopping.length, "item", "items") : "lijst is leeg"),
    item("tasks", household.chores.length ? "accent" : "muted", "Huishouden", household.chores.length ? `${household.chores.length} open` : "alles gedaan")
  ].join("");
}

// ---------- Wiring ----------

function renderAll() {
  renderChips();
  renderHero();
  renderWeather();
  renderEnergy();
  renderRooms();
  renderShortcuts();
  renderAgenda();
  renderDock();
}

export function initOsHome() {
  renderAll();
  window.addEventListener("homehub:home-data-change", () => {
    renderChips();
    renderHero();
    renderEnergy();
    renderRooms();
    renderShortcuts();
    renderDock();
  });
  window.addEventListener("homehub:prices-change", () => { renderChips(); renderEnergy(); renderHero(); updateMood(); });
  window.addEventListener("homehub:forecast-change", () => { renderWeather(); renderHero(); renderChips(); renderAgenda(); });
  window.addEventListener("homehub:home-data-change", updateMood);
  window.addEventListener("homehub:rain-change", () => { renderChips(); renderWeather(); renderAgenda(); });
  window.addEventListener("homehub:agenda-change", () => { renderChips(); renderAgenda(); renderHero(); });
  window.addEventListener("homehub:month-events", event => { monthEvents = event.detail || []; renderChips(); renderAgenda(); renderHero(); });
  window.addEventListener("homehub:focus-change", renderChips);
  window.addEventListener("homehub:household-change", renderDock);
  window.addEventListener("homehub:presence-change", () => { renderChips(); renderHero(); });
  window.addEventListener("homehub:energy-month", renderHero);
  setInterval(() => { renderChips(); renderAgenda(); renderHero(); updateMood(); }, 60000);
  updateMood();
  const countdown = $("countdownValue");
  if (countdown && "MutationObserver" in window) {
    new MutationObserver(renderChips).observe(countdown, { childList: true, characterData: true, subtree: true });
  }
}
