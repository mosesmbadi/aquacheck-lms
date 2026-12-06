// ─── Enums ───────────────────────────────────────────────────────────────────

export type TestCategory = "physicochemical" | "microbiological";

export type SampleCategory = "dialysis" | "potable" | "waste" | "packaged_drinking_water" | "paint" | "swimming_pool";

export type WaterType =
  | "dialysis_potable"
  | "potable"
  | "potable_natural"
  | "potable_treated"
  | "packaged_drinking_water"
  | "paint"
  | "swimming_pool"
  | "waste_1"
  | "waste_2"
  | "waste_3"
  | "waste_4"
  | "waste_5"
  | "waste_6";

export type UserRole =
  | "admin"
  | "manager"
  | "technician"
  | "quality_manager"
  | "customer"
  | "auditor";

export type ContractStatus =
  | "draft"
  | "under_review"
  | "approved"
  | "rejected"
  | "completed";

export type MethodStatus = "draft" | "validated" | "deprecated";
// Method type kept for DB compatibility — no longer exposed in UI
export interface Method {
  id: number;
  code: string;
  name: string;
  description?: string;
  standard_reference?: string;
  version: string;
  status: MethodStatus;
  created_at: string;
  updated_at: string;
}

export type SampleStatus =
  | "received"
  | "registered"
  | "assigned"
  | "in_testing"
  | "completed"
  | "archived"
  | "disposed";

export type TestStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "validated"
  | "failed";

export type EquipmentStatus =
  | "active"
  | "in_calibration"
  | "out_of_service"
  | "decommissioned";

export type CalibrationResult = "pass" | "fail" | "conditional";

export type ReportType =
  | "test_report"
  | "calibration_certificate"
  | "sampling_report"
  | "conformity_statement";

export type ReportStatus = "draft" | "under_review" | "issued" | "amended";

export type ComplaintCategory = "complaint" | "feedback";

export type ComplaintStatus =
  | "received"
  | "under_investigation"
  | "corrective_action"
  | "closed";

export type NonconformityStatus =
  | "identified"
  | "suspended"
  | "under_review"
  | "corrective_action"
  | "closed";

export type RiskLevel = "low" | "medium" | "high";

export interface TestCatalogItem {
  id: number;
  name: string;
  category: TestCategory;
  water_type: WaterType;
  unit?: string;
  method_name?: string;
  standard_limit?: string;
  /** WHO guideline value, printed only on reports for clients who ask for it. */
  who_limit?: string | null;
  description?: string;
  price?: number;
  sort_order: number;
  /** Report section heading when it isn't the category's (e.g. "SUSCEPTIBILITY TEST"). */
  section?: string | null;
  /** How the REMARKS column is filled; null/undefined means "compliance". */
  remark_rule?: RemarkRule | null;
  /** In the lab's scope of accreditation — marked "*" on reports. */
  is_accredited?: boolean;
  /** Normally sent to an external lab — pre-ticks "subcontracted" on new samples. */
  default_subcontracted?: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type RemarkRule = "compliance" | "contamination_rating" | "manual";

// ─── Result Qualifiers ────────────────────────────────────────────────────────
/** "qualifier" tokens are typed into a result box; "abbreviation" rows are legend-only. */
export type QualifierKind = "qualifier" | "abbreviation";
export type LegendScope = "all" | "waste" | "non_waste";

/** A scientific name the printed test report shows in italics wherever it appears. */
export interface ScientificName {
  id: number;
  term: string;
  is_active: boolean;
}

export interface ResultQualifier {
  id: number;
  code: string;
  label: string;
  kind: QualifierKind;
  /** Extra spellings matched case-insensitively against a result value or standard limit. */
  aliases: string[];
  /** The number the token stands for, if any (ND -> 0). */
  numeric_equivalent?: number | null;
  /** Token sits above any finite limit (TNTC). */
  exceeds_limit: boolean;
  /** Analyte was present — drives evaluation against "Not Detectable" style limits. */
  is_detected: boolean;
  legend_scope: LegendScope;
  show_in_legend: boolean;
  sort_order: number;
  is_active: boolean;
}

// ─── Quotations ───────────────────────────────────────────────────────────────
export type QuotationStatus = "draft" | "sent" | "accepted" | "rejected" | "expired";

export interface QuotationItemTest {
  id: number;
  name: string;
  category?: string;
}

export interface QuotationItem {
  catalog_item_id?: number | null;
  /** set when this line item is a package (not an individual test) */
  package_id?: number | null;
  /** catalog test IDs — used to auto-select tests on sample registration */
  included_catalog_ids?: number[];
  /** snapshot of test names at quotation creation time — rendered in detail + PDF */
  included_tests?: QuotationItemTest[];
  name: string;
  unit?: string | null;
  quantity: number;
  unit_price: number;
  total: number;
  package_name?: string | null;
}

export type QuotationType = "individual" | "package";

// ─── Test Packages ────────────────────────────────────────────────────────────

export interface TestPackageItem {
  id: number;
  catalog_item_id: number;
  catalog_item_name?: string;
  catalog_item_category?: string;
}

export interface TestPackage {
  id: number;
  name: string;
  description?: string;
  price: number;
  is_active: boolean;
  items: TestPackageItem[];
  catalog_item_ids: number[];
  created_at: string;
  updated_at: string;
}

export interface Quotation {
  id: number;
  quote_number: string;
  customer_id: number;
  customer_name?: string | null;
  quotation_type?: QuotationType;
  items: QuotationItem[];
  subtotal: number;
  vat_rate: number;
  vat_amount: number;
  total: number;
  currency: string;
  status: QuotationStatus;
  valid_until?: string | null;
  notes?: string | null;
  terms?: string | null;
  sent_to?: string | null;
  sent_at?: string | null;
  created_at: string;
  updated_at: string;
}

// ─── Models ──────────────────────────────────────────────────────────────────

export interface User {
  id: number;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  customer_id?: number;
  is_contact_person?: boolean;
  job_title?: string;
  signature_b64?: string;
  report_signatory?: "authorizer" | "analyst" | null;
  can_manage_inventory?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReportSignatories {
  authorizer?: User | null;
  analyst?: User | null;
}

/** A signatory as frozen onto a report when it is issued. */
export interface FrozenSignatory {
  user_id: number;
  name: string;
  title: string;
  signature_b64?: string | null;
}

export interface Customer {
  id: number;
  name: string;
  contact_person?: string;
  email?: string;
  phone?: string;
  address?: string;
  organization_type?: string;
  currency?: string;
  /** Test reports print a W.H.O limit column (international clients). */
  report_show_who?: boolean;
  /** Test reports leave out the REMARKS column (drillers). */
  report_hide_remarks?: boolean;
  is_active: boolean;
  created_at: string;
}

export interface Contract {
  id: number;
  contract_number: string;
  customer_id: number;
  title: string;
  scope_of_work?: string;
  requested_tests?: unknown[];
  decision_rules?: string;
  status: ContractStatus;
  reviewed_by?: number;
  approved_by?: number;
  submitted_at?: string;
  reviewed_at?: string;
  approved_at?: string;
  created_at: string;
  updated_at: string;
}

export interface Method {
  id: number;
  code: string;
  name: string;
  description?: string;
  standard_reference?: string;
  version: string;
  status: MethodStatus;
  validation_date?: string;
  performance_characteristics?: Record<string, unknown>;
  measurement_uncertainty_info?: Record<string, unknown>;
  created_by?: number;
  created_at: string;
  updated_at: string;
}

export interface Sample {
  id: number;
  sample_code: string;
  physical_sample_id?: string;
  customer_id?: number;
  contract_id?: number;
  description?: string;
  notes?: string;
  contact_person?: string;
  submitted_by?: string;
  sampled_by?: number;
  sampled_by_name?: string;
  sample_type?: string;
  sample_category?: SampleCategory;
  waste_schedule?: number;
  waste_industry_type?: string;
  discharge_destination?: string;
  collection_date?: string;
  collection_location?: string;
  gps_coordinates?: string;
  received_by?: number;
  received_at: string;
  storage_condition?: string;
  status: SampleStatus;
  barcode_data?: string;
  disposal_date?: string;
  disposal_method?: string;
  chain_of_custody?: CustodyEntry[];
  requested_test_ids?: number[];
  /** Requested tests performed by an external lab — marked "✓" on the report. */
  subcontracted_test_ids?: number[];
  subcontractor_name?: string | null;
  /** Requested tests reported as accredited — marked "*". null: follow the catalog. */
  accredited_test_ids?: number[] | null;
  /** Set only when the applicable standard was corrected after registration. */
  standard_water_type?: WaterType | null;
  /** Tested catalog id → catalog id whose limits now apply (null: no limit, NS). */
  standard_limit_ids?: Record<string, number | null> | null;
  created_at: string;
  updated_at: string;
}

export interface StandardChangeRow {
  catalog_item_id: number;
  name: string;
  result?: string | null;
  old_limit?: string | null;
  old_remark: string;
  new_limit_item_id?: number | null;
  new_limit?: string | null;
  new_remark: string;
  new_remark_kind: string;
}

export interface StandardChangePreview {
  current_water_type?: WaterType | null;
  water_type: WaterType;
  target_items: { id: number; name: string; standard_limit?: string | null }[];
  rows: StandardChangeRow[];
  report_number?: string | null;
  report_issued: boolean;
}

export interface CustodyEntry {
  user_id: number;
  action: string;
  timestamp: string;
}

export interface TestResult {
  id: number;
  sample_id: number;
  method_id: number;
  catalog_item_id?: number;
  assigned_to?: number;
  equipment_ids?: number[];
  raw_observations?: Record<string, unknown>;
  result_value?: string;
  result_unit?: string;
  uncertainty_value?: number;
  uncertainty_unit?: string;
  status: TestStatus;
  started_at?: string;
  completed_at?: string;
  validated_by?: number;
  validated_at?: string;
  notes?: string;
  amendments?: unknown[];
  created_at: string;
  updated_at: string;
}

export interface Equipment {
  id: number;
  equipment_id: string;
  name: string;
  model?: string;
  manufacturer?: string;
  serial_number?: string;
  status: EquipmentStatus;
  calibration_due_date?: string;
  last_calibration_date?: string;
  calibration_certificate_ref?: string;
  location?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CalibrationRecord {
  id: number;
  equipment_id: number;
  calibration_date: string;
  next_due_date: string;
  performed_by?: string;
  certificate_ref?: string;
  result?: CalibrationResult;
  notes?: string;
  has_certificate: boolean;
  created_by?: number;
  created_at: string;
  updated_at: string;
}

export interface Report {
  id: number;
  report_number: string;
  contract_id?: number;
  customer_id?: number;
  report_type: ReportType;
  status: ReportStatus;
  content?: {
    sample_id?: number;
    client_reference?: string;
    report_title?: string;
    overall_status?: string;
    classification?: string;
    submitted_by?: string;
    client_contact?: string;
    sampled_by?: string;
    sampling_location?: string;
    sampling_date?: string;
    received_on?: string;
    analysis_date?: string;
    report_issued_on?: string;
    sample_lab_id?: string;
    specification_title?: string;
    ns_definition?: string;
    disclaimer?: string;
    authorizer_name?: string;
    authorizer_title?: string;
    analyst_name?: string;
    analyst_title?: string;
    signatories?: { authorizer?: FrozenSignatory | null; analyst?: FrozenSignatory | null };
    result_sections?: Array<{
      title: string;
      specification_header?: string;
      rows: Array<{
        parameter: string;
        method: string;
        result: string;
        specification: string;
        remarks: string;
      }>;
    }>;
    final_comment?: string;
    sample_description?: string;
    /** Unset means the client's default; issuing the report fixes the value. */
    show_who_limits?: boolean;
    hide_remarks?: boolean;
    /** Accredited catalog ids, fixed when the report is issued (unset: live catalog). */
    accredited_test_ids?: number[];
    [key: string]: unknown;
  };
  issued_by?: number;
  issued_at?: string;
  pdf_path?: string;
  digital_signature?: string;
  public_token?: string;
  revision_history?: Array<{
    action: string;
    user_id: number;
    reason?: string;
    timestamp: string;
    previous_content?: Record<string, unknown>;
  }>;
  created_at: string;
  updated_at: string;
}

export interface Complaint {
  id: number;
  complaint_number: string;
  customer_id: number;
  contract_id?: number;
  category: ComplaintCategory;
  description: string;
  reported_by?: string;
  status: ComplaintStatus;
  received_at: string;
  investigation_notes?: string;
  corrective_action?: string;
  closed_at?: string;
  closed_by?: number;
  created_at: string;
  updated_at: string;
}

export interface Nonconformity {
  id: number;
  nc_number: string;
  related_sample_id?: number;
  related_test_id?: number;
  description: string;
  risk_level: RiskLevel;
  identified_by?: number;
  identified_at: string;
  status: NonconformityStatus;
  work_suspended: boolean;
  investigation?: string;
  corrective_action?: string;
  customer_notified: boolean;
  closed_at?: string;
  closed_by?: number;
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: number;
  user_id?: number;
  action: string;
  resource_type: string;
  resource_id?: string;
  old_value?: unknown;
  new_value?: unknown;
  ip_address?: string;
  created_at: string;
}

export interface PaginatedResponse<T> {
  total: number;
  items: T[];
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  user: User;
}

export interface QualityDashboard {
  open_nonconformities: number;
  open_ncs_by_risk: { high: number; medium: number; low: number };
  open_complaints: number;
  samples_in_testing: number;
  equipment_calibration_due: number;
}

export type DocumentCategory = "sop" | "masterlist" | "user_guide" | "forms" | "external_documents";
export type DocumentStatus = "active" | "under_review" | "superseded";

export interface DocumentSection {
  heading: string;
  body: string;
}

export interface Document {
  id: number;
  code: string;
  title: string;
  category: DocumentCategory;
  version: string;
  status: DocumentStatus;
  effective_date?: string;
  description?: string;
  content: DocumentSection[];
  uploaded_file?: string | null;
  created_at: string;
  updated_at: string;
}

// ─── Inventory ────────────────────────────────────────────────────────────────

export type InventoryCategory =
  | "reagent"
  | "standard"
  | "consumable"
  | "glassware"
  | "media"
  | "ppe"
  | "other";

export type TransactionType =
  | "receive"
  | "use"
  | "adjust"
  | "dispose"
  | "return_stock";

export interface InventoryItem {
  id: number;
  item_code: string;
  name: string;
  category: InventoryCategory;
  description?: string;
  unit: string;
  minimum_stock: number;
  current_stock: number;
  supplier?: string;
  catalog_number?: string;
  storage_location?: string;
  storage_conditions?: string;
  unit_cost?: number;
  pricing_type?: "individual" | "package";
  expiry_date?: string;
  last_received_date?: string;
  is_active: number;
  is_low_stock: boolean;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface InventoryTransaction {
  id: number;
  item_id: number;
  transaction_type: TransactionType;
  quantity: number;
  balance_after: number;
  transaction_date: string;
  lot_number?: string;
  expiry_date?: string;
  supplier?: string;
  reference?: string;
  related_sample_id?: number;
  related_test_result_id?: number;
  performed_by?: number;
  notes?: string;
  created_at: string;
  item_name?: string;
  item_code?: string;
  item_unit?: string;
}

export interface InventoryStats {
  total_items: number;
  low_stock_count: number;
  expiring_soon_count: number;
  total_value: number;
}

export interface TestReagentUsage {
  id: number;
  catalog_item_id: number;
  inventory_item_id: number;
  quantity_per_test: number;
  notes?: string;
  created_at: string;
  catalog_item_name?: string;
  inventory_item_name?: string;
  inventory_item_code?: string;
  inventory_unit?: string;
  current_stock?: number;
}

export interface CsvImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: string[];
}

// ─── Invoices ─────────────────────────────────────────────────────────────────

export type InvoiceStatus = "draft" | "issued" | "paid" | "void";

export interface InvoiceItem {
  name: string;
  quantity: number;
  unit_price: number;
  total: number;
  package_name?: string | null;
  is_package?: boolean;
}

export interface Invoice {
  id: number;
  invoice_number: string;
  sample_id?: number;
  customer_id?: number;
  contract_id?: number;
  items: InvoiceItem[];
  subtotal: number;
  vat_rate: number;
  vat_amount: number;
  total: number;
  currency: string;
  status: InvoiceStatus;
  due_date?: string;
  po_number?: string;
  notes?: string;
  created_by?: number;
  created_at: string;
  updated_at: string;
  customer_name?: string;
  sample_code?: string;
}
