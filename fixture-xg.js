const CACHE_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

let saved = null;
let pending = null;

function numberOrNull(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;

  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

function sourceTime(value) {
  if (typeof value !== 'string' || !value) return NaN;

  return Date.parse(
    /(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? value : `${value}Z`
  );
}

export async function loadFixtureXg(fixturesByGW, teams) {
  const fixtures = [...fixturesByGW.values()].flat();

  const completed = fixtures.filter(f =>
    f.finished &&
    Number.isFinite(f.team_h_score) &&
    Number.isFinite(f.team_a_score) &&
    Number.isFinite(Date.parse(f.kickoff_time))
  );

  if (!completed.length) {
    return {
      values: null,
      message: 'No completed matches are available for xG.',
    };
  }

  const earliest = Math.min(
    ...fixtures
      .map(f => Date.parse(f.kickoff_time))
      .filter(Number.isFinite)
  );

  const firstDate = new Date(earliest);
  const season =
    firstDate.getUTCFullYear() -
    (firstDate.getUTCMonth() < 6 ? 1 : 0);

  const maxGw = Math.max(
    ...[...fixturesByGW.entries()]
      .filter(([, list]) => list.some(f => completed.includes(f)))
      .map(([gw]) => Number(gw))
  );

  const fingerprint = JSON.stringify([
    season,
    maxGw,
    completed.map(f => [
      f.id,
      f.team_h,
      f.team_a,
      f.team_h_score,
      f.team_a_score,
      f.kickoff_time,
    ]),
  ]);

  if (
    saved &&
    saved.fingerprint === fingerprint &&
    Date.now() - saved.time < CACHE_MS
  ) {
    return saved.result;
  }

  if (pending && pending.fingerprint === fingerprint) {
    return pending.promise;
  }

  const promise = (async () => {
    try {
      const responses = await Promise.all(
        Array.from({ length: maxGw }, async (_, i) => {
          const gw = i + 1;
          const response = await fetch(
            `/api/fixture-xg?season=${season}&gw=${gw}`
          );

          if (!response.ok) {
            throw new Error(`GW${gw} xG request failed (${response.status})`);
          }

          const data = await response.json();

          if (
            data.season !== season ||
            data.gw !== gw ||
            !Array.isArray(data.matches)
          ) {
            throw new Error(`GW${gw} xG response is invalid`);
          }

          return data.matches;
        })
      );

      const codes = new Map(
        teams.map(team => [team.id, Number(team.code)])
      );

      const rows = responses.flat().filter(
        row => String(row.finished).toLowerCase() === 'true'
      );

      const values = new Map();

      for (const fixture of completed) {
        const home = codes.get(fixture.team_h);
        const away = codes.get(fixture.team_a);
        const kickoff = Date.parse(fixture.kickoff_time);

        const matching = rows.filter(row =>
          numberOrNull(row.home_team) === home &&
          numberOrNull(row.away_team) === away &&
          Math.abs(sourceTime(row.kickoff_time) - kickoff) <= 36 * HOUR_MS &&
          numberOrNull(row.home_score) === fixture.team_h_score &&
          numberOrNull(row.away_score) === fixture.team_a_score
        );

        if (matching.length !== 1) continue;

        const homeXg = numberOrNull(matching[0].home_expected_goals_xg);
        const awayXg = numberOrNull(matching[0].away_expected_goals_xg);

        if (homeXg !== null && awayXg !== null) {
          values.set(fixture.id, { home: homeXg, away: awayXg });
        }
      }

      if (values.size !== completed.length) {
        return {
          values: null,
          message:
            `xG data incomplete (${values.size}/${completed.length} matches). ` +
            'Using goals only.',
        };
      }

      const result = {
        values,
        message: 'Using goals and xG (50/50).',
      };

      saved = { fingerprint, time: Date.now(), result };
      return result;
    } catch (error) {
      console.error('Unable to load fixture xG:', error);

      return {
        values: null,
        message: 'xG data unavailable. Using goals only.',
      };
    }
  })();

  pending = { fingerprint, promise };

  try {
    return await promise;
  } finally {
    if (pending?.promise === promise) pending = null;
  }
}
