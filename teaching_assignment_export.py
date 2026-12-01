"""
Faculty side → Teaching Assignment export (CSV / XLSX / PDF / DOCX).


LAYOUT follows the official PUP "Faculty Assignment" form (reference supplied
by the office): title + semester line, an EMP NO / EMP NAME / EMP STATUS ×
COLLEGE / DEPT CODE / DEPARTMENT block, REGULAR LOAD and PART-TIME tables
(Subject Code, Subject Description, Units, Year & Section, Subj. Ref., Time,
No. of Hrs, Day/s, Room, Effectivity) with blank ruled rows, each followed by
its totals (units = sum of the UNITS column, hours = sum of the NO. OF HRS
column), then TEACHING LOAD PER DAY (HOURS), OFFICIAL TIME / ADVISING TIME,
the subject-reference legend and a signature line.


DESIGN stays the system's own, identical to its other exports (Reports >
Class Schedule, Faculty List…): centred PUP logo, bold black title, the maroon
"LOPEZ, QUEZON CAMPUS" banner, black-grid tables with bold headers. The logo is
the shared file (app._SCH_LOGO_PATH, passed in by the caller).


DATA is exactly the Teaching Assignment tab's payload
(app._my_teaching_load_payload). Fields the system does not record are left
blank for hand-filling, as on the paper form: ADVISING TIME. NO. OF HRS is the
weekly meeting time of the row's TIME cell (2PM-3PM = 1); OFFICIAL TIME lists,
per day, the time blocks the faculty has classes. SUBJ. REF. is derived from the program: diploma programs
(codes starting with "D", e.g. DIT) → (T) iTech, all others → (C) College.
"""
import csv
import io
import export_style
import re


SEM_LABELS = {'A': '1st Semester', 'B': '2nd Semester', 'C': 'Summer'}
_SEM_WORDS = {'1st Semester': 'FIRST SEMESTER', '2nd Semester': 'SECOND SEMESTER', 'Summer': 'SUMMER'}


LOAD_HEADERS = ['SUBJECT CODE', 'SUBJECT DESCRIPTION', 'UNITS', 'YEAR & SECTION', 'SUBJ. REF.',
                'TIME', 'NO. OF HRS', 'DAY/S', 'ROOM', 'EFFTVTY.']
HOURS_COL = LOAD_HEADERS.index('NO. OF HRS')
LOAD_CENTER = {0, 2, 3, 4, 5, 6, 7, 8, 9}          # everything but the description
LOAD_COL_CM = [1.75, 4.65, 0.95, 2.05, 0.95, 2.75, 1.15, 1.2, 1.4, 1.75]   # = 18.6 cm (A4 portrait, 1.2 cm margins)
LOAD_XLSX_W = [12, 33, 7, 14, 7, 21, 8, 8, 10, 12]
MIN_LOAD_ROWS = 10                                   # ruled rows per table, like the paper form
MAX_RULED_ROWS = 21     # ruled rows on the whole form (the paper form has ~21): blank padding
                        # gives way first, so a 3rd table (TS) still fits one page — see _blank_rows
# Each faculty's form fits ONE page, like the paper form: it keeps its own small type
# (Arial, not the 12 pt minimum of the other exports — see export_style.MIN_PT_ATTR),
# the PDF shrinks a form that is still too long to its page, and Excel prints each
# sheet on one page.
FORM_MIN_PT = 6.5


DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
DAY_HEADERS = ['MON', 'TUE', 'WED', 'THUR', 'FRI', 'SAT', 'SUN']
LEGEND = ('SUBJECT REFERENCE LEGEND: (C) - College, (OU) - Open University, (GS) - Graduate School, '
          '(PB) - Post Bac, (L) - Law, (T) - iTech')


COLLEGE, DEPARTMENT = 'LOPEZ, QUEZON', 'LOPEZ BRANCH'
MAROON_HEX = '800000'
CAMPUS = 'LOPEZ, QUEZON CAMPUS'


MIME = {
    'xlsx': ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'),
    'csv':  ('text/csv', '.csv'),
    'pdf':  ('application/pdf', '.pdf'),
    'docx': ('application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'),
}




# ─────────────────────────────────────────────────────────────
#  Shared content (one model, rendered by every format)
# ─────────────────────────────────────────────────────────────
def clean_filename(name):
    """Safe download name without extension (keeps letters, digits, - _ .)."""
    name = (name or '').strip()
    for ext in ('.xlsx', '.csv', '.pdf', '.docx', '.zip'):
        if name.lower().endswith(ext):
            name = name[:-len(ext)]
    name = re.sub(r'\s+', '_', name)
    name = re.sub(r'[^A-Za-z0-9._-]', '', name)
    return name.strip('._')[:150]




def export_filename(fullname, sem_label, ay_label):
    """Teaching_Assignment_[FacultyName]_[Semester]_[AcademicYear]"""
    return clean_filename(f"Teaching_Assignment_{fullname}_{sem_label}_{ay_label}") or 'Teaching_Assignment'




def _num(v):
    if v is None or v == '':
        return ''
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    return str(int(f)) if f == int(f) else f'{f:g}'




def _xl_num(v):
    """Numeric cell value for Excel (so units can be summed); text fallback."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return v if v not in (None, '') else ''
    return int(f) if f == int(f) else f




def _short_time(t):
    """'07:30 AM' → '7:30AM', '12:00 PM' → '12PM' (the form's compact style)."""
    m = re.match(r'\s*0?(\d{1,2}):(\d{2})\s*([AP]M)', t or '', re.I)
    if not m:
        return (t or '').strip()
    h, mm, ap = m.groups()
    return f"{int(h)}{'' if mm == '00' else ':' + mm}{ap.upper()}"




def compact_time_range(time_range):
    """'07:30 AM - 12:00 PM, 01:00 PM - 02:30 PM' → '7:30AM-12PM/1PM-2:30PM'."""
    parts = []
    for rng in str(time_range or '').split(','):
        ends = [e for e in rng.split(' - ')]
        if len(ends) == 2:
            parts.append(f"{_short_time(ends[0])}-{_short_time(ends[1])}")
        elif rng.strip() and rng.strip() != '—':
            parts.append(rng.strip())
    return '/'.join(parts)




def _clock_minutes(t):
    """'07:30 AM' → 450, '12:00 PM' → 720, '13:00' → 780; None if unreadable."""
    m = re.match(r'\s*(\d{1,2}):(\d{2})\s*([AP]M)?\s*$', t or '', re.I)
    if not m:
        return None
    h, mm, ap = int(m.group(1)), int(m.group(2)), (m.group(3) or '').upper()
    if ap == 'PM' and h != 12:
        h += 12
    elif ap == 'AM' and h == 12:
        h = 0
    return h * 60 + mm




def _time_ranges(time_range):
    """'07:30 AM - 09:00 AM, 01:00 PM - 02:00 PM' → [(450, 540), (780, 840)]."""
    out = []
    for rng in str(time_range or '').split(','):
        ends = rng.split(' - ')
        if len(ends) == 2:
            a, b = _clock_minutes(ends[0]), _clock_minutes(ends[1])
            if a is not None and b is not None and b > a:
                out.append((a, b))
    return out




def range_hours(time_range):
    """Hours of every meeting in a TIME cell: '02:00 PM - 03:00 PM' → 1,
    '10:00 AM - 12:00 PM, 10:00 AM - 11:30 AM' → 3.5."""
    return round(sum(b - a for a, b in _time_ranges(time_range)) / 60.0, 2)




def _clock_label(minutes):
    h, mm = divmod(int(minutes), 60)
    ap = 'AM' if h < 12 else 'PM'
    h12 = h % 12 or 12
    return f"{h12}{'' if mm == 0 else f':{mm:02d}'}{ap}"




def official_time_by_day(sessions):
    """{'Monday': ['7:30AM-12PM', '1PM-4PM'], ...} — the time blocks the faculty
    has classes each day (overlapping / back-to-back classes joined into one block)."""
    by_day = {}
    for s in sessions or []:
        day = (s.get('days') or '').strip()
        if day in DAYS:
            by_day.setdefault(day, []).extend(_time_ranges(s.get('time_range')))
    out = {}
    for day, rngs in by_day.items():
        blocks = []
        for a, b in sorted(rngs):
            if blocks and a <= blocks[-1][1]:
                blocks[-1][1] = max(blocks[-1][1], b)
            else:
                blocks.append([a, b])
        out[day] = [f"{_clock_label(a)}-{_clock_label(b)}" for a, b in blocks]
    return out




def subject_reference(year_section):
    """(T) iTech for diploma programs (codes starting with D, e.g. DIT); (C) College otherwise."""
    m = re.match(r'\s*([A-Za-z]+)', year_section or '')
    if not m:
        return ''
    return 'T' if m.group(1).upper().startswith('D') else 'C'




def _title_lines(d):
    sem = _SEM_WORDS.get(d.get('sem_label') or '', (d.get('sem_label') or '').upper())
    line2 = f"{sem}, SY {d['ay_label']}" if d.get('ay_label') else sem
    lines = ['FACULTY ASSIGNMENT', line2]
    if d.get('source') == 'local':
        lines.append('LOCAL SCHEDULE')
    return lines




def _info_rows(d):
    """3 rows × (label, value, label, value) — the form's header block."""
    return [
        ('EMP NO', d.get('employeenumber') or '', 'COLLEGE', COLLEGE),
        ('EMP NAME', (d.get('fullname') or '').upper(), 'DEPT CODE', d.get('dept_code') or ''),
        ('EMP STATUS', d.get('employee_status') or d.get('employee_type') or '', 'DEPARTMENT', DEPARTMENT),
    ]




def _row_hours(r):
    """NO. OF HRS: the payload's 'hours' (computed from the full, uncollapsed TIME
    cell), else the TIME text itself."""
    h = r.get('hours')
    if h is None:
        h = range_hours(r.get('time_range'))
    try:
        return round(float(h), 2)
    except (TypeError, ValueError):
        return 0.0




def _load_row(r):
    hrs = _row_hours(r)
    return [r.get('subjectcode') or '', r.get('subjectname') or '', _num(r.get('units')),
            r.get('year_section') or '', subject_reference(r.get('year_section')),
            compact_time_range(r.get('time_range')), _num(hrs) if hrs else '',
            r.get('days') or '', r.get('room') or '', r.get('effectivity') or '']




def _sum_units(rows):
    total = 0.0
    for r in rows:
        try:
            total += float(r.get('units') or 0)
        except (TypeError, ValueError):
            pass
    return round(total, 2)




def _sum_hours(rows):
    return round(sum(_row_hours(r) for r in rows), 2)




TOTAL_HOURS_LABEL = 'Total HOURS'


def _sections(d):
    """(title, rows, total label, total units = sum of the UNITS column,
    total hours = sum of the NO. OF HRS column)."""
    secs = [('REGULAR LOAD', d.get('regular') or [], 'Total REGULAR LOAD'),
            ('PART-TIME', d.get('partTime') or [], 'Total PART-TIME')]
    # Classes past the Regular / Part-time caps are Teaching Substitution: listed in their
    # own section (only when there are any), so the form shows every assigned class.
    if d.get('ts'):
        secs.append(('TEACHING SUBSTITUTION (TS)', d['ts'], 'Total TEACHING SUBSTITUTION (TS)'))
    return [(title, rows, lbl, _sum_units(rows), _sum_hours(rows)) for title, rows, lbl in secs]




def _blank_rows(sections):
    """Blank ruled rows under each load table (aligned with _sections): each table is
    padded up to MIN_LOAD_ROWS for hand-filling, but the whole form keeps to about
    MAX_RULED_ROWS so it fits one page — the largest padding shrinks first, every table
    keeps at least one blank row, and a class row is never dropped."""
    used = [len(s[1]) for s in sections]
    blank = [max(0, MIN_LOAD_ROWS - n) for n in used]
    while sum(used) + sum(blank) > MAX_RULED_ROWS and any(b > 1 for b in blank):
        i = max(range(len(blank)), key=lambda k: blank[k])
        blank[i] -= 1
    return blank




def _ts_line(d):
    if d.get('ts'):
        return None             # already its own section (see _sections)
    ts = (d.get('totals') or {}).get('tsUnits')
    return ('Total TEACHING SUBSTITUTION (TS)', ts) if ts and float(ts) > 0 else None




def _per_day_rows(d):
    pd = d.get('per_day_hours') or {}
    reg, pt = pd.get('regular') or {}, pd.get('part_time') or {}
    fmt = lambda v: _num(v) if v else ''
    return [
        ['REGULAR']   + [fmt(reg.get(day)) for day in DAYS],
        ['PART-TIME'] + [fmt(pt.get(day)) for day in DAYS],
        ['TOTAL']     + [fmt((reg.get(day) or 0) + (pt.get(day) or 0)) for day in DAYS],
    ]




def _official_rows(d=None):
    """OFFICIAL TIME = the faculty's class time blocks per day (one per line);
    ADVISING TIME stays blank for hand-filling."""
    ot = (d or {}).get('official_time') or {}
    return [['OFFICIAL TIME'] + ['\n'.join(ot.get(day) or []) for day in DAYS],
            ['ADVISING TIME'] + [''] * 7]




# One faculty's payload, or several (the Academic Head's Subject/Faculty Assignment
# export: one form per faculty — a new page in PDF/Word, a new sheet in Excel).
def _payloads(d):
    return d if isinstance(d, (list, tuple)) else [d]


def _sheet_title(d, used):
    # Excel sheet names: max 31 chars, none of  [ ] : * ? / \
    base = re.sub(r'[\[\]:*?/\\]', '', (d.get('fullname') or d.get('employeenumber') or 'Faculty'))[:28].strip() or 'Faculty'
    title, n = base, 2
    while title.lower() in used:
        title = f"{base[:26]} {n}"; n += 1
    used.add(title.lower())
    return title


# Optional hooks set by the app for the Reports export (page orientation); unset = the
# form's own A4 portrait page, exactly as the faculty's own export.
PDF_DOC_FACTORY = None      # callable like SimpleDocTemplate(buf, pagesize=..., **kw)
DOCX_HOOK = None            # callable(docx Document) run just before saving
DOCX_ORIENTATION = None     # callable -> 'landscape' / 'portrait' / None: the page DOCX_HOOK will
                            # turn the form to, so Word's one-page fit (_docx_fit_scale) uses it


# ── Word: one page per form ──────────────────────────────────────────────────────
# Word can't shrink a form to its page the way the PDF does, so each form's height is
# estimated (Arial metrics, the column widths below) and, when it would run past the
# page, its type and spacing are scaled down just enough to fit. Light forms stay 1:1.
_PT_PER_CM = 28.3465
_CELL_PAD_PT = 10.8         # Word's default cell margins, left + right
_LINE = 1.17                # Arial line height / font size in Word (single spacing)
_A4_W_CM, _A4_H_CM = 21.0, 29.7
_DOCX_MARGIN_LR_CM, _DOCX_MARGIN_TB_CM = 1.2, 1.0
_DOCX_FILL = 0.95           # use at most this share of the page height (estimate safety)
_DOCX_MIN_SCALE = 0.55


def _wrap_lines(text, width_cm, sz, bold=False):
    """Lines a cell's text takes at `sz` pt in a column `width_cm` wide (estimate)."""
    import math
    inner = max(width_cm * _PT_PER_CM - _CELL_PAD_PT, 1.0)
    per_char = sz * (0.56 if bold else 0.52)
    return sum(max(1, math.ceil(len(part) * per_char / (inner * 0.9)))
               for part in str(text or '').split('\n'))


def _docx_form_height_pt(d, wf=1.0):
    """Estimated height (pt) of one Word form at full size; wf widens the columns
    (landscape)."""
    def row(cells, widths, sz, bold=False):
        return max(_wrap_lines(t, w * wf, sz, bold) for t, w in zip(cells, widths)) * sz * _LINE + 1
    h = 7 * _LINE                                       # the page-break line before a form
    h += 1.4 * _PT_PER_CM + 7 * _LINE                   # logo
    for i, _ in enumerate(_title_lines(d)):
        h += (14 if i == 0 else 10) * _LINE + 2
    h += 11 * _LINE + 2 + 7 * _LINE + 4                 # campus banner + spacer
    for vals in _info_rows(d):
        h += row(vals, [2.4, 6.9, 2.4, 6.9], 8)
    secs = _sections(d)
    for (title, rows, *_), n_blank in zip(secs, _blank_rows(secs)):
        h += 5 + 9 * _LINE + 2
        h += row(LOAD_HEADERS, LOAD_COL_CM, 6.5, True)
        h += sum(row(_load_row(r), LOAD_COL_CM, 7) for r in rows)
        h += n_blank * (7 * _LINE + 1)
        h += 2 + 8 * _LINE + 2
    if _ts_line(d):
        h += 2 + 8 * _LINE + 2
    grid_w = [3.0] + [2.2] * 7
    h += 5 + 9 * _LINE + 2 + (7 * _LINE + 1) * 4       # per-day grid: title, header, 3 rows
    h += 5 + 9 * _LINE + 2 + (7 * _LINE + 1)            # official grid: title, header
    h += sum(max(0.9 * _PT_PER_CM, row(r, grid_w, 7)) for r in _official_rows(d))
    h += 5 + _wrap_lines(LEGEND, sum(LOAD_COL_CM) * wf, 7, True) * 7 * _LINE + 2
    h += 12 + 9 * _LINE + 2 + 8 * _LINE + 2              # signature line + caption
    return h


def _docx_fit_scale(d):
    """Scale (<= 1) for a form's Word type and spacing so it fits one page."""
    landscape = bool(DOCX_ORIENTATION) and DOCX_ORIENTATION() == 'landscape'
    page_h = (_A4_W_CM if landscape else _A4_H_CM) - 2 * _DOCX_MARGIN_TB_CM
    wf = ((_A4_H_CM - 2 * _DOCX_MARGIN_LR_CM) / sum(LOAD_COL_CM)) if landscape else 1.0
    budget = page_h * _PT_PER_CM * _DOCX_FILL
    est = _docx_form_height_pt(d, wf)
    return 1.0 if est <= budget else max(_DOCX_MIN_SCALE, budget / est)




# ─────────────────────────────────────────────────────────────
#  CSV — same sections, text letterhead (a CSV can't hold the logo)
# ─────────────────────────────────────────────────────────────
def gen_csv(d, logo_path=None):
    out = io.StringIO()
    w = csv.writer(out)
    for _idx, d in enumerate(_payloads(d)):
        if _idx:                                    # next faculty's form
            w.writerow([]); w.writerow([]); w.writerow(['-' * 40]); w.writerow([])
        for line in _title_lines(d):
            w.writerow([line])
        w.writerow([CAMPUS])
        w.writerow([])
        for a, b, c, e in _info_rows(d):
            w.writerow([a, b, c, e])
        for title, rows, total_lbl, total, total_hrs in _sections(d):
            w.writerow([])
            w.writerow([title])
            w.writerow(LOAD_HEADERS)
            for r in rows:
                w.writerow(_load_row(r))
            w.writerow([total_lbl, _num(total), TOTAL_HOURS_LABEL, _num(total_hrs)])
        if _ts_line(d):
            w.writerow([_ts_line(d)[0], _num(_ts_line(d)[1])])
        w.writerow([])
        w.writerow(['TEACHING LOAD PER DAY (HOURS)'])
        w.writerow([''] + DAY_HEADERS)
        for row in _per_day_rows(d):
            w.writerow(row)
        w.writerow([])
        w.writerow(['OFFICIAL TIME / ADVISING TIME'])
        w.writerow([''] + DAY_HEADERS)
        for row in _official_rows(d):
            w.writerow([v.replace('\n', ' / ') for v in row])
        w.writerow([])
        w.writerow([LEGEND])
    return out.getvalue().encode('utf-8-sig')




# ─────────────────────────────────────────────────────────────
#  XLSX
# ─────────────────────────────────────────────────────────────
def gen_xlsx(d, logo_path=None):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter


    wb = Workbook()
    _titles = set()
    for _idx, d in enumerate(_payloads(d)):
        ws = wb.active if _idx == 0 else wb.create_sheet()
        ws.title = _sheet_title(d, _titles)
        ws.sheet_view.showGridLines = False
        ws.page_setup.orientation = 'portrait'
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 1                    # the whole form on one printed page
        ws.page_margins.left = ws.page_margins.right = 0.4
        ws.page_margins.top = ws.page_margins.bottom = 0.4
        ws.page_margins.header = ws.page_margins.footer = 0.2
        ws.print_options.horizontalCentered = True


        MAROON = PatternFill('solid', fgColor=MAROON_HEX)
        SHADE = PatternFill('solid', fgColor='F2F2F2')
        thin = Side(style='thin', color='000000')
        brd = Border(left=thin, right=thin, top=thin, bottom=thin)
        center = Alignment(horizontal='center', vertical='center', wrap_text=True)
        left = Alignment(horizontal='left', vertical='center', wrap_text=True)
        N = len(LOAD_HEADERS)
        for ci, wdt in enumerate(LOAD_XLSX_W, 1):
            ws.column_dimensions[get_column_letter(ci)].width = wdt


        def merged(r, c1, c2, value, font=None, fill=None, align=None, border=False):
            if c2 > c1:
                ws.merge_cells(start_row=r, start_column=c1, end_row=r, end_column=c2)
            cell = ws.cell(r, c1, value)
            if font: cell.font = font
            if fill: cell.fill = fill
            cell.alignment = align or center
            if border:
                for c in range(c1, c2 + 1):
                    ws.cell(r, c).border = brd
            return cell


        rn = 1
        try:
            from openpyxl.drawing.image import Image as _XLImage
            logo = _XLImage(logo_path)
            logo.height = 46; logo.width = 46
            ws.row_dimensions[rn].height = 36
            ws.add_image(logo, f'A{rn}')
        except Exception:
            pass
        rn += 1
        for i, text in enumerate(_title_lines(d)):
            merged(rn, 1, N, text, Font(bold=True, size=12 if i == 0 else 10))
            ws.row_dimensions[rn].height = 18; rn += 1
        merged(rn, 1, N, CAMPUS, Font(bold=True, size=12, color='FFFFFF'), MAROON)
        ws.row_dimensions[rn].height = 18; rn += 2


        # Header block: label A-B | value C-E | label F-G | value H-J
        for a, b, c, e in _info_rows(d):
            merged(rn, 1, 2, a, Font(bold=True, size=9), SHADE, left, True)
            merged(rn, 3, 5, b, Font(size=9), None, left, True)
            merged(rn, 6, 7, c, Font(bold=True, size=9), SHADE, left, True)
            merged(rn, 8, 10, e, Font(size=9), None, left, True)
            rn += 1
        rn += 1


        _secs = _sections(d)
        for (title, rows, total_lbl, total, total_hrs), n_blank in zip(_secs, _blank_rows(_secs)):
            ws.cell(rn, 1, title).font = Font(bold=True, size=10)
            rn += 1
            for ci, h in enumerate(LOAD_HEADERS, 1):
                c = ws.cell(rn, ci, h); c.font = Font(bold=True, size=8); c.border = brd; c.alignment = center
            ws.row_dimensions[rn].height = 24; rn += 1
            for i in range(len(rows) + n_blank):
                vals = _load_row(rows[i]) if i < len(rows) else [''] * N
                for ci, v in enumerate(vals):
                    if i < len(rows) and ci == 2:
                        v = _xl_num(rows[i].get('units'))
                    elif i < len(rows) and ci == HOURS_COL and v != '':
                        v = _xl_num(v)
                    c = ws.cell(rn, ci + 1, v)
                    c.font = Font(size=8); c.border = brd
                    c.alignment = center if ci in LOAD_CENTER else left
                rn += 1
            # Totals sit under their own columns: units under UNITS, hours under NO. OF HRS.
            ws.cell(rn, 1, total_lbl).font = Font(bold=True, size=9)
            c = ws.cell(rn, 3, _xl_num(total)); c.font = Font(bold=True, size=9); c.alignment = center
            c = ws.cell(rn, HOURS_COL, TOTAL_HOURS_LABEL); c.font = Font(bold=True, size=9)
            c.alignment = Alignment(horizontal='right', vertical='center')
            c = ws.cell(rn, HOURS_COL + 1, _xl_num(total_hrs)); c.font = Font(bold=True, size=9); c.alignment = center
            rn += 2
        ts = _ts_line(d)
        if ts:
            ws.cell(rn, 1, ts[0]).font = Font(bold=True, size=9)
            ws.cell(rn, 3, _xl_num(ts[1])).font = Font(bold=True, size=9)
            rn += 2


        # Day grids: label A-B | MON..SUN in C..I
        for grid_title, grid_rows, height in (('TEACHING LOAD PER DAY (HOURS)', _per_day_rows(d), 16),
                                              ('OFFICIAL TIME / ADVISING TIME', _official_rows(d), 30)):
            merged(rn, 1, 9, grid_title, Font(bold=True, size=10))
            rn += 1
            merged(rn, 1, 2, '', border=True)
            for i, h in enumerate(DAY_HEADERS):
                c = ws.cell(rn, 3 + i, h); c.font = Font(bold=True, size=8); c.border = brd; c.alignment = center
            rn += 1
            for row in grid_rows:
                merged(rn, 1, 2, row[0], Font(bold=True, size=8), None, left, True)
                for i, v in enumerate(row[1:]):
                    c = ws.cell(rn, 3 + i, _xl_num(v) if v != '' else '')
                    c.font = Font(bold=(row[0] == 'TOTAL'), size=8); c.border = brd; c.alignment = center
                lines = max([str(v).count('\n') + 1 for v in row[1:]] + [1])
                ws.row_dimensions[rn].height = max(height, 16 * lines)
                rn += 1
            rn += 1


        merged(rn, 1, N, LEGEND, Font(bold=True, size=8), None, left)
        rn += 3
        merged(rn, 7, 10, '______________________________', Font(size=9))
        merged(rn + 1, 7, 10, 'Signature over Printed Name', Font(size=8, italic=True))


    buf = io.BytesIO()
    export_style.xlsx_apply(wb, min_pt=FORM_MIN_PT)     # Arial (form's own sizes), logo centered
    wb.save(buf); buf.seek(0)
    return buf.read()




# ─────────────────────────────────────────────────────────────
#  DOCX
# ─────────────────────────────────────────────────────────────
def gen_docx(d, logo_path=None):
    from docx import Document
    from docx.shared import Pt, Cm, RGBColor
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn


    BLACK, WHITE = RGBColor(0, 0, 0), RGBColor(0xFF, 0xFF, 0xFF)
    forms = _payloads(d)
    scales = [_docx_fit_scale(f) for f in forms]          # one page per form (see _docx_fit_scale)
    k = 1.0                                               # the current form's scale (read by the helpers)
    doc = Document()
    # Keep the form's own (possibly scaled-down) sizes — not export_style's 12 pt minimum.
    setattr(doc, export_style.MIN_PT_ATTR, min([FORM_MIN_PT] + [FORM_MIN_PT * s for s in scales]))
    for s in doc.sections:
        s.page_width, s.page_height = Cm(_A4_W_CM), Cm(_A4_H_CM)   # A4, like the PDF / Excel (not Letter)
        s.left_margin = s.right_margin = Cm(_DOCX_MARGIN_LR_CM)
        s.top_margin = s.bottom_margin = Cm(_DOCX_MARGIN_TB_CM)
    doc.styles['Normal'].paragraph_format.space_after = Pt(0)
    # Word sizes a line by its paragraph mark too: at the default 11 pt every table row
    # (blank ones included) is taller than its 7 pt text, pushing the form onto a 2nd page.
    doc.styles['Normal'].font.size = Pt(round(7 * min(scales + [1.0]), 1))


    def _bg(cell, hex6):
        tcPr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement('w:shd')
        shd.set(qn('w:val'), 'clear'); shd.set(qn('w:color'), 'auto'); shd.set(qn('w:fill'), hex6)
        tcPr.append(shd)


    def _cell(cell, text, bold=False, sz=7, fill=None, align=WD_ALIGN_PARAGRAPH.CENTER, color=None):
        cell.text = ''
        p = cell.paragraphs[0]
        run = p.add_run(str(text) if text is not None else '')
        run.font.bold = bold; run.font.size = Pt(round(sz * k, 1)); run.font.color.rgb = color or BLACK
        p.alignment = align
        p.paragraph_format.space_after = Pt(0)
        if fill:
            _bg(cell, fill)
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER


    def _widths(tbl, cms):
        tbl.autofit = False
        for ci, w in enumerate(cms):
            tbl.columns[ci].width = Cm(w)
            for row in tbl.rows:
                row.cells[ci].width = Cm(w)


    def _para(text, bold=True, sz=9, align=WD_ALIGN_PARAGRAPH.LEFT, before=6, italic=False):
        p = doc.add_paragraph(); p.alignment = align
        p.paragraph_format.space_before = Pt(before * k); p.paragraph_format.space_after = Pt(2 * k)
        r = p.add_run(text); r.font.bold = bold; r.font.italic = italic; r.font.size = Pt(round(sz * k, 1))
        r.font.color.rgb = BLACK
        return p


    for _idx, d in enumerate(forms):
        k = scales[_idx]
        if _idx:
            doc.add_page_break()                    # next faculty's form
        try:
            p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.add_run().add_picture(logo_path, width=Cm(1.4 * k))
        except Exception:
            pass
        for i, text in enumerate(_title_lines(d)):
            _para(text, sz=14 if i == 0 else 10, align=WD_ALIGN_PARAGRAPH.CENTER, before=0)
        camp = doc.add_table(rows=1, cols=1)
        camp.alignment = WD_TABLE_ALIGNMENT.CENTER
        _cell(camp.rows[0].cells[0], CAMPUS, bold=True, sz=11, fill=MAROON_HEX, color=WHITE)
        _widths(camp, [sum(LOAD_COL_CM)])
        _para('', before=2)


        info = doc.add_table(rows=3, cols=4)
        info.style = 'Table Grid'; info.alignment = WD_TABLE_ALIGNMENT.CENTER
        for ri, vals in enumerate(_info_rows(d)):
            cells = info.rows[ri].cells
            for ci, v in enumerate(vals):
                _cell(cells[ci], v, bold=(ci % 2 == 0), sz=8, fill='F2F2F2' if ci % 2 == 0 else None,
                      align=WD_ALIGN_PARAGRAPH.LEFT)
        _widths(info, [2.4, 6.9, 2.4, 6.9])


        _secs = _sections(d)
        for (title, rows, total_lbl, total, total_hrs), n_blank in zip(_secs, _blank_rows(_secs)):
            _para(title, sz=9, before=5)
            n_rows = len(rows) + n_blank
            tbl = doc.add_table(rows=1 + n_rows, cols=len(LOAD_HEADERS))
            tbl.style = 'Table Grid'; tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
            _widths(tbl, LOAD_COL_CM)
            for ci, h in enumerate(LOAD_HEADERS):
                _cell(tbl.rows[0].cells[ci], h, bold=True, sz=6.5)
            for i in range(n_rows):
                vals = _load_row(rows[i]) if i < len(rows) else [''] * len(LOAD_HEADERS)
                cells = tbl.rows[i + 1].cells
                for ci, v in enumerate(vals):
                    _cell(cells[ci], v, sz=7,
                          align=WD_ALIGN_PARAGRAPH.CENTER if ci in LOAD_CENTER else WD_ALIGN_PARAGRAPH.LEFT)
            _para(f"{total_lbl}   {_num(total)}          {TOTAL_HOURS_LABEL}   {_num(total_hrs)}", sz=8, before=2)
        ts = _ts_line(d)
        if ts:
            _para(f"{ts[0]}   {_num(ts[1])}", sz=8, before=2)


        grid_w = [3.0] + [2.2] * 7
        for grid_title, grid_rows in (('TEACHING LOAD PER DAY (HOURS)', _per_day_rows(d)),
                                      ('OFFICIAL TIME / ADVISING TIME', _official_rows(d))):
            _para(grid_title, sz=9, align=WD_ALIGN_PARAGRAPH.CENTER, before=5)
            g = doc.add_table(rows=1 + len(grid_rows), cols=8)
            g.style = 'Table Grid'; g.alignment = WD_TABLE_ALIGNMENT.CENTER
            _widths(g, grid_w)
            _cell(g.rows[0].cells[0], '', sz=7)
            for i, h in enumerate(DAY_HEADERS):
                _cell(g.rows[0].cells[i + 1], h, bold=True, sz=7)
            for ri, row in enumerate(grid_rows):
                cells = g.rows[ri + 1].cells
                _cell(cells[0], row[0], bold=True, sz=7, align=WD_ALIGN_PARAGRAPH.LEFT)
                for i, v in enumerate(row[1:]):
                    _cell(cells[i + 1], v, bold=(row[0] == 'TOTAL'), sz=7)
                if grid_title.startswith('OFFICIAL'):
                    g.rows[ri + 1].height = Cm(0.9 * k)


        _para(LEGEND, sz=7, before=5)
        _para('______________________________', bold=False, sz=9, align=WD_ALIGN_PARAGRAPH.RIGHT, before=12)
        _para('Signature over Printed Name', bold=False, italic=True, sz=8, align=WD_ALIGN_PARAGRAPH.RIGHT, before=0)


    if DOCX_HOOK:
        DOCX_HOOK(doc)                              # e.g. the Reports export's page orientation
    buf = io.BytesIO()
    export_style.docx_apply(doc)         # Arial, >= 12 pt
    doc.save(buf); buf.seek(0)
    return buf.read()




# ─────────────────────────────────────────────────────────────
#  PDF
# ─────────────────────────────────────────────────────────────
def gen_pdf(d, logo_path=None):
    from reportlab.lib.pagesizes import A4
    from reportlab.lib import colors
    from reportlab.lib.units import cm
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import (SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer,
                                    KeepInFrame, PageBreak, Image as _RLImage)
    from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
    from xml.sax.saxutils import escape as _esc


    buf = io.BytesIO()
    doc = (PDF_DOC_FACTORY or SimpleDocTemplate)(
        buf, pagesize=A4, leftMargin=1.2*cm, rightMargin=1.2*cm, topMargin=0.9*cm, bottomMargin=0.9*cm,
        title='Faculty Assignment', author='PUP Lopez Scheduling System')
    BLACK, WHITE = colors.black, colors.white
    MAROON = colors.HexColor('#' + MAROON_HEX)
    SHADE = colors.HexColor('#F2F2F2')
    ss = getSampleStyleSheet()
    h1 = ParagraphStyle('H1', parent=ss['Heading1'], textColor=BLACK, fontSize=14, spaceAfter=1, alignment=TA_CENTER)
    hsub = ParagraphStyle('HSub', parent=ss['Normal'], textColor=BLACK, fontSize=10, spaceAfter=4,
                          alignment=TA_CENTER, fontName='Helvetica-Bold')
    campus = ParagraphStyle('Campus', parent=ss['Normal'], textColor=WHITE, fontSize=11,
                            alignment=TA_CENTER, fontName='Helvetica-Bold')
    sec = ParagraphStyle('Sec', parent=ss['Normal'], fontName='Helvetica-Bold', fontSize=9,
                         spaceBefore=6, spaceAfter=2, textColor=BLACK)
    sec_c = ParagraphStyle('SecC', parent=sec, alignment=TA_CENTER)
    cell_l = ParagraphStyle('CL', parent=ss['Normal'], fontName='Helvetica', fontSize=7, leading=8.4, textColor=BLACK)
    cell_c = ParagraphStyle('CC', parent=cell_l, alignment=TA_CENTER)
    hdr = ParagraphStyle('HD', parent=cell_c, fontName='Helvetica-Bold', fontSize=6.5, leading=7.6)
    bold_l = ParagraphStyle('BL', parent=cell_l, fontName='Helvetica-Bold', fontSize=7.5)
    bold_c = ParagraphStyle('BC', parent=cell_c, fontName='Helvetica-Bold')
    total_s = ParagraphStyle('TOT', parent=cell_l, fontName='Helvetica-Bold', fontSize=8, spaceBefore=2)
    legend_s = ParagraphStyle('LEG', parent=cell_l, fontName='Helvetica-Bold', fontSize=7, spaceBefore=8)
    sig_s = ParagraphStyle('SIG', parent=cell_l, fontSize=8, alignment=TA_RIGHT)


    def P(v, st):
        return Paragraph(_esc(str(v)).replace('\n', '<br/>') if v not in (None, '') else '&nbsp;', st)


    FULL = sum(LOAD_COL_CM) * cm
    grid = [('GRID', (0, 0), (-1, -1), 0.5, BLACK), ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('LEFTPADDING', (0, 0), (-1, -1), 2.5), ('RIGHTPADDING', (0, 0), (-1, -1), 2.5),
            ('TOPPADDING', (0, 0), (-1, -1), 2), ('BOTTOMPADDING', (0, 0), (-1, -1), 2)]
    story = []


    for _idx, d in enumerate(_payloads(d)):
        if _idx:
            story.append(PageBreak())               # next faculty's form
        form_start = len(story)
        try:
            logo = _RLImage(logo_path, width=1.35*cm, height=1.35*cm); logo.hAlign = 'CENTER'
            story.append(logo)
        except Exception:
            pass
        lines = _title_lines(d)
        story.append(Paragraph(_esc(lines[0]), h1))
        for extra in lines[1:]:
            story.append(Paragraph(_esc(extra), hsub))
        camp = Table([[Paragraph(CAMPUS, campus)]], colWidths=[FULL])
        camp.setStyle(TableStyle([('BACKGROUND', (0, 0), (-1, -1), MAROON), ('BOX', (0, 0), (-1, -1), 0.5, BLACK)]))
        story += [camp, Spacer(1, 0.25*cm)]


        info = Table([[P(a, bold_l), P(b, cell_l), P(c, bold_l), P(e, cell_l)] for a, b, c, e in _info_rows(d)],
                     colWidths=[2.4*cm, FULL/2 - 2.4*cm, 2.4*cm, FULL/2 - 2.4*cm])
        info.setStyle(TableStyle(grid + [('BACKGROUND', (0, 0), (0, -1), SHADE), ('BACKGROUND', (2, 0), (2, -1), SHADE)]))
        story.append(info)


        _secs = _sections(d)
        for (title, rows, total_lbl, total, total_hrs), n_blank in zip(_secs, _blank_rows(_secs)):
            data = [[P(h, hdr) for h in LOAD_HEADERS]]
            for i in range(len(rows) + n_blank):
                vals = _load_row(rows[i]) if i < len(rows) else [''] * len(LOAD_HEADERS)
                data.append([P(v, cell_c if ci in LOAD_CENTER else cell_l) for ci, v in enumerate(vals)])
            tbl = Table(data, colWidths=[w*cm for w in LOAD_COL_CM], repeatRows=1,
                        rowHeights=[None] + [0.5*cm if i >= len(rows) else None for i in range(len(data) - 1)])
            tbl.setStyle(TableStyle(grid))
            # No KeepTogether: the whole form is one KeepInFrame on one page (below), and
            # KeepTogether can't be drawn inside it.
            story.extend([Paragraph(title, sec), tbl,
                          Paragraph(f"{_esc(total_lbl)}&nbsp;&nbsp;&nbsp;{_esc(_num(total))}"
                                    f"{'&nbsp;' * 12}{_esc(TOTAL_HOURS_LABEL)}&nbsp;&nbsp;&nbsp;"
                                    f"{_esc(_num(total_hrs))}", total_s)])
        ts = _ts_line(d)
        if ts:
            story.append(Paragraph(f"{_esc(ts[0])}&nbsp;&nbsp;&nbsp;{_esc(_num(ts[1]))}", total_s))


        day_w = [3.0*cm] + [(FULL - 3.0*cm) / 7] * 7
        for grid_title, grid_rows, row_h in (('TEACHING LOAD PER DAY (HOURS)', _per_day_rows(d), None),
                                             ('OFFICIAL TIME / ADVISING TIME', _official_rows(d), 0.85*cm)):
            data = [[P('', cell_c)] + [P(h, hdr) for h in DAY_HEADERS]]
            for row in grid_rows:
                st = bold_c if row[0] == 'TOTAL' else cell_c
                data.append([P(row[0], bold_l)] + [P(v, st) for v in row[1:]])
            t = Table(data, colWidths=day_w, rowHeights=[None] + [row_h] * len(grid_rows))
            t.setStyle(TableStyle(grid))
            story.extend([Paragraph(grid_title, sec_c), t])


        story.append(Paragraph(_esc(LEGEND), legend_s))
        story.append(Spacer(1, 0.9*cm))
        story.append(Paragraph('______________________________', sig_s))
        story.append(Paragraph('<i>Signature over Printed Name</i>', sig_s))

        # The whole form on ONE page: a form too long for it (many subjects) is shrunk
        # to fit, never continued on a 2nd page. The frame is the page minus its padding.
        form = KeepInFrame(doc.width - 12, doc.height - 12, story[form_start:], mode='shrink')
        setattr(form, export_style.MIN_PT_ATTR, FORM_MIN_PT)   # keep the form's own sizes
        story[form_start:] = [form]


    export_style.rl_apply(story)         # Arial (the form keeps its own sizes)
    doc.build(story)
    buf.seek(0)
    return buf.read()

GENERATORS = {'xlsx': gen_xlsx, 'csv': gen_csv, 'pdf': gen_pdf, 'docx': gen_docx}
