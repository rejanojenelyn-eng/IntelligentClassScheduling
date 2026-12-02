"""
Post-RCA generator corrections (approved 2026-12-02, decisions D1-D6). No database rows
are read or written by these tests.

  1  Final cross-section scan follows the shared-room policy (shared_rooms.blocking);
     a real conflict is repaired before anything is stripped.
  2  Final repairs are re-validated; a move is kept only when it adds no hard violation.
  3  Cross-section repair: room-only conflicts may move to another time; hours and the
     HC7 day pair are kept (no 1.5 h NSTP, no unpaired Lecture/Lab).
  4  CBR never retains an instructor without workload capacity (partial proposals too);
     a partial proposal is checked against other sections' bookings before it is locked.
  5  HC9/HC2 overload is repaired by moving classes to a qualified instructor with room.
  6  The builder releases a CBR instructor with no capacity (never a user lock).
  7  Stripped components are refilled with the same full checks.
  8  Load checks use the shared Teaching Substitution pool (load_capacity_ok); a faculty
     mutation to an instructor with no capacity is undone.
"""
import random
from datetime import time
from types import SimpleNamespace

import scheduler
import shared_rooms
from scheduler import CSPValidator, IntelligentScheduler, load_capacity_ok

CFG = {'hc_time_blocks_enabled': 0, 'hc_day_pairing_enabled': 1, 'hc_weekend_enabled': 1,
       'hc_weekend_subject': 'all_allowed', 'hc_lab_session_enabled': 1,
       'hc_faculty_spec_enabled': 1, 'hc_faculty_load_enabled': 1}


def _sched(**over):
    cfg = dict(CFG, **over)
    scheduler.refresh_time_blocks(cfg)
    s = IntelligentScheduler()
    s._hc_cfg = cfg
    s.csp = CSPValidator(config=dict(cfg))
    s._builder_pairs = [list(p) for p in scheduler.DAY_PAIRS.values()]
    s._nstp_force_sunday = bool(cfg['hc_weekend_enabled']) and cfg['hc_weekend_subject'] != 'all_allowed'
    s._weekend_day_scope = scheduler._parse_weekend_days(cfg.get('hc_weekend_day'))
    s._enforce_lab_rooms = bool(cfg['hc_lab_session_enabled'])
    s._spec_enabled = bool(cfg['hc_faculty_spec_enabled'])
    s._reserved_section_slots = {}
    s._run_ctx = None
    return s


def _fac(emp, spec='Information Technology', reg=24, pt=12, ts=6, status='Permanent'):
    return {'employeenumber': emp, 'fullname': emp, 'specializationname': spec,
            'employeestatus': status, 'designationid': None, 'nightteachingservice': None,
            'employeetype': {'regular_start': time(7, 30), 'regular_end': time(16, 30),
                             'regularload': reg, 'parttimeload': pt, 'teachingsubstitution': ts}}


def _gene(code='COMP 001', ct='Lecture', fid='F1', rid=1, days=('Monday',), s=(7, 30), e=(9, 30),
          lec=2, lab=0, room_type='Lecture'):
    st, et = time(*s), time(*e)
    hrs = (et.hour * 60 + et.minute - st.hour * 60 - st.minute) / 60 * len(days)
    return {'subject_code': code, 'class_type': ct, 'course': 'BSIT', 'faculty_id': fid, 'instructor': fid,
            'room_id': rid, 'room': f'R{rid}', 'room_type': room_type, 'days_list': list(days), 'day': days[0],
            'start_time': st, 'end_time': et, 'duration_hrs': hrs, 'lec_hours': lec, 'lab_hours': lab}


def _load(reg, pt):
    return {'regular': reg, 'pt': pt, 'total': reg + pt, 'slices': []}


def _overlaps(g, slots):
    return any(g['start_time'] < pe and g['end_time'] > ps for ps, pe in slots)


# ── 8  load_capacity_ok = the HC9 shared-pool rule ──────────────────────────────

def test_capacity_rejects_instructor_already_over_the_shared_ts_pool():
    f = _fac('F1', reg=15, pt=12, ts=13)
    assert not load_capacity_ok(f, _load(30, 0), 1)          # Regular over by 15 > TS 13
    assert load_capacity_ok(f, _load(20, 5), 3)              # over 5, PT headroom 7: fits
    assert not load_capacity_ok(f, _load(15, 12), 14)        # full buckets, 14 > TS 13
    assert load_capacity_ok(f, _load(15, 12), 13)


def test_capacity_part_time_daytime_counts_against_ts():
    f = _fac('P1', reg=None, pt=15, ts=25, status='Part-Time')
    assert load_capacity_ok(f, _load(20, 10), 5)             # PT 15 <= 15, daytime 20 <= 25
    assert not load_capacity_ok(f, _load(20, 15), 6)         # 20 + 6 over PT = 26 > 25


# ── 1  final scan: shared rooms ─────────────────────────────────────────────────

GYM = {'roomid': 46, 'roomname': 'PUP GYM', 'roomtype': 'Gym'}


def _scan(prs, gene, rooms=(GYM,)):
    s = _sched()
    fmap = {'F1': _fac('F1', spec='')}
    ctx = s._repair_ctx(faculty_map=fmap, rooms=list(rooms), published_room_slots=prs,
                        published_faculty_slots={}, locked_parts={}, faculty_list=list(fmap.values()))
    reports = []
    s._cross_section_scan([gene], ctx, reports)
    return gene, reports


def test_final_scan_keeps_a_legal_shared_room_placement():
    prs = {(46, 'Monday'): shared_rooms.generator_slots([(time(9, 0), time(12, 0))] * 3, 10)}
    g, _ = _scan(prs, _gene('PATHFIT 1', rid=46, s=(9, 0), e=(11, 0), room_type='Gym'))
    assert g['room_id'] == 46 and g['start_time'] == time(9, 0) and not g.get('incomplete')


def test_final_scan_repairs_a_full_shared_room_instead_of_stripping_it():
    busy = [(time(9, 0), time(12, 0))]
    prs = {(46, 'Monday'): shared_rooms.generator_slots(busy * 3, 3)}          # full: 3 of 3
    g, _ = _scan(prs, _gene('PATHFIT 1', rid=46, s=(9, 0), e=(11, 0), room_type='Gym'))
    assert not g.get('incomplete') and g['room_id'] == 46
    assert not (g['days_list'] == ['Monday'] and _overlaps(g, busy))


# ── 3 / 2  cross repair keeps HC7 pair and hours; validated ─────────────────────

def test_room_only_conflict_moves_time_and_keeps_the_lecture_lab_day_pair():
    random.seed(1)
    s = _sched()
    fmap = {'F1': _fac('F1')}
    lab_rooms = [{'roomid': 5, 'roomname': 'LAB1', 'roomtype': 'Laboratory'},
                 {'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture'}]
    lec = _gene(rid=1, days=('Monday',), s=(7, 30), e=(9, 30), lec=2, lab=0)
    lab = _gene(ct='Lab', rid=5, days=('Thursday',), s=(7, 30), e=(10, 30), lec=0, lab=3,
                room_type='Laboratory')
    busy = [(time(7, 30), time(12, 0))]
    prs = {(5, 'Thursday'): busy}
    out = s._repair_cross_conflicts([lec, lab], lab_rooms, prs, {}, faculty_map=fmap, locked_parts={})
    lab = out[1]
    assert lab['room_id'] == 5                       # the only Laboratory room
    days = set(out[0]['days_list']) | set(lab['days_list'])
    assert len(days) != 2 or sorted(days) == ['Monday', 'Thursday']   # HC7: never an unpaired 2-day split
    assert not (lab['days_list'] == ['Thursday'] and _overlaps(lab, busy))
    assert abs(lab['duration_hrs'] - 3) < 0.01       # hours kept
    assert not [v for v in s.csp.validate(out, fmap) if v.get('severity') != 'warning']


def test_nstp_repair_never_shrinks_the_three_hour_session():
    random.seed(2)
    s = _sched(hc_weekend_subject='nstp_only', hc_weekend_day='["Sunday"]')
    fmap = {'F1': _fac('F1', spec='')}
    g = _gene('NSTP 001', days=('Sunday',), s=(7, 30), e=(10, 30), lec=3)
    pfs = {('F1', 'Sunday'): [(time(7, 30), time(10, 30))]}
    out = s._repair_cross_conflicts([g], [{'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture'}],
                                    {}, pfs, faculty_map=fmap, locked_parts={})
    g = out[0]
    assert g['days_list'] == ['Sunday']
    assert abs(g['duration_hrs'] - 3) < 0.01 and not _overlaps(g, pfs[('F1', 'Sunday')])


def test_user_locked_time_is_never_moved_by_repair():
    s = _sched()
    fmap = {'F1': _fac('F1')}
    g = _gene()
    lp = {('COMP 001', 'Lecture', 'BSIT'): {'lock': {'schedule': True, 'room': False, 'faculty': False},
                                            'start_time': g['start_time'], 'end_time': g['end_time'],
                                            'days_list': ['Monday']}}
    pfs = {('F1', 'Monday'): [(time(7, 30), time(9, 30))]}
    out = s._repair_cross_conflicts([g], [{'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture'}],
                                    {}, pfs, faculty_map=fmap, locked_parts=lp)
    assert out[0]['start_time'] == time(7, 30) and out[0]['days_list'] == ['Monday']


# ── 4  CBR retention checks load and bookings for partial proposals ─────────────

def _assignment(**over):
    a = dict(subject_code='COMP 001', similarity=0.9, source_case='BSIT-1A-AY2526', sectionid=1,
             faculty_status='resolved', faculty_id='F1', faculty_resolution_method='exact',
             raw_instructor='F1', room_status='blank', room_id=None, room=None, room_type='',
             raw_room='', daytime_status='blank', day_status='blank', time_status='blank',
             start_time=None, end_time=None, days_list=[], raw_days='', raw_time='')
    a.update(over)
    return SimpleNamespace(**a)


SUBJ = {'COMP 001': {'subjectcode': 'COMP 001', 'subjectname': 'Intro', 'lecturehours': 3,
                     'laboratoryhours': 0, 'creditunits': 3, 'offeringcode': 'BSIT'}}


def test_cbr_does_not_retain_an_instructor_without_capacity():
    s = _sched()
    fmap = {'F1': _fac('F1', reg=15, pt=12, ts=0)}
    lp, _ = s.build_cbr_protection_map([_assignment()], SUBJ, fmap, existing_load={'F1': _load(15, 12)},
                                       published_room_slots={}, published_faculty_slots={})
    assert not any((e.get('lock') or {}).get('faculty') for e in lp.values())


def test_cbr_retains_an_instructor_with_capacity():
    s = _sched()
    fmap = {'F1': _fac('F1')}
    lp, _ = s.build_cbr_protection_map([_assignment()], SUBJ, fmap, existing_load={},
                                       published_room_slots={}, published_faculty_slots={})
    assert lp[('COMP 001', 'Lecture', 'BSIT')]['lock']['faculty'] is True


def test_cbr_partial_room_time_proposal_on_an_occupied_room_is_not_locked():
    s = _sched()
    fmap = {}
    a = _assignment(faculty_status='blank', faculty_id=None, room_status='exact', room_id=5,
                    room='LQ104', room_type='Lecture', daytime_status='resolved', day_status='resolved',
                    time_status='resolved', start_time=time(13, 30), end_time=time(16, 30),
                    days_list=['Monday'])
    prs = {(5, 'Monday'): [(time(14, 0), time(16, 30))]}
    lp, _ = s.build_cbr_protection_map([a], SUBJ, fmap, existing_load={},
                                       published_room_slots=prs, published_faculty_slots={})
    e = lp.get(('COMP 001', 'Lecture', 'BSIT'))
    assert not e or not (e['lock'].get('room') or e['lock'].get('schedule'))


# ── 6  builder releases a CBR instructor with no capacity ───────────────────────

def test_builder_releases_cbr_instructor_without_capacity_but_never_a_user_lock():
    fmap = {'OVER': _fac('OVER', reg=15, pt=12, ts=0), 'FREE': _fac('FREE')}
    subj = [SUBJ['COMP 001']]
    rooms = [{'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture'}]
    key = ('COMP 001', 'Lecture', 'BSIT')
    el = {'OVER': _load(15, 12)}
    for src, expect in (({'source_case': 'X'}, 'FREE'), ({}, 'OVER')):
        random.seed(3)
        s = _sched()
        lp = {key: dict({'lock': {'faculty': True, 'room': False, 'schedule': False},
                         'faculty_id': 'OVER', 'instructor': 'OVER'}, **src)}
        ind = s._build_individual(subj, list(fmap.values()), fmap, rooms, existing_load=el,
                                  locked_parts=lp, subject_taught_pool={'COMP 001': {'OVER', 'FREE'}})
        assert ind[0]['faculty_id'] == expect
        assert lp[key]['lock']['faculty'] is (expect == 'OVER')


# ── 5  HC9 repair by reassignment ───────────────────────────────────────────────

def _load_ctx(s, fmap, lp=None):
    return s._repair_ctx(faculty_map=fmap, rooms=[{'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture'}],
                         published_room_slots={}, published_faculty_slots={}, locked_parts=lp or {},
                         faculty_list=list(fmap.values()), existing_load={'OVER': _load(15, 12)},
                         taught_pool={'COMP 001': {'OVER'}})


def test_overloaded_instructor_class_moves_to_a_qualified_instructor_with_capacity():
    random.seed(4)
    s = _sched()
    fmap = {'OVER': _fac('OVER', reg=15, pt=12, ts=0), 'FREE': _fac('FREE')}
    ind = [_gene(fid='OVER')]
    ctx = _load_ctx(s, fmap)
    assert [v['rule'] for v in s._hard_now(ind, ctx)] == ['HC9']
    assert s._resolve_load_violations(ind, ctx) == 1
    assert ind[0]['faculty_id'] == 'FREE' and not s._hard_now(ind, ctx)


def test_user_locked_instructor_is_never_reassigned():
    s = _sched()
    fmap = {'OVER': _fac('OVER', reg=15, pt=12, ts=0), 'FREE': _fac('FREE')}
    ind = [_gene(fid='OVER')]
    lp = {('COMP 001', 'Lecture', 'BSIT'): {'lock': {'faculty': True}, 'faculty_id': 'OVER'}}
    ctx = _load_ctx(s, fmap, lp)
    assert s._resolve_load_violations(ind, ctx) == 0 and ind[0]['faculty_id'] == 'OVER'


def test_hc9_releases_the_retained_cbr_instructor():
    s = _sched()
    lp = {('COMP 001', 'Lecture', 'BSIT'): {'lock': {'faculty': True}, 'faculty_id': 'OVER',
                                            'source_case': 'X', 'subject_code': 'COMP 001',
                                            'class_type': 'Lecture'}}
    v = [{'rule': 'HC9', 'subject': 'multiple', 'faculty_id': 'OVER', 'detail': 'over'}]
    assert s._release_cbr_conflicts(v, lp, []) is True
    assert lp[('COMP 001', 'Lecture', 'BSIT')]['lock']['faculty'] is False


# ── 7  refill of stripped components ────────────────────────────────────────────

def test_stripped_room_is_refilled_without_a_new_violation():
    s = _sched()
    fmap = {'F1': _fac('F1')}
    g = _gene()
    s._strip_component(g, 'room', 'test')
    ctx = s._repair_ctx(faculty_map=fmap, rooms=[{'roomid': 2, 'roomname': 'R2', 'roomtype': 'Lecture'}],
                        published_room_slots={}, published_faculty_slots={}, locked_parts={},
                        faculty_list=list(fmap.values()))
    assert s._refill_incomplete([g], ctx) == 1
    assert g['room_id'] == 2 and not s._hard_now([g], ctx)


# ── 8  mutation keeps the HC9 shared pool ───────────────────────────────────────

def test_faculty_mutation_to_an_instructor_without_capacity_is_undone():
    s = _sched()
    fmap = {'OK': _fac('OK'), 'OVER': _fac('OVER', reg=15, pt=12, ts=0)}
    s._gen_existing_load = {'OVER': _load(15, 12)}
    key = ('COMP 001', 'Lecture', 'BSIT')
    lp = {key: {'lock': {'room': True, 'schedule': True}, 'room_id': 1,
                'start_time': time(7, 30), 'end_time': time(9, 30), 'days_list': ['Monday']}}
    for seed in range(10):
        random.seed(seed)
        child = s._mutate([_gene(fid='OK')], SUBJ, list(fmap.values()), fmap,
                          [{'roomid': 1, 'roomname': 'R1', 'roomtype': 'Lecture'}],
                          locked_parts=lp, subject_taught_pool={'COMP 001': {'OVER'}})
        assert child[0]['faculty_id'] == 'OK'
