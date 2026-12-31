// fixture-planner.js
// Fixture Planner modal: team × gameweek matrix with FDR colour coding,
// GW hide/show capability, and N-week sorting by overall / attack / defence.

import { state } from './data.js';
import { getResolvedFixturesMap } from './fixture-resolver.js';
import { MAX_GAMEWEEK } from './constants.js';
import { loadFixtureXg } from './fixture-xg.js';
import {
  buildFixtureModel,
  projectFixture,
  getColourScale,
  getDifficulty,
  formatValue,
  rankTeams,
} from './fixture-model.js';

// ─────────────────────────────────────────────
//  Module state
// ─────────────────────────────────────────────

let plannerHiddenGWs = new Set();
let plannerSortMode = 'overall'; // 'overall' | 'attack' | 'defence'
let plannerNWeeks = 6;
let plannerStartGW = null;
let fixtureXg = null;
let fixtureXgMessage = 'Loading xG data...';
let fixtureXgRequest = 0;

// ─────────────────────────────────────────────
//  Public window API
// ─────────────────────────────────────────────

/**
 * Open the fixture planner modal.
 * @param {number} [startGW] - The first gameweek to display. Defaults to state.viewingGW.
 */
window.openFixturePlanner = function (startGW) {
  const modal = document.getElementById('fixturePlannerModal');
  if (!modal) return;

  // Reset hidden GWs each time the modal is opened fresh
  plannerHiddenGWs = new Set();

  // Determine starting GW
  const events = state.bootstrap?.events || [];
  const next = events.find(e => e.is_next)?.id;
  const current = events.find(e => e.is_current)?.id;
  plannerStartGW = startGW || next || current || state.currentGW || 1;
  modal.classList.add('open');

  const requestId = ++fixtureXgRequest;
  fixtureXg = null;
  fixtureXgMessage = 'Loading xG data...';
  renderFixturePlanner();

  const fixturesByGW = getResolvedFixturesMap();

  if (fixturesByGW && state.teams?.length) {
    loadFixtureXg(fixturesByGW, state.teams).then(result => {
      if (requestId !== fixtureXgRequest) return;

      fixtureXg = result.values;
      fixtureXgMessage = result.message;
      renderFixturePlanner();
    });
  }

  // Move focus to close button for accessibility
  const closeBtn = modal.querySelector('.fp-modal-close');
  if (closeBtn) closeBtn.focus();
};

/** Close the fixture planner modal. */
window.closeFixturePlanner = function () {
  const modal = document.getElementById('fixturePlannerModal');
  if (!modal) return;
  modal.classList.remove('open');
};

/** Focus a gameweek toggle after the matrix is rebuilt. */
function focusGWToggler(gw) {
  document
    .querySelector(`#fpMatrixContainer .fp-gw-toggle[data-gw="${gw}"]`)
    ?.focus({ preventScroll: true });
}

/** Hide a specific gameweek column from the matrix. */
window.fpHideGW = function (gw) {
  const gameweek = Number(gw);
  plannerHiddenGWs.add(gameweek);
  renderFixturePlanner();
  focusGWToggler(gameweek);
};

/** Select or deselect a gameweek. */
window.fpToggleGW = function (gw) {
  const gameweek = Number(gw);

  if (plannerHiddenGWs.has(gameweek)) {
    plannerHiddenGWs.delete(gameweek);
  } else {
    plannerHiddenGWs.add(gameweek);
  }

  renderFixturePlanner();
  focusGWToggler(gameweek);
};

/** Restore all hidden gameweeks. */
window.fpRestoreGWs = function () {
  plannerHiddenGWs.clear();
  renderFixturePlanner();
  focusGWToggler(plannerStartGW);
};

/** Change the sort mode ('overall' | 'attack' | 'defence'). */
window.fpSetSortMode = function (mode) {
  plannerSortMode = mode;
  renderFixturePlanner();
};

/** Change the number of weeks to display/sort over. */
window.fpSetNWeeks = function (n) {
  plannerNWeeks = Math.max(1, Math.min(16, parseInt(n, 10) || 6));
  renderFixturePlanner();
};

// ─────────────────────────────────────────────
//  Helpers
// ─────────────────────────────────────────────

function getTeamById(teamId) {
  return state.teams.find(t => t.id === teamId) || null;
}

function getTeamBadgeUrl(team) {
  if (!team) return '';
  return `https://resources.premierleague.com/premierleague/badges/70/t${team.code}.png`;
}

/** Map FDR 1-5 to CSS variable name. */
function fdrVar(difficulty) {
  const d = Math.max(1, Math.min(5, difficulty));
  return `var(--fdr-${d})`;
}

// ─────────────────────────────────────────────
//  Rendering
// ─────────────────────────────────────────────

function renderFixturePlanner() {
  const container = document.getElementById('fpMatrixContainer');
  if (!container) return;

  
  const selectorScrollLeft =
    container.querySelector('.fp-gw-selector-buttons')?.scrollLeft || 0;
  const tableScrollLeft =
    container.querySelector('.fp-table-wrap')?.scrollLeft || 0;

  const fixturesByGW = getResolvedFixturesMap();
  if (!fixturesByGW) {
    container.innerHTML = '<div class="fp-loading">Loading fixtures…</div>';
    return;
  }

  const teams = state.teams || [];
  if (teams.length === 0) {
    container.innerHTML = '<div class="fp-loading">No team data available.</div>';
    return;
  }

  // Build full GW range based on start + N
  const endGW = Math.min(plannerStartGW + plannerNWeeks - 1, MAX_GAMEWEEK);
  const allGWs = [];
  for (let gw = plannerStartGW; gw <= endGW; gw++) allGWs.push(gw);

  // Remove hidden GWs
  const visibleGWs = allGWs.filter(gw => !plannerHiddenGWs.has(gw));
  // Compute scores and sort
  const model = buildFixtureModel(fixturesByGW, teams, fixtureXg);
  const colourScale = getColourScale(model, plannerSortMode);
  const modeName = { overall: 'Overall', attack: 'Attack', defence: 'Defence' }[plannerSortMode];

  const legendLabel = document.getElementById('fpLegendLabel');
  if (legendLabel) {
    legendLabel.textContent = `${modeName} outlook:`;
    legendLabel.title = 'Based on both teams\u2019 home and away scoring and conceding records';
  }

  const scored = rankTeams(teams, visibleGWs, fixturesByGW, plannerSortMode, model);


  // Build GW date labels from first kickoff in that GW
  const gwDateLabels = {};
  for (const gw of visibleGWs) {
    const first = (fixturesByGW.get(gw) || []).find(f => f.kickoff_time);
    if (first) {
      const d = new Date(first.kickoff_time);
      gwDateLabels[gw] = d.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
      });
    }
  }

  // ── Header row ─────────────────────────────
  let html = model
    ? ''
    : '<div class="fp-loading">Teams cannot be ranked until completed match results are available.</div>';
  html += `<div class="fp-xg-status">${fixtureXgMessage} <a href="https://github.com/olbauday/FPL-Core-Insights" target="_blank" rel="noopener noreferrer">xG source: FPL Core Insights</a></div>`;

  html += '<div class="fp-gw-selector">';
  html += '<span class="fp-gw-selector-label">Gameweeks:</span>';
  html += '<div class="fp-gw-selector-buttons" role="group" aria-label="Select gameweeks">';

  for (const gw of allGWs) {
    const selected = !plannerHiddenGWs.has(gw);
    html += `<button type="button" class="fp-gw-toggle${selected ? ' selected' : ''}" data-gw="${gw}" onclick="fpToggleGW(${gw})" aria-pressed="${selected}">GW${gw}</button>`;
  }

  html += '</div>';
  html += '<button id="fpRestoreBtn" type="button" class="fp-restore-btn" onclick="fpRestoreGWs()" style="display:none;" aria-label="Restore all hidden gameweeks">Restore all</button>';
  html += '</div>';

  if (visibleGWs.length === 0) {
    html += '<div class="fp-empty-selection">Select at least one gameweek to see rankings and fixtures.</div>';
  }

  html += '<div class="fp-table-wrap"><table class="fp-matrix-table">';
  html += '<thead><tr>';
  html += '<th class="fp-rank-header" aria-label="Sort rank">#</th>';
  html += '<th class="fp-team-header">Team</th>';

  for (const gw of visibleGWs) {
    html += `<th class="fp-gw-header">
      <button class="fp-gw-hide-btn" onclick="fpHideGW(${gw})" aria-label="Hide GW${gw}" title="Hide GW${gw}">×</button>
      <div class="fp-gw-label">GW${gw}</div>
      ${gwDateLabels[gw] ? `<div class="fp-gw-date">${gwDateLabels[gw]}</div>` : ''}
    </th>`;
  }

  html += '</tr></thead>';

  // ── Body rows ──────────────────────────────
  html += '<tbody>';
  for (let i = 0; i < scored.length; i++) {
    const { team, rank, label } = scored[i];
    html += `<tr class="fp-team-row">`;
    html += `<td class="fp-rank-cell">${rank}</td>`;
    html += `<td class="fp-team-cell">
      <img class="fp-team-badge-sm" src="${getTeamBadgeUrl(team)}" alt="${team.name}" />
      <span class="fp-team-short" title="${team.name}">${team.short_name}</span>
      <small>${label}</small>
    </td>`;

    for (const gw of visibleGWs) {
      const gwFixtures = (fixturesByGW.get(gw) || []).filter(
        f => f.team_h === team.id || f.team_a === team.id
      );

      if (gwFixtures.length === 0) {
        html += `<td class="fp-fixture-cell fp-fixture-blank"><span class="fp-chip fp-chip-blank">—</span></td>`;
      } else {
        const chips = gwFixtures
          .map(f => {
            const isHome = f.team_h === team.id;
            const opponentId = isHome ? f.team_a : f.team_h;
            const opponent = getTeamById(opponentId);
            const value = projectFixture(model, f, team.id, plannerSortMode);
            const difficulty = value === null ? null : getDifficulty(value, colourScale);
            const bgColor = difficulty === null
              ? 'var(--bg-darker)'
              : fdrVar(difficulty);


            const venue = isHome ? 'H' : 'A';
            const oppShort = opponent?.short_name || '?';
            const oppName = opponent?.name || '?';
            const detail = value === null ? 'no data' : formatValue(value, plannerSortMode);


            return `<span class="fp-chip fp-chip-fdr" style="background:${bgColor};" title="GW${gw}: ${isHome ? 'Home' : 'Away'} vs ${oppName} (${detail})">${oppShort}<span class="fp-chip-venue">${venue}</span></span>`;            return `<span class="fp-chip fp-chip-fdr" style="background:${bgColor};" title="GW${gw}: ${isHome ? 'Home' : 'Away'} vs ${oppName} (${difficultyLabel})">${oppShort}<span class="fp-chip-venue">${venue}</span></span>`;
          })
          .join('');
        html += `<td class="fp-fixture-cell">${chips}</td>`;
      }
    }

    html += '</tr>';
  }
  html += '</tbody></table></div>';
  
  container.innerHTML = html;

  const selector = container.querySelector('.fp-gw-selector-buttons');
  if (selector) selector.scrollLeft = selectorScrollLeft;

  const tableWrap = container.querySelector('.fp-table-wrap');
  if (tableWrap) tableWrap.scrollLeft = tableScrollLeft;

  // Update restore button visibility
  const restoreBtn = document.getElementById('fpRestoreBtn');
  if (restoreBtn) {
    const n = plannerHiddenGWs.size;
    if (n > 0) {
      restoreBtn.style.display = 'inline-flex';
      restoreBtn.textContent = `Restore all (${n})`;
    } else {
      restoreBtn.style.display = 'none';
    }
  }

  // Sync sort button active state and aria-pressed
  document.querySelectorAll('.fp-sort-btn').forEach(btn => {
    const isActive = btn.dataset.sort === plannerSortMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  // Update "sorted over N GWs" counter so the user can see re-sorts happened
  const sortWindowEl = document.getElementById('fpSortWindowCount');
  if (sortWindowEl) {
    const total = allGWs.length;
    const visible = visibleGWs.length;
    const hidden = total - visible;
    sortWindowEl.textContent = hidden > 0
      ? `${visible} of ${total} GWs`
      : `${total} GW${total !== 1 ? 's' : ''}`;
  }

  // Sync N-weeks selector
  const nWeeksSelect = document.getElementById('fpNWeeksSelect');
  if (nWeeksSelect && nWeeksSelect.value !== String(plannerNWeeks)) {
    nWeeksSelect.value = String(plannerNWeeks);
  }
}

// ─────────────────────────────────────────────
//  Initialisation (called from main.js)
// ─────────────────────────────────────────────

export function initFixturePlanner() {
  // Keyboard: Escape closes the modal
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const modal = document.getElementById('fixturePlannerModal');
      if (modal?.classList.contains('open')) {
        window.closeFixturePlanner();
      }
    }
  });

  // Click on the backdrop (outside modal content) closes the modal
  const modal = document.getElementById('fixturePlannerModal');
  if (modal) {
    modal.addEventListener('click', e => {
      if (e.target === modal) window.closeFixturePlanner();
    });
  }
}
