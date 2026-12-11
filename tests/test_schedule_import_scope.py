"""Subject Offerings import filters (Academic Year, Semester, Program, Year Level, Section).

Academic Year + Semester are required; Program / Year Level / Section are optional and
"all" when left on Select All (an empty list), like the Reports filters. With filters,
only the file's matching rows are imported and an Override replaces only the matching
classes — the semester's other programs / year levels / sections are kept.

Real database, ONE transaction always rolled back (tests/_shared_tx.py).
"""
import pytest
from psycopg2.extras import RealDictCursor

import app as app_module
from conftest import requires_db, signed_in_client

pytestmark = requires_db

KEEP, REPLACE = 'BEED', 'BSIT'


@pytest.fixture
def tx(monkeypatch):
    from _shared_tx import SharedTx, install
    t = SharedTx()
    install(monkeypatch, t)
    try:
        yield t
    finally:
        t.close()


def _q(tx, sql, params=None):
    cur = tx.raw.cursor(cursor_factory=RealDictCursor)
    cur.execute(sql, params or [])
    return cur.fetchall()


def _term_with_both(tx):
    """A current / future semester that has Official classes of both programs."""
    rows = _q(tx, """
        SELECT sm.academicyearid, sm.semestertype
        FROM schedule s
        JOIN semester sm ON sm.semesterid = s.semesterid
        JOIN sections sec ON sec.sectionid = s.sectionid
        JOIN program_yearlevel pyl ON pyl.programyearlevelid = sec.programyearlevelid
        WHERE (sm.semenddate IS NULL OR sm.semenddate >= CURRENT_DATE)
        GROUP BY 1, 2
        HAVING COUNT(*) FILTER (WHERE pyl.programcode = %s) > 0
           AND COUNT(*) FILTER (WHERE pyl.programcode = %s) > 0
        ORDER BY 1 DESC, 2 LIMIT 1
    """, (KEEP, REPLACE))
    if not rows:
        pytest.skip(f'no current semester with both {KEEP} and {REPLACE} classes')
    return rows[0]['academicyearid'], rows[0]['semestertype']


def _count(tx, ay, sem, prog=None):
    return _q(tx, """
        SELECT COUNT(*) AS n FROM schedule s
        JOIN semester sm ON sm.semesterid = s.semesterid
        JOIN sections sec ON sec.sectionid = s.sectionid
        JOIN program_yearlevel pyl ON pyl.programyearlevelid = sec.programyearlevelid
        WHERE sm.academicyearid = %s AND sm.semestertype = %s
          AND (%s::text IS NULL OR pyl.programcode = %s)
    """, (ay, sem, prog, prog))[0]['n']


def test_parse_scope_empty_means_everything():
    assert app_module._parse_import_scope(None) is None
    assert app_module._parse_import_scope({}) is None
    assert app_module._parse_import_scope({'programs': [], 'yls': [], 'sections': []}) is None
    assert app_module._in_import_scope(None, 'ANY', 3, 'ANY 3-1')


def test_scope_matching():
    s = app_module._parse_import_scope({'programs': ['BSBA-FM'], 'yls': ['1', 2, 9, 'x']})
    assert s['yls'] == {1, 2}
    assert app_module._in_import_scope(s, 'BSBAFM', 1)          # dashes / spaces ignored
    assert app_module._in_import_scope(s, 'bsba fm', '2')
    assert not app_module._in_import_scope(s, 'BSBAFM', 3)
    assert not app_module._in_import_scope(s, 'BSIT', 1)

    s = app_module._parse_import_scope({'sections': ['BSIT::BSIT 1-1']})
    assert app_module._in_import_scope(s, 'BSIT', 1, 'BSIT1-1')     # same section name key
    assert app_module._in_import_scope(s, 'BSIT', 1, '', 'BSIT-1-1')
    assert not app_module._in_import_scope(s, 'BSIT', 1, 'BSIT 1-2')
    assert not app_module._in_import_scope(s, 'BEED', 1, 'BSIT 1-1')  # program must match too


def test_scope_options_lists_programs_and_the_terms_sections(tx):
    ay, sem = _term_with_both(tx)
    c = signed_in_client('Admin')
    d = c.get('/academic/schedule/import/scope-options').get_json()
    codes = {p['programcode'] for p in d['programs']}
    assert {KEEP, REPLACE} <= codes and d['sections'] == []
    d = c.get(f'/academic/schedule/import/scope-options?ay_id={ay}&semester_type={sem}').get_json()
    assert {s['programcode'] for s in d['sections']} >= {KEEP, REPLACE}
    assert all(s['sectionname'] and s['yearlevel'] for s in d['sections'])


def test_check_existing_counts_only_the_filtered_classes(tx):
    ay, sem = _term_with_both(tx)
    c = signed_in_client('Admin')
    whole = c.post('/academic/schedule/import/check-existing',
                   json={'ay_id': ay, 'semester_type': sem}).get_json()
    same = c.post('/academic/schedule/import/check-existing',
                  json={'ay_id': ay, 'semester_type': sem,
                        'scope': {'programs': [], 'yls': [], 'sections': []}}).get_json()
    one = c.post('/academic/schedule/import/check-existing',
                 json={'ay_id': ay, 'semester_type': sem,
                       'scope': {'programs': [REPLACE]}}).get_json()
    assert whole['count'] == same['count'] == _count(tx, ay, sem) and not whole['scoped']
    assert one['count'] == _count(tx, ay, sem, REPLACE) < whole['count'] and one['scoped']


def test_validate_keeps_only_the_filtered_rows(tx):
    ay, sem = _term_with_both(tx)
    raw = [{'program': p, 'year_level': yl, 'subj_code': f'ZZ {p} {yl}', 'subj_name': 'X',
            'course': f'{p} {yl}-1', 'instructor': 'TBA'}
           for p in (KEEP, REPLACE) for yl in (1, 2)]
    c = signed_in_client('Admin')
    body = {'raw_rows': raw, 'format': 'CSV', 'ay_id': ay, 'sem_type': sem, 'prog_map': {}}
    allr = c.post('/academic/schedule/import/unified/validate', json=body).get_json()['rows']
    assert len(allr) == 4
    rows = c.post('/academic/schedule/import/unified/validate',
                  json={**body, 'scope': {'programs': [REPLACE], 'yls': [2]}}).get_json()['rows']
    assert [(r['program'], r['year_level']) for r in rows] == [(REPLACE, 2)]
    r = c.post('/academic/schedule/import/unified/validate',
               json={**body, 'scope': {'programs': ['NOPE']}})
    assert r.status_code == 400 and 'match' in r.get_json()['error']


def test_bridging_course_is_recognized():
    assert app_module._is_bridging_course('3LQBRANCH')
    assert app_module._is_bridging_course('DEET-1-LQBRANCH')
    assert app_module._is_bridging_course('2 lq branch')
    assert not app_module._is_bridging_course('DEET-1')
    assert app_module._is_bridging_label('FIRST YEAR – BRIDGE COURSES')
    assert not app_module._is_bridging_label('FIRST YEAR')


def _bridging_section(tx):
    """A Bridging section (With Bridging, active) of an AY that has a current semester,
    whose program has a WITH_BRIDGING curriculum subject of that year level."""
    rows = _q(tx, """
        SELECT pyl.programcode, pyl.yearlevel, sec.sectionid, sec.sectionname, pyl.academicyearid,
               sm.semestertype, cs.subjectcode
        FROM sections sec
        JOIN program_yearlevel pyl ON pyl.programyearlevelid = sec.programyearlevelid
        JOIN semester sm ON sm.academicyearid = pyl.academicyearid
             AND (sm.semenddate IS NULL OR sm.semenddate >= CURRENT_DATE)
        JOIN curriculum c ON c.programcode = pyl.programcode AND c.curriculumtype = 'WITH_BRIDGING'
        JOIN curriculumsubject cs ON cs.curriculumid = c.curriculumid
             AND cs.isbridging AND cs.yearlevel = pyl.yearlevel
        WHERE sec.withbridging AND sec.isactive AND sec.semestertype = ''
        ORDER BY pyl.academicyearid DESC, sm.semestertype LIMIT 1
    """)
    if not rows:
        pytest.skip('no With Bridging section with a Bridging subject in a current term')
    return rows[0]


def test_validate_marks_bridging_rows(tx):
    b = _bridging_section(tx)
    raw = [
        {'program': b['programcode'], 'year_level': b['yearlevel'], 'subj_code': b['subjectcode'],
         'subj_name': 'X', 'course': b['sectionname'], 'instructor': 'TBA'},          # its own name
        {'program': b['programcode'], 'year_level': b['yearlevel'], 'subj_code': b['subjectcode'],
         'subj_name': 'X', 'course': f"{b['programcode']}-{b['yearlevel']}", 'instructor': 'TBA'},
    ]
    rows = signed_in_client('Admin').post('/academic/schedule/import/unified/validate', json={
        'raw_rows': raw, 'format': 'CSV', 'ay_id': b['academicyearid'], 'sem_type': b['semestertype'],
        'prog_map': {}}).get_json()['rows']
    # The same subject in the Bridging and the regular section stays two classes.
    assert sorted(r['is_bridging'] for r in rows) == [False, True]


def test_bridging_row_uses_the_with_bridging_curriculum(tx):
    b = _bridging_section(tx)
    row = {'program': b['programcode'], 'year_level': b['yearlevel'], 'subj_code': b['subjectcode'],
           'subj_name': 'X', 'course': b['sectionname'], 'instructor': 'TBA', 'status': 'warning'}
    r = signed_in_client('Admin').post('/academic/schedule/import/sis/confirm', json={
        'ay_id': b['academicyearid'], 'semester_type': b['semestertype'], 'rows': [row],
        'override': False})
    assert r.status_code == 200, r.get_json()
    got = _q(tx, """
        SELECT c.curriculumtype FROM schedule s
        JOIN semester sm ON sm.semesterid = s.semesterid
        JOIN curriculumsubject cs ON cs.curriculumsubjectid = s.curriculumsubjectid
        JOIN curriculum c ON c.curriculumid = cs.curriculumid
        WHERE s.sectionid = %s AND sm.academicyearid = %s AND sm.semestertype = %s
          AND UPPER(cs.subjectcode) = UPPER(%s)
    """, (b['sectionid'], b['academicyearid'], b['semestertype'], b['subjectcode']))
    assert 'WITH_BRIDGING' in {g['curriculumtype'] for g in got}


def test_filtered_override_replaces_only_that_program(tx):
    ay, sem = _term_with_both(tx)
    keep_before = _count(tx, ay, sem, KEEP)
    assert _count(tx, ay, sem, REPLACE) > 0
    rows = [{'program': REPLACE, 'year_level': 1, 'subj_code': 'ZZZ 999', 'subj_name': 'Not real',
             'course': f'{REPLACE} 1-1', 'instructor': 'TBA', 'status': 'warning'},
            # outside the filter: never imported
            {'program': KEEP, 'year_level': 1, 'subj_code': 'ZZZ 998', 'subj_name': 'Not real',
             'course': f'{KEEP} 1-1', 'instructor': 'TBA', 'status': 'warning'}]
    r = signed_in_client('Admin').post('/academic/schedule/import/sis/confirm', json={
        'ay_id': ay, 'semester_type': sem, 'rows': rows, 'override': True,
        'scope': {'programs': [REPLACE]}})
    assert r.status_code == 200, r.get_json()
    assert _count(tx, ay, sem, REPLACE) == 0                 # replaced (the fake subject skips)
    assert _count(tx, ay, sem, KEEP) == keep_before          # other programs untouched
    skipped = r.get_json().get('skipped_details') or []
    assert all(KEEP not in str(d) for d in skipped)          # the KEEP row was filtered out
