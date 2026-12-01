"""
Sections per semester (Academic Years created from Dec 2026 on):

  * every semester of such an AY starts from zero — the previous semester's sections are
    not carried over — with one default section '{program}-{year}' per year level, plus a
    Bridging section '{program}-{year}-LQBRANCH' (With Bridging) for every year level that
    has Bridging subjects in THAT semester;
  * a section belongs to its one semester (sections.semestertype); the same name may exist
    once per semester; section lists for a semester show only that semester's sections;
  * older AYs (sections_per_semester = FALSE) keep whole-AY sections, unchanged.

Runs the real code against the real database inside one rolled-back transaction.
"""
import pytest

import app as app_module
from _shared_tx import SharedTx, install
from conftest import requires_db, signed_in_client

pytestmark = requires_db

NEW_AY, NEW_START = 'AY2728', 2027      # the next AY (rolled back; skipped if it already exists)


@pytest.fixture
def tx(monkeypatch):
    t = SharedTx()
    install(monkeypatch, t)
    try:
        yield t
    finally:
        t.close()


def _cur(t):
    from psycopg2.extras import RealDictCursor
    return t.handle().cursor(cursor_factory=RealDictCursor)


def _new_semester_ay(cur):
    """A new sections-per-semester AY with 1st/2nd/Summer, set up the way the Academic
    Calendar's save does it: program year levels for every active program, then each
    semester's default sections (_auto_setup_program_yearlevels -> _ensure_default_sections)."""
    cur.execute("SELECT 1 FROM academicyear WHERE academicyearid = %s OR yearstart = %s", (NEW_AY, NEW_START))
    if cur.fetchone():
        pytest.skip(f'{NEW_AY} already exists in this database')
    cur.execute("""INSERT INTO academicyear (academicyearid, yearstart, yearend, isactive, sections_per_semester)
                   VALUES (%s, %s, %s, FALSE, TRUE)""", (NEW_AY, NEW_START, NEW_START + 1))
    for st in 'ABC':
        cur.execute("INSERT INTO semester (academicyearid, semestertype, isactive) VALUES (%s, %s, FALSE)",
                    (NEW_AY, st))
    app_module._auto_setup_program_yearlevels(cur, extra_ay_id=NEW_AY)
    cur.execute("SELECT programyearlevelid, programcode, yearlevel FROM program_yearlevel WHERE academicyearid = %s",
                (NEW_AY,))
    pyls = cur.fetchall()
    if not pyls:
        pytest.skip(f'no program year levels set up for {NEW_AY}')
    return pyls


def _sections(cur, sem=None):
    cur.execute("""
        SELECT sec.sectionname, sec.semestertype, sec.withbridging, pyl.programcode, pyl.yearlevel
        FROM sections sec JOIN program_yearlevel pyl ON pyl.programyearlevelid = sec.programyearlevelid
        WHERE pyl.academicyearid = %s AND (%s::text IS NULL OR sec.semestertype = %s)
        ORDER BY 4, 5, 1""", (NEW_AY, sem, sem))
    return cur.fetchall()


def test_each_semester_starts_with_one_section_per_year_level_plus_bridging(tx):
    cur = _cur(tx)
    pyls = _new_semester_ay(cur)                     # set up => sections created already
    assert _sections(cur)
    assert not [s for s in _sections(cur) if s['semestertype'] == '']      # no whole-AY sections

    any_bridging = False
    for st in 'ABC':
        rows = _sections(cur, st)
        regular = {(r['programcode'], r['yearlevel']) for r in rows if not r['withbridging']}
        # one default '{program}-{year}' per year level, in THIS semester
        assert regular == {(p['programcode'], p['yearlevel']) for p in pyls}, st
        assert all(r['sectionname'] == f"{r['programcode']}-{r['yearlevel']}" for r in rows if not r['withbridging'])
        # a Bridging section exactly where that semester has bridging subjects
        expected = {(code, yl) for code, yls in
                    app_module._bridging_year_levels(cur, NEW_AY, semester=st).items() for yl in yls}
        bridging = {(r['programcode'].upper(), r['yearlevel']) for r in rows if r['withbridging']}
        assert bridging == expected, st
        assert all(r['sectionname'].endswith('-LQBRANCH') for r in rows if r['withbridging'])
        any_bridging = any_bridging or bool(bridging)
    assert any_bridging, 'expected at least one year level with bridging subjects in the copied data'

    # Set up again (e.g. the AY saved again): nothing new — sections are made once.
    assert app_module._ensure_default_sections(cur, NEW_AY) == 0


def test_bridging_depends_on_the_semester(tx):
    cur = _cur(tx)
    _new_semester_ay(cur)
    per_sem = [app_module._bridging_year_levels(cur, NEW_AY, semester=st) for st in 'ABC']
    whole = app_module._bridging_year_levels(cur, NEW_AY)
    # every semester's set is part of the whole-AY set, and together they make it up
    union = {}
    for d in per_sem:
        for code, yls in d.items():
            union.setdefault(code, set()).update(yls)
            assert yls <= whole.get(code, set())
    assert union == whole


def test_same_name_once_per_semester(tx):
    cur = _cur(tx)
    pyls = _new_semester_ay(cur)
    pyl = pyls[0]['programyearlevelid']
    for st in 'AB':
        cur.execute("""INSERT INTO sections (programyearlevelid, sectionname, isactive, semestertype)
                       VALUES (%s, 'ZZ-SAME', TRUE, %s)""", (pyl, st))
    cur.execute("SAVEPOINT dup")
    with pytest.raises(Exception):
        cur.execute("""INSERT INTO sections (programyearlevelid, sectionname, isactive, semestertype)
                       VALUES (%s, 'ZZ-SAME', TRUE, 'A')""", (pyl,))
    cur.execute("ROLLBACK TO SAVEPOINT dup")


def test_section_list_shows_only_that_semesters_sections(tx):
    cur = _cur(tx)
    pyls = _new_semester_ay(cur)
    app_module._ensure_default_sections(cur, NEW_AY)
    p = pyls[0]
    client = signed_in_client('Academic Head')
    for st in 'ABC':
        body = client.get(f"/api/sections-by-program?program={p['programcode']}&yearLevel={p['yearlevel']}"
                          f"&ay={NEW_AY}&semester={st}").get_json()
        ids = [s['id'] for s in body['sections']]
        cur.execute("SELECT sectionid FROM sections WHERE programyearlevelid = %s AND semestertype = %s",
                    (p['programyearlevelid'], st))
        assert sorted(ids) == sorted(r['sectionid'] for r in cur.fetchall()), st


def test_old_academic_years_keep_whole_year_sections(tx):
    cur = _cur(tx)
    cur.execute("SELECT academicyearid FROM academicyear WHERE sections_per_semester IS NOT TRUE ORDER BY yearstart DESC LIMIT 1")
    ay = cur.fetchone()
    if not ay:
        pytest.skip('no older academic year')
    ay = ay['academicyearid']
    cur.execute("""SELECT COUNT(*) AS n FROM sections sec JOIN program_yearlevel pyl USING (programyearlevelid)
                   WHERE pyl.academicyearid = %s AND sec.semestertype <> ''""", (ay,))
    assert cur.fetchone()['n'] == 0
    assert app_module._section_term(cur, ay, 'B') == ''          # new sections stay whole-AY there


def test_program_management_count_is_per_semester_and_keeps_bridging(tx):
    cur = _cur(tx)
    _new_semester_ay(cur)
    app_module._ensure_default_sections(cur, NEW_AY)
    cur.execute("""SELECT pyl.programyearlevelid, pyl.programcode, pyl.yearlevel FROM sections sec
                   JOIN program_yearlevel pyl USING (programyearlevelid)
                   WHERE pyl.academicyearid = %s AND sec.withbridging AND sec.semestertype = 'A' LIMIT 1""", (NEW_AY,))
    p = cur.fetchone()
    if not p:
        pytest.skip('no Bridging section in 1st semester')
    client = signed_in_client('Admin')
    # 3 sections in 1st sem = the Bridging one + 2 Regular; 2nd sem is untouched
    r = client.post('/admin/settings/program/yearlevel/update',
                    data={'pyl_id': p['programyearlevelid'], 'isactive': 'true', 'num_sections': '3', 'mgmt_sem': 'A'})
    assert r.get_json()['success'], r.get_json()
    cur.execute("""SELECT semestertype, sectionname, withbridging FROM sections
                   WHERE programyearlevelid = %s AND isactive ORDER BY 1, 2""", (p['programyearlevelid'],))
    rows = cur.fetchall()
    base = f"{p['programcode']}-{p['yearlevel']}"
    sem_a = sorted(r['sectionname'] for r in rows if r['semestertype'] == 'A')
    assert sem_a == sorted([base, f'{base}-1', f'{base}-LQBRANCH'])
    assert base in [r['sectionname'] for r in rows if r['semestertype'] == 'B']
    assert f'{base}-1' not in [r['sectionname'] for r in rows if r['semestertype'] == 'B']
    # back to 1: the extra Regular one goes, the Bridging section stays
    client.post('/admin/settings/program/yearlevel/update',
                data={'pyl_id': p['programyearlevelid'], 'isactive': 'true', 'num_sections': '1', 'mgmt_sem': 'A'})
    cur.execute("""SELECT sectionname FROM sections WHERE programyearlevelid = %s AND semestertype = 'A'
                   AND isactive ORDER BY 1""", (p['programyearlevelid'],))
    assert [r['sectionname'] for r in cur.fetchall()] == sorted([base, f'{base}-LQBRANCH'])
