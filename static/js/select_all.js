/* "Select All" checkbox for a Reports filter checkbox group.

   Mark the group's checkbox list with data-select-all and call SelectAll.initAll(root).
   A "Select All" checkbox is added to the group's title row (.rpt-cb-group-title or
   .emp-export-section-header, else the nearest heading before the list — an export
   modal's <h4> or step label). It ticks / unticks every box of the list (rows hidden with
   display:none are left alone) and follows the list: ticked when every box is, a dash
   when only some are. Works with multi_dropdown.js lists too (the boxes stay the same).

   data-select-all-any   Ticking every box means "no filter" — the report's All. Such a
                         group starts with everything ticked, and SelectAll.values() returns
                         [] for it while everything is ticked, so the report is exactly the
                         old "All" (e.g. faculty with no designation are still listed when
                         every Designation is ticked).
   data-select-all-skip  Comma-separated values Select All leaves alone (picked only by
                         hand), e.g. "Archive" on Faculty Status.

   Code that ticks / unticks boxes itself calls SelectAll.refreshAll(); code that resets a
   group to its starting state calls SelectAll.reset(root). */
(function () {
    var CSS =
        '.sa-head{display:flex;align-items:center;gap:10px;}' +
        // order: after a heading's own decoration too (the Room export's divider line).
        '.sa-toggle{order:99;margin-left:auto;display:inline-flex;align-items:center;gap:6px;cursor:pointer;' +
        'font-size:.72rem;font-weight:700;letter-spacing:0;text-transform:none;color:#800000;white-space:nowrap;user-select:none;}' +
        '.sa-toggle input{width:14px;height:14px;margin:0;accent-color:#800000;cursor:pointer;}' +
        '[data-select-all] input[type=checkbox]{accent-color:#800000;}';

    function ensureStyle() {
        if (document.getElementById('sa-style')) return;
        var st = document.createElement('style');
        st.id = 'sa-style'; st.textContent = CSS;
        document.head.appendChild(st);
    }

    function boxes(list) {
        return Array.prototype.filter.call(list.querySelectorAll('input[type=checkbox]'),
                                           function (cb) { return !cb.classList.contains('sa-cb'); });
    }
    var ROW = '.rpt-cb-item, .emp-cb-item, .room-exp-bldg-item, .se-cb-item, .se-prog-item';
    function rowOf(cb) { return cb.closest(ROW) || cb.closest('label') || cb; }
    // The group's title: its group box's title row, else the nearest heading before the
    // list (an export modal's <h4> or step label) — skipping search boxes / buttons between.
    var HEAD = '.rpt-cb-group-title, .emp-export-section-header';
    var PREV_HEAD = 'h1, h2, h3, h4, h5, h6, .room-exp-section-label, .rpt-cb-group-title, .emp-export-section-header';
    function headOf(list) {
        var group = list.closest('.rpt-cb-group, .emp-export-section');
        var head = group && group.querySelector(HEAD);
        if (head) return head;
        for (var el = (list._mddWrap || list).previousElementSibling; el; el = el.previousElementSibling) {
            if (el.matches(PREV_HEAD)) return el;
        }
        return null;
    }
    function skipSet(list) {
        return (list.getAttribute('data-select-all-skip') || '').split(',')
            .map(function (s) { return s.trim(); }).filter(Boolean);
    }
    // The boxes Select All acts on: shown, and not a skipped value.
    function eligible(list) {
        var skip = skipSet(list);
        return boxes(list).filter(function (cb) {
            return rowOf(cb).style.display !== 'none' && skip.indexOf(cb.value) === -1;
        });
    }
    function setBox(cb, on, fire) {
        if (cb.checked === on) return;
        cb.checked = on;
        var row = cb.closest('.emp-cb-item, .room-exp-bldg-item');    // rows styled by .selected
        if (row) row.classList.toggle('selected', on);
        if (fire) cb.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function sync(list) {
        var t = list._saToggle;
        if (!t) return;
        var el = eligible(list), n = el.filter(function (cb) { return cb.checked; }).length;
        t.checked = el.length > 0 && n === el.length;
        t.indeterminate = n > 0 && n < el.length;
    }

    function setAll(list, on, fire) {
        // Ticking acts on the eligible boxes only; clearing clears every box.
        (on ? eligible(list) : boxes(list)).forEach(function (cb) { setBox(cb, on, fire); });
        sync(list);
    }

    function startState(list) {
        // "All" groups start fully ticked; required groups start empty.
        setAll(list, list.hasAttribute('data-select-all-any'), false);
    }

    function init(list) {
        if (!list || list._saToggle) return;
        ensureStyle();
        var head = headOf(list);
        if (!head) return;
        head.classList.add('sa-head');
        var lab = document.createElement('label');
        lab.className = 'sa-toggle';
        lab.innerHTML = '<input type="checkbox" class="sa-cb"> Select All';
        head.appendChild(lab);
        var t = lab.querySelector('input');
        list._saToggle = t;
        t.addEventListener('click', function (e) { e.stopPropagation(); });
        t.addEventListener('change', function () { setAll(list, t.checked, true); });
        list.addEventListener('change', function () { sync(list); });
        // Rows that toggle on a click of the row itself (no change event) are caught here.
        // (now, for a row's own click handler; next tick, for a <label> whose box flips after).
        list.addEventListener('click', function () { sync(list); setTimeout(function () { sync(list); }, 0); });
        startState(list);
    }

    function lists(root) {
        return Array.prototype.slice.call((root || document).querySelectorAll('[data-select-all]'));
    }

    window.SelectAll = {
        init: init,
        initAll: function (root) { lists(root).forEach(init); },
        // Back to the starting state (All groups ticked, the rest empty) — no change events.
        reset: function (root) { lists(root).forEach(function (l) { if (l._saToggle) startState(l); }); },
        refreshAll: function () { lists(document).forEach(sync); },
        // Checked values of the boxes matching `selector`; [] when it is an "All" group
        // (data-select-all-any) with every box ticked — i.e. no filter.
        values: function (selector, root) {
            var cbs = Array.prototype.slice.call((root || document).querySelectorAll(selector));
            var checked = cbs.filter(function (cb) { return cb.checked; });
            var list = cbs.length ? cbs[0].closest('[data-select-all]') : null;
            if (list && list.hasAttribute('data-select-all-any') && checked.length) {
                var el = eligible(list);
                var all = el.length > 0 && el.every(function (cb) { return cb.checked; });
                var extra = checked.some(function (cb) { return el.indexOf(cb) === -1; });
                if (all && !extra) return [];
            }
            return checked.map(function (cb) { return cb.value; });
        },
    };
})();
