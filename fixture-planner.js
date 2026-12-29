// fixture-planner.js
// Fixture Planner modal: team × gameweek matrix with FDR colour coding,
// GW hide/show capability, and N-week sorting by overall / attack / defence.

import { state } from './data.js';
import { getResolvedFixturesMap } from './fixture-resolver.js';
import { MAX_GAMEWEEK } from './constants.js';

// ─────────────────────────────────────────────
//  Module state
// ─────────────────────────────────────────────

let plannerHiddenGWs = new Set();
let plannerSortMode = 'overall'; // 'overall' | 'attack' | 'defence'
let plannerNWeeks = 6;
let plannerStartGW = null;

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
  renderFixturePlanner();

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

/** Hide a specific gameweek column from the matrix. */
window.fpHideGW = function (gw) {
  plannerHiddenGWs.add(Number(gw));
  renderFixturePlanner();
};

/** Restore all hidden gameweeks. */
window.fpRestoreGWs = function () {
  plannerHiddenGWs.clear();
  renderFixturePlanner();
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

function buildFixtureStrengthModel(fixturesByGW) {
  const HALF_LIFE_DAYS = 42;
  const PRIOR_MATCHES = 5;
  const HOME_GOALS_BASELINE = 1.5;
  const AWAY_GOALS_BASELINE = 1.2;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const matches = [];

  for (const fixtures of fixturesByGW.values()) {
    for (const fixture of fixtures) {
      const kickoff = Date.parse(fixture.kickoff_time);

      if (
        fixture.finished &&
        Number.isFinite(fixture.team_h_score) &&
        Number.isFinite(fixture.team_a_score) &&
        Number.isFinite(kickoff)
      ) {
        matches.push({ fixture, kickoff });
      }
    }
  }

  matches.sort((a, b) => a.kickoff - b.kickoff);

  if (matches.length === 0) return null;

  const ratings = new Map(
    state.teams.map(team => [
      team.id,
      { attack: 0, defence: 0, weight: 0, updatedAt: null },
    ])
  );

  function decay(rating, time) {
    if (rating.updatedAt !== null) {
      const days = Math.max(0, (time - rating.updatedAt) / DAY_MS);
      const factor = Math.pow(0.5, days / HALF_LIFE_DAYS);

      rating.attack *= factor;
      rating.defence *= factor;
      rating.weight *= factor;
    }

    rating.updatedAt = time;
  }

  function strength(total, weight) {
    const value = (PRIOR_MATCHES + total) / (PRIOR_MATCHES + weight);
    return Math.max(0.25, Math.min(4, value));
  }

  let processedMatches = 0;

  for (const { fixture, kickoff } of matches) {
    const home = ratings.get(fixture.team_h);
    const away = ratings.get(fixture.team_a);

    if (!home || !away) continue;

    decay(home, kickoff);
    decay(away, kickoff);

    // Use ratings from before this match to adjust for its opponents.
    const homeAttack = strength(home.attack, home.weight);
    const homeDefence = strength(home.defence, home.weight);
    const awayAttack = strength(away.attack, away.weight);
    const awayDefence = strength(away.defence, away.weight);

    const homeAttackResult =
      fixture.team_h_score / (HOME_GOALS_BASELINE * awayDefence);
    const homeDefenceResult =
      fixture.team_a_score / (AWAY_GOALS_BASELINE * awayAttack);
    const awayAttackResult =
      fixture.team_a_score / (AWAY_GOALS_BASELINE * homeDefence);
    const awayDefenceResult =
      fixture.team_h_score / (HOME_GOALS_BASELINE * homeAttack);

    home.attack += homeAttackResult;
    home.defence += homeDefenceResult;
    home.weight += 1;

    away.attack += awayAttackResult;
    away.defence += awayDefenceResult;
    away.weight += 1;

    processedMatches++;
  }

  if (processedMatches === 0) return null;

  const latestKickoff = matches[matches.length - 1].kickoff;
  const result = new Map();

  for (const [teamId, rating] of ratings) {
    decay(rating, latestKickoff);

    result.set(teamId, {
      attack: strength(rating.attack, rating.weight),
      defence: strength(rating.defence, rating.weight),
    });
  }

  return result;
}

function getOpponentEase(opponent, isHome, mode) {
  if (mode === 'attack') {
    return (isHome ? 1.5 : 1.2) * opponent.defence;
  }
  return 1 / (1 + (isHome ? 1.2 : 1.5) * opponent.attack);
}

function getFixtureEase(fixture, teamId, mode, strengthModel) {
  const isHome = fixture.team_h === teamId;
  const opponentId = isHome ? fixture.team_a : fixture.team_h;
  const opponent = strengthModel?.get(opponentId);
  return opponent ? getOpponentEase(opponent, isHome, mode) : null;
}

function getDifficultyScale(mode, strengthModel) {
  if (!strengthModel) return [];

  const values = [];
  for (const opponent of strengthModel.values()) {
    values.push(
      getOpponentEase(opponent, true, mode),
      getOpponentEase(opponent, false, mode)
    );
  }
  return values.sort((a, b) => a - b);
}

function getRelativeDifficulty(ease, scale) {
  const less = scale.filter(value => value < ease).length;
  const equal = scale.filter(value => value === ease).length;
  const percentile = (less + equal / 2) / scale.length;
  return Math.max(1, Math.min(5, 5 - Math.floor(percentile * 5)));
}

export function computeTeamScore(
  teamId,
  visibleGWs,
  fixturesByGW,
  mode,
  strengthModel = null
) {
  let total = 0;
  let fixtureCount = 0;

  for (const gw of visibleGWs) {
    const fixtures = fixturesByGW.get(gw) || [];

    for (const fixture of fixtures) {
      const isHome = fixture.team_h === teamId;
      const isAway = fixture.team_a === teamId;

      if (!isHome && !isAway) continue;

      fixtureCount++;

      if (mode === 'overall') {
        const difficulty = isHome
          ? (fixture.team_h_difficulty || 3)
          : (fixture.team_a_difficulty || 3);

        total += 6 - difficulty;
        continue;
      }
      
      const ease = getFixtureEase(fixture, teamId, mode, strengthModel);

      if (ease === null) {
        return { score: -Infinity, fixtureCount, missingData: true };
      }

      total += ease;
    }
  }

  if (fixtureCount === 0) {
    return { score: -Infinity, fixtureCount: 0 };
  }

  return {
    score: mode === 'overall' ? total : total / fixtureCount,
    fixtureCount,
  };
}
// ─────────────────────────────────────────────
//  Rendering
// ─────────────────────────────────────────────

function renderFixturePlanner() {
  const container = document.getElementById('fpMatrixContainer');
  if (!container) return;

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
  const strengthModel = plannerSortMode === 'overall'
    ? null
    : buildFixtureStrengthModel(fixturesByGW);

  const difficultyScale = plannerSortMode === 'overall'
    ? []
    : getDifficultyScale(plannerSortMode, strengthModel);

  const legendLabel = document.getElementById('fpLegendLabel');
  if (legendLabel) {
    legendLabel.textContent = plannerSortMode === 'overall'
      ? 'Overall FDR:'
      : `${plannerSortMode === 'attack' ? 'Attack' : 'Defence'} difficulty (relative):`;

    legendLabel.title = plannerSortMode === 'overall'
      ? 'Official FPL fixture difficulty'
      : 'Relative to all teams at home and away using the current model';
  }

  const scored = teams.map(team => ({
    team,
    ...computeTeamScore(
      team.id,
      visibleGWs,
      fixturesByGW,
      plannerSortMode,
      strengthModel
    ),
  }));

  scored.sort((a, b) => {
    if (a.score === -Infinity && b.score === -Infinity)
      return a.team.name.localeCompare(b.team.name);
    if (a.score === -Infinity) return 1;
    if (b.score === -Infinity) return -1;
    const diff = b.score - a.score; // descending: highest ease first
    if (diff !== 0) return diff;
    return a.team.name.localeCompare(b.team.name); // stable tie-break
  });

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
  let html = scored.some(item => item.missingData)
    ? '<div class="fp-loading">Some teams cannot be ranked because completed match data is unavailable. Those teams are listed last.</div>'
    : '';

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
    const { team } = scored[i];
    html += `<tr class="fp-team-row">`;
    html += `<td class="fp-rank-cell">${i + 1}</td>`;
    html += `<td class="fp-team-cell">
      <img class="fp-team-badge-sm" src="${getTeamBadgeUrl(team)}" alt="${team.name}" />
      <span class="fp-team-short" title="${team.name}">${team.short_name}</span>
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
            const ease = plannerSortMode === 'overall'
              ? null
              : getFixtureEase(f, team.id, plannerSortMode, strengthModel);

            const difficulty = plannerSortMode === 'overall'
              ? (isHome ? (f.team_h_difficulty || 3) : (f.team_a_difficulty || 3))
              : (ease === null || difficultyScale.length === 0
                  ? null
                  : getRelativeDifficulty(ease, difficultyScale));

            const bgColor = difficulty === null
              ? 'var(--bg-darker)'
              : fdrVar(difficulty);

            const venue = isHome ? 'H' : 'A';
            const oppShort = opponent?.short_name || '?';
            const oppName = opponent?.name || '?';

            const difficultyLabel = plannerSortMode === 'overall'
              ? `FDR ${difficulty}`
              : `${plannerSortMode === 'attack' ? 'Attack' : 'Defence'} difficulty ${difficulty === null ? 'unavailable' : `${difficulty}/5, relative`}`;

            return `<span class="fp-chip fp-chip-fdr" style="background:${bgColor};" title="GW${gw}: ${isHome ? 'Home' : 'Away'} vs ${oppName} (${difficultyLabel})">${oppShort}<span class="fp-chip-venue">${venue}</span></span>`;
          })
          .join('');
        html += `<td class="fp-fixture-cell">${chips}</td>`;
      }
    }

    html += '</tr>';
  }
  html += '</tbody></table></div>';

  container.innerHTML = html;

  // Update restore button visibility
  const restoreBtn = document.getElementById('fpRestoreBtn');
  if (restoreBtn) {
    const n = plannerHiddenGWs.size;
    if (n > 0) {
      restoreBtn.style.display = 'inline-flex';
      restoreBtn.textContent = `↩ Restore ${n} hidden GW${n !== 1 ? 's' : ''}`;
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
    const hidden = plannerHiddenGWs.size;
    const total = allGWs.length;
    const visible = visibleGWs.length;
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
