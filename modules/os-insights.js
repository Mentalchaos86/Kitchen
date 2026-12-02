// Home OS — "slimme" inzichten: batterij-verwachting, ochtendbriefing (hero
// 's ochtends), dagoverzicht (hero 's avonds) en de lampen-check.
import { config } from "../core/config.js";
import { escapeHtml } from "../core/dom.js";
import { cheapestUpcoming, getPriceCurve, priceAlarm } from "../services/energy-prices.js";
import { getForecast, weatherLabel } from "../services/forecast.js";
import { getRain } from "../services/rain.js";
import { icon } from "./os-icons.js";
import { count, dayLabel, decimal, euro, euroPerKwh, timeNl } from "./os-format.js";
import { nextWaste, rainText, vacuumTip } from "./os-home.js";

const os = () => config.homeOs || {};
const energyConfig = () => config.homeAssistant?.energy || {};

function startOfDay(offset = 0) {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date;
}

// "14:30" today, "morgen 02:10", or a weekday further away.
function when(date) {
  const label = dayLabel(date);
  return label === "Vandaag" ? timeNl(date) : `${label.toLowerCase()} ${timeNl(date)}`;
}

// ---------- Battery forecast ----------
// All Solarbanks together: stored energy, capacity and net power
// (dashboard convention: power − = laden, + = levert). Charging → when full;
// delivering → until when there is enough (down to the reserve, default 10%).
export function batteryForecast(energy) {
  const list = (energy?.batteries || []).filter(battery => Number.isFinite(battery.level));
  if (!list.length) return null;
  const capacity = list.reduce((sum, battery) => sum + (battery.capacityWh || energyConfig().batteryCapacityWh || 2688), 0);
  const stored = list.reduce((sum, battery) => sum + (Number.isFinite(battery.energyWh)
    ? battery.energyWh
    : battery.level / 100 * (battery.capacityWh || energyConfig().batteryCapacityWh || 2688)), 0);
  const powers = list.map(battery => battery.powerW).filter(Number.isFinite);
  const power = powers.reduce((sum, watts) => sum + watts, 0);
  const reserve = capacity * (energyConfig().batteryReservePercent ?? 10) / 100;
  const percent = Math.round(stored / capacity * 100);
  const base = { storedKwh: stored / 1000, capacityKwh: capacity / 1000, percent };

  if (power <= -50) {
    if (stored >= capacity * 0.98) return { ...base, type: "full", text: "vol" };
    const at = new Date(Date.now() + (capacity - stored) / -power * 3600000);
    return { ...base, type: "charging", at, text: `vol rond ${when(at)}` };
  }
  if (power >= 50) {
    if (stored <= reserve) return { ...base, type: "empty", text: "bijna leeg" };
    const hours = (stored - reserve) / power;
    const at = new Date(Date.now() + hours * 3600000);
    return { ...base, type: "delivering", at, text: hours > 24 ? "ruim genoeg voor vandaag" : `genoeg tot ± ${when(at)}` };
  }
  if (stored <= reserve * 1.05) return { ...base, type: "empty", text: "leeg, wacht op zon of goedkope stroom" };
  return { ...base, type: "idle", text: `${decimal(stored / 1000, 1)} kWh beschikbaar` };
}

// ---------- Lights check ----------
// Evening (from config.homeOs.lightsCheckHour, default 22): which rooms still
// have lights on. Returns { count, text } or null.
export function lightsCheck(data, force = false) {
  const hour = new Date().getHours();
  const from = os().lightsCheckHour ?? 22;
  if (!force && hour < from && hour >= 5) return null;
  const on = (data?.lights || []).filter(light => light.on).length;
  if (!on) return null;
  const rooms = (data?.rooms || [])
    .filter(room => room.lightsOn > 0)
    .sort((a, b) => b.lightsOn - a.lightsOn)
    .map(room => `${room.name} ${room.lightsOn}`);
  return { count: on, title: count(on, "lamp nog aan", "lampen nog aan"), text: rooms.slice(0, 4).join(" · ") || "check de verlichting" };
}

// ---------- Hero mode ----------
// Morning (default 6–10): briefing. Evening (from nightStartHour, default 20):
// day summary. Otherwise the hourly price chart.
export function heroMode() {
  const hour = new Date().getHours();
  const [from, to] = os().briefingHours || [6, 10];
  if (hour >= from && hour < to) return "briefing";
  if (hour >= (os().summaryFromHour ?? os().nightStartHour ?? 20)) return "summary";
  return "chart";
}

function line(iconName, label, value, sub = "", tone = "") {
  return `
    <div class="os-brief-line${tone ? ` is-${tone}` : ""}">
      <span class="os-brief-icon">${icon(iconName)}</span>
      <span class="os-brief-label">${escapeHtml(label)}</span>
      <span class="os-brief-value"><strong>${escapeHtml(value)}</strong>${sub ? `<small>${escapeHtml(sub)}</small>` : ""}</span>
    </div>`;
}

function eventsOn(events, offset) {
  const from = startOfDay(offset);
  const to = startOfDay(offset + 1);
  const now = new Date();
  return (events || [])
    .filter(event => new Date(event.start) < to && new Date(event.end || event.start) > (offset === 0 ? now : from))
    .sort((a, b) => (a.allDay === b.allDay ? new Date(a.start) - new Date(b.start) : a.allDay ? -1 : 1));
}

function eventLine(events, offset) {
  const list = eventsOn(events, offset);
  const first = list.find(event => !event.allDay) || list[0];
  if (!first) return line("calendar", offset ? "Afspraken morgen" : "Afspraken", "Geen afspraken", "", "muted");
  const time = first.allDay ? "hele dag" : timeNl(new Date(first.start));
  const more = list.length > 1 ? ` · nog ${list.length - 1}` : "";
  return line("calendar", offset ? "Eerste afspraak morgen" : "Eerste afspraak", first.title || "Afspraak", `${time}${more}`);
}

function wasteLine(data, offsets) {
  const waste = nextWaste(data?.waste);
  if (!waste) return "";
  const label = waste.label.toLowerCase();
  if (!offsets.includes(label)) return "";
  return line("trash", "Afval", waste.names, `${waste.label} aan de straat`, "warn");
}

// The most expensive hour of a day (0 = today, 1 = tomorrow). `peak` is true
// when it clearly stands out (same rule as the price alarm: ≥ 25% and
// ≥ € 0,06 above the median of that day's remaining hours).
function priciest(curve, offset) {
  const from = startOfDay(offset).getTime();
  const to = startOfDay(offset + 1).getTime();
  const hours = (curve?.hours || []).filter(hour => hour.start.getTime() >= from && hour.start.getTime() < to && (offset || !hour.past));
  if (!hours.length) return null;
  const top = hours.reduce((best, hour) => (hour.price > best.price ? hour : best));
  const sorted = hours.map(hour => hour.price).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return { ...top, peak: hours.length >= 3 && top.price >= median * 1.25 && top.price - median >= 0.06 };
}

// ---------- Morning briefing ----------
export function briefingHtml(data, events) {
  const energy = data?.energy || {};
  const forecast = getForecast();
  const today = forecast?.days?.[0];
  const rain = rainText(getRain());
  const curve = getPriceCurve(energy.priceEur);
  const cheapest = energy.cheapest || cheapestUpcoming(energy.priceEur);
  const alarm = priceAlarm(curve);
  const peak = priciest(curve, 0);
  const battery = batteryForecast(energy);
  const solarLeft = energy.solarForecast?.todayRemainingKwh;
  const tip = vacuumTip(data);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Goedemorgen" : hour < 18 ? "Goedemiddag" : "Goedenavond";
  const name = config.profile?.name ? `, ${config.profile.name}` : "";

  const lines = [
    today ? line("sun", "Weer", `${weatherLabel(forecast.code)[1]} ${Math.round(forecast.temperature)}° · max ${Math.round(today.max)}°`, rain?.wet ? rain.text : `${weatherLabel(today.code)[0]}${Number.isFinite(today.rain) ? ` · ${today.rain}% kans op regen` : ""}`, rain?.wet ? "info" : "") : "",
    eventLine(events, 0),
    wasteLine(data, ["vandaag"]),
    peak?.peak
      ? line("energy", "Dure piek vandaag", `rond ${timeNl(peak.start)}`, `${euroPerKwh(peak.price)} · goedkoopst ${cheapest ? `${cheapest.from}–${cheapest.to}` : "—"}`, "bad")
      : cheapest ? line("energy", "Goedkoopste stroom", `${cheapest.from}–${cheapest.to}`, cheapest.day === "morgen" ? "morgen" : "ideaal voor wasmachine of vaatwasser", "good") : "",
    alarm?.next ? line("energy", "Negatieve prijs", `${timeNl(alarm.next.from)}–${timeNl(alarm.next.to)}`, `${dayLabel(alarm.next.from)} · je krijgt geld voor verbruik`, "good") : "",
    Number.isFinite(solarLeft) ? line("sun", "Zon vandaag", `± ${decimal(solarLeft, 1)} kWh`, "verwacht (Forecast.Solar)") : "",
    battery ? line("battery", "Batterijen", `${battery.percent}%`, battery.text, battery.type === "empty" ? "warn" : "") : "",
    data?.vacuum?.problems?.length ? line("robot", data.vacuum.name.split(/s+/)[0], data.vacuum.problems[0], data.vacuum.problems.slice(1).join(" · ") || "even nakijken", "warn")
      : tip ? line("robot", "Stofzuigen", "Goed moment", tip, "good") : ""
  ].filter(Boolean);

  return `
    <section class="os-brief">
      <div class="os-card-head"><h2>${escapeHtml(greeting + name)}</h2><span class="os-brief-tag">Ochtendbriefing</span></div>
      <div class="os-brief-lines">${lines.slice(0, 7).join("")}</div>
    </section>`;
}

// ---------- Evening summary ----------
export function summaryHtml(data, events) {
  const energy = data?.energy || {};
  const day = energy.today || {};
  const forecast = getForecast();
  const tomorrow = forecast?.days?.[1];
  const curve = getPriceCurve(energy.priceEur);
  const peak = priciest(curve, 1);
  const alarm = priceAlarm(curve);
  const cheapestTomorrow = (() => {
    const upcoming = cheapestUpcoming(energy.priceEur);
    return upcoming?.day === "morgen" ? upcoming : null;
  })();
  const battery = batteryForecast(energy);
  const lights = lightsCheck(data, true);
  const solarTomorrow = energy.solarForecast?.tomorrowKwh;

  const usage = Number.isFinite(day.usedKwh)
    ? line("energy", "Stroom vandaag", `${decimal(day.usedKwh, 1)} kWh`, [Number.isFinite(day.costEur) && euro(day.costEur), Number.isFinite(day.returnedKwh) && day.returnedKwh > 0.05 && `${decimal(day.returnedKwh, 1)} kWh terug`, "Zonneplan"].filter(Boolean).join(" · "))
    : "";
  const lines = [
    line("sun", "Zon vandaag", Number.isFinite(day.solarKwh) ? `${decimal(day.solarKwh, 1)} kWh` : "—", "Enphase"),
    usage,
    Number.isFinite(day.savingsEur) ? line("battery", "Batterijen bespaard", euro(day.savingsEur), battery ? `nu ${battery.percent}% · ${battery.text}` : "vandaag", "good")
      : battery ? line("battery", "Batterijen", `${battery.percent}%`, battery.text) : "",
    tomorrow ? line("sun", "Morgen", `${weatherLabel(tomorrow.code)[1]} ${Math.round(tomorrow.max)}° · ${weatherLabel(tomorrow.code)[0]}`, Number.isFinite(solarTomorrow) ? `± ${decimal(solarTomorrow, 1)} kWh zon verwacht` : `${Number.isFinite(tomorrow.rain) ? tomorrow.rain + "% kans op regen" : ""}`) : "",
    alarm?.next && dayLabel(alarm.next.from) === "Morgen"
      ? line("energy", "Negatieve prijs morgen", `${timeNl(alarm.next.from)}–${timeNl(alarm.next.to)}`, "je krijgt geld voor verbruik", "good")
      : cheapestTomorrow || peak ? line("energy", "Stroom morgen", cheapestTomorrow ? `goedkoopst ${cheapestTomorrow.from}–${cheapestTomorrow.to}` : "—", peak ? `${peak.peak ? "dure piek" : "duurste uur"} ${timeNl(peak.start)} (${euroPerKwh(peak.price)})` : "", peak?.peak ? "bad" : "") : "",
    eventLine(events, 1),
    wasteLine(data, ["morgen"]),
    lights ? line("bulb", "Verlichting", lights.title, lights.text, new Date().getHours() >= (os().lightsCheckHour ?? 22) ? "warn" : "") : ""
  ].filter(Boolean);

  return `
    <section class="os-brief">
      <div class="os-card-head"><h2>Je dag in het kort</h2><span class="os-brief-tag">Dagoverzicht</span></div>
      <div class="os-brief-lines">${lines.slice(0, 8).join("")}</div>
    </section>`;
}
