// Home OS — "slimme" inzichten: batterij-verwachting, ochtendbriefing (hero
// 's ochtends), dagoverzicht (hero 's avonds), lampen-check, wasmachine-moment,
// agenda-tips, maandoverzicht en "niemand thuis" / "welkom thuis".
import { config } from "../core/config.js";
import { escapeHtml } from "../core/dom.js";
import { cheapestUpcoming, getPriceCurve, priceAlarm } from "../services/energy-prices.js";
import { forecastAt, getForecast, sunsetOn, weatherLabel } from "../services/forecast.js";
import { getEnergyMonths } from "../services/energy-month.js";
import { getRain } from "../services/rain.js";
import { icon } from "./os-icons.js";
import { count, dayLabel, decimal, euro, euroPerKwh, kw, timeNl } from "./os-format.js";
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
// The first days of a month (config.homeOs.monthReportDays, default 3) show
// last month's report instead of the price chart.
export function heroMode() {
  const now = new Date();
  const hour = now.getHours();
  const [from, to] = os().briefingHours || [6, 10];
  if (hour >= from && hour < to) return "briefing";
  if (hour >= (os().summaryFromHour ?? os().nightStartHour ?? 20)) return "summary";
  if (now.getDate() <= (os().monthReportDays ?? 3)) return "month";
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
  const hint = eventHints(first)[0];
  const more = hint ? ` · ${hint.text}` : list.length > 1 ? ` · nog ${list.length - 1}` : "";
  return line("calendar", offset ? "Eerste afspraak morgen" : "Eerste afspraak", first.title || "Afspraak", `${time}${more}`, hint ? hint.tone : "");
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
      : applianceLine(data) || (cheapest ? line("energy", "Goedkoopste stroom", `${cheapest.from}–${cheapest.to}`, cheapest.day === "morgen" ? "morgen" : "ideaal voor wasmachine of vaatwasser", "good") : ""),
    alarm?.next ? line("energy", "Negatieve prijs", `${timeNl(alarm.next.from)}–${timeNl(alarm.next.to)}`, `${dayLabel(alarm.next.from)} · je krijgt geld voor verbruik`, "good") : "",
    Number.isFinite(solarLeft) ? line("sun", "Zon vandaag", `± ${decimal(solarLeft, 1)} kWh`, "verwacht (Forecast.Solar)") : "",
    battery ? line("battery", "Batterijen", `${battery.percent}%`, battery.text, battery.type === "empty" ? "warn" : "") : "",
    data?.vacuum?.problems?.length ? line("robot", data.vacuum.name.split(/\s+/)[0], data.vacuum.problems[0], data.vacuum.problems.slice(1).join(" · ") || "even nakijken", "warn")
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

// ---------- Washing machine / dishwasher moment ----------
// The best time to start a ~2 hour program, from now until 18 hours ahead,
// only starting between config.homeOs.applianceHours (default [7, 22]):
// 1. solar surplus right now (≥ 700 W going back to the grid, or the
//    batteries charging hard from the sun) → now;
// 2. otherwise the cheapest 2-hour block in the price curve.
// Returns { type: "now" | "later", at, reason, pct, saving, tone } or null.
export function applianceMoment(data) {
  const energy = data?.energy || {};
  const [fromHour, toHour] = os().applianceHours || [7, 22];
  const now = new Date();
  const allowed = date => date.getHours() >= fromHour && date.getHours() < toHour;
  const canNow = allowed(now);

  const exportW = Number.isFinite(energy.powerW) && energy.powerW < 0 ? -energy.powerW : 0;
  const charging = (energy.batteries || []).map(battery => battery.powerW).filter(Number.isFinite).filter(watts => watts < 0).reduce((sum, watts) => sum - watts, 0);
  const sunny = Number.isFinite(energy.solarW) && energy.solarW >= 1000;
  const surplus = exportW >= 700 ? exportW : sunny && charging >= 700 ? Math.min(charging, energy.solarW) : 0;
  if (canNow && surplus) return { type: "now", at: now, reason: `${kw(surplus)} zon over`, tone: "good" };

  const curve = getPriceCurve(energy.priceEur);
  if (!curve?.current) return null;
  const limit = now.getTime() + 18 * 3600000;
  const ahead = curve.hours.filter(hour => !hour.past && hour.start.getTime() < limit);
  const blocks = [];
  for (let index = 0; index + 1 < ahead.length; index += 1) {
    const [first, second] = [ahead[index], ahead[index + 1]];
    if (second.start - first.start !== 3600000) continue;
    const start = first.now ? now : first.start;
    if (!allowed(start)) continue;
    blocks.push({ at: start, now: first.now, price: (first.price + second.price) / 2 });
  }
  if (!blocks.length) return null;
  const best = blocks.reduce((low, block) => (block.price < low.price ? block : low));
  const current = blocks.find(block => block.now);
  const level = curve.current.level;
  if (current && (best === current || current.price - best.price < 0.03)) {
    const reason = current.price < 0 ? "negatieve stroomprijs" : level === "low" ? "stroom is nu goedkoop" : "later wordt het niet goedkoper";
    return { type: "now", at: now, reason, price: current.price, tone: level === "low" || current.price < 0 ? "good" : "" };
  }
  const reference = current?.price ?? curve.current.price;
  const saving = reference - best.price;
  const pct = reference > 0 ? Math.round(saving / reference * 100) : 0;
  return { type: "later", at: best.at, price: best.price, saving, pct, reason: pct > 0 ? `${pct}% goedkoper dan nu` : "goedkoopste moment", tone: "info" };
}

function applianceLine(data) {
  const moment = applianceMoment(data);
  if (!moment) return "";
  return moment.type === "now"
    ? line("washer", "Was / vaat", "Nu aanzetten", moment.reason, moment.tone || "good")
    : line("washer", "Was / vaat", `vanaf ${when(moment.at)}`, `${moment.reason} · ${euroPerKwh(moment.price)}`, "info");
}

// ---------- Agenda hints ----------
// Short tips for a timed appointment in the next 36 hours: rain at the start
// (Buienradar for the next 2 hours, Open-Meteo after that), frost in the
// morning (scrape the windows), strong wind, and darkness on the way back for
// appointments with a location. Returns [{ icon, text, tone }], at most 2.
export function eventHints(event) {
  if (!event || event.allDay) return [];
  const start = new Date(event.start);
  const end = new Date(event.end || event.start);
  const ahead = start.getTime() - Date.now();
  if (ahead < -5 * 60000 || ahead > 36 * 3600000) return [];
  const hints = [];
  const hour = forecastAt(start);
  const away = Boolean(String(event.location || "").trim());

  const rain = getRain();
  if (ahead <= 2 * 3600000 && rain && rain.state !== "dry") {
    const wet = rain.state === "raining" ? !rain.until || rain.until > start : rain.from <= new Date(start.getTime() + 15 * 60000);
    if (wet) hints.push({ icon: "rain", text: "regen bij vertrek, paraplu mee", tone: "info" });
  } else if (hour && hour.rain >= 55 && hour.mm >= 0.2) {
    hints.push({ icon: "rain", text: `${hour.rain}% kans op regen`, tone: "info" });
  }
  if (hour && hour.temperature <= 0 && start.getHours() < 11) {
    hints.push({ icon: "thermometer", text: `vriest (${Math.round(hour.temperature)}°): ruiten krabben`, tone: "warn" });
  } else if (hour && hour.wind >= 50) {
    hints.push({ icon: "rain", text: `harde wind (${Math.round(hour.wind)} km/u)`, tone: "warn" });
  }
  const sunset = sunsetOn(start);
  if (away && sunset && start < sunset && end > new Date(sunset.getTime() + 20 * 60000)) {
    hints.push({ icon: "sun", text: `donker op de terugweg (zon onder ${timeNl(sunset)})`, tone: "" });
  }
  return hints.slice(0, 2);
}

// ---------- Month report ----------
function change(now, before) {
  if (!Number.isFinite(now) || !Number.isFinite(before) || before <= 0) return "";
  const pct = Math.round((now - before) / before * 100);
  return pct === 0 ? "gelijk" : `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}

function versus(now, before, label) {
  const text = change(now, before);
  return text ? `${text} t.o.v. ${label}` : "";
}

// Home hero in the first days of a month: last month in short.
export function monthHtml() {
  const report = getEnergyMonths();
  const month = report?.previous;
  if (!month) return "";
  const before = report.before;
  const label = before ? before.name : "";
  const lines = [
    line("energy", "Stroom", Number.isFinite(month.usedKwh) ? `${decimal(month.usedKwh, 0)} kWh` : "—", [euro(month.costEur), versus(month.usedKwh, before?.usedKwh, label)].filter(text => text && text !== "—").join(" · ")),
    Number.isFinite(month.gasM3) ? line("flame", "Gas", `${decimal(month.gasM3, 0)} m³`, [euro(month.gasEur), versus(month.gasM3, before?.gasM3, label)].filter(Boolean).join(" · ")) : "",
    Number.isFinite(month.solarKwh) ? line("sun", "Zon opgewekt", `${decimal(month.solarKwh, 0)} kWh`, month.solarPartial ? "deels gemeten (Enphase sinds deze maand)" : versus(month.solarKwh, before?.solarKwh, label) || "Enphase", "good") : "",
    Number.isFinite(month.returnedKwh) ? line("energy", "Teruggeleverd", `${decimal(month.returnedKwh, 1)} kWh`, "Zonneplan") : "",
    Number.isFinite(month.savingsEur) ? line("battery", "Batterijen bespaard", euro(month.savingsEur), month.savingsPartial ? "gemeten vanaf de eerste dag dat dit scherm draaide" : "Anker", "good") : "",
    Number.isFinite(month.totalEur) ? line("euro", "Energiekosten totaal", euro(month.totalEur), versus(month.totalEur, before?.totalEur, label) || "stroom + gas", "") : "",
    report.lastYear && Number.isFinite(report.lastYear.totalEur) ? line("chart", `${report.lastYear.name} vorig jaar`, euro(report.lastYear.totalEur), versus(month.totalEur, report.lastYear.totalEur, "vorig jaar")) : "",
    Number.isFinite(report.current?.projectedEur) ? line("chart", `Prognose ${report.current.name}`, euro(report.current.projectedEur, 0), `${euro(report.current.totalEur)} tot nu toe`, "info") : ""
  ].filter(Boolean);
  const title = month.name.charAt(0).toUpperCase() + month.name.slice(1);
  return `
    <section class="os-brief">
      <div class="os-card-head"><h2>${escapeHtml(title)} in het kort</h2><span class="os-brief-tag">Maandoverzicht</span></div>
      <div class="os-brief-lines">${lines.slice(0, 8).join("")}</div>
    </section>`;
}

// ---------- Presence: nobody home / welcome home ----------
function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} uur${minutes % 60 >= 10 ? ` ${minutes % 60} min` : ""}`;
  return count(Math.floor(hours / 24), "dag", "dagen");
}

function ringsLine(rings) {
  if (!rings?.length) return line("bell", "Deurbel", "Niemand aangebeld", "", "muted");
  const last = rings[rings.length - 1];
  return line("bell", "Deurbel", `${rings.length}× aangebeld`, `laatst ${when(new Date(last.at))} · ${last.name}`, "warn");
}

function lightsLine(data) {
  const on = (data?.lights || []).filter(light => light.on).length;
  if (!on) return line("bulb", "Verlichting", "Alles uit", "", "good");
  const rooms = (data.rooms || []).filter(room => room.lightsOn > 0).map(room => room.name);
  return line("bulb", "Verlichting", count(on, "lamp aan", "lampen aan"), rooms.slice(0, 3).join(" · ") || "check de verlichting", "warn");
}

function vacuumLine(data) {
  const vacuum = data?.vacuum;
  if (!vacuum) return "";
  if (vacuum.problems?.length) return line("robot", vacuum.name.split(/\s+/)[0], vacuum.problems[0], "even nakijken", "warn");
  if (vacuum.busy) return line("robot", vacuum.name.split(/\s+/)[0], vacuum.label, vacuum.room || "bezig", "info");
  const tip = vacuumTip(data);
  return tip ? line("robot", "Stofzuigen", "Goed moment, niemand thuis", tip, "good") : "";
}

export function awayHtml(data, presence, events) {
  const energy = data?.energy || {};
  const battery = batteryForecast(energy);
  const lines = [
    lightsLine(data),
    ringsLine(presence.rings),
    vacuumLine(data),
    Number.isFinite(energy.solarW) && energy.solarW > 20 ? line("sun", "Zon nu", kw(energy.solarW), Number.isFinite(energy.today?.solarKwh) ? `${decimal(energy.today.solarKwh, 1)} kWh vandaag` : "") : "",
    battery ? line("battery", "Batterijen", `${battery.percent}%`, battery.text) : "",
    eventLine(events, 0)
  ].filter(Boolean);
  return `
    <section class="os-brief">
      <div class="os-card-head"><h2>Niemand thuis</h2><span class="os-brief-tag">Sinds ${escapeHtml(when(presence.since))}</span></div>
      <div class="os-brief-lines">${lines.slice(0, 8).join("")}</div>
    </section>`;
}

export function welcomeHtml(data, presence, events) {
  const energy = data?.energy || {};
  const battery = batteryForecast(energy);
  const who = presence.who?.length === 1 ? `, ${presence.who[0]}` : "";
  const lines = [
    ringsLine(presence.rings),
    Number.isFinite(presence.solarKwh) && presence.solarKwh >= 0.05 ? line("sun", "Zon terwijl je weg was", `${decimal(presence.solarKwh, 1)} kWh`, "Enphase", "good") : "",
    battery ? line("battery", "Batterijen", `${battery.percent}%`, battery.text) : "",
    applianceLine(data),
    eventLine(events, 0),
    wasteLine(data, ["vandaag", "morgen"]),
    lightsLine(data)
  ].filter(Boolean);
  return `
    <section class="os-brief">
      <div class="os-card-head"><h2>Welkom thuis${escapeHtml(who)}</h2><span class="os-brief-tag">${escapeHtml(duration(presence.awayMs))} weg</span></div>
      <div class="os-brief-lines">${lines.slice(0, 8).join("")}</div>
    </section>`;
}
