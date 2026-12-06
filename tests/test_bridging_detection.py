"""
Bridging subjects are detected in EVERY semester, automatically.

A With Bridging curriculum's subject is a Bridging subject when the program's Regular
curriculum of the same year does not have that subject code at the same year level AND
semester. A Bridging curriculum often moves Regular subjects to a later term (BSEE CY2223:
CHEM 015 / MATH 101 to 1st Year 2nd Sem, MATH 103 / PHYS 013 to Summer) — those count
too, or a Bridging section gets nothing to schedule in those semesters.

The server re-detects the flags after any curriculum import / override / delete of that
program + year (whichever curriculum came first), and a startup step adds flags older
imports missed. Runs against the real database inside one rolled-back transaction.
"""
from pathlib import Path

import pytest

import app as app_module
from _shared_tx import SharedTx, install
from conftest import requires_db

pytestmark = requires_db

APP_SRC = (Path(__file__).resolve().parents[1] / 'app.py').read_text(encoding='utf-8')
TEST_YEAR = '2099-2100'          # a made-up curriculum year (rolled back)


@pytest.fixture
def cur(monkeypatch):
    from psycopg2.extras import RealDictCursor
    t = SharedTx()
    install(monkeypatch, t)
    try:
        yield t.handle().cursor(cursor_factory=RealDictCursor)
    finally:
        t.close()


def _flagged(cur, prog, year):
    cur.execute("""SELECT cs.subjectcode || ' ' || cs.yearlevel || cs.semester AS k
                   FROM curriculumsubject cs JOIN curriculum c ON c.curriculumid = cs.curriculumid
                   WHERE UPPER(c.programcode) = %s AND c.curriculumyear = %s
                     AND c.curriculumtype = 'WITH_BRIDGING' AND cs.isbridging ORDER BY 1""", (prog, year))
    return [r['k'] for r in cur.fetchall()]


def _add_curriculum(cur, prog, year, ctype, subjects):
    cur.execute("""INSERT INTO curriculum (curriculumcode, programcode, curriculumyear, curriculumtype)
                   VALUES ('CY9900', %s, %s, %s) RETURNING curriculumid""", (prog, year, ctype))
    cid = cur.fetchone()['curriculumid']
    for code, yl, sem in subjects:
        cur.execute("""INSERT INTO curriculumsubject (curriculumid, subjectcode, subjectname, creditunits,
                           lecturehours, laboratoryhours, tuitionhours, yearlevel, semester, isbridging)
                       VALUES (%s, %s, %s, 3, 3, 0, 3, %s, %s, FALSE)""", (cid, code, code, yl, sem))
    return cid


def test_import_marking_checks_the_semester(cur):
    cur.execute("""SELECT cs.subjectcode AS sc, cs.yearlevel AS yl, cs.semester AS sem
                   FROM curriculumsubject cs JOIN curriculum c ON c.curriculumid = cs.curriculumid
                   WHERE UPPER(c.programcode) = 'BSEE' AND c.curriculumyear = '2022-2023'
                     AND c.curriculumtype = 'WITH_BRIDGING'""")
    subs = [dict(r) for r in cur.fetchall()]
    if not subs:
        pytest.skip('no BSEE 2022-2023 With Bridging curriculum')
    app_module._mark_bridging_subjects(cur, subs, 'BSEE', '2022-2023')
    marked = {f"{s['sc']} {s['yl']}{s['sem']}" for s in subs if s['is_bridging']}
    assert {'CHEM 015 1B', 'MATH 101 1B', 'MATH 103 1C', 'PHYS 013 1C'} <= marked     # moved terms
    assert {'MATH 003 1A', 'PHYS 001 1A'} <= marked                                  # new subjects


def test_server_redetects_both_ways(cur):
    cur.execute("""SELECT 1 FROM curriculum WHERE UPPER(programcode) = 'BSEE' AND curriculumyear = '2022-2023'
                   AND curriculumtype = 'WITH_BRIDGING'""")
    if not cur.fetchone():
        pytest.skip('no BSEE 2022-2023 With Bridging curriculum')
    expected = _flagged(cur, 'BSEE', '2022-2023')
    # wrong both ways: everything flagged (e.g. imported before its Regular curriculum)...
    cur.execute("""UPDATE curriculumsubject SET isbridging = TRUE WHERE curriculumid IN (
                       SELECT curriculumid FROM curriculum WHERE UPPER(programcode) = 'BSEE'
                       AND curriculumyear = '2022-2023' AND curriculumtype = 'WITH_BRIDGING')""")
    assert app_module._refresh_bridging_flags(cur, 'BSEE', '2022-2023') > 0
    assert _flagged(cur, 'BSEE', '2022-2023') == expected
    # ...or nothing flagged
    cur.execute("""UPDATE curriculumsubject SET isbridging = FALSE WHERE curriculumid IN (
                       SELECT curriculumid FROM curriculum WHERE UPPER(programcode) = 'BSEE'
                       AND curriculumyear = '2022-2023' AND curriculumtype = 'WITH_BRIDGING')""")
    app_module._refresh_bridging_flags(cur, 'BSEE', '2022-2023')
    assert _flagged(cur, 'BSEE', '2022-2023') == expected
    assert app_module._refresh_bridging_flags(cur, 'BSEE', '2022-2023') == 0          # stable


@pytest.mark.parametrize('bridging_first', [True, False])
def test_import_order_does_not_matter(cur, bridging_first):
    regular = [('ZZ 101', 1, 'A'), ('ZZ 102', 1, 'A'), ('ZZ 201', 1, 'B'), ('ZZ 301', 2, 'A')]
    bridging = [('ZZ 001', 1, 'A'),                       # new: not in Regular at all
                ('ZZ 101', 1, 'A'),                       # same term: Regular
                ('ZZ 102', 1, 'B'),                       # moved 1A -> 1B: Bridging
                ('ZZ 201', 1, 'C'),                       # moved 1B -> Summer: Bridging
                ('ZZ 301', 2, 'A')]                       # same term: Regular
    order = [('WITH_BRIDGING', bridging), ('REGULAR', regular)]
    if not bridging_first:
        order.reverse()
    for ctype, subs in order:
        _add_curriculum(cur, 'BSEE', TEST_YEAR, ctype, subs)
        app_module._refresh_bridging_flags(cur, 'BSEE', TEST_YEAR)
        if ctype == 'WITH_BRIDGING' and bridging_first:
            # nothing to compare with yet: every subject counts as Bridging (as the import)
            assert len(_flagged(cur, 'BSEE', TEST_YEAR)) == len(bridging)
    assert _flagged(cur, 'BSEE', TEST_YEAR) == ['ZZ 001 1A', 'ZZ 102 1B', 'ZZ 201 1C']


def test_startup_step_adds_missing_flags_and_never_removes(cur):
    _add_curriculum(cur, 'BSEE', TEST_YEAR, 'REGULAR', [('ZZ 101', 1, 'A')])
    _add_curriculum(cur, 'BSEE', TEST_YEAR, 'WITH_BRIDGING', [('ZZ 101', 1, 'A'), ('ZZ 101X', 1, 'B')])
    cur.execute("""UPDATE curriculumsubject SET isbridging = TRUE WHERE subjectcode = 'ZZ 101'
                   AND curriculumid IN (SELECT curriculumid FROM curriculum WHERE curriculumyear = %s
                                        AND curriculumtype = 'WITH_BRIDGING')""", (TEST_YEAR,))
    step = APP_SRC[APP_SRC.index("_step('sm_bridging_all_semesters'"):]
    assert 'SET isbridging = TRUE' in step[:800] and 'isbridging IS NOT TRUE' in step[:800]
    cur.execute(f"""UPDATE curriculumsubject cs_br SET isbridging = TRUE FROM curriculum b_br
                    WHERE b_br.curriculumid = cs_br.curriculumid AND b_br.curriculumtype = 'WITH_BRIDGING'
                      AND cs_br.isbridging IS NOT TRUE AND {app_module._BRIDGING_RULE_SQL}""")
    # the missed one is added; the (hand-set) one already TRUE is left alone
    assert _flagged(cur, 'BSEE', TEST_YEAR) == ['ZZ 101 1A', 'ZZ 101X 1B']


def test_every_curriculum_change_redetects():
    # CSV, Excel and PDF/DOCX imports, and deleting a curriculum
    calls = APP_SRC.count('_refresh_bridging_flags(cur, prog_code, curr_year)') \
        - APP_SRC.count('def _refresh_bridging_flags(cur, prog_code, curr_year)')
    assert calls == 3
    assert "_refresh_bridging_flags(cur, _deleted_curr['programcode'], _deleted_curr['curriculumyear'])" in APP_SRC
