// Home OS — detail views: Energy, Smart Home and Household.
import { $, escapeHtml } from "../core/dom.js";
import { fetchCameraImage, getHomeData, homeAssistantConfigured } from "../services/homeassistant.js";
import { addHouseholdItem, getHousehold, LISTS, removeHouseholdItem } from "../services/household.js";
import { icon } from "./os-icons.js";
import { batteryState, dayLabel, decimal, euro, euroPerKwh, kw, timeNl } from "./os-format.js";
import { cheapestUpcoming, getPriceCurve, priceAlarm } from "../services/energy-prices.js";
import { getForecast, weatherLabel } from "../services/forecast.js";
import { nextWaste, vacuumTip } from "./os-home.js";
import { applianceMoment } from "./os-insights.js";
import { getEnergyMonths } from "../services/energy-month.js";
import { showView } from "./os-shell.js";
import { startLiveStream } from "../services/ha-webrtc.js";
import { config } from "../core/config.js";

const LEVEL_NL = { low: "Laag", normal: "Normaal", high: "Hoog" };

// Hourly price bars for today (and tomorrow once published, around 13:00).
export function priceChart(energy) {
  const curve = getPriceCurve(energy.priceEur);
  if (!curve) return `<section class="os-panel os-prices"><h3 class="os-section-title">${icon("euro")}Stroomprijs per uur</h3><div class="os-empty">Uurprijzen laden…</div></section>`;
  const max = Math.max(...curve.hours.map(hour => hour.price));
  const min = Math.min(0, ...curve.hours.map(hour => hour.price));
  const tomorrowIndex = curve.hours.findIndex(hour => dayLabel(hour.start) === "Morgen");

  const bars = curve.hours.map((hour, index) => {
    const height = Math.max(3, ((hour.price - min) / (max - min || 1)) * 100);
    const label = `${dayLabel(hour.start)} ${timeNl(hour.start)} · ${euroPerKwh(hour.price)} · ${LEVEL_NL[hour.level]}`;
    const tick = hour.start.getHours() % 6 === 0 ? `<span class="os-bar-tick">${String(hour.start.getHours()).padStart(2, "0")}</span>` : "";
    return `<div class="os-bar-slot${index === tomorrowIndex ? " is-day-start" : ""}" title="${escapeHtml(label)}">
        ${hour.now ? `<span class="os-bar-now">nu</span>` : ""}
        <span class="os-bar is-${hour.level}${hour.past ? " is-past" : ""}${hour.now ? " is-now" : ""}" style="height:${height.toFixed(1)}%"></span>
        ${tick}
      </div>`;
  }).join("");

  const range = (name, r) => r ? `${name} ${euro(r.min)} – ${euro(r.max)}` : null;
  const summary = [range("Vandaag", curve.todayRange), range("Morgen", curve.tomorrowRange)].filter(Boolean).join(" · ");

  return `
    <section class="os-panel os-prices">
      <div class="os-prices-head">
        <h3 class="os-section-title">${icon("euro")}Stroomprijs per uur</h3>
        <div class="os-legend">
          <span><i class="is-low"></i>Laag</span><span><i class="is-normal"></i>Normaal</span><span><i class="is-high"></i>Hoog</span>
        </div>
      </div>
      <div class="os-tile-sub">${escapeHtml(summary)} · per kWh, inclusief belasting (berekend)</div>
      <div class="os-bars" role="img" aria-label="Stroomprijs per uur. ${escapeHtml(summary)}">${bars}</div>
      ${tomorrowIndex > 0 ? `<div class="os-bars-days"><span style="flex:${tomorrowIndex}">Vandaag</span><span style="flex:${curve.hours.length - tomorrowIndex}">Morgen</span></div>` : ""}
    </section>`;
}

function notice(data) {
  if (data?.mode === "live") return "";
  if (data?.mode === "error") {
    return `<div class="os-notice is-error">Home Assistant is niet bereikbaar (${escapeHtml(data.error || "fout")}). Laatst bekende of demo-gegevens worden getoond.</div>`;
  }
  return `<div class="os-notice">Demo-gegevens. Koppel Home Assistant via <strong>Instellingen → Verbindingen</strong> om echte waarden te zien.</div>`;
}

function tile(iconName, label, value, sub = "") {
  return `<div class="os-tile">${icon(iconName)}<div class="os-tile-label">${escapeHtml(label)}</div><div class="os-tile-value">${escapeHtml(value)}</div>${sub ? `<div class="os-tile-sub">${escapeHtml(sub)}</div>` : ""}</div>`;
}

// Price alarm tile: negative price / expensive peak now, or the next negative block.
function alarmTile(energy) {
  const alarm = priceAlarm(getPriceCurve(energy.priceEur));
  if (!alarm) return tile("energy", "Prijsalarm", "—", "Uurprijzen laden…");
  const { now, next } = alarm;
  const nextText = next ? `negatief ${dayLabel(next.from).toLowerCase()} ${timeNl(next.from)}–${timeNl(next.to)}` : "";
  if (now?.type === "negative") return tile("energy", "Prijsalarm", "Negatieve prijs", [`je krijgt geld tot ${timeNl(now.until)}`, nextText].filter(Boolean).join(" · "));
  if (now?.type === "peak") return tile("energy", "Prijsalarm", "Dure piek", [`tot ${timeNl(now.until)} liever niets aanzetten`, nextText].filter(Boolean).join(" · "));
  if (next) return tile("energy", "Prijsalarm", "Straks negatief", `${dayLabel(next.from)} ${timeNl(next.from)}–${timeNl(next.to)}`);
  return tile("energy", "Prijsalarm", "Geen alarm", "geen dure piek of negatieve prijs in zicht");
}

// Washing machine / dishwasher tile: now (sun or cheap) or the best later moment.
function applianceTile(data, cheapest) {
  const moment = data?.mode === "live" ? applianceMoment(data) : null;
  if (!moment) return tile("washer", "Was / vaat", cheapest ? `${cheapest.from}–${cheapest.to}` : "—", cheapest ? `${cheapest.day || "vandaag"} · goedkoopste moment` : "Uurprijzen laden…");
  if (moment.type === "now") return tile("washer", "Was / vaat", "Nu aanzetten", moment.reason);
  const day = dayLabel(moment.at);
  return tile("washer", "Was / vaat", `${day === "Vandaag" ? "" : day.toLowerCase() + " "}${timeNl(moment.at)}`, `${moment.reason} · ${euroPerKwh(moment.price)}`);
}

// Month report: this month (so far + forecast), last month, a year ago.
function monthPanel() {
  const report = getEnergyMonths();
  if (!report) return "";
  const { current, previous, lastYear } = report;
  const columns = [
    { title: `${current.name} t/m nu`, row: current },
    { title: "prognose", row: { usedKwh: current.projectedKwh, totalEur: current.projectedEur }, muted: true },
    previous && { title: previous.name, row: previous },
    lastYear && { title: `${lastYear.name} ${lastYear.key.slice(0, 4)}`, row: lastYear }
  ].filter(Boolean);
  const metrics = [
    ["Stroom", row => Number.isFinite(row.usedKwh) ? `${decimal(row.usedKwh, 0)} kWh` : ""],
    ["Stroomkosten", row => Number.isFinite(row.costEur) ? euro(row.costEur, 0) : ""],
    ["Gas", row => Number.isFinite(row.gasM3) ? `${decimal(row.gasM3, 0)} m³` : ""],
    ["Gaskosten", row => Number.isFinite(row.gasEur) ? euro(row.gasEur, 0) : ""],
    ["Zon", row => Number.isFinite(row.solarKwh) ? `${decimal(row.solarKwh, 0)} kWh${row.solarPartial ? "*" : ""}` : ""],
    ["Teruggeleverd", row => Number.isFinite(row.returnedKwh) ? `${decimal(row.returnedKwh, 1)} kWh` : ""],
    ["Batterijen bespaard", row => Number.isFinite(row.savingsEur) ? `${euro(row.savingsEur, 0)}${row.savingsPartial ? "*" : ""}` : ""],
    ["Totaal", row => Number.isFinite(row.totalEur) ? euro(row.totalEur, 0) : ""]
  ];
  const partial = columns.some(column => column.row.solarPartial || column.row.savingsPartial);
  return `
    <section class="os-panel os-month-report">
      <h3 class="os-section-title">${icon("chart")}Maandoverzicht</h3>
      <div class="os-month-table" style="--columns:${columns.length}">
        <span></span>${columns.map(column => `<b class="${column.muted ? "is-muted" : ""}">${escapeHtml(column.title)}</b>`).join("")}
        ${metrics.map(([label, format]) => `<span class="os-month-label${label === "Totaal" ? " is-total" : ""}">${label}</span>${columns.map(column => `<span class="${column.muted ? "is-muted" : ""}${label === "Totaal" ? " is-total" : ""}">${escapeHtml(format(column.row) || "—")}</span>`).join("")}`).join("")}
      </div>
      ${partial ? `<div class="os-tile-sub">* deels gemeten: zon sinds de Enphase-koppeling, besparing sinds dit scherm het bijhoudt.</div>` : ""}
    </section>`;
}

function renderEnergy() {
  const root = $("osViewEnergy");
  if (!root) return;
  const data = getHomeData();
  const energy = data?.energy || {};
  const month = energy.month || {};
  const gas = energy.gas || {};
  const cheapest = energy.cheapest || cheapestUpcoming(energy.priceEur);
  const forecast = data?.mode === "live" ? energy.solarForecast : null;
  const tomorrowDay = getForecast()?.days?.[1];
  const tomorrowWeather = tomorrowDay ? weatherLabel(tomorrowDay.code)[0] : "";
  const batteries = (energy.batteries || []).map(battery => {
    const level = Number.isFinite(battery.level) ? Math.max(0, Math.min(100, battery.level)) : null;
    return `
      <div class="os-battery">
        <div class="os-battery-head">${icon("battery")}<strong>${escapeHtml(battery.name)}</strong><span>${level === null ? "—" : Math.round(level) + "%"}</span></div>
        <div class="os-meter"><span style="width:${level ?? 0}%"></span></div>
        <div class="os-tile-sub">${batteryState(battery.powerW)}${Number.isFinite(battery.powerW) && Math.abs(battery.powerW) >= 20 ? ` · ${kw(Math.abs(battery.powerW))}` : ""}</div>
      </div>`;
  }).join("");

  root.innerHTML = `
    ${notice(data)}
    <div class="os-tiles">
      ${tile("energy", "Verbruik nu", kw(energy.powerW))}
      ${tile("sun", "Zonne-opbrengst", Number.isFinite(energy.solarW) ? kw(energy.solarW) : "—", Number.isFinite(energy.solarW) ? (Number.isFinite(forecast?.todayRemainingKwh) && forecast.todayRemainingKwh > 0.05 ? `vandaag nog ± ${decimal(forecast.todayRemainingKwh, 1)} kWh verwacht` : "") : "Omvormer nog niet gekoppeld")}
      ${tile("euro", "Stroomprijs nu", euroPerKwh(energy.priceEur), [Number.isFinite(energy.nextHourPriceEur) && `volgend uur ${euroPerKwh(energy.nextHourPriceEur)}`, Number.isFinite(energy.sustainability) && `${Math.round(energy.sustainability)}% duurzaam`].filter(Boolean).join(" · ") || "Zonneplan")}
      ${applianceTile(data, cheapest)}
    </div>
    ${priceChart(energy)}
    <div class="os-tiles is-two">
      ${alarmTile(energy)}
      ${tile("sun", "Zon morgen", Number.isFinite(forecast?.tomorrowKwh) ? `± ${decimal(forecast.tomorrowKwh, 1)} kWh` : "—", forecast ? (tomorrowWeather ? `${tomorrowWeather} · Forecast.Solar` : "Forecast.Solar") : "Voeg in Home Assistant Forecast.Solar toe")}
    </div>
    <div class="os-tiles">
      ${tile("energy", "Stroom deze maand", Number.isFinite(month.usedKwh) ? `${decimal(month.usedKwh, 0)} kWh` : "—", Number.isFinite(month.returnedKwh) ? `${decimal(month.returnedKwh, 1)} kWh teruggeleverd` : "")}
      ${tile("euro", "Stroomkosten deze maand", euro(month.costEur), "Zonneplan")}
      ${tile("flame", "Gas deze maand", Number.isFinite(gas.usedM3) ? `${decimal(gas.usedM3, 1)} m³` : "—", Number.isFinite(gas.costEur) ? `${euro(gas.costEur)} kosten` : "")}
      ${tile("flame", "Gasprijs vandaag", Number.isFinite(gas.priceEur) ? `${euro(gas.priceEur)}/m³` : "—", "Zonneplan")}
    </div>
    ${monthPanel()}
    <h3 class="os-section-title">Batterijen</h3>
    <div class="os-batteries">${batteries || `<div class="os-empty">Nog geen batterijen gekoppeld.</div>`}</div>`;
}

function stateList(title, iconName, items, format) {
  const rows = items.length
    ? items.map(item => `<div class="os-row ${item.on ? "is-on" : ""}">${icon(iconName)}<span class="os-row-label">${escapeHtml(item.name)}</span><span class="os-row-value">${escapeHtml(format(item))}</span></div>`).join("")
    : `<div class="os-empty">Nog niets gekoppeld.</div>`;
  return `<section class="os-panel"><h3 class="os-section-title">${escapeHtml(title)}</h3>${rows}</section>`;
}

// Robot vacuum (read-only): status, battery, room, last run, problems, tip.
function vacuumPanel(data) {
  const vacuum = data?.mode === "live" ? data.vacuum : null;
  if (!vacuum) return "";
  const last = vacuum.lastClean
    ? `${dayLabel(vacuum.lastClean)} ${timeNl(vacuum.lastClean)}${Number.isFinite(vacuum.areaM2) && vacuum.areaM2 > 0 ? ` · ${decimal(vacuum.areaM2, 0)} m²` : ""}`
    : "—";
  const tip = vacuumTip(data);
  const note = vacuum.problems.length
    ? `<div class="os-notice is-error">${escapeHtml(vacuum.problems.join(" · "))}</div>`
    : tip ? `<div class="os-notice">Goed moment om te stofzuigen: ${escapeHtml(tip)}.</div>` : "";
  return `
    <section class="os-panel os-vacuum">
      <h3 class="os-section-title">${icon("robot")}${escapeHtml(vacuum.name)}</h3>
      <div class="os-tiles">
        ${tile("robot", "Status", vacuum.label, [vacuum.busy && vacuum.room, vacuum.progress !== null && `${Math.round(vacuum.progress)}% klaar`].filter(Boolean).join(" · "))}
        ${tile("battery", "Batterij", Number.isFinite(vacuum.battery) ? `${Math.round(vacuum.battery)}%` : "—")}
        ${tile("home", vacuum.busy ? "Nu in" : "Laatste kamer", vacuum.room || "—")}
        ${tile("check", "Laatst gezogen", last)}
      </div>
      ${note}
    </section>`;
}

function renderSmartHome() {
  const root = $("osViewSmartHome");
  if (!root) return;
  const data = getHomeData();
  root.innerHTML = `
    ${notice(data)}
    ${vacuumPanel(data)}
    <div class="os-columns">
      ${stateList("Verlichting", "bulb", data?.lights || [], item => (item.on ? "Aan" : "Uit"))}
      ${stateList("Temperatuur", "thermometer", data?.climate || [], item => `${decimal(item.value)}${item.unit || "°"}`)}
      ${stateList("Apparaten", "plug", data?.devices || [], item => (item.on ? "Actief" : "Uit"))}
    </div>`;
}

// ---------- Camera tab ----------
// Images only load while the Camera tab is open; leaving it stops them.
let selectedCamera = null;
let cameraTimer = null;
let cameraKey = "";

const cameraOpen = () => document.body.dataset.osView === "camera";
const cameraList = () => (getHomeData()?.mode === "live" ? getHomeData().cameras || [] : []);

let cameraBusy = false;
let cameraBlobUrl = "";
let cameraFails = 0;

// Fetch the selected camera's snapshot and swap it in once loaded, so the
// picture never flashes empty. One request at a time (Ring can be slow).
async function loadCameraImage() {
  if (cameraBusy || !cameraOpen() || live?.status === "live") return;
  const camera = cameraList().find(item => item.id === selectedCamera);
  if (!camera) return;
  cameraBusy = true;
  try {
    const url = URL.createObjectURL(await fetchCameraImage(camera.id));
    const image = $("osCameraImage");
    if (!image || camera.id !== selectedCamera) { URL.revokeObjectURL(url); return; }
    image.src = url;
    if (cameraBlobUrl) URL.revokeObjectURL(cameraBlobUrl);
    cameraBlobUrl = url;
    cameraFails = 0;
    $("osCameraStatus")?.setAttribute("hidden", "");
    const time = $("osCameraTime");
    if (time) time.textContent = timeNl(new Date());
  } catch (error) {
    cameraFails += 1;
    const status = $("osCameraStatus");
    if (status && (cameraFails >= 2 || !cameraBlobUrl)) {
      status.textContent = `Geen beeld van ${camera.name} (${error.message || "fout"}), opnieuw proberen…`;
      status.removeAttribute("hidden");
    }
  } finally {
    cameraBusy = false;
  }
}

function renderCamera() {
  const root = $("osViewCamera");
  if (!root) return;
  if (!cameraOpen()) {
    root.innerHTML = "";
    cameraKey = "";
    return;
  }
  const cameras = cameraList();
  cameraKey = cameras.map(camera => camera.id).join("|");
  if (!cameras.length) {
    root.innerHTML = `<div class="os-notice">Nog geen camera's gevonden. Koppel in Home Assistant de integratie <strong>Ring</strong>; dan verschijnen de camera's hier vanzelf.</div>`;
    return;
  }
  const camera = cameras.find(item => item.id === selectedCamera) || cameras[0];
  selectedCamera = camera.id;
  const ringing = ring && Date.now() < ring.until && ring.camera === camera.id;
  stopLive(false);
  root.innerHTML = `
    <div class="os-glass os-camera-main">
      <img id="osCameraImage" alt="${escapeHtml(camera.name)}">
      <video id="osCameraVideo" muted autoplay playsinline hidden></video>
      ${ringing ? `<div class="os-camera-ring">${icon("bell")}<span><strong>Er wordt aangebeld</strong><small>${escapeHtml(ring.name)} · ${timeNl(ring.at)}</small></span></div>` : ""}
      <div id="osCameraStatus" class="os-camera-status">Beeld van ${escapeHtml(camera.name)} laden…</div>
      <div class="os-camera-caption"><span id="osCameraLiveBadge" class="os-live-badge" hidden>LIVE</span>${icon("camera")}<span>${escapeHtml(camera.name)}</span><small id="osCameraTime">${timeNl(new Date())}</small></div>
    </div>
    <div class="os-camera-list">
      <button type="button" id="osCameraLiveButton" class="os-glass-button os-live-button" data-camera-live>${icon("camera")}<span>Live bekijken</span></button>
      ${cameras.map(item => `<button type="button" class="os-glass-button${item.id === camera.id ? " is-active" : ""}" data-camera="${escapeHtml(item.id)}">${icon("camera")}<span>${escapeHtml(item.name)}</span></button>`).join("")}
    </div>`;
  if (cameraBlobUrl) URL.revokeObjectURL(cameraBlobUrl);
  cameraBlobUrl = "";
  cameraFails = 0;
  loadCameraImage();
}

function refreshCameraImage() {
  loadCameraImage();
}

// ---------- Live view (WebRTC via Home Assistant) ----------
// Starts on the "Live bekijken" button or automatically when the doorbell
// rings. Stops after config.homeOs.liveMinutes (default 3), on another camera,
// or when leaving the tab; snapshots take over again.
let live = null;
let liveTimer = null;

function setLiveUi(state, message = "") {
  const video = $("osCameraVideo");
  const image = $("osCameraImage");
  const badge = $("osCameraLiveBadge");
  const button = $("osCameraLiveButton");
  const status = $("osCameraStatus");
  const on = state === "live";
  if (video) video.hidden = !on;
  if (image) image.hidden = on;
  if (badge) badge.hidden = !on;
  if (button) {
    button.classList.toggle("is-active", Boolean(state));
    button.querySelector("span").textContent = state ? "Stop live" : "Live bekijken";
  }
  if (status) {
    if (state === "connecting") { status.textContent = "Live beeld verbinden…"; status.removeAttribute("hidden"); }
    else if (message) { status.textContent = message; status.removeAttribute("hidden"); }
    else if (on) status.setAttribute("hidden", "");
  }
}

function stopLive(updateUi = true) {
  clearTimeout(liveTimer);
  if (!live) return;
  const session = live;
  live = null;
  session.controller?.stop();
  if (updateUi) {
    setLiveUi(null);
    loadCameraImage();
  }
}

function startLive(cameraId) {
  stopLive(false);
  const video = $("osCameraVideo");
  if (!video || !cameraOpen()) return;
  const session = { camera: cameraId, status: "connecting" };
  live = session;
  setLiveUi("connecting");
  session.controller = startLiveStream(cameraId, video, state => {
    if (live !== session) return;
    if (state instanceof Error) {
      live = null;
      setLiveUi(null, `Live lukt niet (${state.message}), momentopnamen worden getoond`);
      loadCameraImage();
      return;
    }
    if (state === "ended") { stopLive(); return; }
    session.status = state;
    setLiveUi(state);
  });
  const minutes = Number(config.homeOs?.liveMinutes) || 3;
  liveTimer = setTimeout(() => { if (live === session) stopLive(); }, minutes * 60000);
}

// ---------- Doorbell → camera ----------
// A ring opens the Camera tab on that doorbell's camera with a banner and a
// faster refresh. Without interaction the screen goes back to Home after
// 3 minutes (not when someone was already using the Camera tab).
const RING_SHOW_MS = 2 * 60000;
const RING_RETURN_MS = 3 * 60000;
let ring = null;
let ringReturnTimer = null;
let lastInteraction = 0;

function onDoorbell(event) {
  const { name, camera, at } = event.detail || {};
  if (document.body.classList.contains("settings-dialog-open")) return;
  const available = cameraList().map(item => item.id);
  const target = available.includes(camera) ? camera : available[0];
  if (!target) return;
  const wasOpen = cameraOpen();
  ring = { name: name || "Deurbel", camera: target, at: at ? new Date(at) : new Date(), until: Date.now() + RING_SHOW_MS };
  selectedCamera = target;
  const ringStart = Date.now();
  if (wasOpen) renderCamera(); else showView("camera");
  clearInterval(cameraTimer);
  cameraTimer = setInterval(refreshCameraImage, 2000);
  if (config.homeOs?.liveOnDoorbell !== false) startLive(target);
  clearTimeout(ringReturnTimer);
  ringReturnTimer = setTimeout(() => {
    ring = null;
    if (!cameraOpen()) return;
    if (!wasOpen && lastInteraction < ringStart) { stopLive(false); showView("home"); }
    else {
      renderCamera();
      clearInterval(cameraTimer);
      cameraTimer = setInterval(refreshCameraImage, 5000);
    }
  }, RING_RETURN_MS);
}

function bindCamera() {
  const root = $("osViewCamera");
  if (!root) return;
  root.addEventListener("click", event => {
    if (event.target.closest("[data-camera-live]")) {
      if (live) stopLive(); else startLive(selectedCamera);
      return;
    }
    const button = event.target.closest("[data-camera]");
    if (!button) return;
    selectedCamera = button.dataset.camera;
    renderCamera();
    root.querySelector(`[data-camera="${CSS.escape(selectedCamera)}"]`)?.focus();
  });
  window.addEventListener("homehub:view-change", () => {
    if (!cameraOpen()) stopLive(false);
    clearInterval(cameraTimer);
    cameraTimer = null;
    renderCamera();
    if (cameraOpen()) {
      cameraTimer = setInterval(refreshCameraImage, ring && Date.now() < ring.until ? 2000 : 5000);
      root.querySelector(".os-camera-list .is-active")?.focus();
    }
  });
  window.addEventListener("homehub:doorbell", onDoorbell);
  ["pointerdown", "keydown", "wheel", "touchstart"].forEach(type =>
    document.addEventListener(type, () => { lastInteraction = Date.now(); }, { passive: true }));
  window.addEventListener("homehub:home-data-change", () => {
    if (cameraOpen() && cameraList().map(camera => camera.id).join("|") !== cameraKey) renderCamera();
  });
}

const LIST_ICONS = { shopping: "cart", chores: "tasks", maintenance: "wrench" };

function renderHousehold() {
  const root = $("osViewHousehold");
  if (!root) return;
  const household = getHousehold();
  const data = getHomeData();
  const waste = data?.mode === "live" ? (data.waste || []) : [];
  const upcoming = waste.slice(0, 4).map(item => {
    const soon = ["Vandaag", "Morgen"].includes(dayLabel(item.date));
    return `<div class="os-tile${soon ? " is-soon" : ""}">${icon("trash")}<div class="os-tile-label">${escapeHtml(item.name)}</div><div class="os-tile-value">${escapeHtml(dayLabel(item.date))}</div></div>`;
  }).join("");
  root.innerHTML = `
    <section>
      <h3 class="os-section-title">${icon("trash")}Afvalkalender</h3>
      ${upcoming
        ? `<div class="os-tiles">${upcoming}</div>`
        : `<div class="os-notice">Nog geen afvalkalender gekoppeld. Voeg in Home Assistant de koppeling <strong>Afvalwijzer</strong> toe (met je postcode); dan verschijnen de ophaaldagen hier vanzelf.</div>`}
    </section>
    <div class="os-notice">Lijsten worden voorlopig op dit apparaat bewaard. Samen bewerken vanaf je telefoon volgt in een volgende versie.</div>
    <div class="os-columns">
      ${Object.entries(LISTS).map(([key, meta]) => `
        <section class="os-panel">
          <h3 class="os-section-title">${icon(LIST_ICONS[key])}${escapeHtml(meta.label)}</h3>
          <div class="os-list">
            ${household[key].length
              ? household[key].map(entry => `
                <div class="os-list-item">
                  <span>${escapeHtml(entry.text)}</span>
                  <button type="button" class="os-icon-button" data-household-remove="${key}" data-id="${escapeHtml(entry.id)}" aria-label="${escapeHtml(entry.text)} afvinken">${icon("check")}</button>
                </div>`).join("")
              : `<div class="os-empty">${escapeHtml(meta.empty)}</div>`}
          </div>
          <form class="os-add" data-household-add="${key}">
            <input type="text" maxlength="80" placeholder="Toevoegen…" aria-label="${escapeHtml(meta.label)} toevoegen">
            <button type="submit" class="os-icon-button" aria-label="Toevoegen">${icon("plus")}</button>
          </form>
        </section>`).join("")}
    </div>`;
}

function bindHousehold() {
  const root = $("osViewHousehold");
  if (!root) return;
  root.addEventListener("click", event => {
    const button = event.target.closest("[data-household-remove]");
    if (button) removeHouseholdItem(button.dataset.householdRemove, button.dataset.id);
  });
  root.addEventListener("submit", event => {
    const form = event.target.closest("[data-household-add]");
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector("input");
    const list = form.dataset.householdAdd;
    addHouseholdItem(list, input.value);
    // Keep typing in the same list after the re-render.
    root.querySelector(`[data-household-add="${list}"] input`)?.focus();
  });
}

export function initOsViews() {
  renderEnergy();
  renderSmartHome();
  renderHousehold();
  bindHousehold();
  bindCamera();
  // Household only re-renders when the waste dates change, so typing in its
  // input fields is not interrupted by the 30-second Home Assistant refresh.
  let wasteKey = "";
  window.addEventListener("homehub:home-data-change", () => {
    renderEnergy();
    renderSmartHome();
    const data = getHomeData();
    const key = data?.mode === "live" ? JSON.stringify(data.waste || []) : "";
    if (key !== wasteKey) {
      wasteKey = key;
      renderHousehold();
    }
  });
  window.addEventListener("homehub:prices-change", renderEnergy);
  window.addEventListener("homehub:forecast-change", renderEnergy);
  window.addEventListener("homehub:energy-month", renderEnergy);
  window.addEventListener("homehub:household-change", renderHousehold);
  if (!homeAssistantConfigured()) console.info("[HomeOS] Home Assistant not configured — showing demo data.");
}
