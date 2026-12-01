// TEMP DEBUG SWITCH — set to false (or remove) once the vanishing/duplicate pill
// issue is confirmed fixed. When true, renderGrid and _onSubjectClick log their
// pendingManualSchedule / hiddenDbSchedules state to the console at each step.
window._DEBUG_RENDERGRID = true;

const _initData  = document.getElementById('app-init-data');
const allRooms   = JSON.parse(_initData.dataset.rooms);
const allFaculty = JSON.parse(_initData.dataset.faculty);
const LAB_CONSTRAINT_ENABLED  = _initData.dataset.labConstraint !== 'false';
const WEEKEND_ENABLED         = _initData.dataset.weekendEnabled !== 'false';
// Any admin-picked day combination (Settings -> Restricted-Day Subject Requirement),
// not just Sunday/weekends — server sends it pre-parsed as a JSON array.
const WEEKEND_DAY_SCOPE       = (() => {
    try {
        const arr = JSON.parse(_initData.dataset.weekendDay || '["Sunday"]');
        return Array.isArray(arr) && arr.length ? arr : ['Sunday'];
    } catch { return ['Sunday']; }
})();
const WEEKEND_SUBJECT_SCOPE   = _initData.dataset.weekendSubject || 'nstp_only';
const SPEC_CONSTRAINT_ENABLED = _initData.dataset.specEnabled    !== 'false';
const MERGE_ENABLED           = _initData.dataset.mergeEnabled   !== 'false';
const MERGE_SCOPE             = _initData.dataset.mergeScope      || 'nstp_only';
// Explicit subject list from Settings -> Class Merging Policy -> Merge Scope's searchable
// picker. null when nothing has been added yet, so _getMergeMode falls back to MERGE_SCOPE's
// legacy nstp_only/non_nstp/all_subjects preset behavior (mirrors _parse_merge_scope_subjects
// in app.py / scheduler.py — keep these in sync).
const MERGE_SCOPE_SUBJECTS    = (() => {
    try {
        const arr = JSON.parse(_initData.dataset.mergeScopeSubjects || '[]');
        return (Array.isArray(arr) && arr.length) ? new Set(arr.map(c => String(c).toUpperCase())) : null;
    } catch { return null; }
})();
// HC16 model (internal switch, never an admin option). 'groups': explicit Merge Groups decide
// merged classes on the server, so every legacy merge rule below (_getMergeMode, MERGE_SCOPE,
// the NSTP flexible rule, "Merge Class Detected") is off — see manualEditor.mergeGroups.js.
const MERGE_MODEL             = _initData.dataset.mergeModel === 'groups' ? 'groups' : 'legacy';
// Read at file-load time from the data attribute — never depends on inline script order
const _IS_LOCAL_MODE          = (_initData.dataset.schedulerMode || '') === 'local';

// Read scheduler mode from the template-injected constant (defined in inline <script> after this file loads).
// Safe to call inside any function — SCHED_MODE will be defined before any UI event fires.
function _sm() { return typeof SCHED_MODE !== 'undefined' ? SCHED_MODE : 'official'; }

// Which curriculum the Curriculum Guide currently reads from for the selected section —
// 'regular' (default) or 'bridging' (explicit opt-in via the selector next to #cg-cy-label).
// Resets to 'regular' on every program/year/AY/sem change (triggerCascade) — those contexts
// don't carry a lock of their own. On a section switch (selectBcSect), it instead defaults
// from that section+term's persisted lock (see _curriculumModeLocked below and
// /api/manual/curriculum_lock) so a Bridging choice, once scheduling has started, is
// remembered on future visits instead of silently resetting.
let _curriculumViewMode = 'regular';
// Whether the currently resolved Regular curriculum has a sibling Bridging curriculum at
// all — drives whether the selector is shown; set from /api/get_curriculum's response.
let _curriculumHasBridgingSibling = false;
// Whether the CURRENT section+term's curriculum choice is locked (a faculty has already been
// assigned/confirmed under it — see assignFacultyToSubject). While true, the picker becomes
// read-only; switching modes requires clearing every existing schedule/assignment for this
// section+term first (which self-heals the lock — see /api/manual/curriculum_lock).
let _curriculumModeLocked = false;

// Returns the merge mode for a subject under the active policy:
//   'flexible' — NSTP/OU: same subject is enough; different faculty allowed (large combined session)
//   'strict'   — non-NSTP: same subject AND same faculty required
//   'none'     — merging not permitted for this subject under current policy
// Mirrors database.code_in_merge_scope() — the Merge Scope picker groups every
// NSTP/OU curriculum variant (NSTP001, NSTP 10013, ...) under one synthetic 'NSTP'
// entry (see api_list_all_subjects), so a plain Set.has() would only ever match that
// literal placeholder and never a real scheduled code. Expand it here too.
function _codeInMergeScope(upperCode, scopeSet) {
    if (scopeSet.has(upperCode)) return true;
    if (scopeSet.has('NSTP') && (upperCode.startsWith('NSTP') || upperCode.startsWith('OU'))) return true;
    return false;
}

function _getMergeMode(subjectCode) {
    if (MERGE_MODEL === 'groups') return 'none';   // group model: no legacy merge inference
    if (!MERGE_ENABLED) return 'none';
    const upper  = (subjectCode || '').toUpperCase();
    const isNstp = upper.startsWith('NSTP') || upper.startsWith('OU');
    // New behavior: an explicit subject list configured in Settings -> Class Merging
    // Policy -> Merge Scope always wins once the admin has added at least one subject.
    if (MERGE_SCOPE_SUBJECTS) {
        if (!_codeInMergeScope(upper, MERGE_SCOPE_SUBJECTS)) return 'none';
        return isNstp ? 'flexible' : 'strict';
    }
    // Legacy fallback — nothing picked yet, keep the old preset behavior.
    if (MERGE_SCOPE === 'nstp_only')    return isNstp  ? 'flexible' : 'none';
    if (MERGE_SCOPE === 'non_nstp')     return !isNstp ? 'strict'   : 'none';
    if (MERGE_SCOPE === 'all_subjects') return isNstp  ? 'flexible' : 'strict';
    return 'none';
}

function _isSubjectMergeEligible(subjectCode) {
    return _getMergeMode(subjectCode) !== 'none';
}

const timeSlots = ['07:30 AM', '08:00 AM', '08:30 AM', '09:00 AM', '09:30 AM', '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM', '12:00 PM', '12:30 PM', '01:00 PM', '01:30 PM', '02:00 PM', '02:30 PM', '03:00 PM', '03:30 PM', '04:00 PM', '04:30 PM', '05:00 PM', '05:30 PM', '06:00 PM', '06:30 PM', '07:00 PM', '07:30 PM', '08:00 PM', '08:30 PM', '09:00 PM'];

let pendingManualSchedule = [];
let hiddenDbSchedules = new Set();

// True when a loaded (already saved) session has been moved in the editor — its day,
// time or room no longer matches what was loaded. Such pills render white with a blue
// border (.pill-edited) until saved — not gray, which is also the Official Draft color —
// and a save reloads the entry with a fresh _loaded snapshot, restoring its status color.
const EDITED_PILL_COLOR = '#ffffff';
// A row from the server is Local when its schedule_source says so. A pending (editor)
// entry is Local unless it mirrors an Official occurrence (fromExisting + versionid —
// Local rows carry no versionid); new slices placed in the Local Scheduler are Local.
function _isLocalSourceRow(s) {
    return String(s.schedule_source || '').toLowerCase() === 'local';
}
function _isLocalSourcePending(c) {
    return _IS_LOCAL_MODE && !(c.fromExisting && c.versionid);
}

function _isPendingEdited(c) {
    if (!c || !c.fromExisting || !c._loaded) return false;
    const o = c._loaded;
    return String(c.day || '') !== String(o.day || '')
        || String(c.start_time || '') !== String(o.start_time || '')
        || String(c.end_time || '') !== String(o.end_time || '')
        || String(c.room_id ?? '') !== String(o.room_id ?? '')
        // Shared subject (Settings > Shared Subjects): the slice moved to another faculty.
        || ('faculty_id' in o && String(c.faculty_id ?? '') !== String(o.faculty_id ?? ''));
}

// Single source of truth for which raw DB rows should stay hidden from the room calendar
// (because a local pendingManualSchedule copy already renders them instead, while their
// slices are being edited). hiddenDbSchedules used to be mutated ad hoc — cleared in one
// place, added-to in another, "un-hidden" in a third — and every one of those call sites
// had to independently stay in sync with whatever fromExisting/fromGenerator entries
// currently existed in pendingManualSchedule. That kept drifting out of sync (a session
// left hidden with no local copy left to render it, or vice versa), causing pills to
// randomly vanish or duplicate across subject/section switches. Calling this after any
// change to pendingManualSchedule (instead of hand-editing hiddenDbSchedules directly)
// guarantees the two always agree.
// Published slices removed on the board but not yet saved/published: hide key
// (`s:<sessionid>`) -> { sectionId, code }. Published data is never deleted directly;
// the removal goes live only through Save as Draft + Publish. Their subjects count as
// changed (unsaved) until then, and their DB rows stay hidden on the calendar.
window._removedPublishedOccurrences = window._removedPublishedOccurrences || new Map();

// After a confirmed Save/Publish every saved/published row has a NEW versionid. The room
// occupancy caches still hold the previous rows, so a slice's own old copy would "occupy" its
// own new day/room and be filtered out of its dropdowns. Drop them for the term; they are
// re-fetched on demand by _applyDayAvailabilityFilter / _applyRoomAvailabilityFilter.
function _invalidateOccupancyCaches(ay, sem) {
    const suffix = `|${ay}|${sem}`;
    if (window._roomDbCache) {
        Object.keys(window._roomDbCache).forEach(k => { if (k.endsWith(suffix)) delete window._roomDbCache[k]; });
    }
    window._roomsByDayCache = {};
}

function _touchedCodesForSection(sectionId) {
    const out = new Set();
    window._removedPublishedOccurrences.forEach(v => {
        if (String(v.sectionId) === String(sectionId)) out.add(v.code);
    });
    return Array.from(out);
}

function _forgetRemovedPublished(sectionId, code) {
    const want = code ? String(code).toUpperCase() : null;
    Array.from(window._removedPublishedOccurrences.entries()).forEach(([k, v]) => {
        if (String(v.sectionId) === String(sectionId) && (!want || v.code === want)) {
            window._removedPublishedOccurrences.delete(k);
        }
    });
}

function _rebuildHiddenDbSchedules() {
    hiddenDbSchedules = new Set();
    pendingManualSchedule.forEach(c => {
        if (!c.fromExisting && !c.fromGenerator) return;
        const key = _dbHideKeyForEntry(c);
        if (key) hiddenDbSchedules.add(key);
    });
    window._removedPublishedOccurrences.forEach((_v, key) => hiddenDbSchedules.add(key));
}

// Hide key for the ONE raw DB occurrence a local mirror replaces. Occurrence-level
// (`s:<sessionid>`) whenever the mirror knows its Official schedule_sessions id, so
// editing one slice never hides its sibling slices that share the same version
// (a subject's slices usually live in one schedule_version). Falls back to the
// version key only for mirrors without a session id, then to the legacy slot key.
// An existing_sessions load token ({subject, section, seq}) is current only while the
// same subject+section is on screen and no newer existing_sessions request has started.
// A late response for subject A must never mutate state after the user moved to B.
function _existingLoadTokenIsCurrent(token) {
    if (!token) return true;
    if (token.seq !== window._existingSessionsSeq) return false;
    const subj = document.getElementById('sel_subj')?.value || '';
    const sect = document.getElementById('sel_section')?.value || '';
    return subj === token.subject && String(sect) === String(token.section);
}

function _dbHideKeyForEntry(c) {
    const sid = c.sessionid || (c.versionid ? c.official_sessionid : null);
    if (sid) return `s:${sid}`;
    if (c.versionid) return `v:${c.versionid}`;
    if (c.day && c.start_time) return `${c.subject_code}_${c.day}_${getTimeSlotIndex(c.start_time)}`;
    return null;
}

// Is this raw DB row (from get_room_schedule / get_offerings_schedule) replaced by a
// local mirror? Only Official rows (with a versionid) are matched by session id: a
// Local row's official_sessionid names the Official occurrence it overrides, not itself.
function _isDbRowHidden(s) {
    const sid = s.versionid ? (s.sessionid || s.official_sessionid) : null;
    if (sid && hiddenDbSchedules.has(`s:${sid}`)) return true;
    if (s.versionid && hiddenDbSchedules.has(`v:${s.versionid}`)) return true;
    const idx = s.starttimeid || getTimeSlotIndex(s.start_fmt || s.start_time || '');
    return hiddenDbSchedules.has(`${s.subjectcode}_${s.daydesc}_${idx}`);
}
let currentBldgId = 'ALL';
window.currentEditSession = null;
let _splitMode = null;
let currentMode = 'room'; // 'room' (Room View tab) | 'program' (Program View tab)

// Render-token counters: incremented whenever a new render is requested.
// Each in-flight fetch captures its token; stale completions detect the mismatch and abort.
let _gridRenderToken = 0;
let _progFetchToken  = 0;

let _subjInfo         = null;
let _facInfo          = null;
let _existingDays     = [];
let _skipExistingCheck    = false;
let _hasExistingSchedule  = false;
let _pendingExistingSessions = [];

const DAY_PAIR_MAP = {
    Monday: 'Thursday', Thursday: 'Monday',
    Tuesday: 'Friday',  Friday: 'Tuesday',
    Wednesday: 'Saturday', Saturday: 'Wednesday'
};
const MAN_WEEKDAYS = new Set(['Monday','Tuesday','Wednesday','Thursday','Friday']);

function showSplitChoiceModal(totalHours) {
    return new Promise(resolve => {
        document.getElementById('splitChoiceHours').innerHTML = `<strong>${totalHours} hours</strong>`;
        document.getElementById('splitChoiceModal').classList.add('active');
        window._splitChoiceResolve = resolve;
    });
}

function setSplitMode(mode) {
    _splitMode = mode;
    document.getElementById('splitChoiceModal').classList.remove('active');
    if (window._splitChoiceResolve) { window._splitChoiceResolve(mode); window._splitChoiceResolve = null; }
}

const _ALL_DAY_NAMES = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];

/* Adds/removes whichever day(s) are currently reserved (Settings -> Restricted-Day
   Subject Requirement) from the header day <select> based on whether the active
   subject is exempt (NSTP/OU) — was Sunday-only, now any admin-picked day(s). */
function updateSundayOption() {
    const daySelect  = document.getElementById('sel_day');
    const restricted = (_subjInfo && Array.isArray(_subjInfo.restricted_days)) ? _subjInfo.restricted_days : [];
    const isAllowed  = _subjInfo && _subjInfo.is_restricted_ok;
    restricted.forEach(day => {
        const existing = Array.from(daySelect.options).find(o => o.value === day || o.textContent === day);
        if (isAllowed && !existing) {
            const opt = document.createElement('option');
            opt.value = day;
            opt.textContent = day;
            daySelect.appendChild(opt);
        } else if (!isAllowed && existing) {
            if (daySelect.value === existing.value) daySelect.value = '';
            existing.remove();
        }
    });
    // Any previously-restricted day that's no longer in the current restricted list
    // (e.g. the admin changed it from Friday back to Sunday) must be restored.
    _ALL_DAY_NAMES.filter(d => !restricted.includes(d)).forEach(day => {
        const existing = Array.from(daySelect.options).find(o => o.value === day || o.textContent === day);
        if (!existing) {
            const opt = document.createElement('option');
            opt.value = day;
            opt.textContent = day;
            daySelect.appendChild(opt);
        }
    });
}

function getScheduledHoursForSubject() {
    const subj = document.getElementById('sel_subj').value;
    const ay   = document.getElementById('sel_ay').value;
    const sem  = document.getElementById('sel_sem').value;
    const sect = document.getElementById('sel_section')?.value || '';
    if (!subj) return 0;
    let hours = 0;
    for (const c of pendingManualSchedule) {
        if (c.subject_code !== subj || c.ay !== ay || c.sem !== sem) continue;
        // Must match this section — a leftover entry from another section of the same
        // subject (e.g. still in memory from Room View, which doesn't clear these on
        // section switch) must not count toward this section's scheduled hours.
        if (c.section_id && String(c.section_id) !== String(sect)) continue;
        if (window.currentEditSession && c.temp_id === window.currentEditSession.temp_id) continue;
        const si = timeSlots.indexOf(c.start_time), ei = timeSlots.indexOf(c.end_time);
        if (si >= 0 && ei > si) hours += (ei - si) * 0.5;
    }
    for (const s of _pendingExistingSessions) {
        if (window.currentEditSession &&
            s.subjectcode === window.currentEditSession.subjectcode &&
            s.daydesc     === window.currentEditSession.daydesc &&
            s.starttimeid === window.currentEditSession.starttimeid) continue;
        hours += (s.endtimeid - s.starttimeid) * 0.5;
    }
    return hours;
}

function getRemainingHours() {
    if (!_subjInfo) return null;
    return Math.max(0, _subjInfo.total_hours - getScheduledHoursForSubject());
}

function updateHoursProgressNote() {
    const note = document.getElementById('hours_progress_note');
    if (!note) return;
    if (!_subjInfo || _splitMode !== true) {
        note.className = 'constraint-note';
        note.textContent = '';
        return;
    }
    const total = _subjInfo.total_hours;
    const remaining = getRemainingHours();
    const scheduled = total - remaining;
    if (scheduled === 0) {
        note.className = 'constraint-note info';
        note.innerHTML = `⚡ Split mode: ${total}h total — select day and time for the first session.`;
    } else if (remaining <= 0) {
        note.className = 'constraint-note info';
        note.innerHTML = `✓ All ${total}h scheduled across sessions.`;
    } else {
        note.className = 'constraint-note warn';
        note.innerHTML = `⚠ ${scheduled}h placed — <strong>${remaining}h remaining</strong>. Add another session to complete.`;
    }
}

// Fallback indices used only when DB time values are absent
const REG_END_IDX        = 18;   // 04:30 PM fallback
const DES_START_IDX      =  1;   // 08:00 AM fallback
const DES_END_IDX        = 19;   // 05:00 PM fallback
const DES_NIGHT_END_IDX  = 21;   // 06:00 PM fallback
const NIGHT_START_IDX    = 21;   // 06:00 PM — threshold for HC7 (no DB override needed)

// Converts a 'HH:MM' DB time string to a timeSlots array index.
// timeSlots starts at 07:30 AM (450 min) in 30-min steps.
// Returns fallback_idx when hhmm is null/undefined or out of range.
function _hhmm_to_slot_idx(hhmm, fallback_idx) {
    if (!hhmm) return (fallback_idx !== undefined) ? fallback_idx : 0;
    const parts = String(hhmm).split(':');
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1] || '0', 10);
    const idx = Math.round((h * 60 + m - 450) / 30);
    if (isNaN(idx) || idx < 0 || idx >= timeSlots.length) {
        return (fallback_idx !== undefined) ? fallback_idx : 0;
    }
    return idx;
}

// Multi-tier specialization mapping: exact match + related fields per subject group.
// 'exact'  → confirmed compatible; 'related' → acceptable, soft note only.
// Prefixes not listed here → unrestricted (GEED, NSTP, PATHFIT, PHED, ROTC, MATH, etc.)
const _SUBJ_SPEC_GROUPS = [
    {
        prefixes: ['COMP', 'INTE', 'ICTE', 'ITEC', 'ELEC IT', 'ELECT IT'],
        primary:  'Computer and Information Sciences',
        exact:    ['Computer and Information Sciences', 'Computer Science',
                   'Information Technology', 'Information Systems',
                   'Information and Communications Technology'],
        related:  ['Software Engineering', 'Computer Engineering', 'Cybersecurity',
                   'Information Security', 'Networking', 'Network Technology',
                   'Data Science', 'Data Analytics', 'Artificial Intelligence',
                   'Electronics and Communications Engineering'],
    },
    {
        prefixes: ['ARCH', 'ARCHS'],
        primary:  'Architecture, Design and the Built Environment',
        exact:    ['Architecture, Design and the Built Environment', 'Architecture'],
        related:  ['Interior Design', 'Urban Planning', 'Fine Arts', 'Industrial Design'],
    },
    {
        prefixes: ['CIEN', 'ENSC'],
        primary:  'Engineering',
        exact:    ['Engineering', 'Civil Engineering', 'Mechanical Engineering'],
        related:  ['Electrical Engineering', 'Electronics Engineering',
                   'Chemical Engineering', 'Industrial Engineering',
                   'Environmental Engineering'],
    },
    {
        prefixes: ['ACCO'],
        primary:  'Accountancy and Finance',
        exact:    ['Accountancy and Finance', 'Accountancy', 'Accounting', 'Auditing'],
        related:  ['Finance', 'Business Administration', 'Management', 'Economics'],
    },
    {
        prefixes: ['BUMA', 'HRMA'],
        primary:  'Business Administration',
        exact:    ['Business Administration', 'Management', 'Human Resource Management',
                   'Business Management'],
        related:  ['Entrepreneurship', 'Marketing', 'Office Administration',
                   'Public Administration', 'Accountancy and Finance', 'Economics'],
    },
];

// Returns { level: 'exact'|'related'|'mismatch'|'unrestricted', label: string }
function _getSpecCompatibility(facSpec, subjectCode) {
    const upper = (subjectCode || '').toUpperCase();
    const spec  = (facSpec || '').trim();

    for (const group of _SUBJ_SPEC_GROUPS) {
        if (!group.prefixes.some(pfx => upper.startsWith(pfx))) continue;

        if (!spec) return { level: 'unrestricted', label: 'No Specialization on File' };

        const specLower = spec.toLowerCase();
        const inList = (list) => list.some(a =>
            a.toLowerCase() === specLower ||
            specLower.includes(a.toLowerCase()) ||
            a.toLowerCase().includes(specLower)
        );

        if (inList(group.exact))   return { level: 'exact',   label: 'Highly Matched' };
        if (inList(group.related)) return { level: 'related', label: 'Related Field'  };
        return { level: 'mismatch', label: 'Potential Mismatch' };
    }
    return { level: 'unrestricted', label: 'No Restriction' };
}

let _facLoadData = null;             // cached from /api/manual/faculty_load
let _roomInfo    = null;             // cached from allRooms on room select
let _dssRecommendedFacultyIds = new Set(); // faculty IDs in DSS recommended list

function _updateLabWarning(el, isLab, constraintEnabled) {
    if (!el) return;
    const textEl = document.getElementById('room_dss_warning_text');
    if (!isLab) { el.style.display = 'none'; return; }
    if (constraintEnabled) {
        el.style.color = '#c0392b';
        if (textEl) textEl.textContent = 'This subject has lab hours.';
    } else {
        el.style.color = '#b06000';
        if (textEl) textEl.textContent = 'This subject has lab hours.';
    }
    el.style.display = 'block';
}

function _getMaxEndIdx() {
    const day   = document.getElementById('sel_day').value;
    const isWkd = MAN_WEEKDAYS.has(day);
    const tn    = _facInfo ? _facInfo.typename : null;
    if (tn === 'Designee' && isWkd && day) {
        const hasNS = _facInfo && _facInfo.night_service > 0;
        if (hasNS) return _hhmm_to_slot_idx(_facInfo.parttime_end, DES_NIGHT_END_IDX);
        // Designee time is split per segment (server: faculty_load.designee_segments):
        // up to 4:30 PM is Regular, 4:30-6:00 PM is the designee PT/TS window — so a class
        // may run until 6:00 PM (e.g. 2:00-5:00 PM); only 6:00-9:00 PM needs night service.
        return Math.max(_hhmm_to_slot_idx(_facInfo.regular_end, REG_END_IDX), DES_NIGHT_END_IDX);
    }
    if (tn === 'Regular' && isWkd && day) {
        return _hhmm_to_slot_idx(_facInfo.regular_end, REG_END_IDX);
    }
    // HC3: Part-Time faculty on weekdays are restricted to their allowed end time
    if (tn === 'Part-Time' && isWkd && day) {
        return _hhmm_to_slot_idx(_facInfo.parttime_end, 27); // default 21:00 = index 27
    }
    return timeSlots.length - 1;
}

function _populateEndTimes(maxEndIdx) {
    const startSel = document.getElementById('sel_start_time');
    const endSel   = document.getElementById('sel_end_time');
    const prevEnd  = endSel.value;
    const startIdx = timeSlots.indexOf(startSel.value);
    let maxIdx     = (maxEndIdx !== undefined) ? maxEndIdx : _getMaxEndIdx();

    if (_subjInfo && startIdx >= 0) {
        if (_splitMode === true) {
            // Split mode: cap each session by remaining hours
            const remaining = getRemainingHours();
            if (remaining !== null && remaining > 0) {
                const remMax = startIdx + Math.round(remaining / 0.5);
                if (remMax < maxIdx) maxIdx = remMax;
            }
        } else {
            // Single session: cap to exactly total_hours
            const unitMax = startIdx + Math.round(_subjInfo.total_hours / 0.5);
            if (unitMax < maxIdx) maxIdx = unitMax;
        }
    }

    endSel.innerHTML = '<option value="">— Select End Time —</option>';
    const from = startIdx >= 0 ? startIdx + 1 : 0;
    for (let i = from; i <= maxIdx; i++) {
        const opt = document.createElement('option');
        opt.value = timeSlots[i];
        opt.textContent = timeSlots[i];
        endSel.appendChild(opt);
    }
    if (prevEnd && endSel.querySelector(`option[value="${prevEnd}"]`)) {
        endSel.value = prevEnd;
    }
    updateSummary();
}

async function updateTimeDropdowns() {
    const startSel = document.getElementById('sel_start_time');
    const note     = document.getElementById('time_block_note');
    note.className = 'constraint-note';
    note.textContent = '';

    const day    = document.getElementById('sel_day').value;
    const isWkd  = MAN_WEEKDAYS.has(day);
    const tn     = _facInfo ? _facInfo.typename : null;
    const hasNS  = _facInfo && _facInfo.night_service > 0;

    // HC3: Part-Time time window — enforced in Official mode, relaxed (warning only) in Local mode
    const isPT        = _sm() !== 'local' && tn === 'Part-Time' && isWkd && day;
    const minStartIdx = isPT ? _hhmm_to_slot_idx(_facInfo.parttime_start, 19) : 0;
    const maxEndIdx   = _sm() === 'local' ? timeSlots.length - 1 : _getMaxEndIdx();
    const maxStartIdx = maxEndIdx - 1;

    const prevStart = startSel.value;
    startSel.innerHTML = '<option value="">— Select Start Time —</option>';
    for (let i = minStartIdx; i <= maxStartIdx; i++) {
        const opt = document.createElement('option');
        opt.value = timeSlots[i];
        opt.textContent = timeSlots[i];
        startSel.appendChild(opt);
    }
    if (prevStart && startSel.querySelector(`option[value="${prevStart}"]`)) {
        startSel.value = prevStart;
    }

    _populateEndTimes(maxEndIdx);

    if (isPT) {
        note.className = 'constraint-note warn';
        note.textContent = `⚠ Part-time faculty: weekday slots restricted to ${timeSlots[minStartIdx]}–${timeSlots[maxEndIdx]}.`;
    }
    if (!day) {
        note.className = 'constraint-note info';
        note.textContent = 'ℹ Select a day to filter available times.';
    }
}

function onStartTimeChange() { _populateEndTimes(); updateSummary(); }
function onEndTimeChange() { updateSummary(); }

function updateTimeBlockFromTimes(start, end) {
    const startSel = document.getElementById('sel_start_time');
    const endSel   = document.getElementById('sel_end_time');
    if (startSel.querySelector(`option[value="${start}"]`)) startSel.value = start;
    _populateEndTimes();
    if (endSel.querySelector(`option[value="${end}"]`)) endSel.value = end;
    updateSummary();
}

async function fetchExistingDays() {
    const subj = document.getElementById('sel_subj').value;
    const ay   = document.getElementById('sel_ay').value;
    const sem  = document.getElementById('sel_sem').value;
    const prog = document.getElementById('sel_prog').value;
    const yl   = document.getElementById('sel_year').value;
    _existingDays = [];
    if (!subj || !ay || !sem) return;
    try {
        const url = `/api/manual/existing_days?subject_code=${encodeURIComponent(subj)}&ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&program=${encodeURIComponent(prog||'')}&year_level=${encodeURIComponent(yl||'')}`;
        const d = await fetch(url).then(r => r.json());
        _existingDays = d.success ? d.days : [];
    } catch(e) { _existingDays = []; }
}

async function onFacultySelect(empNum) {
    // Snapshot which subject was active when this call started. If the user switches to a
    // different subject while the faculty_info fetch below is still in flight, _subjClickToken
    // (bumped by every _onSubjectClick call) will have moved on by the time we resolve — bail
    // out instead of stamping the NEW subject's specialization warning with the OLD subject's
    // faculty data (that race is what caused a stale "may not be the ideal fit" note to show
    // up against a freshly-selected/TBA subject that was never actually checked against it).
    const _mySubjToken = typeof _subjClickToken !== 'undefined' ? _subjClickToken : 0;
    // Only a faculty the user just PICKED asks "Specialization Mismatch — proceed?". A faculty
    // loaded from saved/generated data (opening a subject, a Generate hand-off, a restored
    // assignment) is already assigned: it only gets the inline note. Asking on every load
    // made the same prompt come back after each OK until the tab was reloaded.
    const _userPick = !!empNum && window._facPickedByUser === String(empNum);
    window._facPickedByUser = null;
    _facInfo = null;
    if (empNum) {
        try {
            const _subjectCode = (document.getElementById('sel_subj')?.value || '').trim();
            const d = await fetch(`/api/manual/faculty_info?emp_num=${encodeURIComponent(empNum)}&subject_code=${encodeURIComponent(_subjectCode)}`).then(r => r.json());
            if (typeof _subjClickToken !== 'undefined' && _subjClickToken !== _mySubjToken) return;
            if (d.success) _facInfo = { ...d, _empNum: String(empNum) };   // whose info this is
        } catch(e) { _facInfo = null; }

        // When spec toggle is ON and this is a new assignment (not editing an imported session),
        // show a confirm prompt on mismatch — user can still proceed, it's not a block.
        if (SPEC_CONSTRAINT_ENABLED && _userPick && _facInfo && _subjInfo && !window.currentEditSession
                && !window._specPromptOpen) {
            const spec     = (_facInfo.specializationname || '').trim();
            const subjCode = (document.getElementById('sel_subj')?.value || '').trim();
            const compat   = _getSpecCompatibility(spec, subjCode);
            if (compat.level === 'mismatch') {
                // /api/manual/faculty_info has no name field — use the picked faculty's name.
                const facName = (_facInfo.fullname
                    || document.getElementById('fac_display_name')?.value
                    || (typeof allFaculty !== 'undefined'
                        ? (allFaculty.find(f => String(f.id) === String(empNum)) || {}).name : '')
                    || 'This faculty').trim();
                const group   = _SUBJ_SPEC_GROUPS.find(g => g.prefixes.some(pfx => subjCode.toUpperCase().startsWith(pfx)));
                const primary = group ? group.primary : 'the required field';
                window._specPromptOpen = true;   // never stack a second copy of this prompt
                let proceed;
                try {
                    proceed = await showConfirmModal(
                        `${facName}'s specialization (${spec || 'none on file'}) may not match ${subjCode}, ` +
                        `which expects ${primary} specialization.\n\nDo you still want to proceed with this assignment?`,
                        'Specialization Mismatch'
                    );
                } finally {
                    window._specPromptOpen = false;
                }
                if (!proceed) {
                    _facInfo = null;
                    document.getElementById('sel_faculty').value            = '';
                    document.getElementById('fac_display_name').value       = '';
                    document.getElementById('fac_trigger_text').textContent = '-Select Faculty-';
                    if (typeof _clearFacultyLock === 'function') _clearFacultyLock();
                    if (typeof _updateFacultyUnitDisplay === 'function') _updateFacultyUnitDisplay(null);
                    _checkFacultySpecWarning();
                    await updateTimeDropdowns();
                    return;
                }
                // User confirmed proceed — skip the redundant note, go straight to time dropdowns
                await updateTimeDropdowns();
                return;
            }
        }
    }
    _checkFacultySpecWarning();
    await updateTimeDropdowns();
    // HC16 group model: re-check this section's merged-class faculty state.
    if (typeof _mgScheduleRefresh === 'function') _mgScheduleRefresh();
}

// " (BSIT 1)" / " (BSCE – CE 3-1)": which program/section an existing class belongs
// to, for conflict messages. The program is not repeated when the section name already
// starts with it. '' when neither is known.
function _classWhere(prog, sect) {
    prog = String(prog || '').trim();
    sect = String(sect || '').trim();
    if (!prog && !sect) return '';
    const norm  = x => x.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const label = (prog && sect && norm(sect).startsWith(norm(prog))) ? sect
                : [prog, sect].filter(Boolean).join(' – ');
    return ` (${label})`;
}

// "COMP 002 – Computer Programming 1" (or whichever part is known).
function _classLabel(code, name) {
    code = String(code || '').trim();
    name = String(name || '').trim();
    if (name && code && name.toUpperCase().startsWith(code.toUpperCase())) return name;
    return [code, name].filter(Boolean).join(' – ');
}

function _checkFacultySpecWarning() {
    const container = document.getElementById('fac-spec-warning');
    if (!container) return;
    container.innerHTML = '';
    if (!SPEC_CONSTRAINT_ENABLED || !_facInfo || !_subjInfo) return;
    // Only about the faculty actually selected right now — never leftover info from a
    // previous subject/faculty while the picker is empty ("Select Faculty") or TBA.
    const _selFac = (document.getElementById('sel_faculty')?.value || '').trim();
    if (!_selFac || _selFac === 'TBA') return;
    if (_facInfo._empNum && _facInfo._empNum !== _selFac) return;

    const spec     = (_facInfo.specializationname || '').trim();
    const subjCode = (document.getElementById('sel_subj')?.value || '').trim();
    if (_facInfo.spec_match !== false) return;

    const facName    = (_facInfo.fullname || 'This faculty member').trim();
    const required   = _facInfo.required_specialization || 'a compatible specialization';
    const isImported = !!window.currentEditSession;
    const facValNow  = (document.getElementById('sel_faculty')?.value || '').trim();
    if (isImported && window._specWarnBaselineFacId && facValNow === window._specWarnBaselineFacId) return;

    // Collapsed to one line by default (the full advisory took most of the side panel);
    // click it to read the details. Advisory only — never blocks saving.
    container.innerHTML =
        `<details class="fac-spec-adv" style="background:#fdf3e7;border:1.5px solid #e67e22;border-radius:8px;` +
        `margin-top:8px;font-size:12px;color:#7d4000;">` +
        `<summary style="cursor:pointer;padding:6px 10px;font-weight:700;list-style-position:inside;">` +
        `&#8505; SC9 — Specialization Advisory</summary>` +
        `<div style="padding:0 10px 8px;line-height:1.4;">${facName} (${spec || 'none on file'}) ` +
        `may not match ${subjCode}. Expected: ${required}. This is a soft preference and does not block saving.</div>` +
        `</details>`;
}

async function onDayChange() {
    const day  = document.getElementById('sel_day').value;
    const note = document.getElementById('day_constraint_note');
    note.className = 'constraint-note';
    note.textContent = '';

    const _restrictedDays = (_subjInfo && Array.isArray(_subjInfo.restricted_days)) ? _subjInfo.restricted_days : [];
    if (_restrictedDays.includes(day) && _subjInfo && !_subjInfo.is_restricted_ok) {
        note.className = 'constraint-note error';
        note.textContent = `⛔ ${day} is only allowed for OU and NSTP subjects.`;
    }

    await updateTimeDropdowns();
}

function showExistingSchedModal(sessions) {
    _pendingExistingSessions = sessions;
    const subj = document.getElementById('sel_subj');
    const subjText = subj.options[subj.selectedIndex]?.text || subj.value;

    const sessHours   = sessions.reduce((sum, s) => sum + (s.endtimeid - s.starttimeid) * 0.5, 0);
    const totalHours  = _subjInfo ? _subjInfo.total_hours : 0;
    const remainHours = totalHours > 0 ? Math.max(0, totalHours - sessHours) : 0;

    const addBtn = document.getElementById('btnAddNewSession');
    if (addBtn) {
        if (_splitMode === true && remainHours > 0.1) {
            addBtn.style.display = 'inline-block';
            addBtn.textContent = `+ Add Another Session (${remainHours}h remaining)`;
            document.getElementById('existingSchedDesc').textContent =
                `"${subjText}" has ${sessHours}h of ${totalHours}h scheduled. Edit an existing session or add another to complete.`;
        } else {
            addBtn.style.display = 'none';
            document.getElementById('existingSchedDesc').textContent =
                `"${subjText}" already has ${sessions.length} scheduled session${sessions.length > 1 ? 's' : ''} for the selected term. Select a session below to edit it.`;
        }
    } else {
        document.getElementById('existingSchedDesc').textContent =
            `"${subjText}" already has ${sessions.length} scheduled session${sessions.length > 1 ? 's' : ''} for the selected term. Select a session below to edit it.`;
    }

    const tbody = document.getElementById('existingSchedList');
    tbody.innerHTML = '';
    sessions.forEach((s, i) => {
        const statusCls = (s.status || '').toLowerCase() === 'published'
            ? 'badge-status-pub' : 'badge-status-draft';
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${s.daydesc || '—'}</strong></td>
            <td>${s.start_fmt || ''} – ${s.end_fmt || ''}</td>
            <td>${s.roomname || 'TBA'}</td>
            <td>${s.instructor || '—'}</td>
            <td><span class="${statusCls}">${s.status || ''}</span></td>
            <td><button class="btn-edit-sess" onclick="editExistingSession(${i})">Edit</button></td>`;
        tbody.appendChild(tr);
    });
    document.getElementById('existingSchedModal').classList.add('active');
}

function closeExistingSchedModal() {
    document.getElementById('existingSchedModal').classList.remove('active');
    if (_hasExistingSchedule) {
        document.getElementById('sel_subj').value = '';
        _hasExistingSchedule = false;
        initDSSMenus();
    }
}

function addAnotherSession() {
    document.getElementById('existingSchedModal').classList.remove('active');
    _hasExistingSchedule = false;
    updateHoursProgressNote();
}

async function editExistingSession(idx) {
    closeExistingSchedModal();
    _skipExistingCheck = true;
    _hasExistingSchedule = false;
    const sess = _pendingExistingSessions[idx];
    await window.handlePillClick(encodeURIComponent(JSON.stringify(sess)));
}

window.isLeavingIntentionally = false;

function hasUnsavedChanges() {
    // Only count confirmed new/modified entries — exclude fromExisting (already in DB),
    // isPreview (tentative UI state), and fromGenerator (unsaved transfer from the generator,
    // shown as a visual reference but not yet edited by the user).
    return pendingManualSchedule.some(s => !s.fromExisting && !s.isPreview && !s.fromGenerator)
        || _boardHasUnsavedRows()
        || window._removedPublishedOccurrences.size > 0
        || !!window._pendingFacultyAssignment;
}

// A board row the user changed but has not saved. Editing an existing slice mutates its
// fromExisting mirror in place, so only the row's dirty mark reveals the edit. Blank rows
// (e.g. the placeholder added after a save) start dirty but hold nothing, so they never
// count — the same rule _onSubjectClick's switch prompt uses.
function _boardHasUnsavedRows() {
    if (typeof _dirtySliceIds === 'undefined') return false;
    return Array.from(document.querySelectorAll('.ts-row')).some(row => {
        const id = parseInt(String(row.id || '').replace('ts-row-', ''), 10);
        const dirty = _dirtySliceIds.has(id) || (row.dataset && row.dataset.dirty === 'true');
        if (!dirty) return false;
        return !!(row.querySelector('.ts-day-sel')?.value || row.querySelector('.ts-start-hidden')?.value);
    });
}

// Browser fallback only (closing the tab, typing a URL, reload): its "Leave site?" dialog
// is drawn by the browser and cannot be styled. Every in-app navigation goes through
// _guardedNavigate below instead, which shows the app's own Unsaved Changes popup.
// Lets the Logout modal warn about unsaved changes itself (see base.acad.js).
window.pageHasUnsavedWork = () => !window.isLeavingIntentionally && hasUnsavedChanges();
window.addEventListener('beforeunload', function (e) {
    if (window.isLeavingIntentionally) return;
    if (hasUnsavedChanges()) {
        e.preventDefault();
        e.returnValue = '';
    }
});

// The toolbar's Refresh: same styled confirmation instead of the browser's "Reload site?".
async function _guardedReload() {
    if (!window.isLeavingIntentionally && hasUnsavedChanges()) {
        const ok = await showConfirmModal(
            'You have unsaved changes on this page.\nRefresh and discard them?', 'Unsaved Changes');
        if (!ok) return;
    }
    window.isLeavingIntentionally = true;   // skip the browser's own dialog
    window.location.reload();
}

// In-app navigation with the styled Unsaved Changes confirmation.
async function _guardedNavigate(url) {
    if (window.isLeavingIntentionally || !hasUnsavedChanges()) {
        window.location.href = url;
        return;
    }
    const ok = await showConfirmModal(
        'You have unsaved changes on this page.\nLeave and discard them?', 'Unsaved Changes');
    if (!ok) return;
    window.isLeavingIntentionally = true;   // skip the browser's own dialog
    window.location.href = url;
}

// Ordinary links (sidebar, header) → styled guard. Skips in-page links ("#", JS-only),
// new-tab / download links and modifier-clicks, which don't leave this page.
document.addEventListener('click', function (e) {
    if (window.isLeavingIntentionally || e.defaultPrevented) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest && e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (!href || href.startsWith('#') || /^javascript:/i.test(href) || link.hasAttribute('download')) return;
    if (link.target && link.target !== '_self') return;
    if (!hasUnsavedChanges()) return;
    e.preventDefault();
    e.stopPropagation();
    _guardedNavigate(link.href);
}, true);


function formAyFilter()  { return document.getElementById('sel_ay').value  || ''; }
function formSemFilter() { return document.getElementById('sel_sem').value || ''; }

// Every searchable dropdown opens with an empty search box and every option shown —
// text typed earlier (and the filter it applied) used to stay in the box. Clearing
// fires the box's own 'input' handler, which un-hides the options.
function _resetDSSSearch(menu) {
    const si = menu && menu.querySelector('.dss-search-input');
    if (!si) return null;
    if (si.value) {
        si.value = '';
        si.dispatchEvent(new Event('input'));
    }
    return si;
}

function toggleDSSMenu(type, event) {
    event.stopPropagation();
    // HC16 group model: a designated Merge Group faculty is read-only here.
    if (type === 'fac' && typeof _mgFacultyLocked === 'function' && _mgFacultyLocked()) { _mgFacultyGuard(); return; }
    const menu = document.getElementById(`${type}_menu`);
    const opening = menu.style.display !== 'block';
    ['fac', 'room'].forEach(t => document.getElementById(`${t}_menu`).style.display = 'none');
    if (opening) {
        menu.style.display = 'block';
        const searchInput = _resetDSSSearch(menu);
        if (searchInput) setTimeout(() => searchInput.focus(), 40);
    }
}

async function selectDSSOption(type, value, displayText) {
    const hiddenId = type === 'fac' ? 'sel_faculty' : 'sel_room';
    const nameId   = type === 'fac' ? 'fac_display_name' : 'room_display_name';

    document.getElementById(hiddenId).value   = value;
    document.getElementById(nameId).value     = displayText;
    document.getElementById(`${type}_trigger_text`).textContent = displayText;
    document.getElementById(`${type}_menu`).style.display = 'none';
    _resetDSSSearch(document.getElementById(`${type}_menu`));

    if (type === 'room') selectRoom(value, displayText);
    if (type === 'fac') {
        // The user picked this faculty from the dropdown — the only case that asks to
        // confirm a specialization mismatch (see onFacultySelect).
        window._facPickedByUser = String(value);
        await onFacultySelect(value);
    }
    updateSummary();
    if (typeof _updateWorkflowBar === 'function') _updateWorkflowBar();
}

// Resolve a session's instructor display name, falling back to a client-side allFaculty
// lookup by employee number when the backend's pre-joined instructor string comes back
// blank (e.g. a faculty record with incomplete name fields breaks the SQL concatenation
// even though the employeenumber assignment itself is valid) — otherwise a genuinely
// assigned faculty shows up as "TBA" on the pill despite being correctly locked/shown
// elsewhere (e.g. the Edit Schedule panel, which resolves faculty by ID separately).
function _resolveInstructorName(sess) {
    if (sess.instructor && sess.instructor.trim()) return sess.instructor;
    const empNum = sess.employee_number || sess.faculty_id || sess.employeenumber || '';
    if (empNum && typeof allFaculty !== 'undefined') {
        const fac = allFaculty.find(f => String(f.id) === String(empNum));
        if (fac && fac.name) return fac.name;
    }
    return '';
}

/* Faculty helper utilities */
function _facInitials(name) {
    return (name.split(',')[0] || '').trim().substring(0, 2).toUpperCase() || '??';
}
function _facTypeCls(typename) {
    const t = (typename || '').toLowerCase();
    if (t.includes('part')) return 'fac-pill-pt';
    if (t.includes('design')) return 'fac-pill-des';
    return 'fac-pill-reg';
}
function _facTypeLabel(typename) {
    const t = (typename || '').toLowerCase();
    if (t.includes('part')) return 'Part-Time';
    if (t.includes('design')) return 'Designee';
    return 'Regular';
}

function buildDSSMenu(type, sections) {
    const menu = document.getElementById(`${type}_menu`);
    menu.innerHTML = '';

    // Search box
    const searchBox = document.createElement('div');
    searchBox.className = 'dss-search-box';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'dss-search-input';
    searchInput.placeholder = 'Ex., Dela Cruz, Juan';
    searchInput.autocomplete = 'off';
    searchInput.addEventListener('input', function() {
        const q = this.value.toLowerCase();
        menu.querySelectorAll('.dss-option').forEach(opt => {
            const nameEl = opt.querySelector('.fac-opt-name');
            const text   = nameEl ? nameEl.textContent : opt.textContent;
            opt.style.display = text.toLowerCase().includes(q) ? '' : 'none';
        });
    });
    searchBox.appendChild(searchInput);
    menu.appendChild(searchBox);

    sections.forEach(sec => {
        if (!sec.items.length) return;
        const hdr = document.createElement('div');
        hdr.className = `dss-section-header ${sec.cls}`;
        hdr.textContent = sec.label;
        menu.appendChild(hdr);
        const isRec = sec.cls === 'recommended';
        const isOpt = sec.cls === 'optional';
        sec.items.forEach(item => {
            const div = document.createElement('div');
            div.className = 'dss-option' + (isRec ? ' recommended-item' : isOpt ? ' optional-item' : '');
            if (type === 'fac') {
                const initials  = _facInitials(item.text);
                const typCls    = _facTypeCls(item.typename);
                const typLabel  = _facTypeLabel(item.typename);
                // Uploaded profile photo when the faculty has one, else the initials.
                const _row      = allFaculty.find(f => String(f.id) === String(item.value));
                const photo     = _row && _row.photo;
                const avatarInner = photo
                    ? `<img src="${String(photo).replace(/"/g, '&quot;')}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;display:block;" onerror="this.parentNode.textContent='${initials.replace(/'/g, '')}'">`
                    : initials;
                div.innerHTML = `
                    <div class="fac-opt-inner">
                        <div class="fac-opt-avatar${isRec ? ' rec' : ''}"${photo ? ' style="padding:0;overflow:hidden;"' : ''}>${avatarInner}</div>
                        <div class="fac-opt-info">
                            <span class="fac-opt-name">${item.text}</span>
                            <div class="fac-opt-sub">
                                <span class="fac-type-pill ${typCls}">${typLabel}</span>
                            </div>
                        </div>
                    </div>`;
            } else {
                if (item.type) {
                    const isLab = item.type === 'Laboratory';
                    div.className += ' room-dss-opt';
                    div.innerHTML = `<span class="room-opt-name">${item.text}</span>`
                        + `<span class="room-type-tag ${isLab ? 'lab' : 'lec'}">${isLab ? 'LAB' : 'LEC'}</span>`;
                } else {
                    div.textContent = item.text;
                }
            }
            div.onclick = () => selectDSSOption(type, item.value, item.text);
            menu.appendChild(div);
        });
    });
}

function initDSSMenus() {
    buildDSSMenu('fac', [{
        cls: 'others', label: 'ALL FACULTY',
        items: allFaculty.map(f => ({ value: f.id, text: f.name, typename: f.typename }))
    }]);
    buildDSSMenu('room', [{
        cls: 'others', label: 'ALL ROOMS',
        items: allRooms.map(r => ({ value: String(r.id), text: r.name }))
    }]);
}

/* ─────────────────────────────────────────────
   BY SUBJECT / BY PROGRAM MODE
───────────────────────────────────────────── */

function switchMode(mode) {
    if (currentMode === mode) return;
    currentMode = mode;
    const isByProg = mode === 'program';

    // Legacy mode-toggle buttons (still update their CSS for Room View's internal toggle)
    const msBtnS = document.getElementById('btn-mode-subject');
    const msBtnP = document.getElementById('btn-mode-program');
    if (msBtnS) msBtnS.classList.toggle('active', !isByProg);
    if (msBtnP) msBtnP.classList.toggle('active', isByProg);

    // In Room View, show/hide legacy sidebar label
    const sidebar  = document.querySelector('.rooms-sidebar');
    const progLbl  = document.getElementById('prog-view-label');
    if (sidebar)  sidebar.style.display  = isByProg ? 'none' : '';
    if (progLbl)  progLbl.style.display  = isByProg ? 'flex'  : 'none';

    if (isByProg) {
        renderProgramTimetable();
    } else {
        const roomId = _viewedRoomId();
        renderGrid(roomId, formAyFilter(), formSemFilter());
    }
}

/* Convert "07:30:00" / "07:30" / "07:30 AM" / "7:30 PM" to 1-based timeSlot index.
   Grid origin: 07:30 AM = slot 1. Steps: 30-minute intervals. */
function timeStrToSlotIdx(timeStr) {
    if (!timeStr) return 0;
    const s   = String(timeStr).trim();
    const low = s.toLowerCase();

    // Split on ':' — take only first two parts for h/m (ignore seconds)
    const colonParts = s.split(':');
    if (colonParts.length < 2) return 0;

    let h = parseInt(colonParts[0], 10);
    // minutes: strip any trailing am/pm/space before parsing
    let m = parseInt(colonParts[1].replace(/[^0-9]/g, ''), 10);
    if (isNaN(h) || isNaN(m)) return 0;

    const hasPm = low.includes('pm');
    const hasAm = low.includes('am');

    if (hasPm && h !== 12) h += 12;      // 1:00 PM → 13, 11:30 PM → 23
    if (hasAm && h === 12) h = 0;        // 12:00 AM → 0 (midnight)
    // 12:00 PM → stays 12 (noon) — correct already

    const totalMins = h * 60 + m;
    const idx = Math.round((totalMins - 450) / 30) + 1; // 7:30 AM = 450 min = slot 1
    if (idx < 1 || idx > timeSlots.length + 1) return 0;
    return idx;
}

async function renderProgramTimetable() {
    if (currentMode !== 'program') return;
    const fetchToken = ++_progFetchToken;

    const prog = document.getElementById('sel_prog').value;
    const yl   = document.getElementById('sel_year').value;
    const sem  = document.getElementById('sel_sem').value;
    const ay   = document.getElementById('sel_ay').value;

    const wrapper = document.getElementById('gridWrapper');
    wrapper.querySelectorAll('.schedule-pill').forEach(p => p.remove());

    // Update the standalone Program View header label (shown when in PROGRAM VIEW tab)
    const pvLabelEl = document.getElementById('pvTimetableLabel');
    // Legacy in-grid label (for Room View program mode, if still used)
    const labelEl   = document.getElementById('prog-view-label-text');

    if (!prog || !yl || !sem || !ay) {
        const noSelMsg = '— Select Program, Year Level &amp; Semester —';
        if (pvLabelEl) pvLabelEl.innerHTML = noSelMsg;
        if (labelEl)   labelEl.textContent  = 'SELECT PROGRAM, YEAR LEVEL, AND SEMESTER TO VIEW';
        return;
    }
    const _pvSectId = document.getElementById('sel_section')?.value || '';
    if (!_pvSectId) {
        const noSectMsg = '— Select a Section to view its schedule —';
        if (pvLabelEl) pvLabelEl.innerHTML = noSectMsg;
        wrapper.querySelectorAll('.schedule-pill').forEach(p => p.remove());
        return;
    }

    const semLabels = { A: '1ST SEMESTER', B: '2ND SEMESTER', C: 'SUMMER' };
    const yrLabels  = { '1':'1ST YEAR','2':'2ND YEAR','3':'3RD YEAR','4':'4TH YEAR','5':'5TH YEAR' };
    const progName  = document.getElementById('prog_trigger_text').innerText || prog;
    const _sectNameHdr = document.getElementById('bc-sect-text')?.textContent?.trim() || '';
    const _hasSect     = !!_sectNameHdr && _sectNameHdr !== '-Select Section-';
    const _ayDisp      = _fmtAyLabel(ay);
    // No repeats: a section named after its program (e.g. "DCVET-2") already says the
    // program and year, so the header is just "DCVET-2 | A.Y 2026-2027 | 1ST SEMESTER".
    const _norm        = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const _sectHasProg = _hasSect && _norm(_sectNameHdr).startsWith(_norm(prog));
    const _who = _sectHasProg
        ? _escHdr(_sectNameHdr.toUpperCase())
        : `${_escHdr(progName.toUpperCase())} &mdash; ${yrLabels[yl] || yl}` +
          (_hasSect ? ` &nbsp;|&nbsp; ${_escHdr(_sectNameHdr.toUpperCase())}` : '');
    const headerTxt = `${_who} &nbsp;|&nbsp; A.Y ${_ayDisp} &nbsp;|&nbsp; ${semLabels[sem] || sem}`;
    if (pvLabelEl) pvLabelEl.innerHTML  = headerTxt;
    if (labelEl)   labelEl.textContent  = `${progName.toUpperCase()}  —  ${yrLabels[yl] || yl}  |  A.Y ${_ayDisp}  |  ${semLabels[sem] || sem}`;

    try {
        const url = `/api/get_offerings_schedule?program=${encodeURIComponent(prog)}&year_level=${yl}&semester=${sem}&ay=${encodeURIComponent(ay)}&status=active&section_id=${encodeURIComponent(_pvSectId)}&scheduler_mode=${typeof SCHED_MODE !== 'undefined' ? SCHED_MODE : 'official'}&include_bridging=1&_t=${Date.now()}`;
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) return;
        const raw = await resp.json();

        // Program View visualizes what is saved in the DB (Published + active Draft)
        // PLUS any generator-transferred entries from pendingManualSchedule (fromGenerator=true).
        // Generator entries always take full priority: old DB sessions for the same subject
        // are hidden so the timetable shows only the new generated schedule (not a mix).
        // Must also match the currently selected section — these entries are tagged with the
        // section they were generated for, and without this check a generator transfer still
        // sitting in memory would render under every section's Program View, not just its own.
        const _genEntries = (pendingManualSchedule || []).filter(e =>
            e.fromGenerator && (!e.section_id || String(e.section_id) === String(_pvSectId))
        );
        const _genSubjectCodes = new Set(_genEntries.map(e => e.subject_code));

        const sessByKey = new Map();
        (raw || []).forEach(s => {
            // The Bridging section's class times (read-only, kept free for this Regular
            // section's bridging students) — never this section's own rows, so none of the
            // own-row hiding/merging below applies to them.
            if (s.bridging_reserved) {
                sessByKey.set(`BR|${s.bridging_section}|${s.subjectcode}|${s.daydesc}|${timeStrToSlotIdx(s.start_time)}`, s);
                return;
            }
            // The reverse, in a Bridging section: its Regular sections' classes (read-only).
            if (s.regular_reference) {
                sessByKey.set(`RG|${s.regular_section}|${s.subjectcode}|${s.daydesc}|${timeStrToSlotIdx(s.start_time)}`, s);
                return;
            }
            // Generator schedule replaces the old DB schedule for any subject it covers.
            if (_genSubjectCodes.has(s.subjectcode)) return;
            // Same hiddenDbSchedules check renderGrid (Room View) applies — a raw row whose
            // pendingManualSchedule mirror is being actively edited (fromExisting=true) stays
            // hidden here too, so its moved/edited local copy (added below) doesn't render
            // twice — once at its old DB position and once at its new one.
            if (_isDbRowHidden(s)) return;   // occurrence-level (s:<sessionid>) or version fallback
            const _sIdx = timeStrToSlotIdx(s.start_time);
            if (hiddenDbSchedules.has(`${s.subjectcode}_${s.daydesc}_${_sIdx}`)) return;
            // Slot index, not raw text: the API returns "16:30" while local entries hold
            // "04:30 PM", so a text key never matched and the same session drew twice.
            const key = `${s.subjectcode}|${s.daydesc}|${_sIdx}`;
            const existing = sessByKey.get(key);
            // Prefer Published over Draft for the same slot; otherwise keep first seen
            if (!existing || s.status === 'Published') sessByKey.set(key, s);
        });

        // Add generator entries — always overwrite, never skip (they already won above)
        for (const _ge of _genEntries) {
            const _key = `${_ge.subject_code}|${_ge.day}|${timeStrToSlotIdx(_ge.start_time)}`;
            sessByKey.set(_key, {
                subjectcode:  _ge.subject_code,
                subjectname:  _ge.subject_name || _ge.subject_code,
                instructor:   _ge.faculty_name || 'TBA',
                roomname:     _ge.room         || 'TBA',
                daydesc:      _ge.day,
                start_time:   _ge.start_time,
                end_time:     _ge.end_time,
                starttimeid:  _ge.starttimeid  || 0,
                endtimeid:    _ge.endtimeid    || 0,
                status:       'GeneratorTransfer',
                temp_id:      _ge.temp_id,
                room_id:      _ge.room_id,
                faculty_id:   _ge.faculty_id,
            });
        }

        // Also surface every OTHER local, not-yet-saved pendingManualSchedule entry for this
        // program/year/section (new slices being added, or an existing slice whose day/time/
        // room/faculty was just edited) — Room View's renderGrid already does this per-room via
        // its own pendingManualSchedule merge, which is why edits show up live there but not
        // here. Without this, a change only appears in Program View after Save + a full refetch.
        const _localEntries = (pendingManualSchedule || []).filter(e =>
            !e.fromGenerator &&
            e.ay === ay && e.sem === sem &&
            (e.course || '') === prog &&
            String(e.year_level || '') === String(yl) &&
            (!e.section_id || String(e.section_id) === String(_pvSectId)) &&
            e.day && e.start_time && e.end_time
        );
        for (const _le of _localEntries) {
            const _key = `${_le.subject_code}|${_le.day}|${timeStrToSlotIdx(_le.start_time)}`;
            sessByKey.set(_key, {
                subjectcode:  _le.subject_code,
                subjectname:  _le.subject_name || _le.subject_code,
                instructor:   _le.instructor   || 'TBA',
                employee_number: _le.faculty_id || '',
                roomname:     _le.room || 'TBA',
                room_id:      _le.room_id,
                daydesc:      _le.day,
                start_time:   _le.start_time,
                end_time:     _le.end_time,
                starttimeid:  getTimeSlotIndex(_le.start_time),
                endtimeid:    getTimeSlotIndex(_le.end_time),
                status:       _le.status || 'Draft',
                temp_id:      _le.temp_id,
                versionid:    _le.versionid || null,
                faculty_id:   _le.faculty_id,
                programcode:  _le.course || prog,
                year_level:   _le.year_level || yl,
                section_id:   _le.section_id || _pvSectId,
                isPreview:    _le.isPreview || false,
                isEdited:     _isPendingEdited(_le),
                localSource:  _isLocalSourcePending(_le),
            });
        }

        // Abort if the mode changed or a newer fetch started while this one was in-flight.
        if (currentMode !== 'program' || fetchToken !== _progFetchToken) return;
        _renderProgPills(Array.from(sessByKey.values()), prog, yl);
    } catch (e) { console.error('[renderProgramTimetable]', e); }
}

// ── Calendar / Table view (Room View + Program View) ─────────────────────────
// The table lists exactly the sessions the calendar draws (renderGrid / _renderProgPills
// hand them over via _setTableRows), so the two views can never disagree. A row's click
// and × reuse that session's calendar pill (same edit and two-step delete).
let _tableRows = { mode: '', rows: [] };
window._calView = (() => { try { return localStorage.getItem('manualEditorCalView') || 'calendar'; } catch (e) { return 'calendar'; } })();

function _setTableRows(mode, sessions) {
    _tableRows = { mode, rows: Array.from(sessions || []) };
    // After the caller has drawn this render's pills — rows act through them.
    if (window._calView === 'table') setTimeout(_renderSessionTable, 0);
}

// The room the Room View calendar is showing. The room dropdown above the calendar only
// *views* a room (it doesn't change the form's room), so redraws — the Calendar View
// button, saves, live refreshes — must reuse the room on screen, not #sel_room.
function _viewedRoomId() {
    return window._gridRoomId || document.getElementById('sel_room')?.value || '';
}

function _setCalView(view, opts = {}) {
    view = view === 'table' ? 'table' : 'calendar';
    window._calView = view;
    if (!opts.keep) { try { localStorage.setItem('manualEditorCalView', view); } catch (e) {} }
    document.getElementById('cvBtnCalendar')?.classList.toggle('active', view === 'calendar');
    document.getElementById('cvBtnTable')?.classList.toggle('active', view === 'table');
    const cal = document.getElementById('calendarViewContainer');
    const tbl = document.getElementById('tableViewContainer');
    if (cal) cal.classList.toggle('cv-collapsed', view === 'table');
    if (tbl) tbl.style.display = view === 'table' ? '' : 'none';
    if (view === 'table') _renderSessionTable();
    else if (!opts.keep) {
        // Back to the calendar: redraw so every pill is placed against the visible grid.
        if (currentMode === 'program') renderProgramTimetable();
        else renderGrid(_viewedRoomId(), formAyFilter(), formSemFilter());
    }
}

function _sessionPill(key) {
    return Array.from(document.querySelectorAll('#gridWrapper .schedule-pill'))
        .find(p => p.dataset.pillKey === key) || null;
}

function _renderSessionTable() {
    const body = document.getElementById('sessTableBody');
    if (!body) return;
    const esc = t => String(t == null || t === '' ? '—' : t)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const room = _tableRows.mode === 'room';
    const tbl = body.closest('table');
    if (tbl) { tbl.classList.toggle('mode-room', room); tbl.classList.toggle('mode-program', !room); }
    const startOf = s => s.starttimeid || timeStrToSlotIdx(s.start_time);
    const endOf   = s => s.endtimeid   || timeStrToSlotIdx(s.end_time);
    const rows = _tableRows.rows.filter(s => s.daydesc && startOf(s) && endOf(s) > startOf(s));
    const _curSect = (document.getElementById('bc-sect-text')?.textContent || '').trim();
    const sectionOf = s => {
        const sects = (s._mergedSections || []).map(m => m.sectionname || (m.programcode ? `${m.programcode}-${m.year_level}` : ''))
            .filter(Boolean);
        return sects.length ? sects.join(', ')
            : (s.sectionname || (!room ? _curSect : '') || (s.programcode ? `${s.programcode}-${s.year_level || ''}` : ''));
    };
    // Read-only blocks from the paired section (a Bridging section's class in a Regular
    // section, or a Regular section's class in a Bridging section) — tagged, listed last.
    const refTag = s => s.bridging_reserved ? `BRIDGING · ${s.bridging_section || ''}`
                      : s.regular_reference ? `REGULAR · ${s.regular_section || ''}` : '';

    // One group per subject (per subject + section in Room View, and per paired section
    // for the read-only blocks): the subject cell spans its slices, one row per slice —
    // like the SIS subject list, without repeating the code on every row.
    const groups = new Map();
    for (const s of rows) {
        const gk = [refTag(s), String(s.subjectcode || '').toUpperCase(), room ? sectionOf(s) : ''].join('|');
        if (!groups.has(gk)) groups.set(gk, { ref: refTag(s), code: s.subjectcode, name: s.subjectname, sect: sectionOf(s), slices: [] });
        groups.get(gk).slices.push(s);
    }
    const slot = s => DAYS.indexOf(s.daydesc) * 1000 + startOf(s);
    const ordered = [...groups.values()];
    ordered.forEach(g => g.slices.sort((a, b) => slot(a) - slot(b)));
    ordered.sort((a, b) => (!!a.ref - !!b.ref) || String(a.code).localeCompare(String(b.code))
                           || String(a.sect).localeCompare(String(b.sect)));

    const count = document.getElementById('cvCount');
    if (count) count.textContent = rows.length
        ? `${ordered.length} subject${ordered.length === 1 ? '' : 's'} · ${rows.length} session${rows.length === 1 ? '' : 's'}` : '';
    if (!rows.length) {
        body.innerHTML = `<tr class="st-empty"><td colspan="6">${room
            ? 'No sessions in this room yet — or select a room above.'
            : 'No sessions for this section yet — or select a section.'}</td></tr>`;
        return;
    }
    body.innerHTML = ordered.map(g => g.slices.map((s, i) => {
        const st = startOf(s), et = endOf(s);
        const key = `${s.bridging_reserved ? 'BR_' : s.regular_reference ? 'RG_' : ''}${s.subjectcode}_${s.daydesc}_${st}`;
        const instr = (typeof _resolveInstructorName === 'function' ? _resolveInstructorName(s) : s.instructor) || 'TBA';
        const canDel = !!(_sessionPill(key)?.querySelector('.pill-drop-btn'));
        const n = g.slices.length;
        const subjCell = i ? '' : `<td class="st-subj${n > 1 ? ' st-span' : ''}" rowspan="${n}" title="${esc(g.name)}"
                onclick="event.stopPropagation(); _openSessionFromTable(this.closest('tr').dataset.key)">
                <b>${esc(g.code)}</b><span>${esc(g.name)}</span>
                ${g.ref ? `<em class="st-ref">${esc(g.ref)}</em>` : ''}
                ${n > 1 ? `<small class="st-nslices">${n} slices</small>` : ''}</td>`;
        return `<tr data-key="${esc(key)}" class="${i ? 'st-cont' : 'st-first'}${g.ref ? ' st-is-ref' : ''}"
                onclick="_openSessionFromTable(this.dataset.key)">
            ${subjCell}
            <td class="st-when"><b>${esc(s.daydesc)}</b><span>${esc(timeSlots[st - 1] || s.start_time)} – ${esc(timeSlots[et - 1] || s.end_time)}</span></td>
            <td class="st-instr">${esc(instr)}</td>
            <td class="st-c-sect">${esc(sectionOf(s))}</td>
            <td class="st-c-room">${esc(s.roomname || s.room)}</td>
            <td class="st-c-del">${canDel ? `<button type="button" class="st-del" title="Delete this slice"
                    onclick="event.stopPropagation(); _deleteSessionFromTable(this.closest('tr').dataset.key)">
                    <i class="fas fa-times"></i></button>` : ''}</td>
        </tr>`;
    }).join('')).join('');
}

// Row click = clicking that session's calendar pill (opens it for editing).
function _openSessionFromTable(key) {
    const pill = _sessionPill(key);
    if (pill && typeof pill.onclick === 'function') pill.onclick({ target: pill });
}
// × = that pill's own × (the same two-step delete, Published slices included).
function _deleteSessionFromTable(key) {
    _sessionPill(key)?.querySelector('.pill-drop-btn')?.click();
}

// Render-token guard: each call to _renderProgPills increments this counter.
// A deferred RAF callback checks if its token still matches — if not, a newer
// call already ran and the stale RAF is cancelled. Prevents duplicate pills
// from stacked RAF calls when switching tabs rapidly.
let _progPillsToken = 0;

function _renderProgPills(sessions, prog, yl) {
    const token = ++_progPillsToken;
    _setTableRows('program', sessions);

    const wrapper = document.getElementById('gridWrapper');
    const table   = document.getElementById('mainTimetable');
    wrapper.querySelectorAll('.schedule-pill').forEach(p => p.remove());

    const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
    const firstCell = table.querySelector('tbody td:nth-child(2)');
    const timeCol   = table.querySelector('.time-col');
    const thead     = table.querySelector('thead');

    // Also wait for header/row height, not just column width — see the matching guard in
    // renderGrid for why a too-early read here clips pills under the header on first render.
    if (!firstCell || !thead || firstCell.offsetWidth === 0 || firstCell.offsetHeight === 0 || thead.offsetHeight === 0) {
        // Defer until the grid is laid out; abort if a newer render has been requested
        requestAnimationFrame(() => {
            if (token !== _progPillsToken) return;
            _renderProgPills(sessions, prog, yl);
        });
        return;
    }

    const colWidth  = firstCell.offsetWidth;
    const rowHeight = firstCell.offsetHeight;
    const leftOff   = timeCol.offsetWidth;
    const topOff    = thead.offsetHeight;

    const _activeKey = typeof _activeSlicePillKey === 'function' ? _activeSlicePillKey() : '';

    const dayGroups = {};
    sessions.forEach(s => { if (s.daydesc) (dayGroups[s.daydesc] = dayGroups[s.daydesc] || []).push(s); });

    Object.keys(dayGroups).forEach(dayName => {
        const dayIdx = days.indexOf(dayName);
        if (dayIdx < 0) return;
        const daySessions = dayGroups[dayName];

        daySessions.forEach((sess, idx) => {
            const startIdx = sess.starttimeid || timeStrToSlotIdx(sess.start_time);
            const endIdx   = sess.endtimeid   || timeStrToSlotIdx(sess.end_time);
            if (!startIdx || !endIdx || endIdx <= startIdx) return;

            let overlapCount = 0, overlapIndex = 0;
            daySessions.forEach((other, oIdx) => {
                const oS = other.starttimeid || timeStrToSlotIdx(other.start_time);
                const oE = other.endtimeid   || timeStrToSlotIdx(other.end_time);
                if (!oS || !oE || oE <= oS) return; // skip invalid siblings
                if (startIdx < oE && endIdx > oS) { overlapCount++; if (idx > oIdx) overlapIndex++; }
            });

            const pill = document.createElement('div');
            pill.className = 'schedule-pill';

            const w     = (colWidth - 6) / (overlapCount || 1);
            const pillH = Math.max((endIdx - startIdx) * rowHeight - 6, 20); // min 20px to remain visible

            // Bridging section's class: read-only block — no ×, no edit, never dragged.
            if (sess.bridging_reserved) {
                const brSect = sess.bridging_section || 'Bridging section';
                const timeTxt = (timeSlots[startIdx - 1] && timeSlots[endIdx - 1])
                    ? `${timeSlots[startIdx - 1]} – ${timeSlots[endIdx - 1]}` : '';
                const esc = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                pill.classList.add('pill-bridging');
                pill.style.width  = (w - 2) + 'px';
                pill.style.height = pillH + 'px';
                pill.style.left   = (leftOff + dayIdx * colWidth + overlapIndex * w + 3) + 'px';
                pill.style.top    = (topOff  + (startIdx - 1) * rowHeight + 3) + 'px';
                pill.dataset.dayIdx = dayIdx; pill.dataset.ovIdx = overlapIndex; pill.dataset.ovCnt = overlapCount || 1;
                pill.dataset.pillKey = `BR_${sess.subjectcode}_${sess.daydesc}_${startIdx}`;
                pill.title = `${sess.subjectcode} — ${sess.subjectname || ''}\nBridging: ${brSect}\n${timeTxt}\n` +
                    `${sess.roomname || 'TBA'}\n\nReserved for the bridging class — this section can't use this time.\n` +
                    `Edit it from section ${brSect}.`;
                pill.innerHTML = `<div class="pill-bridging-tag">BRIDGING</div>` +
                    `<div class="pill-subject">${esc(sess.subjectcode)}</div>` +
                    (pillH >= 70 ? `<div class="pill-bridging-sect">${esc(brSect)}</div>` : '');
                pill.onclick = () => {
                    const msg = `${sess.subjectcode} (${timeTxt}, ${sess.daydesc}) is the bridging class of ` +
                        `${brSect}. This time is kept free for this section's bridging students. ` +
                        `To change it, open section ${brSect}.`;
                    if (window.DSSLive && typeof window.DSSLive.toast === 'function') window.DSSLive.toast(msg);
                    else if (typeof showValidationModal === 'function') showValidationModal('Bridging Class', msg);
                };
                wrapper.appendChild(pill);
                return;
            }

            // In a Bridging section: a Regular section's class (its bridging students attend
            // it) — read-only reference block, same look as the BRIDGING block. Display only.
            if (sess.regular_reference) {
                const rgSect = sess.regular_section || 'Regular section';
                const timeTxt = (timeSlots[startIdx - 1] && timeSlots[endIdx - 1])
                    ? `${timeSlots[startIdx - 1]} – ${timeSlots[endIdx - 1]}` : '';
                const esc = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                pill.classList.add('pill-bridging', 'pill-regular-ref');
                pill.style.width  = (w - 2) + 'px';
                pill.style.height = pillH + 'px';
                pill.style.left   = (leftOff + dayIdx * colWidth + overlapIndex * w + 3) + 'px';
                pill.style.top    = (topOff  + (startIdx - 1) * rowHeight + 3) + 'px';
                pill.dataset.dayIdx = dayIdx; pill.dataset.ovIdx = overlapIndex; pill.dataset.ovCnt = overlapCount || 1;
                pill.dataset.pillKey = `RG_${sess.subjectcode}_${sess.daydesc}_${startIdx}`;
                pill.title = `${sess.subjectcode} — ${sess.subjectname || ''}\nRegular: ${rgSect}\n${timeTxt}\n` +
                    `${sess.instructor || 'TBA'} · ${sess.roomname || 'TBA'}\n\n` +
                    `Class of the regular section ${rgSect}, shown for reference.\nEdit it from section ${rgSect}.`;
                pill.innerHTML = `<div class="pill-bridging-tag">REGULAR</div>` +
                    `<div class="pill-subject">${esc(sess.subjectcode)}</div>` +
                    (pillH >= 70 ? `<div class="pill-bridging-sect">${esc(rgSect)}</div>` : '');
                pill.onclick = () => {
                    const msg = `${sess.subjectcode} (${timeTxt}, ${sess.daydesc}) is a class of the regular ` +
                        `section ${rgSect}, shown here for reference. To change it, open section ${rgSect}.`;
                    if (window.DSSLive && typeof window.DSSLive.toast === 'function') window.DSSLive.toast(msg);
                    else if (typeof showValidationModal === 'function') showValidationModal('Regular Class', msg);
                };
                wrapper.appendChild(pill);
                return;
            }

            const isDraft       = !sess.status || sess.status.toLowerCase() !== 'published';
            const isGenTransfer = sess.status === 'GeneratorTransfer';

            // Generator pills use the same subject color as published sessions; dashed border marks
            // them as unsaved. This keeps the timetable color-consistent with normal sessions.
            pill.style.backgroundColor = sess.isEdited                          ? EDITED_PILL_COLOR
                : (isDraft && sess.isPreview)                                     ? '#c8d6da'
                : (isDraft && !_IS_LOCAL_MODE && !isGenTransfer)                  ? '#8e9ca0'
                : getSubjectColor(sess.subjectcode, sess.localSource ?? _isLocalSourceRow(sess));
            if (_isLightColor(pill.style.backgroundColor)) pill.classList.add('pill-light-bg');
            if (isGenTransfer)    pill.style.border = '2px dashed #264653';
            else if (isDraft || sess.isEdited) pill.style.border = '2px dashed #2c3e50';
            if (sess.isEdited) pill.classList.add('pill-edited');

            // pill-merged class only when actually merged (multiple sections, data from server)
            const _pvMergedSects = sess._mergedSections || [];
            const _pvIsMerged = _pvMergedSects.length > 1;
            if (_pvIsMerged) pill.classList.add('pill-merged');

            if (!isGenTransfer && window.currentEditSession) {
                const editKey = `${window.currentEditSession.subjectcode}_${window.currentEditSession.daydesc}_${window.currentEditSession.starttimeid}`;
                const sessKey = `${sess.subjectcode}_${sess.daydesc}_${startIdx}`;
                if (editKey === sessKey) pill.classList.add('pill-editing');
            }

            pill.style.width  = (w - 2) + 'px';
            pill.style.height = pillH + 'px';
            pill.style.left   = (leftOff + dayIdx * colWidth + overlapIndex * w + 3) + 'px';
            pill.dataset.dayIdx = dayIdx; pill.dataset.ovIdx = overlapIndex; pill.dataset.ovCnt = overlapCount || 1;  // for _reflowPills
            pill.style.top    = (topOff  + (startIdx - 1) * rowHeight + 3) + 'px';
            pill.style.cursor = 'pointer';
            pill.dataset.pillKey = `${sess.subjectcode}_${sess.daydesc}_${startIdx}`;
            pill.dataset.tempId  = sess.temp_id || '';   // see renderGrid — drag & drop
            if (_activeKey && pill.dataset.pillKey === _activeKey) {
                pill.classList.add('pill-slice-active');
                if (typeof _scrollToActivePillIfNew === 'function') _scrollToActivePillIfNew();
            }

            const _resolvedInstr = _resolveInstructorName(sess);
            const instrLast = (_resolvedInstr || 'TBA').split(',')[0].trim();
            const roomDisp  = sess.roomname || 'TBA';
            const subjName  = sess.subjectname || sess.subjectcode;
            const timeRange = (timeSlots[startIdx - 1] && timeSlots[endIdx - 1])
                ? `${timeSlots[startIdx - 1]} – ${timeSlots[endIdx - 1]}` : '';
            pill.title = isGenTransfer
                ? `${sess.subjectcode} — ${subjName}\n${_resolvedInstr || 'TBA'}\n${timeRange}\n${roomDisp}\n(Generated — not yet saved)`
                : `${sess.subjectcode} — ${subjName}\n${_resolvedInstr || 'TBA'}\n${timeRange}\n${roomDisp}`;

            // Pill height thresholds for progressive info density
            const compact = pillH < 42;   // code only
            const medium  = pillH < 70;   // code + room

            // Generator pills: same content as regular pills, click loads all sessions for that
            // subject into slice rows so the user can review and edit before saving as Draft.
            if (isGenTransfer) {
                pill.innerHTML = compact
                    ? `<div class="pill-subject" style="margin-top:6px;font-size:0.65rem;">${sess.subjectcode}</div>`
                    : medium
                        ? `<div class="pill-subject" style="margin-top:6px;">${sess.subjectcode}</div>
                           <div style="font-size:0.55rem;opacity:0.85;margin-top:2px;"><i class="fas fa-door-open" style="margin-right:2px;"></i>${roomDisp}</div>`
                        : `<div class="pill-subject" style="margin-top:6px;">${sess.subjectcode}</div>
                           <div style="font-size:0.6rem;margin-top:1px;opacity:0.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${instrLast}</div>
                           <div style="font-size:0.55rem;opacity:0.8;margin-top:2px;"><i class="fas fa-door-open" style="margin-right:2px;"></i>${roomDisp}</div>`;
                pill.onclick = () => {
                    const forEdit = {
                        ...sess,
                        starttimeid: startIdx,
                        endtimeid:   endIdx,
                        programcode: sess.programcode || prog,
                        year_level:  sess.year_level  || yl,
                    };
                    if (typeof window.handlePillClick === 'function') {
                        window.handlePillClick(encodeURIComponent(JSON.stringify(forEdit)));
                    }
                };
            } else {
                const _pDbKey = `${sess.subjectcode}_${sess.daydesc}_${startIdx}`;
                const _pLabel = `${sess.subjectcode} — ${sess.daydesc} | ${roomDisp}`;
                const _pSd    = encodeURIComponent(JSON.stringify({ temp_id: sess.temp_id || null, versionid: sess.versionid || null, dbKey: _pDbKey, label: _pLabel, subjectcode: sess.subjectcode || null, status: sess.status || null, room_id: sess.room_id || sess.roomid || null }));
                const dropBtn = `<button class="pill-drop-btn" onmousedown="event.stopPropagation()" onclick="_dropSession('${_pSd}', event)" title="Remove"><i class="fas fa-times"></i></button>`;
                pill.innerHTML = compact
                    ? `${dropBtn}<div class="pill-subject" style="margin-top:6px;font-size:0.65rem;">${sess.subjectcode}</div>`
                    : medium
                        ? `${dropBtn}
                           <div class="pill-subject" style="margin-top:6px;">${sess.subjectcode}</div>
                           <div style="font-size:0.55rem;opacity:0.85;margin-top:2px;"><i class="fas fa-door-open" style="margin-right:2px;"></i>${roomDisp}</div>`
                        : `${dropBtn}
                           <div class="pill-subject" style="margin-top:6px;">${sess.subjectcode}</div>
                           <div style="font-size:0.6rem;margin-top:1px;opacity:0.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${instrLast}</div>
                           <div style="font-size:0.55rem;opacity:0.8;margin-top:2px;"><i class="fas fa-door-open" style="margin-right:2px;"></i>${roomDisp}</div>`;

                pill.onclick = (e) => {
                    if (e.target.closest('.pill-drop-btn') || _nearPillDropBtn(pill, e)) return;
                    const forEdit = {
                        ...sess,
                        starttimeid: startIdx,
                        endtimeid:   endIdx,
                        programcode: sess.programcode || prog,
                        year_level:  sess.year_level  || yl
                    };
                    window.handlePillClick(encodeURIComponent(JSON.stringify(forEdit)));
                };
            }

            if (typeof _markSlicePill === 'function') _markSlicePill(pill);   // slices of the open subject
            wrapper.appendChild(pill);
        });
    });
}

window.addEventListener('DOMContentLoaded', async () => {
    try { initDSSMenus(); } catch(e) { console.error('Menu Init Error:', e); }
    try { renderRooms(); } catch(e) { console.error('Room Render Error:', e); }
    updateTimeDropdowns();
    updateSundayOption();

    const initMode = _initData.dataset.initMode || 'subject';
    const initProg = _initData.dataset.initProg || '';
    const initYl   = _initData.dataset.initYl   || '';
    const initAy   = _initData.dataset.initAy   || '';
    const initSem  = _initData.dataset.initSem  || '';
    const initSect = _initData.dataset.initSect || '';

    if (initAy)   document.getElementById('sel_ay').value = initAy;
    if (initSem)  document.getElementById('sel_sem').value = initSem;
    if (initYl)   document.getElementById('sel_year').value = initYl;
    if (initProg) {
        document.getElementById('sel_prog').value = initProg;
        document.getElementById('prog_trigger_text').innerText = initProg;
    }

    if (initProg || initAy) await triggerCascade(true);
    if (initMode === 'program') switchMode('program');

    // Section auto-select for "Edit to Manual Editor" (and the generator transfer) is
    // handled entirely by the template's own DOMContentLoaded handler further down this
    // same page (manualScheduleEditor.html), which runs after this one and does the exact
    // same _loadSectionOptions() + selectBcSect() sequence unconditionally whenever
    // initSect/initSectName are present — not just for from_generator=1.
    //
    // This used to duplicate that work here too (skipped only when from_generator=1), but
    // both blocks calling _loadSectionOptions() around the same time is a real race:
    // _loadSectionOptions() aborts any in-flight call via AbortController, so whichever
    // call started first gets its fetch cancelled — its "sel_section" dropdown never
    // actually gets populated with real <option>s. If that aborted call's chain still went
    // on to call selectBcSect(initSect, ...) (it does — the abort is silent, not a
    // rejection), setting .value on a <select> with no matching option is a silent no-op:
    // Program and Year Level end up correctly selected (those are set directly, no fetch
    // involved) but Section stays stuck on "-Select Section-" and nothing else loads.
    // Removed here entirely so only the one, later, correctly-ordered call runs.
});

function toggleProgMenu(event) {
    event.stopPropagation();
    const menu = document.getElementById('prog_menu');
    menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
    if (menu.style.display === 'block') _resetDSSSearch(menu);
}

function selectProg(code) {
    document.getElementById('sel_prog').value = code;
    document.getElementById('prog_trigger_text').innerText = code;
    document.getElementById('prog_menu').style.display = 'none';
    // Enforce year level range based on program's NumYearLevel
    const progOpt = document.querySelector(`#prog_menu .prog-option[data-code="${CSS.escape(code)}"]`);
    const maxYl = progOpt ? parseInt(progOpt.dataset.maxYl || 4) : 4;
    if (typeof _updateYearLevelDropdown === 'function') _updateYearLevelDropdown(maxYl);
    triggerCascade();
}

document.addEventListener('click', function(e) {
    ['prog_wrapper', 'fac_wrapper', 'room_wrapper'].forEach(wrapperId => {
        const wrapper = document.getElementById(wrapperId);
        if (!wrapper || wrapper.contains(e.target)) return;
        const menuId = wrapperId.replace('_wrapper', '_menu');
        const menu = document.getElementById(menuId);
        if (menu) menu.style.display = 'none';
    });
});

async function triggerDSSLogic() {
    const subjSel = document.getElementById('sel_subj');
    const labWarn = document.getElementById('room_dss_warning');
    updateSummary();

    _subjInfo = null;
    _hasExistingSchedule = false;
    _splitMode = null;
    if (subjSel.selectedIndex <= 0) {
        _skipExistingCheck = false;
        labWarn.style.display = 'none';
        initDSSMenus();
        await updateTimeDropdowns();
        updateSundayOption();
        updateHoursProgressNote();
        return;
    }

    const subjCode = subjSel.value;

    // Start the faculty/room recommendations right away, independent of everything below.
    // They used to be fetched only at the very end of this function, so every early return
    // on the way (existing sessions loaded, generator pre-fill, a stale existing_sessions
    // response, the subject-changed guard) left the pickers on the page-load "ALL FACULTY"
    // list — no recommendations even when the subject has history.
    const _dssLoad = _loadDSSSuggestions(subjCode, labWarn);

    try {
        const siResp = await fetch(`/api/manual/subject_info?subject_code=${encodeURIComponent(subjCode)}`).then(r => r.json());
        // A slower response for a subject the user already left must not become _subjInfo
        // (it would scope the new subject's Day list to the old one's restricted days).
        if (siResp.success && subjSel.value === subjCode) _subjInfo = siResp;
    } catch(e) { _subjInfo = null; }

    // Re-evaluate specialization warning whenever subject changes
    _checkFacultySpecWarning();

    // Set lab warning immediately from subject info — don't wait for DSS (prevents stale warnings)
    _updateLabWarning(labWarn, _subjInfo && _subjInfo.laboratoryhours > 0, LAB_CONSTRAINT_ENABLED);

    // Split choice modal removed — default to split mode for multi-hour subjects
    if (_subjInfo && _subjInfo.total_hours >= 3 && !window.currentEditSession) {
        _splitMode = true;
    }

    await fetchExistingDays();
    await updateTimeDropdowns();
    updateSundayOption();
    updateHoursProgressNote();

    if (!_skipExistingCheck) {
        const ay   = document.getElementById('sel_ay').value;
        const sem  = document.getElementById('sel_sem').value;
        const prog = document.getElementById('sel_prog').value;
        const yl   = document.getElementById('sel_year').value;
        if (ay && sem && prog && yl) {
            try {
                const _sectId1 = document.getElementById('sel_section')?.value || '';
                // Request identity: a response is only applied if it still belongs to the
                // subject+section on screen AND no newer existing_sessions request started.
                const _loadToken = { subject: subjCode, section: _sectId1,
                                     seq: (window._existingSessionsSeq = (window._existingSessionsSeq || 0) + 1) };
                const url = `/api/manual/existing_sessions?subject_code=${encodeURIComponent(subjCode)}&ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&program=${encodeURIComponent(prog)}&year_level=${encodeURIComponent(yl)}&scheduler_mode=${_sm()}&section_id=${encodeURIComponent(_sectId1)}`;
                const er = await fetch(url).then(r => r.json());
                if (!_existingLoadTokenIsCurrent(_loadToken)) return;   // stale: never touch state
                if (er.success && er.sessions && er.sessions.length > 0) {
                    // Exclude any version the user deleted this session
                    const filteredSessions = er.sessions.filter(
                        s => !window._deletedVersionIds?.has(String(s.versionid))
                    );
                    if (filteredSessions.length > 0) {
                        _hasExistingSchedule = true;
                        if (typeof window._loadExistingSessionsIntoSlices === 'function') {
                            await window._loadExistingSessionsIntoSlices(filteredSessions, _loadToken);
                        } else {
                            showExistingSchedModal(filteredSessions);
                        }
                        return;
                    }
                }
            } catch(e) { /* silent — fall through to normal DSS */ }
        }
    }
    _skipExistingCheck = false;

    // Several awaits have already run above (subject_info, fetchExistingDays,
    // updateTimeDropdowns, the existing_sessions check) — if the user clicked a different
    // subject while any of those were in flight, subjCode (captured at entry) no longer
    // matches what's on screen. Everything from here on (generator pre-fill, DSS
    // recommendations) writes to the shared faculty/time-slot DOM with no other guard, so
    // continuing would overwrite whatever subject the user has since switched to — most
    // visibly, stamping this stale subject's faculty into the new one's picker.
    if (document.getElementById('sel_subj').value !== subjCode) return;

    // When generator entries exist for this subject, load them as pre-filled slice rows so the
    // user can review and edit before saving as Draft. confirmAllSlots removes non-fromExisting
    // entries for the current subject before processing, so there is no double-counting.
    // Also scoped to the currently selected section — otherwise picking the same subject code
    // under a different section would pre-fill that other section's generated time slots too.
    {
        const _geAy   = document.getElementById('sel_ay').value;
        const _geSem  = document.getElementById('sel_sem').value;
        const _geSect = document.getElementById('sel_section')?.value || '';
        const _geSessions = (typeof pendingManualSchedule !== 'undefined' ? pendingManualSchedule : [])
            .filter(c => c.fromGenerator && c.subject_code === subjCode && c.ay === _geAy && c.sem === _geSem
                && (!c.section_id || String(c.section_id) === String(_geSect)));
        if (_geSessions.length > 0) {
            // Pre-fill faculty from the first generator entry
            const _geFacId = _geSessions[0].faculty_id;
            if (_geFacId) {
                const _geFac = allFaculty.find(f => String(f.id) === String(_geFacId));
                if (_geFac) {
                    document.getElementById('sel_faculty').value         = _geFac.id;
                    document.getElementById('fac_display_name').value    = _geFac.name;
                    document.getElementById('fac_trigger_text').textContent = _geFac.name;
                    if (typeof window.onFacultySelect === 'function') window.onFacultySelect(_geFac.id);
                }
            }
            // Recreate slice rows from generator data (skipFullCheck=true avoids false "fully
            // scheduled" blocks — generator entries are already in pendingManualSchedule).
            document.getElementById('time-slots-container').innerHTML = '';
            for (const _ge of _geSessions) {
                if (typeof addNewTimeSlot === 'function') {
                    addNewTimeSlot(_ge.day, _ge.start_time, _ge.end_time, _ge.room_id || '', '', true);
                }
            }
            // Mark all new rows dirty so confirmAllSlots (SAVE AS DRAFT) picks them up automatically.
            document.querySelectorAll('.ts-row').forEach(row => {
                const rowId = parseInt(row.id.replace('ts-row-', ''));
                if (!isNaN(rowId) && typeof _markSliceDirty === 'function') _markSliceDirty(rowId);
            });
            _hasExistingSchedule = true;
            return;
        }
    }

    // Callers that await triggerDSSLogic expect the pickers to be populated afterwards.
    await _dssLoad;
}

let _dssSuggestSeq = 0;

async function _loadDSSSuggestions(subjCode, labWarn) {
    // Schedule Monitor (view only): no Add Schedule panel, so no faculty/room recommendations.
    if (window.SCHEDULE_VIEW_ONLY) return;
    const _seq = ++_dssSuggestSeq;
    // Only the newest request for the subject still on screen may touch the pickers.
    const _isCurrent = () => _seq === _dssSuggestSeq &&
        document.getElementById('sel_subj').value === subjCode;

    try {
        const _ay   = document.getElementById('sel_ay').value;
        const _sem  = document.getElementById('sel_sem').value;
        // Program + Year Level so room recommendations (backend) can prioritize rooms
        // historically used for THIS program/year level's offering of the subject, not
        // just any room the subject code has ever used across every program.
        const _prog = document.getElementById('sel_prog')?.value || '';
        const _yl   = document.getElementById('sel_year')?.value || '';
        const data = await fetch(`/api/dss/suggest?subject_code=${encodeURIComponent(subjCode)}&ay_id=${encodeURIComponent(_ay)}&sem=${encodeURIComponent(_sem)}&program=${encodeURIComponent(_prog)}&year_level=${encodeURIComponent(_yl)}`).then(r => r.json());
        if (!_isCurrent()) return;
        if (!data.success) {
            console.warn('[DSS] suggest failed for', subjCode, data.error);
            initDSSMenus();
            return;
        }

        console.log('[DSS] recommended faculty:', data.faculty.recommended.map(f => `${f.name} (src:${f._src||'?'}, hist:"${f._hist_name||''}", count:${f.count||0})`));

        // When no history exists for this subject and spec constraint is ON,
        // use specialization to populate RECOMMENDATIONS from the others pool.
        let facRec = data.faculty.recommended;
        let facOth = data.faculty.others;
        if (SPEC_CONSTRAINT_ENABLED && facRec.length === 0) {
            facRec = facOth.filter(f => f.spec_match === true);
            facOth = facOth.filter(f => f.spec_match !== true);
            if (facRec.length > 0) console.log('[DSS] spec fallback: no history, using specialization for recommendations');
        }

        _dssRecommendedFacultyIds = new Set(facRec.map(f => f.id));
        buildDSSMenu('fac', [
            { cls: 'recommended', label: 'RECOMMENDATIONS', items: facRec.map(f => ({ value: f.id, text: f.name, typename: f.typename, max_units: f.max_units, assigned_units: f.assigned_units })) },
            { cls: 'others',      label: 'OTHERS',          items: facOth.map(f => ({ value: f.id, text: f.name, typename: f.typename, max_units: f.max_units, assigned_units: f.assigned_units })) }
        ]);

        // Phase 4: cache subject-level historical Day ranking. Rendering is explicit and
        // slice-local; triggerDSSLogic does NOT loop over all rows or mutate Day selections.
        window._dssRecommendedDays = (data.days && Array.isArray(data.days.recommended))
            ? data.days.recommended : [];
        window._dssRecommendedTimes = (data.times && Array.isArray(data.times.recommended))
            ? data.times.recommended : [];
        if (typeof window._scheduleRecommendationRefresh === 'function') {
            window._scheduleRecommendationRefresh();
        }

        const isPreferredType = (r) => data.is_lab ? r.type === 'Laboratory' : r.type !== 'Laboratory';

        // RF-ranked rooms come first (ordered by predicted probability of being
        // assigned), then type-compatible remaining rooms, then everything else
        const historicalRooms = data.rooms.recommended;
        const suitableRooms   = data.rooms.others.filter(isPreferredType);
        const remainingRooms  = data.rooms.others.filter(r => !isPreferredType(r));

        buildDSSMenu('room', [
            { cls: 'recommended', label: 'RECOMMENDATIONS', items: historicalRooms.map(r => ({ value: String(r.id), text: r.name, type: r.type })) },
            { cls: 'optional',    label: 'SUITABLE ROOM TYPE', items: suitableRooms.map(r => ({ value: String(r.id), text: r.name, type: r.type })) },
            { cls: 'others',      label: 'OTHERS',            items: remainingRooms.map(r => ({ value: String(r.id), text: r.name, type: r.type })) }
        ]);

        const labCon = data.lab_constraint_enabled !== undefined ? data.lab_constraint_enabled : LAB_CONSTRAINT_ENABLED;
        _updateLabWarning(labWarn, data.is_lab, labCon);

    } catch (e) {
        console.error('DSS suggest error:', e);
        if (!_isCurrent()) return;
        initDSSMenus();
        labWarn.style.display = 'none';
    }
}

window.handlePillClick = async function(sessJson) {
    const sess = JSON.parse(decodeURIComponent(sessJson));
    window.currentEditSession = sess;

    let progStr = (sess.programcode || sess.course || sess.program || '').toString().trim();
    let ylStr   = (sess.year_level  || sess.yearlevel || sess.yearLevel || '').toString().trim();

    if (!progStr) progStr = document.getElementById('sel_prog').value;
    if (!ylStr)   ylStr   = document.getElementById('sel_year').value;

    const _priorProg = document.getElementById('sel_prog').value;
    const _priorYl   = document.getElementById('sel_year').value;

    if (progStr) {
        document.getElementById('sel_prog').value = progStr;
        document.getElementById('prog_trigger_text').innerText = progStr;
        const bcProgText = document.getElementById('bc-prog-text');
        if (bcProgText) bcProgText.textContent = progStr;
    }
    if (ylStr) {
        document.getElementById('sel_year').value = ylStr;
        const _ylLabels  = { '1': '1ST YEAR', '2': '2ND YEAR', '3': '3RD YEAR', '4': '4TH YEAR', '5': '5TH YEAR' };
        const bcYearText = document.getElementById('bc-year-text');
        if (bcYearText) bcYearText.textContent = _ylLabels[ylStr] || `YEAR ${ylStr}`;
    }

    const progTrigger = document.getElementById('prog_trigger');
    progTrigger.style.pointerEvents = 'none';
    progTrigger.style.opacity = '0.7';
    document.getElementById('sel_year').disabled = true;

    if (progStr) await triggerCascade(true);

    // Resolve the section the clicked pill actually belongs to. This must run whenever
    // the currently selected section doesn't already match — not only when program/year
    // changed — since a section may simply never have been chosen yet (still showing
    // "-Select Section-") even though program/year were already correct.
    const _desiredSectId   = sess.section_id || sess.sectionid || null;
    const _desiredSectName = sess.sectionname || null;
    const _curSectId       = document.getElementById('sel_section')?.value || '';
    const _curSectName     = (document.getElementById('bc-sect-text')?.textContent || '').trim();
    const _sectAlreadySet  = _desiredSectId
        ? String(_curSectId) === String(_desiredSectId)
        : (_desiredSectName ? _curSectName === _desiredSectName : false);

    if ((_desiredSectId || _desiredSectName) && !_sectAlreadySet) {
        if (typeof _loadSectionOptions === 'function') {
            await _loadSectionOptions(_desiredSectId, _desiredSectName);
        }
    }

    // _loadSectionOptions() clears window.currentEditSession (via _resetRightPanel) whenever
    // it switches away from a previously selected section. Restore it — we ARE editing this
    // pill's session — otherwise downstream logic (pill-editing highlight, faculty lock, etc.)
    // in this same function loses track of what's being edited.
    window.currentEditSession = sess;

    const subjSel = document.getElementById('sel_subj');
    let optExists = Array.from(subjSel.options).some(opt => opt.value === sess.subjectcode);
    if (!optExists) {
        const newOpt = document.createElement('option');
        newOpt.value = sess.subjectcode;
        newOpt.textContent = sess.subjectname || sess.subjectcode;
        subjSel.appendChild(newOpt);
    }
    subjSel.value = sess.subjectcode;
    subjSel.disabled = true;

    // Skip the "load existing sessions" check — the pill was already rendered from existing data.
    // Without this, every pill click calls _loadExistingSessionsIntoSlices again, duplicating
    // pendingManualSchedule entries and resetting the time slice UI unexpectedly.
    _skipExistingCheck = true;
    await triggerDSSLogic();

    const roomNameFromSess = sess.roomname || sess.room || '';
    const room = allRooms.find(r => r.name === roomNameFromSess);
    if (room) {
        // Use selectRoom so the grid renders for the clicked session's room and the
        // call goes through the full wrapper chain (context save, per-slice sync, etc.)
        if (typeof selectRoom === 'function') {
            await selectRoom(String(room.id), room.name);
        } else {
            document.getElementById('sel_room').value = String(room.id);
            document.getElementById('room_display_name').value = room.name;
            document.getElementById('room_trigger_text').textContent = room.name;
            document.getElementById('sum_room').innerText = room.name;
        }
    } else if (roomNameFromSess) {
        document.getElementById('room_trigger_text').textContent = roomNameFromSess;
        document.getElementById('room_display_name').value = roomNameFromSess;
        document.getElementById('sum_room').innerText = roomNameFromSess;
    }

    const facStr = sess.instructor ? sess.instructor.split(',')[0].trim() : '';
    const empFromSess = sess.faculty_id || sess.employeenumber || sess.emp_num || '';
    const fac = empFromSess
        ? (allFaculty.find(f => String(f.id) === String(empFromSess)) ||
           (facStr ? allFaculty.find(f => f.name && f.name.toLowerCase().includes(facStr.toLowerCase())) : null))
        : (facStr ? allFaculty.find(f => f.name && f.name.toLowerCase().includes(facStr.toLowerCase())) : null);
    if (fac) {
        document.getElementById('sel_faculty').value = fac.id;
        document.getElementById('fac_display_name').value = fac.name;
        document.getElementById('fac_trigger_text').textContent = fac.name;
        // Lock BEFORE onFacultySelect so the safety-net inside window.onFacultySelect
        // can restore the panel after triggerDSSLogic resets it mid-chain.
        if (typeof _setFacultyLock === 'function') _setFacultyLock(String(fac.id), fac.name);
        // Baseline = the faculty already on record for this session. The spec-mismatch
        // warning was already acknowledged (or never applied) when this was assigned, so
        // _checkFacultySpecWarning suppresses it as long as the faculty stays this value —
        // it only reappears if the Academic Head picks a different faculty during this edit.
        window._specWarnBaselineFacId = String(fac.id);
        await onFacultySelect(fac.id);
    } else {
        document.getElementById('sel_faculty').value = '';
        document.getElementById('fac_display_name').value = '';
        document.getElementById('fac_trigger_text').textContent = '-Select Faculty-';
        _facInfo = null;
        window._specWarnBaselineFacId = null;
    }

    document.getElementById('sel_day').value = sess.daydesc || sess.day;
    await onDayChange();

    const st = timeSlots[sess.starttimeid - 1];
    const et = timeSlots[sess.endtimeid - 1];
    if (st && et) updateTimeBlockFromTimes(st, et);

    updateSummary();

    // Deferred re-stamp at 200ms — outlasts any chained async resets from triggerDSSLogic
    if (fac) {
        const _stampFac = fac;
        const _stampEmpId = String(fac.id);
        setTimeout(() => {
            const avatarEl  = document.getElementById('fac-stats-avatar');
            const nameEl    = document.getElementById('fac-stats-name');
            const typeEl    = document.getElementById('fac-stats-type');
            const chevron   = document.getElementById('fac-stats-chevron');
            const statsBody = document.getElementById('fac-stats-body');
            if (typeof _facPaintAvatar === 'function') _facPaintAvatar(avatarEl, _stampEmpId, _stampFac.name);
            else if (avatarEl) { avatarEl.style.background = '#546e7a'; avatarEl.textContent = (typeof _facInitialsFromName === 'function' ? _facInitialsFromName(_stampFac.name) : (_stampFac.name || '').slice(0, 2).toUpperCase()); }
            if (nameEl)   { nameEl.textContent = _stampFac.name; nameEl.style.color = '#2c3e50'; nameEl.style.fontWeight = '900'; }
            if (typeEl)   { typeEl.style.color = ''; }
            if (chevron)  { chevron.className = 'fas fa-chevron-down fac-stats-chevron'; chevron.style.color = ''; }
            if (statsBody) statsBody.style.display = '';
            if (typeof _updateFacultyUnitDisplay === 'function') {
                document.getElementById('fac_display_name').value = _stampFac.name;
                _updateFacultyUnitDisplay(_stampEmpId);
            }
        }, 200);
    }
};

function unlockFormFields() {
    window.currentEditSession = null;
    window._specWarnBaselineFacId = null;
    document.getElementById('sel_subj').disabled = false;
    document.getElementById('sel_year').disabled = false;
    const progTrigger = document.getElementById('prog_trigger');
    progTrigger.style.pointerEvents = 'auto';
    progTrigger.style.opacity = '1';
}

async function confirmAndPlace() {
    if (_hasExistingSchedule && !window.currentEditSession) {
        const remHrs = getRemainingHours();
        if (_splitMode === true && remHrs !== null && remHrs > 0.1) {
            // split mode with remaining hours — allow
        } else {
            await showValidationModal(
                'Edit Required',
                remHrs !== null && remHrs <= 0.1
                    ? 'This subject already has its full schedule. Use "Edit" from the existing sessions list to make changes.'
                    : 'This subject already has a schedule. Use "Edit" from the existing sessions list, or choose "Split into Multiple Sessions" to add more.'
            );
            return;
        }
    }

    const ay   = document.getElementById('sel_ay').value;
    const sem  = document.getElementById('sel_sem').value;
    const prog = document.getElementById('sel_prog').value;
    const yl   = document.getElementById('sel_year').value;

    if (!ay || !sem || !prog || !yl) {
        await showValidationModal('Incomplete Form', 'Please set the Academic Year, Semester, Program, and Year Level before confirming.');
        return;
    }

    const subjSel  = document.getElementById('sel_subj');
    const facVal   = document.getElementById('sel_faculty').value;
    const facName  = document.getElementById('fac_display_name').value;
    const roomVal  = document.getElementById('sel_room').value;
    const roomName = document.getElementById('room_display_name').value;
    const dayVal   = document.getElementById('sel_day').value;
    const startVal = document.getElementById('sel_start_time').value;
    const endVal   = document.getElementById('sel_end_time').value;

    if (!subjSel.value || !facVal || !roomVal || !dayVal || !startVal || !endVal) {
        await showValidationModal('Incomplete Form', 'Please complete all selections — Subject, Faculty, Room, Day, and Time Block are all required.');
        return;
    }

    const newStartIdx = getTimeSlotIndex(startVal);
    const newEndIdx   = getTimeSlotIndex(endVal);

    if (newEndIdx <= newStartIdx) {
        await showValidationModal('Invalid Time', 'End time must be after start time. Please adjust the time selection.');
        return;
    }

    // ── Duration: session must not exceed remaining hours ──
    if (_subjInfo && _subjInfo.total_hours > 0) {
        const sessionHours = (newEndIdx - newStartIdx) * 0.5;
        if (_splitMode === true) {
            const remaining = getRemainingHours();
            if (remaining !== null && remaining > 0.01) {
                if (sessionHours > remaining + 0.01) {
                    await showValidationModal('Duration Exceeded',
                        `This session is ${sessionHours}h but only ${remaining}h remain to be scheduled for this subject. ` +
                        `Please shorten the session accordingly.`);
                    return;
                }
            }
        } else {
            // Single session — must be exactly total_hours
            if (Math.abs(sessionHours - _subjInfo.total_hours) > 0.1) {
                await showValidationModal('Duration Mismatch',
                    `"${subjSel.value}" requires a ${_subjInfo.total_hours}-hour session, ` +
                    `but the selected time block is ${sessionHours}h. ` +
                    `Please adjust the end time to cover exactly ${_subjInfo.total_hours} hour${_subjInfo.total_hours !== 1 ? 's' : ''}.`);
                return;
            }
        }
    }

    // ── HC4: Restricted-Day Subject Requirement — any admin-picked day(s), not just
    // Sunday/weekends (see Settings). _subjInfo.restricted_days is the reserved day list;
    // is_restricted_ok says whether THIS subject (NSTP/OU) is exempt on those day(s). ──
    const _restrictedDays = (_subjInfo && Array.isArray(_subjInfo.restricted_days)) ? _subjInfo.restricted_days : [];
    if (WEEKEND_ENABLED && _restrictedDays.includes(dayVal) && _subjInfo && !_subjInfo.is_restricted_ok) {
        const subjCode = (subjSel.value || '').toUpperCase();
        const isNstpOu = subjCode.startsWith('NSTP') || subjCode.startsWith('OU');
        if (!isNstpOu) {
            await showValidationModal('Day Restriction',
                `"${subjSel.value}" cannot be scheduled on ${dayVal}. ` +
                `Only NSTP/OU subjects are allowed on ${_restrictedDays.join('/')}. ` +
                `Please choose a different day, or update the Restricted-Day Subject Requirement in Settings.`);
            return;
        }
    }

    // Lab room constraint: subjects with lab hours must use a Laboratory room
    if (LAB_CONSTRAINT_ENABLED && _subjInfo && _subjInfo.laboratoryhours > 0 && roomVal) {
        const chosenRoom = allRooms.find(r => String(r.id) === String(roomVal));
        if (chosenRoom && (chosenRoom.type || '').toLowerCase() !== 'laboratory') {
            await showValidationModal('Laboratory Room Required',
                `"${subjSel.value}" has ${_subjInfo.laboratoryhours} lab hour(s) and must be assigned to a Laboratory room. ` +
                `"${roomName}" is a ${chosenRoom.type || 'non-laboratory'} room.\n\n` +
                `Please select a Laboratory room, or disable the Laboratory Session Constraint in Settings.`);
            return;
        }
    }

    // ── HC8: Designee PT/Night Teaching Service limit ──
    // The backend rule decides (max DISTINCT days/week inside 6:00–9:00 PM, per
    // the designation's PT/Night Teaching Service value; 4:30–6:00 PM never
    // counts). The editor only sends this faculty's pending rows + the candidate
    // and displays the result.
    if (_facInfo && _facInfo.has_designation && dayVal) {
        const nightRows = pendingManualSchedule
            .filter(c => String(c.faculty_id) === String(facVal) && c.ay === ay && c.sem === sem)
            .filter(c => !(window.currentEditSession && c.temp_id === window.currentEditSession.temp_id))
            .map(c => ({ faculty_id: c.faculty_id, day: c.day, days_list: c.days_list,
                         start_time: c.start_time, end_time: c.end_time,
                         subject_code: c.subject_code }));
        nightRows.push({ faculty_id: facVal, day: dayVal, days_list: [dayVal],
                         start_time: startVal, end_time: endVal, subject_code: subjSel.value });
        let nightViol = null;
        try {
            const nRes  = await fetch('/api/manual/designee_night_check', {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ ay, sem, program: prog, year_level: yl, schedule_data: nightRows,
                                          section_id: document.getElementById('sel_section')?.value || '' })
            });
            const nData = await nRes.json();
            if (nData.has_violations) nightViol = nData.violations[0];
        } catch (e) {
            // check unreachable — Save/Approve re-validate the same rule server-side
        }
        if (nightViol) {
            if (_sm() === 'local') {
                // Local mode: soft constraint — warn but allow override
                const proceed = await showConfirmModal(
                    `[Local Override] ${nightViol.detail} Local Scheduler allows this override. Proceed?`,
                    'HC Override — Night Teaching in Weekdays'
                );
                if (!proceed) return;
            } else {
                await showValidationModal('Night Teaching Limit', nightViol.detail);
                return;
            }
        }
    }

    // ── HC9: Teaching load limit ──
    // Load is measured in actual/nominal HOURS now (faculty_load.py), not credit units.
    // _facLoadData.total_units/scheduled_units already carry hours (from
    // /api/manual/faculty_load); subjectHrs/pendingHrs use each subject's nominal
    // catalog hours (total_hours), matching the fallback convention used elsewhere when
    // real per-slice duration isn't the thing being measured here.
    if (_facInfo && _facLoadData) {
        const subjectHrs = _subjInfo ? (_subjInfo.total_hours || 0) :
                             ((_subjectMeta && _subjectMeta[subjSel.value]) ? parseFloat(_subjectMeta[subjSel.value].total_hours || 0) : 0);
        let pendingHrs = 0;
        for (const c of pendingManualSchedule) {
            if (String(c.faculty_id) !== String(facVal)) continue;
            if (c.ay !== ay || c.sem !== sem) continue;
            if (window.currentEditSession && c.temp_id === window.currentEditSession.temp_id) continue;
            const uMeta = _subjectMeta && _subjectMeta[c.subject_code];
            pendingHrs += uMeta ? parseFloat(uMeta.total_hours || 0) : 0;
        }
        const scheduledHrs = _facLoadData.scheduled_units || 0;
        const totalAfter   = scheduledHrs + pendingHrs + subjectHrs;
        const maxLoad      = _facLoadData.total_units || 0;
        if (maxLoad > 0 && totalAfter > maxLoad) {
            if (_sm() === 'local') {
                // Local mode: warn, allow controlled override
                const proceed = await showConfirmModal(
                    `[Local Override] ${facName}'s load would reach ${totalAfter.toFixed(1)}/${maxLoad} hrs. ` +
                    `Local Scheduler allows this override. Proceed?`,
                    'HC Override — Maximum Load'
                );
                if (!proceed) return;
            } else {
                await showValidationModal('Maximum Load Exceeded',
                    `This assignment would bring ${facName}'s total load to ${totalAfter.toFixed(1)} hr${totalAfter !== 1 ? 's' : ''}, ` +
                    `exceeding the allowed maximum of ${maxLoad} hrs.`);
                return;
            }
        }
    }

    // SC9 specialization is intentionally NOT a pre-save blocking gate.
    // The authoritative backend validator returns legacy HC_SPEC as a warning only,
    // while final SC9 influences recommendation/fitness preference.

    const currentSubjCode = (subjSel.value || '').toUpperCase();

    try {
        const resp = await fetch(`/api/get_room_schedule/${roomVal}?ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&scheduler_mode=${_sm()}`);
        const dbSessions = await resp.json();

        for (const s of dbSessions) {
            if (s.daydesc !== dayVal) continue;
            if (window.currentEditSession &&
                s.subjectcode === window.currentEditSession.subjectcode &&
                s.daydesc    === window.currentEditSession.daydesc &&
                s.starttimeid === window.currentEditSession.starttimeid) continue;

            if (newStartIdx < s.endtimeid && newEndIdx > s.starttimeid) {
                const _mergeMode = _getMergeMode(currentSubjCode);
                const _sameSubj  = (s.subjectcode || '').toUpperCase() === currentSubjCode;
                const _sameFac   = String(s.employee_number) === String(facVal);
                // flexible (NSTP/OU): same subject is enough — different faculty allowed
                // strict (non-NSTP): same subject AND same faculty required
                if (_mergeMode !== 'none' && _sameSubj &&
                    (_mergeMode === 'flexible' || _sameFac)) {
                    const mergeSection = (s.programcode && s.year_level)
                        ? `${s.programcode} Year ${s.year_level}`
                        : 'another section';
                    const _facNote = _mergeMode === 'flexible' && !_sameFac
                        ? `\nExisting Faculty: ${s.instructor || 'TBA'}\nNew Faculty: ${facName}`
                        : `\nFaculty: ${facName}`;
                    const proceed = await showConfirmModal(
                        `Merge Class Detected\n\n` +
                        `"${subjSel.options[subjSel.selectedIndex]?.text || currentSubjCode}" is already scheduled ` +
                        `in ${roomName} on ${dayVal} (${timeSlots[newStartIdx]} – ${timeSlots[newEndIdx - 1]}) ` +
                        `for ${mergeSection}.${_facNote}\n` +
                        `Room: ${roomName}\n\n` +
                        `Merging will allow multiple sections to share this class slot. Do you want to proceed?`,
                        'Merge Class'
                    );
                    if (!proceed) return;
                    break; // merge confirmed — stop checking further room sessions
                }
                await showConflictModal(_conflictDetail({
                    kind: 'room', code: s.subjectcode, name: s.subjectname, day: dayVal,
                    start: timeSlots[s.starttimeid - 1], end: timeSlots[s.endtimeid - 1],
                    faculty: s.instructor || 'TBA',
                    section: _sectionLabel(s.programcode, s.sectionname, s.year_level), room: roomName,
                }));
                return;
            }
        }
    } catch(e) { console.error('Conflict check failed:', e); }

    for (const c of pendingManualSchedule) {
        if (window.currentEditSession && c.temp_id === window.currentEditSession.temp_id) continue;
        if (String(c.room_id) !== String(roomVal)) continue;
        if (c.day !== dayVal) continue;
        const cStart = getTimeSlotIndex(c.start_time);
        const cEnd   = getTimeSlotIndex(c.end_time);
        if (newStartIdx < cEnd && newEndIdx > cStart) {
            const _mergeMode = _getMergeMode(currentSubjCode);
            const _sameSubj  = (c.subject_code || '').toUpperCase() === currentSubjCode;
            const _sameFac   = String(c.faculty_id) === String(facVal);
            if (_mergeMode !== 'none' && _sameSubj &&
                (_mergeMode === 'flexible' || _sameFac)) {
                const _facNote = _mergeMode === 'flexible' && !_sameFac
                    ? `\nExisting Faculty: ${c.instructor || 'TBA'}\nNew Faculty: ${facName}`
                    : `\nFaculty: ${facName}`;
                const proceed = await showConfirmModal(
                    `Merge Class Detected\n\n` +
                    `"${c.subject_name}" is already queued for ${roomName} on ${dayVal} — ${c.start_time} to ${c.end_time}.${_facNote}\n` +
                    `Room: ${roomName}\n\n` +
                    `Merging will allow multiple sections to share this class slot. Do you want to proceed?`,
                    'Merge Class'
                );
                if (!proceed) return;
                break; // merge confirmed
            }
            await showConflictModal(_conflictDetail({
                kind: 'room', code: c.subject_code, name: c.subject_name, day: dayVal,
                start: c.start_time, end: c.end_time, faculty: c.instructor || c.faculty_name || 'TBA',
                section: _sectionLabel(c.course, c.section_name, c.year_level), room: roomName,
            }));
            return;
        }
    }

    if (facVal) {
        try {
            const fResp = await fetch(`/api/manual/faculty_schedule?emp_num=${encodeURIComponent(facVal)}&ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&scheduler_mode=${_sm()}`);
            const fSessions = await fResp.json();
            for (const s of fSessions) {
                if (s.daydesc !== dayVal) continue;
                if (window.currentEditSession &&
                    s.subjectcode === window.currentEditSession.subjectcode &&
                    s.daydesc     === window.currentEditSession.daydesc &&
                    s.starttimeid === window.currentEditSession.starttimeid) continue;
                if (newStartIdx < s.endtimeid && newEndIdx > s.starttimeid) {
                    // Skip when merge policy allows this subject and it's the same course —
                    // faculty teaching the same subject to merged sections is valid.
                    if (_isSubjectMergeEligible(currentSubjCode) &&
                        (s.subjectcode || '').toUpperCase() === currentSubjCode) {
                        continue;
                    }
                    await showConflictModal(_conflictDetail({
                        kind: 'faculty', code: s.subjectcode, name: s.subjectname, day: dayVal,
                        start: timeSlots[s.starttimeid - 1], end: timeSlots[s.endtimeid - 1], faculty: facName,
                        section: _sectionLabel(s.programcode, s.sectionname, s.year_level),
                        room: s.roomname || s.room || 'TBA',
                    }));
                    return;
                }
            }
        } catch(e) { console.error('Faculty conflict check failed:', e); }
    }

    for (const c of pendingManualSchedule) {
        if (window.currentEditSession && c.temp_id === window.currentEditSession.temp_id) continue;
        if (String(c.faculty_id) !== String(facVal)) continue;
        if (c.day !== dayVal) continue;
        const cStart = getTimeSlotIndex(c.start_time);
        const cEnd   = getTimeSlotIndex(c.end_time);
        if (newStartIdx < cEnd && newEndIdx > cStart) {
            // Skip when merge policy allows this subject and it's the same course.
            if (_isSubjectMergeEligible(currentSubjCode) &&
                (c.subject_code || '').toUpperCase() === currentSubjCode) {
                continue;
            }
            await showConflictModal(_conflictDetail({
                kind: 'faculty', code: c.subject_code, name: c.subject_name, day: dayVal,
                start: c.start_time, end: c.end_time, faculty: facName,
                section: _sectionLabel(c.course, c.section_name, c.year_level), room: c.room || 'TBA',
            }));
            return;
        }
    }

    // ── Section conflict: a section (program + year level) cannot have overlapping classes ──
    if (prog && yl) {
        try {
            const sResp = await fetch(
                `/api/manual/section_schedule?program=${encodeURIComponent(prog)}&year_level=${encodeURIComponent(yl)}&ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&scheduler_mode=${_sm()}&section_id=${encodeURIComponent(document.getElementById('sel_section')?.value || '')}`
            );
            const sSessions = await sResp.json();
            for (const s of sSessions) {
                if (s.daydesc !== dayVal) continue;
                if (window.currentEditSession &&
                    s.subjectcode === window.currentEditSession.subjectcode &&
                    s.daydesc     === window.currentEditSession.daydesc &&
                    s.starttimeid === window.currentEditSession.starttimeid) continue;
                if (newStartIdx < s.endtimeid && newEndIdx > s.starttimeid) {
                    await showConflictModal(_conflictDetail({
                        kind: 'section', code: s.subjectcode, name: s.subjectname, day: dayVal,
                        start: timeSlots[s.starttimeid - 1], end: timeSlots[s.endtimeid - 1],
                        faculty: s.instructor || 'TBA',
                        section: s.bridging_reserved
                            ? `${s.bridging_section} (bridging class — this time is kept free for ${_currentSectionLabel() || `${prog} ${yl}`})`
                            : (_currentSectionLabel() || `${prog} ${yl}`),
                        room: s.roomname || s.room || 'TBA',
                    }));
                    return;
                }
            }
        } catch(e) { console.error('Section conflict check failed:', e); }

        for (const c of pendingManualSchedule) {
            if (window.currentEditSession && c.temp_id === window.currentEditSession.temp_id) continue;
            if (c.course !== prog || String(c.year_level) !== String(yl)) continue;
            if (c.ay !== ay || c.sem !== sem) continue;
            if (c.day !== dayVal) continue;
            const cStart = getTimeSlotIndex(c.start_time);
            const cEnd   = getTimeSlotIndex(c.end_time);
            if (newStartIdx < cEnd && newEndIdx > cStart) {
                await showConflictModal(_conflictDetail({
                    kind: 'section', code: c.subject_code, name: c.subject_name, day: dayVal,
                    start: c.start_time, end: c.end_time, faculty: c.instructor || c.faculty_name || 'TBA',
                    section: _currentSectionLabel() || `${prog} ${yl}`, room: c.room || 'TBA',
                }));
                return;
            }
        }
    }

    if (window.currentEditSession) {
        const oldRoom   = window.currentEditSession.roomname || window.currentEditSession.room;
        const oldFacStr = (window.currentEditSession.instructor || '').split(',')[0].trim();
        const oldDay    = window.currentEditSession.daydesc || window.currentEditSession.day;
        const oldStart  = timeSlots[window.currentEditSession.starttimeid - 1];
        const oldEnd    = timeSlots[window.currentEditSession.endtimeid - 1];

        const isRoomChanged = roomName !== oldRoom;
        const isFacChanged  = oldFacStr && !facName.includes(oldFacStr);
        const isTimeChanged = dayVal !== oldDay || startVal !== oldStart || endVal !== oldEnd;

        if (!isRoomChanged && !isFacChanged && !isTimeChanged) {
            await showNochangeModal();
            return;
        }

        if (!confirm("Are you sure you want to apply these changes?")) return;

        if (window.currentEditSession.isLocal) {
            pendingManualSchedule = pendingManualSchedule.filter(c => c.temp_id !== window.currentEditSession.temp_id);
        } else {
            // Scope hide to THIS section's versionid so other merged sections stay visible
            const vid = window.currentEditSession.versionid;
            if (vid) {
                hiddenDbSchedules.add(`v:${vid}`);
            } else {
                hiddenDbSchedules.add(`${window.currentEditSession.subjectcode}_${window.currentEditSession.daydesc}_${window.currentEditSession.starttimeid}`);
            }
        }
    }

    const newClass = {
        temp_id:          "DRAFT_" + Date.now(),
        ay, sem,
        subject_code:     subjSel.value,
        subject_name:     subjSel.options[subjSel.selectedIndex].text,
        faculty_id:       facVal,
        instructor:       facName,
        room_id:          roomVal,
        room:             roomName,
        day:              dayVal,
        days:             dayVal.substring(0, 3).toUpperCase(),
        days_list:        [dayVal],
        start_time:       startVal,
        end_time:         endVal,
        time:             `${startVal} - ${endVal}`,
        course:           prog,
        year_level:       yl,
        sectionname:      document.getElementById('bc-sect-text')?.textContent?.trim() || '',
        units:            _subjInfo ? _subjInfo.total_hours : 3,
        total_subject_hrs: _subjInfo ? parseFloat(_subjInfo.total_hours || 0) : 0
    };

    pendingManualSchedule.push(newClass);
    unlockFormFields();
    updateHoursProgressNote();
    if (currentMode === 'program') {
        renderProgramTimetable();
    } else {
        renderGrid(newClass.room_id, formAyFilter(), formSemFilter());
    }
}

// A click that just misses a pill's small × (aimed at delete) must not open that schedule.
function _nearPillDropBtn(pill, e) {
    const b = pill && pill.querySelector('.pill-drop-btn');
    if (!b || e.clientX == null) return false;
    const r = b.getBoundingClientRect(), pad = 14;
    return e.clientX >= r.left - pad && e.clientX <= r.right + pad &&
           e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
}

/* ── Two-step session deletion (works for local pending AND saved DB sessions) ── */
window._dropSession = async function(sessDataEncoded, event) {
    event.stopPropagation();
    if (event.preventDefault) event.preventDefault();
    // Deleting a pill with its × must never open that pill's subject (the user may be
    // mid-edit on another subject in the right panel). handlePillClick ignores clicks while
    // a drop is in progress and for a short grace period after it (see _pillDropGuardActive).
    window._pillDropInProgress = true;
    window._pillDropBusyUntil  = Date.now() + 1500;
    try {
        return await _dropSessionImpl(sessDataEncoded);
    } finally {
        window._pillDropInProgress = false;
        window._pillDropBusyUntil  = Date.now() + 800;
    }
};

function _pillDropGuardActive() {
    return !!window._pillDropInProgress || Date.now() < (window._pillDropBusyUntil || 0);
}

async function _dropSessionImpl(sessDataEncoded) {
    let sd;
    try { sd = JSON.parse(decodeURIComponent(sessDataEncoded)); } catch(e) { return; }

    // For merged pills: if the delete target has no context match and there are multiple
    // versionids, ask whether to remove just this section or the entire merged group.
    const _allVids = (sd._allVersionIds || []).filter(Boolean);
    const _isMergedPill = _allVids.length > 1;
    let _deleteAllVids = false;

    if (_isMergedPill && !sd.versionid) {
        // No specific context match found — ask user what to do
        const _doAll = await (typeof showConfirmModal === 'function'
            ? showConfirmModal(
                `This is a merged class with ${_allVids.length} sections.\n\nDelete ALL merged sections, or cancel and delete from each section's workspace individually?`,
                'Merged Class Delete'
              )
            : Promise.resolve(window.confirm('Delete all merged sections?')));
        if (!_doAll) return;
        _deleteAllVids = true;
    }

    // Step 1
    const _isPub = String(sd.status || '').toLowerCase() === 'published';
    const ok1 = await (typeof showConfirmModal === 'function'
        ? showConfirmModal(`You are about to delete this schedule:\n\n${sd.label}` +
            (_isPub ? '\n\nThis slice is PUBLISHED — deleting it updates the live published schedule right away.' : ''),
            'Delete Schedule')
        : Promise.resolve(window.confirm(`You are about to delete:\n${sd.label}`)));
    if (!ok1) return;


    // A subject's schedule can be split across multiple schedule_version rows (e.g. a
    // lecture slot in one room and a lab slot in another). Room View's grid only shows
    // pills for the currently selected room, so a sibling row in a different room stays
    // invisible and undeleted here — it then trips the save-time "section already has
    // this subject" conflict check, forcing a second trip through Program View just to
    // find and delete it. Look up siblings via the same subject-scoped endpoint the
    // ts-row panel uses (not room-filtered) and offer to remove them together.
    let _siblingVids = [];
    let _siblingRoomIds = [];
    if (sd.subjectcode && !_isMergedPill) {
        try {
            const _sAy   = document.getElementById('sel_ay')?.value   || '';
            const _sSem  = document.getElementById('sel_sem')?.value  || '';
            const _sProg = document.getElementById('sel_prog')?.value || '';
            const _sYl   = document.getElementById('sel_year')?.value || '';
            const _sSect = document.getElementById('sel_section')?.value || '';
            if (_sAy && _sSem) {
                const _sibUrl = `/api/manual/existing_sessions?subject_code=${encodeURIComponent(sd.subjectcode)}`
                    + `&ay_id=${encodeURIComponent(_sAy)}&semester=${encodeURIComponent(_sSem)}`
                    + `&program=${encodeURIComponent(_sProg)}&year_level=${encodeURIComponent(_sYl)}`
                    + `&scheduler_mode=${_sm()}&section_id=${encodeURIComponent(_sSect)}`;
                const _sibResp = await fetch(_sibUrl).then(r => r.json());
                if (_sibResp.success) {
                    const _seen = new Set();
                    (_sibResp.sessions || []).forEach(s => {
                        const vid = s.versionid;
                        if (!vid) return;
                        if (String(vid) === String(sd.versionid)) return;
                        if (window._deletedVersionIds?.has(String(vid))) return;
                        if (!_seen.has(String(vid))) _siblingRoomIds.push(s.roomid || null);
                        _seen.add(String(vid));
                    });
                    _siblingVids = Array.from(_seen);
                }
            }
        } catch(e) { /* non-fatal — proceed with single-session delete */ }
    }

    let _deleteSiblingsToo = false;
    if (_siblingVids.length > 0) {
        _deleteSiblingsToo = await (typeof showConfirmModal === 'function'
            ? showConfirmModal(
                `${sd.subjectcode} has ${_siblingVids.length} other schedule session(s) for this section `
                + `(possibly in a different room) that won't show up in this view. Leaving them behind will `
                + `block saving. Delete those too along with this one?`,
                'Delete Related Sessions'
              )
            : Promise.resolve(window.confirm(`Also delete ${_siblingVids.length} related session(s) for ${sd.subjectcode}?`)));
    }

    // Determine which versionids to delete
    const _vidsToDelete = _deleteAllVids
        ? _allVids
        : (sd.versionid ? [sd.versionid, ...(_deleteSiblingsToo ? _siblingVids : [])] : []);

    // A pill without its versionid (carried over from Schedule Generation, or rebuilt from
    // memory) may still be a SAVED Draft — let the server find it by section + subject +
    // day + start (dbKey = CODE_Day_startIdx). It used to be only removed from the board,
    // so the Draft stayed: still blocking the faculty and listed as a Pending Assignment.
    if (!_vidsToDelete.length && !sd.versionid && !_isMergedPill && sd.dbKey && sd.subjectcode) {
        const _k = String(sd.dbKey).split('_');
        const _ident = {
            section_id:   document.getElementById('sel_section')?.value || '',
            subject_code: sd.subjectcode,
            daydesc:      _k[_k.length - 2] || '',
            starttimeid:  _k[_k.length - 1] || '',
            ay_id:        document.getElementById('sel_ay')?.value  || '',
            semester:     document.getElementById('sel_sem')?.value || '',
        };
        if (Object.values(_ident).every(v => v !== '' && v != null)) {
            try {
                const resp = await fetch('/api/schedule/delete_session', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(_ident)
                });
                const data = await resp.json();
                if (!data.success) {
                    if (typeof showValidationModal === 'function')
                        await showValidationModal('Delete Failed', data.error || 'Could not delete session.');
                    return;
                }
                if (data.version_id && data.whole_version_deleted !== false) {
                    if (window._deletedVersionIds) window._deletedVersionIds.add(String(data.version_id));
                    hiddenDbSchedules.add(`v:${data.version_id}`);
                }
            } catch (e) {
                if (typeof showValidationModal === 'function')
                    await showValidationModal('Connection Error', 'Could not reach the server.');
                return;
            }
        }
    }

    // Call DELETE API for each versionid
    if (_vidsToDelete.length > 0) {
        try {
            for (const vid of _vidsToDelete) {
                const resp = await fetch('/api/schedule/delete_session', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ version_id: vid })
                });
                const data = await resp.json();
                if (!data.success) {
                    // Live Published slice: already double-confirmed above — republish its
                    // subject without it (see _deletePublishedSlice).
                    if (data.code === 'PUBLISHED_IMMUTABLE') {
                        if (await _deletePublishedSlice(sd, vid, _vidsToDelete)) await _afterPublishedDelete(sd);
                        return;
                    }
                    if (typeof showValidationModal === 'function')
                        await showValidationModal('Delete Failed', data.error || 'Could not delete session.');
                    return;
                }
                // Track each deleted version so it won't be reloaded into slices this session
                if (window._deletedVersionIds) window._deletedVersionIds.add(String(vid));
                // Hide each deleted version from the grid immediately
                hiddenDbSchedules.add(`v:${vid}`);
            }
            // After all deletions, clear the curriculum guide badge for this subject
            const _deletedCode = sd.subjectcode || (sd.dbKey || '').split('_')[0] || null;
            if (_deletedCode) {
                const _opt = Array.from(document.getElementById('sel_subj')?.options || [])
                    .find(o => o.value === _deletedCode || (o.value || '').toUpperCase() === _deletedCode.toUpperCase());
                if (_opt) { _opt.dataset.savedStatus = ''; _opt.dataset.dbScheduled = '0'; }
                const _card = document.querySelector(`.subj-item[data-code="${_deletedCode}"]`);
                if (_card) {
                    const _badge = _card.querySelector('.subj-badge');
                    if (_badge) _badge.remove();
                    const _txt = _card.querySelector('.subj-hrs-text');
                    if (_txt) _txt.textContent = `0/${_opt ? (_opt.dataset.hours || '?') : '?'}h`;
                    const _fill = _card.querySelector('.subj-hrs-fill');
                    if (_fill) { _fill.style.width = '0%'; _fill.className = 'subj-hrs-fill incomplete'; }
                }
            }
        } catch(e) {
            if (typeof showValidationModal === 'function')
                await showValidationModal('Connection Error', 'Could not reach the server.');
            return;
        }
    }

    // Remove from pendingManualSchedule if it was a local entry
    if (sd.temp_id) {
        // Only the schedule goes: when this was the subject's last unsaved slice, its faculty
        // stays as the subject's assignment (shown again when the subject is reopened), the
        // same as the server keeps it for a deleted saved schedule.
        const _gone = pendingManualSchedule.find(c => c.temp_id === sd.temp_id);
        const _gCode = String(_gone?.subject_code || '').toUpperCase();
        if (_gone && _gCode && _gone.faculty_id && String(_gone.faculty_id).toUpperCase() !== 'TBA' &&
                typeof _subjectFacultyAssignments !== 'undefined' && !_subjectFacultyAssignments[_gCode] &&
                !pendingManualSchedule.some(c => c.temp_id !== sd.temp_id && c.ay === _gone.ay && c.sem === _gone.sem &&
                    String(c.subject_code || '').toUpperCase() === _gCode)) {
            _subjectFacultyAssignments[_gCode] = { id: _gone.faculty_id, name: _gone.instructor || '' };
        }
        pendingManualSchedule = pendingManualSchedule.filter(c => c.temp_id !== sd.temp_id);
        if (window.currentEditSession && window.currentEditSession.temp_id === sd.temp_id) unlockFormFields();
    }

    // Mask only this section's DB row — scope by versionid to keep merged sections visible
    // For local-only (no versionid) drops, still hide by dbKey
    if (_vidsToDelete.length === 0 && sd.dbKey) {
        hiddenDbSchedules.add(sd.dbKey);
    }

    // Remove matching time-slice rows (covers all deleted versionids + temp_id)
    const _deletedVidSet = new Set(_vidsToDelete.map(String));
    document.querySelectorAll('.ts-row').forEach(row => {
        try {
            const parsed = JSON.parse(row.dataset.existingJson || '{}');
            if ((parsed._localTempId && parsed._localTempId === sd.temp_id) ||
                (parsed.versionid && _deletedVidSet.has(String(parsed.versionid)))) {
                row.remove();
            }
        } catch(e) {}
    });
    // An unsaved slice (new, or a duplicate) is tied to its pill only by its preview entry
    // PREVIEW_<row id> — it has no existingJson, so the loop above never matched it and the
    // slice stayed in the panel after its pill was deleted on the calendar.
    const _pvMatch = /^PREVIEW_(.+)$/.exec(String(sd.temp_id || ''));
    if (_pvMatch) {
        const _pvRow = document.getElementById(`ts-row-${_pvMatch[1]}`);
        if (_pvRow && !_pvRow.dataset.existingJson) {
            const _pvId = parseInt(_pvMatch[1]);
            if (typeof _activeSliceId !== 'undefined' && String(_activeSliceId) === String(_pvMatch[1])) _activeSliceId = null;
            if (typeof _dirtySliceIds !== 'undefined') _dirtySliceIds.delete(_pvId);
            _pvRow.remove();
        }
    }
    if (typeof _renumberSlices === 'function') _renumberSlices();
    if (typeof _dropOrphanDupTags === 'function') _dropOrphanDupTags();
    // Hours shown in the panel / subject card follow the removal right away.
    {
        const _dAy = document.getElementById('sel_ay')?.value || '', _dSem = document.getElementById('sel_sem')?.value || '';
        if (typeof _currentSubjectCode !== 'undefined' && _currentSubjectCode && _dAy && _dSem &&
                typeof _updateUnitProgress === 'function') {
            const _dm = (typeof _subjectMeta !== 'undefined' && _subjectMeta[_currentSubjectCode]) || {};
            _updateUnitProgress(_currentSubjectCode, _dAy, _dSem, _dm.units || 0, _dm.total_hours || 0);
        }
        if (typeof _syncSubjectCardBars === 'function') _syncSubjectCardBars();
    }

    const currentRoom = _viewedRoomId();
    if (currentMode === 'program') renderProgramTimetable();
    else renderGrid(currentRoom, formAyFilter(), formSemFilter());

    if (typeof _updateSubjectList === 'function') await _updateSubjectList();
    if (typeof _refreshFlIfVisible === 'function') _refreshFlIfVisible();
    _refreshCurrentFacUnitDisplay();

    // Same staleness problem removeTimeSlot already guards against: window._roomDbCache
    // (drives the Add Schedule panel's room-conflict dimming) is normally only refreshed by
    // renderGrid, which Program View never calls — so deleting a pill there left the freed
    // room/slot still showing as occupied/conflicting until a full page reload. Invalidate
    // it directly here so a resolved conflict clears immediately regardless of active view.
    const _freedRoomIds = new Set([sd.room_id || currentRoom]);
    if (_deleteSiblingsToo) _siblingRoomIds.forEach(rid => { if (rid) _freedRoomIds.add(String(rid)); });
    const _frAy  = formAyFilter();
    const _frSem = formSemFilter();
    _freedRoomIds.forEach(_freedRoomId => {
        if (!_freedRoomId || _freedRoomId === 'TBA') return;
        if (typeof window._roomDbCache !== 'undefined') delete window._roomDbCache[`${_freedRoomId}|${_frAy}|${_frSem}`];
        if (typeof _prefetchRoomOccupancy === 'function') _prefetchRoomOccupancy(_freedRoomId, _frAy, _frSem).catch(() => {});
    });
    if (typeof window._roomsByDayCache !== 'undefined') window._roomsByDayCache = {};
    document.querySelectorAll('.ts-row').forEach(row => {
        const rId = parseInt(row.id.replace('ts-row-', ''));
        if (!isNaN(rId) && typeof _applyRoomAvailabilityFilter === 'function') _applyRoomAvailabilityFilter(rId);
    });
};

// A Published slice is never deleted in place: the live schedule only changes through
// Publish. After the two delete confirmations, republish its subject WITHOUT that slice —
// or remove the subject from the live schedule when it was its last slice — through the
// same /api/schedule/approve gates a normal Publish uses (validation, Local Scheduler
// impact). Returns true once the live schedule no longer has the slice.
async function _deletePublishedSlice(sd, vid, alsoVids = []) {
    const enc  = encodeURIComponent;
    const up   = v => String(v || '').trim().toUpperCase();
    const ay   = formAyFilter(), sem = formSemFilter();
    const prog = document.getElementById('sel_prog')?.value || '';
    const yl   = document.getElementById('sel_year')?.value || '';
    const sect = document.getElementById('sel_section')?.value || '';
    const code = up(sd.subjectcode || String(sd.dbKey || '').split('_')[0]);
    if (!(ay && sem && prog && yl && sect && code)) {
        await showValidationModal('Delete Failed',
            'Select the Academic Year, Semester, Program, Year Level and Section first.');
        return false;
    }
    if (window._approveInFlight) {
        await showValidationModal('Still Publishing',
            'Another publish is still being processed. Please try again in a moment.');
        return false;
    }
    window._approveInFlight = true;
    try {
        const q = `program=${enc(prog)}&year_level=${enc(yl)}&ay_id=${enc(ay)}&sem=${enc(sem)}&section_id=${enc(sect)}`;
        const [pub, drafts] = await Promise.all([
            _approveFetch(`/api/schedule/draft_sessions?${q}&status=published`).then(r => r.json()),
            _approveFetch(`/api/schedule/draft_sessions?${q}`).then(r => r.json()),
        ]);
        if (!pub.success) throw new Error(pub.error || 'lookup failed');
        // A pending removal of the whole subject is its own Draft — finish that first.
        if ((drafts.removed_subjects || []).map(up).includes(code)) {
            await showValidationModal('Delete Failed',
                `${code} has a saved removal waiting to be published. Publish it (or undo it) first.`);
            return false;
        }
        const k = String(sd.dbKey || '').split('_');
        const day = k.length >= 3 ? k[k.length - 2] : '', start = k.length >= 3 ? k[k.length - 1] : '';
        const live = (pub.sessions || []).filter(s => up(s.subject_code) === code);
        const isTarget = s => String(s.versionid) === String(vid) &&
            (!day || (s.daydesc === day && String(s.starttimeid) === String(start)));
        let remaining = live.filter(s => !isTarget(s));
        if (remaining.length === live.length) remaining = live.filter(s => String(s.versionid) !== String(vid));
        // Related sessions the user also chose to delete ("Delete Related Sessions").
        const _also = new Set((alsoVids || []).map(String).filter(v => v !== String(vid)));
        remaining = remaining.filter(s => !_also.has(String(s.versionid)));
        const removed = remaining.length ? [] : [code];
        // The subject's Draft slices stay Draft through this republish — Publish retires a
        // Draft slice only when a published row has its day + start (_consume_published_drafts).
        // A Draft is a full working copy, so most of those are plain copies of the Published
        // slice (nothing lost). The one case to stop is a Draft slice on the same day + start
        // as a Published slice that stays but with a different end, room or faculty — an
        // unpublished edit of it, which republishing would retire.
        const _slot = s => `${s.daydesc || s.day || ''}|${s.starttimeid || ''}`;
        const _same = (a, b) => String(a ?? '') === String(b ?? '');
        const _kept = new Map(remaining.map(s => [_slot(s), s]));
        const _clash = (drafts.sessions || []).filter(s => {
            if (up(s.subject_code) !== code) return false;
            const k = _kept.get(_slot(s));
            return !!k && !(_same(k.endtimeid, s.endtimeid) && _same(k.room_id, s.room_id) && _same(k.faculty_id, s.faculty_id));
        });
        if (_clash.length) {
            await showValidationModal('Delete Failed',
                `${code} has an unpublished Draft change on ${_clash.map(s => s.daydesc || s.day).join(', ')} — ` +
                'deleting this slice now would undo that change. Approve or delete that Draft first, then delete this slice.');
            return false;
        }

        const ok = await _confirmLocalRepublishImpact(remaining, prog, yl, ay, sem, sect, removed);
        if (!ok) return false;
        const res = await _approveFetch('/api/schedule/approve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                schedule_data: remaining, removed_subjects: removed, override: true,
                context: { program: prog, yearLevel: parseInt(yl), term: sem, acadYear: ay, sectionId: sect },
            }),
        }, 120000);
        let data;
        try { data = await res.json(); }
        catch (_pe) { data = { success: false, error: `Server error (HTTP ${res.status}). Nothing was deleted.` }; }
        if (!data.success) {
            if (data.violations && data.violations.length && typeof _showFirstViolation === 'function') {
                await _showFirstViolation(data.violations, {
                    title: 'Cannot Delete',
                    intro: 'The published schedule could not be updated without this slice:' });
            } else {
                await showValidationModal('Delete Failed', data.error || 'The published schedule could not be updated.');
            }
            return false;
        }
        return true;
    } catch (e) {
        await showValidationModal('Connection Error', e && e.name === 'AbortError'
            ? 'The server took too long to respond. The published schedule is unchanged; please try again.'
            : 'Could not reach the server. Nothing was deleted.');
        return false;
    } finally {
        window._approveInFlight = false;
    }
}

// After _deletePublishedSlice: the section got a new Published snapshot (new ids), so
// reload the editor from the server — same refresh a successful Publish does.
async function _afterPublishedDelete(sd) {
    const ay = formAyFilter(), sem = formSemFilter();
    const code = String(sd.subjectcode || String(sd.dbKey || '').split('_')[0]).toUpperCase();
    pendingManualSchedule = pendingManualSchedule.filter(c => !(c.ay === ay && c.sem === sem && (
        String(c.subject_code || c.subjectcode || '').toUpperCase() === code ||
        (c.fromExisting && String(c.status || '').toLowerCase() === 'published'))));
    _rebuildHiddenDbSchedules();
    _invalidateOccupancyCaches(ay, sem);
    const prog = document.getElementById('sel_prog')?.value || '';
    const yl   = document.getElementById('sel_year')?.value || '';
    const sect = document.getElementById('sel_section')?.value || '';
    const cur  = document.getElementById('sel_subj')?.value || '';
    // Only the deleted subject's panel is reloaded — another open subject may hold unsaved slices.
    if (cur && cur.toUpperCase() === code) {
        try {
            const r = await _approveFetch(`/api/manual/existing_sessions?subject_code=${encodeURIComponent(cur)}&program=${encodeURIComponent(prog)}&year_level=${encodeURIComponent(yl)}&ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&scheduler_mode=${_sm()}&section_id=${encodeURIComponent(sect)}`);
            const d = await r.json();
            if (d.success && d.sessions && d.sessions.length && typeof _loadExistingSessionsIntoSlices === 'function') {
                await _loadExistingSessionsIntoSlices(d.sessions);
            } else {
                document.getElementById('time-slots-container').innerHTML = '';
                if (typeof addNewTimeSlot === 'function') addNewTimeSlot('', '', '', '', '', true);
            }
        } catch (e) { /* the grid below still reflects the server */ }
    }
    if (typeof _updateSubjectList === 'function') await _updateSubjectList();
    if (currentMode === 'program') renderProgramTimetable();
    else renderGrid(_viewedRoomId(), ay, sem);
    if (typeof _refreshFlIfVisible === 'function') _refreshFlIfVisible();
    _refreshCurrentFacUnitDisplay();
    await _notifyDone('Schedule Deleted', 'The published schedule was updated.');
}

// Recomputes the right-panel "Max/Assigned/Remaining" stats for whichever faculty is
// currently active (locked for this subject, or selected in the dropdown). Deleting a
// pending assignment changes pendingManualSchedule, which _updateFacultyUnitDisplay factors
// into its pending-units total — without this the stats panel stays stale until the faculty
// is re-selected or the page is reloaded.
function _refreshCurrentFacUnitDisplay() {
    if (typeof _updateFacultyUnitDisplay !== 'function') return;
    const facId = _lockedFacultyId || document.getElementById('sel_faculty')?.value || '';
    if (facId) _updateFacultyUnitDisplay(facId);
}

window.dropLocalClass = function(tempId, event) {
    event.stopPropagation();
    // Delegate to _dropSession for new (unsaved) local sessions — no versionid needed
    const sess = pendingManualSchedule.find(c => c.temp_id === tempId);
    if (sess) {
        const label = `${sess.subject_code} on ${sess.day} at ${sess.start_time} – ${sess.end_time} in ${sess.room || 'TBA'}`;
        const sd = encodeURIComponent(JSON.stringify({ temp_id: tempId, versionid: null, dbKey: null, label, room_id: sess.room_id || null }));
        window._dropSession(sd, event);
        return;
    }
    // Fallback: direct removal (no DB record)
    pendingManualSchedule = pendingManualSchedule.filter(c => c.temp_id !== tempId);
    if (window.currentEditSession && window.currentEditSession.temp_id === tempId) unlockFormFields();

    // Remove the corresponding time slice row
    document.querySelectorAll('.ts-row').forEach(row => {
        try {
            if (row.dataset.existingJson) {
                const parsed = JSON.parse(row.dataset.existingJson);
                if (parsed._localTempId === tempId) { row.remove(); return; }
            }
            // Rows added via confirmAndPlace store temp_id directly
            if (row.dataset.tempId === tempId) row.remove();
        } catch(e) {}
    });

    const _dlcRoom = _viewedRoomId();
    if (currentMode === 'program') {
        renderProgramTimetable();
    } else {
        renderGrid(_dlcRoom, formAyFilter(), formSemFilter());
    }
    _refreshCurrentFacUnitDisplay();

    // Same room-occupancy cache staleness fix as _dropSession (see comment there) — Program
    // View never calls renderGrid, which is normally what refreshes this cache.
    if (_dlcRoom && _dlcRoom !== 'TBA') {
        const _dlcAy  = formAyFilter();
        const _dlcSem = formSemFilter();
        if (typeof window._roomDbCache !== 'undefined') delete window._roomDbCache[`${_dlcRoom}|${_dlcAy}|${_dlcSem}`];
        if (typeof _prefetchRoomOccupancy === 'function') _prefetchRoomOccupancy(_dlcRoom, _dlcAy, _dlcSem).catch(() => {});
    }
    if (typeof window._roomsByDayCache !== 'undefined') window._roomsByDayCache = {};
    document.querySelectorAll('.ts-row').forEach(row => {
        const rId = parseInt(row.id.replace('ts-row-', ''));
        if (!isNaN(rId) && typeof _applyRoomAvailabilityFilter === 'function') _applyRoomAvailabilityFilter(rId);
    });
};

function resetFormState() {
    document.getElementById('sel_subj').value = '';
    document.getElementById('sel_faculty').value = '';
    document.getElementById('fac_display_name').value = '';
    document.getElementById('fac_trigger_text').textContent = '-Select Faculty-';
    _hasExistingSchedule = false;
    _pendingExistingSessions = [];
    _subjInfo = null;
    _facInfo = null;
    _facLoadData = null;
    _splitMode = null;
    updateSundayOption();
    updateHoursProgressNote();
    unlockFormFields();
    hiddenDbSchedules.clear();
    if (typeof pendingManualSchedule !== 'undefined') {
        pendingManualSchedule = pendingManualSchedule.filter(c => !c.fromExisting);
    }
    updateSummary();
    if (typeof _updateFacultyUnitDisplay === 'function') _updateFacultyUnitDisplay(null);
    if (typeof _updateWorkflowBar === 'function') _updateWorkflowBar();
}

// btnManualSaveDraft removed from HTML — guard kept for safety
const _btnSaveDraftCenter = document.getElementById('btnManualSaveDraft');
if (_btnSaveDraftCenter) {
    _btnSaveDraftCenter.addEventListener('click', async () => {
        if (typeof window._triggerSaveDraft === 'function') await window._triggerSaveDraft();
    });
}

document.getElementById('btnManualApprove').addEventListener('click', () => window._runManualApprove());

// Publishes the current subject's pending/saved Draft sessions. Normally this is the
// manual "APPROVE SCHEDULE" button flow (asks which slices to publish, confirms before
// replacing an existing Published schedule). Pass { auto: true } to run it unattended —
// used by the faculty-reassignment flow so a reassignment on an already-Published subject
// goes live immediately instead of sitting as an unapproved Draft (see _triggerSaveDraft).
window._runManualApprove = async function(opts = {}) {
    // HC16 group model, fail-closed: no Publish while the open subject's Merge Group details
    // are unavailable or still loading (never applies under the legacy model).
    if (typeof _mgGuardSave === 'function' && await _mgGuardSave('publish')) return false;
    // Guard against double-invocation. The button is only disabled further down (once the
    // publish slice-selection modal has already been resolved), so a fast double-click — or
    // the button click firing while an auto-mode call from faculty reassignment is still in
    // flight — used to spawn two concurrent runs that both read/mutate the same
    // pendingManualSchedule array and the shared sel_day/sel_start_time/etc. globals and DOM
    // ts-rows at once. That race corrupted shared state: slices silently went missing from
    // what got published, and re-approving afterward showed progressively fewer slices,
    // recoverable only with a full page reload.
    if (window._approveInFlight) {
        // Never a silent no-op: say why nothing happened (unless a dialog of this
        // approval is already on screen and waiting for the user).
        if (!opts.auto && !_approveDialogOpen()) {
            await showValidationModal('Still Publishing',
                'The previous Approve is still being processed. Please wait a moment and try again.');
        }
        return false;
    }
    window._approveInFlight = true;
    // Client-side transaction: approval temporarily promotes slice rows into
    // pendingManualSchedule (removing/re-creating mirrors) before the server decides.
    // Anything but a confirmed publish (violations, declined replace, error, network,
    // cancelled slice picker, local validation failure) restores the exact prior state,
    // so the Published baseline and the user's proposed edits stay as they were and
    // can still be corrected and re-approved.
    const snapshot = _snapshotApproveState();
    let published = false;
    try {
        published = (await window._runManualApproveImpl(opts)) === true;
        return published;
    } finally {
        if (!published) _restoreApproveState(snapshot);
        window._approveInFlight = false;
    }
};

// A dialog of the Approve flow (validation, confirm, slice picker, Local impact, merge notice)
// is open and waiting for the user.
function _approveDialogOpen() {
    return !!document.querySelector('#validationModal.active, #confirmModal.active, ' +
        '#localImpactModal.open, .merge-notice-overlay, .publish-select-overlay');
}

// fetch that gives up after `ms` — every request awaited while Approve holds its in-flight
// guard must end, or a stalled one would keep the button dead until a reload.
function _approveFetch(url, opts = {}, ms = 30000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    return fetch(url, { ...opts, signal: ctl.signal }).finally(() => clearTimeout(t));
}

function _snapshotApproveState() {
    return {
        pending: pendingManualSchedule.map(c => ({
            ...c,
            days_list: Array.isArray(c.days_list) ? [...c.days_list] : c.days_list,
            _loaded: c._loaded ? { ...c._loaded } : c._loaded,
        })),
        hidden: new Set(hiddenDbSchedules),
        editSession: window.currentEditSession,
    };
}

function _restoreApproveState(snap) {
    pendingManualSchedule = snap.pending;
    hiddenDbSchedules = snap.hidden;
    window.currentEditSession = snap.editSession;
    try {
        if (currentMode === 'program') {
            if (typeof renderProgramTimetable === 'function') renderProgramTimetable();
        } else if (typeof renderGrid === 'function') {
            renderGrid(_viewedRoomId(), formAyFilter(), formSemFilter());
        }
    } catch (e) { /* repaint is best-effort; state is already restored */ }
}

// Before an Official publish: list the section's active Local Arrangement sessions and
// what publishing does to each. Returns true to continue, false if the user cancels.
//   • same      — the Official slot being published equals the Local one: it simply
//                 becomes Official, so the Local copy is no longer needed.
//   • different — this publish changes the subject differently: the Local move was based
//                 on the Official slot before this change, so it is removed.
//   • other     — subject not in this publish: still removed (the whole section's Official
//                 snapshot is republished); re-create it in Local Scheduler if needed.
async function _confirmLocalRepublishImpact(selectedDrafts, prog, yl, ay, sem, sectionId, removedSubjects = []) {
    if (!sectionId) return true;
    let sessions = [];
    try {
        const r = await _approveFetch(`/api/schedule/local_republish_impact?program=${encodeURIComponent(prog)}` +
            `&year_level=${encodeURIComponent(yl)}&ay_id=${encodeURIComponent(ay)}` +
            `&sem=${encodeURIComponent(sem)}&section_id=${encodeURIComponent(sectionId)}`);
        const d = await r.json();
        if (!d.success) throw new Error(d.error || 'lookup failed');
        sessions = d.sessions || [];
        var officialNow = d.official || {};
    } catch (e) {
        // Can't tell what would be archived — ask rather than publish blind.
        return await showConfirmModal(
            'Could not check whether this section has Local Scheduler arrangements.\n\n' +
            'If it does, publishing will archive them. Publish anyway?',
            'Local Scheduler Arrangements');
    }
    if (!sessions.length) return true;

    const norm = v => String(v || '').trim().toUpperCase();
    const pubBySubj = new Map();
    (selectedDrafts || []).forEach(c => {
        const code = norm(c.subject_code || c.subjectcode);
        if (!pubBySubj.has(code)) pubBySubj.set(code, []);
        pubBySubj.get(code).push(c);
    });
    // Same rule as the server (_plan_local_for_official_republish): removal is per SUBJECT —
    // only Local sessions of subjects this publish changes (published or removed) are
    // removed; every other Local adjustment in the section is kept (re-linked to the new
    // Official snapshot). Nothing affected → no prompt.
    // A subject published exactly as its current Official (e.g. unchanged in a restored
    // revision) keeps its Local adjustment — same key as the server's _official_slot_key.
    const hm = t => {
        const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i);
        if (!m) return String(t || '').trim().slice(0, 5);
        let h = +m[1];
        if (m[3]) { const pm = m[3].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
        return `${String(h).padStart(2, '0')}:${m[2]}`;
    };
    const blank = v => { const t = String(v ?? '').trim(); return ['', 'TBA', 'NONE', 'NULL', 'UNDEFINED'].includes(t.toUpperCase()) ? '' : t; };
    const title = v => String(v || '').trim().toLowerCase().replace(/\b\w/g, ch => ch.toUpperCase());
    const keysOf = list => list.flatMap(c => ((c.days_list && c.days_list.length) ? c.days_list : [c.daydesc || c.day]).map(dy =>
        [title(dy), hm(c.start_time), hm(c.end_time), blank(c.roomid ?? c.room_id),
         blank(c.employeenumber ?? c.faculty_id)].join('|'))).sort();
    for (const [code, list] of pubBySubj) {
        const now = (officialNow[code] || []).slice().sort();
        if (now.length && JSON.stringify(now) === JSON.stringify(keysOf(list))) pubBySubj.delete(code);
    }
    const affectedCodes = new Set([...pubBySubj.keys(), ...(removedSubjects || []).map(norm)]);
    sessions = sessions.filter(s => affectedCodes.has(norm(s.subjectcode)));
    if (!sessions.length) return true;

    // One row per Local session: what is removed and the Official slot the class goes back to.
    //   • subject in this publish → back to the slot(s) being published now
    //     (same as the Local slot → it simply becomes Official, nothing moves)
    //   • subject not in this publish → back to its current Official slot
    const rows = sessions.map(s => {
        const code = norm(s.subjectcode);
        const pubs = pubBySubj.get(code);
        const sameAsPublish = !!pubs && pubs.some(c =>
            (c.day || c.daydesc) === s.daydesc &&
            norm(c.start_time) === norm(s.start_time) && norm(c.end_time) === norm(s.end_time) &&
            String(c.room_id ?? c.roomid ?? '') === String(s.roomid ?? ''));
        const backTo = pubs
            ? pubs.map(c => ({ day: c.day || c.daydesc, start: c.start_time, end: c.end_time,
                               room: c.room || c.roomname || '' }))
            : (s.official_day ? [{ day: s.official_day, start: s.official_start, end: s.official_end,
                                   room: s.official_roomname || '' }] : []);
        return { code, name: s.subjectname || '', day: s.daydesc, start: s.start_time, end: s.end_time,
                 room: s.roomname || '', draft: s.status === 'Draft', sameAsPublish, inPublish: !!pubs, backTo };
    });

    const ok = await _showLocalImpactModal(rows);
    // 'confirmed' = the user explicitly agreed to publish here (no second prompt needed).
    return ok ? 'confirmed' : false;
}

// Styled confirmation for _confirmLocalRepublishImpact. Resolves true (Yes, Publish) / false.
function _showLocalImpactModal(rows) {
    return new Promise(resolve => {
        const esc = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const when = (d, s, e) => `${esc(d)}<br><span class="lim-time">${esc(s)} – ${esc(e)}</span>`;
        let el = document.getElementById('localImpactModal');
        if (!el) {
            el = document.createElement('div');
            el.id = 'localImpactModal';
            el.className = 'lim-overlay';
            document.body.appendChild(el);
        }
        const tableRows = rows.map(r => {
            const back = r.sameAsPublish
                ? `<div class="lim-back lim-back-same"><i class="fas fa-check"></i> Same as what you're publishing — it simply becomes Official</div>`
                : r.backTo.length
                    ? `<div class="lim-back"><i class="fas fa-rotate-left"></i> Back to Official: ` +
                      r.backTo.map(b => `${esc(b.day)} ${esc(b.start)} – ${esc(b.end)}${b.room ? ' · ' + esc(b.room) : ''}`).join('; ') +
                      `</div>`
                    : '';
            return `<tr>
                <td class="lim-code">${esc(r.code)}${r.draft ? '<span class="lim-draft">Local draft</span>' : ''}</td>
                <td>${esc(r.name || '—')}</td>
                <td>${when(r.day, r.start, r.end)}${back}</td>
                <td>${r.room ? `<span class="lim-room">${esc(r.room)}</span>` : '—'}</td>
            </tr>`;
        }).join('');
        el.innerHTML = `
            <div class="lim-box" role="dialog" aria-modal="true">
                <div class="lim-icon"><i class="fas fa-exclamation"></i></div>
                <h3 class="lim-title">LOCAL ARRANGEMENTS WILL BE REMOVED</h3>
                <p class="lim-sub">Some subjects you are publishing have Local Scheduler arrangements. They were based on the Official schedule before this change, so publishing will remove them.</p>

                <div class="lim-card lim-card-pink">
                    <div class="lim-card-icon"><i class="far fa-calendar"></i></div>
                    <div>
                        <div class="lim-card-title">What will happen?</div>
                        <ul class="lim-list">
                            <li>Only the Local adjustments listed below are removed. Every other Local adjustment in this section (other subjects) is <b>kept</b>.</li>
                            <li>Each class below goes <b>back to its Official schedule</b> — the one you are publishing now.</li>
                            <li>No class is deleted; only the Local adjustment is removed.</li>
                        </ul>
                    </div>
                </div>

                <div class="lim-card lim-card-white">
                    <div class="lim-card-head">
                        <div class="lim-card-icon"><i class="far fa-file-lines"></i></div>
                        <div>
                            <div class="lim-card-title">Local arrangements to be removed</div>
                            <div class="lim-card-note">Re-create these in the Local Scheduler if still needed.</div>
                        </div>
                    </div>
                    <div class="lim-table-wrap">
                        <table class="lim-table">
                            <thead><tr><th>Subject Code</th><th>Subject Description</th><th>Day &amp; Time</th><th>Room</th></tr></thead>
                            <tbody>${tableRows}</tbody>
                        </table>
                    </div>
                </div>

                <div class="lim-card lim-card-pink">
                    <div class="lim-card-icon lim-card-icon-solid"><i class="fas fa-question"></i></div>
                    <div>
                        <div class="lim-card-title">Continue publishing?</div>
                        <div class="lim-card-text">The Local arrangements listed above will be archived and these classes will follow their Official schedule.</div>
                    </div>
                </div>

                <div class="lim-actions">
                    <button type="button" class="lim-btn-cancel" data-act="cancel">Cancel</button>
                    <button type="button" class="lim-btn-ok" data-act="ok">Yes, Publish</button>
                </div>
            </div>`;
        const done = v => {
            el.classList.remove('open');
            document.removeEventListener('keydown', onKey);
            resolve(v);
        };
        const onKey = e => { if (e.key === 'Escape') done(false); };
        el.querySelector('[data-act="cancel"]').onclick = () => done(false);
        el.querySelector('[data-act="ok"]').onclick = () => done(true);
        el.onclick = e => { if (e.target === el) done(false); };
        document.addEventListener('keydown', onKey);
        el.classList.add('open');
    });
}

// Time Allotment slices that have SOME of Day / Start / End / Room filled but not all —
// [{label: 'Slice 2', missing: ['Day']}]. Completely blank slices are not listed.
function _partlyFilledSlices() {
    const out = [];
    document.querySelectorAll('.ts-row').forEach((row, i) => {
        const f = {
            Day:          row.querySelector('.ts-day-sel')?.value || '',
            'Start time': row.querySelector('.ts-start-hidden')?.value || '',
            'End time':   row.querySelector('.ts-end-hidden')?.value || '',
            Room:         row.querySelector('.ts-room-hidden')?.value || '',
        };
        const missing = Object.keys(f).filter(k => !f[k]);
        if (!missing.length || missing.length === 4) return;
        // Saved on a day this subject may no longer use (Settings → Restricted Day)?
        let savedDay = '';
        try { savedDay = JSON.parse(row.dataset.existingJson || '{}').daydesc || ''; } catch (e) {}
        const allowed = Array.from(row.querySelector('.ts-day-sel')?.options || []).map(o => o.value).filter(Boolean);
        if (!f.Day && savedDay && !allowed.includes(savedDay)) {
            missing[missing.indexOf('Day')] = `Day (it was saved on ${savedDay}, but only ` +
                `${allowed.join(' / ') || 'other days'} ${allowed.length === 1 ? 'is' : 'are'} allowed for this subject)`;
        }
        const label = (row.querySelector('.ts-row-num span')?.textContent || `Slice ${i + 1}`).trim();
        out.push({ label: label.charAt(0) + label.slice(1).toLowerCase(), missing });
    });
    return out;
}
window._partlyFilledSlices = _partlyFilledSlices;

// After a successful publish: reload the open subject's Time Slices from the DB so they
// show as Published (clean, not "new"). Never throws.
async function _refreshPanelAfterPublish(subjAtStart, prog, yl, ay, sem) {
    const currentSubj2 = document.getElementById('sel_subj').value;
    if (currentSubj2 !== subjAtStart) {
        // The user already switched to a different subject — that subject's panel was
        // loaded by _onSubjectClick. Refreshing from data scoped to the subject that was
        // just published would clobber it with stale leftovers.
        return;
    }
    if (!currentSubj2) { try { resetFormState(); } catch (e) {} return; }
    try {
        // Use existing_sessions (returns both Draft and Published with correct statuses)
        // so the editor immediately shows the correct Published/remaining-Draft state.
        const _sectId2 = document.getElementById('sel_section')?.value || '';
        const exResp2 = await _approveFetch(`/api/manual/existing_sessions?subject_code=${encodeURIComponent(currentSubj2)}&program=${encodeURIComponent(prog)}&year_level=${encodeURIComponent(yl)}&ay_id=${encodeURIComponent(ay)}&semester=${encodeURIComponent(sem)}&scheduler_mode=${_sm()}&section_id=${encodeURIComponent(_sectId2)}`);
        const exData2 = await exResp2.json();
        if (document.getElementById('sel_subj').value !== currentSubj2) return;
        if (exData2.success && exData2.sessions && exData2.sessions.length) {
            if (typeof _loadExistingSessionsIntoSlices === 'function') {
                await _loadExistingSessionsIntoSlices(exData2.sessions);
            }
        } else {
            document.getElementById('time-slots-container').innerHTML = '';
            if (typeof addNewTimeSlot === 'function') addNewTimeSlot('','','','','',true);
        }
    } catch (e) {
        document.getElementById('time-slots-container').innerHTML = '';
        if (typeof addNewTimeSlot === 'function') addNewTimeSlot('','','','','',true);
    }
}

window._runManualApproveImpl = async function(opts = {}) {
    const auto = !!opts.auto;
    const ay   = formAyFilter();
    const sem  = formSemFilter();
    const prog = document.getElementById('sel_prog').value;
    const yl   = document.getElementById('sel_year').value;

    if (!ay || !sem || !prog || !yl) {
        if (auto) return false;
        await showValidationModal('Missing Context', 'Please select Academic Year, Semester, Program, and Year Level before publishing.');
        return;
    }

    // A slice that is only partly filled in (e.g. no Day yet) is not publishable — and it
    // used to be skipped silently: the rest of the subject was published and that slice
    // vanished when the panel reloaded. Stop and say exactly what is missing instead.
    // (A completely blank slice is simply ignored, as before.)
    if (!auto) {
        const _incompleteSlices = _partlyFilledSlices();
        if (_incompleteSlices.length) {
            await showValidationModal('Finish the Slice First',
                _incompleteSlices.map(s => `${s.label} is missing: ${s.missing.join(', ')}.`).join('\n') +
                '\n\nFill it in (or remove it with ×) before publishing, so it isn\'t left out.');
            return;
        }
    }

    // Scope to the currently selected subject only. A fromExisting entry that is already
    // Published must not be re-submitted here — but one that is fromExisting and still Draft
    // (loaded back into slices after an earlier Save as Draft, or after this same subject's
    // last Approve run) has NEVER been published and must still be included, or it silently
    // drops out of what gets approved whenever at least one other, genuinely-new slice for the
    // same subject also exists — the user then sees only the newest slice in the publish
    // modal, with earlier Draft slices missing, until a separate Save as Draft round-trips
    // them through the DB and back in (mirrors the correct filter _triggerSaveDraft uses).
    const currentSubj = document.getElementById('sel_subj').value;
    // Same subject in ANOTHER section (e.g. DOMT-LOM's GEED 001 still in memory while
    // DOMT-MOM is open) must never be published — or matched as "already confirmed" — here.
    const _ctxSect = document.getElementById('sel_section')?.value || '';
    const _inSect  = c => !_ctxSect || !c.section_id || String(c.section_id) === String(_ctxSect);
    let contextDrafts = pendingManualSchedule.filter(c =>
        c.ay === ay && c.sem === sem && !c.isPreview && _inSect(c) &&
        !(c.fromExisting && (c.status || '').toLowerCase() === 'published') &&
        (!currentSubj || (c.subject_code || c.subjectcode) === currentSubj)
    );

    let _usedDbFallbackDrafts = false;
    // Subject removals waiting for Publish: saved removal-marker Drafts (draft_sessions'
    // removed_subjects) plus unsaved board removals of a subject's last Published slice.
    let _dbRemovedSubjects = [];
    // "Publish all" mode (currentSubj === '') must always reconcile against the DB, not
    // only when the in-memory list is completely empty — pendingManualSchedule commonly
    // holds just whichever subject is currently open in the editor (e.g. the last one
    // clicked), while every OTHER subject's Draft sessions live only in the DB, having
    // already been persisted and cleared from memory by an earlier Save as Draft. Skipping
    // the DB fetch just because that one subject's entry was present silently limited
    // "Approve All" to a single subject.
    if (contextDrafts.length === 0 || !currentSubj) {
        // Try loading saved Draft sessions from DB (scoped to current subject)
        try {
            const dbResp = await _approveFetch(`/api/schedule/draft_sessions?program=${encodeURIComponent(prog)}&year_level=${encodeURIComponent(yl)}&ay_id=${encodeURIComponent(ay)}&sem=${encodeURIComponent(sem)}&section_id=${encodeURIComponent(document.getElementById('sel_section')?.value || '')}`);
            const dbData = await dbResp.json();
            if (dbData.success && Array.isArray(dbData.removed_subjects)) {
                _dbRemovedSubjects = dbData.removed_subjects.map(c => String(c).toUpperCase());
            }
            if (dbData.success && dbData.sessions && dbData.sessions.length > 0) {
                if (currentSubj) {
                    // dbData.sessions covers the whole program/year, not just this subject —
                    // e.g. ELED 311 already has a DB Draft, making this non-empty, even though
                    // THIS subject (a freshly-typed, never-before-saved one) has nothing in the
                    // DB yet. Only treat the DB as authoritative for this subject if it actually
                    // has a matching row; otherwise leave contextDrafts/_usedDbFallbackDrafts
                    // untouched so the unconfirmedRows promotion below still gets a chance to
                    // pick up that freshly-typed, not-yet-confirmed slice from the DOM. Setting
                    // _usedDbFallbackDrafts unconditionally here used to skip that promotion and
                    // report a false "Nothing to Publish" for exactly this case.
                    const _subjDbDrafts = dbData.sessions.filter(s => (s.subject_code || s.subjectcode) === currentSubj);
                    if (_subjDbDrafts.length > 0) {
                        contextDrafts = _subjDbDrafts;
                        _usedDbFallbackDrafts = true;
                    }
                } else {
                    // Merge: DB sessions plus any in-memory entries the DB doesn't have yet
                    // (e.g. a slice just added but not yet saved), matched by
                    // subject+day+start so an already-persisted slice isn't duplicated.
                    const _dbKeys = new Set(dbData.sessions.map(s =>
                        `${s.subject_code || s.subjectcode}_${s.day || s.daydesc}_${s.start_time}`));
                    const _extraLocal = contextDrafts.filter(c =>
                        !_dbKeys.has(`${c.subject_code || c.subjectcode}_${c.day || c.daydesc}_${c.start_time}`));
                    contextDrafts = [...dbData.sessions, ..._extraLocal];
                    _usedDbFallbackDrafts = true;
                }
            }
        } catch(e) {}
    }

    // Any UI slice row that is filled in but has no matching entry in contextDrafts yet
    // (matched by day+start+end) still needs to be "confirmed" via confirmAndPlace() before
    // it can be published. This used to only run when contextDrafts started out completely
    // empty, so a subject with a mix of already-confirmed slices and one freshly-added slice
    // (which sits only as an isPreview mirror — deliberately excluded from contextDrafts
    // above) silently dropped that newest slice from what got published. Skipped when
    // contextDrafts came from the DB-drafts fallback just above — those rows are already
    // loaded into the editor as fromExisting slices, not freshly-typed ones needing promotion.
    if (!_usedDbFallbackDrafts) {
        const filledRows = Array.from(document.querySelectorAll('.ts-row')).filter(row => {
            const day   = row.querySelector('.ts-day-sel')?.value || '';
            const start = row.querySelector('.ts-start-hidden')?.value || '';
            const end   = row.querySelector('.ts-end-hidden')?.value  || '';
            const room  = row.querySelector('.ts-room-hidden')?.value  || '';
            return day && start && end && room;
        });

        const _pendingRemovals = _dbRemovedSubjects.length > 0 ||
            _touchedCodesForSection(document.getElementById('sel_section')?.value || '').length > 0;
        if (contextDrafts.length === 0 && !filledRows.length && !_pendingRemovals) {
            await showValidationModal('Nothing to Publish', 'No sessions are scheduled for the selected context. Fill in time slices or save a draft first.');
            return;
        }

        const unconfirmedRows = filledRows.filter(row => {
            const day   = row.querySelector('.ts-day-sel')?.value || '';
            const start = row.querySelector('.ts-start-hidden')?.value || '';
            const end   = row.querySelector('.ts-end-hidden')?.value  || '';
            return !contextDrafts.some(c =>
                (c.day || c.daydesc) === day && c.start_time === start && c.end_time === end
            );
        });

        if (unconfirmedRows.length > 0) {
            // Snapshot before processing slices — roll back on any failure so no partial data lingers.
            const _pmBeforeLoop = [...pendingManualSchedule];

            for (const row of unconfirmedRows) {
                const day    = row.querySelector('.ts-day-sel').value;
                const start  = row.querySelector('.ts-start-hidden').value;
                const end    = row.querySelector('.ts-end-hidden').value;
                const roomId = row.querySelector('.ts-room-hidden').value;
                const roomName = (typeof allRooms !== 'undefined' && allRooms.find(r => String(r.id) === String(roomId))?.name)
                              || row.querySelector('.ts-room-field .ts-ss-input')?.value.trim() || '';

                // Read existingJson (if any) for DB conflict exclusion in confirmAndPlace.
                let _sessData = null;
                try { if (row.dataset.existingJson) _sessData = JSON.parse(row.dataset.existingJson); } catch(e) {}

                // Remove any matching pending entry (e.g. fromExisting loaded from DB) before
                // confirmAndPlace so it isn't double-counted in scheduledAlready.
                const _sc   = document.getElementById('sel_subj').value;
                const _ayV  = document.getElementById('sel_ay').value;
                const _semV = document.getElementById('sel_sem').value;
                const _dup  = pendingManualSchedule.find(c =>
                    (c.subject_code || c.subjectcode) === _sc && c.ay === _ayV && c.sem === _semV &&
                    (c.day || c.daydesc) === day && c.start_time === start && c.end_time === end
                );
                // Never pre-remove the row's OWN mirror: confirmAndPlace replaces it by
                // _localTempId and needs it to carry the occurrence identity forward
                // (fromExisting, versionid, sessionid, _loaded, section).
                const _ownMirror = _dup && _sessData && _dup.temp_id === _sessData._localTempId;
                if (_dup && !_ownMirror) pendingManualSchedule = pendingManualSchedule.filter(c => c.temp_id !== _dup.temp_id);

                document.getElementById('sel_day').value = day;
                if (typeof _injectTimeOpt === 'function') { _injectTimeOpt('sel_start_time', start); _injectTimeOpt('sel_end_time', end); }
                document.getElementById('sel_room').value = roomId;
                document.getElementById('room_display_name').value = roomName;
                if (typeof allRooms !== 'undefined') _roomInfo = allRooms.find(r => String(r.id) === String(roomId)) || null;
                // Use sessData so confirmAndPlace can exclude this DB session from conflict checks.
                // For newly added rows (no existingJson), null is correct — they're not in the DB yet.
                window.currentEditSession = _sessData;

                // Drop this row's own preview mirror first (Save as Draft does the same) —
                // otherwise confirmAndPlace counts it as an already-scheduled session.
                const _rowId = String(row.id || '').replace('ts-row-', '');
                pendingManualSchedule = pendingManualSchedule.filter(c => c.temp_id !== 'PREVIEW_' + _rowId);

                const prevLen = pendingManualSchedule.length;
                // Shared subject: place the slice under its own faculty (as Save Slice does),
                // not the subject's — else Approve silently undoes a faculty change.
                window._sliceFacultyOverride = typeof _sliceFacultyFor === 'function' ? _sliceFacultyFor(row) : null;
                try { await confirmAndPlace(); } finally { window._sliceFacultyOverride = null; }
                // A new row grows the array; an existing row REPLACES its own mirror
                // (same length) and confirmAndPlace clears currentEditSession only on success.
                const _placed = pendingManualSchedule.length > prevLen ||
                                (_sessData && window.currentEditSession === null);
                if (!_placed) {
                    // Validation failed — roll back everything added in this loop so a
                    // partial failure cannot be silently published on the next attempt.
                    pendingManualSchedule = _pmBeforeLoop;
                    return;
                }
            }
            // Re-derive contextDrafts now that the unconfirmed rows have been promoted.
            // Scope to currentSubj here too, matching the other contextDrafts assignments
            // above. Without this, Room View — which now keeps other subjects' pendingManualSchedule
            // entries around instead of purging them on switch — pulls in already-Published
            // subjects' sessions as well, submitting them alongside the one actually being approved
            // and triggering a false "replace published schedule" confirmation for subjects that
            // were never touched in this action.
            contextDrafts = pendingManualSchedule.filter(c =>
                c.ay === ay && c.sem === sem && !c.isPreview && _inSect(c) &&
                (!currentSubj || (c.subject_code || c.subjectcode) === currentSubj)
            );
        }
    }

    const _apSect = document.getElementById('sel_section')?.value || '';
    const _subjU  = c => String(c.subject_code || c.subjectcode || '').toUpperCase();
    const _inScope = code => !currentSubj || code === String(currentSubj).toUpperCase();
    const _boardRemovals = _touchedCodesForSection(_apSect).filter(code =>
        !contextDrafts.some(c => _subjU(c) === code) &&
        !pendingManualSchedule.some(c => _subjU(c) === code && c.ay === ay && c.sem === sem &&
                                         !c.isPreview && (!c.section_id || String(c.section_id) === String(_apSect))));
    const removedSubjects = Array.from(new Set([..._dbRemovedSubjects, ..._boardRemovals]))
        .filter(code => _inScope(code) && !contextDrafts.some(c => _subjU(c) === code));

    if (contextDrafts.length === 0 && !removedSubjects.length) {
        await showValidationModal('Nothing to Publish', 'No sessions to publish for the selected context.');
        return;
    }
    if (removedSubjects.length && !auto) {
        const okRemove = await showConfirmModal(
            `Publishing will remove ${removedSubjects.join(', ')} from this section's live schedule.\n\nContinue?`,
            'Publish Subject Removal'
        );
        if (!okRemove) return;
    }

    // Show publish slice-selection modal
    const publishCandidates = contextDrafts.map(c => {
        const _pcCode = c.subject_code || c.subjectcode || '—';
        return {
            subject:     _pcCode,
            subjectName: (typeof _subjectMeta !== 'undefined' && _subjectMeta[_pcCode]?.name)
                || c.subject_name || c.subjectname || '',
            day:      c.day || c.daydesc || '—',
            start:    c.start_time || (c.time ? c.time.split(' - ')[0] : '') || '—',
            end:      c.end_time   || (c.time ? c.time.split(' - ')[1] : '') || '—',
            roomName: c.room || c.roomname || 'TBA',
            facultyName: _resolveInstructorName(c) || c.faculty_name || 'TBA',
            _raw:     c
        };
    });

    // Only CHANGED slices are publish choices. A slice that is already Published and was not
    // edited is not "being published" — but a subject is published as a whole version made of
    // the slices sent, so it must still be SENT along (else it would drop out of the live
    // schedule). It is shown as "stays published" and added back automatically.
    const _keptPub = c => !!c && c.fromExisting && String(c.status || '').toLowerCase() === 'published'
                          && !(typeof _isPendingEdited === 'function' && _isPendingEdited(c));
    const _changedCands = publishCandidates.filter(p => !_keptPub(p._raw));
    const _keptCands    = publishCandidates.filter(p => _keptPub(p._raw));
    // Published slices of this subject removed from the board while others remain (the
    // removal of a whole subject is removedSubjects instead). They are a change too: the
    // subject is published again as the slices that are left, so the removed ones drop out
    // of the live schedule. Without this, removing one slice of several could never be
    // published ("Nothing to Publish") and the slice came back on the next reload.
    const _removedSliceCount = (!currentSubj || !window._removedPublishedOccurrences) ? 0 :
        Array.from(window._removedPublishedOccurrences.values()).filter(v =>
            String(v.code || '').toUpperCase() === String(currentSubj).toUpperCase() &&
            String(v.sectionId) === String(_apSect)).length;
    if (!auto && publishCandidates.length && !_changedCands.length && !removedSubjects.length && !_removedSliceCount) {
        await showValidationModal('Nothing to Publish',
            'Every slice here is already published and unchanged. Edit a slice (or save a new one) first.');
        return;
    }

    // Auto mode (e.g. faculty reassignment on an already-Published subject) publishes
    // everything just saved without making the user pick slices again.
    let selectedCandidates;
    if (auto || !publishCandidates.length) {
        selectedCandidates = publishCandidates;
    } else if (!_changedCands.length && _removedSliceCount) {
        // Only removals: publish the slices that are left (nothing to pick).
        const okRm = await showConfirmModal(
            `Publishing will remove ${_removedSliceCount} slice${_removedSliceCount === 1 ? '' : 's'} of ` +
            `${currentSubj} from this section's live schedule. The other ${_keptCands.length} ` +
            `slice${_keptCands.length === 1 ? '' : 's'} stay${_keptCands.length === 1 ? 's' : ''} published.\n\nContinue?`,
            'Publish Slice Removal');
        if (!okRm) return;
        selectedCandidates = _keptCands;
    } else {
        const _picked = _changedCands.length ? await _showPublishSelectModal(_changedCands, _keptCands) : [];
        const _pickedSubjects = new Set(_picked.map(p => p.subject));
        selectedCandidates = _picked.concat(_keptCands.filter(k => _pickedSubjects.has(k.subject)));
    }
    if (!selectedCandidates.length && !removedSubjects.length) return auto ? false : undefined;

    const selectedDrafts = selectedCandidates.map(c => c._raw);

    const _approveSecId = document.getElementById('sel_section')?.value || '';
    const context = { program: prog, yearLevel: parseInt(yl), term: sem, acadYear: ay, sectionId: _approveSecId };

    // Captured right before the publish request — used after the network round trip and
    // the "Schedule Published" confirmation (which the user must dismiss) to detect whether
    // they've since switched to a different subject. Deliberately NOT the same as the
    // `currentSubj` used above to scope contextDrafts (that one is blank in "publish all"
    // mode) — this tracks whichever subject's panel is actually on screen right now, so it
    // stays correct in both single-subject and publish-all flows.
    const _uiSubjAtApproveStart = document.getElementById('sel_subj').value;

    // Publishing a section's Official schedule archives ALL of that section's Local
    // Arrangements (they are bound to the Official sessions this publish replaces).
    // Never let that happen silently — confirm first, saying what happens to each.
    const _localAnswer = await _confirmLocalRepublishImpact(selectedDrafts, prog, yl, ay, sem, _approveSecId, removedSubjects);
    if (!_localAnswer) return false;
    // The user already answered "Continue publishing?" there — don't ask a second time below.
    const _publishConfirmed = _localAnswer === 'confirmed';

    const btn = document.getElementById('btnManualApprove');
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Publishing...';
    btn.disabled = true;

    try {
        let overrideFlag = false;
        let mergeFlag = false;   // P7: user confirmed the merge notice
        while (true) {
            // A publish that never answers must not leave the button spinning forever.
            const _approveAbort   = new AbortController();
            const _approveTimeout = setTimeout(() => _approveAbort.abort(), 120000);
            let res;
            try {
                res = await fetch('/api/schedule/approve', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ schedule_data: selectedDrafts, context, override: overrideFlag,
                                           removed_subjects: removedSubjects, confirm_merges: mergeFlag }),
                    signal: _approveAbort.signal
                });
            } finally {
                clearTimeout(_approveTimeout);
            }
            let data;
            try { data = await res.json(); }
            catch (_pe) { data = { success: false, error: `Server error (HTTP ${res.status}). Nothing was published.` }; }

            // P7: this publish places a class exactly on another section's same subject +
            // faculty slot — a merge. Ask, then resubmit with confirm_merges.
            if (!data.success && data.code === 'MERGE_CONFIRMATION_REQUIRED' && !mergeFlag) {
                if (!auto && typeof _confirmMergeNotice === 'function' && await _confirmMergeNotice(data)) {
                    mergeFlag = true;
                    continue;
                }
                return false;
            }

            if (data.success) {
                window.isLeavingIntentionally = true;
                // Confirmed by the server: board removals of the published subjects are live
                // now, and a faculty pick published with the open subject is no longer pending.
                const _publishedCodes = new Set([...selectedDrafts.map(c =>
                    String(c.subject_code || c.subjectcode || '').toUpperCase()), ...removedSubjects]);
                _publishedCodes.forEach(code => _forgetRemovedPublished(_approveSecId, code));
                if (_publishedCodes.has(String(_uiSubjAtApproveStart || '').toUpperCase())) {
                    window._pendingFacultyAssignment = false;
                }
                _invalidateOccupancyCaches(ay, sem);
                const _localNote = data.archived_local_arrangements
                    ? `\n\n${data.archived_local_arrangements} Local Scheduler arrangement` +
                      `${data.archived_local_arrangements === 1 ? ' was' : 's were'} archived for this section.`
                    : '';
                pendingManualSchedule = pendingManualSchedule.filter(c => !(c.ay === ay && c.sem === sem));
                if (typeof _rebuildHiddenDbSchedules === 'function') _rebuildHiddenDbSchedules();
                else hiddenDbSchedules.clear();
                // Refresh the panel, subject list and grid WHILE the success modal is on screen
                // (not after it is dismissed). Previously this all waited for "Okay, Got It",
                // so for 1–2s afterwards the just-published slices still sat in the panel as
                // new rows and clicking the next subject raised a false "Unsaved Changes".
                // _onSubjectClick waits on window._postPublishPanelReady before judging what
                // is unsaved, so even a very fast click never sees the stale panel.
                const _panelReady = _refreshPanelAfterPublish(_uiSubjAtApproveStart, prog, yl, ay, sem);
                window._postPublishPanelReady = _panelReady;
                const _restReady = _panelReady.then(async () => {
                    if (typeof _updateSubjectList === 'function') await _updateSubjectList();
                    if (currentMode === 'program') { renderProgramTimetable(); } else { renderGrid(_viewedRoomId(), ay, sem); }
                    // Rebuild FL dropdown (newly published faculty now confirmed) and refresh if visible
                    if (typeof _initFlFacultyMenu === 'function') await _initFlFacultyMenu();
                    if (typeof _refreshFlIfVisible === 'function') _refreshFlIfVisible();
                }).catch(() => {}).finally(() => {
                    if (window._postPublishPanelReady === _panelReady) window._postPublishPanelReady = null;
                });
                // Corner toast (no "Okay, Got It" to press); the auto-save one stays longer.
                await _notifyDone(auto ? 'Faculty Changed — Auto-saved' : 'Schedule Published',
                    (auto ? (opts.reasonLine ? opts.reasonLine + '\n\n' : '') +
                           'Status: Published (unchanged). The new faculty is now live on the published schedule.'
                         : '') + String(_localNote || '').trim(), auto ? 7000 : undefined);
                // Keep the Approve in-flight guard until the refresh is done, so a second
                // Approve never runs against a half-refreshed panel.
                await _restReady;
                setTimeout(() => window.isLeavingIntentionally = false, 100);
                return true;
            } else if (data.violations && data.violations.length) {
                // Same readable card view as Save (type chip · subject · problem · how to fix).
                await _showFirstViolation(data.violations, {
                    title: 'Cannot Publish',
                    intro: data.violations.length > 1
                        ? 'Fix these issues before publishing:' : 'Fix this issue before publishing:',
                });
                return false;
            } else if (data.needs_confirmation) {
                // A published schedule from the generator (or a prior approval) already exists.
                // Auto mode is specifically reassigning faculty on THIS subject's own existing
                // Published schedule, so replacing it is the expected, already-confirmed outcome
                // (the "Changing the faculty will reassign..." prompt already covered this) —
                // no need to ask again.
                // Also skipped when the Local Arrangements prompt already got an explicit
                // "Continue publishing?" — one confirmation per publish is enough.
                if (auto || _publishConfirmed) {
                    overrideFlag = true;
                } else {
                    const ok = await showConfirmModal(
                        'This will update the published schedule for this section with the selected sessions.',
                        'Publish Schedule?'
                    );
                    if (!ok) return false;
                    overrideFlag = true;
                }
            } else {
                if (!auto) await showValidationModal('Publish Failed', data.error || 'An unknown error occurred. Please try again.');
                return false;
            }
        }
    } catch (e) {
        if (!auto) await showValidationModal('Connection Error',
            e && e.name === 'AbortError'
                ? 'The server took too long to respond. The previous published schedule is unchanged; please try again.'
                : 'Could not reach the server. Please try again.');
        return false;
    } finally {
        btn.innerHTML = '<i class="fas fa-check-circle"></i> APPROVE SCHEDULE';
        btn.disabled = false;
    }
};

function getTimeSlotIndex(timeStr) {
    const idx = timeSlots.indexOf(timeStr);
    return idx >= 0 ? idx + 1 : 0;
}

async function renderGrid(roomId, ayFilter = '', semFilter = '') {
    if (currentMode === 'program') {
        // Program View has its own timetable renderer (reads section/program context
        // straight from the DOM, not from roomId/ayFilter/semFilter). Every call site in
        // this file calls renderGrid(...) after a pending-schedule mutation to refresh
        // "whichever grid is on screen" — this used to silently no-op here, which is why
        // real-time edits reflected instantly in Room View but never in Program View until
        // a full Save + refetch. Delegate so both views repaint from the same trigger.
        if (typeof renderProgramTimetable === 'function') renderProgramTimetable();
        return;
    }
    const gridToken = ++_gridRenderToken;
    if (roomId) window._gridRoomId = String(roomId);   // see _viewedRoomId()

    const wrapper = document.getElementById('gridWrapper');
    const table = document.getElementById('mainTimetable');
    wrapper.querySelectorAll('.schedule-pill').forEach(p => p.remove());

    if (!ayFilter || !semFilter || !roomId) return;

    try {
        const url = `/api/get_room_schedule/${roomId}?ay_id=${ayFilter}&semester=${semFilter}&scheduler_mode=${_sm()}&_t=${new Date().getTime()}`;
        const resp = await fetch(url);
        let sessions = await resp.json();

        // Abort if the mode changed or a newer render was requested while this fetch was in-flight.
        if (currentMode === 'program' || gridToken !== _gridRenderToken) return;

        // TEMP DEBUG — remove once the vanishing-pill issue is confirmed fixed.
        if (window._DEBUG_RENDERGRID) {
            console.log('[renderGrid] raw fetch returned', sessions.length, 'sessions:',
                sessions.map(s => `${s.subjectcode}/${s.daydesc}/v:${s.versionid}`));
            console.log('[renderGrid] hiddenDbSchedules =', Array.from(hiddenDbSchedules));
            console.log('[renderGrid] pendingManualSchedule fromExisting/fromGenerator entries =',
                pendingManualSchedule.filter(c => c.fromExisting || c.fromGenerator)
                    .map(c => `${c.subject_code}/${c.day}/v:${c.versionid}`));
        }

        // Occurrence-level hide (s:<sessionid>), with version / legacy slot fallbacks —
        // hides only the exact DB row a local mirror replaces, never its sibling slices.
        sessions = sessions.filter(s => !_isDbRowHidden(s));

        if (window._DEBUG_RENDERGRID) {
            console.log('[renderGrid] after hide-filter:', sessions.length, 'sessions remain:',
                sessions.map(s => `${s.subjectcode}/${s.daydesc}`));
        }

        const localForRoom = pendingManualSchedule.filter(c =>
            String(c.room_id) === String(roomId) &&
            c.ay === ayFilter &&
            c.sem === semFilter
        ).map(c => ({
            temp_id:      c.temp_id,
            versionid:    c.versionid || null,
            subjectcode:  c.subject_code,
            subjectname:  c.subject_name,
            instructor:   c.instructor,
            employee_number: c.faculty_id || '',  // fallback for resolving a name if instructor text is blank
            daydesc:      c.day,
            starttimeid:  getTimeSlotIndex(c.start_time),
            endtimeid:    getTimeSlotIndex(c.end_time),
            start_fmt:    c.start_time,
            end_fmt:      c.end_time,
            roomname:     c.room,
            course:       c.course,
            year_level:   c.year_level,
            programcode:  c.course || '',         // expose for badge rendering
            sectionname:  c.sectionname || '',    // expose for badge rendering
            section_id:   c.section_id || '',      // expose for pill-click section resolution
            isLocal:      true,
            fromExisting: c.fromExisting || false,
            status:       c.status || 'Draft',
            isEdited:     _isPendingEdited(c),
            localSource:  _isLocalSourcePending(c),
            isPreview:    c.isPreview || false
        }));

        if (window._DEBUG_RENDERGRID) {
            console.log('[renderGrid] localForRoom merge adds', localForRoom.length, 'entries:',
                localForRoom.map(s => `${s.subjectcode}/${s.daydesc} (fromExisting=${s.fromExisting})`));
        }

        sessions = sessions.concat(localForRoom);
        sessions.sort((a, b) => {
            const statA = a.status || '';
            const statB = b.status || '';
            if (statA === 'Published' && statB !== 'Published') return -1;
            if (statB === 'Published' && statA !== 'Published') return 1;
            return 0;
        });

        // Group sessions by slot — merged classes (same subject+time+room, per the admin's
        // merge policy) share one pill. The grouping key must match _getMergeMode's own
        // criteria exactly, the same criteria confirmAndPlace already enforces when a merge
        // is first placed — otherwise render-time grouping can disagree with what was actually
        // allowed to be saved (e.g. lumping two different-faculty sessions of the same subject
        // into one pill under a 'strict' policy that requires faculty to match too, or failing
        // to group NSTP/OU sessions that intentionally have different faculty under 'flexible').
        const slotMap = new Map();
        sessions.forEach(s => {
            const _mm = typeof _getMergeMode === 'function' ? _getMergeMode(s.subjectcode) : 'flexible';
            const key = _mm === 'strict'
                ? `${s.subjectcode}|${s.daydesc}|${s.starttimeid}|${s.employee_number || ''}`
                : _mm === 'none'
                    // Merging disabled for this subject — never group with a DIFFERENT section's
                    // booking of it, even one that happens to share subject+day+time (two
                    // sections can legitimately have separate classes of the same subject at the
                    // same slot, in different rooms with different instructors). Room + instructor
                    // is what actually distinguishes those, not versionid/temp_id — a raw DB row
                    // and its own local pendingManualSchedule mirror (or two mirrors created for
                    // the same underlying booking) have no versionid, no shared temp_id, and used
                    // to fall through to Math.random(), which guaranteed they'd NEVER be
                    // recognized as the same booking and rendered as duplicate overlapping pills
                    // for a single real session.
                    ? `${s.subjectcode}|${s.daydesc}|${s.starttimeid}|nomerge|${s.roomname || ''}|${s.employee_number || ''}`
                    : `${s.subjectcode}|${s.daydesc}|${s.starttimeid}`;
            if (!slotMap.has(key)) slotMap.set(key, []);
            slotMap.get(key).push(s);
        });
        // Build representative list: one entry per slot, carrying all merged sections
        const _ctxProg    = (document.getElementById('sel_prog')?.value || '').toUpperCase();
        const _ctxYl      = String(document.getElementById('sel_year')?.value || '');
        const _ctxSectId  = document.getElementById('sel_section')?.value || '';
        const _ctxSectNameRaw = (document.getElementById('bc-sect-text')?.textContent || '').trim();
        // "-Select Section-" is the placeholder shown before any section is chosen — it must
        // never be treated as a real section name to match against (that always fails and
        // forces the "no section selected yet" fallback below to be skipped incorrectly).
        const _ctxSectName = _ctxSectNameRaw === '-Select Section-' ? '' : _ctxSectNameRaw;
        const uniq = Array.from(slotMap.values()).map(group => {
            const rep = { ...group[0] };
            rep.isEdited = group.some(s => s.isEdited);
            rep.localSource = group.some(s => s.localSource ?? _isLocalSourceRow(s));

            // Dedupe by section identity — a raw DB row and its local pendingManualSchedule
            // mirror copy (added while that session's slices are being edited) both represent
            // the SAME section's booking and must not render as two separate badges on one
            // pill. Prefer the entry with a real versionid / non-empty sectionname since the
            // local mirror copy doesn't always carry that from its source API response.
            const bySection = new Map();
            const editedSects = new Set(), sectKeyOf = new Map();
            group.forEach(s => {
                const sectKey = String(s.section_id || s.sectionid || '') || (s.sectionname || '') ||
                    `${s.programcode || ''}-${s.year_level || ''}`;
                if (s.isEdited) editedSects.add(sectKey);
                sectKeyOf.set(s, sectKey);
                const existing = bySection.get(sectKey);
                if (!existing || (!existing.versionid && s.versionid) || (!existing.sectionname && s.sectionname)) {
                    bySection.set(sectKey, s);
                }
            });
            const dedupedGroup = Array.from(bySection.values());

            rep._mergedSections = dedupedGroup.map(s => ({
                sectionname: s.sectionname || '',
                programcode: s.programcode || '',
                year_level:  s.year_level  || '',
                status:      s.status      || 'Draft',
                versionid:   s.versionid   || null,
                temp_id:     s.temp_id     || null,
                // Moved / changed on the board but not saved yet: the saved status
                // (PUB / DRAFT) describes the OLD slot, not this one.
                edited:      editedSects.has(sectKeyOf.get(s)),
            }));
            // The delete/edit action should target the CURRENTLY SELECTED section's entry,
            // not just any entry sharing this program/year level. A merged pill can hold
            // several sections at the same program+year (e.g. NSTP shared across sections) —
            // matching on program+year alone picked an arbitrary one of them, so editing or
            // deleting "your" session could silently act on a different section's saved row.
            const _ctxMatch = dedupedGroup.find(s =>
                (s.programcode || '').toUpperCase() === _ctxProg &&
                String(s.year_level || '') === _ctxYl &&
                (
                    _ctxSectId
                        ? String(s.section_id || s.sectionid || '') === String(_ctxSectId)
                        : (_ctxSectName ? (s.sectionname || '') === _ctxSectName : true)
                )
            );
            rep._deleteTarget = _ctxMatch || dedupedGroup[0]; // fallback to first if no ctx match
            return rep;
        });

        _setTableRows('room', uniq);
        if (window._DEBUG_RENDERGRID) {
            console.log('[renderGrid] FINAL pills to draw:', uniq.length, '—',
                uniq.map(s => `${s.subjectcode}/${s.daydesc}`));
        }

        const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
        const firstCell = table.querySelector('tbody td:nth-child(2)');
        const timeCol = table.querySelector('.time-col');
        const thead = table.querySelector('thead');

        // Bail and retry next frame until the table has actually been laid out — checking only
        // column WIDTH let this through while the header (thead) hadn't been measured yet (e.g.
        // the very first render right after the grid is inserted into the DOM). topOffset would
        // then read too small, so every pill's `top` was computed against a too-short header and
        // rendered a few pixels too high — visually clipped/overlapped by the real header once it
        // finished laying out. Row height (used for every pill's height/top math) needs the same
        // guard.
        if (!firstCell || !thead || firstCell.offsetWidth === 0 || firstCell.offsetHeight === 0 || thead.offsetHeight === 0) {
            requestAnimationFrame(() => {
                if (currentMode === 'program' || gridToken !== _gridRenderToken) return;
                renderGrid(roomId, ayFilter, semFilter);
            });
            return;
        }

        const colWidth   = firstCell.offsetWidth;
        const rowHeight  = firstCell.offsetHeight;
        const leftOffset = timeCol.offsetWidth;
        const topOffset  = thead.offsetHeight;

        const _activeKey = typeof _activeSlicePillKey === 'function' ? _activeSlicePillKey() : '';

        const dayGroups = {};
        uniq.forEach(s => { (dayGroups[s.daydesc] = dayGroups[s.daydesc] || []).push(s); });

        Object.keys(dayGroups).forEach(dayName => {
            const dayIdx = days.indexOf(dayName);
            if (dayIdx < 0) return;
            const daySessions = dayGroups[dayName];
            daySessions.sort((a, b) => a.starttimeid - b.starttimeid);

            daySessions.forEach((sess, idx) => {
                const start = sess.starttimeid, end = sess.endtimeid;
                // Skip sessions with missing or invalid time indices to prevent misplaced pills
                if (!start || !end || end <= start || start < 1 || end > timeSlots.length + 1) return;

                let overlapCount = 0, overlapIndex = 0;
                daySessions.forEach((other, oIdx) => {
                    const oS = other.starttimeid, oE = other.endtimeid;
                    if (!oS || !oE || oE <= oS) return;
                    if (start < oE && end > oS) {
                        overlapCount++;
                        if (idx > oIdx) overlapIndex++;
                    }
                });

                const pill = document.createElement('div');
                pill.className = 'schedule-pill';

                const isDraft = !sess.status || String(sess.status).toLowerCase() !== 'published';
                // Local mode: always use subject color so pills are varied; draft gets dashed border only
                pill.style.backgroundColor = sess.isEdited ? EDITED_PILL_COLOR
                    : (isDraft && sess.isPreview) ? '#c8d6da'
                    : (isDraft && !_IS_LOCAL_MODE) ? '#8e9ca0'
                    : getSubjectColor(sess.subjectcode, sess.localSource);
                if (_isLightColor(pill.style.backgroundColor)) pill.classList.add('pill-light-bg');
                if (isDraft || sess.isEdited) pill.style.border = "2px dashed #2c3e50";
                if (sess.isEdited) pill.classList.add('pill-edited');

                const _mergedSects = sess._mergedSections || [];
                const isMerged = _mergedSects.length > 1;
                if (isMerged) pill.classList.add('pill-merged');

                if (window.currentEditSession) {
                    const editKey = `${window.currentEditSession.subjectcode}_${window.currentEditSession.daydesc}_${window.currentEditSession.starttimeid}`;
                    const sessKey = `${sess.subjectcode}_${sess.daydesc}_${sess.starttimeid}`;
                    if (editKey === sessKey) pill.classList.add('pill-editing');
                }

                const w     = (colWidth - 6) / (overlapCount || 1);
                const pillH = Math.max((end - start) * rowHeight - 6, 20); // min 20px to remain visible
                pill.style.width  = (w - 2) + 'px';
                pill.style.height = pillH + 'px';
                pill.style.left   = (leftOffset + (dayIdx * colWidth) + (overlapIndex * w) + 3) + 'px';
                pill.dataset.dayIdx = dayIdx; pill.dataset.ovIdx = overlapIndex; pill.dataset.ovCnt = overlapCount || 1;  // for _reflowPills
                pill.style.top    = (topOffset + ((start - 1) * rowHeight) + 3) + 'px';
                pill.style.cursor = 'pointer';
                pill.dataset.pillKey = `${sess.subjectcode}_${sess.daydesc}_${sess.starttimeid}`;
                // The open section's own entry — lets calendar drag & drop find its Time Slice.
                pill.dataset.tempId = (sess._deleteTarget || sess).temp_id || '';
                if (_activeKey && pill.dataset.pillKey === _activeKey) {
                    pill.classList.add('pill-slice-active');
                    if (typeof _scrollToActivePillIfNew === 'function') _scrollToActivePillIfNew();
                }

                const instrLast = (_resolveInstructorName(sess) || 'TBA').split(',')[0].trim();

                // Tooltip lists all sections
                const _sectLines = _mergedSects.map(ms => {
                    const lbl = ms.sectionname || `${ms.programcode} Yr${ms.year_level}`;
                    return `${lbl} (${ms.status})`;
                }).join('\n');
                const _timeRange = (timeSlots[start - 1] && timeSlots[end - 1])
                    ? `${timeSlots[start - 1]} – ${timeSlots[end - 1]}` : '';
                pill.title = `${sess.subjectcode}\n${sess.subjectname || ''}\n${instrLast}\n${_timeRange}${_sectLines ? '\n' + _sectLines : ''}`;

                const _dbKey  = `${sess.subjectcode}_${sess.daydesc}_${sess.starttimeid}`;
                const _label  = `${sess.subjectcode} — ${sess.daydesc} ${_timeRange} in ${sess.roomname || 'TBA'}`;
                // Use the section matching the current editing context, not always group[0],
                // so clicking × deletes the right section's version from a merged pill.
                const _delTgt = sess._deleteTarget || sess;
                const _sd     = encodeURIComponent(JSON.stringify({
                    temp_id:    _delTgt.temp_id   || null,
                    versionid:  _delTgt.versionid || null,
                    dbKey:      _dbKey,
                    label:      _label,
                    subjectcode: sess.subjectcode || null,
                    status:     _delTgt.status || sess.status || null,
                    room_id:    roomId,
                    // Pass all merged versionids so delete-all can be triggered if needed
                    _allVersionIds: _mergedSects.map(ms => ms.versionid).filter(Boolean)
                }));
                const dropBtn = `<button class="pill-drop-btn" onmousedown="event.stopPropagation()" onclick="_dropSession('${_sd}', event)" title="Remove"><i class="fas fa-times"></i></button>`;

                // Section badge(s) — same colored style for both single and merged sections.
                // Status suffix (· DRAFT / · PUB) only shown when the session has a real
                // versionid, meaning it is already saved in the DB.
                const _sectHtml = _mergedSects.map(ms => {
                    const lbl = ms.sectionname || (ms.programcode ? `${ms.programcode}-${ms.year_level}` : '');
                    if (!lbl) return '';
                    const isSaved = !!ms.versionid && !ms.edited;
                    const isPub   = isSaved && (ms.status || '').toLowerCase() === 'published';
                    const clr     = ms.edited ? '#bbdefb' : isSaved ? (isPub ? '#a5d6a7' : '#ffe082') : '#ddd';
                    const suffix  = ms.edited ? ' · UNSAVED' : isSaved ? ` · ${isPub ? 'PUB' : 'DRAFT'}` : '';
                    return `<div style="font-size:0.52rem;background:${clr};color:#222;border-radius:2px;padding:1px 3px;margin-top:2px;font-weight:700;">${lbl}${suffix}</div>`;
                }).join('');

                pill.innerHTML = `
                    ${dropBtn}
                    <div class="pill-subject" style="margin-top:8px;">${sess.subjectcode}</div>
                    <div style="font-size:0.6rem;">${instrLast}</div>
                    ${_sectHtml}`;

                pill.onclick = (e) => {
                    if (e.target.closest('.pill-drop-btn') || _nearPillDropBtn(pill, e)) return;
                    // Edit the section matching the current context (_deleteTarget), not the
                    // merged pill's representative — see _ctxMatch above. Using the raw
                    // representative here meant editing a merged pill could silently apply
                    // changes to whichever section's row happened to load first.
                    window.handlePillClick(encodeURIComponent(JSON.stringify(sess._deleteTarget || sess)));
                };

                if (typeof _markSlicePill === 'function') _markSlicePill(pill);   // slices of the open subject
                wrapper.appendChild(pill);
            });
        });
    } catch (err) { console.error(err); }
}

function filterByBuilding(bldgId, btnElement) {
    currentBldgId = String(bldgId);
    document.querySelectorAll('.bldg-tab').forEach(btn => btn.classList.remove('active'));
    btnElement.classList.add('active');

    // If the currently selected room doesn't belong to this building, clear the selection
    const currentRoomId = document.getElementById('sel_room').value;
    if (currentRoomId) {
        const currentRoom = allRooms.find(r => String(r.id) === String(currentRoomId));
        const stillVisible = currentRoom &&
            (bldgId === 'ALL' || String(currentRoom.bldg_id) === String(bldgId));
        if (!stillVisible) {
            document.getElementById('sel_room').value          = '';
            document.getElementById('room_display_name').value = '';
            const trigger = document.getElementById('room_trigger_text');
            if (trigger) trigger.textContent = '-- Select Room --';
            _roomInfo = null;
            // Clear pills — renderGrid returns early when roomId is empty
            renderGrid('', formAyFilter(), formSemFilter());
        }
    }
    // The room being viewed (dropdown above the calendar) left this building too: stop showing it.
    const viewed = allRooms.find(r => String(r.id) === String(window._gridRoomId || ''));
    if (viewed && bldgId !== 'ALL' && String(viewed.bldg_id) !== String(bldgId)) {
        window._gridRoomId = '';
        renderGrid('', formAyFilter(), formSemFilter());
    }

    renderRooms();
}

function renderRooms() {
    const selectedFloor = document.getElementById('sel_floor').value;
    const container = document.getElementById('room_list_container');
    container.innerHTML = '';

    allRooms.forEach(room => {
        const bldgMatch  = (currentBldgId === 'ALL' || String(room.bldg_id) === String(currentBldgId));
        const floorMatch = (selectedFloor === 'ALL' || String(room.floor) === String(selectedFloor));

        if (bldgMatch && floorMatch) {
            container.innerHTML += `<div class="room-pill" onclick="selectRoom('${room.id}', '${room.name}')">${room.name}</div>`;
        }
    });

    const currentSelectedRoomName = document.getElementById('room_display_name').value;
    if (currentSelectedRoomName) {
        document.querySelectorAll('.room-pill').forEach(el => {
            if (el.textContent === currentSelectedRoomName) el.classList.add('active-room');
        });
    }
}

const _SEM_LABELS = { A: '1ST SEMESTER', B: '2ND SEMESTER', C: 'SUMMER' };

async function updateSemesterDropdown(ay, prog) {
    const semSel  = document.getElementById('sel_sem');
    const prevVal = semSel.value;

    semSel.innerHTML = '<option value="" disabled>-Select-</option>';

    if (!ay) {
        ['A','B','C'].forEach(code => semSel.innerHTML += `<option value="${code}">${_SEM_LABELS[code]}</option>`);
        if (prevVal) semSel.value = prevVal;
        return;
    }

    try {
        const url = `/api/get_existing_schedule_periods?ay_id=${encodeURIComponent(ay)}` +
                    (prog ? `&program=${encodeURIComponent(prog)}` : '');
        const data = await fetch(url).then(r => r.json());

        if (!data.success || !data.valid_sems || data.valid_sems.length === 0) {
            ['A','B','C'].forEach(code => semSel.innerHTML += `<option value="${code}">${_SEM_LABELS[code]}</option>`);
            if (prevVal) semSel.value = prevVal;
            return;
        }

        const { valid_sems } = data;
        ['A','B','C'].forEach(code => {
            if (valid_sems.includes(code)) {
                const opt = document.createElement('option');
                opt.value = code;
                opt.textContent = _SEM_LABELS[code];
                if (code === prevVal) opt.selected = true;
                semSel.appendChild(opt);
            }
        });

        if (prevVal && semSel.value !== prevVal) semSel.value = '';
    } catch (e) {
        console.error('updateSemesterDropdown error:', e);
        ['A','B','C'].forEach(code => semSel.innerHTML += `<option value="${code}">${_SEM_LABELS[code]}</option>`);
    }
}

async function triggerCascade(skipGridRender = false) {
    const ay   = document.getElementById('sel_ay').value || '';
    const prog = document.getElementById('sel_prog').value || '';
    const year = document.getElementById('sel_year').value || '';

    // Program/year/AY change means a different curriculum context entirely — clear the
    // previous context's Bridging choice and lock state. selectBcSect re-establishes both
    // from the newly-picked section's persisted lock (if any) once a section is chosen.
    _curriculumViewMode = 'regular';
    _curriculumHasBridgingSibling = false;
    _curriculumModeLocked = false;

    await updateSemesterDropdown(ay, prog);

    const sem = document.getElementById('sel_sem').value || '';

    const currDisplay = document.getElementById('display_curr');
    const currHidden  = document.getElementById('curr_id_hidden');
    const subjSelect  = document.getElementById('sel_subj');

    currDisplay.innerText = '---';
    currHidden.value = '';

    if (!window.currentEditSession) {
        subjSelect.innerHTML = '<option value="">-- Select Subject --</option>';
    }

    document.getElementById('sum_course').innerText = '-';
    document.getElementById('sum_prog').innerText   = prog ? document.getElementById('prog_trigger_text').innerText : '-';

   if (prog && year) {
            try {
                // --- FIX: Ipadala ang ay_id at year_level para makuha ang tamang Cohort Curriculum ---
                const resp = await fetch(`/api/get_curriculum?program=${encodeURIComponent(prog)}&ay_id=${encodeURIComponent(ay)}&year_level=${encodeURIComponent(year)}`);
                const data = await resp.json();

            if (data.success) {
                currDisplay.innerText = data.curriculum_code;
                currHidden.value = data.curriculum_id;
                const _cyHid = document.getElementById('curr_year_hidden');
                if (_cyHid) _cyHid.value = data.curriculum_year || '';
                _curriculumHasBridgingSibling = !!data.has_bridging;
                if (typeof _updateCurriculumModeSelectVisibility === 'function') _updateCurriculumModeSelectVisibility();

                if (year && sem && !window.currentEditSession) {
                    const _tcSectId = document.getElementById('sel_section')?.value || '';
                    const _tcMode   = _curriculumViewMode;
                    const sResp = await fetch(`/api/get_subjects?curriculum_id=${data.curriculum_id}&year_level=${year}&semester=${sem}&ay_id=${encodeURIComponent(ay)}&section_id=${encodeURIComponent(_tcSectId)}&curriculum_mode=${_tcMode}`);
                    const sData = await sResp.json();
                    // The section's curriculum lock (selectBcSect → _applyCurriculumLockForSection)
                    // can land while this request is in flight — e.g. arriving from Schedule
                    // Generation, where the cascade and the URL section start together. Its list
                    // was then fetched under the wrong mode (Regular subjects under a section
                    // locked to Bridging); selectBcSect already loaded the right one, so don't
                    // overwrite it (the summary/list refresh below still runs).
                    if (_curriculumViewMode === _tcMode) {
                        subjSelect.innerHTML = '<option value="">-- Select Subject --</option>';
                        if (sData.subjects && sData.subjects.length > 0) {
                            sData.subjects.forEach(s => {
                                const opt = document.createElement('option');
                                opt.value = s.subjectcode;
                                opt.textContent = s.subjectname;
                                opt.dataset.units    = s.creditunits    || 0;
                                opt.dataset.hours    = s.total_hours    || 0;
                                opt.dataset.labhours = s.laboratoryhours || 0;
                                opt.dataset.dbScheduled = s.scheduled_hours || 0;
                                opt.dataset.isBridging = s.is_bridging ? '1' : '0';
                                subjSelect.appendChild(opt);
                            });
                        } else {
                            subjSelect.innerHTML = '<option value="">No subjects found</option>';
                        }
                    }
                }
            } else {
                currDisplay.innerText = 'No Curriculum';
                const _cyHidNo = document.getElementById('curr_year_hidden');
                if (_cyHidNo) _cyHidNo.value = '';
                if (!window.currentEditSession) subjSelect.innerHTML = '<option value="">-- No Subjects --</option>';
                if (typeof _updateCurriculumModeSelectVisibility === 'function') _updateCurriculumModeSelectVisibility();
            }
        } catch (e) {
            console.error('Cascade fetch error:', e);
            currDisplay.innerText = 'Error loading';
        }
    }

    if (typeof updateSummary === 'function') updateSummary();

    // Refresh subject list panel with status badges (Draft/Published) after every cascade
    if (typeof _updateSubjectList === 'function') {
        _updateSubjectList().catch(() => {});
    }

    if (skipGridRender !== true) {
        if (currentMode === 'program') {
            renderProgramTimetable();
        } else {
            const currentRoomId = _viewedRoomId();
            renderGrid(currentRoomId, ay, sem);
        }
    }
}

async function selectRoom(roomId, roomName) {
    document.getElementById('sel_room').value          = roomId;
    document.getElementById('room_display_name').value = roomName;
    document.getElementById('room_trigger_text').textContent = roomName;
    document.getElementById('sum_room').innerText      = roomName;

    const room = allRooms.find(r => String(r.id) === String(roomId));
    _roomInfo = room || null;
    if (room) {
        document.querySelectorAll('.bldg-tab').forEach(btn => btn.classList.remove('active'));
        const bldgTab = document.querySelector(`.bldg-tab[data-bldg="${room.bldg_id}"]`);
        if (bldgTab) bldgTab.classList.add('active');
    }

    // Re-evaluate lab warning now that a room is selected (skip for TBA — room not decided yet,
    // so there's nothing to validate against the Laboratory-room requirement)
    const labWarnEl = document.getElementById('room_dss_warning');
    const isLabSubj = _subjInfo && _subjInfo.laboratoryhours > 0;
    if (labWarnEl && isLabSubj && roomId !== 'TBA') {
        const roomType = (room && room.type) ? room.type.toLowerCase() : '';
        const isLabRoom = roomType === 'laboratory';
        if (LAB_CONSTRAINT_ENABLED && !isLabRoom) {
            labWarnEl.style.color = '#c0392b';
            labWarnEl.style.display = 'block';
            const textEl = document.getElementById('room_dss_warning_text');
            if (textEl) textEl.textContent = `"${roomName}" is not a Laboratory room. Lab hours require a Laboratory room.`;
        } else {
            _updateLabWarning(labWarnEl, isLabSubj, LAB_CONSTRAINT_ENABLED);
        }
    } else if (labWarnEl && roomId === 'TBA') {
        labWarnEl.style.display = 'none';
    }

    document.querySelectorAll('.room-pill').forEach(el => {
        el.classList.remove('active-room');
        if (el.textContent === roomName) el.classList.add('active-room');
    });

    await renderGrid(roomId, formAyFilter(), formSemFilter());
}

// Official scheduler: original saturated palette (unchanged)
const colorPalette = ['#16a085', '#27ae60', '#2980b9', '#8e44ad', '#2c3e50', '#daa520', '#d35400', '#c0392b'];

// Local scheduler: 16 distinct colors cycled sequentially (not hash-based)
// so education subjects with similar prefixes never share a color.
// Kept in the same warm orange family as the Local Scheduler theme (#e4812d/#ff934e)
// instead of the cool blues/greens/purples used before, so pills blend with the rest
// of the local-mode UI while still staying visually distinct from each other.
const localColorPalette = [
    '#e4812d',  // brand orange
    '#af601a',  // burnt sienna
    '#ff934e',  // brand light orange
    '#935116',  // coffee brown
    '#daa520',  // deep gold
    '#c0392b',  // warm red
    '#eb984e',  // light apricot
    '#a04000',  // dark rust
    '#dc7633',  // clay orange
    '#7e5109',  // olive brown
    '#daa520',  // golden yellow-orange
    '#ba4a00',  // deep orange-red
    '#e59866',  // dusty peach
    '#873600',  // deep brown-orange
    '#f0b27a',  // pale tan-orange
    '#6e2c00',  // deep mahogany
];
// Sequential color map for local scheduler — each unique subject code gets its own
// palette slot in the order it first appears, guaranteeing maximum variety
const _localSubjectColorMap = new Map();
let _localColorIdx = 0;
// True when a CSS color ("#rrggbb" or "rgb(r, g, b)") is light enough that white text
// on it would be hard to read (perceived luminance, ITU-R BT.601 weights).
function _isLightColor(color) {
    const c = String(color || '').trim();
    let r, g, b;
    const hex = c.match(/^#([0-9a-f]{6})$/i);
    const rgb = c.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (hex)      [r, g, b] = [0, 2, 4].map(i => parseInt(hex[1].substr(i, 2), 16));
    else if (rgb) [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
    else return false;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 170;
}

// isLocalSource: the session is a Local Arrangement (not the Official schedule it
// overrides). In the Local Scheduler only those take the orange Local palette — an
// Official session with no Local Arrangement keeps its Official color, so the board
// shows at a glance which classes have been locally rearranged.
function getSubjectColor(code, isLocalSource = false) {
    const str = (code || '').toUpperCase();
    // Local scheduler: sequential assignment — every unique subject gets a distinct
    // palette color regardless of its code prefix, preventing clustering
    if (_IS_LOCAL_MODE && isLocalSource) {
        if (!_localSubjectColorMap.has(str)) {
            _localSubjectColorMap.set(str, localColorPalette[_localColorIdx % localColorPalette.length]);
            _localColorIdx++;
        }
        return _localSubjectColorMap.get(str);
    }
    // Official scheduler: hash-based (preserves original color-per-subject behavior)
    let hash = 0;
    for (let i = 0; i < str.length; i++) hash = str.charCodeAt(i) + ((hash << 5) - hash);
    return colorPalette[Math.abs(hash) % colorPalette.length];
}

function updateSummary() {
    const progCode   = document.getElementById('sel_prog').value || '';
    const progName   = document.getElementById('prog_trigger_text').innerText || progCode;
    const yearVal    = document.getElementById('sel_year').value || '';
    const ayVal      = document.getElementById('sel_ay').value || '';
    const semVal     = document.getElementById('sel_sem').value || '';
    const semLabels  = { A: '1ST SEMESTER', B: '2ND SEMESTER', C: 'SUMMER' };
    const subjSelect = document.getElementById('sel_subj');

    const yrLabels = {'1':'1st Year','2':'2nd Year','3':'3rd Year','4':'4th Year','5':'5th Year'};
    document.getElementById('sum_prog').innerText   = (progName && yearVal) ? `${progName} - ${yrLabels[yearVal] || 'Yr '+yearVal}` : '-';
    document.getElementById('sum_course').innerText = subjSelect.selectedIndex > 0 ? subjSelect.options[subjSelect.selectedIndex].text : '-';
    document.getElementById('sum_inst').innerText   = document.getElementById('fac_display_name').value || '-';
    document.getElementById('summary_period').innerText = `A.Y ${ayVal ? _fmtAyLabel(ayVal) : '----'} | ${semLabels[semVal] || '-'}`;
}

/* "AY2627" -> "2026-2027" (leaves anything else as-is), so labels never read "A.Y AY2627". */
function _fmtAyLabel(ay) {
    const m = String(ay || '').trim().match(/^AY\s*(\d{2})(\d{2})$/i);
    return m ? `20${m[1]}-20${m[2]}` : String(ay || '').replace(/^AY\s*/i, '');
}
function _escHdr(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

document.getElementById('sel_year').addEventListener('change', triggerCascade);
document.getElementById('sel_subj').addEventListener('change', updateSummary);
document.getElementById('sel_faculty').addEventListener('change', updateSummary);

// Every caller still waiting on this modal. A second message can open on top of one that
// is still awaited (e.g. a fire-and-forget load warning during Approve); closing the modal
// releases them all. Keeping only the latest resolver left the earlier caller waiting
// forever — which froze Approve Schedule (its in-flight guard never cleared, so every
// later click did nothing) until the page was reloaded.
const _validationResolvers = [];
function showValidationModal(title, message) {
    return new Promise(resolve => {
        document.getElementById('validationModalTitle').textContent   = title;
        const _vm = document.getElementById('validationModalMessage');
        _vm.style.whiteSpace = 'pre-line';   // keep the message's own line breaks
        _vm.textContent = message;
        document.getElementById('validationModal').classList.add('active');
        _validationResolvers.push(resolve);
    });
}
function closeValidationModal() {
    document.getElementById('validationModal').classList.remove('active');
    _validationResolvers.splice(0).forEach(r => r());
}

// Shows violations one at a time with prev/next navigation, as a readable card:
// type chip · subject · what is wrong · extra info · "How to fix".
// opts: { title, intro } — e.g. the publish path uses title 'Cannot Publish'.
function _violEsc(t) {
    return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function _violParse(v) {
    const rawType = v.rule === 'HC16' && typeof _mgViolationDetails === 'function' && _mgViolationDetails(v)
        ? 'Merged-Class Consistency'
        : (v.type || (v.rule ? `Conflict: ${v.rule}` : 'Schedule Conflict'));
    const type = rawType.replace(/^Conflict:\s*/i, '');
    let subject = v.subject || '';
    let detail = String(v.detail || '').trim();
    // Many details start with the subject: '"COMP 015": The day ...' — lift it out.
    const lead = detail.match(/^"([^"]+)"\s*[:—-]\s*/);
    if (lead) { if (!subject) subject = lead[1]; detail = detail.slice(lead[0].length); }
    // Python-style lists ("['Monday', 'Tuesday']") read as "Monday + Tuesday".
    detail = detail.replace(/\[((?:\s*'[^']*'\s*,?)+)\]/g,
        (_, inner) => inner.split(',').map(x => x.trim().replace(/^'|'$/g, '')).filter(Boolean).join(' + '));
    // Split into sentences: the first says what is wrong, "Please ..." is the fix,
    // the rest (e.g. "Allowed pairings are: ...") is supporting info.
    const sentences = (detail.match(/[^.!?]+[.!?]*(?:\s+|$)/g) || [detail]).map(x => x.trim()).filter(Boolean);
    const fixIdx = sentences.findIndex(x => /^(please|try|choose|select|adjust|move|change|assign)\b/i.test(x));
    const fix = fixIdx >= 0 ? sentences[fixIdx].replace(/^please\s+/i, '').replace(/^\w/, c => c.toUpperCase()) : '';
    const rest = sentences.filter((_, i) => i !== fixIdx);
    return { type, subject, what: rest[0] || '', info: rest.slice(1).join(' '), fix };
}

// HC16 group model: group, section, expected slot, actual slot and faculty issue.
function _violMergeHtml(v) {
    const d = typeof _mgViolationDetails === 'function' ? _mgViolationDetails(v) : null;
    if (!d) return '';
    return `<div class="viol-mg"><div class="viol-mg-row"><span>Status</span><b>${_violEsc(d.state)}</b></div>` +
        d.rows.map(([k, val]) => `<div class="viol-mg-row"><span>${_violEsc(k)}</span><b>${_violEsc(val)}</b></div>`).join('') +
        `</div>`;
}

async function _showFirstViolation(violations, opts = {}) {
    if (!violations || !violations.length) return;
    const total = violations.length;
    let current = 0;
    const msgEl = document.getElementById('validationModalMessage');

    function _renderViol(idx) {
        const p = _violParse(violations[idx]);
        const intro = opts.intro || (total > 1 ? 'Fix these issues to continue:' : 'Fix this issue to continue:');
        const counter = total > 1 ? `<span class="viol-count">${idx + 1} of ${total}</span>` : '';
        const nav = total > 1 ? `<div class="viol-nav">` +
            `<button class="viol-nav-btn" ${idx === 0 ? 'disabled' : ''} onclick="window._violNavPrev()"><i class="fas fa-chevron-left"></i> Previous</button>` +
            `<button class="viol-nav-btn" ${idx === total - 1 ? 'disabled' : ''} onclick="window._violNavNext()">Next <i class="fas fa-chevron-right"></i></button>` +
            `</div>` : '';
        msgEl.style.whiteSpace = 'normal';
        msgEl.innerHTML =
            `<div class="viol-intro">${_violEsc(intro)}${counter}</div>` +
            `<div class="viol-card">` +
                `<span class="viol-chip">${_violEsc(p.type)}</span>` +
                (p.subject ? `<div class="viol-subject">${_violEsc(p.subject)}</div>` : '') +
                (p.what ? `<div class="viol-what">${_violEsc(p.what)}</div>` : '') +
                (p.info ? `<div class="viol-info">${_violEsc(p.info)}</div>` : '') +
                (p.fix ? `<div class="viol-fix"><i class="fas fa-lightbulb"></i><span><strong>How to fix:</strong> ${_violEsc(p.fix)}</span></div>` : '') +
                _violMergeHtml(violations[idx]) +
            `</div>` + nav;
    }

    window._violNavPrev = () => { if (current > 0) { current--; _renderViol(current); } };
    window._violNavNext = () => { if (current < total - 1) { current++; _renderViol(current); } };

    const pr = showValidationModal(opts.title || 'Cannot Save', '');
    _renderViol(0);
    await pr;
}

function showNochangeModal() {
    return new Promise(resolve => {
        document.getElementById('nochangeModal').classList.add('active');
        window._nochangeResolve = resolve;
    });
}
function closeNochangeModal() {
    document.getElementById('nochangeModal').classList.remove('active');
    if (window._nochangeResolve) { window._nochangeResolve(); window._nochangeResolve = null; }
}

// Conflict details as a labelled list, so the clash can be identified at a glance:
// Type of conflict · Class · Time and day · Faculty · Section · Room. `detail` is either
// a plain string (older callers) or { kind: 'room'|'faculty'|'section', code, name, day,
// start, end, faculty, section, room } describing the class ALREADY in that slot.
const _CONFLICT_KINDS = {
    room:    { label: 'Room conflict',    field: 'room',
               why: 'This room is already in use at this time.',
               fix: 'Choose another room, or move this slice to another day or time.' },
    faculty: { label: 'Faculty conflict', field: 'faculty',
               why: 'This faculty is already teaching another class at this time.',
               fix: 'Move this slice to another day or time, or choose another faculty.' },
    section: { label: 'Section conflict', field: 'section',
               why: 'This section already has another class at this time.',
               fix: 'Move this slice to another day or time.' },
};
// A conflict detail object that still reads as the old one-line sentence wherever it is
// used as text (logs, string checks): String(_conflictDetail({...})).
function _conflictDetail(d) {
    return Object.assign({ toString() { return _conflictText(this); } }, d);
}
function _conflictText(d) {
    const cls = `"${_classLabel(d.code, d.name)}"${d.section ? ` (${d.section})` : ''}`;
    const when = `on ${d.day} — ${d.start} to ${d.end}`;
    const mine = d.mine ? `, which overlaps this subject's ${d.mine} slice` : '';
    if (d.kind === 'faculty')
        return `Faculty conflict: ${d.faculty || 'This faculty'} already has ${cls} ${when}${mine}. Faculty cannot have overlapping schedules.`;
    if (d.kind === 'section')
        return `Section conflict: ${cls} is already scheduled ${when}${mine}. A section cannot have two classes at the same time.`;
    return `Room conflict: ${cls} is already scheduled in ${d.room || 'this room'} ${when}${mine}.`;
}
function _conflictDetailHtml(d) {
    const esc = t => String(t == null || t === '' ? '—' : t)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const k = _CONFLICT_KINDS[d.kind] || { label: 'Schedule conflict', field: '', why: '', fix: '' };
    const when = [d.day, d.start && d.end ? `${d.start} – ${d.end}` : ''].filter(Boolean).join(' · ');
    const rows = [
        ['Type of conflict', k.label, 'type'],
        ['Class',            _classLabel(d.code, d.name), ''],
        ['Time and day',     when, 'time'],
        ['Faculty',          d.faculty || 'TBA', 'faculty'],
        ['Section',          d.section, 'section'],
        ['Room',             d.room || 'TBA', 'room'],
    ];
    if (d.mine) rows.push(["This subject's slice", d.mine, '']);
    return `<span class="cf-why">${esc(k.why)} It clashes with:</span>` +
        `<table class="cf-table">${rows.map(([lbl, val, key]) =>
            `<tr class="${key === 'type' || key === k.field || key === 'time' ? 'cf-hit' : ''}">` +
            `<th>${lbl}</th><td>${esc(val)}</td></tr>`).join('')}</table>` +
        (k.fix ? `<span class="cf-fix"><i class="fas fa-lightbulb"></i> ${esc(k.fix)}</span>` : '');
}
// The open section's label (e.g. "BSND 3-1") for conflicts inside this section.
function _currentSectionLabel() {
    const t = (document.getElementById('bc-sect-text')?.textContent || '').trim();
    if (t) return t;
    const s = document.getElementById('sel_section');
    return (s && s.selectedIndex >= 0 && s.options[s.selectedIndex]) ? s.options[s.selectedIndex].text : '';
}
// "BSND – BSND 3-1" style label without the surrounding brackets of _classWhere.
function _sectionLabel(prog, sect, yl) {
    const w = _classWhere(prog, sect).trim().replace(/^\(|\)$/g, '');
    return w || (prog && yl ? `${prog} ${yl}` : '');
}

const _conflictResolvers = [];
function showConflictModal(detail) {
    return new Promise(resolve => {
        const detailEl = document.getElementById('conflictModalDetail');
        if (detail && typeof detail === 'object') {
            detailEl.innerHTML = _conflictDetailHtml(detail);
            detailEl.classList.add('cf-structured');
            detailEl.style.display = 'block';
        } else if (detail) {
            detailEl.textContent = detail;
            detailEl.classList.remove('cf-structured');
            detailEl.style.display = 'block';
        } else {
            detailEl.style.display = 'none';
        }
        document.getElementById('conflictModal').classList.add('active');
        // Same as showValidationModal: a second conflict on top must not strand the first caller.
        _conflictResolvers.push(resolve);
    });
}

function closeConflictModal() {
    document.getElementById('conflictModal').classList.remove('active');
    _conflictResolvers.splice(0).forEach(r => r());
}


/* ══════════════════════════════════════════════════════════════
   Keep calendar pills aligned while the layout width changes
   Pills are absolutely positioned from measured column widths. Toggling the sidebar
   (☰) or resizing the window changes those widths; instead of re-rendering (fetch +
   redraw, which lagged and flickered), each pill carries its day column and overlap
   slot (data-day-idx / data-ov-idx / data-ov-cnt) and only its left/width are
   recomputed — the same formula the renderers use — on every observed size change,
   so pills move in step with the animation. Top/height don't depend on width.
   ══════════════════════════════════════════════════════════════ */
function _reflowPills(wrapper, table) {
    if (!wrapper || !table) return;
    const firstCell = table.querySelector('tbody td:nth-child(2)');
    const timeCol   = table.querySelector('.time-col');
    if (!firstCell || !timeCol || !firstCell.offsetWidth) return;
    const colWidth = firstCell.offsetWidth;
    const leftOff  = timeCol.offsetWidth;
    wrapper.querySelectorAll('.schedule-pill').forEach(p => {
        if (p.dataset.dayIdx === undefined) return;
        const dayIdx = +p.dataset.dayIdx, ovIdx = +p.dataset.ovIdx || 0, ovCnt = +p.dataset.ovCnt || 1;
        const w = (colWidth - 6) / ovCnt;
        p.style.width = (w - 2) + 'px';
        p.style.left  = (leftOff + dayIdx * colWidth + ovIdx * w + 3) + 'px';
    });
}

(function _watchCalendarWidths() {
    if (typeof ResizeObserver === 'undefined') return;
    const watch = (wrapperId, tableId) => {
        const wrapper = document.getElementById(wrapperId);
        const table   = document.getElementById(tableId);
        if (!wrapper || !table) return;
        let frame = 0;
        new ResizeObserver(() => {
            if (frame) return;                       // at most once per animation frame
            frame = requestAnimationFrame(() => { frame = 0; _reflowPills(wrapper, table); });
        }).observe(table);
    };
    const ready = () => {
        watch('gridWrapper',   'mainTimetable');   // Room View / Program View
        watch('flGridWrapper', 'flTimetable');     // Faculty Load → Calendar View
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
    else ready();
})();
