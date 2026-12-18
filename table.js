// table.js - Player table render/filter - adding this to force a new deploy

import { state, loadFixtures } from './data.js';
import { shouldShowPlayerFlag } from './player-status-utils.js';
import { getResolvedFixturesForGW, isResolverReady, applyOverrides } from './fixture-resolver.js';
import { getBatchTransferInfo } from './team-operations.js';

let tableSort = {
  key: null,      // 'price' | 'points' | 'goals_scored' | 'assists' | 'clean_sheets' | 'bonus' | 'transfers_in_event' | 'transfers_out_event' | 'selected_by_percent' | 'defensive_contribution'
  dir: 'asc'      // 'asc' | 'desc'
};

const posNames = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };

// Price conversion factor (FPL API stores prices in tenths)
const PRICE_CONVERSION_FACTOR = 10;

// Team badge URL template
const TEAM_BADGE_URL_TEMPLATE = 'https://resources.premierleague.com/premierleague/badges/70/t{code}.png';

// Current stat selection - single column
let currentStatView = 'selected_by_percent';

const rankOwnershipKeys = new Set(['top_10k', 'top_50k', 'top_100k', 'top_500k', 'top_1m']);
let rankOwnershipData = null;
let rankOwnershipLoading = false;
let rankOwnershipError = '';

function currentSeason() {
  const firstEvent = state.bootstrap?.events?.find(event => event.id === 1);
  if (!firstEvent?.deadline_time) return null;
  const year = new Date(firstEvent.deadline_time).getUTCFullYear();
  return Number.isFinite(year) ? year : null;
}

function availableRankOwnership() {
  return rankOwnershipData?.season === currentSeason() ? rankOwnershipData : null;
}

function statValue(player, key) {
  if (!rankOwnershipKeys.has(key)) return player[key];
  const value = availableRankOwnership()?.players?.[player.id]?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function updateRankOwnershipStatus() {
  const status = document.getElementById('rankOwnershipStatus');
  if (!status) return;
  status.hidden = !rankOwnershipKeys.has(currentStatView);
  if (status.hidden) return;
  const data = availableRankOwnership();
  if (data) {
    status.textContent = `Estimated ownership from 5,000 squads — GW${data.gameweek} (${data.season}/${String(data.season + 1).slice(-2)} season).`;
  } else if (rankOwnershipLoading) {
    status.textContent = 'Loading rank-based ownership...';
  } else if (rankOwnershipError) {
    status.textContent = rankOwnershipError;
  } else {
    status.textContent = 'Rank-based ownership is not available for this season.';
  }
}

async function loadRankOwnership() {
  if (rankOwnershipLoading || availableRankOwnership()) return;
  rankOwnershipLoading = true;
  rankOwnershipError = '';
  updateRankOwnershipStatus();
  try {
    const response = await fetch('/ownership/latest.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!Number.isInteger(data.season) || !Number.isInteger(data.gameweek) ||
        data.gameweek < 1 || data.gameweek > 38 || data.sample_per_band !== 1000 ||
        !Array.isArray(data.band_populations) || data.band_populations.length !== 5 ||
        !data.band_populations.every(value => Number.isInteger(value) && value >= 1000) ||
        !data.players || typeof data.players !== 'object' || Array.isArray(data.players) ||
        Object.keys(data.players).length === 0 ||
        !Object.values(data.players).every(player => player && [...rankOwnershipKeys].every(key =>
          typeof player[key] === 'number' && Number.isFinite(player[key]) && player[key] >= 0 && player[key] <= 100
        ))) {
      throw new Error('Invalid ownership data');
    }
    rankOwnershipData = data;
  } catch (error) {
    console.error('Could not load rank-based ownership:', error);
    rankOwnershipError = 'Rank-based ownership is unavailable. Try again later.';
  } finally {
    rankOwnershipLoading = false;
    renderTable();
  }
}s' | 'clean_sheets' | 'bonus' | 'transfers_in_event' | 'transfers_out_event' | 'selected_by_percent' | 'defensive_contribution'

// Stat column configuration - single filterable column
const statConfig = {
  points: { key: 'total_points', label: 'Pts', tooltip: 'Total Points' },
  goals_scored: { key: 'goals_scored', label: 'G', tooltip: 'Goals' },
  assists: { key: 'assists', label: 'A', tooltip: 'Assists' },
  clean_sheets: { key: 'clean_sheets', label: 'CS', tooltip: 'Clean Sheets' },
  bonus: { key: 'bonus', label: 'Bns', tooltip: 'Bonus Points' },
  transfers_in_event: { key: 'transfers_in_event', label: 'TI', tooltip: 'Transfers In (round)' },
  transfers_out_event: { key: 'transfers_out_event', label: 'TO', tooltip: 'Transfers Out (round)' },
  selected_by_percent: { key: 'selected_by_percent', label: 'Own%', tooltip: 'Overall Ownership %' },
  top_10k: { key: 'top_10k', label: 'Own%', tooltip: 'Top 10K Ownership %' },
  top_50k: { key: 'top_50k', label: 'Own%', tooltip: 'Top 50K Ownership %' },
  top_100k: { key: 'top_100k', label: 'Own%', tooltip: 'Top 100K Ownership %' },
  top_500k: { key: 'top_500k', label: 'Own%', tooltip: 'Top 500K Ownership %' },
  top_1m: { key: 'top_1m', label: 'Own%', tooltip: 'Top 1M Ownership %' },
  form: { key: 'form', label: 'Form', tooltip: 'Recent Performance Score' },
  minutes: { key: 'minutes', label: 'Min', tooltip: 'Minutes Played' },
  goals_conceded: { key: 'goals_conceded', label: 'GC', tooltip: 'Goals Conceded' },
  yellow_cards: { key: 'yellow_cards', label: 'YC', tooltip: 'Yellow Cards' },
  red_cards: { key: 'red_cards', label: 'RC', tooltip: 'Red Cards' },
  saves: { key: 'saves', label: 'Sav', tooltip: 'Saves' },
  penalties_saved: { key: 'penalties_saved', label: 'PS', tooltip: 'Penalties Saved' },
  penalties_missed: { key: 'penalties_missed', label: 'PM', tooltip: 'Penalties Missed' },
  ict_index: { key: 'ict_index', label: 'ICT', tooltip: 'ICT Index' },
  points_per_game: { key: 'points_per_game', label: 'PPG', tooltip: 'Points per Game' },
  expected_goals: { key: 'expected_goals', label: 'xG', tooltip: 'Expected Goals' },
  expected_assists: { key: 'expected_assists', label: 'xA', tooltip: 'Expected Assists' },
  expected_goals_conceded: { key: 'expected_goals_conceded', label: 'xGC', tooltip: 'Expected Goals Conceded' },
  expected_goal_involvements: { key: 'expected_goal_involvements', label: 'xGI', tooltip: 'Expected Goal Involvements' },
  defensive_contribution: { key: 'defensive_contribution', label: 'DCs', tooltip: 'DEFCON Pts Awarded: 2pts per game with 10+ contributions (DEF) or 12+ (MID/FWD)' }
};

// Selected players (changed from single to multi-select)
window.selectedPlayerIds = window.selectedPlayerIds ?? [];

// Helper function to escape HTML attributes
function escapeHtml(text) {
  const map = {
    '"': '&quot;',
    "'": '&#39;',
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;'
  };
  return String(text).replace(/["'<>&]/g, m => map[m]);
}

// Helper function to get team badge URL
function getTeamBadgeUrl(teamCode) {
  return teamCode ? TEAM_BADGE_URL_TEMPLATE.replace('{code}', teamCode) : '';
}

// Helper function to format stat values
function formatStatValue(value, statKey) {
  if (value === null || value === undefined) {
    return '-';
  }
  
  // Format percentage values
  if (statKey === 'selected_by_percent' || rankOwnershipKeys.has(statKey)) {
    const numVal = parseFloat(value);
    return isNaN(numVal) ? '-' : numVal.toFixed(1) + '%';
  }
  
  // Format decimal values (form, ICT index, expected stats, points per game)
  if (statKey === 'form' || statKey === 'ict_index' || statKey === 'points_per_game' ||
      statKey === 'expected_goals' || statKey === 'expected_assists' || 
      statKey === 'expected_goals_conceded' || statKey === 'expected_goal_involvements') {
    const numVal = parseFloat(value);
    return isNaN(numVal) ? '-' : numVal.toFixed(1);
  }
  
  return String(value);
}

// Cache sort icons for performance
let sortIcons = null;
function getSortIcons() {
  if (!sortIcons) {
    sortIcons = {
      price: document.getElementById('sortPriceIcon')
    };
  }
  
  // Always update the stat icon since it changes with dropdown selection
  const statKey = currentStatView ? statConfig[currentStatView]?.key : null;
  if (statKey) {
    sortIcons[statKey] = document.getElementById('sortStatIcon');
  }
  
  return sortIcons;
}

/* ------------------------- FIXTURES (TABLE) -------------------------- */
// Cache fixtures per GW so typing in filters doesn't spam requests.
const fixturesByGW = new Map(); // gw -> fixtures[]
let fixturesLoadToken = 0;

function kickoffTimeValue(fx) {
  // kickoff_time is ISO string or null; null should sort last.
  if (!fx?.kickoff_time) return Number.POSITIVE_INFINITY;
  const t = Date.parse(fx.kickoff_time);
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
}

// Pre-compiled regex for efficient character replacement in search
// Build a single regex pattern from all character mappings
const searchCharMap = {
  'ø': 'o', 'Ø': 'O',
  'å': 'a', 'Å': 'A',
  'æ': 'ae', 'Æ': 'AE',
  'é': 'e', 'É': 'E',
  'è': 'e', 'È': 'E',
  'ê': 'e', 'Ê': 'E',
  'ë': 'e', 'Ë': 'E',
  'á': 'a', 'Á': 'A',
  'à': 'a', 'À': 'A',
  'â': 'a', 'Â': 'A',
  'ä': 'a', 'Ä': 'A',
  'ã': 'a', 'Ã': 'A',
  'í': 'i', 'Í': 'I',
  'ì': 'i', 'Ì': 'I',
  'î': 'i', 'Î': 'I',
  'ï': 'i', 'Ï': 'I',
  'ó': 'o', 'Ó': 'O',
  'ò': 'o', 'Ò': 'O',
  'ô': 'o', 'Ô': 'O',
  'ö': 'o', 'Ö': 'O',
  'õ': 'o', 'Õ': 'O',
  'ú': 'u', 'Ú': 'U',
  'ù': 'u', 'Ù': 'U',
  'û': 'u', 'Û': 'U',
  'ü': 'u', 'Ü': 'U',
  'ý': 'y', 'Ý': 'Y',
  'ÿ': 'y', 'Ÿ': 'Y',
  'ñ': 'n', 'Ñ': 'N',
  'ç': 'c', 'Ç': 'C',
  'ß': 'ss',
  'ð': 'd', 'Ð': 'D',
  'þ': 'th', 'Þ': 'TH'
};

// Pre-compile regex pattern for performance (used on every keystroke)
const searchCharPattern = new RegExp('[' + Object.keys(searchCharMap).join('') + ']', 'g');

/**
 * Normalizes a string for search matching, handling both ASCII and non-ASCII characters.
 * Enables searching "Odegaard" to find "Ødegaard", "Haaland" to find "Haaland", etc.
 * 
 * @param {string} s - The string to normalize
 * @returns {string} - Normalized lowercase string with diacritics removed
 */
function foldForSearch(s) {
  let str = (s || '').toString();
  
  // Replace common non-ASCII characters using pre-compiled regex
  str = str.replace(searchCharPattern, (match) => searchCharMap[match] || match);
  
  // Then normalize and remove any remaining combining diacritics
  str = str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  
  return str.toLowerCase().trim();
}

function allFixturesForTeamInGW(teamId, fixtures) {
  if (!Array.isArray(fixtures) || fixtures.length === 0) return [];
  const matches = fixtures.filter((f) => f && (f.team_h === teamId || f.team_a === teamId));
  matches.sort((a, b) => kickoffTimeValue(a) - kickoffTimeValue(b));
  return matches;
}

function getTeamShortName(teamId) {
  const t = state.teams.find((x) => x.id === teamId);
  return t ? (t.short_name || t.shortname || t.name) : '';
}

function formatOpponent(teamId, fixture) {
  if (!fixture) return '--';
  const isHome = fixture.team_h === teamId;
  const oppId = isHome ? fixture.team_a : fixture.team_h;
  const opp = getTeamShortName(oppId) || '???';
  return `${opp} (${isHome ? 'H' : 'A'})`;
}

function getNextFixturesForTeam(teamId, startGW, count = 4) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const gw = startGW + i;
    if (!fixturesByGW.has(gw)) {
      out.push('--');
      continue;
    }
    const list = fixturesByGW.get(gw);
    const matches = allFixturesForTeamInGW(teamId, list);
    if (matches.length === 0) {
      out.push('--');
      continue;
    }
    out.push(matches.map((fx) => formatOpponent(teamId, fx)).join(' + '));
  }
  return out;
}

function ensureFixturesForTable() {
  const token = ++fixturesLoadToken;
  const start = state.viewingGW;
  const needed = [start, start + 1, start + 2, start + 3]; // Next 4

  // If the resolver cache is already populated (built by fixtures.js on startup),
  // fill missing GWs directly from it without additional network requests.
  if (isResolverReady()) {
    let filled = false;
    for (const gw of needed) {
      if (!fixturesByGW.has(gw)) {
        const resolved = getResolvedFixturesForGW(gw);
        fixturesByGW.set(gw, resolved || []);
        filled = true;
      }
    }
    if (filled) renderTable();
    return;
  }

  const missing = needed.filter((gw) => !fixturesByGW.has(gw));
  if (missing.length === 0) return;

  Promise.all(
    missing.map((gw) =>
      loadFixtures(gw)
        .then((fx) => fixturesByGW.set(gw, Array.isArray(fx) ? fx : []))
        .catch(() => fixturesByGW.set(gw, []))
    )
  ).then(() => {
    if (token !== fixturesLoadToken) return;
    renderTable(); // Re-render once fixtures arrive
  });
}

/* ------------------------- TABLE RENDER -------------------------- */

export function renderTable() {
  ensureFixturesForTable();

  const tbody = document.getElementById('tableBody');
  if (!tbody) return;
  
  // Initialize once the clubs have loaded
  if (isFirstRender && state.teams.length > 0) {
    initializeStatColumns();
    populateTeamFilter();
    isFirstRender = false;
    // Initialize price slider track fill without triggering renderTable
    updatePriceSliderTrack();
  }
  updateRankOwnershipStatus();
  
  const batchInfo = getBatchTransferInfo();
  const allowedPositions = new Set(
    batchInfo.removedPlayers.map(player => player.elementType)
  );
  const restrictPositions = batchInfo.isActive && batchInfo.removedCount > 0;

  const squad = state.plan[state.viewingGW];
  const ownedPlayerIds = new Set(
    [...(squad?.starting || []), ...(squad?.bench || [])].map(player => player.id)
  );

  const positionSelect = document.getElementById('filterPos');
  if (
    restrictPositions &&
    positionSelect?.value &&
    ![...allowedPositions].some(position => posNames[position] === positionSelect.value)
  ) {
    positionSelect.value = '';
  }

  const search = foldForSearch(document.getElementById('searchName')?.value || '');
  const posFilter = positionSelect?.value || '';
  const teamFilter = document.getElementById('filterTeam')?.value || '';
  const minPrice = parseFloat(document.getElementById('priceSliderMin')?.value ?? 0);
  const maxPrice = parseFloat(document.getElementById('priceSliderMax')?.value ?? 20);

  let filtered = state.elements.filter((player) => {
    const matchesSearch = foldForSearch(player.web_name || '').includes(search);
    const matchesPos =
      (!restrictPositions || allowedPositions.has(player.element_type)) &&
      (!posFilter || posNames[player.element_type] === posFilter);
    const matchesTeam = !teamFilter || String(player.team) === teamFilter;
    
    // Price filtering
    const playerPrice = player.now_cost / PRICE_CONVERSION_FACTOR;
    const matchesMinPrice = playerPrice >= minPrice;
    const matchesMaxPrice = playerPrice <= maxPrice;
    
    return matchesSearch && matchesPos && matchesTeam && matchesMinPrice && matchesMaxPrice;
  });

  // -------- SORTING --------
  if (tableSort.key) {
    const dir = tableSort.dir === 'asc' ? 1 : -1;

    filtered = filtered.slice().sort((a, b) => {
      if (tableSort.key === 'price') {
        return dir * ((a.now_cost / 10) - (b.now_cost / 10));
      }

      // Handle stat columns
      const parseStatValue = (val) => {
        if (val == null) return 0;
        const num = parseFloat(val);
        return isNaN(num) ? 0 : num;
      };
      const aRaw = statValue(a, tableSort.key);
      const bRaw = statValue(b, tableSort.key);
      if (rankOwnershipKeys.has(tableSort.key)) {
        if (aRaw === null && bRaw === null) return 0;
        if (aRaw === null) return 1;
        if (bRaw === null) return -1;
      }
      const aVal = parseStatValue(aRaw);
      const bVal = parseStatValue(bRaw);
      return dir * (aVal - bVal);
    });
  }

  // Get current stat column configuration
  const statCol = statConfig[currentStatView] || statConfig.points;

  // -------- RENDER --------
  tbody.innerHTML = filtered
    .map((player) => {

      // Status flag — drives info button colour and name suffix
      let infoBtnStatusClass = '';
      let nameChanceSuffix = '';
      
      // Pass events array for date-based suspension parsing
      const events = state.bootstrap?.events || [];
      if (shouldShowPlayerFlag(player, state.viewingGW, state.currentGW, events)) {
        const isDoubtful = player.status === 'd';
        
        if (isDoubtful) {
          infoBtnStatusClass = 'status-yellow';
          const chanceOfPlaying = state.viewingGW === state.currentGW 
            ? player.chance_of_playing_this_round 
            : state.viewingGW === state.currentGW + 1 
              ? player.chance_of_playing_next_round 
              : null;
          
          let chanceText = '50';
          if (chanceOfPlaying !== null && chanceOfPlaying !== undefined) {
            if (chanceOfPlaying <= 25) chanceText = '25';
            else if (chanceOfPlaying <= 50) chanceText = '50';
            else chanceText = '75';
          }
          nameChanceSuffix = ` (${chanceText}%)`;
        } else {
          infoBtnStatusClass = 'status-red';
          nameChanceSuffix = ' (0%)';
        }
      }

      // Get stat value for the single filterable column
      const formattedStat = formatStatValue(statValue(player, statCol.key), statCol.key);

      // Get team badge for club column
      const team = state.teams.find(t => t.id === player.team);
      const teamCode = team ? team.code : '';
      const teamName = team ? team.name : 'Unknown';
      const teamNameEscaped = escapeHtml(teamName);
      const playerNameEscaped = escapeHtml(player.web_name);
      const badgeUrl = getTeamBadgeUrl(teamCode);
      
      // Only render badge img if URL is available
      const badgeHtml = badgeUrl 
        ? `<img class="club-badge" src="${badgeUrl}" alt="${teamNameEscaped}" title="${teamNameEscaped}" />`
        : '';
      const isOwned = ownedPlayerIds.has(player.id);

      return `
        <tr data-player-id="${player.id}"
            class="${isOwned ? 'owned' : window.selectedPlayerIds.includes(player.id) ? 'selected' : ''}"
            ${isOwned ? 'title="Already in your squad"' : ''}>
          <td class="info-cell">
            <button class="info-btn${infoBtnStatusClass ? ` ${infoBtnStatusClass}` : ''}" onclick="showPlayerInfo(event, ${player.id})" title="View player stats">i</button>
          </td>
          <td class="club-cell">${badgeHtml}</td>
          <td class="name-cell" ${isOwned ? '' : `onclick="selectPlayer(event, ${player.id})"`}>${playerNameEscaped}${nameChanceSuffix}</td>
          <td>${(player.now_cost / 10).toFixed(1)}</td>
          <td class="stat-col-cell">${formattedStat}</td>
        </tr>
      `;
    })
    .join('');

  // Update sort icons after rendering
  updateSortIcons();
}

export function populateFilters() {
  // Filters are now populated dynamically in renderTable
}

function populateTeamFilter() {
  const teamSelect = document.getElementById('filterTeam');
  if (!teamSelect || !state.teams) return;

  // Sort teams alphabetically by name
  const sortedTeams = [...state.teams].sort((a, b) => 
    (a.name || '').localeCompare(b.name || '')
  );

  // Clear existing options except the first "All Clubs"
  teamSelect.innerHTML = '<option value="">All Clubs</option>';

  // Add team options
  sortedTeams.forEach(team => {
    const option = document.createElement('option');
    option.value = String(team.id);
    option.textContent = team.name;
    teamSelect.appendChild(option);
  });
}

window.selectPlayer = function (ev, id) {
  if (ev) ev.stopPropagation();
  window.selectedPlayerIds = [id];
  if (typeof window.addSelectedToSquad === 'function') {
    window.addSelectedToSquad();
  }
};

// Expose for inline handlers
window.renderTable = renderTable;
window.populateFilters = populateFilters;

// Private helper: update the price slider track fill CSS variables
function updatePriceSliderTrack() {
  const minEl = document.getElementById('priceSliderMin');
  const maxEl = document.getElementById('priceSliderMax');
  if (!minEl || !maxEl) return;
  const range = parseFloat(minEl.max) - parseFloat(minEl.min);
  const leftPct = ((parseFloat(minEl.value) - parseFloat(minEl.min)) / range) * 100;
  const rightPct = ((parseFloat(maxEl.max) - parseFloat(maxEl.value)) / range) * 100;
  const track = minEl.closest('.price-range-track');
  if (track) {
    track.style.setProperty('--range-left', leftPct + '%');
    track.style.setProperty('--range-right', rightPct + '%');
  }
}

// Price slider dual-thumb update
window.updatePriceSlider = function () {
  const minEl = document.getElementById('priceSliderMin');
  const maxEl = document.getElementById('priceSliderMax');
  const label = document.getElementById('priceRangeLabel');
  if (!minEl || !maxEl) return;

  let minVal = parseFloat(minEl.value);
  let maxVal = parseFloat(maxEl.value);

  // Prevent thumbs crossing
  if (minVal > maxVal) {
    if (document.activeElement === minEl) {
      minEl.value = maxVal;
      minVal = maxVal;
    } else {
      maxEl.value = minVal;
      maxVal = minVal;
    }
  }

  if (label) {
    label.textContent = `£${minVal.toFixed(1)}m – £${maxVal.toFixed(1)}m`;
  }

  updatePriceSliderTrack();

  renderTable();
};

// Make the full slider track tappable/clickable, not just the thumb circles.
// Attaches touch and click handlers to the track container so that touching
// anywhere moves the nearest thumb to that position.
function initPriceSliderTouch() {
  const track = document.querySelector('.price-range-track');
  if (!track) return;

  function valueFromClientX(clientX) {
    const rect = track.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const minEl = document.getElementById('priceSliderMin');
    const sliderMin = parseFloat(minEl.min);
    const sliderMax = parseFloat(minEl.max);
    const step = parseFloat(minEl.step) || 0.1;
    const raw = sliderMin + pct * (sliderMax - sliderMin);
    return Math.round(raw / step) * step;
  }

  function moveNearestThumb(clientX) {
    const minEl = document.getElementById('priceSliderMin');
    const maxEl = document.getElementById('priceSliderMax');
    if (!minEl || !maxEl) return null;
    const value = valueFromClientX(clientX);
    const minVal = parseFloat(minEl.value);
    const maxVal = parseFloat(maxEl.value);
    const moveMin = Math.abs(value - minVal) <= Math.abs(value - maxVal);
    if (moveMin) {
      minEl.value = Math.min(value, maxVal);
    } else {
      maxEl.value = Math.max(value, minVal);
    }
    window.updatePriceSlider();
    return moveMin ? minEl : maxEl;
  }

  let touchActiveSlider = null;

  track.addEventListener('touchstart', function (e) {
    touchActiveSlider = moveNearestThumb(e.touches[0].clientX);
    e.preventDefault(); // stop page scroll while adjusting slider
  }, { passive: false });

  track.addEventListener('touchmove', function (e) {
    if (!touchActiveSlider) return;
    e.preventDefault();
    const minEl = document.getElementById('priceSliderMin');
    const maxEl = document.getElementById('priceSliderMax');
    const value = valueFromClientX(e.touches[0].clientX);
    if (touchActiveSlider === minEl) {
      minEl.value = Math.min(value, parseFloat(maxEl.value));
    } else {
      maxEl.value = Math.max(value, parseFloat(minEl.value));
    }
    window.updatePriceSlider();
  }, { passive: false });

  track.addEventListener('touchend', function () {
    touchActiveSlider = null;
  });

  // Also let mouse users click anywhere on the track
  track.addEventListener('click', function (e) {
    moveNearestThumb(e.clientX);
  });
}

window.sortTable = function (key) {
  if (tableSort.key === key) {
    // Toggle direction
    tableSort.dir = tableSort.dir === 'asc' ? 'desc' : 'asc';
  } else {
    tableSort.key = key;
    // Default to descending (highest first) for numeric columns
    tableSort.dir = 'desc';
  }

  updateSortIcons();
  renderTable();
};

// Set default sort to points (descending) - called after team import
export function setDefaultSort() {
  tableSort.key = 'total_points';
  tableSort.dir = 'desc'; // Descending so highest points first
  updateSortIcons();
  renderTable();
}

function updateSortIcons() {
  const icons = getSortIcons();

  // Default: show neutral arrows for all sortable columns
  Object.values(icons).forEach(icon => {
    if (icon) icon.textContent = '⇅';
  });

  // Set active icon for sorted column
  if (tableSort.key && icons[tableSort.key]) {
    const arrow = tableSort.dir === 'asc' ? '▲' : '▼';
    icons[tableSort.key].textContent = arrow;
  }
}

// Update stat columns based on dropdown selection
window.updateStatColumns = function () {
  // Automatically sort by the selected stat column (highest to lowest)
  const statSelect = document.getElementById('statSelect');
  if (statSelect) {
    const selectedStat = statSelect.value || 'points';
    const statCol = statConfig[selectedStat] || statConfig.points;
    
    // Set the sort to the selected stat column in descending order (highest first)
    tableSort.key = statCol.key;
    tableSort.dir = 'desc';
  }
  
  initializeStatColumns();
  if (rankOwnershipKeys.has(currentStatView)) loadRankOwnership();
  
  // Re-render table with new columns and sorting
  renderTable();
  
  // Update sort icons after rendering
  updateSortIcons();
};

/* ---- Player Info Modal helpers ---- */

// In-memory cache so repeated opens don't re-fetch
const playerSummaryCache = new Map();

async function fetchPlayerSummary(playerId) {
  if (playerSummaryCache.has(playerId)) {
    return playerSummaryCache.get(playerId);
  }
  const res = await fetch(`/api/fpl/element-summary/${playerId}/`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  playerSummaryCache.set(playerId, data);
  return data;
}

// Module-level state for the match history filter (retained across renders)
let pimFilter = 'all'; // 'all' | 'home' | 'away'
let pimHistoryRows = [];
let pimElementType = 0;

// Compute raw defensive contributions and DEFCON points for a single match row
function computeMatchRawDC(row, elementType) {
  if (elementType === 1) return 0;

  const cbi = row.clearances_blocks_interceptions ?? 0;
  const tackles = row.tackles ?? 0;
  const recoveries = row.recoveries ?? 0;
  const cbit = cbi + tackles;

  // DEF use CBI + tackles; MID/FWD also count recoveries.
  return elementType === 2 ? cbit : cbit + recoveries;
}

function computeMatchDC(row, elementType) {
  const rawDc = computeMatchRawDC(row, elementType);
  const threshold = elementType === 2 ? 10 : 12;
  return rawDc >= threshold ? 2 : 0;
}

// Format score from the player's perspective
function formatScore(wasHome, teamHScore, teamAScore) {
  if (teamHScore === null || teamAScore === null) return '–';
  return wasHome ? `${teamHScore}–${teamAScore}` : `${teamAScore}–${teamHScore}`;
}

// Build status colour class and label from player.status field
function getPlayerStatusInfo(player) {
  const status = player.status || 'a';
  const labelMap = { a: 'Available', d: 'Doubtful', u: 'Unavailable', i: 'Injured', s: 'Suspended', n: 'Not Available' };
  const colorMap = { a: 'success', d: 'warning', u: 'error', i: 'error', s: 'error', n: 'muted' };
  const label = labelMap[status] || 'Unknown';
  const colorClass = colorMap[status] || 'muted';

  let chanceHtml = '';
  if (status === 'd' || status === 'u' || status === 'i') {
    const chance = player.chance_of_playing_next_round;
    if (chance !== null && chance !== undefined) {
      chanceHtml = `<span class="pim-chance">${chance}% chance next GW</span>`;
    }
  }

  const newsHtml = player.news
    ? `<p class="pim-news-text">${escapeHtml(player.news)}</p>`
    : '';

  return `<span class="pim-status-dot pim-status-dot--${colorClass}"></span>
    <span class="pim-status-label">${label}</span>
    ${chanceHtml}
    ${newsHtml}`;
}

// Build the instantly-rendered modal shell (header + status icon only)
function buildPlayerInfoShell(player, team) {
  const teamNameEscaped = escapeHtml(team ? team.name : 'Unknown');
  const teamCode = team ? team.code : '';
  const playerNameEscaped = escapeHtml(player.web_name);

  return `
    <div class="player-info-content">
      <button class="player-info-close" onclick="closePlayerInfo()">×</button>

      <div class="player-info-header">
        <img src="${getTeamBadgeUrl(teamCode)}" class="player-info-badge" alt="${teamNameEscaped}">
        <div class="player-info-title">
          <div class="pim-title-row">
            <h2>${playerNameEscaped}</h2>
            <button class="pim-status-btn" onclick="pimToggleStatus()" title="Player availability" aria-label="Toggle player status">ℹ</button>
          </div>
          <p>${teamNameEscaped} • ${posNames[player.element_type]}</p>
        </div>
      </div>

      <div id="pim-status-panel" class="pim-status-panel" hidden>
        ${getPlayerStatusInfo(player)}
      </div>

      <div id="pim-dynamic-sections">
        <div class="pim-loading">Loading fixtures &amp; match history…</div>
      </div>
    </div>`;
}

// Toggle the status/news panel when the ℹ icon is pressed
window.pimToggleStatus = function () {
  const panel = document.getElementById('pim-status-panel');
  if (panel) panel.hidden = !panel.hidden;
};

// Build the fixture chip strip (visual scrollable chips with badge, H/A colour, blank/DGW)
function buildFixtureChipsHtml(fixtures) {
  // Get upcoming GWs from bootstrap events (not finished, not current)
  const upcomingGWs = (state.bootstrap?.events || [])
    .filter(e => !e.finished && !e.is_current)
    .sort((a, b) => a.id - b.id)
    .slice(0, 5)
    .map(e => e.id);

  if (!upcomingGWs.length) {
    return '<p class="pim-empty">No upcoming fixtures available.</p>';
  }

  // Index the player's fixtures by GW
  const gwMap = new Map();
  for (const f of (fixtures || [])) {
    if (f.event != null) {
      const arr = gwMap.get(f.event) || [];
      arr.push(f);
      gwMap.set(f.event, arr);
    }
  }

  const chips = upcomingGWs.flatMap(gw => {
    const gwFxs = gwMap.get(gw);
    if (!gwFxs || !gwFxs.length) {
      // Blank GW
      return [`<div class="pim-fix-chip pim-fix-chip--blank" title="GW${gw}: Blank">
        <div class="pim-fix-chip__top"><span class="pim-fix-chip__gw-top">GW${gw}</span></div>
        <div class="pim-fix-chip__bot"><span class="pim-fix-chip__blank-label">Blank</span></div>
      </div>`];
    }
    const isDGW = gwFxs.length > 1;
    return gwFxs.map(fx => {
      // element-summary fixtures use team_h/team_a/is_home, NOT opponent_team
      const oppTeamId = fx.is_home ? fx.team_a : fx.team_h;
      const oppTeam = state.teams.find(t => t.id === oppTeamId);
      const abbr = escapeHtml(oppTeam ? (oppTeam.short_name || oppTeam.name) : '???');
      const teamCode = oppTeam ? oppTeam.code : '';
      const venue = fx.is_home ? 'H' : 'A';
      const badgeHtml = teamCode
        ? `<img class="pim-fix-chip__badge" src="https://resources.premierleague.com/premierleague/badges/t${teamCode}.png" alt="${abbr}" width="16" height="16" loading="lazy">`
        : '';
      const isOverride = !!fx._override;
      const overrideClass = isOverride ? ' pim-fix-chip--override' : '';
      const overrideDot = isOverride
        ? `<span class="pim-fix-chip__override-dot" title="Official override: GW${fx._override.original_event} → GW${fx.event}${fx._override.notes ? ' — ' + fx._override.notes : ''}"></span>`
        : '';
      const overrideTitle = isOverride
        ? `GW${gw}: ${abbr} (${venue})${isDGW ? ' — DGW' : ''} ⚡ Official override`
        : `GW${gw}: ${abbr} (${venue})${isDGW ? ' — DGW' : ''}`;
      return `<div class="pim-fix-chip${isDGW ? ' pim-fix-chip--dgw' : ''}${overrideClass}" title="${overrideTitle}">
        <div class="pim-fix-chip__top">${badgeHtml}<span class="pim-fix-chip__opp">${abbr}</span>${overrideDot}</div>
        <div class="pim-fix-chip__bot"><span class="pim-fix-chip__gw">GW${gw}</span><span class="pim-fix-chip__venue pim-fix-chip__venue--${venue.toLowerCase()}">${venue}</span></div>
      </div>`;
    });
  });

  return `<div class="pim-fix-strip">${chips.join('')}</div>`;
}

// Compact helper: parse a nullable float value to a fixed-decimal string
function fmtDec(value, decimals = 2) {
  return parseFloat(String(value ?? '0')).toFixed(decimals);
}

// Build the match history table body for the current filter
function buildMatchHistoryTableRows(rows, elementType) {
  const isGK = elementType === 1;
  let hasXg = false;
  let hasXa = false;
  for (const h of rows) {
    if (h.expected_goals !== undefined) hasXg = true;
    if (h.expected_assists !== undefined) hasXa = true;
    if (hasXg && hasXa) break;
  }

  // Newest first
  const sorted = [...rows].sort((a, b) => b.round - a.round);

  const tableRows = sorted.map(h => {
    const oppName = escapeHtml(getTeamShortName(h.opponent_team) || '???');
    const venue = h.was_home ? 'H' : 'A';
    const score = formatScore(h.was_home, h.team_h_score, h.team_a_score);
    const pts = h.total_points ?? 0;
    const ptsCls = pts >= 9 ? 'pim-pts--high' : (pts <= 1 ? 'pim-pts--low' : '');
    const rawDc = computeMatchRawDC(h, elementType);
    const dc = computeMatchDC(h, elementType);
    const gcVal = h.goals_conceded ?? 0;
    const xgcVal = fmtDec(h.expected_goals_conceded);
    const gVal = h.goals_scored ?? 0;
    const aVal = h.assists ?? 0;
    const gBadge = gVal > 0 ? `<span class="pim-dc-badge">${gVal}</span>` : '0';
    const aBadge = aVal > 0 ? `<span class="pim-dc-badge">${aVal}</span>` : '0';

    const posCells = isGK
      ? `<td>${h.minutes}</td>
         <td class="pim-pts ${ptsCls}">${pts}</td>
         <td>${gcVal}</td>
         <td>${xgcVal}</td>
         <td>${h.saves ?? 0}</td>
         <td>${h.penalties_saved ?? 0}</td>
         <td>${h.bonus ?? 0}</td>
         <td>${h.yellow_cards ?? 0}</td>
         <td>${h.red_cards ?? 0}</td>
         <td>${gBadge}</td>
         <td>${aBadge}</td>
         <td>${h.own_goals ?? 0}</td>`
      : `<td>${h.minutes}</td>
         <td class="pim-pts ${ptsCls}">${pts}</td>
         <td>${gBadge}</td>
         <td>${aBadge}</td>
         <td>${dc > 0 ? `<span class="pim-dc-badge">${dc}</span>` : '0'}</td>
         <td>${rawDc}</td>
         <td>${h.bonus ?? 0}</td>
         ${hasXg ? `<td>${fmtDec(h.expected_goals)}</td><td>${fmtDec(h.expected_assists)}</td>` : ''}
         <td>${gcVal}</td>
         <td>${xgcVal}</td>
         <td>${h.yellow_cards ?? 0}</td>
         <td>${h.red_cards ?? 0}</td>
         <td>${h.own_goals ?? 0}</td>`;

    return `<tr>
      <td class="pim-col-gw">${h.round}</td>
      <td class="pim-col-opp"><span class="pim-opp-name">${oppName} (${venue})</span></td>
      <td class="pim-col-res">${score}</td>
      ${posCells}
    </tr>`;
  }).join('');

  const thead = isGK
    ? `<thead><tr>
        <th title="Gameweek">GW</th>
        <th title="Opponent">Opp</th>
        <th title="Result">Res</th>
        <th title="Minutes">Mins</th>
        <th title="Total Points">Pts</th>
        <th title="Goals Conceded">GC</th>
        <th title="xGoals Conceded">xGC</th>
        <th title="Saves">Svs</th>
        <th title="Penalties Saved">PenSv</th>
        <th title="Bonus">Bon</th>
        <th title="Yellow Cards">YC</th>
        <th title="Red Cards">RC</th>
        <th title="Goals">G</th>
        <th title="Assists">A</th>
        <th title="Own Goals">OG</th>
      </tr></thead>`
    : `<thead><tr>
        <th title="Gameweek">GW</th>
        <th title="Opponent">Opp</th>
        <th title="Result">Res</th>
        <th title="Minutes">Mins</th>
        <th title="Total Points">Pts</th>
        <th title="Goals">G</th>
        <th title="Assists">A</th>
        <th title="DEFCON Points Awarded">DC</th>
        <th title="Raw defensive contributions used for DEFCON scoring (CBI + tackles; recoveries also count for MID/FWD)">CBITr</th>
        <th title="Bonus">Bon</th>
        ${hasXg ? '<th title="Expected Goals">xG</th><th title="Expected Assists">xA</th>' : ''}
        <th title="Goals Conceded">GC</th>
        <th title="xGoals Conceded">xGC</th>
        <th title="Yellow Cards">YC</th>
        <th title="Red Cards">RC</th>
        <th title="Own Goals">OG</th>
      </tr></thead>`;

  return `${thead}<tbody>${tableRows}</tbody>`;
}

// Re-render only the table tbody when the filter changes (called from onclick)
window.pimSetFilter = function (filter) {
  pimFilter = filter;
  // Update button active states
  document.querySelectorAll('.pim-filter-btn').forEach(btn => {
    const active = btn.dataset.filter === filter;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  // Re-render table
  const wrap = document.getElementById('pim-history-table-wrap');
  if (!wrap) return;
  const filteredRows = pimFilter === 'home'
    ? pimHistoryRows.filter(r => r.was_home === true)
    : pimFilter === 'away'
      ? pimHistoryRows.filter(r => r.was_home === false)
      : pimHistoryRows;
  if (!filteredRows.length) {
    wrap.innerHTML = '<p class="pim-empty">No matches for the selected filter.</p>';
    return;
  }
  wrap.innerHTML = `<div class="pim-table-wrap"><table class="pim-table pim-table--history">${buildMatchHistoryTableRows(filteredRows, pimElementType)}</table></div>`;
};

// Show player info modal
window.showPlayerInfo = function (ev, playerId) {
  if (ev) {
    ev.stopPropagation();
    ev.preventDefault();
  }

  const player = state.elements.find(p => p.id === playerId);
  if (!player) return;

  const team = state.teams.find(t => t.id === player.team);

  // Reset filter state for this new player
  pimFilter = 'all';
  pimHistoryRows = [];
  pimElementType = player.element_type;

  // Create modal if it doesn't exist
  let modal = document.getElementById('playerInfoModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'playerInfoModal';
    modal.className = 'player-info-modal';
    document.body.appendChild(modal);
  }

  // Render shell with loading placeholder immediately
  modal.innerHTML = buildPlayerInfoShell(player, team);
  modal.classList.add('open');

  // Close on backdrop click
  modal.onclick = function (e) {
    if (e.target === modal) closePlayerInfo();
  };

  // Fetch and render dynamic sections
  fetchPlayerSummary(playerId)
    .then(data => {
      const dynamicEl = modal.querySelector('#pim-dynamic-sections');
      if (!dynamicEl) return;

      pimHistoryRows = data.history || [];
      pimElementType = player.element_type;

      const fixtureChipsHtml = buildFixtureChipsHtml(applyOverrides(data.fixtures || []));
      const filteredRows = pimHistoryRows; // 'all' on open
      const historyTableContent = filteredRows.length
        ? `<div class="pim-table-wrap"><table class="pim-table pim-table--history">${buildMatchHistoryTableRows(filteredRows, pimElementType)}</table></div>`
        : '<p class="pim-empty">No match history available.</p>';

      const historyCount = pimHistoryRows.length;

      dynamicEl.innerHTML = `
        <div class="player-info-section">
          <h3>Next Fixtures</h3>
          ${fixtureChipsHtml}
        </div>
        <div class="player-info-section">
          <div class="pim-section-header">
            <h3>Match History <span class="pim-history-count">${historyCount}</span></h3>
            <div class="pim-filter-group" role="group" aria-label="Venue filter">
              <button class="pim-filter-btn is-active" data-filter="all" aria-pressed="true" onclick="pimSetFilter('all')">All</button>
              <button class="pim-filter-btn" data-filter="home" aria-pressed="false" onclick="pimSetFilter('home')">Home</button>
              <button class="pim-filter-btn" data-filter="away" aria-pressed="false" onclick="pimSetFilter('away')">Away</button>
            </div>
          </div>
          <div id="pim-history-table-wrap">
            ${historyTableContent}
          </div>
        </div>`;
    })
    .catch(() => {
      const dynamicEl = modal.querySelector('#pim-dynamic-sections');
      if (dynamicEl) {
        dynamicEl.innerHTML = '<p class="pim-error">Could not load fixture &amp; match data.</p>';
      }
    });
};

window.closePlayerInfo = function () {
  const modal = document.getElementById('playerInfoModal');
  if (modal) {
    modal.classList.remove('open');
    modal.onclick = null;
  }
};

// Initialize stat columns after table headers are rendered
function initializeStatColumns() {
  const statSelect = document.getElementById('statSelect');
  if (!statSelect) return;
  
  currentStatView = statSelect.value || 'points';
  
  // Update table header with safe HTML escaping for single filterable column
  const statCol = statConfig[currentStatView] || statConfig.points;
  const colHeader = document.getElementById('statColHeader');
  
  if (colHeader) {
    const escapedKey = escapeHtml(statCol.key);
    const escapedLabel = escapeHtml(statCol.label);
    const escapedTooltip = escapeHtml(statCol.tooltip);
    colHeader.innerHTML = `<span onclick="sortTable('${escapedKey}')" class="th-sortable" style="cursor: pointer;" title="${escapedTooltip}">${escapedLabel} <span id="sortStatIcon">⇅</span></span>`;
    
    // Auto-size column width to fit the label (header is the widest thing in this column)
    const labelPx = Math.max(46, statCol.label.length * 8 + 28);
    colHeader.style.width = labelPx + 'px';
    colHeader.style.minWidth = labelPx + 'px';
  }
}

// Call initialization on first render
let isFirstRender = true;

// Attach price-slider touch/click support once DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPriceSliderTouch);
} else {
  initPriceSliderTouch();
}

