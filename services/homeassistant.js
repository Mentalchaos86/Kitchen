// Home Assistant data layer for Home OS.
// - Without a URL + token (entered on the device) it returns clearly marked demo data.
// - With a connection it reads /api/states once per refresh and maps the entity IDs
//   from config.homeAssistant. Read-only: nothing is switched from the dashboard yet.

import { config } from "../core/config.js";
import { getDeviceSecret } from "../core/secrets.js";

const ha = () => config.homeAssistant || {};

let latest = null;
let timer = null;

export function getHomeData() {
  return latest;
}

export function homeAssistantConfigured() {
  return Boolean(getDeviceSecret("haUrl") && getDeviceSecret("haToken"));
}

function number(value) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function demoData() {
  // Gentle variation so the demo looks alive, always labelled as demo in the UI.
  const minute = new Date().getMinutes();
  const wave = Math.sin(minute / 9);
  return {
    mode: "demo",
    updatedAt: new Date().toISOString(),
    energy: {
      powerW: Math.round(620 + wave * 240),
      priceEur: 0.21 + wave * 0.04,
      solarW: Math.max(0, Math.round(900 + wave * 500)),
      nextHourPriceEur: 0.24 + wave * 0.03,
      tariffGroup: "Normaal",
      sustainability: 69,
      cheapest: { day: "vandaag", from: "13:00", to: "15:00" },
      month: { usedKwh: 204.4, returnedKwh: 3.6, costEur: 81.05 },
      gas: { priceEur: 1.89, usedM3: 48.5, costEur: 90.7 },
      batteries: [
        { name: "Solarbank 1", level: 78, powerW: -350 },
        { name: "Solarbank 2", level: 74, powerW: -330 }
      ]
    },
    lights: [
      { id: "demo.keuken", name: "Keuken", on: true },
      { id: "demo.woonkamer", name: "Woonkamer", on: true },
      { id: "demo.slaapkamer", name: "Slaapkamer", on: false }
    ],
    climate: [
      { id: "demo.woonkamer_temp", name: "Woonkamer", value: 20.5, unit: "°C" },
      { id: "demo.slaapkamer_temp", name: "Slaapkamer", value: 18.2, unit: "°C" }
    ],
    devices: [
      { id: "demo.vaatwasser", name: "Vaatwasser", on: false },
      { id: "demo.wasmachine", name: "Wasmachine", on: true }
    ],
    rooms: [
      { name: "Woonkamer", lightsOn: 2, lights: 3, temperature: 20.5 },
      { name: "Keuken", lightsOn: 1, lights: 2, temperature: 19.8 },
      { name: "Slaapkamer", lightsOn: 0, lights: 2, temperature: 18.2 }
    ],
    cameras: [],
    waste: []
  };
}

function friendly(entity, fallback) {
  return entity?.attributes?.friendly_name || fallback;
}

// Zonneplan (built-in integration) is recognised by its sensor names, so no
// entity IDs have to be typed into config.js. An explicit ID in config wins.
const ZONNEPLAN = {
  price: /current electricity price/i,
  nextHourPrice: /next hour electricity price/i,
  tariffGroup: /current electricity tariff/i,
  sustainability: /current sustainability/i,
  usedMonth: /electricity used this month/i,
  returnedMonth: /electricity returned this month/i,
  costMonth: /electricity cost this month/i,
  gasPrice: /gas price/i,
  gasUsedMonth: /gas used this month/i,
  gasCostMonth: /gas cost this month/i
};

// Waste collection (e.g. the Afvalwijzer integration): sensors whose state is
// the next pickup date. Summary sensors ("today", "tomorrow") are skipped.
const WASTE_NAMES = { gft: "GFT", pmd: "PMD", papier: "Papier", restafval: "Restafval", textiel: "Textiel", kerstbomen: "Kerstbomen", glas: "Glas", kca: "Klein chemisch afval" };

function parseDate(value) {
  const text = String(value || "").trim();
  // Timestamps (e.g. "2026-11-16T23:00:00+00:00") are UTC: convert to the local
  // day first, otherwise a pickup on the 17th shows up as the 16th.
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const stamp = new Date(text);
    if (!Number.isNaN(stamp.getTime())) return new Date(stamp.getFullYear(), stamp.getMonth(), stamp.getDate());
  }
  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  match = text.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (match) return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  return null;
}

function mapWaste(states) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return states
    .filter(entity => /^sensor\.[a-z]*afval/i.test(entity.entity_id))
    .filter(entity => !/_(today|tomorrow|day_after_tomorrow|vandaag|morgen|overmorgen|first_next|next|notifications)/i.test(entity.entity_id))
    .map(entity => {
      const date = parseDate(entity.state);
      if (!date || date < today) return null;
      // IDs look like sensor.afvalwijzer_<postcode>_<huisnummer>_gft; the address
      // part is dropped so it never appears on screen.
      const key = entity.entity_id
        .replace(/^sensor\.[a-z]*afval[a-z]*_/i, "")
        .replace(/^\d{4}[a-z]{2}_[^_]+_/i, "")
        .replace(/_/g, "")
        .toLowerCase();
      const name = WASTE_NAMES[key] || friendly(entity, key)
        .replace(/^afvalwijzer\s*/i, "")
        .replace(/^\d{4}\s?[a-z]{2}\s+\S+\s+/i, "");
      return { name, date };
    })
    .filter(Boolean)
    .sort((a, b) => a.date - b.date);
}

const TARIFF_NL = { low: "Laag", normal: "Normaal", high: "Hoog", laag: "Laag", normaal: "Normaal", hoog: "Hoog" };

function findByName(states, pattern) {
  return states.find(entity => pattern.test(friendly(entity, entity.entity_id))) || null;
}

function hhmm(date) {
  return new Intl.DateTimeFormat("nl-NL", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

// "Electricity price low today/tomorrow" are timestamp sensors (start and end of
// the cheapest block). Today's block is shown until it ends, then tomorrow's.
function cheapestWindow(states) {
  const block = word => {
    const times = states
      .filter(entity => {
        const label = `${friendly(entity, "")} ${entity.entity_id}`;
        return /electricity.?price.?low/i.test(label) && new RegExp(word, "i").test(label);
      })
      .map(entity => new Date(entity.state))
      .filter(date => !Number.isNaN(date.getTime()))
      .sort((a, b) => a - b);
    return times.length >= 2 ? { from: times[0], to: times[times.length - 1] } : null;
  };
  const now = new Date();
  const today = block("today");
  if (today && today.to > now) return { day: "vandaag", from: hhmm(today.from), to: hhmm(today.to) };
  const tomorrow = block("tomorrow");
  if (tomorrow) return { day: "morgen", from: hhmm(tomorrow.from), to: hhmm(tomorrow.to) };
  return null;
}

const isWatt = entity => entity.entity_id.startsWith("sensor.")
  && (entity.attributes?.unit_of_measurement === "W" || entity.attributes?.device_class === "power")
  && Number.isFinite(Number.parseFloat(entity.state));
const labelOf = entity => `${entity.entity_id} ${entity.attributes?.friendly_name || ""}`;

// Live household power (+ = afname, - = teruglevering) when no entity ID is set:
// 1. Anker Smart Meter (Anker Solix integration): grid import minus grid export.
// 2. Any other P1 meter (HomeWizard, DSMR, ...) with a signed watt sensor.
function findGridPower(states) {
  const watts = states.filter(isWatt);
  const anker = watts.filter(entity => /solarbank|solix|anker|smart.?meter/i.test(labelOf(entity)));
  const imported = anker.find(entity => /grid.?usage|grid.?to.?home|grid.?import|import.?power/i.test(labelOf(entity)));
  if (imported) {
    const exported = anker.find(entity => /grid.?export|export.?power|(pv|solar|photovoltaic).?to.?grid/i.test(labelOf(entity)));
    return number(imported.state) - (exported ? number(exported.state) || 0 : 0);
  }
  // Meter device temporarily missing (e.g. after a firmware update): the Anker
  // system still knows home demand and what the Solarbanks deliver.
  const demand = watts.find(entity => /system.*_home_demand$/i.test(entity.entity_id));
  const delivered = watts.find(entity => /system.*_sb_home_power$/i.test(entity.entity_id));
  if (demand && delivered) return number(demand.state) - number(delivered.state);
  const p1 = watts.find(entity => {
    const text = labelOf(entity);
    return /p1|homewizard|dsmr|active.?power|power.?consumption|net.?power|grid/i.test(text)
      && !/solarbank|solix|batter|to.?grid|grid.?to/i.test(text);
  });
  return p1 ? number(p1.state) : null;
}

// Solar production when config.energy.solar is empty: the Enphase Envoy
// "current power production" sensor (W, or kW → converted to W).
function findSolarPower(states) {
  const sensor = states.find(entity => entity.entity_id.startsWith("sensor.")
    && /current_power_production$/i.test(entity.entity_id)
    && Number.isFinite(Number.parseFloat(entity.state)));
  if (!sensor) return null;
  const value = number(sensor.state);
  return sensor.attributes?.unit_of_measurement === "kW" ? value * 1000 : value;
}

// Anker Solarbanks (Anker Solix integration) when config.energy.batteries is
// empty: one entry per device with a "<base>_state_of_charge<tail>" sensor.
// Same-named devices get a "_2" tail, so power sensors are looked up as
// "<base>_discharge_power<tail>" - "<base>_charge_power<tail>"
// (dashboard convention: - = laden, + = levert).
function findBatteries(states) {
  const byId = new Map(states.map(entity => [entity.entity_id, entity]));
  const watt = id => (byId.has(id) && isWatt(byId.get(id)) ? number(byId.get(id).state) : null);
  const socs = states.filter(entity => entity.entity_id.startsWith("sensor.")
    && /solarbank|solix/i.test(labelOf(entity))
    && /_state_of_charge(_\d+)?$/i.test(entity.entity_id)
    && Number.isFinite(Number.parseFloat(entity.state)));
  // Individual devices, not the system total ("system_..._sb_state_of_charge").
  const devices = socs.filter(entity => !/system|_sb_state/i.test(entity.entity_id));
  const list = (devices.length ? devices : socs).map(entity => {
    const [, base, tail = ""] = entity.entity_id.match(/^(.*)_state_of_charge(_\d+)?$/i);
    const charge = watt(`${base}_charge_power${tail}`);
    const discharge = watt(`${base}_discharge_power${tail}`);
    const battery = watt(`${base}_battery_power${tail}`);
    const powerW = charge !== null || discharge !== null
      ? (discharge || 0) - (charge || 0)
      : battery === null ? null : -battery; // Anker battery power: + = laden
    const name = String(entity.attributes?.friendly_name || "Solarbank")
      .replace(/\s*state of charge\s*$/i, "").trim();
    // Stored energy (Wh) → capacity; fallback 2688 Wh (Solarbank 3 E2700 Pro).
    const level = number(entity.state);
    const stored = byId.get(`${base}_battery_energy${tail}`);
    let energyWh = stored ? number(stored.state) : null;
    if (energyWh !== null && stored.attributes?.unit_of_measurement === "kWh") energyWh *= 1000;
    const capacityWh = energyWh !== null && level >= 5 ? Math.round(energyWh / (level / 100)) : (ha().energy?.batteryCapacityWh || 2688);
    return { id: entity.entity_id, name, level, powerW, energyWh, capacityWh };
  }).sort((a, b) => a.id.localeCompare(b.id, "nl", { numeric: true }));
  // Identical models (2x Solarbank 3 E2700 Pro) become "Solarbank 1", "Solarbank 2".
  const counts = list.reduce((map, item) => map.set(item.name, (map.get(item.name) || 0) + 1), new Map());
  const seen = new Map();
  return list.map(({ id, name, ...rest }) => {
    if (counts.get(name) < 2) return { name, ...rest };
    seen.set(name, (seen.get(name) || 0) + 1);
    return { name: `Solarbank ${seen.get(name)}`, ...rest };
  });
}

// Forecast.Solar (built-in HA integration) when it is installed: expected
// solar energy (kWh) for tomorrow and for the rest of today. Recognised by
// English or Dutch names; Enphase "energy production today" is not a forecast.
function findSolarForecast(states) {
  const forecasts = states.filter(entity => entity.entity_id.startsWith("sensor.")
    && !/envoy|enphase|solarbank|solix/i.test(labelOf(entity))
    && (/estimated|geschatte|forecast|verwacht/i.test(labelOf(entity)) || /^sensor\.energy_production_/.test(entity.entity_id))
    && /energy|energie/i.test(labelOf(entity))
    && Number.isFinite(Number.parseFloat(entity.state)));
  const kwh = pattern => {
    const sensor = forecasts.find(entity => pattern.test(labelOf(entity)));
    if (!sensor) return null;
    const value = number(sensor.state);
    const unit = sensor.attributes?.unit_of_measurement;
    return unit === "Wh" ? value / 1000 : unit === "MWh" ? value * 1000 : value;
  };
  const tomorrow = kwh(/(tomorrow|morgen)/i);
  const remaining = kwh(/(remaining|resterend)/i);
  if (tomorrow === null && remaining === null) return null;
  return { tomorrowKwh: tomorrow, todayRemainingKwh: remaining };
}

// Doorbells (Ring): every "<name>_ding" event entity, plus "<name>_laatste_activiteit"
// / "_last_activity" sensors whose last event was a ding (category "ding").
// Ring models HA doesn't recognise (Voordeur: "Unknown Doorbell") only have the
// latter. `stamp` = when the bell was rung, `camera` = the matching camera.
function findDoorbells(states, cameraIds = null) {
  const cameras = cameraIds || states.filter(entity => entity.entity_id.startsWith("camera.")).map(entity => entity.entity_id);
  const cameraFor = prefix => cameras.find(id => id.startsWith(`camera.${prefix}_`)) || cameras.find(id => id.includes(prefix)) || null;
  const list = [];
  states.forEach(entity => {
    const id = entity.entity_id;
    let match = id.match(/^event\.(.+)_ding$/);
    if (match || (id.startsWith("event.") && entity.attributes?.device_class === "doorbell")) {
      const prefix = match ? match[1] : id.slice(6);
      const stamp = new Date(entity.state);
      list.push({ id, name: String(friendly(entity, prefix)).replace(/\s*ding\s*$/i, ""), camera: cameraFor(prefix), stamp: Number.isNaN(stamp.getTime()) ? null : stamp });
      return;
    }
    match = id.match(/^sensor\.(.+)_(laatste_activiteit|last_activity)$/);
    // Kept in the list even when the last activity was motion, so the next
    // ding is noticed; only a ding gives a stamp.
    if (match && cameraFor(match[1])) {
      const stamp = entity.attributes?.category === "ding" ? new Date(entity.attributes.created_at || entity.state) : null;
      list.push({ id, name: String(friendly(entity, match[1])).replace(/\s*(laatste activiteit|last activity)\s*$/i, ""), camera: cameraFor(match[1]), stamp: stamp && !Number.isNaN(stamp.getTime()) ? stamp : null });
    }
  });
  return list;
}

// Robot vacuum (e.g. Roborock Saros): the first vacuum.* entity, with its
// extra sensors (<base>_status, _batterij/_battery, _huidige_kamer/_current_room,
// errors, water tanks) looked up by the same base name.
const VACUUM_NL = {
  charging: "Laadt op", charging_complete: "Opgeladen", docked: "In dock", idle: "Klaar", cleaning: "Is aan het zuigen",
  segment_cleaning: "Zuigt kamers", zoned_cleaning: "Zuigt zone", spot_cleaning: "Zuigt plek", room_clean: "Zuigt kamers",
  returning: "Gaat terug naar dock", returning_home: "Gaat terug naar dock", docking: "Gaat terug naar dock",
  paused: "Gepauzeerd", error: "Fout", mopping: "Is aan het dweilen", washing_the_mop: "Wast de dweil",
  going_to_wash_the_mop: "Gaat de dweil wassen", emptying_the_bin: "Leegt de stofbak", sleeping: "Slaapt", unavailable: "Niet bereikbaar"
};
// Roborock dock / vacuum error codes (HA state values) in plain Dutch.
const DOCK_ERRORS_NL = {
  water_empty: "Schoonwatertank leeg", waste_water_tank_full: "Vuilwatertank vol", dirty_tank_latch_open: "Vuilwatertank zit los",
  no_dustbin: "Stofzak ontbreekt", duct_blockage: "Afzuigkanaal verstopt", water_level_sensor_stuck: "Watersensor zit vast",
  cleaning_tank_full_or_blocked: "Reinigingsbak vol of verstopt", dirty_tank_level_sensor_stuck: "Sensor vuilwatertank zit vast"
};
const VACUUM_ERRORS_NL = {
  main_brush_jammed: "Hoofdborstel zit vast", side_brush_jammed: "Zijborstel zit vast", wheels_jammed: "Wielen zitten vast",
  robot_trapped: "Robot zit vast", dustbin_not_installed: "Stofbak ontbreekt", filter_blocked: "Filter verstopt",
  low_battery: "Batterij bijna leeg", clean_mop_pad: "Dweil reinigen", water_box_empty: "Watertank leeg",
  clean_auto_empty_dock: "Dock legen", strainer_error: "Zeef verstopt", cliff_sensor_error: "Valsensor vuil"
};
const VACUUM_BUSY =/clean|mopping|returning|docking|wash|emptying|room/i;

function findVacuum(states, byId) {
  const vacuum = states.find(entity => entity.entity_id.startsWith("vacuum."));
  if (!vacuum) return null;
  const base = vacuum.entity_id.slice(7);
  const get = (...names) => names.map(name => byId.get(`sensor.${base}_${name}`) || byId.get(`binary_sensor.${base}_${name}`)).find(Boolean) || null;
  const raw = String(get("status")?.state || vacuum.state || "").toLowerCase();
  const battery = number(get("batterij", "battery")?.state ?? vacuum.attributes?.battery_level);
  const progress = number(get("schoonmaakvoortgang", "cleaning_progress")?.state);
  const lastEnd = new Date(get("einde_laatste_schoonmaak", "last_clean_end")?.state || "");
  const problems = [];
  const add = text => { if (!problems.includes(text)) problems.push(text); };
  const vacuumError = String(get("stofzuigerfout", "vacuum_error")?.state || "none").toLowerCase();
  if (!["none", "unknown", "unavailable", "ok", ""].includes(vacuumError)) add(VACUUM_ERRORS_NL[vacuumError] || `Fout: ${vacuumError.replace(/_/g, " ")}`);
  const dockError = String(get("dock_dock_fout", "dock_dock_error")?.state || "ok").toLowerCase();
  if (!["ok", "none", "unknown", "unavailable", ""].includes(dockError)) add(DOCK_ERRORS_NL[dockError] || `Dock: ${dockError.replace(/_/g, " ")}`);
  if (get("watertekort", "water_shortage")?.state === "on") add("Schoonwatertank leeg");
  if (get("dock_vuilwatertank", "dock_dirty_water_box")?.state === "on") add("Vuilwatertank vol");
  return {
    name: friendly(vacuum, "Robotstofzuiger"),
    state: raw,
    label: VACUUM_NL[raw] || (raw ? raw.charAt(0).toUpperCase() + raw.slice(1).replace(/_/g, " ") : "Onbekend"),
    busy: VACUUM_BUSY.test(raw) || vacuum.state === "cleaning",
    battery,
    progress: progress && progress > 0 && progress < 100 ? progress : null,
    room: get("huidige_kamer", "current_room")?.state || null,
    areaM2: number(get("schoonmaakgebied", "cleaning_area")?.state),
    lastClean: Number.isNaN(lastEnd.getTime()) ? null : lastEnd,
    problems
  };
}

// Automatic discovery for the Smart Home lists. Unavailable entities and
// anything matching config.homeAssistant.exclude (text or regex) are skipped.
function discover(states, test) {
  const exclude = (ha().exclude || []).map(item => item instanceof RegExp ? item : new RegExp(String(item), "i"));
  return states
    .filter(entity => !["unavailable", "unknown"].includes(entity.state))
    .filter(test)
    .filter(entity => !exclude.some(pattern => pattern.test(`${entity.entity_id} ${friendly(entity, "")}`)))
    .sort((a, b) => friendly(a, a.entity_id).localeCompare(friendly(b, b.entity_id), "nl"))
    .map(entity => entity.entity_id);
}

// Cameras (e.g. Ring). Order: config.homeAssistant.cameras if set, otherwise
// the front door / doorbell first. config exclude words hide a camera.
function mapCameras(states) {
  const exclude = (ha().exclude || []).map(item => new RegExp(String(item), "i"));
  const order = Array.isArray(ha().cameras) ? ha().cameras : [];
  const rank = entity => {
    const index = order.indexOf(entity.entity_id);
    if (index >= 0) return index;
    return /voordeur|deurbel|doorbell|front/i.test(`${entity.entity_id} ${friendly(entity, "")}`) ? 100 : 200;
  };
  return states
    .filter(entity => entity.entity_id.startsWith("camera.") && entity.state !== "unavailable" && entity.attributes?.entity_picture)
    .filter(entity => !order.length || order.includes(entity.entity_id))
    .filter(entity => !exclude.some(pattern => pattern.test(`${entity.entity_id} ${friendly(entity, "")}`)))
    .sort((a, b) => rank(a) - rank(b) || friendly(a, a.entity_id).localeCompare(friendly(b, b.entity_id), "nl"))
    .map(entity => ({ id: entity.entity_id, name: friendly(entity, entity.entity_id), picture: entity.attributes.entity_picture }));
}

// Rooms: Home Assistant areas with their lights and a temperature.
function mapRooms(states, areas, byId) {
  const exclude = (ha().exclude || []).map(item => new RegExp(String(item), "i"));
  const usable = id => {
    const entity = byId.get(id);
    return entity && !["unavailable", "unknown"].includes(entity.state)
      && !exclude.some(pattern => pattern.test(`${id} ${friendly(entity, "")}`));
  };
  return (areas || []).map(area => {
    const ids = (area.entities || []).filter(usable);
    const lights = ids.filter(id => id.startsWith("light."));
    const tempId = ids.find(id => id.startsWith("climate."))
      || ids.find(id => byId.get(id).attributes?.device_class === "temperature" && Number.isFinite(Number.parseFloat(byId.get(id).state)));
    const tempEntity = tempId ? byId.get(tempId) : null;
    return {
      name: area.name,
      lightsOn: lights.filter(id => byId.get(id).state === "on").length,
      lights: lights.length,
      temperature: tempEntity ? number(tempId.startsWith("climate.") ? tempEntity.attributes?.current_temperature : tempEntity.state) : null
    };
  }).filter(room => room.lights || Number.isFinite(room.temperature));
}

// Presence: HA "person" entities that are actually tracked (a phone with the
// Home Assistant app, or a router tracker). Untracked people ("unknown") are
// ignored; with nobody tracked, presence is null and the dashboard behaves as before.
function findPresence(states) {
  const exclude = (ha().exclude || []).map(item => new RegExp(String(item), "i"));
  const people = states
    .filter(entity => entity.entity_id.startsWith("person."))
    .filter(entity => !["unknown", "unavailable", ""].includes(entity.state))
    .filter(entity => !exclude.some(pattern => pattern.test(`${entity.entity_id} ${friendly(entity, "")}`)))
    .map(entity => ({
      id: entity.entity_id,
      name: friendly(entity, entity.entity_id).split(/\s+/)[0],
      home: entity.state === "home",
      zone: entity.state === "home" || entity.state === "not_home" ? null : entity.state,
      since: entity.last_changed ? new Date(entity.last_changed) : null
    }));
  if (!people.length) return null;
  return { people, home: people.filter(person => person.home), anyoneHome: people.some(person => person.home) };
}

function mapStates(states, areas = []) {
  const byId = new Map(states.map(entity => [entity.entity_id, entity]));
  const value = id => (id && byId.has(id) ? byId.get(id) : null);
  const energy = ha().energy || {};
  const pick = (configId, pattern) => value(configId) || (pattern ? findByName(states, pattern) : null);
  const tariffRaw = String(pick(energy.tariffGroup, ZONNEPLAN.tariffGroup)?.state || "").toLowerCase();

  const toggles = ids => ids
    .map(id => ({ id, entity: value(id) }))
    .filter(item => item.entity)
    .map(({ id, entity }) => ({ id, name: friendly(entity, id), on: entity.state === "on" }));

  // Empty lists in config.js mean "show everything Home Assistant has".
  const configured = list => Array.isArray(list) && list.length ? list : null;
  const lightIds = configured(ha().lights) || discover(states, entity => entity.entity_id.startsWith("light."));
  const deviceIds = configured(ha().devices) || discover(states, entity => /^(switch|fan)\./.test(entity.entity_id));
  const climateIds = configured(ha().climate) || discover(states, entity =>
    entity.entity_id.startsWith("climate.")
    || (entity.entity_id.startsWith("sensor.")
      && entity.attributes?.device_class === "temperature"
      && Number.isFinite(Number.parseFloat(entity.state))));

  return {
    mode: "live",
    updatedAt: new Date().toISOString(),
    energy: {
      powerW: value(energy.power) ? number(value(energy.power).state) : findGridPower(states),
      priceEur: number(pick(energy.price, ZONNEPLAN.price)?.state),
      nextHourPriceEur: number(pick(energy.nextHourPrice, ZONNEPLAN.nextHourPrice)?.state),
      tariffGroup: TARIFF_NL[tariffRaw] || null,
      sustainability: number(pick(null, ZONNEPLAN.sustainability)?.state),
      solarW: value(energy.solar) ? number(value(energy.solar).state) : findSolarPower(states),
      cheapest: cheapestWindow(states),
      solarForecast: findSolarForecast(states),
      month: {
        usedKwh: number(pick(null, ZONNEPLAN.usedMonth)?.state),
        returnedKwh: number(pick(null, ZONNEPLAN.returnedMonth)?.state),
        costEur: number(pick(null, ZONNEPLAN.costMonth)?.state)
      },
      gas: {
        priceEur: number(pick(null, ZONNEPLAN.gasPrice)?.state),
        usedM3: number(pick(null, ZONNEPLAN.gasUsedMonth)?.state),
        costEur: number(pick(null, ZONNEPLAN.gasCostMonth)?.state)
      },
      batteries: configured(energy.batteries)
        ? energy.batteries
          .filter(battery => battery.level || battery.power)
          .map(battery => {
            const watts = number(value(battery.power)?.state);
            return {
              name: battery.name,
              level: number(value(battery.level)?.state),
              powerW: watts === null ? null : (battery.invert ? -watts : watts)
            };
          })
        : findBatteries(states)
    },
    lights: toggles(lightIds),
    climate: climateIds
      .map(id => ({ id, entity: value(id) }))
      .filter(item => item.entity)
      .map(({ id, entity }) => {
        const isClimate = id.startsWith("climate.");
        return {
          id,
          name: friendly(entity, id),
          value: number(isClimate ? entity.attributes?.current_temperature : entity.state),
          unit: isClimate ? "°C" : entity.attributes?.unit_of_measurement || ""
        };
      }),
    devices: toggles(deviceIds),
    rooms: mapRooms(states, areas, byId),
    cameras: mapCameras(states),
    waste: mapWaste(states),
    vacuum: findVacuum(states, byId),
    doorbells: findDoorbells(states),
    presence: findPresence(states)
  };
}

// Base URL for images served by Home Assistant (camera snapshots).
export function homeAssistantUrl() {
  return getDeviceSecret("haUrl").replace(/\/+$/, "");
}

// Camera snapshot as a Blob, fetched with the token exactly like the API calls
// (an <img src="http://..."> on the https page can be blocked or upgraded by
// the browser/WebView, fetch is not). Ring snapshots can take a few seconds.
export async function fetchCameraImage(entityId) {
  const response = await fetch(`${homeAssistantUrl()}/api/camera_proxy/${encodeURIComponent(entityId)}?t=${Date.now()}`, {
    headers: { Authorization: `Bearer ${getDeviceSecret("haToken")}` },
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

// Areas (rooms) are not part of /api/states; a template lists them with their
// entities. Refreshed every 5 minutes; failures just mean "no rooms".
const AREA_TEMPLATE = '[{% for a in areas() %}{"name": {{ area_name(a) | tojson }}, "entities": {{ area_entities(a) | tojson }}}{{ "," if not loop.last }}{% endfor %}]';
let areaCache = { at: 0, list: [] };

async function fetchAreas(url, token) {
  if (Date.now() - areaCache.at < 5 * 60000) return areaCache.list;
  let list = areaCache.list;
  try {
    const response = await fetch(`${url}/api/template`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ template: AREA_TEMPLATE })
    });
    if (response.ok) list = JSON.parse(await response.text());
  } catch (error) {
    console.warn("[HomeAssistant] areas", error);
  }
  areaCache = { at: Date.now(), list };
  return list;
}

// ---------- Today's totals ----------
// Counters that only go up (per month or lifetime). Today = value now − value
// at local midnight; the midnight values come from the HA history (one small
// request per counter set, cached for the day). A counter that reset (new
// month) counts from zero.
const COUNTERS = {
  solarKwh: entity => /envoy.*_lifetime_energy_production$/i.test(entity.entity_id),
  savingsEur: entity => /system.*_cost_savings$/i.test(entity.entity_id),
  usedKwh: entity => ZONNEPLAN.usedMonth.test(friendly(entity, "")),
  returnedKwh: entity => ZONNEPLAN.returnedMonth.test(friendly(entity, "")),
  costEur: entity => ZONNEPLAN.costMonth.test(friendly(entity, "")),
  gasM3: entity => ZONNEPLAN.gasUsedMonth.test(friendly(entity, "")),
  gasEur: entity => ZONNEPLAN.gasCostMonth.test(friendly(entity, ""))
};
let baseline = { day: "", values: {}, at: 0 };

function counterValue(entity) {
  const value = number(entity?.state);
  if (value === null) return null;
  const unit = entity.attributes?.unit_of_measurement;
  return unit === "MWh" ? value * 1000 : unit === "Wh" ? value / 1000 : value;
}

async function fetchBaseline(url, token, ids, units) {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const day = midnight.toDateString();
  const key = Object.values(ids).join(",");
  if (baseline.day === day && baseline.key === key && (Object.keys(baseline.values).length || Date.now() - baseline.at < 10 * 60000)) return baseline.values;
  const values = {};
  try {
    const end = new Date(midnight.getTime() + 60000);
    const query = `filter_entity_id=${encodeURIComponent(key)}&end_time=${encodeURIComponent(end.toISOString())}&minimal_response&no_attributes`;
    const response = await fetch(`${url}/api/history/period/${encodeURIComponent(midnight.toISOString())}?${query}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (response.ok) {
      const history = await response.json();
      (history || []).forEach(series => {
        const first = (series || []).find(item => Number.isFinite(Number.parseFloat(item.state)));
        const id = series?.[0]?.entity_id;
        const name = Object.keys(ids).find(item => ids[item] === id);
        if (first && name) values[name] = counterValue({ state: first.state, attributes: { unit_of_measurement: units[name] } });
      });
    }
  } catch (error) {
    console.warn("[HomeAssistant] history", error);
  }
  baseline = { day, key, values, at: Date.now() };
  return values;
}

async function addToday(data, states, url, token) {
  const ids = {};
  const now = {};
  const units = {};
  Object.entries(COUNTERS).forEach(([name, test]) => {
    const entity = states.find(item => item.entity_id.startsWith("sensor.") && test(item));
    if (!entity || counterValue(entity) === null) return;
    ids[name] = entity.entity_id;
    now[name] = counterValue(entity);
    units[name] = entity.attributes?.unit_of_measurement;
  });
  // Entity IDs + values for the month report (services/energy-month.js).
  data.energy.counters = Object.fromEntries(Object.keys(ids).map(name => [name, { id: ids[name], value: now[name] }]));
  if (!Object.keys(ids).length) return data;
  const start = await fetchBaseline(url, token, ids, units);
  const today = {};
  Object.keys(now).forEach(name => {
    if (!Number.isFinite(start[name])) return;
    today[name] = now[name] >= start[name] ? now[name] - start[name] : now[name];
  });
  data.energy.today = today;
  return data;
}

async function fetchLive() {
  const url = homeAssistantUrl();
  const token = getDeviceSecret("haToken");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${url}/api/states`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Home Assistant antwoordde ${response.status}`);
    const states = await response.json();
    const data = mapStates(states, await fetchAreas(url, token));
    return addToday(data, states, url, token);
  } finally {
    clearTimeout(timeout);
  }
}

export async function refreshHomeData() {
  if (!homeAssistantConfigured()) {
    latest = demoData();
  } else {
    try {
      latest = await fetchLive();
    } catch (error) {
      console.error("[HomeAssistant]", error);
      latest = { ...(latest?.mode === "live" ? latest : demoData()), mode: "error", error: String(error.message || error) };
    }
  }
  window.dispatchEvent(new CustomEvent("homehub:home-data-change", { detail: latest }));
  return latest;
}

// ---------- Doorbell watch ----------
// The full refresh runs every 30 s; a ring needs to show faster. Every 4 s only
// the doorbell entities are read. A ring newer than the last one seen (and
// less than 3 minutes old, so a restart never replays an old ring) fires
// "homehub:doorbell" with { name, camera }.
const DOORBELL_MS = 4000;
const lastRing = new Map();
let doorbellTimer = null;
let doorbellBusy = false;

function noticeRing(bell) {
  if (!bell) return;
  const previous = lastRing.get(bell.id);
  const time = bell.stamp ? bell.stamp.getTime() : 0;
  lastRing.set(bell.id, Math.max(time, previous || 0));
  if (previous === undefined || !bell.stamp || time <= previous) return;
  if (Date.now() - bell.stamp.getTime() > 3 * 60000) return;
  window.dispatchEvent(new CustomEvent("homehub:doorbell", { detail: { name: bell.name, camera: bell.camera, at: bell.stamp } }));
}

async function pollDoorbells() {
  const bells = latest?.mode === "live" ? latest.doorbells || [] : [];
  if (doorbellBusy || !bells.length || !homeAssistantConfigured()) return;
  doorbellBusy = true;
  try {
    const url = homeAssistantUrl();
    const token = getDeviceSecret("haToken");
    const entities = await Promise.all(bells.map(bell => fetch(`${url}/api/states/${encodeURIComponent(bell.id)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store"
    }).then(response => (response.ok ? response.json() : null)).catch(() => null)));
    const cameraIds = bells.map(bell => bell.camera).filter(Boolean);
    findDoorbells(entities.filter(Boolean), cameraIds).forEach(noticeRing);
  } finally {
    doorbellBusy = false;
  }
}

export function startHomeData() {
  if (timer) return;
  refreshHomeData();
  // Rings seen by the 30-second refresh count too (first sighting = baseline).
  window.addEventListener("homehub:home-data-change", event => {
    if (event.detail?.mode === "live") (event.detail.doorbells || []).forEach(noticeRing);
  });
  doorbellTimer = setInterval(pollDoorbells, DOORBELL_MS);
  const seconds = Math.max(10, Number(ha().refreshSeconds) || 30);
  timer = setInterval(refreshHomeData, seconds * 1000);
  window.addEventListener("homehub:secrets-change", refreshHomeData);
}
