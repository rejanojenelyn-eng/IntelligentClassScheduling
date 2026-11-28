"""
NSTP / ROTC sections one faculty teaches at the SAME day and time are credited
1 hour each (faculty_load.NSTP_SHARED_HOURS) instead of the meeting's 3 hours —
the Teaching Assignment's NO. OF HRS and the faculty's load (Regular / Part-time /
TS). UNITS stay the subject's own (3). An NSTP class alone in its time slot keeps
its full hours. No real database is touched.
"""
from datetime import time

import faculty_load as fl
from scheduler import CSPValidator

NSTP_ONLY = {'hc_merge_enabled': 1, 'hc_merge_scope': 'nstp_only'}


def _row(section, code='NSTP 001', day='Sunday', start='10:30', end='13:30', emp='F1', sid=None):
    h0, m0 = map(int, start.split(':')); h1, m1 = map(int, end.split(':'))
    return {'employeenumber': emp, 'subjectcode': code, 'subjectname': 'NSTP', 'units': 3,
            'hrs': ((h1 * 60 + m1) - (h0 * 60 + m0)) / 60.0,
            'year_section': section, 'sectionid': sid or section, 'days': day,
            'time_code': f'{h0:02d}{h1:02d}', 'time_range': f'{start} - {end}',
            'start': start, 'end': end, 'room': 'LQ-QUAD'}


def _faculty(reg=18, pt=12, ts=10):
    return {'typename': 'Permanent', 'designationid': None,
            'regularload': reg, 'parttimeload': pt, 'teachingsubstitution': ts}


def test_nstp_alone_keeps_its_three_hours():
    [g] = fl.group_assignments([_row('BSA-1')], config=NSTP_ONLY)
    assert (g['units'], g['hrs']) == (3, 3.0) and not g.get('nstp_shared')


def test_same_schedule_sections_are_one_hour_each_units_unchanged():
    rows = [_row(s) for s in ('BSA-1', 'DCPET-1', 'DIT-1')]
    grouped = fl.group_assignments(rows, config=NSTP_ONLY)
    assert [(g['year_section'], g['units'], g['hrs']) for g in grouped] == [
        ('BSA-1', 3, 1.0), ('DCPET-1', 3, 1.0), ('DIT-1', 3, 1.0)]
    assert all(g['nstp_shared'] for g in grouped)


def test_it_counts_in_the_load_buckets():
    rows = [_row(s) for s in ('BSA-1', 'DCPET-1', 'DIT-1')] + \
           [_row(s, start='14:00', end='17:00') for s in ('BSAM-1', 'DEET-1')]
    b = fl.compute_load_buckets(rows, _faculty(), config=NSTP_ONLY)
    assert b['used'] == 5.0                                   # 5 sections x 1 hour, not 15
    assert sum(g['units'] for g in b['groupedReg'] + b['groupedPt'] + b['tsSessions']) == 15


def test_cwts_rotc_variants_at_the_same_time_are_one_class():
    rows = [_row('BSA-1', code='NSTP 001'), _row('BSCE-1', code='NSTP 1013')]
    assert [g['hrs'] for g in fl.group_assignments(rows, config=NSTP_ONLY)] == [1.0, 1.0]


def test_different_times_or_faculty_are_not_shared():
    other_time = [_row('BSA-1'), _row('DIT-1', start='14:00', end='17:00')]
    assert [g['hrs'] for g in fl.group_assignments(other_time, config=NSTP_ONLY)] == [3.0, 3.0]
    other_faculty = [_row('BSA-1', emp='F1'), _row('DIT-1', emp='F2')]
    assert fl.nstp_shared_credit(other_faculty, NSTP_ONLY) == {}


def test_a_disallowed_section_pair_is_not_shared():
    cfg = dict(NSTP_ONLY, hc_merge_section_pairs='[["X-1","Y-1"]]')
    rows = [_row('BSA-1'), _row('DIT-1')]
    assert [g['hrs'] for g in fl.group_assignments(rows, config=cfg)] == [3.0, 3.0]


def test_hc9_credits_a_section_joining_an_existing_lone_class():
    gene = {'subject_code': 'NSTP 001', 'faculty_id': 'F1', 'day': 'Sunday', 'days_list': ['Sunday'],
            'start_time': time(10, 30), 'end_time': time(13, 30), 'duration_hrs': 3.0,
            'course': 'BSA', 'section_name': '1'}
    slice_b = {'faculty_id': 'F1', 'subject_code': 'NSTP 001', 'day': 'Sunday',
               'start_time': time(10, 30), 'end_time': time(13, 30),
               'programcode': 'DIT', 'section_name': '1'}
    fac = {'F1': {'employeestatus': 'Permanent', 'designationid': None,
                  'employeetype': {'regularload': 0, 'parttimeload': 2, 'teachingsubstitution': 0,
                                   'regular_start': time(7, 30), 'regular_end': time(16, 30)}}}
    existing = {'F1': {'regular': 0, 'pt': 3, 'total': 3, 'slices': [slice_b]}}
    viols = [v for v in CSPValidator(config=NSTP_ONLY)._check_load_limits([gene], fac, existing)
             if v['rule'] == 'HC9']
    assert viols == []                     # 3 - 3 + 2 x 1 hour = 2 <= 2
