from datetime import datetime, date
from typing import Optional, List, Any, Dict
from pydantic import BaseModel, Field, field_validator
from app.models.sample import SampleStatus, SampleCategory


class SampleBase(BaseModel):
    customer_id: Optional[int] = None
    contract_id: Optional[int] = Field(None, gt=0)
    physical_sample_id: Optional[str] = None
    description: Optional[str] = None
    notes: Optional[str] = None
    contact_person: Optional[str] = None
    submitted_by: Optional[str] = None
    sampled_by: Optional[int] = None
    sample_type: Optional[str] = None
    sample_category: Optional[SampleCategory] = None
    waste_schedule: Optional[int] = None
    waste_industry_type: Optional[str] = None
    discharge_destination: Optional[str] = None
    collection_date: Optional[date] = None
    collection_location: Optional[str] = None
    gps_coordinates: Optional[str] = None
    storage_condition: Optional[str] = None
    requested_test_ids: Optional[List[int]] = Field(default_factory=list)
    subcontracted_test_ids: Optional[List[int]] = Field(default_factory=list)
    subcontractor_name: Optional[str] = None
    accredited_test_ids: Optional[List[int]] = None

    @field_validator("contract_id", "sampled_by", mode="before")
    @classmethod
    def normalize_contract_id(cls, value):
        if value in ("", 0, "0"):
            return None
        return value


class SampleCreate(SampleBase):
    pass


class SampleUpdate(BaseModel):
    contract_id: Optional[int] = Field(None, gt=0)
    physical_sample_id: Optional[str] = None
    description: Optional[str] = None
    notes: Optional[str] = None
    contact_person: Optional[str] = None
    submitted_by: Optional[str] = None
    sampled_by: Optional[int] = None
    sample_type: Optional[str] = None
    sample_category: Optional[SampleCategory] = None
    waste_schedule: Optional[int] = None
    waste_industry_type: Optional[str] = None
    discharge_destination: Optional[str] = None
    collection_date: Optional[date] = None
    collection_location: Optional[str] = None
    gps_coordinates: Optional[str] = None
    storage_condition: Optional[str] = None
    status: Optional[SampleStatus] = None
    disposal_date: Optional[date] = None
    disposal_method: Optional[str] = None
    requested_test_ids: Optional[List[int]] = None
    subcontracted_test_ids: Optional[List[int]] = None
    subcontractor_name: Optional[str] = None
    accredited_test_ids: Optional[List[int]] = None

    @field_validator("contract_id", "sampled_by", mode="before")
    @classmethod
    def normalize_contract_id(cls, value):
        if value in ("", 0, "0"):
            return None
        return value


class CustodyEntry(BaseModel):
    action: str


class StandardChange(BaseModel):
    """Correct the standard a sample is judged against (a genuine registration error)."""
    water_type: str
    #: Tested catalog id → catalog id of the target set whose limits apply (null: none).
    #: Omitted tests are paired with the same-named test of the target set.
    limit_ids: Optional[Dict[int, Optional[int]]] = None
    reason: Optional[str] = None
    #: Only work out what would change; nothing is saved.
    dry_run: bool = False


class StandardChangeRow(BaseModel):
    catalog_item_id: int
    name: str
    result: Optional[str] = None
    old_limit: Optional[str] = None
    old_remark: str
    new_limit_item_id: Optional[int] = None
    new_limit: Optional[str] = None
    new_remark: str
    new_remark_kind: str


class StandardChangePreview(BaseModel):
    current_water_type: Optional[str] = None
    water_type: str
    #: Active tests of the target set, to pair an unmatched test by hand.
    target_items: List[Dict[str, Any]]
    rows: List[StandardChangeRow]
    report_number: Optional[str] = None
    report_issued: bool = False


class SampleOut(SampleBase):
    id: int
    sample_code: str
    received_by: Optional[int] = None
    received_at: datetime
    status: SampleStatus
    barcode_data: Optional[str] = None
    disposal_date: Optional[date] = None
    disposal_method: Optional[str] = None
    chain_of_custody: Optional[List[Any]] = []
    requested_test_ids: Optional[List[int]] = Field(default_factory=list)
    subcontracted_test_ids: Optional[List[int]] = Field(default_factory=list)
    notes: Optional[str] = None
    contact_person: Optional[str] = None
    submitted_by: Optional[str] = None
    sampled_by_name: Optional[str] = None
    standard_water_type: Optional[str] = None
    standard_limit_ids: Optional[Dict[str, Optional[int]]] = None
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}
