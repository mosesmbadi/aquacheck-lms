from datetime import datetime, timezone
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.exc import OperationalError
from sqlalchemy import text

from app.config import settings
from app.database import engine, Base, SessionLocal
from app.config import settings
from app.models import *  # noqa: F401,F403 — ensure all models are registered

from app.routers import (
    auth,
    users,
    customers,
    contracts,
    samples,
    test_results,
    equipment,
    reports,
    complaints,
    nonconformities,
    quality,
    test_catalog,
    documents,
    inventory,
    quotations,
    public,
    invoices,
)
from app.routers import calibration_records, test_packages, result_qualifiers, scientific_names
from app.routers import admin

app = FastAPI(
    title="AquaCheck LIMS API",
    description="Laboratory Information Management System for Aquacheck Laboratories Ltd. — ISO/IEC 17025 compliant.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000", "http://127.0.0.1:3000", "http://frontend:3000",
        "http://localhost:3001", "http://127.0.0.1:3001",
        "http://localhost:3002", "http://127.0.0.1:3002",
        "http://localhost:3030", "http://127.0.0.1:3030",
        "http://35.154.192.45:3002", "http://35.154.192.45:3030",
        "http://192.168.100.46:3000", "http://192.168.100.46:3001",
        "http://192.168.100.46:3002", "http://192.168.100.46:3030",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Lets the browser read the server's file name on downloads (e.g. DB backups).
    expose_headers=["Content-Disposition"],
)

API_PREFIX = "/api/v1"

for router_module in [
    auth, users, customers, contracts, samples,
    test_results, equipment, calibration_records, reports, complaints, nonconformities, quality,
    test_catalog, test_packages, documents, inventory, quotations, public, invoices,
    result_qualifiers, scientific_names, admin,
]:
    app.include_router(router_module.router, prefix=API_PREFIX)


def seed_admin(db):
    from app.models.user import User, UserRole
    from app.services.auth import get_password_hash

    admins = [
        (settings.ADMIN_EMAIL, settings.ADMIN_PASSWORD),
        (settings.ADMIN2_EMAIL, settings.ADMIN2_PASSWORD),
        (settings.ADMIN3_EMAIL, settings.ADMIN3_PASSWORD),
    ]
    for n, (admin_email, admin_password) in enumerate(admins, start=1):
        if not admin_email or not admin_password:
            continue
        existing = db.query(User).filter(User.email == admin_email).first()
        if not existing:
            db.add(User(
                email=admin_email,
                full_name="System Administrator" if n == 1 else f"System Administrator {n}",
                hashed_password=get_password_hash(admin_password),
                role=UserRole.admin,
                is_active=True,
            ))
            db.commit()
            print(f"[LIMS] Admin user created: {admin_email}")
        else:
            print(f"[LIMS] Admin user already exists: {admin_email}")


def ensure_schema_compatibility():
    with engine.begin() as connection:
        # samples.contract_id — allow standalone samples
        is_nullable = connection.execute(
            text(
                """
                SELECT is_nullable
                FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'contract_id'
                """
            )
        ).scalar()
        if is_nullable == "NO":
            connection.execute(text("ALTER TABLE samples ALTER COLUMN contract_id DROP NOT NULL"))
            print("[LIMS] Updated samples.contract_id to allow standalone samples.")

        # test_results.method_id — allow catalog-based results without a method FK
        method_nullable = connection.execute(
            text(
                """
                SELECT is_nullable
                FROM information_schema.columns
                WHERE table_name = 'test_results' AND column_name = 'method_id'
                """
            )
        ).scalar()
        if method_nullable == "NO":
            connection.execute(text("ALTER TABLE test_results ALTER COLUMN method_id DROP NOT NULL"))
            print("[LIMS] Updated test_results.method_id to allow catalog-only results.")

        # test_results.catalog_item_id — add if not present
        col_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'test_results' AND column_name = 'catalog_item_id'
                """
            )
        ).scalar()
        if not col_exists:
            connection.execute(text(
                "ALTER TABLE test_results ADD COLUMN catalog_item_id INTEGER REFERENCES test_catalog(id)"
            ))
            print("[LIMS] Added test_results.catalog_item_id column.")

        # samples.requested_test_ids — add JSONB column if not present
        rti_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'requested_test_ids'
                """
            )
        ).scalar()
        if not rti_exists:
            connection.execute(text(
                "ALTER TABLE samples ADD COLUMN requested_test_ids JSONB DEFAULT '[]'::jsonb"
            ))
            print("[LIMS] Added samples.requested_test_ids column.")

        # customers.currency — add if not present
        currency_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'customers' AND column_name = 'currency'
                """
            )
        ).scalar()
        if not currency_exists:
            connection.execute(text(
                "ALTER TABLE customers ADD COLUMN currency VARCHAR DEFAULT 'KES'"
            ))
            print("[LIMS] Added customers.currency column.")

        # documents.content — add JSON column if not present
        content_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'documents' AND column_name = 'content'
                """
            )
        ).scalar()
        if not content_exists:
            connection.execute(text(
                "ALTER TABLE documents ADD COLUMN content JSON NOT NULL DEFAULT '[]'::json"
            ))
            print("[LIMS] Added documents.content column.")

        # documents.uploaded_file — path to uploaded PDF (served directly)
        uploaded_file_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'documents' AND column_name = 'uploaded_file'
                """
            )
        ).scalar()
        if not uploaded_file_exists:
            connection.execute(text(
                "ALTER TABLE documents ADD COLUMN uploaded_file TEXT"
            ))
            print("[LIMS] Added documents.uploaded_file column.")

        # documents.deleted_at — soft-delete marker so deleted seeded docs aren't re-created
        doc_deleted_at_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'documents' AND column_name = 'deleted_at'
                """
            )
        ).scalar()
        if not doc_deleted_at_exists:
            connection.execute(text(
                "ALTER TABLE documents ADD COLUMN deleted_at TIMESTAMP WITH TIME ZONE"
            ))
            print("[LIMS] Added documents.deleted_at column.")

        # users.customer_id — link customer-role users to a customer
        user_cust_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'customer_id'
                """
            )
        ).scalar()
        if not user_cust_exists:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN customer_id INTEGER REFERENCES customers(id)"
            ))
            print("[LIMS] Added users.customer_id column.")

        # users.is_contact_person — flag whether this user is the contact person for the customer
        user_contact_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'is_contact_person'
                """
            )
        ).scalar()
        if not user_contact_exists:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN is_contact_person BOOLEAN NOT NULL DEFAULT FALSE"
            ))
            print("[LIMS] Added users.is_contact_person column.")

        # test_catalog.price — add if not present
        price_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'test_catalog' AND column_name = 'price'
                """
            )
        ).scalar()
        if not price_exists:
            connection.execute(text(
                "ALTER TABLE test_catalog ADD COLUMN price NUMERIC(12,2) NOT NULL DEFAULT 0"
            ))
            print("[LIMS] Added test_catalog.price column.")

        # test_catalog.water_type — categorise tests by sample water type
        water_type_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'test_catalog' AND column_name = 'water_type'
                """
            )
        ).scalar()
        if not water_type_exists:
            connection.execute(text(
                "ALTER TABLE test_catalog ADD COLUMN water_type VARCHAR NOT NULL DEFAULT 'dialysis_potable'"
            ))
            print("[LIMS] Added test_catalog.water_type column.")

        # samples.sample_category — dialysis / potable / waste
        sample_cat_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'sample_category'
                """
            )
        ).scalar()
        if not sample_cat_exists:
            connection.execute(text(
                "ALTER TABLE samples ADD COLUMN sample_category VARCHAR"
            ))
            print("[LIMS] Added samples.sample_category column.")

        # samples.waste_schedule — 1–6 (only for waste samples)
        waste_sched_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'waste_schedule'
                """
            )
        ).scalar()
        if not waste_sched_exists:
            connection.execute(text(
                "ALTER TABLE samples ADD COLUMN waste_schedule INTEGER"
            ))
            print("[LIMS] Added samples.waste_schedule column.")

        # samples.customer_id — associate sample directly with a customer
        sample_cust_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'customer_id'
                """
            )
        ).scalar()
        if not sample_cust_exists:
            connection.execute(text(
                "ALTER TABLE samples ADD COLUMN customer_id INTEGER REFERENCES customers(id)"
            ))
            print("[LIMS] Added samples.customer_id column.")

        # Extend documentcategory enum with new values if not present
        for new_val in ("user_guide", "forms", "external_documents"):
            exists = connection.execute(
                text(
                    "SELECT 1 FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid "
                    "WHERE t.typname = 'documentcategory' AND e.enumlabel = :val"
                ),
                {"val": new_val},
            ).scalar()
            if not exists:
                connection.execute(
                    text(f"ALTER TYPE documentcategory ADD VALUE IF NOT EXISTS '{new_val}'")
                )
                print(f"[LIMS] Added '{new_val}' to documentcategory enum.")

        # Extend samplecategory enum with packaged_drinking_water
        pdw_exists = connection.execute(
            text(
                "SELECT 1 FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid "
                "WHERE t.typname = 'samplecategory' AND e.enumlabel = 'packaged_drinking_water'"
            )
        ).scalar()
        if not pdw_exists:
            connection.execute(
                text("ALTER TYPE samplecategory ADD VALUE IF NOT EXISTS 'packaged_drinking_water'")
            )
            print("[LIMS] Added 'packaged_drinking_water' to samplecategory enum.")

        # reports.public_token — UUID for public QR code access
        pub_token_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'reports' AND column_name = 'public_token'
                """
            )
        ).scalar()
        if not pub_token_exists:
            connection.execute(text(
                "ALTER TABLE reports ADD COLUMN public_token VARCHAR UNIQUE"
            ))
            print("[LIMS] Added reports.public_token column.")

        # inventory_items.expiry_date — item-level expiry
        item_expiry_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'inventory_items' AND column_name = 'expiry_date'
                """
            )
        ).scalar()
        if not item_expiry_exists:
            connection.execute(text(
                "ALTER TABLE inventory_items ADD COLUMN expiry_date DATE"
            ))
            print("[LIMS] Added inventory_items.expiry_date column.")

        # users.job_title — display title shown on printed reports
        job_title_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'job_title'
                """
            )
        ).scalar()
        if not job_title_exists:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN job_title VARCHAR"
            ))
            print("[LIMS] Added users.job_title column.")

        # users.signature_b64 — base64-encoded PNG signature image for reports
        sig_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'signature_b64'
                """
            )
        ).scalar()
        if not sig_exists:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN signature_b64 TEXT"
            ))
            print("[LIMS] Added users.signature_b64 column.")

        # users.report_signatory — which signature block ("authorizer"/"analyst") the
        # user fills on test reports
        signatory_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'report_signatory'
                """
            )
        ).scalar()
        if not signatory_exists:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN report_signatory VARCHAR"
            ))
            print("[LIMS] Added users.report_signatory column.")

        # users.can_manage_inventory — grants a non-admin user inventory write access
        inventory_perm_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'can_manage_inventory'
                """
            )
        ).scalar()
        if not inventory_perm_exists:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN can_manage_inventory BOOLEAN NOT NULL DEFAULT FALSE"
            ))
            print("[LIMS] Added users.can_manage_inventory column.")

        # reports.contract_id — allow reports for standalone (non-contract) samples
        report_contract_nullable = connection.execute(
            text(
                """
                SELECT is_nullable
                FROM information_schema.columns
                WHERE table_name = 'reports' AND column_name = 'contract_id'
                """
            )
        ).scalar()
        if report_contract_nullable == "NO":
            connection.execute(text("ALTER TABLE reports ALTER COLUMN contract_id DROP NOT NULL"))
            print("[LIMS] Updated reports.contract_id to allow standalone reports.")

        # reports.customer_id — associate a report directly with a customer, independent of a contract
        report_cust_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'reports' AND column_name = 'customer_id'
                """
            )
        ).scalar()
        if not report_cust_exists:
            connection.execute(text(
                "ALTER TABLE reports ADD COLUMN customer_id INTEGER REFERENCES customers(id)"
            ))
            connection.execute(text(
                """
                UPDATE reports SET customer_id = contracts.customer_id
                FROM contracts
                WHERE reports.contract_id = contracts.id AND reports.customer_id IS NULL
                """
            ))
            print("[LIMS] Added reports.customer_id column and backfilled from contracts.")

        # Extend samplecategory enum with paint (paints / raw materials / plant swabs)
        paint_exists = connection.execute(
            text(
                "SELECT 1 FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid "
                "WHERE t.typname = 'samplecategory' AND e.enumlabel = 'paint'"
            )
        ).scalar()
        if not paint_exists:
            connection.execute(text("ALTER TYPE samplecategory ADD VALUE IF NOT EXISTS 'paint'"))
            print("[LIMS] Added 'paint' to samplecategory enum.")

        # Extend samplecategory enum with swimming_pool (recreational water, WHO Vol. 2)
        pool_exists = connection.execute(
            text(
                "SELECT 1 FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid "
                "WHERE t.typname = 'samplecategory' AND e.enumlabel = 'swimming_pool'"
            )
        ).scalar()
        if not pool_exists:
            connection.execute(text("ALTER TYPE samplecategory ADD VALUE IF NOT EXISTS 'swimming_pool'"))
            print("[LIMS] Added 'swimming_pool' to samplecategory enum.")

        # test_catalog.section / remark_rule / who_limit — custom report section, remark
        # logic and the WHO guideline value printed for international clients
        for column in ("section", "remark_rule", "who_limit"):
            column_exists = connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_name = 'test_catalog' AND column_name = :column"
                ),
                {"column": column},
            ).scalar()
            if not column_exists:
                connection.execute(text(f"ALTER TABLE test_catalog ADD COLUMN {column} VARCHAR"))
                print(f"[LIMS] Added test_catalog.{column} column.")

        # samples.sampled_by — user who physically collected the sample (optional)
        sampled_by_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'sampled_by'
                """
            )
        ).scalar()
        if not sampled_by_exists:
            connection.execute(text(
                "ALTER TABLE samples ADD COLUMN sampled_by INTEGER REFERENCES users(id)"
            ))
            print("[LIMS] Added samples.sampled_by column.")

        # samples.physical_sample_id — optional client/field-assigned ID tying this record to a physical sample
        physical_id_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'samples' AND column_name = 'physical_sample_id'
                """
            )
        ).scalar()
        if not physical_id_exists:
            connection.execute(text(
                "ALTER TABLE samples ADD COLUMN physical_sample_id VARCHAR"
            ))
            print("[LIMS] Added samples.physical_sample_id column.")

        # customers.report_show_who / report_hide_remarks — per-client test report layout
        # (international clients want the WHO limit column; drillers want no remarks)
        for column in ("report_show_who", "report_hide_remarks"):
            column_exists = connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_name = 'customers' AND column_name = :column"
                ),
                {"column": column},
            ).scalar()
            if not column_exists:
                connection.execute(text(
                    f"ALTER TABLE customers ADD COLUMN {column} BOOLEAN NOT NULL DEFAULT FALSE"
                ))
                print(f"[LIMS] Added customers.{column} column.")

        # test_catalog.is_accredited / default_subcontracted — "*" and "✓" marks on reports
        for column in ("is_accredited", "default_subcontracted"):
            column_exists = connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_name = 'test_catalog' AND column_name = :column"
                ),
                {"column": column},
            ).scalar()
            if not column_exists:
                connection.execute(text(
                    f"ALTER TABLE test_catalog ADD COLUMN {column} BOOLEAN NOT NULL DEFAULT FALSE"
                ))
                print(f"[LIMS] Added test_catalog.{column} column.")

        # samples.subcontracted_test_ids / subcontractor_name — tests sent to an external lab
        # samples.accredited_test_ids — per-sample "*" choice (NULL: follow the catalog)
        # samples.standard_water_type / standard_limit_ids — applicable standard corrected
        # after registration
        for column, column_type in (
            ("subcontracted_test_ids", "JSON"),
            ("subcontractor_name", "VARCHAR"),
            ("accredited_test_ids", "JSON"),
            ("standard_water_type", "VARCHAR"),
            ("standard_limit_ids", "JSON"),
        ):
            column_exists = connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_name = 'samples' AND column_name = :column"
                ),
                {"column": column},
            ).scalar()
            if not column_exists:
                connection.execute(text(f"ALTER TABLE samples ADD COLUMN {column} {column_type}"))
                print(f"[LIMS] Added samples.{column} column.")

        # invoices.po_number — client's purchase order number, printed on the invoice
        po_exists = connection.execute(
            text(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = 'invoices' AND column_name = 'po_number'
                """
            )
        ).scalar()
        if not po_exists:
            connection.execute(text("ALTER TABLE invoices ADD COLUMN po_number VARCHAR"))
            print("[LIMS] Added invoices.po_number column.")


def backfill_sample_reports():
    """One-time catch-up: every sample should have a report entry under /reports,
    just like it already gets a live preview under /samples. Samples created before
    that auto-generation was added (in samples.create_sample) never got one — create
    a draft report for each of them here."""
    from app.models.sample import Sample  # noqa: F401 (registered via app.models import *)
    from app.models.report import Report, ReportType
    from app.models.contract import Contract

    db = SessionLocal()
    try:
        rows = db.execute(
            text(
                """
                SELECT s.id, s.contract_id, s.customer_id, s.sample_code
                FROM samples s
                WHERE NOT EXISTS (
                    SELECT 1 FROM reports r WHERE (r.content ->> 'sample_id')::int = s.id
                )
                ORDER BY s.id
                """
            )
        ).fetchall()
        if not rows:
            return

        year = datetime.now(timezone.utc).year
        count = db.query(Report).filter(Report.report_number.like(f"RPT-{year}-%")).count()
        for row in rows:
            count += 1
            report_customer_id = row.customer_id
            if not report_customer_id and row.contract_id:
                contract = db.query(Contract).filter(Contract.id == row.contract_id).first()
                report_customer_id = contract.customer_id if contract else None

            db.add(Report(
                report_number=f"RPT-{year}-{str(count).zfill(5)}",
                contract_id=row.contract_id,
                customer_id=report_customer_id,
                report_type=ReportType.test_report,
                content={
                    "sample_id": row.id,
                    "report_title": "TEST REPORT",
                    "overall_status": "COMPLETE",
                },
            ))
        db.commit()
        print(f"[LIMS] Backfilled {len(rows)} draft report(s) for existing samples without one.")
    except Exception as exc:
        db.rollback()
        print(f"[LIMS] WARNING: could not backfill sample reports: {exc}")
    finally:
        db.close()


@app.on_event("startup")
def on_startup():
    try:
        Base.metadata.create_all(bind=engine)
        # Only run schema compatibility for PostgreSQL
        if "postgresql" in settings.DATABASE_URL:
            ensure_schema_compatibility()
        print("[LIMS] Database tables ensured.")
        backfill_sample_reports()
        from app.routers.calibration_records import CERT_DIR
        CERT_DIR.mkdir(parents=True, exist_ok=True)
        print(f"[LIMS] Calibration cert upload directory: {CERT_DIR}")
    except OperationalError as e:
        print(f"[LIMS] WARNING: Could not create tables: {e}")
        return

    db = SessionLocal()
    try:
        seed_admin(db)
        from app.services.signatories import seed_signatories
        seed_signatories(db)
        from app.routers.test_catalog import seed_catalog
        added = seed_catalog(db)
        if added:
            print(f"[LIMS] Seeded {added} dialysis water test catalog items.")
        else:
            print("[LIMS] Test catalog already up to date.")

        from app.routers.result_qualifiers import seed_result_qualifiers
        qual_added = seed_result_qualifiers(db)
        if qual_added:
            print(f"[LIMS] Seeded {qual_added} result qualifiers / legend abbreviations.")
        else:
            print("[LIMS] Result qualifiers already up to date.")

        from app.services.scientific_names import seed_scientific_names
        sci_added = seed_scientific_names(db)
        if sci_added:
            print(f"[LIMS] Seeded {sci_added} scientific names (printed in italics).")

        from app.services.seed_customers import seed_customers
        cust_added = seed_customers(db)
        if cust_added:
            print(f"[LIMS] Seeded {cust_added} customers from customer list.")
        else:
            print("[LIMS] Customers already up to date.")

        from app.routers.documents import seed_documents
        docs_added = seed_documents(db)
        if docs_added:
            print(f"[LIMS] Seeded {docs_added} SOPs/Master List documents.")
        else:
            print("[LIMS] Documents already up to date.")
    finally:
        db.close()


@app.get("/health")
def health():
    return {"status": "ok", "service": "AquaCheck LIMS Backend"}
