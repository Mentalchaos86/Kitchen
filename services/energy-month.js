// Month report: electricity, gas, solar and battery savings per calendar month.
// - Zonneplan "… this month" counters reset every month: a month's total is the
//   counter's last value in that month (HA long-term statistics, "state").
// - The Envoy lifetime counter only goes up: a month = its growth ("change").
// - The Anker savings counter has no statistics in HA, so this device keeps its
//   own snapshot per month (first and last value seen) in localStorage.
// Statistics come over the HA websocket (recorder/statistics_during_period),
// refreshed every 3 hours. Read-only.
import { getHomeData } from "./homeassistant.js";
import { haWsCall } from "./ha-ws.js";

const REFRESH_MS = 3 * 3600000;
const SAVINGS_KEY = "homehub.os.savingsMonths";
const MONTHLY = ["usedKwh", "returnedKwh", "costEur", "gasM3", "gasEur"];
const LIFETIME = ["solarKwh"];

let stats = null;          // { "2026-11": { usedKwh, …, solarKwh, solarPartial } }
let loadedAt = 0;
let loadedKey = "";
let busy = false;

export function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function monthStart(offset = 0) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + offset, 1);
}

export function monthName(key) {
  const [year, month] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("nl-NL", { month: "long" }).format(new Date(year, month - 1, 1));
}

// ---------- Battery savings snapshots (this device) ----------

function readSavings() {
  try { return JSON.parse(localStorage.getItem(SAVINGS_KEY) || "{}") || {}; } catch { return {}; }
}

function noteSavings(value) {
  if (!Number.isFinite(value)) return;
  const all = readSavings();
  const key = monthKey(new Date());
  const entry = all[key] || { first: value, firstAt: Date.now() };
  // A counter reset (new Anker system) starts the month over.
  if (value < entry.first) Object.assign(entry, { first: value, firstAt: Date.now() });
  entry.last = value;
  all[key] = entry;
  // Keep 14 months.
  Object.keys(all).sort().slice(0, -14).forEach(old => delete all[old]);
  try { localStorage.setItem(SAVINGS_KEY, JSON.stringify(all)); } catch {}
}

function savingsFor(key) {
  const entry = readSavings()[key];
  if (!entry || !Number.isFinite(entry.last)) return { savingsEur: null, savingsPartial: false };
  const [year, month] = key.split("-").map(Number);
  const partial = entry.firstAt - new Date(year, month - 1, 1).getTime() > 12 * 3600000;
  return { savingsEur: Math.max(0, entry.last - entry.first), savingsPartial: partial };
}

// ---------- Statistics ----------

async function load(counters) {
  const ids = Object.fromEntries([...MONTHLY, ...LIFETIME].filter(name => counters[name]).map(name => [name, counters[name].id]));
  if (!Object.keys(ids).length) return;
  const key = `${Object.values(ids).join(",")}@${monthKey(new Date())}`;
  if (busy || (key === loadedKey && Date.now() - loadedAt < REFRESH_MS && stats)) return;
  busy = true;
  try {
    const result = await haWsCall({
      type: "recorder/statistics_during_period",
      start_time: monthStart(-13).toISOString(),
      period: "month",
      statistic_ids: Object.values(ids),
      types: ["change", "state"],
      units: { energy: "kWh" }
    });
    const months = {};
    Object.entries(ids).forEach(([name, id]) => {
      const rows = (result?.[id] || []).map(row => ({ ...row, key: monthKey(new Date(row.start)) }));
      rows.forEach((row, index) => {
        const month = months[row.key] || (months[row.key] = {});
        if (LIFETIME.includes(name)) {
          month[name] = Number.isFinite(row.change) ? row.change : null;
          month[`${name}End`] = row.state;
          // The first month with statistics started part-way through.
          if (index === 0) month[`${name.replace("Kwh", "")}Partial`] = true;
        } else {
          month[name] = Number.isFinite(row.state) ? row.state : null;
        }
      });
    });
    stats = months;
    loadedAt = Date.now();
    loadedKey = key;
    window.dispatchEvent(new CustomEvent("homehub:energy-month"));
  } catch (error) {
    console.warn("[EnergyMonth]", error);
    loadedAt = Date.now() - REFRESH_MS + 10 * 60000; // retry in 10 minutes
  } finally {
    busy = false;
  }
}

const total = row => (Number.isFinite(row.costEur) || Number.isFinite(row.gasEur)) ? (row.costEur || 0) + (row.gasEur || 0) : null;

function pastRow(key) {
  const row = stats?.[key];
  if (!row) return null;
  return { key, name: monthName(key), ...row, ...savingsFor(key), totalEur: total(row) };
}

// { current, previous, before, lastYear } — rows with usedKwh, returnedKwh, costEur,
// gasM3, gasEur, solarKwh, savingsEur, totalEur (+ *Partial flags). current
// also has progress (0–1 of the month) and projectedEur / projectedKwh.
export function getEnergyMonths() {
  const data = getHomeData();
  if (data?.mode !== "live") return null;
  const energy = data.energy || {};
  const key = monthKey(new Date());
  const previousKey = monthKey(monthStart(-1));
  const lastYearKey = monthKey(monthStart(-12));
  const live = {
    usedKwh: energy.month?.usedKwh,
    returnedKwh: energy.month?.returnedKwh,
    costEur: energy.month?.costEur,
    gasM3: energy.gas?.usedM3,
    gasEur: energy.gas?.costEur
  };
  const previous = pastRow(previousKey);
  // Solar this month: lifetime now − lifetime at the end of last month.
  const lifetime = energy.counters?.solarKwh?.value;
  const solarKwh = Number.isFinite(lifetime) && Number.isFinite(previous?.solarKwhEnd)
    ? Math.max(0, lifetime - previous.solarKwhEnd)
    : stats?.[key]?.solarKwh ?? null;
  const start = monthStart(0).getTime();
  const progress = Math.min(1, Math.max(0.02, (Date.now() - start) / (monthStart(1).getTime() - start)));
  const current = { key, name: monthName(key), ...live, solarKwh, ...savingsFor(key), progress };
  current.totalEur = total(current);
  current.projectedEur = Number.isFinite(current.totalEur) ? current.totalEur / progress : null;
  current.projectedKwh = Number.isFinite(current.usedKwh) ? current.usedKwh / progress : null;
  // before = the month before last (to compare last month with).
  return { current, previous, before: pastRow(monthKey(monthStart(-2))), lastYear: pastRow(lastYearKey) };
}

export function startEnergyMonth() {
  const update = () => {
    const data = getHomeData();
    if (data?.mode !== "live") return;
    noteSavings(data.energy?.counters?.savingsEur?.value);
    if (data.energy?.counters) load(data.energy.counters);
  };
  window.addEventListener("homehub:home-data-change", update);
  update();
}
