import axios, { AxiosInstance } from "axios";
import { getToken, logout } from "./auth";
import type {
  User, UserRole, ReportSignatories, Customer, Contract, Sample, TestResult,
  Equipment, CalibrationRecord, Report, Complaint, Nonconformity, AuditLog,
  PaginatedResponse, LoginResponse, QualityDashboard, TestCatalogItem, TestCategory,
  Method, Document, DocumentCategory, Quotation, QuotationItem,
  InventoryItem, InventoryTransaction, InventoryStats, InventoryCategory,
  TestReagentUsage, CsvImportResult, Invoice, StandardChangePreview, WaterType,
} from "./types";

const baseApiUrl = process.env.NEXT_PUBLIC_API_URL ??
  (typeof window !== "undefined"
    ? `${window.location.protocol}//${window.location.hostname}:8088`
    : "http://localhost:8088");
const BASE_URL = `${baseApiUrl}/api/v1`;

const api: AxiosInstance = axios.create({ baseURL: BASE_URL });

// ── Request interceptor: attach bearer token ──────────────────────────────────
api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ── Response interceptor: handle 401 ─────────────────────────────────────────
api.interceptors.response.use(
  (res) => res,
  (error) => {
    if (error.response?.status === 401) {
      logout();
    }
    return Promise.reject(error);
  }
);

export default api;

// ─── Auth ─────────────────────────────────────────────────────────────────────
export const authApi = {
  login: (email: string, password: string) =>
    api.post<LoginResponse>("/auth/login", { email, password }),
  me: () => api.get<User>("/auth/me"),
  register: (data: { email: string; password: string; full_name: string; role: UserRole; customer_id?: number; is_contact_person?: boolean }) =>
    api.post<User>("/auth/register", data),
};

// ─── Users ────────────────────────────────────────────────────────────────────
export const usersApi = {
  list: () => api.get<User[]>("/users"),
  get: (id: number) => api.get<User>(`/users/${id}`),
  update: (id: number, data: Partial<User & { password: string }>) =>
    api.put<User>(`/users/${id}`, data),
  delete: (id: number) => api.delete(`/users/${id}`),
  reportSignatories: () => api.get<ReportSignatories>("/users/report-signatories"),
  setReportSignatories: (data: { authorizer_id: number | null; analyst_id: number | null }) =>
    api.put<ReportSignatories>("/users/report-signatories", data),
};

// ─── Admin ────────────────────────────────────────────────────────────────────
export const adminApi = {
  /** Creates a fresh database dump on the server and downloads it. */
  downloadBackup: async () => {
    const res = await api.post("/admin/backup", null, { responseType: "blob", timeout: 0 });
    const disposition: string = res.headers["content-disposition"] ?? "";
    const match = disposition.match(/filename="?([^";]+)"?/);
    const filename = match?.[1] ?? `aquacheck_backup_${new Date().toISOString().slice(0, 10)}.sql.gz`;
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/gzip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    window.URL.revokeObjectURL(url);
  },
};

// ─── Customers ────────────────────────────────────────────────────────────────
export const customersApi = {
  list: () => api.get<Customer[]>("/customers"),
  get: (id: number) => api.get<Customer>(`/customers/${id}`),
  create: (data: Partial<Customer>) => api.post<Customer>("/customers", data),
  update: (id: number, data: Partial<Customer>) => api.put<Customer>(`/customers/${id}`, data),
  delete: (id: number) => api.delete(`/customers/${id}`),
};

// ─── Contracts ────────────────────────────────────────────────────────────────
export const contractsApi = {
  list: () => api.get<Contract[]>("/contracts"),
  get: (id: number) => api.get<Contract>(`/contracts/${id}`),
  create: (data: Partial<Contract>) => api.post<Contract>("/contracts", data),
  update: (id: number, data: Partial<Contract>) => api.put<Contract>(`/contracts/${id}`, data),
  review: (id: number) => api.post<Contract>(`/contracts/${id}/review`),
  approve: (id: number) => api.post<Contract>(`/contracts/${id}/approve`),
};

// ─── Samples ──────────────────────────────────────────────────────────────────
export const samplesApi = {
  list: () => api.get<Sample[]>("/samples"),
  get: (id: number) => api.get<Sample>(`/samples/${id}`),
  create: (data: Partial<Sample>) => api.post<Sample>("/samples", data),
  update: (id: number, data: Partial<Sample>) => api.put<Sample>(`/samples/${id}`, data),
  barcode: (id: number) => api.get<{ sample_code: string; barcode_base64: string }>(`/samples/${id}/barcode`),
  addCustody: (id: number, action: string) =>
    api.post<Sample>(`/samples/${id}/custody`, { action }),
  /** Correct the applicable standard (registration errors only); dry_run only previews. */
  changeStandard: (
    id: number,
    data: { water_type: WaterType; limit_ids?: Record<number, number | null>; reason?: string; dry_run?: boolean },
  ) => api.post<StandardChangePreview>(`/samples/${id}/standard`, data),
};

// ─── Test Results ─────────────────────────────────────────────────────────────
export const testResultsApi = {
  list: (params?: { sample_id?: number }) => api.get<TestResult[]>("/test-results", { params }),
  get: (id: number) => api.get<TestResult>(`/test-results/${id}`),
  create: (data: Partial<TestResult>) => api.post<TestResult>("/test-results", data),
  update: (id: number, data: Partial<TestResult>) => api.put<TestResult>(`/test-results/${id}`, data),
  validate: (id: number) => api.post<TestResult>(`/test-results/${id}/validate`),
  bulkSave: (data: { sample_id: number; rows: { catalog_item_id: number; result_value?: string; notes?: string; remarks?: string }[] }) =>
    api.post<TestResult[]>("/test-results/bulk", data),
  checkSampleCompletion: (sampleId: number) =>
    api.post<{ status: string }>(`/test-results/samples/${sampleId}/check-completion`),
  calculateUncertainty: (id: number, values: number[], coverage_factor = 2.0) =>
    api.post(`/test-results/${id}/calculate-uncertainty`, { values, coverage_factor }),
};

// ─── Methods ──────────────────────────────────────────────────────────────────
export const methodsApi = {
  list: () => api.get<Method[]>("/methods"),
  get: (id: number) => api.get<Method>(`/methods/${id}`),
  create: (data: Partial<Method>) => api.post<Method>("/methods", data),
  validate: (id: number) => api.post<Method>(`/methods/${id}/validate`),
};

// ─── Equipment ────────────────────────────────────────────────────────────────
export const equipmentApi = {
  list: () => api.get<Equipment[]>("/equipment"),
  get: (id: number) => api.get<Equipment>(`/equipment/${id}`),
  create: (data: Partial<Equipment>) => api.post<Equipment>("/equipment", data),
  update: (id: number, data: Partial<Equipment>) => api.put<Equipment>(`/equipment/${id}`, data),
  calibrationDue: () => api.get<Equipment[]>("/equipment/calibration-due"),
  toggleActive: (id: number) => api.post<Equipment>(`/equipment/${id}/toggle-active`),
};

// ─── Reports ──────────────────────────────────────────────────────────────────
export const reportsApi = {
  /** include_pending (staff): also drafts whose sample results aren't all validated yet. */
  list: (params?: { include_pending?: boolean; sample_id?: number }) => api.get<Report[]>("/reports", { params }),
  get: (id: number) => api.get<Report>(`/reports/${id}`),
  create: (data: Partial<Report>) => api.post<Report>("/reports", data),
  update: (id: number, data: { content?: Report["content"]; status?: string; amendment_reason?: string }) =>
    api.put<Report>(`/reports/${id}`, data),
  issue: (id: number) => api.post<Report>(`/reports/${id}/issue`),
  pdfUrl: (id: number) => `${BASE_URL}/reports/${id}/pdf`,
  /**
   * The report PDF as a blob URL, for the in-page preview. A frame can't show the API's
   * own URL: the production proxy sends X-Frame-Options: DENY, and a blob isn't subject
   * to it. The caller revokes the URL. signers: user ids to sign this printout instead.
   */
  previewBlobUrl: (id: number, signers?: number[]): Promise<string> =>
    api
      .get(`/reports/${id}/pdf`, {
        params: { signers: signers?.length ? signers.join(",") : undefined },
        responseType: "blob",
      })
      .then((res) => window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }))),
  /**
   * A temporary link to the report PDF for opening it in its own tab. A real URL rather
   * than a blob, so saving it from the browser's viewer names the file after the report
   * instead of a random id. signers: user ids to sign this printout instead.
   */
  pdfLink: (id: number, signers?: number[]) =>
    api
      .post<{ path: string }>(`/reports/${id}/pdf-link`, null, {
        params: { signers: signers?.length ? signers.join(",") : undefined },
      })
      .then((res) => `${BASE_URL}${res.data.path}`),
  /** Saves the report PDF under the name the API gives it (the sample code). */
  downloadPdf: async (id: number, signers?: number[]) => {
    const res = await api.get(`/reports/${id}/pdf`, {
      params: { signers: signers?.length ? signers.join(",") : undefined },
      responseType: "blob",
    });
    const disposition: string = res.headers["content-disposition"] ?? "";
    const match = disposition.match(/filename="?([^";]+)"?/);
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = match?.[1] ?? `report-${id}.pdf`;
    a.click();
    window.URL.revokeObjectURL(url);
  },
};

// ─── Complaints ───────────────────────────────────────────────────────────────
export const complaintsApi = {
  list: () => api.get<Complaint[]>("/complaints"),
  get: (id: number) => api.get<Complaint>(`/complaints/${id}`),
  create: (data: Partial<Complaint>) => api.post<Complaint>("/complaints", data),
  update: (id: number, data: Partial<Complaint>) => api.put<Complaint>(`/complaints/${id}`, data),
  investigate: (id: number) => api.post<Complaint>(`/complaints/${id}/investigate`),
  close: (id: number, corrective_action?: string) =>
    api.post<Complaint>(`/complaints/${id}/close`, { corrective_action: corrective_action || null }),
};

// ─── Nonconformities ──────────────────────────────────────────────────────────
export const ncApi = {
  list: () => api.get<Nonconformity[]>("/nonconformities"),
  get: (id: number) => api.get<Nonconformity>(`/nonconformities/${id}`),
  create: (data: Partial<Nonconformity>) => api.post<Nonconformity>("/nonconformities", data),
  update: (id: number, data: Partial<Nonconformity>) =>
    api.put<Nonconformity>(`/nonconformities/${id}`, data),
  suspend: (id: number) => api.post<Nonconformity>(`/nonconformities/${id}/suspend`),
  close: (id: number) => api.post<Nonconformity>(`/nonconformities/${id}/close`),
};

// ─── Quality ──────────────────────────────────────────────────────────────────
export const qualityApi = {
  dashboard: () => api.get<QualityDashboard>("/quality/dashboard"),
  auditLogs: (params?: { skip?: number; limit?: number; resource_type?: string }) =>
    api.get<PaginatedResponse<AuditLog>>("/quality/audit-logs", { params }),
};

// ─── Documents (SOPs & Master Lists) ─────────────────────────────────────────
export const documentsApi = {
  list: (category?: DocumentCategory) =>
    api.get<Document[]>("/documents", { params: category ? { category } : undefined }),
  get: (id: number) => api.get<Document>(`/documents/${id}`),
  create: (data: {
    code: string;
    title: string;
    category: DocumentCategory;
    version?: string;
    status?: string;
    effective_date?: string;
    description?: string;
    content?: { heading: string; body: string }[];
  }) => api.post<Document>("/documents", data),
  update: (id: number, data: Partial<Document>) => api.put<Document>(`/documents/${id}`, data),
  delete: (id: number) => api.delete(`/documents/${id}`),
  removeFile: (id: number) => api.delete<Document>(`/documents/${id}/upload`),
  uploadFile: (id: number, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return api.post<Document>(`/documents/${id}/upload`, fd, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
  /** Fetch the generated PDF as a blob URL for iframe preview. */
  previewBlobUrl: (id: number): Promise<string> =>
    api.get(`/documents/${id}/pdf`, { responseType: "blob" }).then((res) =>
      window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }))
    ),
  /** Trigger a file-download of the generated PDF. */
  downloadPdf: (id: number, code: string, version: string) =>
    api
      .get(`/documents/${id}/pdf`, { params: { download: true }, responseType: "blob" })
      .then((res) => {
        const url = window.URL.createObjectURL(new Blob([res.data]));
        const a = document.createElement("a");
        a.href = url;
        a.download = `${code}_v${version}.pdf`;
        a.click();
        window.URL.revokeObjectURL(url);
      }),
};

// ─── Inventory ────────────────────────────────────────────────────────────────
export const inventoryApi = {
  list: (params?: { category?: InventoryCategory; search?: string; active_only?: boolean }) =>
    api.get<InventoryItem[]>("/inventory", { params }),
  get: (id: number) => api.get<InventoryItem>(`/inventory/${id}`),
  create: (data: Partial<InventoryItem> & { opening_stock?: number; received_date?: string }) =>
    api.post<InventoryItem>("/inventory", data),
  update: (id: number, data: Partial<InventoryItem>) =>
    api.put<InventoryItem>(`/inventory/${id}`, data),
  delete: (id: number) => api.delete(`/inventory/${id}`),
  stats: () => api.get<InventoryStats>("/inventory/stats"),
  lowStock: () => api.get<InventoryItem[]>("/inventory/low-stock"),
  transactions: (itemId: number) =>
    api.get<InventoryTransaction[]>(`/inventory/${itemId}/transactions`),
  recentTransactions: (limit = 50) =>
    api.get<InventoryTransaction[]>("/inventory/transactions/recent", { params: { limit } }),
  addTransaction: (data: Partial<InventoryTransaction>) =>
    api.post<InventoryTransaction>("/inventory/transactions", data),

  // Test-reagent usage mapping
  listUsage: (params?: { catalog_item_id?: number; inventory_item_id?: number }) =>
    api.get<TestReagentUsage[]>("/inventory/test-usage", { params }),
  createUsage: (data: {
    catalog_item_id: number;
    inventory_item_id: number;
    quantity_per_test: number;
    notes?: string;
  }) => api.post<TestReagentUsage>("/inventory/test-usage", data),
  deleteUsage: (id: number) => api.delete(`/inventory/test-usage/${id}`),

  // CSV export
  exportItemsUrl: () => `${BASE_URL}/inventory/export/items.csv`,
  exportTransactionsUrl: () => `${BASE_URL}/inventory/export/transactions.csv`,
  exportTemplateUrl: () => `${BASE_URL}/inventory/export/template.csv`,

  downloadCsv: async (endpoint: string, filename: string) => {
    const res = await api.get(endpoint, { responseType: "blob" });
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    window.URL.revokeObjectURL(url);
  },

  // CSV import
  importItems: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api.post<CsvImportResult>("/inventory/import/items", form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
};

// ─── Quotations ───────────────────────────────────────────────────────────────
export const quotationsApi = {
  list: () => api.get<Quotation[]>("/quotations"),
  get: (id: number) => api.get<Quotation>(`/quotations/${id}`),
  create: (data: {
    customer_id: number;
    quotation_type?: string;
    items: QuotationItem[];
    vat_rate?: number;
    currency?: string;
    valid_until?: string;
    notes?: string;
    terms?: string;
  }) => api.post<Quotation>("/quotations", data),
  update: (
    id: number,
    data: Partial<{
      quote_number: string;
      items: QuotationItem[];
      vat_rate: number;
      currency: string;
      valid_until: string;
      notes: string;
      terms: string;
      status: string;
    }>
  ) => api.put<Quotation>(`/quotations/${id}`, data),
  delete: (id: number) => api.delete(`/quotations/${id}`),
  send: (id: number, data: { to?: string[]; subject?: string; message?: string }) =>
    api.post<Quotation>(`/quotations/${id}/send`, data),
  pdfUrl: (id: number) => `${BASE_URL}/quotations/${id}/pdf`,
  downloadPdf: async (id: number, quoteNumber: string) => {
    const res = await api.get(`/quotations/${id}/pdf`, { responseType: "blob" });
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${quoteNumber.replace(/\//g, "_")}.pdf`;
    a.click();
    window.URL.revokeObjectURL(url);
  },
};

// ─── Test Packages ────────────────────────────────────────────────────────────
export const testPackagesApi = {
  list: (active_only = true) =>
    api.get<import("./types").TestPackage[]>("/test-packages", { params: { active_only } }),
  create: (data: {
    name: string;
    description?: string;
    price: number;
    catalog_item_ids: number[];
  }) => api.post<import("./types").TestPackage>("/test-packages", data),
  update: (
    id: number,
    data: Partial<{ name: string; description: string; price: number; catalog_item_ids: number[]; is_active: boolean }>
  ) => api.put<import("./types").TestPackage>(`/test-packages/${id}`, data),
  delete: (id: number) => api.delete(`/test-packages/${id}`),
};

// ─── Test Catalog ─────────────────────────────────────────────────────────────
export const testCatalogApi = {
  list: (params?: { category?: TestCategory; water_type?: string; active_only?: boolean }) =>
    api.get<TestCatalogItem[]>("/test-catalog", { params }),
  create: (data: Partial<TestCatalogItem>) => api.post<TestCatalogItem>("/test-catalog", data),
  update: (id: number, data: Partial<TestCatalogItem>) =>
    api.put<TestCatalogItem>(`/test-catalog/${id}`, data),
  delete: (id: number) => api.delete(`/test-catalog/${id}`),
  move: (id: number, direction: "up" | "down") =>
    api.post<{ moved: boolean }>(`/test-catalog/${id}/move`, { direction }),
  seed: () => api.post<{ added: number; message: string }>("/test-catalog/seed"),
  industryTypes: () =>
    api.get<{ value: string; label: string }[]>("/test-catalog/industry-types"),
  suggested: (industry_type: string, discharge_destination: string) =>
    api.get<TestCatalogItem[]>("/test-catalog/suggested", {
      params: { industry_type, discharge_destination },
    }),
};

// ─── Result Qualifiers ────────────────────────────────────────────────────────
export const resultQualifiersApi = {
  list: (params?: { kind?: import("./types").QualifierKind; active_only?: boolean }) =>
    api.get<import("./types").ResultQualifier[]>("/result-qualifiers", { params }),
  create: (data: Partial<import("./types").ResultQualifier>) =>
    api.post<import("./types").ResultQualifier>("/result-qualifiers", data),
  update: (id: number, data: Partial<import("./types").ResultQualifier>) =>
    api.put<import("./types").ResultQualifier>(`/result-qualifiers/${id}`, data),
  delete: (id: number) => api.delete(`/result-qualifiers/${id}`),
  seed: () => api.post<{ added: number; message: string }>("/result-qualifiers/seed"),
};

// ─── Scientific Names (italicised on the test report) ────────────────────────
export const scientificNamesApi = {
  list: () => api.get<import("./types").ScientificName[]>("/scientific-names"),
  create: (data: { term: string; is_active?: boolean }) =>
    api.post<import("./types").ScientificName>("/scientific-names", data),
  update: (id: number, data: Partial<import("./types").ScientificName>) =>
    api.put<import("./types").ScientificName>(`/scientific-names/${id}`, data),
  delete: (id: number) => api.delete(`/scientific-names/${id}`),
};

// ─── Invoices ─────────────────────────────────────────────────────────────────
export const invoicesApi = {
  list: () => api.get<Invoice[]>("/invoices"),
  get: (id: number) => api.get<Invoice>(`/invoices/${id}`),
  create: (data: Partial<Invoice>) => api.post<Invoice>("/invoices", data),
  update: (id: number, data: Partial<Invoice>) => api.put<Invoice>(`/invoices/${id}`, data),
  issue: (id: number) => api.post<Invoice>(`/invoices/${id}/issue`),
  markPaid: (id: number) => api.post<Invoice>(`/invoices/${id}/mark-paid`),
  downloadPdf: async (id: number, invoiceNumber: string) => {
    const res = await api.get(`/invoices/${id}/pdf`, { responseType: "blob" });
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${invoiceNumber.replace(/\//g, "_")}.pdf`;
    a.click();
    window.URL.revokeObjectURL(url);
  },
};

// ─── Calibration Records ──────────────────────────────────────────────────────
export const calibrationApi = {
  list: (equipmentId: number) =>
    api.get<CalibrationRecord[]>("/calibration-records", { params: { equipment_id: equipmentId } }),
  create: (form: FormData) =>
    api.post<CalibrationRecord>("/calibration-records", form, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  downloadCertUrl: (recordId: number) =>
    `${api.defaults.baseURL}/calibration-records/${recordId}/certificate`,
  delete: (recordId: number) => api.delete(`/calibration-records/${recordId}`),
};
