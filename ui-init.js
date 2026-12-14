// ui-init.js - Initializes all UI-related event listeners and dependencies

import { state, history, loadTeamEntry, normalizePlanPrices, ensureFreeTransfersByGW, getFreeTransfersForGW, setFreeTransfersForGW, recomputeFreeTransfersFromGW, ensureHistoricallyUsedChips, countTransfersInGW, getBootstrapPlanningGW, getImportErrorMessage } from './data.js';
import { setupSidebarHandlers, closeSidebar, toggleSidebarMenu } from './ui-sidebar.js';
import { showMessage, renderPitch, renderBench, ensureFixturesForView } from './ui-render.js';
import { renderFixtures, setFixturesGW, isFixturesSyncEnabled } from './fixtures.js';
import { cancelTransfer, substitutePlayer, addSelectedToSquad, removePlayer, resetTransferState, isPendingTransfer, getBatchTransferInfo, reinstatePlayer, selectChip, togglePlayerMark, setHistoricalChipUsedForPlanning, sellAllPlayers, startFreshSquad } from './team-operations.js';
import { setPendingSwap, getPendingSwap } from './ui-render.js';
import { renderTable, setDefaultSort } from './table.js';
import { MAX_GAMEWEEK, MAX_DRAFTS_PER_MANAGER } from './constants.js';

// Global selected draft tracker
let selectedDraft = null;

// Tracks the draft chosen for overwrite from the save card
let selectedOverwriteDraft = null;

// Promise resolver for the delete draft modal
let _deleteDraftResolve = null;

// ---------------------------------------------------------------------------
// Recent Team IDs (localStorage, cap: 8 entries)
// ---------------------------------------------------------------------------
const RECENT_TEAM_IDS_KEY = 'fplplanner-recent-team-ids';
// Maximum number of recent team IDs to persist and display.
const MAX_RECENT_TEAM_IDS = 8;

function getRecentTeamIds() {
  try {
    const raw = localStorage.getItem(RECENT_TEAM_IDS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveRecentTeamIds(ids) {
  try {
    localStorage.setItem(RECENT_TEAM_IDS_KEY, JSON.stringify(ids));
  } catch (e) {
    // Silently fail if localStorage is unavailable or full.
  }
}

function addRecentTeamId(id) {
  const ids = getRecentTeamIds().filter(v => v !== id); // deduplicate
  ids.unshift(id); // most-recent first
  saveRecentTeamIds(ids.slice(0, MAX_RECENT_TEAM_IDS));
  renderRecentTeamIds();
}

function removeRecentTeamId(id) {
  saveRecentTeamIds(getRecentTeamIds().filter(v => v !== id));
  renderRecentTeamIds();
}

function renderRecentTeamIds() {
  const container = document.getElementById('recentTeamIds');
  if (!container) return;
  const ids = getRecentTeamIds();
  container.innerHTML = '';
  if (!ids.length) {
    container.style.display = 'none';
    return;
  }
  container.style.display = 'block';
  const list = document.createElement('ul');
  list.className = 'recent-ids-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Recent team IDs');
  ids.forEach(id => {
    const li = document.createElement('li');
    li.className = 'recent-ids-item';
    li.setAttribute('role', 'option');
    // Click on the ID text fills the input
    const span = document.createElement('span');
    span.className = 'recent-ids-value';
    span.textContent = id;
    span.setAttribute('tabindex', '0');
    span.setAttribute('aria-label', `Use team ID ${id}`);
    span.addEventListener('click', () => {
      const input = document.getElementById('importTeamId');
      if (input) { input.value = id; input.focus(); }
      container.style.display = 'none';
      importTeam();
    });
    span.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        span.click();
      }
    });
    // Delete button removes the ID from the list
    const del = document.createElement('button');
    del.className = 'recent-ids-delete';
    del.textContent = '×';
    del.setAttribute('aria-label', `Remove team ID ${id} from recent list`);
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      removeRecentTeamId(id);
    });
    li.appendChild(span);
    li.appendChild(del);
    list.appendChild(li);
  });
  container.appendChild(list);
}

// ---------------------------------------------------------------------------
// Per-draft password memory (localStorage, cleared on cache clear)
// ---------------------------------------------------------------------------
const DRAFT_PWD_KEY_PREFIX = 'fplplanner-draft-pwd-';

function rememberDraftPassword(teamid, password) {
  try { localStorage.setItem(DRAFT_PWD_KEY_PREFIX + teamid, password); } catch (e) { console.warn('rememberDraftPassword failed:', e); }
}

function getRememberedDraftPassword(teamid) {
  try { return localStorage.getItem(DRAFT_PWD_KEY_PREFIX + teamid) || ''; } catch (e) { console.warn('getRememberedDraftPassword failed:', e); return ''; }
}

function forgetDraftPassword(teamid) {
  try { localStorage.removeItem(DRAFT_PWD_KEY_PREFIX + teamid); } catch (e) { console.warn('forgetDraftPassword failed:', e); }
}

// Show the delete-draft confirmation modal; returns a Promise that resolves with
// the entered password string, or null if the user cancelled.
function showDeleteDraftModal(teamid) {
  const modal = document.getElementById('deleteDraftModal');
  const msgEl = document.getElementById('deleteDraftModalMessage');
  const pwdEl = document.getElementById('deleteDraftPassword');
  if (!modal || !msgEl || !pwdEl) {
    // Fallback to native prompt if modal elements are missing
    return Promise.resolve(prompt(`Enter the password for draft "${teamid}" to confirm deletion:\n\nThis action cannot be undone.`));
  }
  msgEl.textContent = `Enter the password for draft "${teamid}" to confirm deletion. This action cannot be undone.`;
  const remembered = getRememberedDraftPassword(teamid);
  pwdEl.value = remembered;
  modal.classList.add('open');
  if (remembered) pwdEl.select(); else pwdEl.focus();

  // Allow pressing Enter to confirm
  function onKeyDown(e) {
    if (e.key === 'Enter') { e.preventDefault(); window._confirmDeleteDraft(); }
    if (e.key === 'Escape') { e.preventDefault(); window._cancelDeleteDraft(); }
  }
  pwdEl.addEventListener('keydown', onKeyDown);

  return new Promise(resolve => {
    _deleteDraftResolve = (value) => {
      pwdEl.removeEventListener('keydown', onKeyDown);
      modal.classList.remove('open');
      _deleteDraftResolve = null;
      resolve(value);
    };
  });
}

// Exposed to inline onclick handlers in index.html
window._cancelDeleteDraft = function () {
  if (_deleteDraftResolve) _deleteDraftResolve(null);
};

window._confirmDeleteDraft = function () {
  const pwd = document.getElementById('deleteDraftPassword')?.value ?? '';
  if (_deleteDraftResolve) _deleteDraftResolve(pwd);
};

// Helper function for pluralization
function pluralize(word, count) {
  return count === 1 ? word : word + 's';
}

function updateFreeTransfersInputValue(elementId) {
  const el = document.getElementById(elementId);
  if (!el || document.activeElement === el) return;
  const gw = state.viewingGW;
  const totalFT = getFreeTransfersForGW(gw);
  const chip = state.plan?.[gw]?.chip || null;
  // Wildcard and Free Hit chips mean no deduction – show the stored FT value as-is.
  // For all other cases show how many FTs remain after transfers already made this week.
  // This value can be negative when the user takes a points hit (more transfers than FTs).
  const skipDeduction = chip === 'wildcard' || chip === 'freehit';
  const transfers = skipDeduction ? 0 : countTransfersInGW(gw);
  el.value = String(totalFT - transfers);
}

// Toggle expandable cards
function toggleCard(cardId) {
  const card = document.getElementById(cardId);
  const clickedCard = event.currentTarget;
  const allActionCards = document.querySelectorAll('.action-card');
  const allExpandableCards = document.querySelectorAll('.expandable-card');
  
  // Check if card is currently visible
  const isVisible = card.style.display === 'block';
  
  // Hide all expandable cards
  allExpandableCards.forEach(c => {
    c.style.display = 'none';
  });
  
  // Remove active state from all action cards
  allActionCards.forEach(ac => ac.classList.remove('active'));
  
  // Toggle the clicked card
  if (!isVisible) {
    card.style.display = 'block';
    clickedCard.classList.add('active');

    // Refresh drafts list whenever the drafts card is opened
    if (cardId === 'draftsCard') {
      populateSavedTeamsDropdown();
    }
  }
}

// Select a draft for loading
function selectDraft(teamid) {
  selectedDraft = teamid;
  
  // Update visual selection
  document.querySelectorAll('#savedDraftsContainer li').forEach(li => {
    if (li.querySelector('span').textContent.trim() === '• ' + teamid) {
      li.classList.add('selected');
    } else {
      li.classList.remove('selected');
    }
  });

  // Ensure the load section (password + button) is visible and ready for input
  const loadSection = document.getElementById('loadSection');
  const loadPassword = document.getElementById('loadPassword');
  const loadRemember = document.getElementById('loadRememberPassword');
  if (loadSection) loadSection.style.display = 'block';
  const remembered = getRememberedDraftPassword(teamid);
  if (loadPassword) {
    loadPassword.value = remembered;
    if (remembered) loadPassword.select(); else loadPassword.focus();
  }
  if (loadRemember) loadRemember.checked = !!remembered;
}

// Editable pitch bank badge (inside pitch, under price dropdown)
window.editPitchBank = function() {
  const el = document.getElementById('pitchBankBadge');
  if (!el || el.querySelector('input')) return; // already editing

  const currentVal = Number(state.bank).toFixed(1);
  el.innerHTML = '';
  el.onclick = null;

  const input = document.createElement('input');
  input.type = 'number';
  input.step = '0.1';
  input.value = currentVal;
  input.className = 'pitch-bank-input';

  el.appendChild(document.createTextNode('£'));
  el.appendChild(input);
  el.appendChild(document.createTextNode('m'));

  input.focus();
  input.select();

  function finishEdit() {
    const v = parseFloat(input.value);
    if (Number.isFinite(v) && v >= 0) {
      state.bank = v;
    }
    updateUI();
  }

  input.addEventListener('blur', finishEdit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { input.blur(); }
    if (e.key === 'Escape') {
      input.value = currentVal;
      input.blur();
    }
  });
};

// Open the sidebar and activate a specific expandable card by ID.
// The setTimeout allows the sidebar open animation to begin before
// manipulating the card visibility.
function openSidebarCard(cardId, afterOpen) {
  const sb = document.getElementById('sidebar');
  if (!sb || !sb.classList.contains('open')) {
    toggleSidebarMenu();
  }
  setTimeout(() => {
    document.querySelectorAll('.expandable-card').forEach(c => { c.style.display = 'none'; });
    document.querySelectorAll('.action-card').forEach(ac => ac.classList.remove('active'));
    const card = document.getElementById(cardId);
    if (card) card.style.display = 'block';
    const actionCard = document.querySelector(`[onclick="toggleCard('${cardId}')"]`);
    if (actionCard) actionCard.classList.add('active');
    if (afterOpen) afterOpen();
  }, 50);
}

// Open sidebar and show the Import card
window.openImportMenu = function() {
  openSidebarCard('importCard');
};

// Open sidebar and show the Drafts card
window.openDraftsMenu = function() {
  openSidebarCard('draftsCard', populateSavedTeamsDropdown);
};

// Editable mobile bank display
window.editMobileBank = function() {
  const el = document.getElementById('mobileBankDisplay');
  if (!el || el.querySelector('input')) return; // already editing

  const currentVal = Number(state.bank).toFixed(1);
  el.innerHTML = '';
  el.onclick = null; // prevent re-triggering

  const input = document.createElement('input');
  input.type = 'number';
  input.step = '0.1';
  input.value = currentVal;
  input.className = 'mobile-bank-input';

  el.appendChild(document.createTextNode('£'));
  el.appendChild(input);
  el.appendChild(document.createTextNode('m'));

  input.focus();
  input.select();

  function finishEdit() {
    const v = parseFloat(input.value);
    if (Number.isFinite(v) && v >= 0) {
      state.bank = v;
    }
    el.textContent = '£' + Number(state.bank).toFixed(1) + 'm';
    el.onclick = function() { window.editMobileBank(); };
    updateUI();
  }

  input.addEventListener('blur', finishEdit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { input.blur(); }
    if (e.key === 'Escape') {
      input.value = currentVal;
      input.blur();
    }
  });
};

// Export updateUI for use in other modules
export function updateUI() {
  // kick off fixture loads for current viewing window (async)
  ensureFixturesForView();

  // Show the GW being viewed/planned
  const gwEl = document.getElementById('currentGWDisplay');
  if (gwEl) gwEl.textContent = state.viewingGW;

  // Update mobile GW display
  const mobileGWEl = document.getElementById('mobileGWDisplay');
  if (mobileGWEl) mobileGWEl.textContent = state.viewingGW;

  updateFreeTransfersInputValue('freeTransfersInput');
  updateFreeTransfersInputValue('freeTransfersInputMobile');

  // Update mobile bank display
  const mobileBankEl = document.getElementById('mobileBankDisplay');
  if (mobileBankEl && !mobileBankEl.querySelector('input')) {
    mobileBankEl.textContent = `£${Number(state.bank).toFixed(1)}m`;
    mobileBankEl.onclick = function() { window.editMobileBank(); };
  }

  const prevBtn = document.getElementById('prevGW');
  const nextBtn = document.getElementById('nextGW');
  if (prevBtn) prevBtn.disabled = state.viewingGW <= state.minNavigableGW;
  if (nextBtn) nextBtn.disabled = state.viewingGW >= MAX_GAMEWEEK;

  // Update mobile GW nav button states
  const prevBtnMobile = document.getElementById('prevGWMobile');
  const nextBtnMobile = document.getElementById('nextGWMobile');
  if (prevBtnMobile) prevBtnMobile.disabled = state.viewingGW <= state.minNavigableGW;
  if (nextBtnMobile) nextBtnMobile.disabled = state.viewingGW >= MAX_GAMEWEEK;

  // Update sync toggle visual state
  const syncToggle = document.getElementById('fixturesSyncToggle');
  if (syncToggle) {
    if (isFixturesSyncEnabled()) {
      syncToggle.classList.add('active');
      syncToggle.title = 'Sync ON: Fixtures follow gameweek';
    } else {
      syncToggle.classList.remove('active');
      syncToggle.title = 'Sync OFF: Independent navigation';
    }
  }

  const bankInput = document.getElementById('bankInput');
  if (bankInput) bankInput.value = Number(state.bank).toFixed(1);

  const pm = document.getElementById('priceModeSelect');
  if (pm && pm.value !== state.priceMode) pm.value = state.priceMode;

  // Enable/disable cancel transfer button (if present)
  const cancelBtn = document.getElementById('cancelTransferBtn');
  if (cancelBtn) cancelBtn.disabled = !isPendingTransfer();

  // Update batch transfer status display
  const batchInfo = getBatchTransferInfo();
  const batchStatus = document.getElementById('batchTransferStatus');
  if (batchStatus) {
    if (batchInfo.isActive && batchInfo.removedCount > 0) {
      const count = batchInfo.removedCount;
      batchStatus.textContent = `${count} ${pluralize('player', count)} removed - add ${pluralize('replacement', count)}`;
      batchStatus.style.display = 'block';
    } else {
      batchStatus.style.display = 'none';
    }
  }

  renderPitch();
  renderBench();
  renderTable();

  // Auto-persist state to localStorage after every UI update,
  // but only when a team is actually loaded (avoid overwriting saved data with an empty plan)
  const hasTeam = state.plan && Object.values(state.plan).some(gw => gw?.starting?.length > 0);
  if (hasTeam) {
    try {
      const data = {
        plan: state.plan,
        bank: state.bank,
        viewingGW: state.viewingGW,
        minNavigableGW: state.minNavigableGW,
        priceMode: state.priceMode,
        freeTransfersByGW: state.freeTransfersByGW,
        historicallyUsedChips: state.historicallyUsedChips,
        seasonMarker: state.seasonMarker
      };
      localStorage.setItem('fplplanner-state', JSON.stringify(data));
    } catch (e) {
      // silently fail - localStorage might be full or disabled
    }
  }
}

// Helper function to change GW with validation
function setViewingGW(newGW) {
  // Use minNavigableGW as the minimum boundary (set after team import)
  const minGW = state.minNavigableGW;
  const maxGW = MAX_GAMEWEEK;

  let validGW = newGW;
  if (validGW < minGW) validGW = minGW;
  if (validGW > maxGW) validGW = maxGW;

  state.viewingGW = validGW;

  // cancel any in-progress swap when changing GW
  setPendingSwap(null);

  updateUI();
  renderFixtures();
}

// Helper to check for pending transfers and show message
function checkAndWarnPendingTransfer() {
  if (isPendingTransfer()) {
    showMessage('Finish the pending transfer (Add) or Cancel it first.', 'info');
    return true;
  }
  return false;
}

function changeGW(delta) {
  if (checkAndWarnPendingTransfer()) return;

  const next = state.viewingGW + delta;
  setViewingGW(next);

  // If fixtures sync is enabled, update fixtures GW to match
  if (isFixturesSyncEnabled()) {
    setFixturesGW(next);
  }
}

// Function to sync pitch GW from fixtures navigation (called when sync is ON)
// Export for use by fixtures module
export function syncPitchGWFromFixtures(newGW) {
  if (checkAndWarnPendingTransfer()) {
    // Revert fixtures GW back to match pitch
    setFixturesGW(state.viewingGW);
    return;
  }

  setViewingGW(newGW);
}

// Import team from FPL
async function importTeam() {
  const teamId = document.getElementById('importTeamId')?.value?.trim();
  if (!teamId) {
    showMessage('Enter Team ID', 'error');
    return;
  }

  // Always derive planning GW from fresh bootstrap events so import never
  // inherits a manually navigated future/past viewingGW.
  const freshPlanningGW = getBootstrapPlanningGW();
  const planningGW = freshPlanningGW;
  state.viewingGW = planningGW;
  showMessage(`Loading team (planning GW${planningGW})...`, 'info');

  const data = await loadTeamEntry(teamId, planningGW);

  if (!data || !data.picks) {
    showMessage(getImportErrorMessage(), 'error');
    return;
  }

  // Store manager ID for syncing saved drafts
  state.managerId = teamId;

  // history.baseline is captured inside loadTeamEntry() before managerId is set,
  // so patch it here to ensure resetToImportedTeam() preserves draft accessibility.
  if (history.baseline) history.baseline.managerId = teamId;

  // Persist this team ID to the recent list for future quick-fill.
  addRecentTeamId(teamId);

  // Dismiss the import prompt banner now that the team has been imported
  const importBanner = document.getElementById('import-banner');
  if (importBanner) importBanner.style.display = 'none';

  // Update team ID display in sidebar header
  const teamIdDisplay = document.getElementById('currentTeamId');
  if (teamIdDisplay && state.managerId) {
    teamIdDisplay.textContent = state.managerId;
  }

  // Compare imported GW against the planning GW the user sees (viewingGW),
  // not currentGW, so the toast message matches the banner.
  const importedGW = data._imported_gw || state.importedGW;
  if (importedGW && importedGW !== planningGW) {
    showMessage(
      `⚠️ Imported GW${importedGW} squad (GW${planningGW} picks not yet available). Your current squad may differ if you made transfers since GW${importedGW}.`,
      'info'
    );
  } else {
    showMessage(`Team imported for GW${planningGW}.`, 'success');
  }

  // Set minimum navigable GW to prevent going back before imported team
  state.minNavigableGW = state.viewingGW;
  ensureFreeTransfersByGW();
  ensureHistoricallyUsedChips();

  // reset transient UI state
  resetTransferState();

  // Populate saved teams dropdown for this manager
  await populateSavedTeamsDropdown();

  // Close the menu after import
  closeSidebar();

  updateUI();
  
  // Set default sort to points (descending) after import
  setDefaultSort();
}

// Delete a saved draft
async function deleteDraft(teamid) {
  if (!state.managerId) {
    showMessage('No manager ID available. Import a team first.', 'error');
    return;
  }

  // Prompt for the password used to save this draft — required to confirm deletion
  const password = await showDeleteDraftModal(teamid);
  if (password === null) {
    // User cancelled
    return;
  }
  if (!password) {
    showMessage('Password is required to delete a draft.', 'error');
    return;
  }

  try {
    const response = await fetch('/api/delete-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        teamid: teamid,
        managerid: state.managerId,
        password: password
      })
    });

    const result = await response.json();

    if (response.ok && result.success) {
      showMessage(`Draft "${teamid}" deleted successfully`, 'success');
      forgetDraftPassword(teamid);
      
      // Refresh the saved teams list
      await populateSavedTeamsDropdown();
    } else {
      throw new Error(result.error || 'Delete failed');
    }
  } catch (err) {
    showMessage(`Delete error: ${err.message}`, 'error');
  }
}

// Local Save/Load
function localSave() {
  try {
    const data = {
      plan: state.plan,
      bank: state.bank,
      viewingGW: state.viewingGW,
      minNavigableGW: state.minNavigableGW,
      priceMode: state.priceMode,
      freeTransfersByGW: state.freeTransfersByGW,
      historicallyUsedChips: state.historicallyUsedChips,
      seasonMarker: state.seasonMarker
    };
    localStorage.setItem('fplplanner-state', JSON.stringify(data));
    showMessage('Team saved locally', 'success');
  } catch (e) {
    showMessage('Local save failed', 'error');
  }
}

function localLoad() {
  try {
    const saved = localStorage.getItem('fplplanner-state');
    if (!saved) {
      showMessage('No local save found', 'info');
      return;
    }
    const data = JSON.parse(saved);
    state.plan = data.plan;
    normalizePlanPrices(state.plan);
    state.bank = data.bank;
    state.viewingGW = data.viewingGW;
    state.minNavigableGW = data.minNavigableGW ?? state.viewingGW; // fallback for old saves
    state.priceMode = data.priceMode;
    state.freeTransfersByGW = data.freeTransfersByGW || {};
    state.historicallyUsedChips = data.historicallyUsedChips || {};
    ensureFreeTransfersByGW();
    ensureHistoricallyUsedChips();
    recomputeFreeTransfersFromGW(state.viewingGW);
    updateUI();
    showMessage('Team loaded locally', 'success');
  } catch (e) {
    showMessage('Local load failed', 'error');
  }
}

// Saved teams list management - now fetches from cloud based on manager ID
function refreshSavedTeamsDropdown() {
  populateSavedTeamsDropdown();
}

async function populateSavedTeamsDropdown() {
  const container = document.getElementById('savedDraftsContainer');
  const draftCount = document.getElementById('draftCount');
  const loadSection = document.getElementById('loadSection');
  
  if (!container) {
    console.warn('Saved drafts container not found');
    return;
  }
  
  // Clear existing content
  container.innerHTML = '<p class="helper-text">Loading...</p>';
  
  // Only populate if we have a manager ID
  if (!state.managerId) {
    container.innerHTML = '<p class="helper-text">Import a team to see saved drafts</p>';
    if (draftCount) draftCount.textContent = '(0/5)';
    if (loadSection) loadSection.style.display = 'none';
    return;
  }
  
  try {
    // Fetch saved teams for this manager ID from the server
    const response = await fetch('/api/list-drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ managerid: state.managerId })
    });
    
    if (!response.ok) {
      console.error('Failed to fetch saved drafts');
      container.innerHTML = '<p class="helper-text" style="color: var(--error);">Failed to load drafts</p>';
      return;
    }
    
    const result = await response.json();
    
    if (result.success && result.drafts && result.drafts.length > 0) {
      const count = result.drafts.length;
      if (draftCount) draftCount.textContent = `(${count}/5)`;
      
      let html = '<ul>';
      
      result.drafts.forEach(draft => {
        // Use JSON.stringify for safe JavaScript context escaping
        const jsEscaped = JSON.stringify(draft.teamid).slice(1, -1); // Remove surrounding quotes
        
        // Escape for HTML context (display text)
        const htmlEscaped = draft.teamid
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
        
        html += `
          <li>
            <span onclick="selectDraft('${jsEscaped}')">• ${htmlEscaped}</span>
            <button 
              onclick="deleteDraft('${jsEscaped}')" 
              title="Delete ${htmlEscaped}"
              aria-label="Delete ${htmlEscaped}"
            >
              🗑️
            </button>
          </li>
        `;
      });
      
      html += '</ul>';
      container.innerHTML = html;
      
      if (loadSection) loadSection.style.display = 'block';
    } else {
      container.innerHTML = '<p class="helper-text">No saved drafts yet</p>';
      if (draftCount) draftCount.textContent = '(0/5)';
      if (loadSection) loadSection.style.display = 'none';
    }
  } catch (e) {
    console.error('Failed to load saved teams list:', e);
    container.innerHTML = '<p class="helper-text" style="color: var(--error);">Error loading drafts</p>';
  }
}

// Populate the overwrite list inside the save card
async function populateSaveCardOverwrite() {
  const container = document.getElementById('saveOverwriteContainer');
  if (!container) return;

  if (!state.managerId) {
    container.innerHTML = '<p class="helper-text">Import a team to see saved drafts</p>';
    return;
  }

  container.innerHTML = '<p class="helper-text">Loading...</p>';

  try {
    const response = await fetch('/api/list-drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ managerid: state.managerId })
    });

    if (!response.ok) {
      container.innerHTML = '<p class="helper-text" style="color: var(--error);">Failed to load drafts</p>';
      return;
    }

    const result = await response.json();

    if (result.success && result.drafts && result.drafts.length > 0) {
      let html = '<ul>';
      result.drafts.forEach(draft => {
        const htmlEscaped = draft.teamid
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
        html += `
          <li data-teamid="${htmlEscaped}">
            <span>• ${htmlEscaped}</span>
          </li>
        `;
      });
      html += '</ul>';
      container.innerHTML = html;
    } else {
      container.innerHTML = '<p class="helper-text">No saved drafts yet</p>';
    }
  } catch (e) {
    container.innerHTML = '<p class="helper-text" style="color: var(--error);">Error loading drafts</p>';
  }
}

// Select a draft as the overwrite target in the save card
function selectOverwriteDraft(teamid) {
  selectedOverwriteDraft = teamid;

  // Update visual selection using data-teamid for reliable matching
  document.querySelectorAll('#saveOverwriteContainer li[data-teamid]').forEach(li => {
    if (li.dataset.teamid === teamid) {
      li.classList.add('selected');
    } else {
      li.classList.remove('selected');
    }
  });

  // Pre-fill the draft name field
  const saveTeamId = document.getElementById('saveTeamId');
  if (saveTeamId) saveTeamId.value = teamid;

  // Show overwrite indicator
  const indicator = document.getElementById('overwriteIndicator');
  if (indicator) {
    indicator.textContent = `⚠️ Overwriting: "${teamid}"`;
    indicator.style.display = 'block';
  }

  // Focus the password field for a smooth UX; pre-fill if password remembered
  const savePassword = document.getElementById('savePassword');
  const saveRemember = document.getElementById('saveRememberPassword');
  const remembered = getRememberedDraftPassword(teamid);
  if (savePassword) {
    savePassword.value = remembered;
    if (remembered) savePassword.select(); else savePassword.focus();
  }
  if (saveRemember) saveRemember.checked = !!remembered;
}

// Clear the overwrite selection when the user manually edits the draft name
function onSaveNameInput() {
  const saveTeamId = document.getElementById('saveTeamId');
  if (selectedOverwriteDraft && saveTeamId && saveTeamId.value.trim() !== selectedOverwriteDraft) {
    selectedOverwriteDraft = null;
    document.querySelectorAll('#saveOverwriteContainer li').forEach(li => li.classList.remove('selected'));
    const indicator = document.getElementById('overwriteIndicator');
    if (indicator) indicator.style.display = 'none';
  }
}

// Cloud Load
async function loadTeam() {
  const teamId = selectedDraft; // Use selected draft instead of input field
  const password = document.getElementById('loadPassword')?.value?.trim();

  if (!teamId) {
    showMessage('Please select a draft to load', 'error');
    return;
  }
  
  if (!password) {
    showMessage('Password required', 'error');
    return;
  }

  if (!state.managerId) {
    showMessage('No manager ID available. Import a team first before loading a cloud draft.', 'error');
    return;
  }

  const sideMsg = document.getElementById('sideMsg');
  if (sideMsg) sideMsg.textContent = 'Loading...';

  try {
    const response = await fetch('/api/load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamid: teamId, managerid: state.managerId, password })
    });

    const result = await response.json();

    if (response.ok && result.success) {
      const data = result.data;
      state.plan = data.payload.plan;
      normalizePlanPrices(state.plan);
      state.bank = data.payload.bank;
      state.viewingGW = data.payload.viewingGW;
      state.minNavigableGW = data.payload.minNavigableGW ?? state.viewingGW;
      state.priceMode = data.payload.priceMode;
      state.freeTransfersByGW = data.payload.freeTransfersByGW || {};
      state.historicallyUsedChips = data.payload.historicallyUsedChips || {};
      ensureFreeTransfersByGW();
      ensureHistoricallyUsedChips();
      recomputeFreeTransfersFromGW(state.viewingGW);

      // Remember or forget password based on checkbox
      const loadRemember = document.getElementById('loadRememberPassword');
      if (loadRemember?.checked) {
        rememberDraftPassword(teamId, password);
      } else {
        forgetDraftPassword(teamId);
      }

      updateUI();
      showMessage('Team loaded from cloud!', 'success');
      if (sideMsg) sideMsg.textContent = `✓ Loaded: ${data.label || teamId}`;

      closeSidebar();
    } else {
      throw new Error(result.error || 'Load failed');
    }
  } catch (err) {
    // ✅ Better: differentiate between wrong credentials vs other errors
    const errorMsg = err.message || 'Load failed';
    if (errorMsg.includes('not found') || errorMsg.includes('Invalid password')) {
      showMessage('Saved draft name and/or password incorrect', 'error');
    } else {
      showMessage(`Load error: ${errorMsg}`, 'error');
    }
    if (sideMsg) sideMsg.textContent = `Error: ${errorMsg}`;
  }
}
async function saveTeam() {
  const teamId = document.getElementById('saveTeamId')?.value?.trim();
  const password = document.getElementById('savePassword')?.value?.trim();
  const label = document.getElementById('saveLabel')?.value?.trim();

  const managerId = document.getElementById('saveManagerId')?.value?.trim();

  if (!teamId || !managerId || !password) {
    showMessage('Draft name, manager ID, and password are required.', 'error');
    return;
  }

  const sideMsg = document.getElementById('sideMsg');
  if (sideMsg) sideMsg.textContent = 'Saving...';

  try {
    const payload = {
      plan: state.plan,
      bank: state.bank,
      viewingGW: state.viewingGW,
      minNavigableGW: state.minNavigableGW,
      priceMode: state.priceMode,
      freeTransfersByGW: state.freeTransfersByGW,
      historicallyUsedChips: state.historicallyUsedChips
    };

    const managerId = document.getElementById('saveManagerId')?.value?.trim();

    const response = await fetch('/api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        teamid: teamId, 
        label, 
        password, 
        payload,
        managerid: managerId
      })
    });

    const result = await response.json();

    if (response.ok && result.success) {
      // Remember or forget password based on checkbox
      const saveRemember = document.getElementById('saveRememberPassword');
      if (saveRemember?.checked) {
        rememberDraftPassword(teamId, password);
      } else {
        forgetDraftPassword(teamId);
      }

      showMessage('Team saved to cloud!', 'success');
      if (sideMsg) sideMsg.textContent = `✓ Saved as: ${teamId}`;
      
      // Refresh saved teams list
      refreshSavedTeamsDropdown();
      
      // Close sidebar after successful save
      closeSidebar();
    } else {
      throw new Error(result.error || 'Save failed');
    }
  } catch (err) {
    const errorMsg = err.message || 'Unknown error';
    if (errorMsg.includes('Maximum draft limit')) {
      showMessage('⚠️ Draft limit reached (5/5). Update an existing draft or delete one first.', 'error');
    } else if (errorMsg.includes('Invalid password')) {
      showMessage('Incorrect password. The draft was not updated.', 'error');
    } else {
      showMessage(`Save error: ${errorMsg}`, 'error');
    }
    if (sideMsg) sideMsg.textContent = `Error: ${errorMsg}`;
  }
}
function undoLastAction() {
  if (!history.undoStack.length) {
    showMessage('Nothing to undo.', 'info');
    return;
  }

  const prev = history.undoStack.pop();

  // Replace state contents (preserve object reference)
  Object.keys(state).forEach(k => delete state[k]);
  Object.assign(state, prev);

  updateUI();
  showMessage('Last action undone.', 'success');
}

function resetToImportedTeam() {
  if (!history.baseline) {
    showMessage('No imported team to reset to.', 'error');
    return;
  }

  // Restore baseline state (preserve object reference)
  Object.keys(state).forEach(k => delete state[k]);
  Object.assign(state, JSON.parse(JSON.stringify(history.baseline)));

  // Clear undo history
  history.undoStack = [];

  // Clear batch transfer state, removed/sold cards, and pending swaps (CRUCIAL LINE)
  resetTransferState();

  updateUI();
  showMessage('Team reset to imported state.', 'success');
}

function clearSquad() {
  sellAllPlayers(updateUI);
}

// Captain/Vice-Captain functions
// Logic: When setting a captain/VC on a player who already has the other role,
// swap the roles between the two players (if both roles are currently assigned).
// This prevents losing assignments when clicking on already-assigned players.
function setCaptain(playerId) {
  const team = state.plan[state.viewingGW];
  if (!team) return;

  // Check if player is in starting XI
  const inStarting = team.starting.some(p => p.id === playerId);
  if (!inStarting) {
    showMessage('Only starting XI players can be captain.', 'error');
    return;
  }

  // If this player is currently vice-captain AND there's a captain, swap roles
  if (team.viceCaptain === playerId && team.captain !== null) {
    const oldCaptain = team.captain;
    team.captain = playerId;
    team.viceCaptain = oldCaptain;
    showMessage('Captain and Vice-Captain swapped.', 'success');
  } else {
    team.captain = playerId;
    showMessage('Captain set.', 'success');
  }

  updateUI();
}

function setViceCaptain(playerId) {
  const team = state.plan[state.viewingGW];
  if (!team) return;

  // Check if player is in starting XI
  const inStarting = team.starting.some(p => p.id === playerId);
  if (!inStarting) {
    showMessage('Only starting XI players can be vice-captain.', 'error');
    return;
  }

  // If this player is currently captain AND there's a vice-captain, swap roles
  if (team.captain === playerId && team.viceCaptain !== null) {
    const oldViceCaptain = team.viceCaptain;
    team.viceCaptain = playerId;
    team.captain = oldViceCaptain;
    showMessage('Captain and Vice-Captain swapped.', 'success');
  } else {
    team.viceCaptain = playerId;
    showMessage('Vice-Captain set.', 'success');
  }

  updateUI();
}

// Touch/click handler for captain selector on mobile/tablet
function setupCaptainSelectorTouchHandlers() {
  // Detect if device is touch-capable
  function isTouchDevice() {
    return ('ontouchstart' in window) || 
           (navigator.maxTouchPoints > 0) || 
           (navigator.msMaxTouchPoints > 0) ||
           window.matchMedia('(pointer: coarse)').matches ||
           window.matchMedia('(max-width: 900px)').matches;
  }

  // Only add touch handlers on touch devices
  if (!isTouchDevice()) {
    return;
  }

  // Click handler for badge containers to toggle captain selector
  document.addEventListener('click', (e) => {
    // Check if click is on badge-container, player name, or club crest (badge)
    const badgeContainer = e.target.closest('.badge-container');
    const playerCard = e.target.closest('.player-card');
    
    // Allow triggering from badge-container, player name (.name), or club badge (.badge)
    const nameElement = e.target.closest('.player-card .name');
    const badgeElement = e.target.closest('.badge-container .badge');
    
    if (badgeContainer || (playerCard && (nameElement || badgeElement))) {
      // Get the badge container - either directly or from the player card
      const targetBadgeContainer = badgeContainer || (playerCard ? playerCard.querySelector('.badge-container') : null);
      
      if (!targetBadgeContainer) {
        return;
      }
      
      // Check if click is on a captain button - if so, let it execute normally
      const isCaptainBtn = e.target.closest('.captain-btn');
      if (isCaptainBtn) {
        // After the button click, remove all show-captain-options classes
        setTimeout(() => {
          document.querySelectorAll('.badge-container.show-captain-options').forEach(el => {
            el.classList.remove('show-captain-options');
          });
        }, 50);
        return;
      }

      // Toggle the captain selector for this badge container
      e.stopPropagation();
      
      // First, close any other open captain selectors
      document.querySelectorAll('.badge-container.show-captain-options').forEach(el => {
        if (el !== targetBadgeContainer) {
          el.classList.remove('show-captain-options');
        }
      });
      
      // Toggle this one
      targetBadgeContainer.classList.toggle('show-captain-options');
    } else {
      // Click outside - close all captain selectors
      document.querySelectorAll('.badge-container.show-captain-options').forEach(el => {
        el.classList.remove('show-captain-options');
      });
    }
  });
}

// Switch between desktop right-panel tabs (Transfers / Fixtures)
function switchDesktopTab(tab) {
  const rightPanel = document.getElementById('rightPanel');
  if (!rightPanel) return;

  if (tab === 'fixtures') {
    rightPanel.classList.add('desktop-fixtures-active');
  } else {
    rightPanel.classList.remove('desktop-fixtures-active');
  }

  // Update active state on tab buttons
  const tabBtns = rightPanel.querySelectorAll('.desktop-tab-btn');
  tabBtns.forEach(btn => {
    btn.classList.toggle('desktop-tab-active', btn.dataset.tab === tab);
  });
}

// Switch between mobile tabs (Pitch / Fixtures / Transfers)
function switchMobileTab(tab) {
  const allTabs = ['pitch', 'fixtures', 'transfers'];
  const isDesktop = window.innerWidth >= 769; // matches CSS @media (min-width: 769px)

  // Remove active state from all tab buttons
  allTabs.forEach((t) => {
    const btn = document.getElementById(`tab${t.charAt(0).toUpperCase() + t.slice(1)}`);
    if (btn) btn.classList.remove('tab-active');
  });

  // Remove overlay class from panels
  const fixturesPanel = document.getElementById('fixturesPanel');
  const transferPanel = document.getElementById('transferPanel');
  if (fixturesPanel) fixturesPanel.classList.remove('mobile-panel-active');
  if (transferPanel) transferPanel.classList.remove('mobile-panel-active');

  // Activate the selected tab button
  const activeBtn = document.getElementById(`tab${tab.charAt(0).toUpperCase() + tab.slice(1)}`);
  if (activeBtn) activeBtn.classList.add('tab-active');

  // Show the relevant panel overlay
  if (tab === 'fixtures' && fixturesPanel) {
    if (!isDesktop) {
      // Fixtures panel shown as fullscreen overlay on mobile only;
      // on desktop it is handled by the desktop tab bar (switchDesktopTab)
      fixturesPanel.classList.add('mobile-panel-active');
    }
  } else if (tab === 'transfers' && transferPanel && !isDesktop) {
    // Transfer panel overlay only on mobile; on desktop it is always visible
    transferPanel.classList.add('mobile-panel-active');
  }
  // 'pitch' shows default content; on desktop the right panel is always visible
}

export function initUI() {
  // Inject CSS for two-click swap highlight + placeholder cards
  if (!document.getElementById('plannerInjectedStyle')) {
    const style = document.createElement('style');
    style.id = 'plannerInjectedStyle';
    style.textContent = `
      .player-card.pending-swap {
        outline: 3px solid var(--success);
        box-shadow: 0 0 0 3px var(--success-light);
      }

      /* Placeholder card styling for removed players */
      .player-card.placeholder-card {
        opacity: 0.5;
        position: relative;
        pointer-events: none;
      }

      .placeholder-overlay {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: var(--error-transparent);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        border-radius: 8px;
        z-index: 5;
        pointer-events: auto;
      }

      .reinstate-btn {
        position: absolute;
        top: 8px;
        right: 8px;
        background: rgba(0, 0, 0, 0.9);
        border: none;
        border-radius: 50%;
        width: 32px;
        height: 32px;
        font-size: 20px;
        font-weight: bold;
        color: white;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: all 0.2s;
        box-shadow: 0 2px 4px rgba(0,0,0,0.3);
      }

      .reinstate-btn:hover {
        background: rgba(0, 0, 0, 1);
        transform: scale(1.1);
      }

      .placeholder-text {
        font-size: 16px;
        font-weight: 900;
        color: white;
        text-shadow: 0 2px 4px rgba(0,0,0,0.5);
        letter-spacing: 1px;
      }

      .placeholder-position {
        font-size: 11px;
        font-weight: 800;
        color: rgba(255, 255, 255, 0.9);
        background: rgba(0, 0, 0, 0.4);
        padding: 1px 5px;
        border-radius: 3px;
        letter-spacing: 0.5px;
        margin-top: 2px;
      }

      .placeholder-price {
        font-size: 13px;
        font-weight: 700;
        color: var(--success);
        margin-top: 4px;
        text-shadow: 0 1px 2px rgba(0,0,0,0.5);
      }

      /* Status flag in player table - using emoji flags */
      .table-status-flag {
        font-size: 16px;
        cursor: help;
        display: inline-block;
        line-height: 1;
      }
    `;
    document.head.appendChild(style);
  }

  // Bank input should be editable and reflect state.bank
  const bankInput = document.getElementById('bankInput');
  if (bankInput) {
    bankInput.addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (!Number.isFinite(v) || v < 0) {
        e.target.value = state.bank.toFixed(1);
        return;
      }
      state.bank = v;
      updateUI();
    });
  }

  // Pressing Enter/Return on the FT inputs should commit the value (important on mobile
  // where the on-screen keyboard "Done" key does not always trigger blur/change).
  ['freeTransfersInput', 'freeTransfersInputMobile'].forEach((id) => {
    const ftInput = document.getElementById(id);
    if (ftInput) {
      ftInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          ftInput.blur();
        }
      });
    }
  });

  // Expose nav + actions used by inline onclicks in index.html
  window.changeGW = changeGW;
  window.syncPitchGWFromFixtures = syncPitchGWFromFixtures;
  window.removePlayer = (playerId, source) => removePlayer(playerId, source, updateUI);
  window.reinstatePlayer = (playerId) => reinstatePlayer(playerId, updateUI);
  window.substitutePlayer = (playerId) => substitutePlayer(playerId, updateUI);
  window.onPlayerCardClick = function (playerId, source) {
    const pending = getPendingSwap();
    if (pending) {
      // A swap is already armed: complete (or cancel) it without opening the modal.
      window.substitutePlayer(playerId);
    } else {
      // Normal behaviour: open the player info modal.
      window.showSquadPlayerInfo(playerId, source);
    }
  };
  window.addSelectedToSquad = () => addSelectedToSquad(updateUI);
  window.cancelTransfer = () => cancelTransfer(updateUI);
  window.togglePlayerMark = (playerId) => togglePlayerMark(playerId, updateUI);
  window.importTeam = importTeam;
  window.localSave = localSave;
  window.localLoad = localLoad;
  window.saveTeam = saveTeam;
  window.loadTeam = loadTeam;
  window.deleteDraft = deleteDraft;
  window.toggleCard = toggleCard;
  window.selectDraft = selectDraft;
  window.selectOverwriteDraft = selectOverwriteDraft;
  window.onSaveNameInput = onSaveNameInput;
  window.undoLastAction = undoLastAction;
  window.resetToImportedTeam = resetToImportedTeam;
  window.clearSquad = clearSquad;
  window.startFreshSquad = () => startFreshSquad(updateUI);
  window.setCaptain = setCaptain;
  window.setViceCaptain = setViceCaptain;
  window.donatePlaceholder = () => showMessage('Donate feature coming soon! This is a placeholder for now.', 'info');
  window.closeSidebar = closeSidebar;
  window.changePriceMode = (value) => {
    state.priceMode = value;
    updateUI();
  };
  window.onFreeTransfersInputChange = (value) => {
    const gw = state.viewingGW;
    const chip = state.plan?.[gw]?.chip || null;
    const skipDeduction = chip === 'wildcard' || chip === 'freehit';
    // The input now displays *remaining* FTs for this week (total minus transfers already made).
    // When the user edits it we need to back-calculate and store the correct *total* so that
    // recomputeFreeTransfersFromGW continues to work correctly for future weeks.
    const transfers = skipDeduction ? 0 : countTransfersInGW(gw);
    const totalValue = Number(value) + transfers;
    setFreeTransfersForGW(gw, totalValue);
    recomputeFreeTransfersFromGW(gw);
    updateUI();
  };
  window.setHistoricalChipUsed = (chipType, isUsed) => setHistoricalChipUsedForPlanning(chipType, isUsed, updateUI);

  // Open sidebar and expand the cloud save card
  window.openCloudSave = function() {
    const sb = document.getElementById('sidebar');
    if (!sb || !sb.classList.contains('open')) {
      toggleSidebarMenu();
    }
    setTimeout(() => {
      document.querySelectorAll('.expandable-card').forEach(c => { c.style.display = 'none'; });
      document.querySelectorAll('.action-card').forEach(ac => ac.classList.remove('active'));
      const saveCard = document.getElementById('saveCard');
      if (saveCard) saveCard.style.display = 'block';

      // Reset overwrite state and form fields
      selectedOverwriteDraft = null;
      const saveTeamId = document.getElementById('saveTeamId');
      if (saveTeamId) saveTeamId.value = '';
      const saveManagerId = document.getElementById('saveManagerId');
      if (saveManagerId) saveManagerId.value = state.managerId || '';

      const savePassword = document.getElementById('savePassword');
      if (savePassword) savePassword.value = '';
      const indicator = document.getElementById('overwriteIndicator');
      if (indicator) indicator.style.display = 'none';

      // Refresh overwrite candidates
      populateSaveCardOverwrite();
    }, 100);
  };

  // Expose updateUI so it can be called from fixtures.js
  window.updateUI = updateUI;

  // Expose chip selection function
  window.selectChip = (chipType) => selectChip(chipType, updateUI);

  // Mobile tab navigation
  window.switchMobileTab = switchMobileTab;

  // Desktop right-panel tab navigation
  window.switchDesktopTab = switchDesktopTab;

  // Setup sidebar event handlers
  setupSidebarHandlers();

  // Setup touch/click handlers for captain selector on mobile
  setupCaptainSelectorTouchHandlers();

  // Delegated click handler for the overwrite list in the save card
  const overwriteContainer = document.getElementById('saveOverwriteContainer');
  if (overwriteContainer) {
    overwriteContainer.addEventListener('click', (e) => {
      const li = e.target.closest('li[data-teamid]');
      if (li) selectOverwriteDraft(li.dataset.teamid);
    });
  }

  // Populate saved teams dropdown
  populateSavedTeamsDropdown();

  // Recent Team IDs: render saved suggestions and attach focus/blur handlers.
  renderRecentTeamIds();
  const importInput = document.getElementById('importTeamId');
  const recentContainer = document.getElementById('recentTeamIds');
  // Delay (ms) before hiding suggestions so a click/tap on an item registers first.
  const SUGGESTION_HIDE_DELAY = 150;
  if (importInput && recentContainer) {
    importInput.addEventListener('focus', () => {
      renderRecentTeamIds();
      if (getRecentTeamIds().length) recentContainer.style.display = 'block';
    });
    // Hide suggestions when focus leaves both the input and the list.
    importInput.addEventListener('blur', () => {
      setTimeout(() => {
        if (!document.activeElement || !recentContainer.contains(document.activeElement)) {
          recentContainer.style.display = 'none';
        }
      }, SUGGESTION_HIDE_DELAY);
    });
    recentContainer.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!document.activeElement || (!recentContainer.contains(document.activeElement) && document.activeElement !== importInput)) {
          recentContainer.style.display = 'none';
        }
      }, SUGGESTION_HIDE_DELAY);
    });
  }

  // Close suggestions when clicking outside the import card.
  const importCard = document.getElementById('importCard');
  document.addEventListener('click', (e) => {
    if (importCard && !importCard.contains(e.target)) {
      if (recentContainer) recentContainer.style.display = 'none';
    }
  });

  // Sync right panel height to pitch+bench column on desktop so they stay
  // matched regardless of zoom level. Uses ResizeObserver so it reacts to any
  // layout change (content, zoom, window resize) without polling.
  (function syncRightPanelHeight() {
    const mainCol = document.getElementById('mainColumn');
    const rightPanel = document.getElementById('rightPanel');
    if (!mainCol || !rightPanel) return;

    const ro = new ResizeObserver(() => {
      if (window.innerWidth >= 769) {
        rightPanel.style.height = mainCol.getBoundingClientRect().height + 'px';
      } else {
        rightPanel.style.height = '';
      }
    });
    ro.observe(mainCol);
  })();

  updateUI();
}
