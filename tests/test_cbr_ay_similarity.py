"""
Unit tests for the CBR academic-year similarity fix (thesis audit 2026-11-10).

Documented formula: S(q,c) = 0.40P + 0.30Y + 0.20T + 0.10A,
with A = max(0, 1 - |query_year - case_year| / 5).

Pure tests: no database access.
"""
import pytest

from scheduler import CaseBasedRetriever

CBR = CaseBasedRetriever()


def _q(ay='AY2627', program='BSIT', year=1, term='A'):
    return {'programcode': program, 'yearlevel': year, 'term': term, 'academicyearid': ay}


def _c(ay, program='BSIT', year=1, term='A'):
    return {'programcode': program, 'yearlevel': year, 'term': term, 'academicyearid': ay}


# ── Academic-year parsing ─────────────────────────────────────────────────────

@pytest.mark.parametrize('ay, expected', [
    ('AY2627', 2026), ('AY2526', 2025), ('AY2425', 2024), ('AY2324', 2023), ('AY2223', 2022),
    ('ay2627', 2026), (' AY2627 ', 2026), ('AY 2627', 2026),
    ('AY9900', 2099),                       # century wrap of the 2-digit end year
    ('2026-2027', 2026), ('AY2026-2027', 2026), ('AY 2025 - 2026', 2025), ('2025/2026', 2025),
])
def test_ay_to_int_returns_start_year(ay, expected):
    assert CaseBasedRetriever._ay_to_int(ay) == expected


@pytest.mark.parametrize('bad', [
    None, '', '   ', 'TBA', 'AY', 'AY26', 'AY262', 'AY26270',
    'AY2628',        # halves not consecutive
    '2026-2028',     # range not consecutive
    'AY2627X', '2627', 12345,
])
def test_ay_to_int_invalid_or_missing_returns_zero(bad):
    assert CaseBasedRetriever._ay_to_int(bad) == 0


def test_old_bug_is_gone_adjacent_years_differ_by_one():
    assert CaseBasedRetriever._ay_to_int('AY2627') - CaseBasedRetriever._ay_to_int('AY2526') == 1


# ── Academic-year component only (P, Y, T all mismatched -> score == A part) ──

def _a_only(case_ay, query_ay='AY2627'):
    return CBR._similarity(_q(query_ay, program='X', year=9, term='Z'), _c(case_ay))


@pytest.mark.parametrize('case_ay, expected', [
    ('AY2627', 0.10),   # same year
    ('AY2526', 0.08),   # 1 year apart
    ('AY2425', 0.06),   # 2 years apart
    ('AY2324', 0.04),
    ('AY2223', 0.02),   # 4 years apart
    ('AY2122', 0.00),   # 5 years apart
    ('AY1718', 0.00),   # > 5 years apart: floored at 0, never negative
])
def test_academic_year_component(case_ay, expected):
    assert _a_only(case_ay) == pytest.approx(expected, abs=1e-12)


def test_academic_year_component_is_symmetric():
    assert _a_only('AY2627', query_ay='AY2526') == pytest.approx(_a_only('AY2526', query_ay='AY2627'))


@pytest.mark.parametrize('query_ay, case_ay', [
    ('AY2627', ''), ('AY2627', None), ('AY2627', 'TBA'), ('', 'AY2526'), ('', ''), (None, None),
])
def test_missing_or_invalid_ay_contributes_zero(query_ay, case_ay):
    assert _a_only(case_ay, query_ay=query_ay) == 0.0


def test_case_without_academicyearid_key():
    case = {'programcode': 'BSIT', 'yearlevel': 1, 'term': 'A'}
    assert CBR._similarity(_q(), case) == pytest.approx(0.90)


# ── Complete similarity ───────────────────────────────────────────────────────

@pytest.mark.parametrize('case_ay, expected', [
    ('AY2627', 1.00), ('AY2526', 0.98), ('AY2425', 0.96), ('AY2324', 0.94), ('AY2223', 0.92),
])
def test_exact_program_year_term_match_scores(case_ay, expected):
    assert CBR._similarity(_q('AY2627'), _c(case_ay)) == pytest.approx(expected, abs=1e-12)


@pytest.mark.parametrize('case, expected', [
    (_c('AY2526', term='B'), 0.78),                        # P + Y + A
    (_c('AY2526', year=2), 0.68),                          # P + T + A
    (_c('AY2526', program='BSHM'), 0.58),                  # Y + T + A
    (_c('AY2526', program='BSHM', year=2, term='B'), 0.08),  # A only
    (_c('AY2526', program='bsit'), 0.98),                  # program match is case-insensitive
    (_c('AY2526', year='1'), 0.98),                        # year level compared as text
])
def test_complete_similarity_component_mix(case, expected):
    assert CBR._similarity(_q('AY2627'), case) == pytest.approx(expected, abs=1e-12)


def test_weights_unchanged():
    assert CaseBasedRetriever._W == {'program': 0.40, 'yearlevel': 0.30, 'term': 0.20, 'acayear': 0.10}


def test_more_recent_case_now_ranks_strictly_higher():
    lib = [_c('AY2223'), _c('AY2324'), _c('AY2425'), _c('AY2526')]
    q = _q('AY2627')
    scores = [CBR._similarity(q, c) for c in lib]
    assert scores == sorted(scores) and len(set(scores)) == 4
    # Selection no longer depends on library row order for these cases.
    for order in (lib, lib[::-1], lib[1:] + lib[:1]):
        assert max(order, key=lambda c: CBR._similarity(q, c))['academicyearid'] == 'AY2526'
