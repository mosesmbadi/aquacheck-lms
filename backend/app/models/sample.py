import enum
from datetime import datetime, timezone
from sqlalchemy import Column, Integer, String, DateTime, Enum as SAEnum, ForeignKey, JSON, Text, Date
from sqlalchemy.orm import relationship
from app.database import Base


class SampleStatus(str, enum.Enum):
    received = "received"
    registered = "registered"
    assigned = "assigned"
    in_testing = "in_testing"
    completed = "completed"
    archived = "archived"
    disposed = "disposed"


class SampleCategory(str, enum.Enum):
    dialysis = "dialysis"
    potable = "potable"
    waste = "waste"
    packaged_drinking_water = "packaged_drinking_water"
    # Paints, paint raw materials and plant-area swabs (ASTM D5588 / D4300) — rated, not
    # checked against a specification.
    paint = "paint"
    # Swimming pools and similar recreational water — judged against the WHO Guidelines
    # for Safe Recreational Water Environments, Vol. 2.
    swimming_pool = "swimming_pool"


class Sample(Base):
    __tablename__ = "samples"

    id = Column(Integer, primary_key=True, index=True)
    sample_code = Column(String, unique=True, index=True, nullable=False)
    physical_sample_id = Column(String, nullable=True)
    customer_id = Column(Integer, ForeignKey("customers.id"), nullable=True, index=True)
    contract_id = Column(Integer, ForeignKey("contracts.id"), nullable=True)
    description = Column(Text, nullable=True)
    sample_type = Column(String, nullable=True)
    sample_category = Column(SAEnum(SampleCategory), nullable=True)
    waste_schedule = Column(Integer, nullable=True)
    waste_industry_type = Column(String, nullable=True)
    discharge_destination = Column(String, nullable=True)
    collection_date = Column(Date, nullable=True)
    collection_location = Column(String, nullable=True)
    gps_coordinates = Column(String, nullable=True)
    received_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    received_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    storage_condition = Column(String, nullable=True)
    status = Column(SAEnum(SampleStatus), default=SampleStatus.received, nullable=False)
    barcode_data = Column(Text, nullable=True)
    disposal_date = Column(Date, nullable=True)
    disposal_method = Column(String, nullable=True)
    chain_of_custody = Column(JSON, default=list)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
    )

    requested_test_ids = Column(JSON, default=list)
    # Requested tests performed by an external lab — marked "✓" on the report
    # (ISO/IEC 17025 §7.8.2.1). A subset of requested_test_ids.
    subcontracted_test_ids = Column(JSON, default=list)
    subcontractor_name = Column(String, nullable=True)
    # Requested tests reported as accredited — marked "*". Pre-filled from the catalog's
    # is_accredited when the sample is registered, then chosen per sample. NULL (samples
    # registered before this existed) falls back to the catalog.
    accredited_test_ids = Column(JSON, nullable=True)
    # Set only when the applicable standard was corrected after registration (a genuine
    # registration error): the catalog set whose limits now apply, and per tested catalog
    # id the catalog id whose limits apply (null: that standard sets none). Results and
    # tests are untouched. See app.services.standards.
    standard_water_type = Column(String, nullable=True)
    standard_limit_ids = Column(JSON, nullable=True)
    notes = Column(Text, nullable=True)
    contact_person = Column(String, nullable=True)
    submitted_by = Column(String, nullable=True)
    sampled_by = Column(Integer, ForeignKey("users.id"), nullable=True)

    contract = relationship("Contract", back_populates="samples")
    customer = relationship("Customer", foreign_keys=[customer_id])
    receiver = relationship("User", foreign_keys=[received_by])
    sampler = relationship("User", foreign_keys=[sampled_by])
    test_results = relationship("TestResult", back_populates="sample")
    nonconformities = relationship("Nonconformity", back_populates="related_sample")

    @property
    def sampled_by_name(self):
        return self.sampler.full_name if self.sampler else None
