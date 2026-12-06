"""2026-12-05: when rooms and instructors run out, the builder checks every allowed room
and every qualified instructor with load left, and leaves a component TBA rather than
breaking a hard constraint.

* A lecture whose Lecture rooms are all taken uses a free Laboratory room (no HC keeps
  a lecture out of a lab).
* A lab whose Laboratory rooms are all taken is never put in a Lecture room (HC13) and
  never double-booked (HC11): its room is TBA.
* With nobody qualified (taught it / specialization fits) and with load capacity left,
  the instructor is TBA: no HC9 overload and no mismatched specialization.
"""
import random
from datetime import time

from scheduler import CSPValidator, IntelligentScheduler, room_pools_for_part

NO_GRID = {'hc_time_blocks_enabled': 0, 'hc_day_pairing_enabled': 0}
DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
LEC = [{'roomid': i, 'roomname': f'L{i}', 'roomtype': 'Lecture'} for i in (1, 2)]
LAB = [{'roomid': i, 'roomname': f'LAB{i}', 'roomtype': 'Laboratory'} for i in (11, 12)]


def _fac(emp, spec, load=40):
    return {'employeenumber': emp, 'fullname': emp, 'specializationname': spec,
            'employeestatus': 'Permanent', 'designationid': None, 'nightteachingservice': None,
            'employeetype': {'regular_start': time(7, 30), 'regular_end': time(16, 30),
                             'regularload': load, 'parttimeload': 0, 'teachingsubstitution': 0}}


def _subject(code, lec=3, lab=0):
    return {'subjectcode': code, 'subjectname': code, 'lecturehours': lec,
            'laboratoryhours': lab, 'creditunits': 3, 'offeringcode': 'BSIT'}


def _sched():
    s = IntelligentScheduler()
    s.csp = CSPValidator(config=dict(NO_GRID))
    s._hc_cfg = dict(NO_GRID)
    return s


def _busy(rooms):
    """Every room in `rooms` booked all day, every day, by another section."""
    return {(r['roomid'], d): [(time(6, 0), time(22, 0))] for r in rooms for d in DAYS}


def test_room_pools_for_part():
    rooms = LEC + LAB
    assert room_pools_for_part(rooms, False, True) == (LEC, LAB)
    assert room_pools_for_part(rooms, True, True) == (LAB, [])
    assert room_pools_for_part(rooms, True, False) == (rooms, [])
    assert room_pools_for_part(LAB, False, True) == (LAB, [])


def test_lecture_uses_free_lab_room_when_every_lecture_room_is_taken():
    fmap = {'F1': _fac('F1', '')}
    subjects = [_subject('GEED 001'), _subject('GEED 002')]
    for seed in range(8):
        random.seed(seed)
        ind = _sched()._build_individual(subjects, list(fmap.values()), fmap, LEC + LAB,
                                         published_room_slots=_busy(LEC))
        assert {g['room_id'] for g in ind} <= {11, 12}, (seed, [g['room_id'] for g in ind])
        assert not any(g.get('incomplete') for g in ind)


def test_lecture_prefers_lecture_room_when_one_is_free():
    fmap = {'F1': _fac('F1', '')}
    for seed in range(8):
        random.seed(seed)
        ind = _sched()._build_individual([_subject('GEED 001')], list(fmap.values()), fmap,
                                         LEC + LAB, published_room_slots=_busy(LEC[:1]))
        assert ind[0]['room_id'] == 2, (seed, ind[0]['room_id'])


def test_lab_room_tba_not_lecture_room_when_every_lab_is_taken():
    fmap = {'F1': _fac('F1', '')}
    sub = _subject('GEED 010', lec=0, lab=3)
    for seed in range(8):
        random.seed(seed)
        s = _sched()
        ind = s._build_individual([sub], list(fmap.values()), fmap, LEC + LAB,
                                  published_room_slots=_busy(LAB))
        g = ind[0]
        assert g['room_id'] is None, (seed, g['room_id'])           # TBA, not a Lecture room
        assert g['start_time'] is not None and g['faculty_id'] == 'F1'
        assert g.get('incomplete') and any('Room TBA' in r for r in g['incomplete_reason'])
        hard = [v for v in s.csp.validate(ind, fmap) if v.get('severity') != 'warning']
        assert not [v for v in hard if v.get('rule') in ('HC11', 'HC13')], hard


def test_never_double_books_when_rooms_run_out_inside_one_section():
    # One lab room, three 3-h labs: the first fits, the others must not share it at
    # the same time -- each either gets a different time in LAB11 or a TBA room.
    fmap = {'F1': _fac('F1', ''), 'F2': _fac('F2', ''), 'F3': _fac('F3', '')}
    subjects = [_subject(f'GEED 02{i}', lec=0, lab=3) for i in range(3)]
    for seed in range(8):
        random.seed(seed)
        s = _sched()
        ind = s._build_individual(subjects, list(fmap.values()), fmap, LEC + LAB[:1])
        hard = [v for v in s.csp.validate(ind, fmap) if v.get('severity') != 'warning']
        assert not [v for v in hard if v.get('rule') in ('HC11', 'HC13')], (seed, hard)


def test_instructor_tba_instead_of_unqualified_or_overloaded():
    # IT subject, no teaching history. The only IT instructor has 3 h left; the PE
    # instructor is not qualified. First subject -> IT1, second -> TBA.
    fmap = {'IT1': _fac('IT1', 'Information Technology', load=3),
            'PE1': _fac('PE1', 'Physical Education')}
    subjects = [_subject('ITEC 101'), _subject('ITEC 102')]
    for seed in range(8):
        random.seed(seed)
        s = _sched()
        ind = s._build_individual(subjects, list(fmap.values()), fmap, LEC + LAB)
        who = [g['faculty_id'] for g in ind]
        assert sorted(who, key=str) == ['IT1', None], (seed, who)
        tba = next(g for g in ind if g['faculty_id'] is None)
        assert tba['room_id'] is not None and tba['start_time'] is not None
        assert any('Instructor TBA' in r for r in tba['incomplete_reason'])
        assert 'PE1' not in who


def test_incomplete_repair_fills_instructor_only_with_capacity_and_spec():
    fmap = {'IT1': _fac('IT1', 'Information Technology', load=3),
            'IT2': _fac('IT2', 'Information Technology', load=40),
            'PE1': _fac('PE1', 'Physical Education')}
    s = _sched()
    gene = {'subject_code': 'ITEC 102', 'class_type': 'Lecture', 'course': 'BSIT',
            'lec_hours': 3, 'lab_hours': 0, 'duration_hrs': 3.0,
            'faculty_id': None, 'instructor': None, 'room_id': 1, 'room': 'L1',
            'room_type': 'Lecture', 'start_time': time(8, 0), 'end_time': time(11, 0),
            'days_list': ['Monday'], 'day': 'Monday'}
    other = dict(gene, subject_code='ITEC 101', faculty_id='IT1', instructor='IT1',
                 start_time=time(13, 0), end_time=time(16, 0), room_id=2, room='L2')
    ind = [other, gene]
    s._repair_incomplete_genes(ind, list(fmap.values()), fmap, LEC + LAB)
    assert gene['faculty_id'] == 'IT2'      # IT1 is full, PE1 not qualified
