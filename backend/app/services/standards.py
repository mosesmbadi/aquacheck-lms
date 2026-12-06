"""
The specification a sample's results are judged against.

A sample's limits normally come from the catalog tests it was registered with: each
catalog set (water_type) carries one standard's limits. When a sample turns out to have
been registered under the wrong standard — a genuine registration error, found after the
report is issued — the lab corrects the standard without touching the results: the tests
stay the ones actually performed (name, method, marks, results), and only the limits are
taken from the matching tests of the correct standard's set.

That correction lives on the sample:
  * standard_water_type — the catalog set whose limits now apply;
  * standard_limit_ids  — {tested catalog id: catalog id whose limits apply, or null when
                           the correct standard sets no limit for that test (printed NS)}.
A test absent from the map (e.g. added after the correction) keeps its own limits.
"""
import re
from typing import Dict, Iterable, List, Optional

from sqlalchemy.orm import Session

from app.models.test_catalog import TestCatalogItem

# Standards a sample can be corrected to: water_type → (sample category, waste schedule).
# Paint is rated, not judged against a specification, so it is never offered.
STANDARD_WATER_TYPES: Dict[str, tuple] = {
    "dialysis_potable": ("dialysis", None),
    "potable_treated": ("potable", None),
    "potable_natural": ("potable", None),
    "packaged_drinking_water": ("packaged_drinking_water", None),
    "swimming_pool": ("swimming_pool", None),
    "waste_3": ("waste", 3),
    "waste_4": ("waste", 4),
    "waste_5": ("waste", 5),
    "waste_6": ("waste", 6),
}

STANDARD_LABELS: Dict[str, str] = {
    "dialysis_potable": "Dialysis Water (ANSI/AAMI/ISO 23500-3:2019)",
    "potable_treated": "Treated Potable Water (KS EAS 12:2018)",
    "potable_natural": "Natural Potable Water (KS EAS 12:2018)",
    "potable": "Potable Water",
    "packaged_drinking_water": "Packaged Drinking Water (KS EAS 153:2018)",
    "swimming_pool": "Swimming Pool Water (WHO recreational water guidelines)",
    "waste_3": "Effluent — NEMA Third Schedule",
    "waste_4": "NEMA Fourth Schedule",
    "waste_5": "Effluent — NEMA Fifth Schedule",
    "waste_6": "NEMA Sixth Schedule",
    "paint": "Paints & Industrial Products",
}


def standard_label(water_type: Optional[str]) -> str:
    return STANDARD_LABELS.get(water_type or "", water_type or "unknown standard")


def _name_key(name: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (name or "").strip().lower())


def current_water_type(sample, items: Iterable[TestCatalogItem]) -> Optional[str]:
    """The catalog set the sample is judged against now: the corrected one, else the set
    most of its requested tests come from."""
    corrected = getattr(sample, "standard_water_type", None)
    if corrected:
        return corrected
    counts: Dict[str, int] = {}
    for item in items:
        if item.water_type:
            counts[item.water_type] = counts.get(item.water_type, 0) + 1
    return max(counts, key=counts.get) if counts else None


def suggest_limit_ids(
    items: Iterable[TestCatalogItem], target_items: Iterable[TestCatalogItem]
) -> Dict[int, Optional[int]]:
    """Pair each tested item with the same-named test of the target set (None: no match)."""
    by_name: Dict[str, TestCatalogItem] = {}
    for target in sorted(target_items, key=lambda t: (not t.is_active, t.id)):
        by_name.setdefault(_name_key(target.name), target)
    suggested = {}
    for item in items:
        match = by_name.get(_name_key(item.name))
        suggested[item.id] = match.id if match else None
    return suggested


class _AppliedLimits:
    """A tested catalog item carrying the limits of the standard the sample is judged
    against. Everything else (name, method, section, remark rule, id for the report
    marks) stays the tested item's. Read-only: never added to a session."""

    def __init__(self, item: TestCatalogItem, limit_item: Optional[TestCatalogItem]):
        self._item = item
        self.standard_limit = limit_item.standard_limit if limit_item else None
        self.who_limit = limit_item.who_limit if limit_item else None

    def __getattr__(self, name):
        return getattr(self._item, name)


def apply_standard(db: Session, sample, items: List[TestCatalogItem]) -> list:
    """`items` with each limit taken from the sample's corrected standard, where one is set."""
    mapping = getattr(sample, "standard_limit_ids", None) if sample else None
    if not isinstance(mapping, dict) or not mapping:
        return list(items)
    wanted = {v for v in mapping.values() if v}
    limit_items = (
        {i.id: i for i in db.query(TestCatalogItem).filter(TestCatalogItem.id.in_(wanted))}
        if wanted else {}
    )
    applied = []
    for item in items:
        key = str(item.id)
        if key not in mapping:
            applied.append(item)
        else:
            applied.append(_AppliedLimits(item, limit_items.get(mapping[key])))
    return applied
