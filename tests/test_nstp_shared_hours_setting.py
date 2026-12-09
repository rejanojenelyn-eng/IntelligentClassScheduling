"""
The hours credited to each section of an NSTP / ROTC class shared by several sections
(one faculty, same day and time) are an Admin setting — Settings → Merging & Calendar →
NSTP / ROTC SHARED CLASS HOURS (scheduler_config hc_nstp_shared_hours) — not a value
fixed in the code. Default 1 hour; units are never changed.
"""
import pytest

import faculty_load as fl
from test_nstp_shared_units import NSTP_ONLY, _row, _faculty

THREE = ('BSA-1', 'DCPET-1', 'DIT-1')


def _cfg(hours):
    return dict(NSTP_ONLY, hc_nstp_shared_hours=hours)


def test_default_is_one_hour():
    from database import _SCHEDULER_CONFIG_DEFAULTS
    assert _SCHEDULER_CONFIG_DEFAULTS['hc_nstp_shared_hours'] == 1
    assert fl.nstp_shared_hours(NSTP_ONLY) == 1.0          # a config without it: the default


@pytest.mark.parametrize('hours', [1.5, 2, 0.5])
def test_the_admin_value_is_credited_per_section(hours):
    grouped = fl.group_assignments([_row(s) for s in THREE], config=_cfg(hours))
    assert [(g['units'], g['hrs']) for g in grouped] == [(3, float(hours))] * 3
    b = fl.compute_load_buckets([_row(s) for s in THREE], _faculty(), config=_cfg(hours))
    assert b['used'] == 3 * float(hours)


def test_a_lone_nstp_class_keeps_its_hours_whatever_the_setting():
    [g] = fl.group_assignments([_row('BSA-1')], config=_cfg(2))
    assert g['hrs'] == 3.0


def test_hc9_and_meeting_credit_use_the_setting():
    assert fl.nstp_meeting_credit(3, 3, _cfg(1.5)) == 4.5
    assert fl.nstp_meeting_credit(1, 3, _cfg(1.5)) == 3.0
    members = [_row('DIT-1')]
    partners = [_row('BSA-1')]
    # a lone 3-hour class becomes 2 x 2 hours: +1
    assert fl.nstp_added_credit(members, partners, 3, _cfg(2)) == 1.0


@pytest.mark.parametrize('bad', [None, '', 'abc', 0, -1, 99])
def test_an_invalid_stored_value_falls_back_to_one_hour(bad):
    assert fl.nstp_shared_hours(_cfg(bad)) == fl.NSTP_SHARED_HOURS == 1.0


# ── Settings page save ──────────────────────────────────────────────────────────────
from conftest import requires_db, signed_in_client      # noqa: E402


@requires_db
@pytest.mark.parametrize('bad', ['0', '-1', '13', '1.25', 'abc', ''])
def test_settings_rejects_invalid_hours(bad):
    client = signed_in_client('Admin')
    res = client.post('/admin/settings/hard_constraints', json={'hc_nstp_shared_hours': bad})
    assert res.status_code == 400 and 'half hours' in res.get_json()['error']


@requires_db
def test_settings_saves_and_the_load_uses_it(monkeypatch):
    from _shared_tx import SharedTx, install
    import database
    t = SharedTx()
    install(monkeypatch, t)
    try:
        client = signed_in_client('Admin')
        res = client.post('/admin/settings/hard_constraints', json={'hc_nstp_shared_hours': '1.5'})
        assert res.get_json() == {'success': True}
        cfg = database.load_scheduler_config()
        assert cfg['hc_nstp_shared_hours'] == 1.5
        assert client.get('/admin/settings/hard_constraints').get_json()['hc_nstp_shared_hours'] == 1.5
        assert fl.nstp_shared_hours(None) == 1.5                  # no config: the saved setting
        grouped = fl.group_assignments([_row(s) for s in THREE], config=dict(cfg, **NSTP_ONLY))
        assert [g['hrs'] for g in grouped] == [1.5] * 3
    finally:
        t.close()
