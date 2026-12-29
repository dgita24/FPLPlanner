// fixture-model.js
// Ranks fixtures using both teams' home and away scoring and conceding records.

const HALF_LIFE_DAYS = 120; // a result this old counts half as much
const TEAM_PRIOR = 20;     // pulls small samples towards the league average
const VENUE_PRIOR = 30;    // pulls home/away records towards the team's all-match record
const ITERATIONS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export function buildFixtureModel(fixturesByGW, teams, fixtureXg = null) {
  const matches = [...fixturesByGW.values()].flat().filter(f =>
    f.finished &&
    Number.isFinite(f.team_h_score) &&
    Number.isFinite(f.team_a_score) &&
    Number.isFinite(Date.parse(f.kickoff_time))
  );
  if (matches.length === 0) return null;

  const latest = Math.max(...matches.map(f => Date.parse(f.kickoff_time)));
  const weighted = matches.map(f => {
    const xg = fixtureXg?.get(f.id);

    return {
      ...f,
      team_h_score: xg ? (f.team_h_score + xg.home) / 2 : f.team_h_score,
      team_a_score: xg ? (f.team_a_score + xg.away) / 2 : f.team_a_score,
      weight: Math.pow(0.5, (latest - Date.parse(f.kickoff_time)) / DAY_MS / HALF_LIFE_DAYS),
    };
  });

  const totalWeight = weighted.reduce((sum, f) => sum + f.weight, 0);
  const homeGoals = weighted.reduce((sum, f) => sum + f.weight * f.team_h_score, 0) / totalWeight || 1.5;
  const awayGoals = weighted.reduce((sum, f) => sum + f.weight * f.team_a_score, 0) / totalWeight || 1.2;

  // attack above 1 = scores more than average; concede above 1 = leakier than average
  const average = () => ({ home: { attack: 1, concede: 1 }, away: { attack: 1, concede: 1 } });
  let ratings = new Map(teams.map(team => [team.id, average()]));

  // Repeat so that every result is judged against up-to-date opponent ratings.
  for (let i = 0; i < ITERATIONS; i++) {
    const totals = new Map(teams.map(team => {
      const empty = () => ({ scored: 0, expectedScored: 0, conceded: 0, expectedConceded: 0 });
      return [team.id, { home: empty(), away: empty() }];
    }));

    for (const f of weighted) {
      const home = totals.get(f.team_h)?.home;
      const away = totals.get(f.team_a)?.away;
      if (!home || !away) continue;

      const homeRating = ratings.get(f.team_h).home;
      const awayRating = ratings.get(f.team_a).away;

      home.scored += f.weight * f.team_h_score;
      home.expectedScored += f.weight * homeGoals * awayRating.concede;
      home.conceded += f.weight * f.team_a_score;
      home.expectedConceded += f.weight * awayGoals * awayRating.attack;

      away.scored += f.weight * f.team_a_score;
      away.expectedScored += f.weight * awayGoals * homeRating.concede;
      away.conceded += f.weight * f.team_h_score;
      away.expectedConceded += f.weight * homeGoals * homeRating.attack;
    }

    ratings = new Map([...totals].map(([teamId, { home, away }]) => {
      const attack =
        (TEAM_PRIOR + home.scored + away.scored) /
        (TEAM_PRIOR + home.expectedScored + away.expectedScored);
      const concede =
        (TEAM_PRIOR + home.conceded + away.conceded) /
        (TEAM_PRIOR + home.expectedConceded + away.expectedConceded);

      const atVenue = venue => ({
        attack: (VENUE_PRIOR * attack + venue.scored) / (VENUE_PRIOR + venue.expectedScored),
        concede: (VENUE_PRIOR * concede + venue.conceded) / (VENUE_PRIOR + venue.expectedConceded),
      });

      return [teamId, { home: atVenue(home), away: atVenue(away) }];
    }));
  }

  return { ratings, homeGoals, awayGoals };
}

/** Chance of scoring 0, 1, 2 ... 10 goals (Poisson). */
function goalChances(expected) {
  const chances = [Math.exp(-expected)];
  for (let n = 1; n <= 10; n++) chances.push(chances[n - 1] * expected / n);
  return chances;
}

function projectMatch(model, homeId, awayId) {
  const home = model.ratings.get(homeId)?.home;
  const away = model.ratings.get(awayId)?.away;
  if (!home || !away) return null;

  const homeXG = model.homeGoals * home.attack * away.concede;
  const awayXG = model.awayGoals * away.attack * home.concede;
  const homeChances = goalChances(homeXG);
  const awayChances = goalChances(awayXG);

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  homeChances.forEach((h, i) => awayChances.forEach((a, j) => {
    if (i > j) homeWin += h * a;
    else if (i === j) draw += h * a;
    else awayWin += h * a;
  }));

  return {
    home: { attack: homeXG, defence: Math.exp(-awayXG), overall: 3 * homeWin + draw },
    away: { attack: awayXG, defence: Math.exp(-homeXG), overall: 3 * awayWin + draw },
  };
}

/**
 * Projection for one team in one fixture. Higher is better:
 * attack = goals scored, defence = clean sheet chance, overall = league points.
 */
export function projectFixture(model, fixture, teamId, mode) {
  if (!model) return null;
  const match = projectMatch(model, fixture.team_h, fixture.team_a);
  if (!match) return null;
  return match[fixture.team_h === teamId ? 'home' : 'away'][mode];
}

/** Every possible matchup, used to turn a projection into a 1-5 colour. */
export function getColourScale(model, mode) {
  if (!model) return [];
  const values = [];
  for (const homeId of model.ratings.keys()) {
    for (const awayId of model.ratings.keys()) {
      if (homeId === awayId) continue;
      const match = projectMatch(model, homeId, awayId);
      values.push(match.home[mode], match.away[mode]);
    }
  }
  return values.sort((a, b) => a - b);
}

export function getDifficulty(value, scale) {
  const less = scale.filter(v => v < value).length;
  return Math.max(1, Math.min(5, 5 - Math.floor((less / scale.length) * 5)));
}

export function formatValue(value, mode) {
  if (mode === 'attack') return `${value.toFixed(2)} goals`;
  if (mode === 'defence') return `${Math.round(value * 100)}% CS`;
  return `${value.toFixed(2)} pts`;
}

/** Average projection per match, so blanks and doubles stay comparable. */
export function computeTeamScore(teamId, visibleGWs, fixturesByGW, mode, model) {
  const fixtures = visibleGWs
    .flatMap(gw => fixturesByGW.get(gw) || [])
    .filter(f => f.team_h === teamId || f.team_a === teamId);
  const values = fixtures.map(f => projectFixture(model, f, teamId, mode));

  if (values.length === 0 || values.includes(null)) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Sort best first. Teams whose displayed score matches share a rank, e.g. "8=". */
export function rankTeams(teams, visibleGWs, fixturesByGW, mode, model) {
  const scored = teams.map(team => {
    const score = computeTeamScore(team.id, visibleGWs, fixturesByGW, mode, model);
    return { team, score, label: score === null ? '' : formatValue(score, mode) };
  });

  scored.sort((a, b) =>
    (b.score ?? -1) - (a.score ?? -1) || a.team.name.localeCompare(b.team.name)
  );

  scored.forEach((item, i) => {
    if (item.score === null) {
      item.rank = '–';
      return;
    }
    const first = scored.findIndex(other => other.label === item.label);
    const tied = scored.filter(other => other.label === item.label).length > 1;
    item.rank = `${first + 1}${tied ? '=' : ''}`;
  });

  return scored;
}
