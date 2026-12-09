/* ============================================================
   SETTINGS MODULE — ADMIN JS
   PUPLC Scheduling System
   ============================================================ */

const settingsWrapper  = document.getElementById('settingsWrapper');
const IS_LOCKED        = settingsWrapper?.getAttribute('data-locked') === 'true';
const LOCKED_DETAIL    = settingsWrapper?.getAttribute('data-locked-detail') || '';

/* Per-AY status: { [ay_id]: { isfinalized, has_published } } */
let AY_STATUS = {};
try {
  const raw = document.getElementById('ay-status-full');
  if (raw) AY_STATUS = JSON.parse(raw.textContent);
} catch(e) { AY_STATUS = {}; }

/* ── Tabs ───────────────────────────────────────────────── */
function _activateTab(target) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  const btn = document.querySelector(`.tab-btn[data-tab="${target}"]`);
  if (btn) btn.classList.add('active');
  document.getElementById('tab-' + target)?.classList.add('active');
}

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    _activateTab(target);
    localStorage.setItem('settings_active_tab', target);
  });
});

/* ── Modal helpers ──────────────────────────────────────── */
function openSModal(id) {
  const el = document.getElementById(id);
  if (el) { el.style.display = 'flex'; }
}
function closeSModal(id) {
  const el = document.getElementById(id);
  if (el) { el.style.display = 'none'; }
}

/* Legacy aliases kept for backward compatibility */
function openModal(id)  { openSModal(id); }
function closeModal(id) { closeSModal(id); }

/* ── Generic delete/remove confirmation ────────────────────
   Replaces the browser's native confirm() popup for every small inline
   delete on this page with the app's own styled modal. Pass what to show
   and a callback to run only if the admin actually confirms. */
let _gcPendingCallback = null;
function _confirmAction({ title = 'REMOVE ITEM', sub = '', body = '', confirmLabel = 'Remove' } = {}, onConfirm) {
  document.getElementById('gcTitle').textContent          = title;
  document.getElementById('gcSub').textContent             = sub;
  document.getElementById('gcBody').textContent             = body;
  document.getElementById('gcConfirmLabel').textContent    = confirmLabel;
  _gcPendingCallback = onConfirm;
  openSModal('modalGenericConfirm');
}
function _doGenericConfirm() {
  const cb = _gcPendingCallback;
  _gcPendingCallback = null;
  closeSModal('modalGenericConfirm');
  if (cb) cb();
}

/* Close on overlay click */
document.querySelectorAll('.s-modal').forEach(m => {
  m.addEventListener('click', e => { if (e.target === m) closeSModal(m.id); });
});

/* ── Lock-state UI helpers ──────────────────────────────── */

/*
 * markTableActionsLocked — applies lock styling to non-AY td-action cells
 * (emp/desig) when the global lock is active.
 */
function markTableActionsLocked() {
  if (!IS_LOCKED) return;
  /* Skip AY rows — those use ay-row-btn, not td-action */
  document.querySelectorAll('.td-action:not(.ay-row-cell)').forEach(td => {
    td.classList.add('locked');
    td.title = `Settings locked: ${LOCKED_DETAIL}. Click to view in read-only mode.`;
    td.setAttribute('data-originally-locked', 'true');
  });
}

/*
 * validateAndOpen — called instead of directly opening an edit modal.
 * If locked → shows the lock-warning modal first.
 * If not locked → opens the target modal in edit mode.
 */
let _pendingModalId   = null;
let _pendingViewFn    = null;  /* fn to call once modal is open, to populate fields */

function validateAndOpen(modalId, populateFn) {
  if (!IS_LOCKED) {
    populateFn();
    openEditModal(modalId);
    return;
  }
  /* Locked: queue and show warning */
  _pendingModalId = modalId;
  _pendingViewFn  = populateFn;
  showLockWarning(modalId);
}

function showLockWarning(modalId) {
  const labels = {
    modalAY:          { sub: 'Academic Year configuration', field: 'ay' },
    modalEditEmpType: { sub: 'Faculty Hours',      field: 'et' },
    modalEditDesig:   { sub: 'Designee Hours',      field: 'desig' },
  };
  const info = labels[modalId] || { sub: 'this section', field: null };
  document.getElementById('lockWarnSub').textContent  = info.sub;
  document.getElementById('lockWarnBody').innerHTML   =
    `A <strong>Published</strong> schedule is active for the current term`
    + (LOCKED_DETAIL ? ` <strong>(${LOCKED_DETAIL})</strong>` : '')
    + `.<br><br>Editing this section is restricted to prevent accidental changes to a live schedule.<br><br>`
    + `You may <strong>view the current settings in read-only mode</strong>, or cancel.`;
  /* Store which field prefix the view-only mode should apply to */
  document.getElementById('modalLockWarning').dataset.targetField = info.field;
  openSModal('modalLockWarning');
}

/* Called when user chooses "View Only" in the lock warning modal */
function openViewOnly() {
  closeSModal('modalLockWarning');
  if (!_pendingViewFn || !_pendingModalId) return;
  _pendingViewFn();
  openViewOnlyModal(_pendingModalId);
  _pendingModalId = _pendingViewFn = null;
}

/* Called when admin chooses "Edit Anyway" — bypasses the lock for constraint-hour edits */
function openEditAnyway() {
  closeSModal('modalLockWarning');
  if (!_pendingViewFn || !_pendingModalId) return;
  _pendingViewFn();
  openEditModal(_pendingModalId);
  _pendingModalId = _pendingViewFn = null;
}

function openEditModal(id) {
  /* Ensure view-only mode is cleared */
  setViewOnlyMode(id, false);
  openSModal(id);
}

function openViewOnlyModal(id) {
  setViewOnlyMode(id, true);
  openSModal(id);
}

function setViewOnlyMode(modalId, isViewOnly) {
  const box = document.querySelector(`#${modalId} .s-modal-box`);
  if (!box) return;

  /* Toggle CSS class that hides save button + disables inputs */
  box.classList.toggle('modal-viewonly', isViewOnly);

  /* Disable / enable all inputs inside the modal */
  box.querySelectorAll('input, select, textarea').forEach(el => {
    if (el.type === 'hidden') return;
    el.disabled = isViewOnly;
  });

  /* Derive prefix from modal ID */
  const prefixMap = {
    modalAY:          'ay',
    modalEditEmpType: 'et',
    modalEditDesig:   'desig',
  };
  const prefix = prefixMap[modalId];

  /* Show / hide view-only badge and notice */
  if (prefix) {
    const badge  = document.getElementById(`${prefix}-view-badge`);
    const notice = document.getElementById(`${prefix}-view-notice`);
    const text   = document.getElementById(`${prefix}-view-notice-text`);
    if (badge)  badge.style.display  = isViewOnly ? 'inline-flex' : 'none';
    if (notice) notice.style.display = isViewOnly ? 'flex' : 'none';
    if (text && isViewOnly) {
      text.textContent = LOCKED_DETAIL
        ? `Editing locked — Published schedule exists for ${LOCKED_DETAIL}. Showing current values in read-only mode.`
        : 'Editing locked — a Published schedule is active. Showing read-only values.';
    }
  }
}

/* ── Time helpers ───────────────────────────────────────── */
const TIMES = (() => {
  const list = [];
  for (let total = 7 * 60 + 30; total <= 21 * 60; total += 30) {
    const h    = Math.floor(total / 60);
    const m    = total % 60;
    const hh   = h % 12 || 12;
    const ampm = h < 12 ? 'AM' : 'PM';
    const mm   = m === 0 ? '00' : '30';
    const val  = `${String(h).padStart(2,'0')}:${mm}`;
    list.push({ val, label: `${hh}:${mm} ${ampm}` });
  }
  return list;
})();

function buildTimeSelect(el, selectedVal) {
  if (!el) return;
  el.innerHTML = '';
  TIMES.forEach(t => {
    const opt      = document.createElement('option');
    opt.value      = t.val;
    opt.textContent = t.label;
    if (selectedVal && t.val === selectedVal) opt.selected = true;
    el.appendChild(opt);
  });
}

function clean(v) { return (v && v !== 'None') ? v : ''; }

/* ── ACADEMIC YEAR MODAL ────────────────────────────────── */

function _ayTagError(msg) {
  const wrap = document.getElementById('ay-tag-error');
  const el   = document.getElementById('ay-tag-error-msg');
  if (el)   el.textContent = msg || '';
  if (wrap) wrap.style.display = msg ? '' : 'none';
}

/* Validates completed year values — returns null if valid, error string if invalid.
   Returns null (no error) for empty/incomplete inputs so we don't fire while typing. */
function _validateAYYears(ys, ye) {
  if (!ys || !ye) return null; // Incomplete — caller decides
  const y1 = parseInt(ys), y2 = parseInt(ye);
  if (isNaN(y1) || isNaN(y2)) return null;
  if (y1 >= y2) return `Invalid: ${y1}–${y2}. The start year must come before the end year (e.g. 2025–2026).`;
  if (y2 - y1 !== 1) return `Invalid: ${y1}–${y2}. An Academic Year must span exactly one year (e.g. 2025–2026, not 2025–2027).`;

  const currentYear    = new Date().getFullYear();
  const maxExistingEnd = parseInt(document.getElementById('ay_max_year_end')?.value || '0');
  const isAddMode      = (document.getElementById('ay_form_action')?.value || 'add') === 'add';

  // Block AYs that are already in the past
  if (y2 <= currentYear) return `Cannot create AY ${y1}–${y2}. That Academic Year is already in the past.`;

  // In add mode: block duplicates (if y2 ≤ maxExistingEnd, this AY is already in the sequence)
  if (isAddMode && maxExistingEnd > 0 && y2 <= maxExistingEnd) {
    return `AY ${y1}–${y2} already exists. Use the edit (pencil) button on that row to modify it.`;
  }

  // Block forward gaps: the next AY starts the year the last one ends
  // (2026-2027 -> 2027-2028). `> maxExistingEnd + 1` let 2028-2029 through.
  if (isAddMode && maxExistingEnd > 0 && y1 > maxExistingEnd) {
    return `Cannot skip years. The next Academic Year to add must be AY ${maxExistingEnd}–${maxExistingEnd + 1}, not ${y1}–${y2}.`;
  }

  return null;
}

/* Used on form submit — also catches fully missing values */
function _requireAYYears(ys, ye) {
  if (!ys || !ye || ys.length < 4 || ye.length < 4) return 'Academic Year tag is required (e.g. AY 2025-2026).';
  return _validateAYYears(ys, ye);
}

/* The Academic Year tag is TYPED (or picked from suggestions). Accepted:
   2027-2028 · 27-28 · 2728 · 20272028 — with or without "AY", spaces, "–" or "/".
   Returns { y1, y2 } (full years) or { error }; '' (nothing typed) returns {}.
   Saved and shown as "AY 27-28", the existing format. */
function _parseAYTag(raw) {
  const t = String(raw || '').trim().toUpperCase().replace(/^A\.?\s*Y\.?\s*/, '').replace(/\s+/g, ' ').trim();
  if (!t) return {};
  const HOW = 'Type the Academic Year as 2027-2028, 27-28 or 2728.';
  let m, y1, y2;
  if ((m = t.match(/^(\d{4})\s*[-–—/ ]\s*(\d{4})$/)) || (m = t.match(/^(\d{4})(\d{4})$/))) {
    y1 = +m[1]; y2 = +m[2];
  } else if ((m = t.match(/^(\d{2})\s*[-–—/ ]\s*(\d{2})$/)) || (m = t.match(/^(\d{2})(\d{2})$/))) {
    y1 = 2000 + +m[1]; y2 = 2000 + +m[2];
    // "2027" typed alone reads as 20-27 — not an AY. Say what is wrong instead.
    if (/^\d{4}$/.test(t) && y2 - y1 !== 1) {
      return { error: `"${t}" is not an Academic Year. ${HOW}` };
    }
  } else {
    return { error: `"${String(raw).trim()}" is not a valid Academic Year. ${HOW}` };
  }
  if (y1 < 2000 || y2 > 2099) return { error: `${y1}–${y2} is out of range. ${HOW}` };
  return { y1, y2 };
}
const _ayLabel = (y1, y2) => `AY ${String(y1).slice(2)}-${String(y2).slice(2)}`;

/* Re-checks the typed tag: error, or the "will be saved as" preview + hidden fields. */
function _syncAYTag({ final = false } = {}) {
  // Edit mode: the tag is the existing row's identity (read-only) — nothing to re-check.
  if ((document.getElementById('ay_form_action')?.value || 'add') === 'edit') return null;
  const inp = document.getElementById('ay_tag_display');
  const prev = document.getElementById('ay-tag-preview');
  const prevTxt = document.getElementById('ay-tag-preview-text');
  const setHidden = (a, b) => {
    document.getElementById('ay_year_start').value = a;
    document.getElementById('ay_year_end').value   = b;
  };
  if (prev) prev.style.display = 'none';
  const p = _parseAYTag(inp ? inp.value : '');
  if (p.error || p.y1 === undefined) {
    setHidden('', '');
    // While typing, only complain once it can no longer become valid; on blur/submit always.
    const partial = !final && /^(A\.?\s*Y\.?\s*)?\d{0,4}\s*[-–—/ ]?\s*\d{0,4}$/i.test((inp?.value || '').trim());
    _ayTagError(p.error && !partial ? p.error : (final && p.y1 === undefined ? 'Academic Year tag is required (e.g. 2027-2028).' : null));
    return null;
  }
  const err = _validateAYYears(String(p.y1), String(p.y2));
  if (err) { setHidden('', ''); _ayTagError(err); return null; }
  _ayTagError(null);
  setHidden(p.y1, p.y2);
  if (prev && prevTxt) { prevTxt.textContent = `Will be saved as ${_ayLabel(p.y1, p.y2)}`; prev.style.display = ''; }
  if (final && inp) inp.value = _ayLabel(p.y1, p.y2);   // tidy the field to the saved format
  return p;
}

/* Add mode: the next Academic Year in sequence pre-filled; anything typed is still
   parsed and validated (_syncAYTag). */
function _buildAYOptions() {
  const inp = document.getElementById('ay_tag_display');
  if (!inp) return;
  const maxEnd = parseInt(document.getElementById('ay_max_year_end')?.value || '0');
  const cy   = new Date().getFullYear();
  const base = maxEnd > 0 ? maxEnd : (cy - 1);
  inp.readOnly = false;
  inp.value = _ayLabel(base, base + 1);
  _syncAYTag();
}

function openAYModal() {
  document.getElementById('ay_modal_title').innerText    = 'ADD NEW ACADEMIC YEAR';
  document.getElementById('ay_submit_btn').textContent   = 'ADD CALENDAR';
  document.querySelectorAll('#modalAY input[type="date"]').forEach(i => { i.value = ''; i.removeAttribute('min'); });
  document.getElementById('ay_form_action').value = 'add';
  _ayTagError(null);
  _buildAYOptions();
  openEditModal('modalAY');
}

/* Typing / picking a suggestion re-checks the tag and sets the hidden start/end years */
document.getElementById('ay_tag_display')?.addEventListener('input',  () => _syncAYTag());
document.getElementById('ay_tag_display')?.addEventListener('change', () => _syncAYTag({ final: true }));
document.getElementById('ay_tag_display')?.addEventListener('blur',   () => _syncAYTag({ final: true }));
/* Editing a date after an error clears it; the next save re-checks everything. */
document.querySelectorAll('#modalAY input[type="date"]').forEach(i => i.addEventListener('change', () => _ayTagError(null)));

/* Returns an error string if the semester duration falls outside the configured
   min/max span (Settings → Hard Constraints → Semester Span Limits), else null.
   Summer is a short term by design and has its own, separately-configured bounds
   (default ~1 month) rather than the two regular semesters' (default 15 weeks).
   Reads live from _hcState — same page, populated by initHCToggles() before this
   modal can be opened — so the modal always reflects whatever's currently saved. */
function _checkSemDuration(startId, endId, label) {
  const s = document.getElementById(startId)?.value;
  const e = document.getElementById(endId)?.value;
  if (!s || !e) return null; // optional semesters (e.g. summer) may be blank
  const start = new Date(s), end = new Date(e);
  if (isNaN(start) || isNaN(end)) return null;
  if (end <= start) return `${label}: end date must be after start date.`;

  const spanEnabled = ('hc_sem_span_enabled' in _hcState) ? (Number(_hcState.hc_sem_span_enabled) !== 0) : true;
  if (!spanEnabled) return null;

  const isSummer = label === 'Summer';
  const minWeeks = Number(isSummer ? (_hcState.hc_sem_summer_min_weeks ?? 4)  : (_hcState.hc_sem_reg_min_weeks ?? 15));
  const maxRaw   = isSummer ? _hcState.hc_sem_summer_max_weeks : _hcState.hc_sem_reg_max_weeks;
  const maxWeeks = (maxRaw !== undefined && maxRaw !== null && maxRaw !== '') ? Number(maxRaw) : null;

  const days  = Math.floor((end - start) / (24 * 60 * 60 * 1000));
  const weeks = days / 7;
  if (minWeeks > 0 && weeks < minWeeks) return `${label}: must span at least ${minWeeks} week${minWeeks === 1 ? '' : 's'}.`;
  if (maxWeeks && weeks > maxWeeks)     return `${label}: must not span more than ${maxWeeks} week${maxWeeks === 1 ? '' : 's'}.`;
  return null;
}

/* Block form submission if AY years are missing or invalid.
   Re-parses the visible tag input so the correct error shows even when
   hidden year fields were cleared by a prior inline validation. */
document.querySelector('#modalAY form')?.addEventListener('submit', function(e) {
  // Edit mode keeps the row's own years (the tag is read-only there).
  const isEdit = (document.getElementById('ay_form_action')?.value || 'add') === 'edit';
  let y1, y2;
  if (isEdit) {
    y1 = document.getElementById('ay_year_start').value;
    y2 = document.getElementById('ay_year_end').value;
  } else {
    const p = _syncAYTag({ final: true });
    if (!p) {
      e.preventDefault();
      document.getElementById('ay_tag_display')?.focus();
      return false;
    }
    y1 = String(p.y1); y2 = String(p.y2);
  }

  const err = _requireAYYears(y1, y2);
  if (err) {
    e.preventDefault();
    _ayTagError(err);
    document.getElementById('ay_tag_display')?.focus();
    return false;
  }

  // Validate each semester spans at least 2 months
  const semErrors = [
    _checkSemDuration('ay_s1s', 'ay_s1e', '1st Semester'),
    _checkSemDuration('ay_s2s', 'ay_s2e', '2nd Semester'),
    _checkSemDuration('ay_s3s', 'ay_s3e', 'Summer'),
  ].filter(Boolean);
  // Same rule the server applies: a semester's dates fall within the AY's two years.
  [['ay_s1s', 'ay_s1e', '1st Semester'], ['ay_s2s', 'ay_s2e', '2nd Semester'], ['ay_s3s', 'ay_s3e', 'Summer']]
    .forEach(([a, b, label]) => {
      const ys = [a, b].map(id => document.getElementById(id)?.value).filter(Boolean).map(v => v.slice(0, 4));
      if (ys.some(y => y !== y1 && y !== y2)) semErrors.push(`${label} dates must fall within ${y1} or ${y2}.`);
    });
  e.preventDefault();
  if (semErrors.length) {
    _ayTagError(semErrors[0]);
    return false;
  }

  // Sync hidden fields before the form posts (they may have been cleared)
  document.getElementById('ay_year_start').value = y1;
  document.getElementById('ay_year_end').value   = y2;
  _submitAYForm(this);
});

/* Posted in the background: a server-side error is shown inside the still-open form, with
   everything typed kept, instead of reloading the page and losing the form. */
async function _submitAYForm(form) {
  const btn = document.getElementById('ay_submit_btn');
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving…'; }
  try {
    const resp = await fetch(form.action, {
      method: 'POST', body: new FormData(form),
      headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin',
    });
    const data = await resp.json().catch(() => ({}));
    if (data.success) { location.reload(); return; }
    _ayTagError((data.error || 'Could not save the Academic Year.').replace(/^Validation Error:\s*/, ''));
    document.getElementById('ay-tag-error')?.scrollIntoView({ block: 'nearest' });
  } catch (err) {
    _ayTagError('Network error — nothing was saved. Please try again.');
  }
  if (btn) { btn.disabled = false; btn.textContent = label; }
}

/* Populated once the user resolves the warning modal, then the edit modal is opened */
let _pendingAYPopulate = null;

function prepareAY(el) {
  const d               = el.dataset;
  const ayId            = d.id;
  const isFinalized     = d.finalized === 'true';
  const hasPub          = d.haspub    === 'true';
  const computedStatus  = d.status    || 'current';

  const populate = () => {
    _ayTagError(null);
    document.getElementById('ay_modal_title').innerText  = isFinalized ? 'VIEW ACADEMIC YEAR' : 'EDIT ACADEMIC YEAR';
    document.getElementById('ay_submit_btn').textContent = 'SAVE CALENDAR';
    document.getElementById('ay_form_action').value      = 'edit';
    document.getElementById('ay_year_start').value = d.start;
    document.getElementById('ay_year_end').value   = d.end;
    const inp = document.getElementById('ay_tag_display');
    if (inp) {
      // An existing Academic Year's tag is its identity — shown, not editable.
      inp.value = `AY ${d.start?.slice(2)}-${d.end?.slice(2)}`;
      inp.readOnly = true;
      const prev = document.getElementById('ay-tag-preview');
      if (prev) prev.style.display = 'none';
    }
    /* Forward-only rule: only enforce min=today on fields that are already today or future.
       Past-dated fields (already elapsed sems) get no min so they pass browser validation
       unchanged — the backend handles it if the admin actually edits them. */
    const today = new Date().toISOString().slice(0, 10);
    const setDateForward = (id, raw) => {
      const el = document.getElementById(id);
      if (!el) return;
      const val = clean(raw);
      el.value = val;
      if (!val || val < today) el.removeAttribute('min');
      else el.min = today;
    };
    setDateForward('ay_s1s', d.s1s);
    setDateForward('ay_s1e', d.s1e);
    setDateForward('ay_s2s', d.s2s);
    setDateForward('ay_s2e', d.s2e);
    setDateForward('ay_s3s', d.s3s);
    setDateForward('ay_s3e', d.s3e);
  };

  if (isFinalized) {
    populate();
    openViewOnlyModal('modalAY');
    const notice = document.getElementById('ay-view-notice');
    const text   = document.getElementById('ay-view-notice-text');
    const icon   = notice?.querySelector('i');
    if (icon) icon.className = 'fas fa-lock';
    if (text) text.textContent = 'This Academic Year is finalized and cannot be edited.';
    return;
  }

  if (hasPub) {
    /* Has a published schedule — allow edits but dates can only move forward (min enforced) */
    populate();
    openEditModal('modalAY');
    const notice  = document.getElementById('ay-view-notice');
    const text    = document.getElementById('ay-view-notice-text');
    const icon    = notice?.querySelector('i');
    if (notice) notice.style.display = 'flex';
    if (icon)   { icon.className = 'fas fa-forward'; }
    if (text)   text.textContent = 'This Academic Year has a Published schedule. Dates can only be adjusted forward, not backward.';
    return;
  }

  if (computedStatus === 'past') {
    /* Past AY — warn before allowing edits */
    _pendingAYPopulate = populate;
    openSModal('modalAYPast');
    return;
  }

  populate();
  openEditModal('modalAY');
}

/* Called when user chooses "Continue Changes" in the AY warning modal */
function ayWarnContinue() {
  closeSModal('modalAYWarning');
  if (_pendingAYPopulate) {
    _pendingAYPopulate();
    _pendingAYPopulate = null;
    openEditModal('modalAY');
  }
}

/* Called when user chooses "Apply to Future Schedules Only" */
function ayWarnFuture() {
  closeSModal('modalAYWarning');
  if (_pendingAYPopulate) {
    _pendingAYPopulate();
    _pendingAYPopulate = null;
    openEditModal('modalAY');
  }
}

/* Called when user chooses "Edit Anyway" from the Past AY warning modal */
function ayPastContinue() {
  closeSModal('modalAYPast');
  if (_pendingAYPopulate) {
    _pendingAYPopulate();
    _pendingAYPopulate = null;
    openEditModal('modalAY');
  }
}

/* ── FINALIZE ACADEMIC YEAR ─────────────────────────────── */
function openFinalizeModal(ayId) {
  document.getElementById('finalizeAYId').value = ayId;
  const yy1 = ayId.slice(2, 4), yy2 = ayId.slice(4);
  document.getElementById('finalizeAYLabel').textContent = `AY ${yy1}-${yy2}`;
  openSModal('modalFinalizeAY');
}

/* ── DELETE ACADEMIC YEAR ───────────────────────────────── */
function openDeleteAYModal(ayId) {
  document.getElementById('deleteAYId').value = ayId;
  const yy1 = ayId.slice(2, 4), yy2 = ayId.slice(4);
  document.getElementById('deleteAYLabel').textContent = `AY ${yy1}-${yy2}`;
  openSModal('modalDeleteAY');
}

/* ── EMPLOYEE TYPE MODAL ────────────────────────────────── */

/* Pre-build time selects */
['modal_et_rs','modal_et_re','modal_et_ps','modal_et_pe'].forEach(id => {
  buildTimeSelect(document.getElementById(id), null);
});

function prepareEmp(el) {
  const d = el.dataset;
  const isPartTime = d.name === 'Part-time';
  const populate = () => {
    document.getElementById('et_name_label').innerText = d.name;
    document.getElementById('modal_et_id').value       = d.id;
    document.getElementById('modal_et_reg').value      = clean(d.rl)  || '';
    document.getElementById('modal_et_pt').value       = clean(d.ptl) || '';
    document.getElementById('modal_et_sub').value      = clean(d.sub) || '';

    const regRow = document.getElementById('et_reg_hours_row');
    if (regRow) regRow.style.display = isPartTime ? 'none' : '';

    // Clear regular hours for Part-time so they aren't saved (disabled fields aren't submitted)
    const rsEl = document.getElementById('modal_et_rs');
    const reEl = document.getElementById('modal_et_re');
    if (isPartTime) {
      buildTimeSelect(rsEl, null);
      buildTimeSelect(reEl, null);
      if (rsEl) rsEl.disabled = true;
      if (reEl) reEl.disabled = true;
    } else {
      buildTimeSelect(rsEl, clean(d.rs) || null);
      buildTimeSelect(reEl, clean(d.re) || null);
      if (rsEl) rsEl.disabled = false;
      if (reEl) reEl.disabled = false;
    }

    buildTimeSelect(document.getElementById('modal_et_ps'), clean(d.ps) || null);
    buildTimeSelect(document.getElementById('modal_et_pe'), clean(d.pe) || null);
    const restrict = d.restrict !== 'false';
    const cb  = document.getElementById('modal_et_restrict');
    const hid = document.getElementById('modal_et_restrict_hidden');
    const lbl = document.getElementById('modal_et_restrict_label');
    if (cb)  cb.checked = restrict;
    if (hid) hid.value  = restrict ? 'true' : 'false';
    if (lbl) lbl.textContent = restrict
      ? 'ON — schedules must fall within the configured PT Hours range'
      : 'OFF — only load limits are enforced; PT Hours are informational';
  };
  validateAndOpen('modalEditEmpType', populate);
}

/* ── DESIGNEE MODALS ────────────────────────────────────── */

/* Pre-build time selects */
['desig_reg_from','desig_reg_to'].forEach(id => {
  buildTimeSelect(document.getElementById(id), null);
});

function prepareDesig(el) {
  const d = el.dataset;
  const populate = () => {
    document.getElementById('des_name_title').innerText = d.name;
    document.getElementById('modal_des_id').value       = d.id;
    document.getElementById('modal_des_reg').value      = d.rl;
    document.getElementById('modal_des_night').value    = d.nt;
    applyDesigHours(parseInt(d.nt) || 0, 'desig');
  };
  validateAndOpen('modalEditDesig', populate);
}

function updateDesigHours() {
  const nt = parseInt(document.getElementById('modal_des_night').value) || 0;
  applyDesigHours(nt, 'desig');
}

function applyDesigHours(nt, prefix) {
  buildTimeSelect(document.getElementById(prefix + '_reg_from'), nt > 0 ? '07:30' : '08:00');
  buildTimeSelect(document.getElementById(prefix + '_reg_to'),   nt > 0 ? '16:30' : '17:00');
}

function updateAddDesigHours() {
  const nt = parseInt(document.getElementById('add_des_night').value) || 0;
  document.getElementById('add_des_reg_band').value = nt > 0 ? '07:30 AM - 04:30 PM' : '08:00 AM - 05:00 PM';
}

function openAddDesigModal() { openSModal('modalAddDesig'); }

/* ── HARD CONSTRAINTS — DB-backed state ─────────────────── */

const DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];

const DEFAULT_PAIRS = [
  { from:'Monday', to:'Thursday' },
  { from:'Tuesday', to:'Friday' },
  { from:'Wednesday', to:'Saturday' },
];

const DEFAULT_SLOTS = [ { from:'15:00', to:'18:00' } ];   /* HC6 anchors seed (database default) */

const TOGGLE_MAP = [
  { id:'tog-weekend',     key:'hc_weekend_enabled'       },
  { id:'tog-day-pair',    key:'hc_day_pairing_enabled'   },
  { id:'tog-lab',         key:'hc_lab_session_enabled'   },
  { id:'tog-faculty-spec',key:'hc_faculty_spec_enabled'  },
  { id:'tog-merge',       key:'hc_merge_enabled'         },
  { id:'tog-sem-span',    key:'hc_sem_span_enabled'      },
  { id:'tog-time-blocks', key:'hc_time_blocks_enabled'   },
  { id:'tog-capacity',    key:'hc_capacity_enabled'      },
  { id:'tog-faculty-conflict', key:'hc_faculty_conflict_enabled' },
  { id:'tog-room-conflict',    key:'hc_room_conflict_enabled'    },
  { id:'tog-section-conflict', key:'hc_section_conflict_enabled' },
  { id:'tog-cross-schedule',   key:'hc_cross_schedule_enabled'   },
];

/* Core Conflict Validation: one switch per rule (Official scheduling only). Turning a
   rule OFF asks for confirmation because Official schedules may then double-book. */
const _CONFLICT_RULES = [
  { id:'tog-faculty-conflict', label:'HC10 Faculty' },
  { id:'tog-room-conflict',    label:'HC11 Room' },
  { id:'tog-section-conflict', label:'HC12 Section' },
  { id:'tog-cross-schedule',   label:'HC15 Cross-Schedule' },
];
function _refreshConflictWarning() {
  const off = _CONFLICT_RULES.filter(r => { const el = document.getElementById(r.id); return el && !el.checked; });
  const warn = document.getElementById('conflict-off-warn');
  const text = document.getElementById('conflict-off-text');
  if (!warn || !text) return;
  warn.hidden = !off.length;
  text.textContent = off.length
    ? `${off.map(r => r.label).join(', ')} ${off.length === 1 ? 'is' : 'are'} OFF — Official schedules can be saved and published with ${off.length === 1 ? 'this kind of' : 'these kinds of'} double-booking.`
    : '';
}
function saveConflictRule(key, el) {
  if (!el.checked && !window.confirm('Turn this conflict rule off? Official schedules will no longer be blocked by this kind of double-booking (the Local Scheduler and requests stay protected).')) {
    el.checked = true;
    return;
  }
  saveConstraint(key, el.checked);
  _refreshConflictWarning();
}

/* In-memory cache so saves batch nicely */
let _hcState = {};

/* ── Debounced backend save ──────────────────────────────── */
let _hcSaveTimer = null;
function _scheduleHCSave() {
  clearTimeout(_hcSaveTimer);
  _hcSaveTimer = setTimeout(_saveHCToBackend, 600);
  _setHCSaveStatus('saving');
}

function _setHCSaveStatus(state) {
  const ind = document.getElementById('hc-save-status');
  if (!ind) return;
  if (state === 'saving') {
    ind.textContent = 'Saving…';
    ind.className   = 'hc-save-status saving';
  } else if (state === 'saved') {
    ind.textContent = '✓ All constraints saved';
    ind.className   = 'hc-save-status saved';
  } else if (state === 'error') {
    ind.textContent = '⚠ Save failed — check console';
    ind.className   = 'hc-save-status error';
  }
}

/* Only the keys changed since the last save are sent. Sending the whole _hcState
   (every value as it was when this page loaded) let a Settings tab left open
   silently switch back constraints that were changed elsewhere since — e.g. turning
   Day Pairing off again while only a different toggle was being edited. */
let _hcSaved = {};   // values as last loaded from / saved to the server

async function _saveHCToBackend() {
  const changes = {};
  Object.keys(_hcState).forEach(k => {
    if (String(_hcState[k]) !== String(_hcSaved[k])) changes[k] = _hcState[k];
  });
  if (!Object.keys(changes).length) { _setHCSaveStatus('saved'); return; }
  try {
    const res = await fetch('/admin/settings/hard_constraints', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(changes),
    });
    const json = await res.json();
    if (json.success) Object.assign(_hcSaved, changes);   // failed keys are re-sent next save
    _setHCSaveStatus(json.success ? 'saved' : 'error');
  } catch {
    _setHCSaveStatus('error');
  }
}

async function _loadHCFromBackend() {
  try {
    const res  = await fetch('/admin/settings/hard_constraints');
    const data = await res.json();
    _hcState   = data;
    _hcSaved   = { ...data };
    return data;
  } catch {
    return {};
  }
}

/* ── Public API (called by HTML onchange) ────────────────── */
function saveConstraint(key, val) {
  const dbKey = 'hc_' + key + '_enabled';
  _hcState[dbKey] = val ? 1 : 0;
  _scheduleHCSave();
}

function saveConstraintParam(key, val) {
  const dbKey = 'hc_' + key;
  _hcState[dbKey] = val;
  _scheduleHCSave();
}

/* NSTP / ROTC shared class hours — hours credited to EACH section when one faculty
   teaches several NSTP / ROTC sections at the same day and time (Teaching Assignment
   NO. OF HRS + faculty load). 0.5 to 12, in half hours; units are not affected. */
const NSTP_SHARED_HOURS_MAX = 12;
function saveNstpSharedHours(input) {
  const v = Number(input.value);
  if (!input.value.trim() || !(v > 0 && v <= NSTP_SHARED_HOURS_MAX) || (v * 2) % 1) {
    _showToast('error', `Hours per section must be 0.5 to ${NSTP_SHARED_HOURS_MAX}, in half hours (e.g. 1 or 1.5).`);
    input.value = _hcSaved.hc_nstp_shared_hours ?? 1;
    return;
  }
  input.value = v;
  _hcState['hc_nstp_shared_hours'] = v;
  _scheduleHCSave();
}

/* Merge toggle — also shows/dims the Merge Group configuration */
function saveMergeConstraint(checked) {
  _hcState['hc_merge_enabled'] = checked ? 1 : 0;
  _scheduleHCSave();
  _applyMergeBodyState(checked);
}

function _applyMergeBodyState(enabled) {
  const body = document.getElementById('merge-body');
  if (!body) return;
  body.style.opacity      = enabled ? '1'        : '0.4';
  body.style.pointerEvents = enabled ? 'auto'    : 'none';
}

/* ── Restricted-Day picker — was a fixed "Sunday Only" / "All Weekends" select;
   now any combination of day(s) can be reserved for the subject restriction above.
   Stored as a JSON array of day names under hc_weekend_day (same pattern as
   hc_day_pairs). Old installs may still have
   the legacy 'sunday_only' / 'all_weekends' string — interpreted the same way
   they always behaved so existing configs keep working unchanged. ── */
function _parseWeekendDays(raw) {
  if (!raw) return ['Sunday'];               // legacy default
  if (raw === 'sunday_only')  return ['Sunday'];
  if (raw === 'all_weekends') return ['Saturday', 'Sunday'];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) && arr.length ? arr : ['Sunday'];
  } catch { return ['Sunday']; }
}

function _renderWeekendDayChips(activeDays) {
  const picker = document.getElementById('paramWeekendDayPicker');
  if (!picker) return;
  picker.querySelectorAll('.day-chip').forEach(chip =>
    chip.classList.toggle('active', activeDays.includes(chip.dataset.day)));
}

function _toggleWeekendDayChip(chip) {
  chip.classList.toggle('active');
  const picker = chip.closest('.day-chip-picker');
  let days = Array.from(picker.querySelectorAll('.day-chip.active')).map(c => c.dataset.day);
  if (!days.length) {
    // At least one day must stay selected — the constraint is meaningless with none.
    chip.classList.add('active');
    days = [chip.dataset.day];
  }
  saveConstraintParam('weekend_day', JSON.stringify(days));
}

/* Semester Span toggle — also shows/dims its min/max week fields.
   When off, the Add/Edit Academic Year modal skips span validation entirely
   (see _checkSemDuration), same as any other disabled hard constraint. */
function saveSemSpanConstraint(checked) {
  _hcState['hc_sem_span_enabled'] = checked ? 1 : 0;
  _scheduleHCSave();
  _applySemSpanBodyState(checked);
}
function _applySemSpanBodyState(enabled) {
  const body = document.getElementById('sem-span-body');
  if (!body) return;
  body.style.opacity       = enabled ? '1'    : '0.4';
  body.style.pointerEvents = enabled ? 'auto' : 'none';
}

async function initHCToggles() {
  const data = await _loadHCFromBackend();

  TOGGLE_MAP.forEach(({ id, key }) => {
    const el = document.getElementById(id);
    if (!el) return;
    /* Default to 1 (enabled) if key not yet in DB */
    el.checked = (key in data) ? (Number(data[key]) !== 0) : true;
  });
  _refreshConflictWarning();

  /* Weekend/day-restriction params */
  const ws = document.getElementById('param-weekend-subj');
  if (ws && data.hc_weekend_subject) ws.value = data.hc_weekend_subject;
  _renderWeekendDayChips(_parseWeekendDays(data.hc_weekend_day));

  /* Merge params */
  const mergeEnabled = ('hc_merge_enabled' in data) ? (Number(data.hc_merge_enabled) !== 0) : true;
  _applyMergeBodyState(mergeEnabled);
  const nstpHrs = document.getElementById('param-nstp-shared-hours');
  if (nstpHrs) nstpHrs.value = data.hc_nstp_shared_hours ?? 1;

  /* Semester Span params — defaults match the built-in fallback the Academic Year
     modal already enforces (15wk regular / 4wk~1mo summer) so this card just shows
     what's already in effect; max fields default to blank (no upper limit) since
     that check didn't exist before this card was added. */
  const semSpanEnabled = ('hc_sem_span_enabled' in data) ? (Number(data.hc_sem_span_enabled) !== 0) : true;
  _applySemSpanBodyState(semSpanEnabled);
  const srMin = document.getElementById('param-sem-reg-min');
  const srMax = document.getElementById('param-sem-reg-max');
  const ssMin = document.getElementById('param-sem-summer-min');
  const ssMax = document.getElementById('param-sem-summer-max');
  if (srMin) srMin.value = data.hc_sem_reg_min_weeks    ?? 15;
  if (srMax) srMax.value = data.hc_sem_reg_max_weeks    ?? '';
  if (ssMin) ssMin.value = data.hc_sem_summer_min_weeks ?? 4;
  if (ssMax) ssMax.value = data.hc_sem_summer_max_weeks ?? '';
}

/* ── Day Pairs ──────────────────────────────────────────── */
function loadPairsFromState() {
  try {
    const raw = _hcState.hc_day_pairs;
    if (!raw) return null;
    const arr = JSON.parse(raw);
    return arr.map(p => ({ from: p[0], to: p[1] }));
  } catch { return null; }
}
function savePairs() {
  const data = [];
  document.querySelectorAll('#day-pairs-container .pair-row').forEach(row => {
    const sels = row.querySelectorAll('.pair-day-sel');
    if (sels.length === 2) data.push([sels[0].value, sels[1].value]);
  });
  _hcState.hc_day_pairs = JSON.stringify(data);
  _scheduleHCSave();
}

function renderPair(pair, container) {
  const row = document.createElement('div');
  row.className = 'pair-row';
  row.innerHTML = `
    <select class="pair-day-sel" onchange="savePairs()">
      ${DAYS.map(d => `<option${d===pair.from?' selected':''}>${d}</option>`).join('')}
    </select>
    <span class="pair-badge">paired to</span>
    <select class="pair-day-sel" onchange="savePairs()">
      ${DAYS.map(d => `<option${d===pair.to?' selected':''}>${d}</option>`).join('')}
    </select>
    <button type="button" class="btn-del" onclick="_deleteDayPairRow(this)">
      <i class="fas fa-trash-alt"></i>
    </button>`;
  container.appendChild(row);
}

function _deleteDayPairRow(btn) {
  const row  = btn.closest('.pair-row');
  const sels = row.querySelectorAll('.pair-day-sel');
  const label = sels.length === 2 ? `${sels[0].value} ↔ ${sels[1].value}` : '';
  _confirmAction({
    title: 'REMOVE DAY PAIRING',
    sub: label,
    body: 'This takes effect immediately — classes will no longer align across these two days.',
    confirmLabel: 'Remove',
  }, () => { row.remove(); savePairs(); });
}

function initDayPairs() {
  const container = document.getElementById('day-pairs-container');
  if (!container) return;
  const pairs = loadPairsFromState() || DEFAULT_PAIRS;
  pairs.forEach(p => renderPair(p, container));
}

function addDayPair() {
  const c = document.getElementById('day-pairs-container');
  renderPair({ from:'Monday', to:'Thursday' }, c);
  savePairs();
}

/* ── HC16 Class Merging (P7 "allowed" model) ─────────────────
   Sections MAY merge a class: same subject, faculty, day, time and room. Merges are
   made in the Manual Editor — Save Draft / Publish shows a merge notice and records the
   confirmed merge — and are listed here. "Allow sections to merge" pre-registers sections
   (optionally only some shared subjects) so the editor shows them as mergeable; it never
   forces a merge. The server owns every rule (merge_groups.py); this code only renders
   and submits. */
let _mg = { semesterId: null, semesters: [], groups: [], pendingSave: null,
            sections: [], picked: [], subjects: null, pickedSubjects: new Set(), subjSeq: 0 };

async function _mgFetch(url, opts = {}) {
  const res = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts));
  let data = {};
  try { data = await res.json(); } catch { data = { success: false, error: 'Unexpected server response.' }; }
  data._status = res.status;
  return data;
}

async function initMergeGroups() {
  if (!document.getElementById('mgGroupList')) return;   // page without the HC16 card
  await mgLoadGroups(null);
}

async function mgLoadGroups(semesterId) {
  const list = document.getElementById('mgGroupList');
  if (!list) return;
  const q = semesterId ? `?semesterid=${encodeURIComponent(semesterId)}` : '';
  const data = await _mgFetch('/admin/settings/merge_groups' + q);
  if (!data.success) {
    list.innerHTML = `<div class="mlp-empty">${escHtml(data.error || 'Could not load merged classes.')}</div>`;
    return;
  }
  _mg.semesters = data.semesters || [];
  _mg.semesterId = data.selected_semesterid;
  _mg.groups = data.groups || [];
  const sel = document.getElementById('mgSemesterSelect');
  if (sel) {
    sel.innerHTML = _mg.semesters.map(s =>
      `<option value="${s.semesterid}"${s.semesterid === _mg.semesterId ? ' selected' : ''}>${escHtml(s.label)}${s.ended ? ' (ended)' : ''}</option>`).join('');
  }
  _mgRenderGroups();
}

function _fmtHM(hhmm) {
  if (!hhmm) return '';
  const [h, m] = String(hhmm).split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ap}`;
}

function _mgMeetingText(m) {
  return `${escHtml(m.daydesc)} ${escHtml(_fmtHM(m.start))}–${escHtml(_fmtHM(m.end))} · ${escHtml(m.roomname || 'Room TBA')}`;
}

// One card per set of sections (the same sections may share several subjects).
function _mgRenderGroups() {
  const list = document.getElementById('mgGroupList');
  if (!list) return;
  const sem = _mg.semesters.find(s => s.semesterid === _mg.semesterId);
  const ended = !!(sem && sem.ended);
  const createBtn = document.getElementById('mgCreateBtn');
  if (createBtn) createBtn.disabled = ended;
  if (!_mg.groups.length) {
    list.innerHTML = '<div class="mlp-empty">No merged classes for this semester yet. Merge a class in the Manual Editor ' +
      '(same subject, faculty, day, time and room as another section), or allow sections to merge here.</div>';
    return;
  }
  const sets = new Map();
  _mg.groups.forEach(g => {
    const members = (g.members || []).slice().sort((a, b) => a.sectionid - b.sectionid);
    const key = members.map(m => m.sectionid).join('-');
    if (!sets.has(key)) sets.set(key, { labels: members.map(m => m.label), members, groups: [] });
    sets.get(key).groups.push(g);
  });
  list.innerHTML = Array.from(sets.values()).map(set => {
    const ids = set.groups.map(g => g.mergegroupid);
    const rows = set.groups.map(g => {
      const meetings = (g.meetings || []).length
        ? g.meetings.map(m => `<span class="mg-chip mg-chip-merged"><i class="fas fa-object-group"></i> ${_mgMeetingText(m)}</span>`).join(' ')
        : '<span class="mg-muted">Not merged yet — allowed</span>';
      const problems = [].concat(g.config_errors || []);
      return `
        <div class="mg-subj-row${g.is_active ? '' : ' mg-card-inactive'}">
          <div class="mg-subj-main">
            <div class="mg-subj-title">${escHtml(g.ref_subjectcode)} <span class="mg-subj-name">${escHtml(g.ref_subjectname || '')}</span>
              ${g.origin === 'editor' ? '<span class="mg-tag">from Manual Editor</span>' : ''}
              ${g.is_active ? '' : '<span class="mg-state mg-state-off">Inactive</span>'}</div>
            <div class="mg-subj-meetings">${meetings}</div>
            ${problems.length ? `<ul class="mg-problems">${problems.map(p => `<li>${escHtml(p)}</li>`).join('')}</ul>` : ''}
          </div>
          ${ended ? '' : `<div class="mlp-actions">
            <button class="mlp-del" title="Unmerge this subject" onclick="mgDeleteGroup(${g.mergegroupid})"><i class="fas fa-trash-alt"></i></button>
          </div>`}
        </div>`;
    }).join('');
    const chips = set.members.map(m => `<span class="mg-chip">${escHtml(m.label)}${ended || set.members.length < 2 ? '' :
      ` <button type="button" class="mg-chip-x" title="Remove ${escHtml(m.label)} from these merges" onclick="mgRemoveSection('${ids.join(',')}', ${m.sectionid}, '${escHtml(m.label).replace(/'/g, '&#39;')}')">&times;</button>`}</span>`).join(' ');
    return `
      <div class="mg-card">
        <div class="mg-card-head">
          <div class="mg-card-sections">${chips}</div>
          ${ended ? '<span class="mg-muted">read-only (semester ended)</span>' : `<div class="mlp-actions">
            <button class="mlp-del" title="Unmerge all subjects" onclick="mgDeleteSet('${ids.join(',')}')"><i class="fas fa-trash-alt"></i></button>
          </div>`}
        </div>
        <div class="mg-card-body">${rows}</div>
      </div>`;
  }).join('');
}

/* ── Allow sections to merge ── */
async function mgOpenEditor() {
  _mg.picked = [];
  _mg.subjects = null;
  _mg.pickedSubjects = new Set();
  const sel = document.getElementById('mgSemester');
  sel.innerHTML = _mg.semesters.filter(s => !s.ended).map(s =>
    `<option value="${s.semesterid}"${s.semesterid === _mg.semesterId ? ' selected' : ''}>${escHtml(s.label)}</option>`).join('');
  document.getElementById('mgSectionFilter').value = '';
  _mgFeedback('', '');
  openSModal('modalMergeGroup');
  await mgEditorSemesterChanged();
}

async function mgEditorSemesterChanged() {
  _mg.picked = [];
  _mg.subjects = null;
  _mg.pickedSubjects = new Set();
  const semId = document.getElementById('mgSemester').value;
  const box = document.getElementById('mgSectionPicker');
  box.innerHTML = '<div class="mlp-empty">Loading sections…</div>';
  const data = await _mgFetch(`/admin/settings/merge_groups/sections?semesterid=${encodeURIComponent(semId)}`);
  _mg.sections = data.success ? (data.sections || []) : [];
  if (!data.success) box.innerHTML = `<div class="mlp-empty">${escHtml(data.error || 'Could not load sections.')}</div>`;
  else mgRenderSectionPicker();
  _mgRenderSubjects();
}

function mgRenderSectionPicker() {
  const box = document.getElementById('mgSectionPicker');
  if (!box) return;
  const q = (document.getElementById('mgSectionFilter').value || '').trim().toLowerCase();
  const shown = _mg.sections.filter(s => !q || s.label.toLowerCase().includes(q) || String(s.programcode).toLowerCase().includes(q));
  if (!shown.length) { box.innerHTML = '<div class="mlp-empty">No sections match.</div>'; return; }
  let prog = null;
  box.innerHTML = shown.map(s => {
    const head = s.programcode !== prog ? `<div class="mg-prog-head">${escHtml(s.programcode)}</div>` : '';
    prog = s.programcode;
    const on = _mg.picked.includes(s.sectionid);
    return `${head}<label class="mg-sec-opt${on ? ' mg-sec-on' : ''}">
        <input type="checkbox" ${on ? 'checked' : ''} onchange="mgToggleSection(${s.sectionid}, this.checked)">
        <span>${escHtml(s.label)}</span></label>`;
  }).join('');
  const count = document.getElementById('mgPickedCount');
  if (count) count.textContent = _mg.picked.length ? `${_mg.picked.length} selected` : '';
}

async function mgToggleSection(sectionId, on) {
  _mg.picked = _mg.picked.filter(id => id !== sectionId);
  if (on) _mg.picked.push(sectionId);
  mgRenderSectionPicker();
  _mg.subjects = null;
  _mg.pickedSubjects = new Set();
  if (_mg.picked.length < 2) { _mgRenderSubjects(); return; }
  const seq = ++_mg.subjSeq;
  _mgRenderSubjects('loading');
  const semId = document.getElementById('mgSemester').value;
  const data = await _mgFetch(`/admin/settings/merge_groups/common_subjects?semesterid=${encodeURIComponent(semId)}` +
    `&section_ids=${encodeURIComponent(_mg.picked.join(','))}`);
  if (seq !== _mg.subjSeq) return;
  _mg.subjects = data.success ? (data.subjects || []) : [];
  _mgRenderSubjects();
}

function _mgRenderSubjects(state) {
  const box = document.getElementById('mgSubjectPicker');
  if (!box) return;
  if (_mg.picked.length < 2) { box.innerHTML = '<div class="mlp-empty">Pick at least 2 sections first.</div>'; return; }
  if (state === 'loading' || !_mg.subjects) { box.innerHTML = '<div class="mlp-empty">Finding shared subjects…</div>'; return; }
  if (!_mg.subjects.length) {
    box.innerHTML = '<div class="mlp-empty">These sections have no subject in common (same code, or same name and hours).</div>';
    return;
  }
  box.innerHTML = _mg.subjects.map(s => {
    const codes = [...new Set(s.members.map(m => m.subjectcode))];
    const on = _mg.pickedSubjects.has(s.key);
    return `<label class="mg-sec-opt${on ? ' mg-sec-on' : ''}">
        <input type="checkbox" ${on ? 'checked' : ''} onchange="mgToggleSubject(${s.key}, this.checked)">
        <span><b>${escHtml(codes.join(' / '))}</b> ${escHtml(s.subjectname || '')}
          ${(s.groups || []).length ? `<span class="mg-muted">· already in ${escHtml(s.groups.join(', '))}</span>` : ''}</span></label>`;
  }).join('');
}

function mgToggleSubject(key, on) {
  if (on) _mg.pickedSubjects.add(key); else _mg.pickedSubjects.delete(key);
  _mgRenderSubjects();
}

function _mgFeedback(html, kind) {
  const fb = document.getElementById('mgEditorFeedback');
  if (!fb) return;
  fb.hidden = !html;
  fb.className = 'mg-feedback' + (kind ? ` ${kind}` : '');
  fb.innerHTML = html || '';
}

async function mgSaveEditor() {
  if (_mg.picked.length < 2) { _mgFeedback('Pick at least 2 sections.', 'error'); return; }
  const btn = document.getElementById('mgSaveBtn');
  if (btn) btn.disabled = true;
  try {
    const data = await _mgFetch('/admin/settings/merge_groups/sets', {
      method: 'POST',
      body: JSON.stringify({ semesterid: document.getElementById('mgSemester').value,
                             section_ids: _mg.picked, subject_keys: Array.from(_mg.pickedSubjects) }),
    });
    if (!data.success) { _mgFeedback(escHtml((data.errors || []).join(' ') || data.error || 'Could not save.'), 'error'); return; }
    const n = (data.created || []).length + (data.extended || []).length;
    const skipped = (data.skipped || []).map(s => `${s.subjectcode}: ${s.reason}`);
    closeSModal('modalMergeGroup');
    _showToast(n ? 'success' : 'error', n
      ? `${n} subject${n === 1 ? '' : 's'} can now be merged by these sections.` +
        (skipped.length ? ` Skipped: ${skipped.join('; ')}` : '')
      : (skipped.join('; ') || 'Nothing changed — these sections are already allowed to merge.'));
    await mgLoadGroups(document.getElementById('mgSemester').value);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ── Unmerge ── */
function _mgOccLine(o) {
  return `${escHtml(o.section)} · ${escHtml(o.subjectcode)} · ${escHtml(o.day)} ${escHtml(_fmtHM(o.start))}–${escHtml(_fmtHM(o.end))} · ${escHtml(String(o.room))} <span class="mg-muted">(${escHtml(o.origin || '')})</span>`;
}

function _mgShowImpact(impact, action) {
  const lm = (impact && impact.losing_merge) || [];
  const body = document.getElementById('mgImpactBody');
  body.innerHTML = lm.length
    ? `<p><strong>${lm.length} class session(s) are merged right now.</strong> After unmerging they are ordinary
        classes again, so their shared room and faculty will show as conflicts until one section moves.</p>
      <ul>${lm.map(o => `<li>${_mgOccLine(o)}</li>`).join('')}</ul>` : '';
  document.getElementById('mgImpactConfirmBtn').innerHTML = '<i class="fas fa-check"></i> Unmerge anyway';
  openSModal('modalMergeImpact');
}

function mgConfirmImpact() {
  const fn = _mg.pendingSave;
  _mg.pendingSave = null;
  closeSModal('modalMergeImpact');
  if (fn) fn();
}

function mgDeleteGroup(groupId) {
  const g = _mg.groups.find(x => x.mergegroupid === groupId);
  _confirmAction({
    title: 'UNMERGE SUBJECT', sub: g ? `${g.ref_subjectcode} · ${(g.members || []).map(m => m.label).join(' + ')}` : '',
    body: 'These sections will no longer share this class. No schedule is changed — classes still placed together ' +
          'will show as room/faculty conflicts until one section moves.',
    confirmLabel: 'Unmerge',
  }, () => _mgDoDelete(groupId, false));
}

function mgDeleteSet(idsCsv) {
  const ids = String(idsCsv).split(',').map(Number).filter(Boolean);
  _confirmAction({
    title: 'UNMERGE ALL', sub: `${ids.length} subject${ids.length === 1 ? '' : 's'}`,
    body: 'These sections will no longer share any of these classes. No schedule is changed.',
    confirmLabel: 'Unmerge all',
  }, async () => {
    for (const id of ids) await _mgDoDelete(id, true, true);
    _showToast('success', 'Unmerged.');
    await mgLoadGroups(_mg.semesterId);
  });
}

function mgRemoveSection(idsCsv, sectionId, label) {
  const ids = String(idsCsv).split(',').map(Number).filter(Boolean);
  _confirmAction({
    title: 'REMOVE SECTION', sub: label,
    body: `${label} will no longer merge with these sections. A merge left with one section is removed. No schedule is changed.`,
    confirmLabel: 'Remove',
  }, async () => {
    for (const id of ids) {
      const data = await _mgFetch(`/admin/settings/merge_groups/${id}/members/${sectionId}`, { method: 'DELETE' });
      if (!data.success) { _showToast('error', data.error || 'Could not remove the section.'); break; }
    }
    await mgLoadGroups(_mg.semesterId);
  });
}

async function _mgDoDelete(groupId, confirmImpact, quiet) {
  const data = await _mgFetch(`/admin/settings/merge_groups/${groupId}${confirmImpact ? '?confirm_impact=1' : ''}`, { method: 'DELETE' });
  if (data.needs_confirmation) {
    _mg.pendingSave = () => _mgDoDelete(groupId, true);
    _mgShowImpact(data.impact, 'delete');
    return;
  }
  if (!data.success) { _showToast('error', (data.errors || []).join(' ') || data.error || 'Could not unmerge.'); return; }
  if (quiet) return;
  _showToast('success', 'Unmerged.');
  await mgLoadGroups(_mg.semesterId);
}

/* ── Merged Class Faculty Load Policy ────────────────────── */
let _MLP_SUBJECTS = null;   // [{subjectcode, subjectname}] — fetched once, cached
let _MLP_POLICIES = [];     // current rule list from the server

async function _getMlpSubjects() {
  if (_MLP_SUBJECTS) return _MLP_SUBJECTS;
  try {
    const res  = await fetch('/api/subjects/all');
    const data = await res.json();
    _MLP_SUBJECTS = Array.isArray(data.subjects) ? data.subjects : [];
  } catch { _MLP_SUBJECTS = []; }
  return _MLP_SUBJECTS;
}

async function loadMergeLoadPolicies() {
  const body = document.getElementById('mergeLoadPolicyBody');
  if (!body) return;
  try {
    const res  = await fetch('/admin/settings/merge_load_policies');
    const data = await res.json();
    _MLP_POLICIES = data.success ? (data.policies || []) : [];
  } catch { _MLP_POLICIES = []; }
  await _getMlpSubjects();
  _renderMergeLoadPolicyTable();
}

function _renderMergeLoadPolicyTable() {
  const body = document.getElementById('mergeLoadPolicyBody');
  if (!body) return;
  if (!_MLP_POLICIES.length) {
    body.innerHTML = '<tr><td colspan="6" class="mlp-empty">No rules configured — merged classes use the subject\'s real units/duration by default.</td></tr>';
    return;
  }
  body.innerHTML = _MLP_POLICIES.map(p => _mlpReadRowHtml(p)).join('');
}

/* Explicit HC17 applicability: the Merge Groups a policy is assigned to, each with
   its own curriculum-derived load (read-only). Legacy mode still matches by subject. */
function _mlpGroupsCellHtml(p) {
  const groups = p.groups || [];
  const chips = groups.length
    ? groups.map(g => `<span class="mg-chip${g.is_active ? '' : ' mg-chip-override'}" title="${escHtml(g.semester_label || '')} · ${escHtml(g.ref_subjectcode || '')}: ${g.ref_creditunits ?? '—'} units / ${g.ref_teachinghours ?? '—'} hours from curriculum, credited once">${escHtml(g.groupname)}</span>`).join(' ')
    : '<span class="mg-muted">No groups assigned</span>';
  return `${chips} <button class="mlp-edit" title="Choose Merge Groups" onclick="mlpOpenPolicyGroups(${p.policyid})"><i class="fas fa-layer-group"></i></button>`;
}

function _mlpReadRowHtml(p) {
  const title = p.policyname || p.subjectcode;
  return `
    <tr data-policyid="${p.policyid}">
        <td>${escHtml(title)}${p.policyname ? `<span class="mlp-sub-name">Subject (legacy rule): ${escHtml(p.subjectcode)}</span>` : (p.subjectname ? `<span class="mlp-sub-name">${escHtml(p.subjectname)}</span>` : '')}</td>
        <td>${p.min_sections}–${p.max_sections} sections</td>
        <td>${_mlpGroupsCellHtml(p)}</td>
        <td>${p.creditunits ?? '—'}</td>
        <td>${p.tuitionhours ?? '—'}</td>
        <td class="mlp-actions">
            <button class="mlp-edit" title="Edit" onclick="editMergeLoadPolicyRow(${p.policyid})"><i class="fas fa-pen"></i></button>
            <button class="mlp-del" title="Delete" onclick="deleteMergeLoadPolicyRow(${p.policyid})"><i class="fas fa-trash-alt"></i></button>
        </td>
    </tr>`;
}

let _MLP_GROUPS_EDIT = null;   // { policyid, groups: [...] }

async function mlpOpenPolicyGroups(policyid) {
  const list = document.getElementById('mlpGroupsList');
  const fb = document.getElementById('mlpGroupsFeedback');
  if (!list) return;
  list.innerHTML = '<div class="mlp-empty">Loading…</div>';
  if (fb) fb.hidden = true;
  openSModal('modalPolicyGroups');
  const data = await (await fetch(`/admin/settings/merge_load_policies/${policyid}/groups`)).json().catch(() => ({}));
  if (!data.success) { list.innerHTML = `<div class="mlp-empty">${escHtml(data.error || 'Could not load merge groups.')}</div>`; return; }
  _MLP_GROUPS_EDIT = { policyid, groups: data.groups || [] };
  const p = data.policy || {};
  document.getElementById('mlpGroupsTitle').textContent =
    `APPLY "${(p.policyname || p.subjectcode || '').toUpperCase()}" (${p.min_sections}–${p.max_sections} SECTIONS) TO MERGE GROUPS`;
  if (!_MLP_GROUPS_EDIT.groups.length) {
    list.innerHTML = '<div class="mlp-empty">No Merge Groups exist yet for current or upcoming semesters. Create them under Merged Class Groups first.</div>';
    return;
  }
  list.innerHTML = _MLP_GROUPS_EDIT.groups.map(g => `
    <label class="mg-section-row${g.mapped ? ' chosen' : ''}">
      <span class="mg-section-check">
        <input type="checkbox" data-gid="${g.mergegroupid}" ${g.mapped ? 'checked' : ''}>
        <span>${escHtml(g.groupname)} ${g.suggested ? '<span class="mg-tag">suggested</span>' : ''}${g.is_active ? '' : ' <span class="mg-tag">inactive</span>'}</span>
      </span>
      <span class="mg-muted">${escHtml(g.semester_label || '')} · ${escHtml(g.ref_subjectcode || '')} · ${g.sections} sections ·
        ${g.ref_creditunits ?? '—'} units / ${g.ref_teachinghours ?? '—'} hours (from curriculum, credited once)</span>
    </label>`).join('');
}

async function mlpSavePolicyGroups() {
  if (!_MLP_GROUPS_EDIT) return;
  const ids = Array.from(document.querySelectorAll('#mlpGroupsList input[type=checkbox]:checked'))
    .map(el => Number(el.dataset.gid));
  const res = await fetch(`/admin/settings/merge_load_policies/${_MLP_GROUPS_EDIT.policyid}/groups`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mergegroupids: ids }),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.success) {
    const fb = document.getElementById('mlpGroupsFeedback');
    if (fb) { fb.hidden = false; fb.className = 'mg-feedback error'; fb.textContent = data.error || 'Could not save.'; }
    return;
  }
  closeSModal('modalPolicyGroups');
  _showToast('success', 'Load policy groups updated.');
  await loadMergeLoadPolicies();
}

function _mlpSubjectOptionsHtml(selected) {
  const subs = _MLP_SUBJECTS || [];
  if (!subs.length) return `<option value="${selected||''}">${selected||'—'}</option>`;
  let html = subs.map(s =>
    `<option value="${s.subjectcode}"${s.subjectcode===selected?' selected':''}>${escHtml(s.subjectcode)}${s.subjectname ? ' — ' + escHtml(s.subjectname) : ''}</option>`
  ).join('');
  // A saved rule's subject can drop out of the current list (removed from curriculum, or
  // folded into the NSTP "all variants" grouping) — without this, the <select> would just
  // silently land on whatever's alphabetically first instead of the rule's real subject,
  // with no indication anything changed. Surface it as its own selected option instead.
  if (selected && !subs.some(s => s.subjectcode === selected)) {
    html = `<option value="${escHtml(selected)}" selected>⚠ ${escHtml(selected)} (not in current list — reselect)</option>` + html;
  }
  return html;
}

/* Credited units / tuition hours are read-only previews only — always derived
   server-side from the subject's own record, never editable here. */
function _mlpEditRowHtml(p) {
  const id = p.policyid ?? '';
  return `
    <tr data-policyid="${id}" data-editing="1">
        <td>
            <input type="text" class="mlp-input mlp-f-name" maxlength="100" placeholder="Policy name (optional)" value="${escHtml(p.policyname || '')}">
            <select class="mlp-input mlp-f-subject" onchange="_mlpRefreshPreview(this)" title="Subject used by the legacy merge model">${_mlpSubjectOptionsHtml(p.subjectcode)}</select>
        </td>
        <td>
            <div class="mlp-range-inputs">
                <input type="number" class="mlp-input mlp-f-min" min="2" value="${p.min_sections ?? 2}">
                <span>–</span>
                <input type="number" class="mlp-input mlp-f-max" min="2" value="${p.max_sections ?? 2}">
            </div>
        </td>
        <td>${p.policyid ? _mlpGroupsCellHtml(p) : '<span class="mg-muted">Save first, then assign groups</span>'}</td>
        <td class="mlp-preview-units">${p.creditunits ?? '…'}</td>
        <td class="mlp-preview-hours">${p.tuitionhours ?? '…'}</td>
        <td class="mlp-actions">
            <button class="mlp-save" title="Save" onclick="saveMergeLoadPolicyRow(${id ? id : 'null'}, this)"><i class="fas fa-check"></i></button>
            <button class="mlp-cancel" title="Cancel" onclick="cancelMergeLoadPolicyRow(${id ? id : 'null'}, this)"><i class="fas fa-times"></i></button>
        </td>
    </tr>`;
}

/* Live-preview the credited units/tuition hours that will apply once the selected
   subject in an edit row is changed — purely informational, computed client-side from
   the same _MLP_SUBJECTS list is not possible (creditunits/hours aren't in that list),
   so this re-fetches the authoritative value from the server for just that subject. */
async function _mlpRefreshPreview(selectEl) {
  const row = selectEl.closest('tr');
  const unitsCell = row.querySelector('.mlp-preview-units');
  const hoursCell = row.querySelector('.mlp-preview-hours');
  unitsCell.textContent = '…'; hoursCell.textContent = '…';
  try {
    const res  = await fetch(`/admin/settings/merge_load_policies/subject_preview?subjectcode=${encodeURIComponent(selectEl.value)}`);
    const data = await res.json();
    unitsCell.textContent = data.creditunits ?? '—';
    hoursCell.textContent = data.tuitionhours ?? '—';
  } catch {
    unitsCell.textContent = '—'; hoursCell.textContent = '—';
  }
}

async function addMergeLoadPolicyRow() {
  const body = document.getElementById('mergeLoadPolicyBody');
  if (!body) return;
  await _getMlpSubjects();
  if (!(_MLP_SUBJECTS && _MLP_SUBJECTS.length)) {
    _showToast('error', 'No subjects found. Import a curriculum first.');
    return;
  }
  if (body.querySelector('[data-editing="1"]')) return;   // one edit at a time
  if (body.querySelector('.mlp-empty')) body.innerHTML = '';
  body.insertAdjacentHTML('afterbegin', _mlpEditRowHtml({
    subjectcode: _MLP_SUBJECTS[0].subjectcode, min_sections: 2, max_sections: 2,
  }));
  const firstRow = body.querySelector('tr[data-editing="1"]');
  if (firstRow) _mlpRefreshPreview(firstRow.querySelector('.mlp-f-subject'));
}

function editMergeLoadPolicyRow(policyid) {
  const body = document.getElementById('mergeLoadPolicyBody');
  if (!body || body.querySelector('[data-editing="1"]')) return;
  const p = _MLP_POLICIES.find(x => x.policyid === policyid);
  if (!p) return;
  const row = body.querySelector(`tr[data-policyid="${policyid}"]`);
  if (row) row.outerHTML = _mlpEditRowHtml(p);
}

function cancelMergeLoadPolicyRow(policyid, btn) {
  const row = btn.closest('tr');
  const existing = _MLP_POLICIES.find(x => x.policyid === policyid);
  if (existing) {
    row.outerHTML = _mlpReadRowHtml(existing);
  } else {
    row.remove();
    if (!_MLP_POLICIES.length) _renderMergeLoadPolicyTable();
  }
}

async function saveMergeLoadPolicyRow(policyid, btn) {
  const row = btn.closest('tr');
  const payload = {
    policyname:   (row.querySelector('.mlp-f-name') || {}).value || '',
    subjectcode:  row.querySelector('.mlp-f-subject').value,
    min_sections: row.querySelector('.mlp-f-min').value,
    max_sections: row.querySelector('.mlp-f-max').value,
  };
  const url    = policyid ? `/admin/settings/merge_load_policies/${policyid}` : '/admin/settings/merge_load_policies';
  const method = policyid ? 'PUT' : 'POST';
  try {
    const res  = await fetch(url, { method, headers: {'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    const data = await res.json();
    if (!data.success) { _showToast('error', data.error || 'Could not save rule.'); return; }
    _showToast('success', policyid ? 'Rule updated.' : 'Rule added.');
    await loadMergeLoadPolicies();
  } catch {
    _showToast('error', 'Network error — could not save rule.');
  }
}

async function deleteMergeLoadPolicyRow(policyid) {
  const p     = (_MLP_POLICIES || []).find(x => x.policyid === policyid);
  const label = p ? `${p.subjectcode}${p.subjectname ? ' — ' + p.subjectname : ''}` : '';
  _confirmAction({
    title: 'DELETE LOAD POLICY RULE',
    sub: label,
    body: 'Merged classes for this subject will fall back to its real credited units and the shared session\'s actual duration once this rule is gone.',
    confirmLabel: 'Delete',
  }, async () => {
    try {
      const res  = await fetch(`/admin/settings/merge_load_policies/${policyid}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) { _showToast('error', data.error || 'Could not delete rule.'); return; }
      _showToast('success', 'Rule deleted.');
      await loadMergeLoadPolicies();
    } catch {
      _showToast('error', 'Network error — could not delete rule.');
    }
  });
}

/* ── Time Slots ─────────────────────────────────────────── */
function loadSlotsFromState() {
  try {
    const raw = _hcState.hc_time_slots;
    if (!raw) return null;
    const arr = JSON.parse(raw);
    /* Expecting [[h,m,h,m],...] — convert to {from, to} */
    return arr.map(s => ({
      from: `${String(s[0]).padStart(2,'0')}:${String(s[1]).padStart(2,'0')}`,
      to:   `${String(s[2]).padStart(2,'0')}:${String(s[3]).padStart(2,'0')}`,
    }));
  } catch { return null; }
}
/* HC6 blocks are anchors (scheduler.hc6_time_problem): a class starting at a block's
   start must end at its end. A row is saved only when it is a real block: start before
   end, not a duplicate. */
function _slotMinutes(v) { const [h, m] = String(v).split(':').map(Number); return h * 60 + m; }
function _slotLength(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  return (h ? `${h} hr` : '') + (h && m ? ' ' : '') + (m ? `${m} min` : '');
}
function saveSlots() {
  const data = [], seen = new Set();
  let bad = 0, dup = 0;
  document.querySelectorAll('#time-slots-container .slot-row').forEach(row => {
    const sels = row.querySelectorAll('.slot-sel');
    if (sels.length !== 2) return;
    const from = _slotMinutes(sels[0].value), to = _slotMinutes(sels[1].value);
    const len  = row.querySelector('.slot-len');
    row.classList.remove('slot-invalid');
    if (to <= from) {
      bad++; row.classList.add('slot-invalid');
      if (len) len.textContent = 'ends before it starts';
      return;
    }
    if (len) len.textContent = _slotLength(to - from);
    const key = `${sels[0].value}-${sels[1].value}`;
    if (seen.has(key)) { dup++; row.classList.add('slot-invalid'); if (len) len.textContent = 'duplicate'; return; }
    seen.add(key);
    const [fh, fm] = sels[0].value.split(':').map(Number);
    const [th, tm] = sels[1].value.split(':').map(Number);
    data.push([fh, fm, th, tm]);
  });
  const note = document.getElementById('time-slots-note');
  if (note) {
    const msgs = [];
    if (bad) msgs.push(`${bad} block${bad > 1 ? 's end' : ' ends'} before ${bad > 1 ? 'they start' : 'it starts'}`);
    if (dup) msgs.push(`${dup} duplicate block${dup > 1 ? 's' : ''}`);
    note.style.display = msgs.length ? '' : 'none';
    note.textContent = msgs.length ? `${msgs.join(' and ')} — not saved until fixed.` : '';
  }
  const empty = document.getElementById('time-slots-empty');
  if (empty) empty.style.display = document.querySelector('#time-slots-container .slot-row') ? 'none' : '';
  // Nothing is saved while a row is being fixed (saving the rest would drop that block).
  if (bad || dup) return;
  _hcState.hc_time_slots = JSON.stringify(data);
  _scheduleHCSave();
}

function renderSlot(slot, container) {
  const row    = document.createElement('div');
  row.className = 'slot-row';
  const fSel   = document.createElement('select'); fSel.className = 'slot-sel'; fSel.addEventListener('change', saveSlots); buildTimeSelect(fSel, slot.from);
  const sep    = document.createElement('span');   sep.className  = 'slot-sep'; sep.textContent = 'to';
  const tSel   = document.createElement('select'); tSel.className = 'slot-sel'; tSel.addEventListener('change', saveSlots); buildTimeSelect(tSel, slot.to);
  const len    = document.createElement('span');   len.className  = 'slot-len';
  const mins   = _slotMinutes(slot.to) - _slotMinutes(slot.from);
  len.textContent = mins > 0 ? _slotLength(mins) : '';
  const del    = document.createElement('button'); del.type = 'button'; del.className = 'btn-del'; del.innerHTML = '<i class="fas fa-times"></i>';
  del.addEventListener('click', () => {
    _confirmAction({
      title: 'REMOVE TIME BLOCK',
      body: 'Classes starting at this time will no longer have to end at this block\'s end time. This takes effect immediately.',
      confirmLabel: 'Remove',
    }, () => { row.remove(); saveSlots(); });
  });
  row.appendChild(fSel); row.appendChild(sep); row.appendChild(tSel); row.appendChild(len); row.appendChild(del);
  container.appendChild(row);
  return row;
}

function initTimeSlots() {
  const container = document.getElementById('time-slots-container');
  if (!container) return;
  const slots = loadSlotsFromState() || DEFAULT_SLOTS;
  slots.forEach(s => renderSlot(s, container));
  const empty = document.getElementById('time-slots-empty');
  if (empty) empty.style.display = slots.length ? 'none' : '';
}

function addTimeSlot() {
  const container = document.getElementById('time-slots-container');
  if (!container) return;
  const row = renderSlot({ from:'15:00', to:'18:00' }, container);
  row.scrollIntoView({ block: 'nearest' });
  saveSlots();
}

/* ── Activity Logs ──────────────────────────────────────── */
// Every user's entries (Admin, Academic Head, Faculty, System). Search, filters and sort
// run on the server (/admin/settings/activity_logs), so they cover ALL log entries — not
// just the first page the browser holds. "Load more" fetches the next page.
let _logSortDir = 'desc';
let _logLoaded  = document.querySelectorAll('#logsTableBody tr.log-row').length;
let _logReqSeq  = 0;
let _logSearchTimer = null;
const _LOG_PAGE = 100;

function _logFilters() {
  return {
    q:     (document.getElementById('logSearch')?.value || '').trim(),
    cat:   document.getElementById('logFilterCat')?.value  || '',
    role:  document.getElementById('logFilterRole')?.value || '',
    user:  document.getElementById('logFilterUser')?.value || '',
    order: _logSortDir,
  };
}

function _logEsc(t) {
  return String(t == null ? '' : t).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function _logClass(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9_-]/g, ''); }

function _logRowHtml(l) {
  const cat = String(l.category || '');
  const sub = [l.user_name, l.role].filter(Boolean).join(' · ');
  return `<tr class="log-row">
    <td class="log-ts" style="text-align:left; padding-left:18px;">${_logEsc(l.logtime)}</td>
    <td style="text-align:left;"><span class="log-dot log-dot-${_logClass(l.log_color)}"></span>
      <strong class="log-action">${_logEsc(l.action)}</strong></td>
    <td class="log-detail" style="text-align:left;">${_logEsc(l.details || '—')}</td>
    <td class="log-user"><strong>${_logEsc(l.initiated_by || '—')}</strong>
      <div class="log-user-sub" style="font-size:.68rem;color:#888;line-height:1.3;">${_logEsc(sub)}</div></td>
    <td><span class="log-cat-badge log-cat-${_logClass(cat)}">${_logEsc(cat.charAt(0).toUpperCase() + cat.slice(1).toLowerCase())}</span></td>
  </tr>`;
}

async function _fetchLogs(params) {
  const qs = new URLSearchParams(params);
  const res = await fetch('/admin/settings/activity_logs?' + qs.toString(), { credentials: 'same-origin' });
  const data = await res.json();
  if (!res.ok || !data.success) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

function _logUpdateMeta(total) {
  const shown = document.getElementById('logsShown');
  const tot   = document.getElementById('logsTotal');
  if (shown) shown.textContent = _logLoaded;
  if (tot)   tot.textContent   = total;
  const more = document.getElementById('logsLoadMore');
  if (more) more.style.display = _logLoaded < total ? '' : 'none';
  const empty = document.getElementById('logsEmpty');
  const wrap  = document.getElementById('logs-table-wrap');
  if (empty) empty.style.display = _logLoaded ? 'none' : '';
  if (wrap)  wrap.style.display  = _logLoaded ? '' : 'none';
  const et = document.getElementById('logsEmptyText');
  const f = _logFilters();
  if (et) et.textContent = (f.q || f.cat || f.role || f.user)
    ? 'No log entries match the current filters.'
    : 'No activity logs yet. Logs will appear here after actions are performed.';
}

// Reload the table from the first page with the current filters / sort.
async function _reloadLogs() {
  const seq = ++_logReqSeq;
  try {
    const data = await _fetchLogs({ ..._logFilters(), limit: _LOG_PAGE, offset: 0 });
    if (seq !== _logReqSeq) return;            // a newer filter change took over
    const tbody = document.getElementById('logsTableBody');
    if (tbody) tbody.innerHTML = data.rows.map(_logRowHtml).join('');
    _logLoaded = data.rows.length;
    _logUpdateMeta(data.total);
  } catch (e) {
    if (seq === _logReqSeq) showAlertPopup('error', 'Could not load activity logs: ' + e.message);
  }
}

async function loadMoreLogs() {
  const btn = document.getElementById('logsLoadMore');
  if (btn) btn.disabled = true;
  const seq = _logReqSeq;
  try {
    const data = await _fetchLogs({ ..._logFilters(), limit: _LOG_PAGE, offset: _logLoaded });
    if (seq !== _logReqSeq) return;
    document.getElementById('logsTableBody')?.insertAdjacentHTML('beforeend', data.rows.map(_logRowHtml).join(''));
    _logLoaded += data.rows.length;
    _logUpdateMeta(data.total);
  } catch (e) {
    showAlertPopup('error', 'Could not load more logs: ' + e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setLogSort(dir) {
  _logSortDir = dir === 'asc' ? 'asc' : 'desc';
  document.getElementById('logSortDesc')?.classList.toggle('active', _logSortDir === 'desc');
  document.getElementById('logSortAsc')?.classList.toggle('active', _logSortDir === 'asc');
  _reloadLogs();
}

function filterLogs() {
  // Typing in the search box waits briefly so every keystroke isn't a request.
  clearTimeout(_logSearchTimer);
  _logSearchTimer = setTimeout(_reloadLogs, 300);
}

// PDF of EVERY log entry matching the current filters (not only the rows loaded so far).
async function exportLogs() {
  const btn = document.getElementById('logExportBtn');
  const label = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Preparing PDF...'; }
  try {
    if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('PDF library did not load. Check the internet connection and try again.');
    const f = _logFilters();
    const data = await _fetchLogs({ ...f, all: 1 });
    if (!data.rows.length) { showAlertPopup('error', 'No log entries to export.'); return; }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = doc.internal.pageSize.getWidth();
    const now = new Date();
    const userSel = document.getElementById('logFilterUser');
    const scope = [
      f.q    ? `Search: "${f.q}"` : '',
      f.cat  ? `Category: ${f.cat.charAt(0).toUpperCase() + f.cat.slice(1)}` : '',
      f.role ? `Role: ${f.role}` : '',
      f.user ? `User: ${userSel?.options[userSel.selectedIndex]?.text || f.user}` : '',
    ].filter(Boolean).join('   |   ') || 'All users, all categories';

    // Letterhead: logo centered on top (pdf_house_style.js), the title lines centered below.
    const _d = (window.DSSPdf ? DSSPdf.logo(doc, 6) : 6) - 6;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(128, 0, 0);
    doc.text('PUPLC Scheduling System - Activity Logs', W / 2, 14 + _d, { align: 'center' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 60, 60);
    doc.text(`Generated: ${now.toLocaleString()}   |   ${data.rows.length} entr${data.rows.length === 1 ? 'y' : 'ies'}   |   ` +
             `${f.order === 'asc' ? 'Oldest first' : 'Most recent first'}`, W / 2, 21 + _d, { align: 'center' });
    const _filterLines = doc.splitTextToSize(`Filters: ${scope}`, W - 20);
    doc.text(_filterLines, W / 2, 27 + _d, { align: 'center' });
    const _tableTop = 27 + _d + _filterLines.length * 5 + 2;

    // jsPDF's built-in font has no em dash / middle dot; keep the PDF text plain.
    const plain = t => String(t == null ? '' : t).replace(/[—–]/g, '-').replace(/·/g, '|');
    doc.autoTable({
      startY: _tableTop,
      head: [['Timestamp', 'Action / Transaction', 'Log Content / Details', 'Initiated By', 'Role', 'Category']],
      body: data.rows.map(l => [
        l.logtime || '', plain(l.action), plain(l.details || '-'),
        plain(l.initiated_by || '-') + (l.user_name ? `\n${plain(l.user_name)}` : ''),
        l.role || '', (l.category || '').replace(/^./, c => c.toUpperCase()),
      ]),
      theme: 'grid',
      styles: { fontSize: 7.5, cellPadding: 1.8, overflow: 'linebreak', valign: 'top' },
      headStyles: { fillColor: [128, 0, 0], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [250, 245, 245] },
      columnStyles: { 0: { cellWidth: 32 }, 1: { cellWidth: 40 }, 2: { cellWidth: 'auto' },
                      3: { cellWidth: 34 }, 4: { cellWidth: 26 }, 5: { cellWidth: 22 } },
      margin: { left: 10, right: 10 },
    });
    const pages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i); doc.setFontSize(7); doc.setTextColor(150, 150, 150);
      doc.text(`Page ${i} of ${pages}`, W - 10, doc.internal.pageSize.getHeight() - 5, { align: 'right' });
    }
    const pad = n => String(n).padStart(2, '0');
    doc.save(`activity_logs_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}.pdf`);
  } catch (e) {
    showAlertPopup('error', 'Export failed: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = label; }
  }
}

/* ════════════════════════════════════════════════════════
   PROGRAM MANAGEMENT PANEL
   ════════════════════════════════════════════════════════ */

let PM_DATA     = { programs: [], sections: [], yearlevels: [] };
let PM_SELECTED = null;

// Reloads Settings with the Program Management panel scoped to a different AY
// (Current or Next). Selected tab/program survive via localStorage (see below).
function _switchMgmtAy(ayId) {
  const url = new URL(window.location.href);
  url.searchParams.set('mgmt_ay', ayId);
  window.location.href = url.toString();
}

// Reloads Settings with the Program Management panel scoped to a different semester
// of the selected AY. Display-only today — sections/year-levels are not semester-scoped
// in the schema, so this doesn't change which programs/sections/year-levels are shown.
function _switchMgmtSem(semType) {
  const url = new URL(window.location.href);
  url.searchParams.set('mgmt_sem', semType);
  window.location.href = url.toString();
}

function initProgramPanel() {
  const raw = document.getElementById('pm-data');
  if (!raw) return;
  try { PM_DATA = JSON.parse(raw.textContent); } catch { return; }
  if (!PM_DATA.programs.length) return;
  const saved = localStorage.getItem('settings_pm_selected');
  const found = saved && PM_DATA.programs.find(p => p.programcode === saved);
  selectProgram(found ? saved : PM_DATA.programs[0].programcode);
  _scrollPmListToSelected();
}

/* After a reload, bring the selected program into view in the sidebar list (e.g. a
   just-added program far down the list). Scrolls only the list, never the page. */
function _scrollPmListToSelected() {
  const list = document.getElementById('pmList');
  const item = list && list.querySelector('.pm-list-item.active');
  if (!item) return;
  const lr = list.getBoundingClientRect(), ir = item.getBoundingClientRect();
  if (ir.top < lr.top || ir.bottom > lr.bottom) {
    list.scrollTop += (ir.top - lr.top) - (lr.height - ir.height) / 2;
  }
}

/* ── Helpers ────────────────────────────────────────── */
function filterProgramList() {
  const q = (document.getElementById('pmSearch')?.value || '').toLowerCase();
  document.querySelectorAll('.pm-list-item').forEach(item => {
    const code = (item.dataset.code || '').toLowerCase();
    const name = item.querySelector('.pm-item-name')?.textContent.toLowerCase() || '';
    item.style.display = (code.includes(q) || name.includes(q)) ? '' : 'none';
  });
}

function escHtml(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function _ordinalYear(num) {
  const n = parseInt(num);
  if (isNaN(n)) return String(num) + ' Year';
  const sfx = ['th','st','nd','rd'], v = n % 100;
  return n + (sfx[(v-20)%10] || sfx[v] || sfx[0]) + ' Year';
}

function togglePmdSection(bodyId, chevronId) {
  const body = document.getElementById(bodyId);
  const chev = document.getElementById(chevronId);
  if (!body) return;
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : '';
  if (chev) chev.style.transform = open ? 'rotate(-90deg)' : '';
}

/* Returns year level rows for this program */
function _ylsFor(progCode) {
  return (PM_DATA.yearlevels || []).filter(y => y.programcode === progCode);
}

/* Returns all section rows for the selected program */
function _deriveSections(progCode) {
  return (PM_DATA.sections || []).filter(s => s.programcode === progCode);
}

/* ── Sections cache + pagination ────────────────────── */
let _PM_CURRENT_SECTIONS = [];
const _PM_SEC_PER_PAGE   = 8;

/* ── Select program ─────────────────────────────────── */
function selectProgram(code) {
  PM_SELECTED = code;
  localStorage.setItem('settings_pm_selected', code);
  document.querySelectorAll('.pm-list-item').forEach(el =>
    el.classList.toggle('active', el.dataset.code === code)
  );
  const prog = PM_DATA.programs.find(p => p.programcode === code);
  if (!prog) return;

  document.getElementById('pmEmpty').style.display         = 'none';
  document.getElementById('pmDetailContent').style.display = 'block';

  _renderHeader(prog);
  _renderProgInfo(prog);
  _renderYearLevelsGrid(prog);

  _PM_CURRENT_SECTIONS = _deriveSections(code);
  _populateYLFilter(code, prog.numyearlevel);
  document.getElementById('pmdSecFilter')?.setAttribute('value', '');
  if (document.getElementById('pmdSecFilter')) document.getElementById('pmdSecFilter').value = '';
  if (document.getElementById('pmdSecYLFilter')) document.getElementById('pmdSecYLFilter').value = '';
  _renderSectionsPage(1);
}

function _renderHeader(prog) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const yls      = _ylsFor(prog.programcode);
  const activeYL = yls.filter(y => y.isactive).length;
  /* Derive active section count from live data instead of stale backend field */
  const liveSections = (PM_DATA.sections || []).filter(
    s => s.programcode === prog.programcode && s.isactive
  ).length;
  set('pdCode',          prog.programcode);
  set('pdName',          prog.programname);
  set('pdCodeBadge',     prog.programcode);
  set('pdStatActiveYL',  activeYL);
  set('pdStatYearLevels',prog.numyearlevel ?? '—');
  set('pdStatSections',  liveSections);
  const statusEl = document.getElementById('pdStatusBadge');
  if (statusEl) {
    statusEl.className = `pmd-status-badge ${prog.isactive ? 'pmd-status-active' : 'pmd-status-inactive'}`;
    statusEl.innerHTML = `<span class="pmd-dot"></span> ${prog.isactive ? 'Active' : 'Inactive'}`;
  }
}

function _renderProgInfo(prog) {
  const tbody = document.getElementById('pmdInfoBody');
  if (!tbody) return;
  const sBadge = `<span class="pmd-status-badge ${prog.isactive ? 'pmd-status-active' : 'pmd-status-inactive'}">
    <span class="pmd-dot"></span>${prog.isactive ? 'Active' : 'Inactive'}</span>`;
  tbody.innerHTML = `
    <tr>
      <td><strong>${escHtml(prog.programcode)}</strong></td>
      <td>${escHtml(prog.programname)}</td>
      <td>${escHtml(prog.programtype || 'Undergraduate')}</td>
      <td>${prog.numyearlevel || '—'}</td>
      <td>${sBadge}</td>
      <td class="pmd-info-actions-cell">
        <button class="pmd-btn-edit" onclick="openEditProgram()" title="${prog.has_schedule ? 'Locked — this program already has schedule(s) on file' : ''}">
          <i class="fas ${prog.has_schedule ? 'fa-lock' : 'fa-edit'}"></i> Edit Program
        </button>
        ${prog.isactive
          ? `<button class="pmd-btn-deactivate" onclick="confirmDeleteProgram()"><i class="fas fa-power-off"></i> Deactivate</button>`
          : `<button class="pmd-btn-edit" onclick="confirmActivateProgram()"><i class="fas fa-power-off"></i> Activate</button>`}
      </td>
    </tr>`;
}

/* ── Live section count from PM_DATA.sections (program + year level) ── */
function _secCountForYL(progCode, yl) {
  return (PM_DATA.sections || []).filter(
    s => s.programcode === progCode && Number(s.yearlevel) === Number(yl) && s.isactive
  ).length;
}

/* ── Year Level Management Grid (inline-edit rows) ─── */
function _renderYearLevelsGrid(prog) {
  const tbody = document.getElementById('pmdYearLevelsBody');
  if (!tbody) return;
  const numYL  = parseInt(prog.numyearlevel) || 0;
  const ylRows = _ylsFor(prog.programcode);
  const ylMap  = {};
  ylRows.forEach(y => { ylMap[y.yearlevel] = y; });

  if (numYL === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="pmd-empty-row">No year levels configured for this program.</td></tr>`;
    return;
  }

  tbody.innerHTML = Array.from({length: numYL}, (_, i) => {
    const yl       = i + 1;
    const row      = ylMap[yl];
    const isActive = row ? Boolean(row.isactive) : false;
    const secCount = _secCountForYL(prog.programcode, yl);
    const pylId    = row?.programyearlevelid ?? 'null';
    const n        = Math.max(1, secCount);
    return `
    <tr class="pyl-edit-row" id="pylRow_${yl}">
      <td><strong>${_ordinalYear(yl)}</strong></td>
      <td>
        <div style="display:flex;align-items:center;gap:8px;">
          <label class="ep-yl-toggle">
            <input type="checkbox" id="pylActive_${yl}" ${isActive ? 'checked' : ''}
              onchange="_pylStatusChange(${yl})">
            <span class="ep-yl-slider"></span>
          </label>
          <span id="pylStatusLbl_${yl}"
            style="font-size:.74rem;font-weight:700;color:${isActive ? '#2e7d32' : '#c62828'};">
            ${isActive ? 'Active' : 'Inactive'}
          </span>
        </div>
      </td>
      <td>
        <input type="number" id="pylNumSec_${yl}" class="pyl-inline-input"
          value="${n}" min="1" max="26" style="width:60px;"
          autocomplete="off" data-lpignore="true" data-form-type="other"
          readonly onfocus="this.removeAttribute('readonly');">
      </td>
      <td style="white-space:nowrap;">
        <button class="pmd-edit-btn pyl-save-btn" id="pylSaveBtn_${yl}"
          onclick="_savePylRow(${pylId},${yl},'${escHtml(prog.programcode)}')">
          <i class="fas fa-save"></i> Save
        </button>
      </td>
    </tr>`;
  }).join('');
}

function _pylStatusChange(yl) {
  const cb  = document.getElementById(`pylActive_${yl}`);
  const lbl = document.getElementById(`pylStatusLbl_${yl}`);
  if (!cb || !lbl) return;
  lbl.textContent = cb.checked ? 'Active' : 'Inactive';
  lbl.style.color = cb.checked ? '#2e7d32' : '#c62828';
}

let _PENDING_PYL_SAVE = null; // { pylId, yl, progCode } — set while modalReduceSections is open

function _savePylRow(pylId, yl, progCode) {
  if (pylId === null || pylId === 'null') {
    _showToast('error', `Year ${yl} is not configured in the database yet. Re-save the program to generate it.`);
    return;
  }

  const active   = document.getElementById(`pylActive_${yl}`)?.checked ?? false;
  const numSecEl = document.getElementById(`pylNumSec_${yl}`);
  const numSec   = parseInt(numSecEl?.value, 10);

  // No. of Sections must be a real positive count — 0/negative/blank means "no
  // sections", which isn't a valid state for an active year level.
  if (active && (!Number.isInteger(numSec) || numSec < 1)) {
    _showToast('error', 'Number of sections must be at least 1.');
    numSecEl?.focus();
    return;
  }

  // Shrinking the count removes/deactivates the extra section(s) — always
  // surface that before it happens, since it isn't obviously reversible.
  const currentCount = _secCountForYL(progCode, yl);
  if (active && numSec < currentCount) {
    const diff = currentCount - numSec;
    document.getElementById('reduceSecLabel').textContent = `${_ordinalYear(yl)}: ${currentCount} → ${numSec} section(s)`;
    document.getElementById('reduceSecBody').textContent =
      `Saving ${numSec} will remove ${diff} section(s) beyond the new count. Any of them that already have a ` +
      `schedule will be deactivated instead of deleted. Continue?`;
    _PENDING_PYL_SAVE = { pylId, yl, progCode };
    openSModal('modalReduceSections');
    return;
  }

  _doSavePylRow(pylId, yl, active, numSec);
}

function _cancelReduceSections() {
  _PENDING_PYL_SAVE = null;
  closeSModal('modalReduceSections');
}

function _confirmReduceSections() {
  if (!_PENDING_PYL_SAVE) return;
  const { pylId, yl } = _PENDING_PYL_SAVE;
  _PENDING_PYL_SAVE = null;
  closeSModal('modalReduceSections');
  const active = document.getElementById(`pylActive_${yl}`)?.checked ?? false;
  const numSec = parseInt(document.getElementById(`pylNumSec_${yl}`)?.value, 10);
  _doSavePylRow(pylId, yl, active, numSec);
}

async function _doSavePylRow(pylId, yl, active, numSec) {
  const btn  = document.getElementById(`pylSaveBtn_${yl}`);
  const orig = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }

  const fd = new FormData();
  fd.append('pyl_id',       pylId);
  fd.append('isactive',     active ? 'true' : 'false');
  fd.append('num_sections', String(Number.isInteger(numSec) ? numSec : 0));
  // Sections-per-semester AY: the count applies to the semester being managed.
  fd.append('mgmt_sem', PM_DATA.mgmt_sem || '');

  try {
    const resp = await fetch('/admin/settings/program/yearlevel/update', {
      method: 'POST', body: fd,
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const data = await resp.json();
    if (data.success) {
      /* Update yearlevels cache */
      const ylRow = (PM_DATA.yearlevels || []).find(y => y.programyearlevelid === Number(pylId));
      if (ylRow) {
        ylRow.isactive             = data.isactive;
        ylRow.active_section_count = data.active_section_count;
      }
      /* Sync sections cache for this pyl */
      const newSecs = data.sections || [];
      PM_DATA.sections = [
        ...(PM_DATA.sections || []).filter(s => s.programyearlevelid !== Number(pylId)),
        ...newSecs.map(s => ({
          ...s,
          programcode:        data.prog_code,
          programyearlevelid: Number(pylId),
          yearlevel:          yl,
          curriculumcode:     '',
        })),
      ];
      /* Sync program status */
      const prog = PM_DATA.programs.find(p => p.programcode === data.prog_code);
      if (prog) {
        prog.isactive      = data.prog_isactive;
        prog.section_count = (PM_DATA.sections || []).filter(
          s => s.programcode === data.prog_code && s.isactive
        ).length;
      }
      _syncProgramStatusBadge(data.prog_code, data.prog_isactive);
      _renderHeader(prog || {});
      if (prog) _renderProgInfo(prog);
      _renderYearLevelsGrid(prog);
      _PM_CURRENT_SECTIONS = _deriveSections(PM_SELECTED);
      _renderSectionsPage(1);
      const progNote = (!data.isactive && !data.prog_isactive)
        ? ` ${data.prog_code} has no active year level left, so the program was deactivated too.`
        : '';
      const cascadeNote = data.cascaded_future_ay_count
        ? ` (also deactivated in ${data.cascaded_future_ay_count} future academic year${data.cascaded_future_ay_count === 1 ? '' : 's'} already on file; past years were left untouched)`
        : '';
      _showToast('success',
        `${_ordinalYear(yl)} saved — ${data.active_section_count} section(s)${data.isactive ? ', Active' : ', Inactive'}.${cascadeNote}${progNote}`);
    } else {
      _showToast('error', data.error || 'Failed to save year level.');
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
  } catch (err) {
    _showToast('error', 'Error: ' + err.message);
    if (btn) { btn.disabled = false; btn.innerHTML = orig; }
  }
}

/* ── Year Level filter in Sections panel ─────────────── */
function _populateYLFilter(progCode, numYL) {
  const sel = document.getElementById('pmdSecYLFilter');
  if (!sel) return;
  sel.innerHTML = '<option value="">All Year Levels</option>';
  const count = parseInt(numYL) || 0;
  for (let i = 1; i <= count; i++) {
    const opt = document.createElement('option');
    opt.value = i; opt.textContent = `Year ${i}`;
    sel.appendChild(opt);
  }
}

/* ── Sections table ─────────────────────────────────── */
function _renderSectionsPage(page) {
  const tbody   = document.getElementById('pmdSectionsBody');
  const paginEl = document.getElementById('pmdSecPagination');
  const titleEl = document.getElementById('pmdSectionsTitle');
  if (!tbody) return;

  const fv  = document.getElementById('pmdSecFilter')?.value ?? '';
  const fyl = document.getElementById('pmdSecYLFilter')?.value ?? '';
  let secs  = _PM_CURRENT_SECTIONS;
  if (fyl)          secs = secs.filter(s => String(s.yearlevel) === String(fyl));
  if (fv === 'true')  secs = secs.filter(s => !!s.isactive);
  if (fv === 'false') secs = secs.filter(s => !s.isactive);

  const total = secs.length;
  const pages = Math.max(1, Math.ceil(total / _PM_SEC_PER_PAGE));
  page = Math.max(1, Math.min(page, pages));
  const start = (page - 1) * _PM_SEC_PER_PAGE;
  const items = secs.slice(start, start + _PM_SEC_PER_PAGE);

  const _ayLabel = PM_DATA.active_ay_id ? ` · ${PM_DATA.active_ay_id}` : '';
  if (titleEl) titleEl.textContent = `${total} Section${total !== 1 ? 's' : ''}${_ayLabel}`;

  if (total === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="pmd-empty-row">No sections found.</td></tr>`;
    if (paginEl) paginEl.innerHTML = '';
    return;
  }

  tbody.innerHTML = items.map(s => {
    const on    = !!s.isactive;
    const sCls  = on ? 'pmd-status-active' : 'pmd-status-inactive';
    const sLbl  = on ? 'Active' : 'Inactive';
    const secId = s.sectionid || '';
    const pylId = s.programyearlevelid || '';
    const sName = s.sectionname.replace(/'/g, "\\'");
    const brBadge = s.withbridging
      ? ' <span class="pmd-status-badge" style="background:#fdf3e7;color:#a0522d;border:1px solid #f0c9a0;margin-left:6px;">BRIDGING</span>'
      : '';
    return `
    <tr>
      <td><strong>${escHtml(s.sectionname)}</strong>${brBadge}</td>
      <td>${_ordinalYear(s.yearlevel)}</td>
      <td><span class="pmd-status-badge ${sCls}"><span class="pmd-dot"></span>${sLbl}</span></td>
      <td style="white-space:nowrap;">
        <button class="pmd-edit-btn" onclick="openEditSection('${secId}','${sName}',${pylId},${Number(s.yearlevel) || 0},${s.withbridging ? 'true' : 'false'})">
          <i class="fas fa-edit"></i> Edit</button>
        <button class="${on ? 'pmd-del-btn' : 'pmd-edit-btn'}" style="margin-left:6px;"
          onclick="openToggleSection('${secId}','${sName}',${on ? 'false' : 'true'})">
          <i class="fas ${on ? 'fa-ban' : 'fa-check'}"></i> ${on ? 'Deactivate' : 'Activate'}</button>
        <button class="pmd-del-btn"  onclick="openDeleteSection('${secId}','${sName}',${pylId})" style="margin-left:6px;">
          <i class="fas fa-trash"></i> Delete</button>
      </td>
    </tr>`;
  }).join('');

  if (paginEl) {
    const end = Math.min(start + _PM_SEC_PER_PAGE, total);
    let h = `<span class="pmd-page-info">Showing ${start+1}–${end} of ${total}</span><div class="pmd-page-btns">`;
    h += `<button class="pmd-page-btn" onclick="_renderSectionsPage(${page-1})" ${page===1?'disabled':''}>&#8249;</button>`;
    let ps = Math.max(1, page-2), pe = Math.min(pages, ps+4); ps = Math.max(1, pe-4);
    if (ps > 1)    h += `<button class="pmd-page-btn" onclick="_renderSectionsPage(1)">1</button>`;
    if (ps > 2)    h += `<span class="pmd-page-ellipsis">&hellip;</span>`;
    for (let p=ps; p<=pe; p++) h += `<button class="pmd-page-btn${p===page?' active':''}" onclick="_renderSectionsPage(${p})">${p}</button>`;
    if (pe < pages-1) h += `<span class="pmd-page-ellipsis">&hellip;</span>`;
    if (pe < pages)   h += `<button class="pmd-page-btn" onclick="_renderSectionsPage(${pages})">${pages}</button>`;
    h += `<button class="pmd-page-btn" onclick="_renderSectionsPage(${page+1})" ${page===pages?'disabled':''}>&#8250;</button></div>`;
    paginEl.innerHTML = h;
  }
}

/* ── Program CRUD ───────────────────────────────────── */

/* Add Program stays open with whatever was typed on error (e.g. duplicate code/name) —
   only a successful add reloads the page. */
async function _submitAddProgram() {
  const form = document.getElementById('formAddProgram');
  if (!form.reportValidity()) return;

  const btn  = document.getElementById('btnAddProgramSubmit');
  const orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Adding…';

  try {
    const resp = await fetch(form.action, {
      method: 'POST', body: new FormData(form),
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const data = await resp.json();
    if (data.success) {
      showAlertPopup('success', data.message || 'Program added.');
      // Open the newly added program after the reload instead of the last one viewed.
      const newCode = data.programcode
        || String(new FormData(form).get('program_code') || '').trim().toUpperCase();
      if (newCode) {
        try { localStorage.setItem('settings_pm_selected', newCode); } catch (_) {}
      }
      setTimeout(() => window.location.reload(), 900);
    } else {
      showAlertPopup('error', data.error || 'Could not add program.');
    }
  } catch (err) {
    showAlertPopup('error', 'Network error: ' + err.message);
  } finally {
    btn.disabled = false; btn.innerHTML = orig;
  }
}

function openEditProgram() {
  const prog = PM_DATA.programs.find(p => p.programcode === PM_SELECTED);
  if (!prog) return;
  document.getElementById('editProgCode').textContent    = prog.programcode;
  document.getElementById('editProgCodeInput').value     = prog.programcode;
  document.getElementById('editProgName').value          = prog.programname;
  document.getElementById('editProgType').value          = prog.programtype || 'Undergraduate';
  document.getElementById('editProgYrs').value           = prog.numyearlevel || 4;

  // Locked entirely once the program has any schedule on file (see settings_edit_program's
  // own hard block server-side — this just avoids the round trip / shows why upfront).
  const locked = !!prog.has_schedule;
  document.getElementById('editProgLockedNotice').style.display = locked ? '' : 'none';
  document.getElementById('formEditProgram').style.display      = locked ? 'none' : '';
  if (locked) document.getElementById('editProgLockedCode').textContent = prog.programcode;

  openSModal('modalEditProgram');
}

/* Builds a confirmation summary (what's actually changing) before Edit Program submits —
   editing this always requires an explicit confirm, not just clicking Save once. */
function _confirmSaveProgramEdit() {
  const prog = PM_DATA.programs.find(p => p.programcode === PM_SELECTED);
  if (!prog) return;
  // .submit() further down bypasses native required-field validation (unlike a real submit
  // click), so enforce it here first — same UX (red outline + browser tooltip) either way.
  const form = document.getElementById('formEditProgram');
  if (!form.reportValidity()) return;
  const newName = document.getElementById('editProgName').value.trim();
  const newType = document.getElementById('editProgType').value;
  const newYrs  = document.getElementById('editProgYrs').value;

  const changes = [];
  if (newName && newName !== prog.programname) changes.push(`Name: "${prog.programname}" → "${newName}"`);
  if (newType !== (prog.programtype || 'Undergraduate')) changes.push(`Type: ${prog.programtype || 'Undergraduate'} → ${newType}`);
  if (String(newYrs) !== String(prog.numyearlevel || 4)) changes.push(`Year Levels: ${prog.numyearlevel || 4} → ${newYrs}`);

  const body = document.getElementById('confirmEditProgramBody');
  if (changes.length) {
    body.innerHTML = `You're about to change <strong>${prog.programcode}</strong>:<br>` +
      changes.map(c => `• ${c}`).join('<br>') +
      (changes.some(c => c.startsWith('Name:'))
        ? '<br><br>Past schedules/reports already on file will keep showing the old name they were created under.'
        : '');
  } else {
    body.textContent = `No fields were changed for ${prog.programcode}. Save anyway?`;
  }
  openSModal('modalConfirmEditProgram');
}

async function _doSaveProgramEdit() {
  closeSModal('modalConfirmEditProgram');
  const btn  = document.getElementById('btnConfirmEditProgram');
  const orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving…';

  try {
    const form = document.getElementById('formEditProgram');
    const resp = await fetch(form.action, {
      method: 'POST', body: new FormData(form),
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const data = await resp.json();
    if (data.success) {
      showAlertPopup('success', data.message || 'Program updated.');
      setTimeout(() => window.location.reload(), 900);
    } else {
      // Stay open with whatever was typed — just surface why it failed, no reload/reset.
      showAlertPopup('error', data.error || 'Could not update program.');
    }
  } catch (err) {
    showAlertPopup('error', 'Network error: ' + err.message);
  } finally {
    btn.disabled = false; btn.innerHTML = orig;
  }
}

function confirmDeleteProgram() {
  if (!PM_SELECTED) return;
  document.getElementById('delProgCode').value        = PM_SELECTED;
  document.getElementById('delProgLabel').textContent = `Program: ${PM_SELECTED}`;
  openSModal('modalDeleteProgram');
}

function confirmActivateProgram() {
  if (!PM_SELECTED) return;
  document.getElementById('actProgCode').value        = PM_SELECTED;
  document.getElementById('actProgLabel').textContent = `Program: ${PM_SELECTED}`;
  openSModal('modalActivateProgram');
}

function doActivateProgram() {
  const code = document.getElementById('actProgCode').value;
  if (!code) return;
  const fd = new FormData();
  fd.append('program_code', code);
  fd.append('isactive', 'true');
  fetch('/admin/settings/program/toggle-active', { method: 'POST', body: fd })
    .then(r => r.json())
    .then(d => {
      closeSModal('modalActivateProgram');
      if (d.success) location.reload();
      else alert(d.error || 'Failed to activate program.');
    });
}

/* ── Add Section (standalone) ───────────────────────── */
function openAddSection() {
  if (!PM_SELECTED) return;
  const prog = PM_DATA.programs.find(p => p.programcode === PM_SELECTED);
  document.getElementById('addSecProgLabel').textContent = PM_SELECTED;
  document.getElementById('addSecProgCode').value        = PM_SELECTED;

  /* Populate year level select */
  const ylSel = document.getElementById('addSecYearLevel');
  if (ylSel) {
    const numYL = parseInt(prog?.numyearlevel) || 4;
    ylSel.innerHTML = Array.from({length: numYL}, (_, i) => {
      const yl = i + 1;
      return `<option value="${yl}">${_ordinalYear(yl)}</option>`;
    }).join('');
    ylSel.value = '1';
  }

  _fillSuggestedSectionName();
  if (document.getElementById('addSecError')) document.getElementById('addSecError').style.display = 'none';
  openSModal('modalAddSection');
}

/* Next free "{ProgramCode}-{YearLevel}[-N]" name for the year level currently
   selected in the Add Section modal — mirrors the bulk auto-naming the backend
   uses for "No. of Sections" (see settings_update_program_yearlevel). Just a
   prefilled default: the field stays fully editable before submit. */
function _suggestSectionName(progCode, yl) {
  const base = `${progCode}-${yl}`;
  const taken = new Set(
    (PM_DATA.sections || [])
      .filter(s => s.programcode === progCode && Number(s.yearlevel) === Number(yl))
      .map(s => (s.sectionname || '').toUpperCase())
  );
  if (!taken.has(base)) return base;
  let i = 1;
  while (taken.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

function _fillSuggestedSectionName() {
  const nameEl = document.getElementById('addSecName');
  const ylSel  = document.getElementById('addSecYearLevel');
  if (!nameEl || !ylSel || !PM_SELECTED) return;
  nameEl.value = _suggestSectionName(PM_SELECTED, ylSel.value);
  _syncAddSecBridging();
}

/* ── "With Bridging" ─────────────────────────────────────
   Offered only for year levels whose curriculum has Bridging subjects this AY
   (PM_DATA.bridging_years, computed server-side by _bridging_year_levels). */
function _ylHasBridging(progCode, yl) {
  const yls = (PM_DATA.bridging_years || {})[String(progCode || '').toUpperCase()] || [];
  return yls.map(Number).includes(Number(yl));
}

function _syncAddSecBridging() {
  const wrap = document.getElementById('addSecBridgingWrap');
  const chk  = document.getElementById('addSecBridging');
  const ylSel = document.getElementById('addSecYearLevel');
  if (!wrap || !chk || !ylSel) return;
  const show = _ylHasBridging(PM_SELECTED, ylSel.value);
  wrap.style.display = show ? '' : 'none';
  if (!show) chk.checked = false;   // never submit Bridging for a year level without it
}

/* ── Edit section modal ─────────────────────────────── */
function openEditSection(sectionId, sectionName, pylId, yearLevel, withBridging) {
  document.getElementById('editSecId').value    = sectionId  || '';
  document.getElementById('editSecName').value  = sectionName;
  document.getElementById('editSecPylId').value = pylId || '';
  // Shown for a Bridging year level — or when it's already on, so it can be turned off.
  const brWrap = document.getElementById('editSecBridgingWrap');
  const brChk  = document.getElementById('editSecBridging');
  if (brWrap && brChk) {
    const show = !!withBridging || _ylHasBridging(PM_SELECTED, yearLevel);
    brWrap.style.display = show ? '' : 'none';
    brChk.checked = !!withBridging;
  }
  const errWrap = document.getElementById('editSecErrorWrap');
  if (errWrap) errWrap.style.display = 'none';
  openSModal('modalEditSection');
}

async function _submitEditSection(e) {
  e.preventDefault();
  const secId   = document.getElementById('editSecId').value.trim();
  const pylId   = document.getElementById('editSecPylId').value.trim();
  const newName = document.getElementById('editSecName').value.trim();
  const errWrap = document.getElementById('editSecErrorWrap');
  const errEl   = document.getElementById('editSecError');
  if (errWrap) errWrap.style.display = 'none';

  const btn  = document.querySelector('#formEditSection [type="submit"]');
  const orig = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }

  try {
    const fd = new FormData();
    if (secId)  fd.append('section_id', secId);
    if (pylId)  fd.append('pyl_id', pylId);
    fd.append('section_name', newName);
    fd.append('mgmt_sem', PM_DATA.mgmt_sem || '');   // a new section joins the managed semester
    const brWrap = document.getElementById('editSecBridgingWrap');
    if (brWrap && brWrap.style.display !== 'none') {
      fd.append('with_bridging', document.getElementById('editSecBridging').checked ? '1' : '0');
    }

    const resp = await fetch('/admin/settings/section/edit', {
      method: 'POST', body: fd,
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error(`Server returned status ${resp.status}.`);
    const data = await resp.json();

    if (data.success) {
      const match = _PM_CURRENT_SECTIONS.find(s => String(s.sectionid) === String(secId));
      if (match) { match.sectionname = data.sectionname; match.sectionid = data.sectionid; match.withbridging = !!data.withbridging; }
      const pm = (PM_DATA.sections || []).find(s => String(s.sectionid) === String(secId));
      if (pm)    { pm.sectionname = data.sectionname; pm.withbridging = !!data.withbridging; }
      _renderSectionsPage(1);
      closeSModal('modalEditSection');
      _showToast('success', `Section "${data.sectionname}" saved${data.withbridging ? ' (With Bridging)' : ''}.`);
    } else {
      if (errWrap) errWrap.style.display = '';
      if (errEl)   errEl.textContent = data.error || 'Failed to rename section.';
    }
  } catch (err) {
    _showToast('error', 'Error: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = orig; }
  }
}

/* ── Activate / Deactivate one section ──────────────────
   Server cascades upward: the year level's last active section going off turns the
   year level off, and the program's last active year level going off turns the
   program off. Activating brings its year level + program back on. */
let _TOGGLE_SEC = null;   // { id, name, activate }

function _activeSiblingsLeft(secId) {
  const sec = (PM_DATA.sections || []).find(s => String(s.sectionid) === String(secId));
  if (!sec) return 1;
  return (PM_DATA.sections || []).filter(s =>
    s.programyearlevelid === sec.programyearlevelid && s.isactive && String(s.sectionid) !== String(secId)
  ).length;
}

function openToggleSection(sectionId, sectionName, activate) {
  if (!sectionId) return;
  _TOGGLE_SEC = { id: sectionId, name: sectionName, activate: !!activate };
  const title = document.getElementById('toggleSecTitle');
  const body  = document.getElementById('toggleSecBody');
  const btn   = document.getElementById('btnConfirmSecToggle');
  if (title) title.textContent = activate ? 'Activate Section' : 'Deactivate Section';
  document.getElementById('toggleSecName').textContent = sectionName;
  if (body) {
    body.textContent = activate
      ? 'The section will be active again. If its year level or program is inactive, they will be activated too.'
      : (_activeSiblingsLeft(sectionId) === 0
          ? 'This is the last active section of its year level, so the year level will be deactivated too. ' +
            'If it is the program\'s last active year level, the program will be deactivated as well.'
          : 'The section will be marked inactive. Its schedule records are kept.');
  }
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = activate ? '<i class="fas fa-check"></i> Activate' : '<i class="fas fa-ban"></i> Deactivate';
    btn.classList.toggle('btn-ms-danger', !activate);
  }
  openSModal('modalToggleSection');
}

async function _confirmToggleSection() {
  if (!_TOGGLE_SEC) return;
  const { id, name, activate } = _TOGGLE_SEC;
  const btn  = document.getElementById('btnConfirmSecToggle');
  const orig = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }
  try {
    const fd = new FormData();
    fd.append('section_id', id);
    fd.append('isactive', activate ? 'true' : 'false');
    const resp = await fetch('/admin/settings/section/toggle-active', {
      method: 'POST', body: fd, headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error(`Server returned status ${resp.status}.`);
    const data = await resp.json();
    if (!data.success) {
      _showToast('error', data.error || 'Could not update the section.');
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
      return;
    }
    const sec = (PM_DATA.sections || []).find(s => s.sectionid === Number(data.sectionid));
    if (sec) sec.isactive = data.isactive;
    const ylRow = (PM_DATA.yearlevels || []).find(y => y.programyearlevelid === Number(data.pyl_id));
    if (ylRow) {
      ylRow.isactive = data.pyl_isactive;
      ylRow.active_section_count = (PM_DATA.sections || []).filter(
        s => s.programyearlevelid === Number(data.pyl_id) && s.isactive).length;
    }
    const prog = PM_DATA.programs.find(p => p.programcode === data.prog_code);
    if (prog) {
      prog.isactive      = data.prog_isactive;
      prog.section_count = (PM_DATA.sections || []).filter(s => s.programcode === data.prog_code && s.isactive).length;
    }
    _syncProgramStatusBadge(data.prog_code, data.prog_isactive);
    _renderHeader(prog || {});
    if (prog) _renderProgInfo(prog);
    _renderYearLevelsGrid(prog);
    _PM_CURRENT_SECTIONS = _deriveSections(PM_SELECTED);
    _renderSectionsPage(1);
    closeSModal('modalToggleSection');
    _TOGGLE_SEC = null;

    let msg = `Section "${name}" ${activate ? 'activated' : 'deactivated'}.`;
    if (!activate && !data.pyl_isactive) {
      msg += ` ${_ordinalYear(data.yearlevel)} has no active section left, so it was deactivated too.`;
      if (!data.prog_isactive) msg += ` ${data.prog_code} has no active year level left, so the program was deactivated.`;
    }
    _showToast('success', msg);
  } catch (err) {
    _showToast('error', 'Error: ' + err.message);
    if (btn) { btn.disabled = false; btn.innerHTML = orig; }
  }
}

/* ── Delete section modal ───────────────────────────── */
let _DELETE_SEC_ID   = null;
let _DELETE_SEC_NAME = null;
let _DELETE_SEC_PYL  = null;

function openDeleteSection(sectionId, sectionName, pylId) {
  _DELETE_SEC_ID   = sectionId || null;
  _DELETE_SEC_NAME = sectionName;
  _DELETE_SEC_PYL  = pylId;
  const nameEl = document.getElementById('delSecName');
  if (nameEl) nameEl.textContent = sectionName;
  const errWrap = document.getElementById('delSecErrorWrap');
  if (errWrap) errWrap.style.display = 'none';
  const btn = document.getElementById('btnConfirmSecDelete');
  if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-trash"></i> Delete'; }
  openSModal('modalDeleteSection');
}

async function _confirmDeleteSection() {
  const btn  = document.getElementById('btnConfirmSecDelete');
  const orig = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Deleting…'; }

  try {
    const fd = new FormData();
    if (_DELETE_SEC_ID) fd.append('section_id', _DELETE_SEC_ID);

    const resp = await fetch('/admin/settings/section/delete', {
      method: 'POST', body: fd,
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error(`Server returned status ${resp.status}.`);
    const data = await resp.json();

    if (data.success) {
      const sid = Number(data.sectionid);
      if (data.mode === 'hard') {
        PM_DATA.sections = (PM_DATA.sections || []).filter(s => s.sectionid !== sid);
      } else {
        const sec = (PM_DATA.sections || []).find(s => s.sectionid === sid);
        if (sec) sec.isactive = false;
      }
      // Update program
      const prog = PM_DATA.programs.find(p => p.programcode === data.prog_code);
      if (prog) {
        prog.isactive      = data.prog_isactive;
        prog.section_count = (PM_DATA.sections || []).filter(s => s.programcode === data.prog_code && s.isactive).length;
      }
      const ylRow = (PM_DATA.yearlevels || []).find(y => y.programyearlevelid === Number(data.pyl_id));
      if (ylRow) ylRow.isactive = data.pyl_isactive;
      _syncProgramStatusBadge(data.prog_code, data.prog_isactive);
      _renderHeader(prog || {});
      if (prog) _renderProgInfo(prog);
      _renderYearLevelsGrid(prog);  /* uses live _secCountForYL — auto-reflects */
      _PM_CURRENT_SECTIONS = _deriveSections(PM_SELECTED);
      _renderSectionsPage(1);
      closeSModal('modalDeleteSection');
      _showToast('success', `Section "${_DELETE_SEC_NAME}" deleted.`);
    } else {
      const errWrap = document.getElementById('delSecErrorWrap');
      const errEl   = document.getElementById('delSecError');
      if (errWrap) errWrap.style.display = '';
      if (errEl)   errEl.textContent = data.error || 'Delete failed.';
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
  } catch (err) {
    _showToast('error', 'Delete failed: ' + err.message);
    if (btn) { btn.disabled = false; btn.innerHTML = orig; }
  }
}

/* ── Sync left-panel program status badge ───────────── */
function _syncProgramStatusBadge(progCode, isActive) {
  const item = document.querySelector(`.pm-list-item[data-code="${CSS.escape(progCode)}"]`);
  const span = item?.querySelector('.pm-item-status');
  if (span) {
    span.className = `pm-item-status ${isActive ? 'pm-item-active' : 'pm-item-inactive'}`;
    span.innerHTML = `<span class="pm-dot-sm"></span> ${isActive ? 'Active' : 'Inactive'}`;
  }
}

/* ── Notification popup ───────────────────────────────────────────────
   Delegates to the shared showAlertPopup() (base.admin.js / style.css) so
   Program Management alerts use the exact same centered popup as every
   other admin page instead of a page-local duplicate. */
function _showToast(type, msg) { showAlertPopup(type, msg); }

/* ── Init ───────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', async () => {
  // A link asking for a specific tab (?tab=logs — the dashboard's "View Logs") wins over
  // the tab remembered from the last visit; otherwise reopen the remembered tab.
  let urlTab = '';
  try { urlTab = new URLSearchParams(window.location.search).get('tab') || ''; } catch (_) {}
  let savedTab = '';
  try { savedTab = localStorage.getItem('settings_active_tab') || ''; } catch (_) {}
  const startTab = (urlTab && document.getElementById('tab-' + urlTab)) ? urlTab : savedTab;
  if (startTab && document.getElementById('tab-' + startTab)) _activateTab(startTab);

  markTableActionsLocked();
  await initHCToggles();
  initDayPairs();
  initTimeSlots();
  initMergeGroups();
  loadMergeLoadPolicies();
  loadSharedRooms();
  loadSharedSubjects();
  initProgramPanel();

  /* Wire AJAX submit for Edit Section rename form */
  const editSecForm = document.getElementById('formEditSection');
  if (editSecForm) editSecForm.addEventListener('submit', _submitEditSection);
});

/* Phase S3 — four-section Settings wizard. UI-only; no scheduling policy logic. */
let _settingsPolicyStep = 1;
function showSettingsPolicyStep(step, options = {}) {
  const next = Math.max(1, Math.min(4, Number(step) || 1));
  _settingsPolicyStep = next;
  document.querySelectorAll('.settings-policy-panel').forEach(panel => {
    panel.hidden = Number(panel.dataset.policyStep) !== next;
  });
  document.querySelectorAll('.policy-step').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.settingsStep) === next);
  });
  document.querySelectorAll('[data-progress-step]').forEach(dot => {
    dot.classList.toggle('active', Number(dot.dataset.progressStep) === next);
  });
  const counter = document.getElementById('settingsPolicyCounter');
  if (counter) counter.textContent = `${next} of 4`;
  const prev = document.getElementById('settingsPolicyPrev');
  const nxt = document.getElementById('settingsPolicyNext');
  if (prev) prev.disabled = next === 1;
  if (nxt) nxt.disabled = next === 4;
  try { sessionStorage.setItem('settingsPolicyStep', String(next)); } catch (_) {}
  if (options.scroll !== false) {
    const activePanel = document.querySelector(`.settings-policy-panel[data-policy-step="${next}"]`);
    if (activePanel) activePanel.scrollIntoView({behavior:'smooth', block:'start'});
  }
}
function changeSettingsPolicyStep(delta) { showSettingsPolicyStep(_settingsPolicyStep + Number(delta || 0)); }
document.addEventListener('DOMContentLoaded', () => {
  let initial = 1;
  try { initial = Number(sessionStorage.getItem('settingsPolicyStep')) || 1; } catch (_) {}
  showSettingsPolicyStep(initial, {scroll:false});
});


/* ── Shared Rooms (Merging & Calendar): rooms that may hold several sections at once ── */
let _SR = { policies: [], rooms: [] };
const _srEsc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function loadSharedRooms() {
  const body = document.getElementById('srBody');
  if (!body) return;
  try {
    const res = await fetch('/admin/settings/shared_rooms');
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Could not load shared rooms.');
    _SR = { policies: data.policies || [], rooms: data.rooms || [] };
  } catch (e) {
    body.innerHTML = `<tr><td colspan="4" class="mlp-empty">${_srEsc(e.message)}</td></tr>`;
    return;
  }
  body.innerHTML = _SR.policies.length ? _SR.policies.map(p => `
    <tr>
      <td><b>${_srEsc(p.roomname)}</b>${p.roomtype ? ` <span style="color:#999;font-size:.75rem;">· ${_srEsc(p.roomtype)}</span>` : ''}</td>
      <td>${_srEsc(p.buildingname || '—')}</td>
      <td><span class="sr-limit"><input type="number" class="sr-num" min="2" max="50" step="1" value="${p.max_sections}"
                 aria-label="Sections at once for ${_srEsc(p.roomname)}"
                 onchange="srUpdate(${p.roomid}, this)"> sections</span></td>
      <td class="sr-act"><button title="Make it a normal room again" onclick="srDelete(${p.roomid})"><i class="fas fa-trash"></i></button></td>
    </tr>`).join('')
    : '<tr><td colspan="4" class="mlp-empty">No shared rooms yet — every room holds one class at a time.</td></tr>';
}

function srOpenAdd() {
  const used = new Set(_SR.policies.map(p => String(p.roomid)));
  const sel = document.getElementById('srRoom');
  const groups = {};
  _SR.rooms.filter(r => !used.has(String(r.roomid))).forEach(r => {
    (groups[r.buildingname || 'Other'] = groups[r.buildingname || 'Other'] || []).push(r);
  });
  sel.innerHTML = '<option value="">— Select room —</option>' + Object.entries(groups).map(([b, rs]) =>
    `<optgroup label="${_srEsc(b)}">${rs.map(r => `<option value="${r.roomid}">${_srEsc(r.roomname)}${r.roomtype ? ' · ' + _srEsc(r.roomtype) : ''}</option>`).join('')}</optgroup>`).join('');
  document.getElementById('srMax').value = 2;
  document.getElementById('srAddRow').hidden = false;
  sel.focus();
}
function srCloseAdd() { document.getElementById('srAddRow').hidden = true; }

async function _srPost(roomid, max) {
  const res = await fetch('/admin/settings/shared_rooms', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomid, max_sections: max }),
  });
  return res.json();
}

async function srSave() {
  const roomid = document.getElementById('srRoom').value;
  const max = parseInt(document.getElementById('srMax').value, 10);
  if (!roomid) { _showToast('error', 'Choose a room first.'); return; }
  if (!(max >= 2 && max <= 50)) { _showToast('error', 'Sections at once must be from 2 to 50.'); return; }
  try {
    const data = await _srPost(roomid, max);
    if (!data.success) { _showToast('error', data.error || 'Could not save.'); return; }
    _showToast('success', 'Shared room saved.');
    srCloseAdd();
    await loadSharedRooms();
  } catch { _showToast('error', 'Network error — could not save.'); }
}

async function srUpdate(roomid, input) {
  const max = parseInt(input.value, 10);
  const p = _SR.policies.find(x => x.roomid === roomid);
  if (!(max >= 2 && max <= 50)) {
    _showToast('error', 'Sections at once must be from 2 to 50.');
    if (p) input.value = p.max_sections;
    return;
  }
  try {
    const data = await _srPost(roomid, max);
    if (!data.success) { _showToast('error', data.error || 'Could not save.'); if (p) input.value = p.max_sections; return; }
    _showToast('success', 'Shared room updated.');
    await loadSharedRooms();
  } catch { _showToast('error', 'Network error — could not save.'); }
}

function srDelete(roomid) {
  const p = _SR.policies.find(x => x.roomid === roomid);
  _confirmAction({
    title: 'REMOVE SHARED ROOM', sub: p ? p.roomname : '',
    body: 'This room goes back to one class at a time. No schedule is changed — classes already placed there ' +
          'together will show as room conflicts until they move.',
    confirmLabel: 'Remove',
  }, async () => {
    try {
      const res = await fetch(`/admin/settings/shared_rooms/${roomid}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) { _showToast('error', data.error || 'Could not remove.'); return; }
      _showToast('success', 'Shared room removed.');
      await loadSharedRooms();
    } catch { _showToast('error', 'Network error — could not remove.'); }
  });
}



/* ── Shared Subjects (Merging & Calendar): subjects split between several faculty, a faculty per slice ── */
let _SS = { policies: [], subjects: [] };

async function loadSharedSubjects() {
  const body = document.getElementById('ssBody');
  if (!body) return;
  try {
    const res = await fetch('/admin/settings/shared_subjects');
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Could not load shared subjects.');
    _SS = { policies: data.policies || [], subjects: data.subjects || [] };
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="mlp-empty">${_srEsc(e.message)}</td></tr>`;
    return;
  }
  body.innerHTML = _SS.policies.length ? _SS.policies.map((p, i) => `
    <tr>
      <td>${(p.programs || []).length
             ? p.programs.map(c => `<span class="ss-prog-tag">${_srEsc(c)}</span>`).join('')
             : '—'}</td>
      <td><b>${_srEsc(p.subjectcode)}</b></td>
      <td>${_srEsc(p.subjectname || '—')}</td>
      <td><span class="sr-limit"><input type="number" class="sr-num" min="2" max="10" step="1" value="${p.max_faculty}"
                 aria-label="Faculty per section for ${_srEsc(p.subjectcode)}"
                 onchange="ssUpdate(${i}, this)"> faculty</span></td>
      <td class="sr-act"><button title="Back to one faculty per section" onclick="ssDelete(${i})"><i class="fas fa-trash"></i></button></td>
    </tr>`).join('')
    : '<tr><td colspan="5" class="mlp-empty">No shared subjects yet — every subject has one faculty per section.</td></tr>';
}

// Subjects not yet shared, grouped by program (page order = program code), like the
// Manual Editor's rooms grouped by building. A subject in two programs is under both.
function _ssGroups() {
  const used = new Set(_SS.policies.map(p => p.subjectcode));
  const groups = new Map();                       // programcode -> {name, subjects}
  _SS.subjects.forEach(s => {
    if (used.has(s.subjectcode)) return;
    const k = s.programcode || 'OTHER';
    if (!groups.has(k)) groups.set(k, { name: s.programname || '', subjects: [] });
    groups.get(k).subjects.push(s);
  });
  return groups;
}

function ssFillSubjects() {
  const prog = document.getElementById('ssProgram').value;
  const sel = document.getElementById('ssSubject');
  const prev = sel.value;
  const groups = _ssGroups();
  let html = '<option value="">— Select subject —</option>';
  groups.forEach((g, code) => {
    if (prog && prog !== code) return;
    html += `<optgroup label="${_srEsc(code)}${g.name ? ' — ' + _srEsc(g.name) : ''}">` +
      g.subjects.map(s => `<option value="${_srEsc(s.subjectcode)}">${_srEsc(s.subjectcode)}${s.subjectname ? ' · ' + _srEsc(s.subjectname) : ''}</option>`).join('') +
      '</optgroup>';
  });
  sel.innerHTML = html;
  if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
}

function ssOpenAdd() {
  const groups = _ssGroups();
  const progSel = document.getElementById('ssProgram');
  progSel.innerHTML = '<option value="">All programs</option>' + [...groups.entries()]
    .map(([code, g]) => `<option value="${_srEsc(code)}" title="${_srEsc(g.name)}">${_srEsc(code)}</option>`)
    .join('');
  ssFillSubjects();
  document.getElementById('ssMax').value = 2;
  document.getElementById('ssAddRow').hidden = false;
  progSel.focus();
}
function ssCloseAdd() { document.getElementById('ssAddRow').hidden = true; }

async function _ssPost(subjectcode, max) {
  const res = await fetch('/admin/settings/shared_subjects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subjectcode, max_faculty: max }),
  });
  return res.json();
}

async function ssSave() {
  const code = document.getElementById('ssSubject').value;
  const max = parseInt(document.getElementById('ssMax').value, 10);
  if (!code) { _showToast('error', 'Choose a subject first.'); return; }
  if (!(max >= 2 && max <= 10)) { _showToast('error', 'Faculty per section must be from 2 to 10.'); return; }
  try {
    const data = await _ssPost(code, max);
    if (!data.success) { _showToast('error', data.error || 'Could not save.'); return; }
    _showToast('success', 'Shared subject saved.');
    ssCloseAdd();
    await loadSharedSubjects();
  } catch { _showToast('error', 'Network error — could not save.'); }
}

async function ssUpdate(i, input) {
  const p = _SS.policies[i];
  const max = parseInt(input.value, 10);
  if (!p) return;
  if (!(max >= 2 && max <= 10)) {
    _showToast('error', 'Faculty per section must be from 2 to 10.');
    input.value = p.max_faculty;
    return;
  }
  try {
    const data = await _ssPost(p.subjectcode, max);
    if (!data.success) { _showToast('error', data.error || 'Could not save.'); input.value = p.max_faculty; return; }
    _showToast('success', 'Shared subject updated.');
    await loadSharedSubjects();
  } catch { _showToast('error', 'Network error — could not save.'); }
}

function ssDelete(i) {
  const p = _SS.policies[i];
  if (!p) return;
  _confirmAction({
    title: 'REMOVE SHARED SUBJECT', sub: p.subjectcode,
    body: 'This subject goes back to one faculty per section. Schedules already saved keep their slice faculty ' +
          'until the subject is edited and saved again in the Manual Editor.',
    confirmLabel: 'Remove',
  }, async () => {
    try {
      const res = await fetch(`/admin/settings/shared_subjects/${encodeURIComponent(p.subjectcode)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) { _showToast('error', data.error || 'Could not remove.'); return; }
      _showToast('success', 'Shared subject removed.');
      await loadSharedSubjects();
    } catch { _showToast('error', 'Network error — could not remove.'); }
  });
}
