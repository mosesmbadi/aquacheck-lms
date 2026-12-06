from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, status, Body
from sqlalchemy.orm import Session
from app.deps import get_db, get_current_user, require_role
from app.models.user import User, UserRole
from app.models.contract import Contract
from app.models.sample import Sample, SampleStatus
from app.models.test_result import TestResult, TestStatus
from app.models.test_catalog import TestCatalogItem
from app.models.result_qualifier import ResultQualifier, QualifierKind
from app.schemas.test_result import TestResultCreate, TestResultUpdate, TestResultOut, UncertaintyResult, BulkResultCreate
from app.services.access import customer_can_see_results, ensure_staff, is_customer
from app.services.audit import log_action
from app.services.compliance import RemarkKind, evaluate_item_remark
from app.services.standards import apply_standard
from app.services.uncertainty import calculate_uncertainty
from app.routers.inventory import deduct_reagents_for_test_result

router = APIRouter(prefix="/test-results", tags=["Test Results"])


def _validation_blocker(tr: TestResult, db: Session) -> Optional[str]:
    """Why this result can't be validated yet, or None.

    Evaluates the remark the way the printed report does (reports._result_sections), so
    a validated result never reaches a report with a "—" where its conformity statement
    should be (ISO/IEC 17025 §7.8.6)."""
    if not tr.catalog_item_id:
        return None  # legacy method-based result; no catalog limit to evaluate against
    catalog = db.query(TestCatalogItem).filter(TestCatalogItem.id == tr.catalog_item_id).first()
    if not catalog:
        return None
    # The limits the report applies, i.e. the corrected standard's if it was changed.
    catalog = apply_standard(db, tr.sample, [catalog])[0]
    raw = tr.raw_observations or {}
    if catalog.remark_rule != "manual" and (raw.get("remarks") or raw.get("compliance")):
        return None  # a stored remark overrides the derived one on the report
    specification = (
        raw.get("specification") or raw.get("standard_limit") or raw.get("limit")
        or catalog.standard_limit or "—"
    )
    qualifiers = db.query(ResultQualifier).all()
    remark = evaluate_item_remark(
        catalog.remark_rule, specification, tr.result_value, qualifiers,
        raw.get("remarks"), raw.get("who_limit") or catalog.who_limit,
    )
    if remark.kind == RemarkKind.not_tested:
        return f"{catalog.name}: no result has been entered."
    if remark.kind != RemarkKind.indeterminate:
        return None
    if catalog.remark_rule == "manual":
        return f"{catalog.name}: enter the remark before validating."
    codes = ", ".join(
        q.code for q in qualifiers if q.kind == QualifierKind.qualifier and q.is_active
    )
    return (
        f'{catalog.name}: the result "{tr.result_value}" can\'t be evaluated against '
        f'"{specification}". Enter a number or one of: {codes}.'
    )


def _with_remarks(raw_observations: Optional[dict], remarks: str) -> dict:
    """Copy of raw_observations with the analyst's remark set (blank clears it).
    A new dict so the plain JSON column registers the change."""
    updated = dict(raw_observations or {})
    remarks = remarks.strip()
    if remarks:
        updated["remarks"] = remarks
    else:
        updated.pop("remarks", None)
    return updated


def _maybe_complete_sample(sample: Sample, db: Session) -> None:
    """Mark sample as completed if every requested (or saved) test has a validated result."""
    # flush so the just-validated result is visible in this transaction
    db.flush()

    validated_ids = {
        tr.catalog_item_id
        for tr in db.query(TestResult).filter(
            TestResult.sample_id == sample.id,
            TestResult.status == TestStatus.validated,
            TestResult.catalog_item_id.isnot(None),
        ).all()
    }

    requested_ids: list[int] = sample.requested_test_ids or []
    if requested_ids:
        # A requested test whose catalog entry was since deleted can never get a result,
        # so it must not hold the sample in testing forever.
        existing_ids = {
            cid for (cid,) in db.query(TestCatalogItem.id).filter(TestCatalogItem.id.in_(requested_ids))
        }
        requested_ids = [rid for rid in requested_ids if rid in existing_ids]

    if requested_ids:
        # Standard path: all pre-selected tests must be validated
        if all(rid in validated_ids for rid in requested_ids):
            sample.status = SampleStatus.completed
    else:
        # Standalone/ad-hoc sample: all saved results must be validated,
        # and there must be at least one to avoid premature completion.
        all_result_ids = {
            tr.catalog_item_id
            for tr in db.query(TestResult).filter(
                TestResult.sample_id == sample.id,
                TestResult.catalog_item_id.isnot(None),
            ).all()
        }
        if all_result_ids and all_result_ids == validated_ids:
            sample.status = SampleStatus.completed


@router.get("", response_model=List[TestResultOut])
def list_test_results(
    sample_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if is_customer(current_user):
        # Customers see one sample's results at a time, and only once released on an
        # issued report — never work in progress.
        sample = db.query(Sample).filter(Sample.id == sample_id).first() if sample_id is not None else None
        if not sample or not customer_can_see_results(current_user, sample, db):
            return []
    q = db.query(TestResult)
    if sample_id is not None:
        q = q.filter(TestResult.sample_id == sample_id)
    return q.order_by(TestResult.created_at.desc()).all()


@router.post("", response_model=TestResultOut, status_code=status.HTTP_201_CREATED)
def create_test_result(
    payload: TestResultCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ensure_staff(current_user)
    sample = db.query(Sample).filter(Sample.id == payload.sample_id).first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    if not sample.contract_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Sample must be linked to a contract before testing")

    contract = db.query(Contract).filter(Contract.id == sample.contract_id).first()
    if not contract:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Sample contract not found")

    tr = TestResult(**payload.model_dump(), started_at=datetime.now(timezone.utc))
    if tr.status == TestStatus.pending:
        tr.status = TestStatus.in_progress

    if sample.status in {SampleStatus.received, SampleStatus.registered, SampleStatus.assigned}:
        sample.status = SampleStatus.in_testing

    db.add(tr)
    db.flush()
    # Auto-deduct reagents if a result value was provided on creation
    if tr.result_value and tr.catalog_item_id:
        deduct_reagents_for_test_result(db, tr.id, tr.catalog_item_id, current_user.id)
    db.commit()
    db.refresh(tr)
    log_action(db, current_user.id, "CREATE_TEST_RESULT", "test_result", str(tr.id))
    return tr


@router.get("/{result_id}", response_model=TestResultOut)
def get_test_result(result_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    tr = db.query(TestResult).filter(TestResult.id == result_id).first()
    if not tr:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test result not found")
    if is_customer(current_user):
        sample = db.query(Sample).filter(Sample.id == tr.sample_id).first()
        if not sample or not customer_can_see_results(current_user, sample, db):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test result not found")
    return tr


@router.put("/{result_id}", response_model=TestResultOut)
def update_test_result(
    result_id: int,
    payload: TestResultUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ensure_staff(current_user)
    tr = db.query(TestResult).filter(TestResult.id == result_id).first()
    if not tr:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test result not found")
    had_value = bool(tr.result_value)
    update_data = payload.model_dump(exclude_unset=True)
    if update_data.get("status") == TestStatus.validated and tr.status != TestStatus.validated:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Use the validate action to validate a result.",
        )
    # If result_value is set, mark completed
    if "result_value" in update_data and update_data["result_value"] and tr.status == TestStatus.in_progress:
        tr.status = TestStatus.completed
        tr.completed_at = datetime.now(timezone.utc)
    for k, v in update_data.items():
        setattr(tr, k, v)
    if tr.status == TestStatus.validated:
        # An edit must not leave a validated result that the report can't evaluate.
        blocker = _validation_blocker(tr, db)
        if blocker:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=blocker)
    # Deduct reagents on first-time completion (value added)
    if not had_value and tr.result_value and tr.catalog_item_id:
        deduct_reagents_for_test_result(db, tr.id, tr.catalog_item_id, current_user.id)
    db.commit()
    db.refresh(tr)
    log_action(db, current_user.id, "UPDATE_TEST_RESULT", "test_result", str(result_id))
    return tr


@router.post("/{result_id}/validate", response_model=TestResultOut)
def validate_test_result(
    result_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role(
        UserRole.admin, UserRole.quality_manager, UserRole.manager, UserRole.technician
    )),
):
    tr = db.query(TestResult).filter(TestResult.id == result_id).first()
    if not tr:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test result not found")
    if tr.status not in [TestStatus.completed, TestStatus.in_progress]:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Test must be completed before validation")
    blocker = _validation_blocker(tr, db)
    if blocker:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=blocker)
    tr.status = TestStatus.validated
    tr.validated_by = current_user.id
    tr.validated_at = datetime.now(timezone.utc)

    # Lock the sample row so concurrent validations of sibling results (e.g. "Validate All"
    # firing several requests at once) serialize instead of each missing the others' commits.
    sample = db.query(Sample).filter(Sample.id == tr.sample_id).with_for_update().first()
    if sample:
        _maybe_complete_sample(sample, db)

    db.commit()
    db.refresh(tr)
    log_action(db, current_user.id, "VALIDATE_TEST_RESULT", "test_result", str(result_id))
    return tr


@router.post("/samples/{sample_id}/check-completion", response_model=dict)
def check_sample_completion(
    sample_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role(
        UserRole.admin, UserRole.quality_manager, UserRole.manager, UserRole.technician
    )),
):
    """Re-run the completion check. Completion is otherwise only evaluated when a result
    is saved or validated, so a sample whose blocker was removed some other way (e.g. a
    requested test deleted from the catalog) has nothing left to trigger it."""
    sample = db.query(Sample).filter(Sample.id == sample_id).with_for_update().first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")
    before = sample.status
    if before == SampleStatus.in_testing:
        _maybe_complete_sample(sample, db)
    db.commit()
    if sample.status != before:
        log_action(db, current_user.id, "COMPLETE_SAMPLE", "sample", str(sample_id))
    return {"status": sample.status.value}


@router.post("/{result_id}/calculate-uncertainty", response_model=UncertaintyResult)
def calc_uncertainty(
    result_id: int,
    values: List[float] = Body(..., embed=True),
    coverage_factor: float = Body(2.0, embed=True),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ensure_staff(current_user)
    tr = db.query(TestResult).filter(TestResult.id == result_id).first()
    if not tr:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test result not found")
    result = calculate_uncertainty(values, coverage_factor)
    # Store in the test result
    tr.uncertainty_value = result["expanded_uncertainty"]
    tr.uncertainty_unit = tr.result_unit or ""
    db.commit()
    return UncertaintyResult(**result)


@router.post("/bulk", response_model=List[TestResultOut])
def bulk_upsert_results(
    payload: BulkResultCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create or update test results for a sample in bulk (one row per catalog item)."""
    ensure_staff(current_user)
    sample =db.query(Sample).filter(Sample.id == payload.sample_id).with_for_update().first()
    if not sample:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sample not found")

    # Index existing results by catalog_item_id for this sample
    existing = (
        db.query(TestResult)
        .filter(TestResult.sample_id == payload.sample_id, TestResult.catalog_item_id.isnot(None))
        .all()
    )
    by_catalog = {tr.catalog_item_id: tr for tr in existing}

    results: list[TestResult] = []
    newly_completed: list[TestResult] = []  # for reagent deduction
    now = datetime.now(timezone.utc)

    for row in payload.rows:
        # Skip rows with no result entered
        if not row.result_value:
            continue

        catalog = db.query(TestCatalogItem).filter(TestCatalogItem.id == row.catalog_item_id).first()
        unit = catalog.unit if catalog else ""

        if row.catalog_item_id in by_catalog:
            # Update existing
            tr = by_catalog[row.catalog_item_id]
            had_value = bool(tr.result_value)
            tr.result_value = row.result_value
            tr.result_unit = unit
            tr.notes = row.notes or tr.notes
            if row.remarks is not None:
                tr.raw_observations = _with_remarks(tr.raw_observations, row.remarks)
            if tr.status == TestStatus.pending or tr.status == TestStatus.in_progress:
                tr.status = TestStatus.completed
                tr.completed_at = now
            if not had_value and tr.result_value:
                newly_completed.append(tr)
        else:
            # Create new
            tr = TestResult(
                sample_id=payload.sample_id,
                catalog_item_id=row.catalog_item_id,
                result_value=row.result_value,
                result_unit=unit,
                notes=row.notes,
                raw_observations=_with_remarks({}, row.remarks) if row.remarks is not None else {},
                status=TestStatus.completed if row.result_value else TestStatus.in_progress,
                started_at=now,
                completed_at=now if row.result_value else None,
            )
            db.add(tr)
            if row.result_value:
                newly_completed.append(tr)
        results.append(tr)

    # Update sample status to in_testing if not already further along
    if results and sample.status in {
        SampleStatus.received, SampleStatus.registered, SampleStatus.assigned
    }:
        sample.status = SampleStatus.in_testing

    # Auto-complete sample if all requested tests happen to be validated already
    _maybe_complete_sample(sample, db)

    # Flush so new TestResult rows get IDs, then auto-deduct reagents
    db.flush()
    for tr in newly_completed:
        if tr.catalog_item_id and tr.id:
            deduct_reagents_for_test_result(db, tr.id, tr.catalog_item_id, current_user.id)

    db.commit()
    for tr in results:
        db.refresh(tr)

    log_action(db, current_user.id, "BULK_RESULTS", "sample", str(payload.sample_id))
    return results
