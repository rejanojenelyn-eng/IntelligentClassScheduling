/* filter_clear.js — one "Clear All" for a whole filter/search bar, so users don't have to
   undo each search box and dropdown one by one. Loaded by academic/base.html,
   admin/base_admin.html and faculty/base_faculty.html.

   Markup:
     <button type="button" class="fc-btn" data-filter-clear="#myFilterBar">
         <i class="fas fa-rotate-left"></i> Clear All</button>
   data-filter-clear is a CSS selector list naming the area(s) whose controls are cleared
   (a selector may also name a single control). Empty = the closest [data-filter-scope].
   Works for bars written into the page and for ones scripts build later (Reports modal).

   What "cleared" means:
     text / search inputs ......... emptied
     <select> ..................... the option marked data-clear-default, else the blank or
                                    "All" option (value "" or "All"), else the option the
                                    page was served with selected, else the first option.
                                    data-clear-to="default" on the <select> skips the
                                    blank/All step (e.g. keep the current Academic Year).
     checkboxes / radios .......... back to how the page drew them (defaultChecked)
     data-clear-skip .............. on a control (or a wrapper) leaves it alone
     data-clear-label="#el" ....... on a hidden <select> behind a custom picker: #el's text
                                    is set to the cleared option's text
   Values are all set first, then the page's own handlers run through the normal events
   (input + keyup for text, change for the rest), so each handler sees the final state.
   Hidden, disabled, button and file inputs are never touched.
   Checkboxes in a select_all.js group go back to the group's starting state (an "All"
   group fully ticked = no filter), not to unticked.
   data-filter-clear-fn="name" (instead of data-filter-clear) calls window[name]() — for
   modals whose lists their own code re-draws (Curriculum / Room & Building List).
   Afterwards a bubbling "filters:cleared" event is fired on the button. */
(function () {
    const CSS = `
.fc-btn { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; white-space: nowrap;
    padding: 6px 12px; border: 1.5px solid #e0cccc; border-radius: 8px; background: #fff;
    color: #800000; font: 700 .74rem/1.2 'Montserrat', sans-serif; letter-spacing: .3px;
    cursor: pointer; transition: background .15s, border-color .15s, color .15s, opacity .15s; }
.fc-btn i { font-size: .72rem; }
.fc-btn:hover { background: #800000; border-color: #800000; color: #fff; }
.fc-btn.fc-idle { opacity: .55; }
.fc-btn.fc-idle:hover { opacity: 1; }
.fc-btn:focus-visible { outline: 2px solid #800000; outline-offset: 2px; }
.fc-btn.fc-on-dark { background: rgba(255,255,255,.12); border-color: rgba(255,255,255,.45); color: #fff; }
.fc-btn.fc-on-dark:hover { background: #fff; color: #800000; border-color: #fff; }
.fc-btn.fc-link { padding: 2px 4px; border: 0; background: none; color: #800000; }
.fc-btn.fc-link:hover { background: none; color: #600000; text-decoration: underline; }
.fc-btn.fc-on-dark.fc-link { color: #fff; }
.fc-btn.fc-on-dark.fc-link:hover { color: #FFDF00; }
.fc-btn-wrap { display: flex; align-items: flex-end; flex-shrink: 0; }
`;
    function injectStyle() {
        if (document.getElementById('fc-style')) return;
        const s = document.createElement('style');
        s.id = 'fc-style';
        s.textContent = CSS;
        document.head.appendChild(s);
    }

    const TEXT_TYPES = /^(text|search|email|tel|url|number|date|time|month|week|datetime-local)$/i;

    function scopesFor(btn) {
        const sel = (btn.getAttribute('data-filter-clear') || '').trim();
        if (!sel) {
            const s = btn.closest('[data-filter-scope]');
            return s ? [s] : [];
        }
        try { return Array.from(document.querySelectorAll(sel)); } catch (e) { return []; }
    }

    function controlsIn(scopes) {
        const seen = new Set(), out = [];
        scopes.forEach(scope => {
            const list = scope.matches('input, select, textarea') ? [scope]
                : Array.from(scope.querySelectorAll('input, select, textarea'));
            list.forEach(el => {
                if (seen.has(el)) return;
                seen.add(el);
                if (el.disabled || el.closest('[data-clear-skip]')) return;
                if (el.tagName === 'INPUT') {
                    const t = (el.type || 'text').toLowerCase();
                    if (t === 'hidden' || t === 'file' || t === 'button' || t === 'submit' || t === 'reset' || t === 'password') return;
                }
                out.push(el);
            });
        });
        return out;
    }

    function clearIndex(sel) {
        const opts = Array.from(sel.options);
        if (!opts.length) return -1;
        let i = opts.findIndex(o => o.hasAttribute('data-clear-default'));
        if (i < 0 && sel.getAttribute('data-clear-to') !== 'default')
            i = opts.findIndex(o => o.value === '' || o.value.toLowerCase() === 'all');
        if (i < 0) i = opts.findIndex(o => o.defaultSelected);
        return i < 0 ? 0 : i;
    }

    // A checkbox's cleared state. In a select_all.js group that is the group's starting
    // state: an "All" group (data-select-all-any) fully ticked — which means no filter —
    // except values it skips and rows hidden by the page; any other group empty.
    function startChecked(cb) {
        const list = cb.closest('[data-select-all]');
        if (!list || !list._saToggle) return cb.defaultChecked;
        if (!list.hasAttribute('data-select-all-any')) return false;
        const skip = (list.getAttribute('data-select-all-skip') || '').split(',').map(s => s.trim());
        const row = cb.closest('.rpt-cb-item, .emp-cb-item, .room-exp-bldg-item, .se-cb-item, .se-prog-item') || cb.closest('label') || cb;
        if (row.style.display === 'none') return cb.checked;
        return skip.indexOf(cb.value) === -1;
    }

    // What the control should hold once cleared, and whether it holds something else now.
    function plan(el) {
        if (el.tagName === 'SELECT') {
            if (el.multiple) {
                const want = Array.from(el.options).map(o => o.defaultSelected);
                const dirty = Array.from(el.options).some((o, k) => o.selected !== want[k]);
                return { dirty, apply: () => Array.from(el.options).forEach((o, k) => { o.selected = want[k]; }), kind: 'change' };
            }
            const i = clearIndex(el);
            return { dirty: i >= 0 && el.selectedIndex !== i, apply: () => { el.selectedIndex = i; }, kind: 'change' };
        }
        if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
            if (el.classList.contains('sa-cb')) return { dirty: false };   // a group's Select All follows its boxes
            const want = startChecked(el);
            return { dirty: el.checked !== want, apply: () => { el.checked = want; }, kind: 'change' };
        }
        if (el.tagName === 'TEXTAREA' || TEXT_TYPES.test(el.type || 'text')) {
            return { dirty: el.value !== '', apply: () => { el.value = ''; }, kind: 'input' };
        }
        return { dirty: false };
    }

    function syncLabel(sel) {
        const target = sel.getAttribute('data-clear-label');
        if (!target) return;
        const el = document.querySelector(target);
        const opt = sel.options[sel.selectedIndex];
        if (el) { el.textContent = opt ? opt.textContent.trim() : ''; el.title = ''; }
    }

    function clearScopes(scopes, btn) {
        const changed = [];
        controlsIn(scopes).forEach(el => {
            const p = plan(el);
            if (p.dirty) { p.apply(); changed.push([el, p.kind]); }
        });
        changed.forEach(([el, kind]) => {
            if (kind === 'input') {
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Backspace' }));
            } else {
                if (el.tagName === 'SELECT') syncLabel(el);
                el.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
        if (window.SelectAll && typeof window.SelectAll.refreshAll === 'function') {
            try { window.SelectAll.refreshAll(); } catch (e) {}
        }
        if (window.MultiDD && typeof window.MultiDD.refreshAll === 'function') {
            try { window.MultiDD.refreshAll(); } catch (e) {}
        }
        (btn || document).dispatchEvent(new CustomEvent('filters:cleared', { bubbles: true, detail: { changed: changed.length } }));
        return changed.length;
    }

    function isDirty(scopes) {
        return controlsIn(scopes).some(el => plan(el).dirty);
    }

    function refreshButtons() {
        document.querySelectorAll('.fc-btn[data-filter-clear]').forEach(btn => {
            const dirty = isDirty(scopesFor(btn));
            btn.classList.toggle('fc-idle', !dirty);
            btn.setAttribute('aria-label', dirty ? 'Clear all filters' : 'Clear all filters (nothing to clear)');
        });
    }
    let pending = 0;
    function refreshSoon() {
        if (pending) return;
        pending = requestAnimationFrame(() => { pending = 0; refreshButtons(); });
    }

    document.addEventListener('click', e => {
        const btn = e.target.closest('[data-filter-clear], [data-filter-clear-fn]');
        if (!btn) return;
        e.preventDefault();
        const fn = btn.getAttribute('data-filter-clear-fn');
        if (fn) {            // the page's own reset (lists its code re-draws itself)
            if (typeof window[fn] === 'function') window[fn]();
            btn.dispatchEvent(new CustomEvent('filters:cleared', { bubbles: true }));
            return;
        }
        clearScopes(scopesFor(btn), btn);
        refreshSoon();
        setTimeout(refreshButtons, 400);   // cascades (e.g. Program -> Year Level) refill later
    });
    document.addEventListener('input', refreshSoon, true);
    document.addEventListener('change', refreshSoon, true);
    document.addEventListener('pointerover', e => {
        if (e.target.closest && e.target.closest('.fc-btn')) refreshSoon();
    });

    function start() {
        injectStyle();
        refreshButtons();
        setTimeout(refreshButtons, 800);   // after pages restore filters from the URL / storage
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();

    window.FilterClear = {
        clear: (selector, btn) => clearScopes(Array.from(document.querySelectorAll(selector)), btn),
        refresh: refreshButtons,
    };
})();
