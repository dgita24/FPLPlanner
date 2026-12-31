// Run with Node.js 22.7 or newer: node test-chip-import.js

const assert = require('node:assert/strict');

async function run() {
  const {
    state,
    history,
    loadTeamEntry,
    isChipHistoricallyUsed,
    isFreeHitBlockedInGW20,
    setChipHistoricallyUsed,
    ensureHistoricallyUsedChips
  } = await import('./data.js');

  const chips = [
    { name: 'wildcard', event: 4 },
    { name: 'freehit', event: 19 },
    { name: 'bboost', event: 20 }
  ];

  state.bootstrap = {
    events: [
      { id: 19, is_current: true },
      { id: 20, is_next: true }
    ]
  };
  state.currentGW = 19;
  state.viewingGW = 20;
  state.minNavigableGW = 20;
  state.elements = [];
  state.plan = {};

  for (let gw = 19; gw <= 38; gw++) {
    state.plan[gw] = { starting: [], bench: [], chip: null };
  }

  globalThis.fetch = async (url) => {
    const path = String(url);

    if (path.includes('/transfers/')) return Response.json([]);
    if (path.includes('/history/')) {
      return Response.json({
        current: [{ event: 19, event_transfers: 0 }],
        chips
      });
    }
    if (path.includes('/picks/')) {
      return Response.json({ picks: [], entry_history: { bank: 0 } });
    }

    return Response.json({ last_deadline_bank: 0 });
  };

  assert.ok(await loadTeamEntry('123', 20));

  assert.equal(isChipHistoricallyUsed('wildcard', 19), true);
  assert.equal(isChipHistoricallyUsed('wildcard', 20), false);
  assert.equal(isChipHistoricallyUsed('freehit', 20), false);
  assert.equal(isFreeHitBlockedInGW20(20), true);

  // GW20 has not passed yet, so its history entry is not marked used.
  assert.equal(isChipHistoricallyUsed('bboost', 20), false);

  // Reset must retain the imported GW19 Free Hit restriction.
  assert.equal(history.baseline.historicallyUsedChips.first.freehitGW19, true);

  setChipHistoricallyUsed('wildcard', true, 20);
  assert.equal(isChipHistoricallyUsed('wildcard', 20), true);

  // Old saves are migrated using their minimum navigable gameweek.
  state.historicallyUsedChips = { wildcard: true };
  state.minNavigableGW = 19;
  ensureHistoricallyUsedChips();

  assert.equal(isChipHistoricallyUsed('wildcard', 19), true);
  assert.equal(isChipHistoricallyUsed('wildcard', 20), false);

  console.log('Chip import tests passed');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
