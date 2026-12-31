// data.js - FPL data via Cloudflare Pages Functions proxy (/api/fpl/*)

import { fetchDefconData, mergeDefconIntoElements } from './defcon.js';
import { MAX_GAMEWEEK } from './constants.js';

export let history = {
  baseline: null,
  undoStack: []
};

export let state = {
  // "Current" GW from bootstrap (e.g. 22)
  currentGW: 1,

  // The GW the user is viewing/planning (starts at currentGW)
  viewingGW: 1,

  // The minimum GW that user can navigate back to (set after team import)
  minNavigableGW: 1,

  // The GW we successfully fetched picks from (often currentGW-1 while current is in progress)
  importedGW: null,

  // Manager ID from imported team (used for syncing saved drafts)
  managerId: null,

  // Bank in £m (editable)
  bank: 0.0,

  // selling | purchase | current
  priceMode: 'selling',

  // Base FPL datasets
  elements: [],
  teams: [],
  fixtures: [],
  bootstrap: {},

  // Plan for all GWs up to GW38: plan[gw] = { starting: [{id,purchasePrice,sellingPrice}], bench: [...], chip: null|'wildcard'|'bboost'|'3xc'|'freehit', captain: null, viceCaptain: null }
  plan: {},

  // Free transfers tracked per GW (manually editable in UI)
  freeTransfersByGW: {},

  // Chips marked as already used historically (for mid-season planners)
  historicallyUsedChips: {},

  // Season tracking for safe rollover handling
  seasonMarker: null,
  seasonRolloverDetected: false,
  seasonRolloverMessage: '',

  // Last import diagnostic for user-facing error mapping
  lastImportError: null,
};

const FPL_BASE = '/api/fpl';
export const CHIP_TYPES = ['wildcard', 'freehit', 'bboost', '3xc'];
const SEASON_MARKER_STORAGE_KEY = 'fplplanner-season-marker';
const RESETTABLE_STORAGE_KEYS = [
  'fplplanner-state',
  'fplplanner-recent-team-ids',
  'fplplanner-fixtures-sync',
  'fplplanner-fixtures-view-mode',
  'fplplanner-fixtures-selected-team',
];

// Per-page-load nonce appended to import-critical URLs to bust any URL-keyed
// caches (browser disk cache, intermediate CDN/proxy layers).
const CACHE_NONCE = Date.now();

function deepCopy(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options = {}, retries = 2) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, options);
      if (res.status >= 500 && attempt < retries) {
        await delay(150 * (attempt + 1));
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await delay(150 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }

  if (lastError) throw lastError;
  throw new Error('Request failed');
}

function getSeasonMarkerFromBootstrap(bootstrap) {
  const events = Array.isArray(bootstrap?.events) ? [...bootstrap.events] : [];
  if (!events.length) return null;

  const sorted = events
    .filter(e => e && typeof e.id === 'number')
    .sort((a, b) => a.id - b.id);

  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  return JSON.stringify({
    firstEventId: first?.id ?? null,
    firstEventDeadline: first?.deadline_time ?? null,
    lastEventId: last?.id ?? null,
    lastEventDeadline: last?.deadline_time ?? null,
    totalEvents: sorted.length,
  });
}

function safeStorageGet(storage, key) {
  try {
    if (!storage) return null;
    return storage.getItem(key);
  } catch (e) {
    return null;
  }
}

function safeStorageSet(storage, key, value) {
  try {
    if (!storage) return;
    storage.setItem(key, value);
  } catch (e) {
    // ignore storage errors
  }
}

function safeStorageRemove(storage, key) {
  try {
    if (!storage) return;
    storage.removeItem(key);
  } catch (e) {
    // ignore storage errors
  }
}

async function clearBrowserCaches() {
  try {
    if (typeof caches === 'undefined' || !caches?.keys) return;
    const names = await caches.keys();
    await Promise.all(names.map(name => caches.delete(name)));
  } catch (e) {
    // ignore cache API failures
  }
}

async function handleSeasonRolloverIfNeeded() {
  const marker = getSeasonMarkerFromBootstrap(state.bootstrap);
  state.seasonMarker = marker;
  state.seasonRolloverDetected = false;
  state.seasonRolloverMessage = '';

  if (!marker) return;

  const ls = typeof localStorage !== 'undefined' ? localStorage : null;
  const ss = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  const previousMarker = safeStorageGet(ls, SEASON_MARKER_STORAGE_KEY);

  if (previousMarker && previousMarker !== marker) {
    state.seasonRolloverDetected = true;
    state.seasonRolloverMessage = 'New FPL season detected. Local planner cache was reset. Please import your team to continue.';

    for (const key of RESETTABLE_STORAGE_KEYS) {
      safeStorageRemove(ls, key);
      safeStorageRemove(ss, key);
    }
    await clearBrowserCaches();
  }

  safeStorageSet(ls, SEASON_MARKER_STORAGE_KEY, marker);
}

export function calculateSellingPrice(purchasePrice, currentPrice) {
  if (purchasePrice === undefined || purchasePrice === null) return currentPrice;
  if (currentPrice <= purchasePrice) return currentPrice;

  // FPL selling price rule: keep half profit, rounded down to 0.1
  const pp = Math.round(purchasePrice * 10);
  const cp = Math.round(currentPrice * 10);
  const profit = cp - pp;
  const gain = Math.floor(profit / 2);
  return (pp + gain) / 10;
}

function getCurrentPrice(elementId) {
  const p = state.elements.find(x => x.id === elementId);
  return p ? (p.now_cost / 10) : 0;
}

/**
 * Recomputes sellingPrice for every player entry in a plan using current bootstrap prices.
 * Call this whenever a saved draft is loaded so that stale persisted sellingPrices
 * (which can exceed currentPrice after an overnight price drop) are corrected.
 */
export function normalizePlanPrices(plan) {
  if (!plan) return;
  for (const gw of Object.values(plan)) {
    if (!gw) continue;
    for (const arr of [gw.starting, gw.bench]) {
      if (!Array.isArray(arr)) continue;
      for (let i = 0; i < arr.length; i++) {
        const entry = arr[i];
        if (!entry || !entry.id) continue;
        const currentPrice = getCurrentPrice(entry.id);
        const purchasePrice = entry.purchasePrice ?? currentPrice;
        const sellingPrice = calculateSellingPrice(purchasePrice, currentPrice);
        arr[i] = { ...entry, purchasePrice, sellingPrice };
      }
    }
  }
}

/**
 * Count transfers made in gameweek `gw` by comparing player IDs in plan[gw]
 * against plan[gw - 1]. Returns 0 when either side is unavailable.
 */
export function countTransfersInGW(gw) {
  const curr = state.plan?.[gw];
  const prev = state.plan?.[gw - 1];
  if (!curr || !prev) return 0;

  const prevIds = new Set([...(prev.starting || []), ...(prev.bench || [])].map(e => e.id));
  return [...(curr.starting || []), ...(curr.bench || [])]
    .map(e => e.id)
    .filter(id => !prevIds.has(id)).length;
}

async function parseJsonOrThrow(res) {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const text = await res.text();
    throw new Error(`Expected JSON but got "${ct || 'unknown'}" (HTTP ${res.status}). Body: ${text.slice(0, 120)}`);
  }
  return await res.json();
}

function setImportError(category, message, meta = {}) {
  state.lastImportError = { category, message, ...meta };
}

export function getImportErrorMessage(error = state.lastImportError) {
  if (!error) return 'Failed to load team. Please try again.';

  switch (error.category) {
    case 'invalid_team_id':
      return 'Team ID not found. Please check the ID and try again.';
    case 'private_pre_deadline':
      return 'Your team ID is valid, but FPL keeps GW1 picks private until the deadline. Import will work after the GW1 deadline; until then, use a draft team.';
    case 'network':
      return 'Network error while loading team data. Check your connection and retry.';
    case 'proxy':
      return 'FPL proxy/API request failed. Please retry shortly.';
    case 'schema':
      return 'Received unexpected team data format. Please retry shortly.';
    case 'no_picks':
      return 'No team picks available yet for current gameweeks. Please retry shortly.';
    default:
      return error.message || 'Failed to load team. Please try again.';
  }
}

function isPreDeadlineGW1Import(events, gwRequested, entrySummary) {
  if (!entrySummary || Number(gwRequested) !== 1) return false;

  return !(events || []).some(
    e =>
      e &&
      typeof e.id === 'number' &&
      e.id <= 1 &&
      (e.finished || e.is_previous || e.is_current)
  );
}

function initEmptyPlan() {
  state.plan = {};
  state.freeTransfersByGW = {};
  state.historicallyUsedChips = {};
  // Initialize plan up to GW38 to allow full season planning
  for (let gw = state.currentGW; gw <= 38; gw++) {
    state.plan[gw] = { starting: [], bench: [], chip: null, captain: null, viceCaptain: null };
    state.freeTransfersByGW[gw] = 1;
  }
  ensureHistoricallyUsedChips();
}

function normalizeFreeTransfersValue(value) {
  const n = Number(value);
  if (!Number.isInteger(n)) return 1;
  return Math.max(0, Math.min(5, n));
}

export function ensureFreeTransfersByGW() {
  if (!state.freeTransfersByGW || typeof state.freeTransfersByGW !== 'object') {
    state.freeTransfersByGW = {};
  }

  const startGW = Math.max(1, state.minNavigableGW ?? state.currentGW ?? 1);
  for (let gw = startGW; gw <= 38; gw++) {
    state.freeTransfersByGW[gw] = normalizeFreeTransfersValue(state.freeTransfersByGW[gw]);
  }
}

export function getFreeTransfersForGW(gw) {
  return normalizeFreeTransfersValue(state.freeTransfersByGW?.[gw]);
}

export function setFreeTransfersForGW(gw, value) {
  if (!state.freeTransfersByGW || typeof state.freeTransfersByGW !== 'object') {
    state.freeTransfersByGW = {};
  }
  state.freeTransfersByGW[gw] = normalizeFreeTransfersValue(value);
}

export function recomputeFreeTransfersFromGW(startGW) {
  ensureFreeTransfersByGW();
  const start = Math.max(1, startGW ?? state.minNavigableGW ?? state.currentGW ?? 1);

  for (let gw = start; gw < 38; gw++) {
    const currentFT = getFreeTransfersForGW(gw);
    const chip = state.plan?.[gw]?.chip || null;
    const transfers = countTransfersInGW(gw);
    const skipDeduction = chip === 'wildcard' || chip === 'freehit';

    const nextFT = skipDeduction
      ? currentFT
      : Math.min(5, Math.max(0, currentFT - transfers) + 1);

    state.freeTransfersByGW[gw + 1] = nextFT;
  }
}
export function getChipWindow(gw) {
  return gw <= 19 ? 'first' : 'second';
}

export function ensureHistoricallyUsedChips() {
  let used = state.historicallyUsedChips;

  if (!used || typeof used !== 'object' || Array.isArray(used)) {
    used = {};
  }

  // Convert the old single-set save format.
  if (!used.first && !used.second) {
    const old = used;
    used = { first: {}, second: {} };

    const window = getChipWindow(
      state.minNavigableGW ?? state.viewingGW ?? 1
    );

    for (const chip of CHIP_TYPES) {
      used[window][chip] = !!old[chip];
    }
  }

  for (const window of ['first', 'second']) {
    if (!used[window] || typeof used[window] !== 'object') {
      used[window] = {};
    }

    for (const chip of CHIP_TYPES) {
      used[window][chip] = !!used[window][chip];
    }
  }

  used.first.freehitGW19 = !!used.first.freehitGW19;
  state.historicallyUsedChips = used;
}

export function isChipHistoricallyUsed(chipType, gw = state.viewingGW) {
  ensureHistoricallyUsedChips();
  return !!state.historicallyUsedChips[getChipWindow(gw)][chipType];
}

export function setChipHistoricallyUsed(chipType, isUsed, gw = state.viewingGW) {
  ensureHistoricallyUsedChips();

  const window = getChipWindow(gw);
  state.historicallyUsedChips[window][chipType] = !!isUsed;

  if (window === 'first' && chipType === 'freehit' && !isUsed) {
    state.historicallyUsedChips.first.freehitGW19 = false;
  }
}

export function isFreeHitBlockedInGW20(gw) {
  ensureHistoricallyUsedChips();

  return (
    gw === 20 &&
    (
      state.historicallyUsedChips.first.freehitGW19 ||
      state.plan?.[19]?.chip === 'freehit'
    )
  ) || (
    gw === 19 &&
    state.plan?.[20]?.chip === 'freehit'
  );
}

export function resetChipUsageState() {
  state.historicallyUsedChips = { first: {}, second: {} };
  ensureHistoricallyUsedChips();

  for (let gw = state.currentGW; gw <= 38; gw++) {
    if (!state.plan[gw]) continue;
    state.plan[gw].chip = null;
  }
}

// data.js - only this function needs updating

/**
 * Derives the bootstrap-based planning GW from the events list.
 *
 * Priority:
 *  1. is_next  – the FPL API explicitly marks the upcoming transfer-window GW.
 *  2. is_current + 1 – deadline has passed for is_current so the transfer
 *     window is already open for the *next* GW.  Cap at MAX_GAMEWEEK so we
 *     don't overshoot the final gameweek (GW38 has no GW39).
 *  3. state.currentGW – last-known GW before bootstrap data arrived.
 *  4. 1 – absolute fallback.
 */
export function getBootstrapPlanningGW() {
  const events = state.bootstrap?.events || [];
  const next = events.find(e => e.is_next)?.id;
  const current = events.find(e => e.is_current)?.id;
  if (next) return next;
  if (current) return Math.min(current + 1, MAX_GAMEWEEK);
  return state.currentGW || 1;
}

export async function loadBootstrap() {
  try {
    const res = await fetchWithRetry(`${FPL_BASE}/bootstrap-static/?cb=${CACHE_NONCE}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    state.bootstrap = await parseJsonOrThrow(res);
    state.elements = state.bootstrap.elements || [];
    state.teams = state.bootstrap.teams || [];
    await handleSeasonRolloverIfNeeded();

    const events = state.bootstrap.events || [];
    const current = events.find(e => e.is_current)?.id;
    const next = events.find(e => e.is_next)?.id;

    // Use the current GW when available (GW is live) for importing data.
    // Only use next GW during the gap between gameweeks.
    state.currentGW = current || next || 1;
    
    // Planning/viewing GW = the transfer-window GW the user should be looking at.
    //   • If is_next is set, that IS the transfer-window GW.
    //   • If only is_current is set, the deadline for is_current has already
    //     passed so the transfer window is open for is_current + 1.
    //     Cap at MAX_GAMEWEEK so GW38 never overflows to a non-existent GW39.
    //   • Fallback: currentGW (already set above) or 1.
    state.viewingGW = next
      || (current ? Math.min(current + 1, MAX_GAMEWEEK) : null)
      || state.currentGW
      || 1;
    
    // Set initial minimum navigable GW at bootstrap (before any team import)
    state.minNavigableGW = state.viewingGW;

    initEmptyPlan();
    
    // Load DEFCON data in the background (non-blocking)
    loadDefconData();
    
    return true;
  } catch (err) {
    console.error('Bootstrap error:', err);
    return false;
  }
}

/**
 * Loads DEFCON data and merges it into elements.
 * This is called after bootstrap loads and runs in the background.
 */
export async function loadDefconData() {
  try {
    console.log('Loading DEFCON data...');
    const defconData = await fetchDefconData(state.elements);
    mergeDefconIntoElements(state.elements, defconData);
    console.log('DEFCON data loaded successfully');
    
    // Trigger table re-render if available (avoid circular dependency)
    if (typeof window.renderTable === 'function') {
      window.renderTable();
    }
  } catch (error) {
    console.error('Failed to load DEFCON data:', error);
  }
}


export async function loadFixtures(gw) {
  const res = await fetch(`${FPL_BASE}/fixtures/?event=${gw}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  state.fixtures = await parseJsonOrThrow(res);
  return state.fixtures;
}

async function loadPurchasePriceData(managerId) {
  const options = { cache: 'no-store' };
  const [transfersRes, gw1Res, historyRes] = await Promise.all([
    fetchWithRetry(`${FPL_BASE}/entry/${managerId}/transfers/?cb=${CACHE_NONCE}`, options),
    fetchWithRetry(`${FPL_BASE}/entry/${managerId}/event/1/picks/?cb=${CACHE_NONCE}`, options),
    fetchWithRetry(`${FPL_BASE}/entry/${managerId}/history/?cb=${CACHE_NONCE}`, options),
  ]);

  if (!transfersRes.ok || !historyRes.ok || (!gw1Res.ok && gw1Res.status !== 404)) {
    throw new Error('Could not load the data needed to calculate purchase prices.');
  }

  const transfers = await parseJsonOrThrow(transfersRes);
  const historyData = await parseJsonOrThrow(historyRes);
  const gw1 = gw1Res.ok ? await parseJsonOrThrow(gw1Res) : { picks: [] };

  if (!Array.isArray(transfers) || !Array.isArray(historyData?.chips) || !Array.isArray(gw1?.picks)) {
    throw new Error('FPL returned unexpected purchase-price data.');
  }

  if (historyData.chips.some(chip =>
    CHIP_TYPES.includes(chip?.name) &&
    (!Number.isInteger(chip.event) || chip.event < 1 || chip.event > 38)
  )) {
    throw new Error('FPL returned a chip without a valid gameweek.');
  }
  
  const gw1Players = new Set(gw1.picks.map(p => p.element));
  const freeHitGWs = new Set(
    historyData.chips.filter(chip => chip.name === 'freehit').map(chip => chip.event)
  );

  transfers.sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
  
  return { transfers, gw1Players, freeHitGWs, chips: historyData.chips };
}

function getPurchasePrices(picks, gw, priceData) {
  const prices = {};

  for (const pick of picks) {
    const latestTransfer = priceData.transfers.find(tr =>
      tr.event <= gw &&
      !priceData.freeHitGWs.has(tr.event) &&
      (tr.element_in === pick.element || tr.element_out === pick.element)
    );

    if (latestTransfer?.element_in === pick.element &&
        typeof latestTransfer.element_in_cost === 'number') {
      prices[pick.element] = latestTransfer.element_in_cost / 10;
      continue;
    }

    if (!latestTransfer && priceData.gw1Players.has(pick.element)) {
      const player = state.elements.find(p => p.id === pick.element);
      if (typeof player?.now_cost === 'number' &&
          typeof player?.cost_change_start === 'number') {
        prices[pick.element] = (player.now_cost - player.cost_change_start) / 10;
        continue;
      }
    }

    throw new Error(`Could not determine the purchase price for player ${pick.element}.`);
  }

  return prices;
}

/**
 * Compute free transfers per GW from the FPL entry history API data.
 * Returns { perGW: {gw: ft, ...}, nextGWft: number } or null on failure.
 *
 * Algorithm is ported exactly from the working reference implementation in
 * dgita24/fplmanagerdata (src/pages/transfers.astro calculateFTs).
 *
 * Key rules:
 *  - GW1: Q=0 (pre-season is unlimited; FT concept doesn't apply)
 *  - GW16: Q=5 (2024/25 DGW16 reset — all managers given 5 FTs)
 *  - GW15 → GW16: nextGWft=5 (same special case from the other direction)
 *  - After WC or FH: Q = max(1, prevFTs - prevTransfers)  — NO +1 rollover
 *  - Normal GW:     Q = min(max(1, prevFTs - prevTransfers + 1), 5) — +1 rollover
 *  - BB / TC do not affect FT calculation
 */
function computeFreeTransfersFromHistory(historyData) {
  if (!historyData?.current?.length) return null;

  const events = [...historyData.current].sort((a, b) => a.event - b.event);

  // Chip abbreviation map (matches reference: "WC", "FH", "BB", "TC")
  const chipMap = {};
  for (const c of (historyData.chips || [])) {
    chipMap[c.event] =
      c.name === 'wildcard' ? 'WC' :
      c.name === 'freehit'  ? 'FH' :
      c.name === 'bboost'   ? 'BB' :
      c.name === '3xc'      ? 'TC' : c.name;
  }

  // event_transfers lookup: gw → number
  const transfersMap = {};
  for (const ev of events) {
    transfersMap[ev.event] = ev.event_transfers || 0;
  }

  // First pass: compute FTsStartOfGW for each GW (mirrors reference first pass)
  const ftStartByGW = {};
  for (const ev of events) {
    const E = ev.event;
    let Q;

    if (E === 1) {
      Q = 0; // GW1: pre-season unlimited
        } else if (ftStartByGW[E - 1] === undefined) {
      Q = 1; // no prev data: default 1
    } else {
      const prevChip      = chipMap[E - 1] || '';
      const prevFTs       = ftStartByGW[E - 1];
      const prevTransfers = transfersMap[E - 1] || 0;

      if (prevChip === 'WC' || prevChip === 'FH') {
        Q = Math.max(1, prevFTs - prevTransfers);              // no +1 rollover
      } else {
        Q = Math.min(Math.max(1, prevFTs - prevTransfers + 1), 5); // +1 rollover
      }
    }

    ftStartByGW[E] = Q;
  }

  // perGW: FTs available at the start of each historical GW
  const perGW = { ...ftStartByGW };

  // Compute FTs for the first unplayed GW (mirrors reference FTsForNextGW)
  const maxGW         = events[events.length - 1].event;
  const lastChip      = chipMap[maxGW]      || '';
  const lastTransfers = transfersMap[maxGW] || 0;
  const lastFTStart   = ftStartByGW[maxGW];

  const inc = (lastChip === 'WC' || lastChip === 'FH') ? 0 : 1;
  const nextGWft = Math.min(Math.max(1, lastFTStart - lastTransfers + inc), 5);

  return { perGW, nextGWft };
  }

/**
 * Option A import:
 * Try gwRequested first; if not found, fall back to latest available GW.
 * When we import from an older GW, we still populate the plan starting at *currentGW*.
 */
export async function loadTeamEntry(managerId, gwRequested) {
  state.lastImportError = null;

  if (!/^\d+$/.test(String(managerId || ''))) {
    setImportError('invalid_team_id', 'Invalid team ID format.');
    return null;
  }

  const events = state.bootstrap?.events || [];

  // Candidates to try (in order):
  // 1. The requested GW (typically viewingGW – what the user sees)
  // 2. Current/finished/previous GWs ≤ gwRequested (includes is_current so
  //    the live GW is tried before older finished GWs)
  // 3. Safety fallback: a handful of recent GWs
  const candidates = [];

  if (Number.isFinite(+gwRequested)) candidates.push(+gwRequested);

  const completedOrCurrentGWs = events
    .filter(
      e =>
        e &&
        typeof e.id === 'number' &&
        e.id <= gwRequested &&
        (e.finished || e.is_previous || e.is_current)
    )
    .sort((a, b) => b.id - a.id)
    .map(e => e.id);

  for (const id of completedOrCurrentGWs) candidates.push(id);

  // final safety
  for (let g = gwRequested - 1; g >= Math.max(1, gwRequested - 6); g--) {
    candidates.push(g);
  }

  const unique = [];
  const seen = new Set();
  for (const g of candidates) {
    if (!seen.has(g)) {
      seen.add(g);
      unique.push(g);
    }
  }

  let priceData;
  try {
    priceData = await loadPurchasePriceData(managerId);
  } catch (error) {
    setImportError('price_data', error.message || 'Could not load purchase-price data.');
    return null;
  }

  // Fetch entry summary for current bank balance
  let entrySummary = null;
  try {
    const entryRes = await fetchWithRetry(`${FPL_BASE}/entry/${managerId}/?cb=${CACHE_NONCE}`, { cache: 'no-store' });
    if (entryRes.status === 404) {
      setImportError('invalid_team_id', `Team ID ${managerId} was not found.`);
      return null;
    }
    if (entryRes.ok) {
      entrySummary = await parseJsonOrThrow(entryRes);
    } else if (entryRes.status >= 500) {
      setImportError('proxy', `Entry endpoint failed with HTTP ${entryRes.status}.`, { status: entryRes.status });
    }
  } catch (e) {
    setImportError('network', 'Failed to fetch entry summary.', { details: e?.message || String(e) });
  }

  // Fetch full entry history for free-transfer calculation.
  // /entry/{id}/history/ returns { current: [{event, event_transfers, ...}], chips: [...] }
  // computeFreeTransfersFromHistory derives the correct FT count for any GW by
  // replaying every historical transfer and chip — far more reliable than the
  // extra_free_transfers field in the picks response, which is absent for
  // live/future GWs and causes everyone to silently default to 1 FT.
  let ftResult = null;
  try {
    const histRes = await fetchWithRetry(`${FPL_BASE}/entry/${managerId}/history/?cb=${CACHE_NONCE}`, { cache: 'no-store' });
    if (histRes.ok) {
      const histData = await parseJsonOrThrow(histRes);
      ftResult = computeFreeTransfersFromHistory(histData);
    }
  } catch (e) {
    // non-fatal – fall back to extra_free_transfers below
  }

  let hadNetworkError = false;
  let hadProxyError = false;
  let hadSchemaError = false;
  let triedPicks = 0;
  let missingPicksCount = 0;

  for (const gw of unique) {
    triedPicks++;
    try {
      const res = await fetchWithRetry(
        `${FPL_BASE}/entry/${managerId}/event/${gw}/picks/?cb=${CACHE_NONCE}`,
        { cache: 'no-store' }
      );
      if (res.status === 404) {
        missingPicksCount++;
        continue;
      }
      if (!res.ok) {
        if (res.status >= 500) hadProxyError = true;
        continue;
      }

      const json = await parseJsonOrThrow(res);
      if (!json || !Array.isArray(json.picks)) {
        hadSchemaError = true;
        continue;
      }

      // Free Hit produces a temporary squad; skip it and use the real squad from a prior GW
      if (json.active_chip === 'freehit') continue;
      let purchaseMap;
      try {
        purchaseMap = getPurchasePrices(json.picks, gw, priceData);
      } catch (error) {
        setImportError('price_data', error.message || 'Could not calculate purchase prices.');
        return null;
      }

      // Mark imported gw
      state.importedGW = gw;
      json._imported_gw = gw;

      // Use current bank from entry summary if available (most accurate for current GW)
      // Otherwise fall back to historical bank from picks
      if (entrySummary && typeof entrySummary.last_deadline_bank === 'number') {
        state.bank = entrySummary.last_deadline_bank / 10;
      } else {
        // Extract bank at last deadline (entry_history.bank is in 0.1 units)
        const bankTenths = json.entry_history?.bank;
        if (typeof bankTenths === 'number') {
          state.bank = bankTenths / 10;
        }
      }

      // Build starting/bench entries with purchase & selling prices
      const picks = json.picks || [];

      // Extract captain and vice-captain from picks
      const captainPick = picks.find(p => p.is_captain);
      const viceCaptainPick = picks.find(p => p.is_vice_captain);
      const captainId = captainPick ? captainPick.element : null;
      const viceCaptainId = viceCaptainPick ? viceCaptainPick.element : null;

      const starting = picks
        .filter(p => p.position <= 11)
        .sort((a, b) => a.position - b.position)
        .map(p => {
          const currentPrice = getCurrentPrice(p.element);
          const purchasePrice = purchaseMap[p.element];
          const sellingPrice = calculateSellingPrice(
            purchasePrice,
            currentPrice
          );
          return { id: p.element, purchasePrice, sellingPrice };
        });

      const bench = picks
        .filter(p => p.position > 11)
        .sort((a, b) => a.position - b.position)
        .map(p => {
          const currentPrice = getCurrentPrice(p.element);
          const purchasePrice = purchaseMap[p.element];
          const sellingPrice = calculateSellingPrice(
            purchasePrice,
            currentPrice
          );
          return { id: p.element, purchasePrice, sellingPrice };
        });

      // Populate planner from currentGW up to GW38
      for (let g = state.currentGW; g <= 38; g++) {
        if (!state.plan[g]) {
          state.plan[g] = { starting: [], bench: [], chip: null, captain: null, viceCaptain: null };
        }
        state.plan[g].starting = deepCopy(starting);
        state.plan[g].bench = deepCopy(bench);
        state.plan[g].chip = null;
        state.plan[g].captain = captainId;
        state.plan[g].viceCaptain = viceCaptainId;
      }
      resetChipUsageState();

      for (const chip of priceData.chips) {
        if (!CHIP_TYPES.includes(chip?.name)) continue;

        const deadlinePassed =
          chip.event < state.viewingGW ||
          (
            chip.event === 38 &&
            state.viewingGW === 38 &&
            events.some(e => e?.id === 38 && (e.is_current || e.finished))
          );

        if (!deadlinePassed) continue;

        setChipHistoricallyUsed(chip.name, true, chip.event);

        if (chip.name === 'freehit' && chip.event === 19) {
          state.historicallyUsedChips.first.freehitGW19 = true;
        }
      }

      // --- Free-transfer seeding ---
      const planningGW = state.viewingGW;
      const importedGW = gw;

      ensureFreeTransfersByGW();

      // PRIMARY: history-based FT calculation (matches working reference implementation).
      // computeFreeTransfersFromHistory replays every chip and transfer from GW1,
      // using the exact same algorithm as dgita24/fplmanagerdata/transfers.astro.
      // perGW[planningGW] is used when planningGW is already in the history (live GW);
      // nextGWft is used for the first unplayed GW after history ends.
      if (ftResult) {
        const seedFT = (ftResult.perGW[planningGW] !== undefined)
          ? ftResult.perGW[planningGW]
          : ftResult.nextGWft;
        state.freeTransfersByGW[planningGW] = normalizeFreeTransfersValue(seedFT);
      } else {
        // FALLBACK: use extra_free_transfers from the picks response entry_history.
        // This field is present for completed GWs (total FTs = extra + 1).
        // It is absent for live/future GWs, so this path only fires when the
        // history endpoint failed AND we imported from a finished GW.
        const extraFT = json.entry_history?.extra_free_transfers;
        if (typeof extraFT === 'number') {
          let seedFT = extraFT + 1; // convert extra → total
          if (importedGW < planningGW) {
            const eventTransfers = json.entry_history?.event_transfers || 0;
            const importedChip = json.active_chip || null;
            if (importedChip === 'wildcard' || importedChip === 'freehit') {
              // WC/FH: no +1 rollover. Formula: max(1, seedFT - eventTransfers).
              // For WC (many transfers): typically gives 1.
              // For FH (event_transfers ≈ 0): preserves prevFTs.
              seedFT = Math.max(1, seedFT - eventTransfers);
            } else {
              seedFT = Math.min(5, Math.max(1, seedFT - eventTransfers) + 1);
            }
            for (let g = importedGW + 1; g < planningGW; g++) {
              seedFT = Math.min(5, seedFT + 1);
            }
          }
          state.freeTransfersByGW[planningGW] = normalizeFreeTransfersValue(seedFT);
        }
      }

      recomputeFreeTransfersFromGW(planningGW);

      // Save baseline state for Reset
      history.baseline = JSON.parse(JSON.stringify(state));
      history.undoStack = [];
      state.lastImportError = null;

      return json;
    } catch (e) {
      if ((e?.message || '').includes('Expected JSON')) {
        hadSchemaError = true;
      } else {
        hadNetworkError = true;
      }
    }
  }

  if (state.lastImportError?.category === 'invalid_team_id') return null;
  if (hadNetworkError) {
    setImportError('network', 'Failed to reach FPL API while loading picks.');
  } else if (hadSchemaError) {
    setImportError('schema', 'Unexpected picks payload while loading team.');
  } else if (hadProxyError) {
    setImportError('proxy', 'FPL picks endpoint returned server errors.');
  } else if (state.lastImportError) {
    // Preserve an earlier classified error (for example from /entry/{id}/).
  } else if (triedPicks > 0 && missingPicksCount === triedPicks && isPreDeadlineGW1Import(events, gwRequested, entrySummary)) {
    setImportError('private_pre_deadline', 'GW1 picks are private before the deadline.');
  } else if (triedPicks > 0 && missingPicksCount === triedPicks) {
    setImportError('no_picks', 'No picks available in candidate gameweeks.');
  } else {
    setImportError('unknown', 'Failed to load team.');
  }

  return null;
}
