"""
Constraint corrections approved 2026-12-02 (no database required):
  HC9  Teaching Substitution is ONE pool shared by Regular and PT overflow, and both
       buckets always include other-section hours.
  HC2  A designee's Regular-only overflow is reported as HC2 — once, never also as HC9.
  HC8  During generation the validator counts night days taught in other sections.
  SC1  Only an avoidable late class (Regular capacity still unused) is penalized
       (covered in test_characterization_soft_constraints / test_final_soft_constraints).
  Inactive rooms/faculty are not generation candidates.
"""
from datetime import time

import scheduler
from scheduler import CSPValidator, IntelligentScheduler

NO_GRID = {'hc_time_blocks_enabled': 0}


def _gene(**over):
    g = {'subject_code': 'IT101', 'class_type': 'Lecture', 'course': 'BSIT', 'faculty_id': 'F1',
         'room_id': 1, 'room_type': 'Lecture', 'day': 'Monday', 'days_list': ['Monday'],
         'start_time': time(9, 0), 'end_time': time(10, 30), 'duration_hrs': 1.5}
    g.update(over)
    return g


def _perm(reg=15, pt=12, ts=13):
    return {'employeestatus': 'Permanent', 'designationid': None, 'fullname': 'F One',
            'employeetype': {'regularload': reg, 'parttimeload': pt, 'teachingsubstitution': ts}}


def _load(regular, pt):
    return {'regular': regular, 'pt': pt, 'total': regular + pt, 'slices': []}


def _rules(v):
    return [x['rule'] for x in v]


# ── HC9 shared pool ───────────────────────────────────────────────────────────

def test_hc9_ts_is_shared_between_regular_and_pt_overflow():
    # Elsewhere: Regular 20 (over by 5) and PT 17 (over by 5) -> 10 of 13 TS used.
    fac = {'F1': _perm()}
    ok = _gene(start_time=time(9, 0), end_time=time(10, 30), duration_hrs=1.5)
    # Regular 21.5 (over 6.5) + PT over 5 = 11.5 <= 13 TS
    assert 'HC9' not in _rules(CSPValidator(config=NO_GRID).validate([ok], fac, existing_load={'F1': _load(20, 17)}))
    big = _gene(start_time=time(9, 0), end_time=time(12, 0), duration_hrs=6.0,
                days_list=['Monday', 'Thursday'])
    # Regular 26 (over 11) + PT over 5 = 16 > 13 TS
    v = CSPValidator(config=NO_GRID).validate([big], fac, existing_load={'F1': _load(20, 17)})
    assert _rules(v).count('HC9') == 1


def test_hc9_checks_a_bucket_this_schedule_adds_no_hours_to():
    # PT elsewhere is already 26 h (14 over a 12 h cap > 13 h TS); this schedule adds
    # only Regular hours. The old per-bucket check skipped PT entirely.
    fac = {'F1': _perm()}
    v = CSPValidator(config=NO_GRID).validate([_gene()], fac, existing_load={'F1': _load(0, 26)})
    assert _rules(v) == ['HC9']


def test_hc9_old_double_use_of_ts_is_now_a_violation():
    # Regular over by 8 and PT over by 8: each fits 13 h TS alone, together 16 > 13.
    fac = {'F1': _perm()}
    v = CSPValidator(config=NO_GRID).validate([_gene()], fac, existing_load={'F1': _load(21.5, 20)})
    assert _rules(v) == ['HC9']
    assert 'only 13.0h TS available' in v[0]['detail']


def test_hc9_part_time_daytime_and_pt_overflow_share_ts():
    fac = {'F1': {'employeestatus': 'Part-Time', 'designationid': None, 'fullname': 'P T',
                  'employeetype': {'regularload': None, 'parttimeload': 15, 'teachingsubstitution': 25}}}
    # 20 h daytime (TS) elsewhere + 1.5 h daytime here = 21.5; PT 20 over 15 by 5 -> 26.5 > 25.
    v = CSPValidator(config=NO_GRID).validate([_gene()], fac, existing_load={'F1': _load(20, 20)})
    assert _rules(v) == ['HC9']


# ── HC2 vs HC9: one violation per faculty ────────────────────────────────────

def _designee(reg, pt, ts):
    return {'employeestatus': 'Permanent', 'designationid': 7, 'fullname': 'D One', 'nightteachingservice': 2,
            'employeetype': {'regularload': reg, 'parttimeload': pt, 'teachingsubstitution': ts}}


def test_designee_regular_only_overflow_is_hc2_not_hc9():
    fac = {'F1': _designee(reg=6, pt=12, ts=2)}
    v = CSPValidator(config=NO_GRID).validate([_gene()], fac, existing_load={'F1': _load(7, 0)})
    assert _rules(v) == ['HC2']                       # 8.5 Regular - 6 = 2.5 > TS 2


def test_designee_combined_overflow_is_hc9_once():
    fac = {'F1': _designee(reg=6, pt=12, ts=2)}
    # Regular over by 1.5 (fits TS 2 alone) + PT over by 1 -> 2.5 > 2: HC9, not HC2.
    v = CSPValidator(config=NO_GRID).validate([_gene()], fac, existing_load={'F1': _load(6, 13)})
    assert _rules(v) == ['HC9']


def test_designee_within_shared_pool_has_no_load_violation():
    fac = {'F1': _designee(reg=6, pt=12, ts=2)}
    v = CSPValidator(config=NO_GRID).validate([_gene()], fac, existing_load={'F1': _load(5, 12)})
    assert not {'HC2', 'HC9'} & set(_rules(v))


# ── HC8 whole term during generation ─────────────────────────────────────────

def test_hc8_counts_night_days_taught_in_other_sections():
    fac = {'F1': _designee(reg=9, pt=12, ts=19)}
    fac['F1']['nightteachingservice'] = 1
    night = _gene(start_time=time(18, 0), end_time=time(21, 0), duration_hrs=3.0)
    csp = CSPValidator(config=NO_GRID)
    assert 'HC8' not in _rules(csp.validate([night], fac))            # 1 night here only
    csp.existing_night_days = {'F1': {'Tuesday'}}                     # + Tuesday elsewhere
    v = [x for x in csp.validate([night], fac) if x['rule'] == 'HC8']
    assert len(v) == 1 and v[0]['total_nights'] == 2
    csp.existing_night_days = {'F1': {'Monday'}}                      # same night: still 1
    assert 'HC8' not in _rules(csp.validate([night], fac))


def test_hc8_other_section_nights_alone_do_not_flag_a_schedule_without_night_classes():
    fac = {'F1': _designee(reg=9, pt=12, ts=19)}
    fac['F1']['nightteachingservice'] = 0
    csp = CSPValidator(config=NO_GRID)
    csp.existing_night_days = {'F1': {'Tuesday', 'Wednesday'}}
    assert 'HC8' not in _rules(csp.validate([_gene()], fac))          # daytime class only


# ── Inactive rooms / faculty are never candidates ────────────────────────────

def test_fetch_data_offers_only_active_faculty_and_rooms(monkeypatch):
    calls = []

    def fake_query(sql, args=None, one=False):
        calls.append(sql)
        if 'FROM curriculumsubject' in sql:
            return [{'subjectcode': 'IT101', 'subjectname': 'x', 'lecturehours': 3, 'laboratoryhours': 0,
                     'creditunits': 3, 'tuitionhours': 3, 'offeringcode': 'BSIT'}]
        if 'FROM faculty' in sql:
            base = {'fullname': 'X', 'employeestatus': 'Permanent', 'typename': 'Regular', 'designationid': None,
                    'regularload': 15, 'parttimeload': 12, 'teachingsubstitution': 13, 'regular_start': None,
                    'regular_end': None, 'parttime_start': None, 'parttime_end': None, 'restrict_pt_hours': True,
                    'nightteachingservice': None, 'designation_regular_load': 0, 'specializationname': ''}
            return [dict(base, employeenumber='A1', isactive=True), dict(base, employeenumber='I1', isactive=False)]
        if 'FROM room' in sql:
            return [{'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture', 'roomcapacity': 40, 'buildingid': 1}]
        return []

    monkeypatch.setattr(scheduler, 'query_db', fake_query)
    s = IntelligentScheduler.__new__(IntelligentScheduler)
    subjects, faculty_list, faculty_map, rooms = s.fetch_data('BSIT', 1, 'A', '2025-2026')
    assert [f['employeenumber'] for f in faculty_list] == ['A1']      # inactive is not a candidate
    assert set(faculty_map) == {'A1', 'I1'}                           # but still known to validation
    room_sql = [c for c in calls if 'FROM room' in c][0]
    assert 'isactive' in room_sql
