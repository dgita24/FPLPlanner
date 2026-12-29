const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const teams = [
  { id: 1, name: 'Alpha', short_name: 'ALP', code: 1 },
  { id: 2, name: 'Beta', short_name: 'BET', code: 2 },
  { id: 3, name: 'Charlie', short_name: 'CHA', code: 3 },
  { id: 4, name: 'Delta', short_name: 'DEL', code: 4 },
];
const fixtures = new Map([
  [1, [
    { team_h: 1, team_a: 2, team_h_score: 4, team_a_score: 0, finished: true, kickoff_time: '2026-08-01T12:00:00Z' },
    { team_h: 3, team_a: 4, team_h_score: 0, team_a_score: 2, finished: true, kickoff_time: '2026-08-02T12:00:00Z' },
  ]],
  [2, [
    { team_h: 2, team_a: 3, team_h_score: 0, team_a_score: 3, finished: true, kickoff_time: '2026-08-08T12:00:00Z' },
    { team_h: 4, team_a: 1, team_h_score: 2, team_a_score: 2, finished: true, kickoff_time: '2026-08-09T12:00:00Z' },
  ]],
  [4, [
    { team_h: 1, team_a: 2, team_h_difficulty: 2, team_a_difficulty: 4 },
    { team_h: 3, team_a: 4, team_h_difficulty: 3, team_a_difficulty: 5 },
  ]],
  [5, [
    { team_h: 2, team_a: 3, team_h_difficulty: 5, team_a_difficulty: 2 },
    { team_h: 4, team_a: 1, team_h_difficulty: 4, team_a_difficulty: 3 },
    { team_h: 3, team_a: 1, team_h_difficulty: 4, team_a_difficulty: 2 },
  ]],
]);
const matrix = { innerHTML: '' };
const legend = { textContent: '', title: '' };
const modal = {
  classList: { add() {}, remove() {} },
  querySelector() { return null; },
};
const document = {
  getElementById(id) {
    return {
      fixturePlannerModal: modal,
      fpMatrixContainer: matrix,
      fpLegendLabel: legend,
    }[id] || null;
  },
  querySelectorAll() { return []; },
};
const context = vm.createContext({ window: {}, document, console });
const source = fs.readFileSync('fixture-planner.js', 'utf8');
const planner = new vm.SourceTextModule(
  `${source}\nexport { buildFixtureStrengthModel };`,
  { context }
);

function rowFor(name) {
  const row = [...matrix.innerHTML.matchAll(/<tr class="fp-team-row">([\s\S]*?)<\/tr>/g)]
    .map(match => match[1])
    .find(html => html.includes(`title="${name}"`));
  assert.ok(row, `missing ${name} row`);
  return row;
}

function fixtureChips(row) {
  return [...row.matchAll(/style="background:([^;]+);" title="([^"]+)"/g)]
    .map(match => ({ background: match[1], title: match[2] }));
}

async function main() {
  await planner.link(specifier => {
    const exports = specifier === './data.js'
      ? { state: { teams, bootstrap: { events: [] } } }
      : specifier === './fixture-resolver.js'
        ? { getResolvedFixturesMap: () => fixtures }
        : { MAX_GAMEWEEK: 38 };
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context });
  });
  await planner.evaluate();
  const { buildFixtureStrengthModel, computeTeamScore } = planner.namespace;
  const model = buildFixtureStrengthModel(fixtures);
  context.window.openFixturePlanner(4);
  context.window.fpSetNWeeks(4);

  assert.equal(legend.textContent, 'Overall FDR:');
  assert.equal(fixtureChips(rowFor('Alpha'))[0].background, 'var(--fdr-2)');
  assert.match(fixtureChips(rowFor('Alpha'))[0].title, /FDR 2/);

  for (const mode of ['attack', 'defence']) {
    context.window.fpSetSortMode(mode);
    assert.match(legend.textContent, /difficulty \(relative\)/);
    const samples = [];

    for (const team of teams) {
      const actualChips = fixtureChips(rowFor(team.name));
      const actualFixtures = [4, 5].flatMap(gw =>
        fixtures.get(gw).filter(f => f.team_h === team.id || f.team_a === team.id)
      );
      assert.equal(actualChips.length, actualFixtures.length);

      let total = 0;
      actualFixtures.forEach((f, index) => {
        const home = f.team_h === team.id;
        const opponent = model.get(home ? f.team_a : f.team_h);
        const ease = mode === 'attack'
          ? (home ? 1.5 : 1.2) * opponent.defence
          : 1 / (1 + (home ? 1.2 : 1.5) * opponent.attack);
        total += ease;
        const colour = Number(actualChips[index].background.match(/^var\(--fdr-([1-5])\)$/)?.[1]);
        assert.ok(colour >= 1 && colour <= 5);
        assert.match(actualChips[index].title, new RegExp(`${mode === 'attack' ? 'Attack' : 'Defence'} difficulty ${colour}/5, relative`));
        samples.push({ ease, colour });
      });

      const score = computeTeamScore(team.id, [4, 5], fixtures, mode, model);
      assert.equal(score.fixtureCount, actualFixtures.length);
      assert.equal(score.score, total / actualFixtures.length);
    }

    for (const a of samples) {
      for (const b of samples) {
        if (a.ease > b.ease) assert.ok(a.colour <= b.colour);
        if (a.ease === b.ease) assert.equal(a.colour, b.colour);
      }
    }
    assert.ok(new Set(samples.map(sample => sample.colour)).size > 1);
    const beforeHide = fixtureChips(rowFor('Alpha'))[0];
    context.window.fpHideGW(5);
    assert.deepEqual(fixtureChips(rowFor('Alpha'))[0], beforeHide);
    context.window.fpRestoreGWs();
  }

  fixtures.delete(1);
  fixtures.delete(2);
  context.window.fpSetSortMode('attack');
  assert.match(matrix.innerHTML, /completed match data is unavailable/);
  const unavailable = fixtureChips(rowFor('Alpha'))[0];
  assert.equal(unavailable.background, 'var(--bg-darker)');
  assert.match(unavailable.title, /Attack difficulty unavailable/);

  context.window.fpSetSortMode('overall');
  assert.equal(legend.textContent, 'Overall FDR:');
  assert.equal(fixtureChips(rowFor('Alpha'))[0].background, 'var(--fdr-2)');
  console.log('Fixture planner colour tests passed.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
