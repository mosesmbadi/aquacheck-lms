import re
from datetime import datetime, timezone
from typing import List
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import Integer, cast, func, or_, text
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from app.config import settings
from app.deps import get_db, get_current_user
from app.models.user import User, UserRole
from app.models.contract import Contract
from app.models.customer import Customer
from app.models.report import ReportStatus
from app.models.sample import Sample, SampleCategory
from app.models.test_catalog import TestCatalogItem
from app.schemas.sample import (
    SampleCreate, SampleUpdate, SampleOut, CustodyEntry,
    StandardChange, StandardChangePreview, StandardChangeRow,
)
from app.services.access import ensure_can_view_sample, ensure_staff, is_customer
from app.services.audit import log_action
from app.services.barcode import generate_barcode
from app.services.standards import (
    STANDARD_WATER_TYPES, current_water_type, standard_label, suggest_limit_ids,
)

router = APIRouter(prefix="/samples", tags=["Samples"])

_DISCHARGE_TO_SCHEDULE = {"environment": 3, "public_sewer": 5}


def _apply_discharge_schedule(data: dict) -> None:
    dest = data.get("discharge_destination")
    if dest and data.get("waste_schedule") is None:
        data["waste_schedule"] = _DISCHARGE_TO_SCHEDULE.get(dest)


# Key for the transaction-level advisory lock that serialises sample numbering.
_SAMPLE_CODE_LOCK_KEY = 710_001


def _next_sample_code(db: Session) -> str:
    """QT/{seq}/{year}. The sequence runs on across years — QT/165/2026 is followed by
    QT/166/2027 — and starts after settings.SAMPLE_CODE_START_AFTER, the last number
    the paper register issued before the LIMS took over.

    Takes a lock held until the caller's transaction ends, so two samples registered
    at the same moment can't both be given the same number."""
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _SAMPLE_CODE_LOCK_KEY})
    year = datetime.now(timezone.utc).year
    max_seq = (
        db.query(func.max(cast(func.split_part(Sample.sample_code, "/", 2), Integer)))
        .filter(Sample.sample_code.op("~")(r"^QT/[0-9]+/[0-9]+$"))
        .scalar()
    ) or 0
    return f"QT/{max(max_seq, settings.SAMPLE_CODE_START_AFTER) + 1}/{year}"


def _clean_subcontracted(data: dict, sample: Sample | None = None) -> None:
    """Keep subcontracted_test_ids a subset of the requested tests (a sample with no
    requested tests shows the whole catalog, so any test may be marked)."""
    if "subcontracted_test_ids" not in data and "requested_test_ids" not in data:
        return
    subcontracted = data.get("subcontracted_test_ids")
    if subcontracted is None:
        subcontracted = (sample.subcontracted_test_ids if sample else None) or []
    requested = data.get("requested_test_ids")
    if requested is None:
        requested = (sample.requested_test_ids if sample else None) or []
    if requested:
        subcontracted = [tid for tid in subcontracted if tid in requested]
    data["subcontracted_test_ids"] = list(dict.fromkeys(subcontracted))
    if not data["subcontracted_test_ids"]:
        data["subcontractor_name"] = None
    elif isinstance(data.get("subcontractor_name"), str):
        data["subcontractor_name"] = data["subcontractor_name"].strip() or None


def _clean_accredited(data: dict, sample: Sample | None = None) -> None:
    """Keep accredited_test_ids a subset of the requested tests. None means "follow the
    catalog" and is left alone, unless the requested tests change on a sample that
    already has its own list."""
    if "accredited_test_ids" not in data and "requested_test_ids" not in data:
        return
    accredited = data.get("accredited_test_ids")
    if accredited is None:
        accredited = sample.accredited_test_ids if sample else None
    if accredited is None:
        data.pop("accredited_test_ids", None)
        return
    requested = data.get("requested_test_ids")
    if requested is None:
        requested = (sample.requested_test_ids if sample else None) or []
    if requested:
        accredited = [tid for tid in accredited if tid in requested]
    data["accredited_test_ids"] = list(dict.fromkeys(accredited))


@router.get("", response_model=List[SampleOut])
def list_samples(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if is_customer(current_user):
        cid = current_user.customer_id
        if not cid:
            return []
        contract_alias = db.query(Contract.id).filter(Contract.customer_id == cid).subquery()
        q = db.query(Sample).filter(
            or_(
                Sample.customer_id == cid,
                Sample.contract_id.in_(contract_alias),
            )
        )
    else:
        q = db.query(Sample)
    return q.order_by(Sample.created_at.desc()).all()


@router.post("", response_model=SampleOut, status_code=status.HTTP_201_CREATED)
def create_sample(
    payload: SampleCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    sample_data = payload.model_dump()
    _apply_discharge_schedule(sample_data)
    _clean_subcontracted(sample_data)
    _clean_accredited(sample_data)
    if is_customer(current_user):
        # A customer registers samples only for their own company.
        if not current_user.customer_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is not linked to a customer.")
        sample_data["customer_id"] = current_user.customer_id
        # Accreditation and subcontracting are the lab's calls: the catalog decides
        # until staff change them.
        sample_data.pop("accredited_test_ids", None)
        sample_data["subcontracted_test_ids"] = []
        sample_data["subcontractor_name"] = None
    if payload.contract_id is not None:
        contract = db.query(Contract).filter(Contract.id == payload.contract_id).first()
        if not contract or (is_customer(current_user) and contract.customer_id != current_user.customer_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contract not found")

    sample_code = _next_sample_code(db)
    barcode = generate_barcode(sample_code)
    sample = Sample(
        **sample_data,
        sample_code=sample_code,
        received_by=current_user.id,
        barcode_data=barcode,
        chain_of_custody=[
            {
                "user_id": current_user.id,
                "action": "Sample received",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        ],
    )
    db.add(sample)
    db.flush()  # get sample.id without committing

    # Auto-generate a draft invoice for this sample
    try:
        from app.models.invoice import Invoice
        from app.routers.invoices import _next_invoice_number

        # Determine customer_id from contract or direct assignment
        cust_id = sample.customer_id
        if not cust_id and payload.contract_id:
            c = db.query(Contract).filter(Contract.id == payload.contract_id).first()
            cust_id = c.customer_id if c else None

        # Build a placeholder description item
        inv_items = [{
            "name": f"Analysis of sample: {sample_code}",
            "quantity": 1,
            "unit_price": 0,
            "total": 0,
        }]
        # Determine VAT rate from customer preference (fallback to 16%)
        vat_rate = 16
        if cust_id:
            cust = db.query(Customer).filter(Customer.id == cust_id).first()
            currency = (cust.currency if cust else None) or "KES"
        else:
            currency = "KES"
        # Customer currency used to be free text; only carry a clean ISO code onto the invoice.
        m = re.match(r"\s*([A-Za-z]{3})\b", currency)
        currency = m.group(1).upper() if m else "KES"

        invoice = Invoice(
            invoice_number=_next_invoice_number(db),
            sample_id=sample.id,
            customer_id=cust_id,
            contract_id=payload.contract_id,
            items=inv_items,
            subtotal=0,
            vat_rate=vat_rate,
            vat_amount=0,
            total=0,
            currency=currency,
            created_by=current_user.id,
        )
        db.add(invoice)
    except Exception as exc:
        # Invoice creation is non-critical — log and continue
        print(f"[LIMS] Warning: could not auto-create invoice for sample {sample_code}: {exc}")

    # Auto-generate a draft report for this sample so it shows up under Reports immediately,
    # matching the preview already available under Samples.
    try:
        from app.models.report import Report, ReportType
        from app.routers.reports import _next_report_number

        report_cust_id = sample.customer_id
        if not report_cust_id and payload.contract_id:
            c = db.query(Contract).filter(Contract.id == payload.contract_id).first()
            report_cust_id = c.customer_id if c else None

        report = Report(
            report_number=_next_report_number(db),
            contract_id=payload.contract_id,
            customer_id=report_cust_id,
            report_type=ReportType.test_report,
            content={
                "sample_id": sample.id,
                "report_title": "TEST REPORT",
                "overall_status": "COMPLETE",
            },
        )
        db.add(report)
    except Exception as exc:
        # Report creation is non-critical — log and continue
        print(f"[LIMS] Warning: could not auto-create report for sample {sample_code}: {exc}")

    db.commit()
    db.refresh(sample)
    log_action(db, current_user.id, "CREATE_SAMPLE", "sample", str(sample.id))
    return sample


@router.get("/{sample_id}", response_model=SampleOut)
def get_sample(sample_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    sample = db.query(Sample).filter(Sample.id == sample_id).first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    ensure_can_view_sample(current_user, sample, db)
    return sample


@router.put("/{sample_id}", response_model=SampleOut)
def update_sample(
    sample_id: int,
    payload: SampleUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ensure_staff(current_user)
    sample = db.query(Sample).filter(Sample.id == sample_id).first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    update_data = payload.model_dump(exclude_unset=True)
    old_tests = list(sample.requested_test_ids or [])
    tests_changed = (
        update_data.get("requested_test_ids") is not None
        and set(update_data["requested_test_ids"]) != set(old_tests)
    )
    if tests_changed:
        _check_test_change(sample, old_tests, update_data["requested_test_ids"], db)
    _apply_discharge_schedule(update_data)
    _clean_subcontracted(update_data, sample)
    _clean_accredited(update_data, sample)
    if "contract_id" in update_data and update_data["contract_id"] is not None:
        contract = db.query(Contract).filter(Contract.id == update_data["contract_id"]).first()
        if not contract:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contract not found")
    for k, v in update_data.items():
        setattr(sample, k, v)
    if tests_changed:
        _record_test_change(sample, old_tests, current_user, db)
    db.commit()
    db.refresh(sample)
    log_action(
        db, current_user.id, "UPDATE_SAMPLE", "sample", str(sample_id),
        old_value={"requested_test_ids": old_tests} if tests_changed else None,
        new_value={"requested_test_ids": sample.requested_test_ids} if tests_changed else None,
    )
    return sample


# Changing the standard a sample is judged against is a quality decision, not data entry.
_STANDARD_CHANGE_ROLES = (UserRole.admin, UserRole.manager, UserRole.quality_manager)


@router.post("/{sample_id}/standard", response_model=StandardChangePreview)
def change_standard(
    sample_id: int,
    payload: StandardChange,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Correct the applicable standard of a sample registered under the wrong one.

    For genuine registration errors only: the results and the tests performed stay as
    they are; only the specification (header, limits, remarks, conformity comment)
    changes. An issued report is amended — reason recorded, previous version kept,
    marked [AMENDED] (ISO/IEC 17025 §7.8.8). With dry_run nothing is saved; the
    response shows what each line of the report would read."""
    from app.models.report import Report
    from app.routers.reports import _ISSUED_STATUSES, load_report_results
    from app.services.compliance import evaluate_item_remark

    if current_user.role not in _STANDARD_CHANGE_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a manager, quality manager or administrator can change a sample's standard.",
        )
    sample = db.query(Sample).filter(Sample.id == sample_id).first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    target = payload.water_type
    if target not in STANDARD_WATER_TYPES:
        raise HTTPException(status_code=400, detail="Choose a standard to apply.")

    # Items carry the limits the sample is judged against now (its corrected standard's,
    # if any); every other attribute is the tested catalog item's.
    items, result_by_item, qualifiers = load_report_results(db, sample)
    if not items:
        raise HTTPException(status_code=400, detail="This sample has no tests to judge against a standard.")
    target_items = (
        db.query(TestCatalogItem)
        .filter(TestCatalogItem.water_type == target)
        .order_by(TestCatalogItem.sort_order, TestCatalogItem.name)
        .all()
    )
    if not any(t.is_active for t in target_items):
        raise HTTPException(status_code=400, detail=f"No tests are set up in the catalog for {standard_label(target)}.")
    target_ids = {t.id for t in target_items}

    limit_ids = suggest_limit_ids(items, target_items)
    for tested_id, limit_id in (payload.limit_ids or {}).items():
        if tested_id not in limit_ids:
            raise HTTPException(status_code=400, detail=f"Test #{tested_id} is not on this sample.")
        if limit_id is not None and limit_id not in target_ids:
            raise HTTPException(status_code=400, detail=f"Test #{limit_id} is not part of {standard_label(target)}.")
        limit_ids[tested_id] = limit_id

    current = current_water_type(sample, items)
    target_by_id = {t.id: t for t in target_items}
    rows = []
    for item in items:
        result = result_by_item.get(item.id)
        value = ((result.result_value if result else None) or "").strip()
        raw = (result.raw_observations if result else None) or {}
        stored = raw.get("remarks") if isinstance(raw.get("remarks"), str) else ""
        limit_item = target_by_id.get(limit_ids[item.id]) if limit_ids[item.id] else None
        new_limit = limit_item.standard_limit if limit_item else None
        old_remark = evaluate_item_remark(item.remark_rule, item.standard_limit, value, qualifiers, stored)
        new_remark = evaluate_item_remark(item.remark_rule, new_limit, value, qualifiers, stored)
        rows.append(StandardChangeRow(
            catalog_item_id=item.id,
            name=item.name,
            result=value or None,
            old_limit=item.standard_limit or "NS",
            old_remark=old_remark.label,
            new_limit_item_id=limit_item.id if limit_item else None,
            new_limit=new_limit or "NS",
            new_remark=new_remark.label,
            new_remark_kind=new_remark.kind.value,
        ))

    report = (
        db.query(Report)
        .filter(Report.content["sample_id"].as_integer() == sample.id)
        .order_by(Report.id.desc())
        .first()
    )
    report_issued = bool(report and report.status in _ISSUED_STATUSES)

    def preview(current_type):
        return StandardChangePreview(
            current_water_type=current_type,
            water_type=target,
            target_items=[
                {"id": t.id, "name": t.name, "standard_limit": t.standard_limit}
                for t in target_items
                if t.is_active or t.id in limit_ids.values()
            ],
            rows=rows,
            report_number=report.report_number if report else None,
            report_issued=report_issued,
        )

    if payload.dry_run:
        return preview(current)

    reason = (payload.reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="Give the reason for the change — it is kept on the record.")

    # Pairing every test with itself in its own set is no correction at all: the sample
    # is back on the standard it was registered under.
    is_registered_standard = all(
        limit_ids[item.id] == item.id and item.water_type == target for item in items
    )
    new_mapping = None if is_registered_standard else {str(k): v for k, v in limit_ids.items()}
    new_water_type = None if is_registered_standard else target
    category, schedule = STANDARD_WATER_TYPES[target]
    old_category = getattr(sample.sample_category, "value", sample.sample_category)
    if (
        new_mapping == (sample.standard_limit_ids or None)
        and new_water_type == sample.standard_water_type
        and category == old_category
        and schedule == sample.waste_schedule
    ):
        raise HTTPException(status_code=400, detail="The sample is already judged against this standard.")

    before = {
        "water_type": current,
        "sample_category": old_category,
        "waste_schedule": sample.waste_schedule,
        "standard_limit_ids": sample.standard_limit_ids,
    }
    after = {
        "water_type": target,
        "sample_category": category,
        "waste_schedule": schedule,
        "standard_limit_ids": new_mapping,
    }
    sample.sample_category = SampleCategory(category)
    sample.waste_schedule = schedule
    sample.standard_water_type = new_water_type
    sample.standard_limit_ids = new_mapping
    change_text = f"Applicable standard changed from {standard_label(current)} to {standard_label(target)}"
    custody = list(sample.chain_of_custody or [])
    custody.append({
        "user_id": current_user.id,
        "action": f"{change_text}. Reason: {reason}",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    })
    sample.chain_of_custody = custody

    if report:
        content = dict(report.content or {})
        # A typed header would keep printing the old standard's name.
        content.pop("specification_title", None)
        revision = list(report.revision_history or [])
        entry = {
            "action": "amended" if report_issued else "edited",
            "user_id": current_user.id,
            "reason": f"{change_text}. {reason}",
            "standard_change": {"from": before, "to": after},
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        if report_issued:
            entry["previous_content"] = report.content
            report.status = ReportStatus.amended
        revision.append(entry)
        report.content = content
        report.revision_history = revision
        flag_modified(report, "content")
        flag_modified(report, "revision_history")

    db.commit()
    log_action(
        db, current_user.id, "CHANGE_STANDARD", "sample", str(sample_id),
        old_value=before, new_value={**after, "reason": reason},
    )
    return preview(target)


def _check_test_change(sample: Sample, old_ids: list, new_ids: list, db: Session) -> None:
    """Tests can be added or removed after registration, but not in ways that would
    rewrite what has already been released or signed off."""
    from app.models.report import Report
    from app.models.test_result import TestResult, TestStatus
    from app.routers.reports import _ISSUED_STATUSES

    if old_ids and not new_ids:
        # An empty list means "the whole catalog" on the results screen and the report.
        raise HTTPException(status_code=400, detail="A sample needs at least one test.")

    issued = (
        db.query(Report.id)
        .filter(Report.status.in_(_ISSUED_STATUSES), Report.content["sample_id"].as_integer() == sample.id)
        .first()
    )
    if issued:
        raise HTTPException(
            status_code=400,
            detail="This sample's report has been issued, so its tests can no longer be changed. Amend the report instead.",
        )

    removed = set(old_ids) - set(new_ids)
    if removed:
        validated = (
            db.query(TestCatalogItem.name)
            .join(TestResult, TestResult.catalog_item_id == TestCatalogItem.id)
            .filter(
                TestResult.sample_id == sample.id,
                TestResult.catalog_item_id.in_(removed),
                TestResult.status == TestStatus.validated,
            )
            .all()
        )
        if validated:
            names = ", ".join(name for (name,) in validated)
            raise HTTPException(
                status_code=400,
                detail=f"{names} already has a validated result and can't be removed.",
            )


def _record_test_change(sample: Sample, old_ids: list, current_user: User, db: Session) -> None:
    """Note the change on the chain of custody, and re-check completion: an added test
    reopens a completed sample, a removed one may have been all that held it open."""
    from app.routers.test_results import _maybe_complete_sample
    from app.models.sample import SampleStatus

    new_ids = list(sample.requested_test_ids or [])
    added = [i for i in new_ids if i not in old_ids]
    removed = [i for i in old_ids if i not in new_ids]
    names = {
        cid: name
        for cid, name in db.query(TestCatalogItem.id, TestCatalogItem.name).filter(
            TestCatalogItem.id.in_(added + removed)
        )
    }
    parts = []
    if added:
        parts.append("added " + ", ".join(names.get(i, f"#{i}") for i in added))
    if removed:
        parts.append("removed " + ", ".join(names.get(i, f"#{i}") for i in removed))
    custody = list(sample.chain_of_custody or [])
    custody.append({
        "user_id": current_user.id,
        "action": "Tests changed: " + "; ".join(parts),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    })
    sample.chain_of_custody = custody

    if sample.status == SampleStatus.completed and added:
        sample.status = SampleStatus.in_testing
    elif sample.status == SampleStatus.in_testing:
        _maybe_complete_sample(sample, db)


@router.get("/{sample_id}/barcode")
def get_barcode(sample_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    sample = db.query(Sample).filter(Sample.id == sample_id).first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    ensure_can_view_sample(current_user, sample, db)
    if not sample.barcode_data:
        barcode = generate_barcode(sample.sample_code)
        sample.barcode_data = barcode
        db.commit()
    return {"sample_code": sample.sample_code, "barcode_base64": sample.barcode_data}


@router.post("/{sample_id}/custody", response_model=SampleOut)
def add_custody(
    sample_id: int,
    payload: CustodyEntry,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ensure_staff(current_user)
    sample = db.query(Sample).filter(Sample.id == sample_id).first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    custody =list(sample.chain_of_custody or [])
    custody.append(
        {
            "user_id": current_user.id,
            "action": payload.action,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
    )
    sample.chain_of_custody = custody
    db.commit()
    db.refresh(sample)
    log_action(db, current_user.id, "CUSTODY_ENTRY", "sample", str(sample_id))
    return sample
