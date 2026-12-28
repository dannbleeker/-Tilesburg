import { createCity, type City } from './city';
import { MAP_SIZE } from './constants';
import { Rng } from './rng';

// Pure city <-> JSON codec (no DOM): localStorage autosave, manual slots,
// and file export/import all share it. Derived overlay maps are recomputed
// after load, so only authored state is stored. The RNG state rides along,
// making a loaded city continue deterministically.

// v2 added pendingBudget. v1 saves still load; the missing field defaults to
// null, which is exactly what a v1 city would have carried anyway.
export const SAVE_VERSION = 2;
const OLDEST_LOADABLE_VERSION = 1;

interface SaveData {
  version: number;
  seed: number;
  rngState: number;
  cityTime: number;
  funds: number;
  startYear: number;
  taxRate: number;
  funding: City['funding'];
  autoBudget: boolean;
  /** An unsettled January budget awaiting the player's review. */
  pendingBudget: City['pendingBudget'];
  disastersEnabled: boolean;
  ordinances: Record<string, boolean>;
  scenario: City['scenario'];
  demand: City['demand'];
  census: City['census'];
  lastYearPop: number;
  floodTicks: number;
  monster: City['monster'];
  tornado: City['tornado'];
  tiles: string;
  flags: string;
  anchor: string;
  stage: string;
  trafficDensity: string;
}

function encode(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function serializeCity(city: City): string {
  const data: SaveData = {
    version: SAVE_VERSION,
    seed: city.seed,
    rngState: city.rng.state,
    cityTime: city.cityTime,
    funds: city.funds,
    startYear: city.startYear,
    taxRate: city.taxRate,
    funding: city.funding,
    autoBudget: city.autoBudget,
    pendingBudget: city.pendingBudget,
    disastersEnabled: city.disastersEnabled,
    ordinances: city.ordinances,
    scenario: city.scenario,
    demand: city.demand,
    census: city.census,
    lastYearPop: city.lastYearPop,
    floodTicks: city.floodTicks,
    monster: city.monster,
    tornado: city.tornado,
    tiles: encode(city.tiles.buffer as ArrayBuffer),
    flags: encode(city.flags.buffer as ArrayBuffer),
    anchor: encode(city.anchor.buffer as ArrayBuffer),
    stage: encode(city.stage.buffer as ArrayBuffer),
    trafficDensity: encode(city.trafficDensity.buffer as ArrayBuffer),
  };
  return JSON.stringify(data);
}

// Saves can be imported from any file, so nothing in one is trusted to have the
// type SaveData claims. Checked fields are copied out by name; extras are dropped.

function corrupt(): never {
  throw new Error('Corrupt save payload');
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : corrupt();
}

function bool(v: unknown): boolean {
  return typeof v === 'boolean' ? v : corrupt();
}

function obj(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : corrupt();
}

function readActor(v: unknown): City['monster'] {
  if (v === null) return null;
  const o = obj(v);
  return {
    x: num(o.x),
    y: num(o.y),
    ttl: num(o.ttl),
    dir: num(o.dir),
    targetX: num(o.targetX),
    targetY: num(o.targetY),
  };
}

function readPendingBudget(v: unknown): City['pendingBudget'] {
  if (v === null || v === undefined) return null; // absent in v1 saves
  const o = obj(v);
  return {
    year: num(o.year),
    taxIncome: num(o.taxIncome),
    policeMaint: num(o.policeMaint),
    fireMaint: num(o.fireMaint),
    transitMaint: num(o.transitMaint),
    ordinanceNet: num(o.ordinanceNet),
  };
}

function readScenario(v: unknown): City['scenario'] {
  if (v === null) return null;
  const o = obj(v);
  if (typeof o.id !== 'string') return corrupt();
  if (o.outcome !== 'open' && o.outcome !== 'won' && o.outcome !== 'lost') return corrupt();
  return {
    id: o.id,
    deadline: num(o.deadline),
    outcome: o.outcome,
    // Absent in v1 saves, and null once such a city was re-saved: the missing
    // count became NaN, which JSON writes as null.
    streak: num(o.streak ?? 0),
  };
}

export function deserializeCity(json: string): City {
  const data = JSON.parse(json) as SaveData;
  num(data.version);
  if (data.version > SAVE_VERSION || data.version < OLDEST_LOADABLE_VERSION) {
    throw new Error(`Unsupported save version ${data.version}`);
  }

  // Build a shell city (terrain is immediately overwritten by the payload).
  const city = createCity(num(data.seed), { coast: false, river: false, lakes: 0, forest: 0 });

  city.tiles = new Uint16Array(decode(data.tiles).buffer);
  city.flags = decode(data.flags);
  city.anchor = new Int32Array(decode(data.anchor).buffer);
  city.stage = decode(data.stage);
  city.trafficDensity = decode(data.trafficDensity);
  // Every grid must be full length: a short one would read undefined past the
  // end and quietly poison the census with NaN.
  for (const grid of [city.tiles, city.flags, city.anchor, city.stage, city.trafficDensity]) {
    if (grid.length !== MAP_SIZE) corrupt();
  }

  const funding = obj(data.funding);
  const demand = obj(data.demand);
  const census = obj(data.census);

  city.rng = new Rng(0);
  city.rng.state = num(data.rngState) >>> 0;
  city.cityTime = num(data.cityTime);
  city.funds = num(data.funds);
  city.startYear = num(data.startYear);
  city.taxRate = num(data.taxRate);
  city.funding = { police: num(funding.police), fire: num(funding.fire), transit: num(funding.transit) };
  city.autoBudget = bool(data.autoBudget);
  city.pendingBudget = readPendingBudget(data.pendingBudget);
  city.disastersEnabled = bool(data.disastersEnabled);
  city.ordinances = Object.fromEntries(Object.entries(obj(data.ordinances)).map(([id, on]) => [id, bool(on)]));
  city.scenario = readScenario(data.scenario);
  city.demand = { r: num(demand.r), c: num(demand.c), i: num(demand.i) };
  city.census = {
    resPop: num(census.resPop),
    comPop: num(census.comPop),
    indPop: num(census.indPop),
    hasStadium: bool(census.hasStadium),
    hasSeaport: bool(census.hasSeaport),
    hasAirport: bool(census.hasAirport),
  };
  city.lastYearPop = num(data.lastYearPop);
  city.floodTicks = num(data.floodTicks);
  city.monster = readActor(data.monster);
  city.tornado = readActor(data.tornado);
  return city;
}
