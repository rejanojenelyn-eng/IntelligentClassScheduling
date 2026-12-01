/* report_filters.js — shared by academic/reports.html and admin/reports_admin.html.

   RptPick    multi-pick lists (Section / Faculty / Building / Room): checkbox lists shown as
              searchable dropdowns by multi_dropdown.js. Nothing ticked = All.
   RptNotice  the "fill in these filters" message, shown in place: the missing group's label
              turns red with a one-line hint under it (no pop-up) until the user picks there.
   RptState   remembers the report you previewed (which modal + every filter) so that
              "Back to Reports" on the preview page — or the browser's Back — reopens it
              exactly as it was, instead of the bare Reports page. */
(function () {
    'use strict';

    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ── RptPick ──────────────────────────────────────────────────────────────
    // items: [{ value, label, code?, sub?, attrs? }] -> <label class="rpt-cb-item"> rows
    function itemsHtml(cls, items) {
        return items.map(o => {
            const extra = Object.entries(o.attrs || {}).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('');
            const search = (String(o.code || '') + ' ' + o.label + ' ' + (o.sub || '')).toLowerCase();
            return `<label class="rpt-cb-item" data-label="${esc(o.label)}" data-code="${esc(o.code || '')}"` +
                   ` data-search="${esc(search)}"${extra}><input type="checkbox" class="${cls}" value="${esc(o.value)}"> ` +
                   `${esc(o.label)}${o.sub ? ` <small style="color:#999;font-weight:700;font-size:.68rem;margin-left:4px;">${esc(o.sub)}</small>` : ''}</label>`;
        }).join('');
    }

    function checked(root, cls) {
        return Array.from((root || document).querySelectorAll('input.' + cls + ':checked')).map(c => c.value);
    }

    function syncDropdown(list) {
        const wrap = list && list._mddWrap;
        if (!wrap) return;
        // MultiDD decides at start-up whether a list is long enough for a search box; a list
        // that is filled in later (Section) decides again here.
        const n = list.querySelectorAll('input[type=checkbox]').length;
        const box = wrap.querySelector('.mdd-search');
        if (box) box.style.display = n > 6 ? '' : 'none';
        if (window.MultiDD) MultiDD.refreshAll();
    }

    // Section list for the Class Schedule report: one entry per section name (the server
    // merges the same section across Academic Years). Ticks survive a reload by name.
    const sectionAborts = new WeakMap();
    async function refreshSections(list, cls, query) {
        if (!list) return;
        const keep = new Set(Array.from(list.querySelectorAll('input:checked'))
            .map(cb => cb.closest('[data-label]').dataset.label));
        (list._pendingLabels || []).forEach(l => keep.add(l));
        if (sectionAborts.get(list)) sectionAborts.get(list).abort();
        const ctl = new AbortController();
        sectionAborts.set(list, ctl);
        try {
            const res = await fetch('/reports/class_schedule/sections?' + query.toString(), { signal: ctl.signal });
            const data = await res.json();
            const secs = data.sections || [];
            list.innerHTML = secs.length
                ? itemsHtml(cls, secs.map(s => ({ value: s.id, label: s.label })))
                : '<div class="rpt-cb-none">No sections for the selected filters.</div>';
            list.querySelectorAll('input.' + cls).forEach(cb => {
                if (keep.has(cb.closest('[data-label]').dataset.label)) cb.checked = true;
            });
            list._pendingLabels = null;
            syncDropdown(list);
        } catch (e) { /* aborted, or offline: keep the current list */ }
    }

    // Room list follows the chosen Building(s) and Room Type: other rooms are hidden and
    // unticked. Nothing chosen = every room.
    function filterRooms(roomList, bldgIds, roomType) {
        if (!roomList) return;
        const b = new Set((bldgIds || []).map(String));
        let shown = 0;
        roomList.querySelectorAll('.rpt-cb-item').forEach(row => {
            const ok = (!b.size || b.has(String(row.dataset.bldg || ''))) &&
                       (!roomType || String(row.dataset.type || '') === String(roomType));
            row.style.display = ok ? '' : 'none';
            const cb = row.querySelector('input');
            if (!ok && cb.checked) cb.checked = false;
            if (ok) shown++;
        });
        let none = roomList.querySelector('.rpt-cb-none');
        if (!shown && !none) {
            none = document.createElement('div');
            none.className = 'rpt-cb-none';
            none.textContent = 'No rooms in the selected building(s) / type.';
            roomList.appendChild(none);
        } else if (shown && none) none.remove();
        if (window.MultiDD) MultiDD.refreshAll();
    }

    window.RptPick = { itemsHtml, checked, refreshSections, filterRooms, syncDropdown, esc };

    // ── RptNotice ────────────────────────────────────────────────────────────
    // missing: [{ label, el }] — el is the filter group that needs a value. Kept simple: no
    // pop-up; the group's label turns red and a one-line hint sits under it until the user
    // picks something there.
    const PICK = 'input, select, .fl-fac-opt, .curr-exp-curr-item, .room-exp-bldg-item';
    function notice(missing, intro) {
        const verb = intro || 'Please choose';
        missing.forEach(m => {
            if (!m.el) return;
            m.el.classList.add('rpt-missing');
            let msg = m.el.nextElementSibling;
            if (!msg || !msg.classList.contains('rpt-missing-msg')) {
                msg = document.createElement('div');
                msg.className = 'rpt-missing-msg';
                m.el.insertAdjacentElement('afterend', msg);
            }
            msg.textContent = `${verb} ${m.label}.`;
            const off = e => {
                if (e.type === 'click' && !(e.target.closest && e.target.closest(PICK))) return;
                m.el.classList.remove('rpt-missing'); msg.remove();
                m.el.removeEventListener('change', off); m.el.removeEventListener('click', off);
            };
            m.el.addEventListener('change', off);
            m.el.addEventListener('click', off);
        });
        const first = missing.find(m => m.el);
        if (first) { first.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return Promise.resolve(); }
        const names = missing.map(m => m.label);      // nothing to point at: say it once
        if (window.uiAlert) return uiAlert({ title: 'Missing filter', message: `${verb} ${names.join(' and ')}.` });
        alert(`${verb} ${names.join(' and ')}.`);
        return Promise.resolve();
    }
    // Take the hint off el (e.g. once a selection list has something ticked again).
    notice.clear = el => {
        if (!el || !el.classList.contains('rpt-missing')) return;
        el.classList.remove('rpt-missing');
        const msg = el.nextElementSibling;
        if (msg && msg.classList.contains('rpt-missing-msg')) msg.remove();
    };
    window.RptNotice = notice;

    const css = document.createElement('style');
    css.textContent =
        '.rpt-missing .rpt-cb-group-title,.rpt-missing>label{color:#c62828 !important;}' +
        '.rpt-missing .mdd-trigger,.rpt-missing .rpt-cb-list,.rpt-missing select,.rpt-missing .fl-fac-trigger,' +
        '.rpt-missing.curr-exp-list,.rpt-missing.room-exp-bldg-list{border-color:#e8a0a0 !important;}' +
        '.rpt-missing-msg{color:#c62828;font-size:.72rem;font-weight:600;margin:-8px 0 12px;}' +
        '.curr-exp-list+.rpt-missing-msg,.room-exp-bldg-list+.rpt-missing-msg{margin:6px 0 0;}';
    document.head.appendChild(css);

    // ── RptState ─────────────────────────────────────────────────────────────
    const KEY = 'rptLastPreview.v1';

    // Every checkbox (by class + value + row label) and every <select> in root, and the
    // selected View Layout card.
    function capture(root) {
        const st = { cb: [], sel: {}, layout: null };
        if (!root) return st;
        root.querySelectorAll('input[type=checkbox]').forEach(cb => {
            if (cb.classList.contains('sa-cb') || !cb.checked) return;
            const row = cb.closest('[data-label]');
            st.cb.push([cb.className, cb.value, row ? row.dataset.label : '']);
        });
        root.querySelectorAll('select[id]').forEach(s => { st.sel[s.id] = s.value; });
        root.querySelectorAll('.rpt-layout-card.selected').forEach(c => {
            const sec = c.closest('[id]');
            (st.layouts = st.layouts || {})[sec ? sec.id : ''] = c.dataset.layout;
        });
        return st;
    }

    // Puts a captured state back. Lists filled in later (Section) get their ticks by name
    // once they load (list._pendingLabels, read by refreshSections).
    function apply(root, st) {
        if (!root || !st) return;
        const want = new Set(st.cb.map(([c, v]) => c + '\u0001' + v));
        root.querySelectorAll('input[type=checkbox]').forEach(cb => {
            if (cb.classList.contains('sa-cb')) return;
            cb.checked = want.has(cb.className + '\u0001' + cb.value);
            const row = cb.closest('.emp-cb-item, .room-exp-bldg-item');
            if (row) row.classList.toggle('selected', cb.checked);
        });
        root.querySelectorAll('[data-match-label]').forEach(list => {
            const cls = list.getAttribute('data-match-label');
            list._pendingLabels = st.cb.filter(([c]) => c === cls).map(x => x[2]).filter(Boolean);
        });
        Object.entries(st.sel || {}).forEach(([id, v]) => {
            const s = root.querySelector('#' + CSS.escape(id));
            if (s && Array.from(s.options).some(o => o.value === v)) s.value = v;
        });
        Object.entries(st.layouts || {}).forEach(([secId, layout]) => {
            const scope = secId ? root.querySelector('#' + CSS.escape(secId)) || root : root;
            const card = scope.querySelector(`.rpt-layout-card[data-layout="${layout}"]`);
            if (card) card.click();
        });
        if (window.SelectAll) SelectAll.refreshAll();
        if (window.MultiDD) MultiDD.refreshAll();
    }

    function save(entry) {
        try {
            sessionStorage.setItem(KEY, JSON.stringify(Object.assign({ page: location.pathname, t: Date.now() }, entry)));
        } catch (e) {}
    }

    // The saved entry when this page was reached by "Back to Reports" (#reopen) or the
    // browser's Back button; null otherwise. Used once (a later Back to this page doesn't
    // reopen it again) and only for a few hours. The #reopen marker is removed from the URL.
    function pending() {
        let entry = null;
        try {
            entry = JSON.parse(sessionStorage.getItem(KEY) || 'null');
            if (entry && !(Date.now() - (entry.t || 0) < 3 * 3600 * 1000)) entry = null;
        } catch (e) {}
        const viaLink = location.hash === '#reopen';
        let viaBack = false;
        try {
            const nav = performance.getEntriesByType('navigation')[0];
            viaBack = !!nav && nav.type === 'back_forward';
        } catch (e) {}
        if (viaLink) history.replaceState(null, '', location.pathname + location.search);
        if (!(viaLink || viaBack) || !entry || entry.page !== location.pathname) return null;
        try { sessionStorage.removeItem(KEY); } catch (e) {}
        return entry;
    }

    window.RptState = { capture, apply, save, pending };
})();
