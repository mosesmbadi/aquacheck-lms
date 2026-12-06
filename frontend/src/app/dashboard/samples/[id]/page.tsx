"use client";

import { Fragment, useState, useCallback, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Save, CheckCircle, Clock, FlaskConical, MapPin, Calendar, Printer, ShieldCheck, Pencil, Check, X, ChevronUp, ChevronDown, List, Scale } from "lucide-react";
import { format } from "date-fns";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { SampleStatusBadge, TestStatusBadge } from "@/components/ui/Badge";
import { samplesApi, testResultsApi, testCatalogApi, usersApi, resultQualifiersApi } from "@/lib/api";
import type { TestResult, TestCatalogItem, User, Sample, ResultQualifier } from "@/lib/types";
import { evaluateItemRemark, storedRemark, type Remark } from "@/lib/compliance";
import { reportSections } from "@/lib/reportSections";
import { invalidateInventory } from "@/lib/inventory";
import { isAccredited, parameterMark, ACCREDITED_MARK, SUBCONTRACTED_MARK } from "@/lib/parameterMarks";
import TestReportPrint from "@/components/TestReportPrint";
import { EditSampleModal } from "@/components/forms/EditSampleModal";
import { ChangeStandardModal } from "@/components/forms/ChangeStandardModal";
import { getCurrentUser } from "@/lib/auth";
import { apiErrorMessage } from "@/lib/utils";

type ResultDraft = {
  result_value: string;
  notes: string;
  /** Analyst's remark — only used by tests whose remark rule is "manual". */
  remarks: string;
};

const EMPTY_DRAFT: ResultDraft = { result_value: "", notes: "", remarks: "" };

export default function SampleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const sampleId = Number(id);
  const router = useRouter();
  const qc = useQueryClient();
  // Customers get a read-only view: no result entry, validation or signatories. The API
  // returns their results only once released on an issued report.
  const currentRole = getCurrentUser()?.role;
  const isCustomer = currentRole === "customer";
  // Correcting a sample's standard is a quality decision; the server enforces the same roles.
  const canChangeStandard = currentRole === "admin" || currentRole === "manager" || currentRole === "quality_manager";
  const [standardOpen, setStandardOpen] = useState(false);

  // Local draft state: keyed by catalog_item_id
  const [drafts, setDrafts] = useState<Record<number, ResultDraft>>({});
  const [dirty, setDirty] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [signatories, setSignatories] = useState<User[]>([]);
  const [editingPhysicalId, setEditingPhysicalId] = useState(false);
  const [physicalIdDraft, setPhysicalIdDraft] = useState("");

  const { data: sample, isLoading: sampleLoading } = useQuery({
    queryKey: ["sample", sampleId],
    queryFn: () => samplesApi.get(sampleId).then((r) => r.data),
    enabled: !!sampleId,
  });

  const { data: testResults = [], isLoading: resultsLoading } = useQuery({
    queryKey: ["test-results", { sample_id: sampleId }],
    queryFn: () => testResultsApi.list({ sample_id: sampleId }).then((r) => r.data),
    enabled: !!sampleId,
  });

  // Inactive tests too: a test requested for this sample must stay on screen after it is
  // retired from the catalog, or it can never be validated and the sample never completes.
  const { data: catalogItems = [] } = useQuery({
    queryKey: ["test-catalog", "all"],
    queryFn: () => testCatalogApi.list({ active_only: false }).then((r) => r.data),
  });

  const { data: qualifiers = [] } = useQuery<ResultQualifier[]>({
    queryKey: ["result-qualifiers"],
    queryFn: () => resultQualifiersApi.list({ active_only: true }).then((r) => r.data),
  });

  const { data: staffUsers = [] } = useQuery({
    queryKey: ["users"],
    queryFn: () => usersApi.list().then((r) => r.data.filter((u) => u.role !== "customer" && u.is_active)),
    enabled: !isCustomer,
  });

  // Build a map of catalog_item_id -> existing test result
  const resultByCatalog: Record<number, TestResult> = {};
  for (const tr of testResults) {
    if (tr.catalog_item_id) {
      resultByCatalog[tr.catalog_item_id] = tr;
    }
  }

  // Initialize drafts from existing results when data loads.
  // Condition: update a slot if it is missing OR currently empty — this handles the
  // race where catalogItems arrives before testResults and pre-fills blanks, which
  // would otherwise block a later update when testResults finally loads.
  useEffect(() => {
    if (catalogItems.length === 0) return;
    setDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of catalogItems) {
        const existing = resultByCatalog[item.id];
        if (!(item.id in next) || (!next[item.id].result_value && existing?.result_value)) {
          next[item.id] = {
            result_value: existing?.result_value || "",
            notes: existing?.notes || "",
            remarks: storedRemark(existing),
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogItems, testResults]);

  const updateDraft = useCallback((catalogId: number, field: keyof ResultDraft, value: string) => {
    setDrafts((prev) => ({
      ...prev,
      [catalogId]: { ...prev[catalogId], [field]: value },
    }));
    setDirty(true);
  }, []);

  const bulkSaveMutation = useMutation({
    mutationFn: (rows: { catalog_item_id: number; result_value?: string; notes?: string; remarks?: string }[]) =>
      testResultsApi.bulkSave({ sample_id: sampleId, rows }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["test-results", { sample_id: sampleId }] });
      qc.invalidateQueries({ queryKey: ["sample", sampleId] });
      invalidateInventory(qc); // reagents are auto-deducted for newly completed tests
      setDirty(false);
    },
  });

  const updatePhysicalIdMutation = useMutation({
    mutationFn: (physical_sample_id: string) =>
      samplesApi.update(sampleId, { physical_sample_id: physical_sample_id || null } as Partial<Sample>),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sample", sampleId] });
      qc.invalidateQueries({ queryKey: ["samples"] });
      setEditingPhysicalId(false);
    },
  });

  // Subcontracting can change after registration (e.g. an instrument goes down).
  const toggleSubcontractedMutation = useMutation({
    mutationFn: (catalogId: number) => {
      const current = sample?.subcontracted_test_ids ?? [];
      const next = current.includes(catalogId)
        ? current.filter((id) => id !== catalogId)
        : [...current, catalogId];
      return samplesApi.update(sampleId, { subcontracted_test_ids: next } as Partial<Sample>);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sample", sampleId] });
      qc.invalidateQueries({ queryKey: ["samples"] });
    },
  });

  // Accreditation is chosen per sample too. A sample registered before that existed
  // follows the catalog until its first change, which starts its own list from there.
  const toggleAccreditedMutation = useMutation({
    mutationFn: (catalogId: number) => {
      const current = Array.isArray(sample?.accredited_test_ids)
        ? sample.accredited_test_ids
        : catalogItems.filter((item) => isAccredited(item, sample)).map((item) => item.id);
      const next = current.includes(catalogId)
        ? current.filter((id) => id !== catalogId)
        : [...current, catalogId];
      return samplesApi.update(sampleId, { accredited_test_ids: next } as Partial<Sample>);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sample", sampleId] });
      qc.invalidateQueries({ queryKey: ["samples"] });
    },
  });

  // The server refuses to validate a result the report can't evaluate (e.g. an
  // unrecognised value against "Not Detectable"); its reasons are listed here.
  const [validationErrors, setValidationErrors] = useState<string[]>([]);

  const refreshAfterValidation = () => {
    qc.invalidateQueries({ queryKey: ["test-results", { sample_id: sampleId }] });
    qc.invalidateQueries({ queryKey: ["sample", sampleId] });
    qc.invalidateQueries({ queryKey: ["samples"] });
    qc.invalidateQueries({ queryKey: ["reports"] }); // a completed sample's report becomes listable
  };

  const validateMutation = useMutation({
    mutationFn: (resultId: number) => testResultsApi.validate(resultId),
    onMutate: () => setValidationErrors([]),
    onSuccess: refreshAfterValidation,
    onError: (err) => setValidationErrors([apiErrorMessage(err, "Could not validate the result.")]),
  });

  const validateAllMutation = useMutation({
    mutationFn: async (resultIds: number[]) => {
      // Sequential, not Promise.all: each validate call recomputes the sample's
      // completion status from committed results, so firing them in parallel can
      // race and leave the sample stuck (each request misses the others' commits).
      // A refused result doesn't stop the rest from being validated.
      const errors: string[] = [];
      for (const id of resultIds) {
        try {
          await testResultsApi.validate(id);
        } catch (err) {
          errors.push(apiErrorMessage(err, `Could not validate result #${id}.`));
        }
      }
      return errors;
    },
    onMutate: () => setValidationErrors([]),
    onSuccess: (errors) => {
      setValidationErrors(errors);
      refreshAfterValidation();
    },
  });

  const checkCompletionMutation = useMutation({
    mutationFn: () => testResultsApi.checkSampleCompletion(sampleId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sample", sampleId] });
      qc.invalidateQueries({ queryKey: ["samples"] });
      qc.invalidateQueries({ queryKey: ["reports"] });
    },
  });

  function toggleSignatory(user: User) {
    setSignatories((prev) =>
      prev.find((u) => u.id === user.id)
        ? prev.filter((u) => u.id !== user.id)
        : [...prev, user]
    );
  }

  const handleSaveAll = () => {
    const manualIds = new Set(catalogItems.filter((c) => c.remark_rule === "manual").map((c) => c.id));
    const rows = Object.entries(drafts)
      .filter(([, d]) => d.result_value.trim() !== "")
      .map(([catalogId, d]) => ({
        catalog_item_id: Number(catalogId),
        result_value: d.result_value.trim(),
        notes: d.notes.trim() || undefined,
        // Sent (even blank, to clear it) only for tests whose remark the analyst writes.
        remarks: manualIds.has(Number(catalogId)) ? d.remarks.trim() : undefined,
      }));
    if (rows.length > 0) {
      bulkSaveMutation.mutate(rows);
    }
  };

  // Only show tests that were requested for this sample
  const requestedIds = new Set(sample?.requested_test_ids ?? []);
  // A sample whose standard was corrected after registration is judged against the
  // corrected standard's limits — the same substitution the server makes on the report.
  const limitIds = sample?.standard_limit_ids ?? null;
  const withAppliedLimits = (item: TestCatalogItem): TestCatalogItem => {
    if (!limitIds || !(String(item.id) in limitIds)) return item;
    const limitId = limitIds[String(item.id)];
    const source = limitId != null ? catalogItems.find((c) => c.id === limitId) : undefined;
    return { ...item, standard_limit: source?.standard_limit ?? "", who_limit: source?.who_limit ?? null };
  };
  const requestedItems = (
    requestedIds.size > 0
      ? catalogItems.filter((c) => requestedIds.has(c.id))
      : catalogItems.filter((c) => c.is_active)
  ).map(withAppliedLimits);

  // Grouped the way the printed report groups them (category, or the test's own section).
  const sections = reportSections(requestedItems, sample?.sample_category);

  // Remarks come from the shared helper and the editable qualifier vocabulary, so the
  // entry screen and the printed report always agree.
  const getRemark = (item: TestCatalogItem, draft: ResultDraft): Remark =>
    evaluateItemRemark(item, draft.result_value, qualifiers, draft.remarks);

  if (sampleLoading) {
    return (
      <DashboardLayout title="Sample Details">
        <div className="flex items-center justify-center py-20 text-gray-400">Loading...</div>
      </DashboardLayout>
    );
  }

  if (!sample) {
    return (
      <DashboardLayout title="Sample Details">
        <div className="flex flex-col items-center justify-center py-20 gap-4">
          <p className="text-gray-500">Sample not found.</p>
          <Button variant="secondary" onClick={() => router.push("/dashboard/samples")}>
            <ArrowLeft className="w-4 h-4" /> Back to Samples
          </Button>
        </div>
      </DashboardLayout>
    );
  }

  const filledCount = requestedItems.filter((item) => drafts[item.id]?.result_value.trim()).length;
  // The sample completes (and its report becomes issuable) only once every test is validated.
  const validatedCount = requestedItems.filter(
    (item) => resultByCatalog[item.id]?.status === "validated"
  ).length;

  // Results that exist and are in a validatable state (completed or in_progress, not yet validated)
  const validatableResults = testResults.filter(
    (r) => r.status === "completed" || r.status === "in_progress"
  );
  const validatableCount = validatableResults.length;

  // Mirrors _maybe_complete_sample on the server, so the page can say exactly which
  // tests are holding the sample in testing.
  const validatedCatalogIds = new Set(
    testResults.filter((r) => r.status === "validated" && r.catalog_item_id).map((r) => r.catalog_item_id as number)
  );
  const catalogById = new Map(catalogItems.map((c) => [c.id, c]));
  const blockingTests: string[] = requestedIds.size > 0
    ? Array.from(requestedIds)
        .filter((id) => catalogById.has(id) && !validatedCatalogIds.has(id))
        .map((id) => {
          const item = catalogById.get(id)!;
          const result = testResults.find((r) => r.catalog_item_id === id);
          const state = !result || !result.result_value ? "no result" : "not validated";
          return `${item.name}${item.is_active ? "" : " (inactive in catalog)"} — ${state}`;
        })
    : testResults
        .filter((r) => r.catalog_item_id && r.status !== "validated")
        .map((r) => `${catalogById.get(r.catalog_item_id as number)?.name ?? `Test #${r.catalog_item_id}`} — not validated`);
  const resultsFinal = ["completed", "archived", "disposed"].includes(sample.status);
  const showCompletionNotice = !isCustomer && !resultsFinal && testResults.length > 0;

  return (
    <DashboardLayout title={`Sample ${sample.sample_code}`}>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => router.push("/dashboard/samples")}>
              <ArrowLeft className="w-4 h-4" />
            </Button>
            <div>
              <h1 className="text-xl font-bold text-gray-900 font-mono">{sample.sample_code}</h1>
              <div className="flex items-center gap-2 mt-1">
                <SampleStatusBadge status={sample.status} />
                {sample.contract_id && (
                  <span className="text-xs text-gray-500">Contract #{sample.contract_id}</span>
                )}
                {isCustomer ? (
                  sample.physical_sample_id && (
                    <span className="text-xs text-gray-500 font-mono">Physical ID: {sample.physical_sample_id}</span>
                  )
                ) : editingPhysicalId ? (
                  <span className="inline-flex items-center gap-1">
                    <input
                      autoFocus
                      value={physicalIdDraft}
                      onChange={(e) => setPhysicalIdDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") updatePhysicalIdMutation.mutate(physicalIdDraft.trim());
                        if (e.key === "Escape") setEditingPhysicalId(false);
                      }}
                      placeholder="Physical sample ID"
                      className="text-xs font-mono border border-gray-300 rounded px-1.5 py-0.5 w-36 focus:outline-none focus:ring-1 focus:ring-primary-400"
                    />
                    <button
                      onClick={() => updatePhysicalIdMutation.mutate(physicalIdDraft.trim())}
                      disabled={updatePhysicalIdMutation.isPending}
                      className="text-primary-600 hover:text-primary-800"
                      title="Save"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setEditingPhysicalId(false)}
                      className="text-gray-400 hover:text-gray-600"
                      title="Cancel"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ) : (
                  <button
                    onClick={() => { setPhysicalIdDraft(sample.physical_sample_id ?? ""); setEditingPhysicalId(true); }}
                    className="group inline-flex items-center gap-1 text-xs text-gray-500 hover:text-primary-600 font-mono"
                    title="Edit physical sample ID"
                  >
                    {sample.physical_sample_id ? `Physical ID: ${sample.physical_sample_id}` : "+ Add physical ID"}
                    <Pencil className="w-3 h-3 opacity-0 group-hover:opacity-100" />
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!isCustomer && (
              <Button variant="secondary" onClick={() => setEditOpen(true)}>
                <Pencil className="w-4 h-4" /> Edit Sample
              </Button>
            )}
            {canChangeStandard && (
              <Button variant="secondary" onClick={() => setStandardOpen(true)}>
                <Scale className="w-4 h-4" /> Change Standard
              </Button>
            )}
            {(!isCustomer || testResults.length > 0) && (
              <Button variant="secondary" onClick={() => setPrintOpen(true)}>
                <Printer className="w-4 h-4" /> {isCustomer ? "View Report" : "Print Report"}
              </Button>
            )}
            {!isCustomer && validatableCount > 0 && (
              <Button
                variant="secondary"
                onClick={() => validateAllMutation.mutate(validatableResults.map((r) => r.id))}
                loading={validateAllMutation.isPending}
              >
                <ShieldCheck className="w-4 h-4" /> Validate All ({validatableCount})
              </Button>
            )}
            {!isCustomer && (
              <Button onClick={handleSaveAll} loading={bulkSaveMutation.isPending} disabled={!dirty}>
                <Save className="w-4 h-4" /> Save Results {filledCount > 0 && `(${filledCount})`}
              </Button>
            )}
          </div>
        </div>

        {/* Sample details cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <Card>
            <CardBody>
              <div className="flex items-center gap-2 mb-3">
                <FlaskConical className="w-4 h-4 text-primary-500" />
                <h3 className="text-sm font-semibold text-gray-700">Sample Info</h3>
              </div>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-gray-500">Type</dt>
                  <dd className="font-medium text-gray-900">{sample.sample_type || "—"}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Description</dt>
                  <dd className="font-medium text-gray-900 text-right max-w-[200px] truncate">
                    {sample.description || "—"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Storage</dt>
                  <dd className="font-medium text-gray-900">{sample.storage_condition || "—"}</dd>
                </div>
              </dl>
            </CardBody>
          </Card>

          <Card>
            <CardBody>
              <div className="flex items-center gap-2 mb-3">
                <MapPin className="w-4 h-4 text-primary-500" />
                <h3 className="text-sm font-semibold text-gray-700">Collection</h3>
              </div>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-gray-500">Location</dt>
                  <dd className="font-medium text-gray-900">{sample.collection_location || "—"}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Date</dt>
                  <dd className="font-medium text-gray-900">
                    {sample.collection_date ? format(new Date(sample.collection_date), "MMM d, yyyy") : "—"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">GPS</dt>
                  <dd className="font-medium text-gray-900 text-xs">{sample.gps_coordinates || "—"}</dd>
                </div>
              </dl>
            </CardBody>
          </Card>

          <Card>
            <CardBody>
              <div className="flex items-center gap-2 mb-3">
                <Calendar className="w-4 h-4 text-primary-500" />
                <h3 className="text-sm font-semibold text-gray-700">Timeline</h3>
              </div>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-gray-500">Received</dt>
                  <dd className="font-medium text-gray-900">
                    {format(new Date(sample.received_at), "MMM d, yyyy HH:mm")}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Created</dt>
                  <dd className="font-medium text-gray-900">
                    {format(new Date(sample.created_at), "MMM d, yyyy")}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Updated</dt>
                  <dd className="font-medium text-gray-900">
                    {format(new Date(sample.updated_at), "MMM d, yyyy")}
                  </dd>
                </div>
              </dl>
            </CardBody>
          </Card>
        </div>

        {/* Chain of custody */}
        {sample.chain_of_custody && sample.chain_of_custody.length > 0 && (
          <Card>
            <CardHeader title="Chain of Custody" subtitle={`${sample.chain_of_custody.length} entries`} />
            <CardBody className="p-0">
              <div className="divide-y divide-gray-100">
                {sample.chain_of_custody.map((entry, i) => (
                  <div key={i} className="flex items-center gap-3 px-6 py-3 text-sm">
                    <Clock className="w-4 h-4 text-gray-400 flex-shrink-0" />
                    <span className="font-medium text-gray-700">{entry.action}</span>
                    <span className="text-gray-400 text-xs ml-auto">
                      {format(new Date(entry.timestamp), "MMM d, yyyy HH:mm")}
                    </span>
                  </div>
                ))}
              </div>
            </CardBody>
          </Card>
        )}

        {isCustomer && (
          <Card>
            <CardHeader title="Test Results" />
            <CardBody>
              <p className="text-sm text-gray-600">
                {testResults.length > 0
                  ? "The test report for this sample has been issued. Use View Report above, or find it under Reports."
                  : "Results will be available here once testing is complete and the test report has been issued."}
              </p>
            </CardBody>
          </Card>
        )}

        {/* ── Why the sample is still in testing ──────────────────────────── */}
        {showCompletionNotice && (
          <div className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-xl text-sm">
            <div className="flex-1">
              {blockingTests.length > 0 ? (
                <>
                  <p className="font-medium text-amber-800">
                    The sample completes and its report is released once every requested test is validated. Still outstanding:
                  </p>
                  <ul className="mt-1 text-xs text-amber-700 list-disc pl-4 space-y-0.5">
                    {blockingTests.map((t) => <li key={t}>{t}</li>)}
                  </ul>
                </>
              ) : (
                <p className="font-medium text-amber-800">
                  Every requested test is validated, but the sample hasn&apos;t been marked completed yet.
                </p>
              )}
              {checkCompletionMutation.isError && (
                <p className="mt-1 text-xs text-red-600">
                  {apiErrorMessage(checkCompletionMutation.error, "Could not re-check the sample status.")}
                </p>
              )}
            </div>
            {blockingTests.length === 0 && (
              <Button size="sm" onClick={() => checkCompletionMutation.mutate()} loading={checkCompletionMutation.isPending}>
                Re-check status
              </Button>
            )}
          </div>
        )}

        {/* ── Results Entry Table ─────────────────────────────────────────── */}
        {!isCustomer && (
        <Card>
          <CardHeader
            title="Test Results"
            subtitle={
              `${filledCount} of ${requestedItems.length} entered · ${validatedCount} validated` +
              (filledCount === requestedItems.length && validatedCount < requestedItems.length
                ? " — validate all results to complete the sample and release its report"
                : "")
            }
            action={
              <div className="flex items-center gap-2">
                {dirty && (
                  <span className="text-xs text-amber-600 font-medium">Unsaved changes</span>
                )}
                {validatableCount > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => validateAllMutation.mutate(validatableResults.map((r) => r.id))}
                    loading={validateAllMutation.isPending}
                    title={`Validate all ${validatableCount} completed result${validatableCount !== 1 ? "s" : ""} at once`}
                  >
                    <ShieldCheck className="w-4 h-4" /> Validate All ({validatableCount})
                  </Button>
                )}
                <Button size="sm" onClick={handleSaveAll} loading={bulkSaveMutation.isPending} disabled={!dirty}>
                  <Save className="w-4 h-4" /> Save All
                </Button>
              </div>
            }
          />
          <CardBody className="p-0">
            {validationErrors.length > 0 && (
              <div className="m-3 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                <p className="font-semibold mb-1">
                  {validationErrors.length === 1 ? "A result was" : `${validationErrors.length} results were`} not validated:
                </p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {validationErrors.map((e) => <li key={e}>{e}</li>)}
                </ul>
              </div>
            )}
            {/* Recognised result tokens, offered on every result box. */}
            <datalist id="result-qualifier-options">
              {qualifiers
                .filter((q) => q.kind === "qualifier" && q.is_active)
                .map((q) => <option key={q.id} value={q.code}>{q.label}</option>)}
            </datalist>
            {resultsLoading ? (
              <div className="flex items-center justify-center py-10 text-gray-400">Loading...</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm border-collapse">
                  {sections.map((section, index) => (
                    <Fragment key={section.title}>
                      <thead>
                        <tr id={sectionAnchorId(index)} className="bg-gray-700 text-white scroll-mt-4">
                          <th className="px-3 py-2 text-left text-xs font-bold uppercase tracking-wide" colSpan={6}>
                            {section.title}
                          </th>
                        </tr>
                        <tr className="bg-gray-100 border-b border-gray-300">
                          <th className={`px-3 py-2 text-left text-xs font-semibold text-gray-700 uppercase ${index === 0 ? "w-[280px]" : ""}`}>Parameter</th>
                          <th className={`px-3 py-2 text-left text-xs font-semibold text-gray-700 uppercase ${index === 0 ? "w-[220px]" : ""}`}>Method</th>
                          <th className={`px-3 py-2 text-center text-xs font-semibold text-gray-700 uppercase ${index === 0 ? "w-[120px]" : ""}`}>Results</th>
                          <th className={`px-3 py-2 text-center text-xs font-semibold text-gray-700 uppercase ${index === 0 ? "w-[130px]" : ""}`}>Standard Limit</th>
                          <th className={`px-3 py-2 text-center text-xs font-semibold text-gray-700 uppercase ${index === 0 ? "w-[130px]" : ""}`}>Remarks</th>
                          <th className={`px-3 py-2 text-center text-xs font-semibold text-gray-700 uppercase ${index === 0 ? "w-[80px]" : ""}`}>Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {section.items.map((item) => (
                          <ResultEntryRow
                            key={item.id}
                            item={item}
                            draft={drafts[item.id] || EMPTY_DRAFT}
                            existingResult={resultByCatalog[item.id]}
                            onUpdate={updateDraft}
                            onValidate={(rid) => validateMutation.mutate(rid)}
                            getRemark={getRemark}
                            mark={parameterMark(item, sample)}
                            onToggleSubcontracted={() => toggleSubcontractedMutation.mutate(item.id)}
                            togglingSubcontracted={toggleSubcontractedMutation.isPending}
                            onToggleAccredited={() => toggleAccreditedMutation.mutate(item.id)}
                            togglingAccredited={toggleAccreditedMutation.isPending}
                          />
                        ))}
                      </tbody>
                    </Fragment>
                  ))}
                </table>
              </div>
            )}
          </CardBody>
        </Card>
        )}
        {!isCustomer && !resultsLoading && sections.length > 0 && (
          <SectionScroller
            titles={sections.map((s) => s.title)}
            onSave={handleSaveAll}
            saving={bulkSaveMutation.isPending}
            dirty={dirty}
          />
        )}
      </div>

      {/* ── Signatories ──────────────────────────────────────────────── */}
      {!isCustomer && (
        <Card>
          <CardHeader
            title="Signed by"
            subtitle="Leave empty to use the report signatories set in Admin, or pick staff to sign this printout instead"
          />
          <CardBody>
            {staffUsers.length === 0 ? (
              <p className="text-sm text-gray-400 italic">No staff users found.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {staffUsers.map((user) => {
                  const selected = signatories.some((u) => u.id === user.id);
                  return (
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => toggleSignatory(user)}
                      className={`flex flex-col items-center gap-2 p-3 rounded-lg border-2 text-center transition-all ${
                        selected
                          ? "border-teal-500 bg-teal-50"
                          : "border-gray-200 hover:border-teal-300 hover:bg-gray-50"
                      }`}
                    >
                      <div className="w-14 h-14 rounded border border-gray-200 bg-white flex items-center justify-center overflow-hidden flex-shrink-0">
                        {user.signature_b64 ? (
                          <img
                            src={`data:image/png;base64,${user.signature_b64}`}
                            alt="sig"
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <span className="text-[10px] text-gray-300">No sig</span>
                        )}
                      </div>
                      <div>
                        <p className={`text-xs font-semibold leading-tight ${selected ? "text-teal-800" : "text-gray-800"}`}>
                          {user.full_name}
                        </p>
                        <p className="text-[10px] text-gray-400 italic leading-tight">
                          {user.job_title || user.role.replace("_", " ")}
                        </p>
                      </div>
                      {selected && (
                        <span className="text-[10px] font-medium text-teal-600 bg-teal-100 px-2 py-0.5 rounded-full">
                          Selected
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {signatories.length > 0 && (
              <p className="text-xs text-gray-500 mt-3">
                {signatories.length} signator{signatories.length > 1 ? "ies" : "y"} selected — will appear on the printed report.
              </p>
            )}
          </CardBody>
        </Card>
      )}

      {printOpen && (
        <TestReportPrint sampleId={sampleId} onClose={() => setPrintOpen(false)} signatories={signatories} />
      )}

      {editOpen && (
        <EditSampleModal
          sample={sample}
          catalogItems={catalogItems}
          testResults={testResults}
          staffUsers={staffUsers}
          onClose={() => setEditOpen(false)}
        />
      )}

      {standardOpen && (
        <ChangeStandardModal sample={sample} onClose={() => setStandardOpen(false)} />
      )}
    </DashboardLayout>
  );
}

/* ── Section scroll buttons ──────────────────────────────────────────────────── */

const sectionAnchorId = (index: number) => `results-section-${index}`;

/**
 * Floating controls for long result tables: jump to the previous/next section or a named
 * one, and save without scrolling back up. Fixed rather than sticky, because the layout's
 * <main> is an overflow container that never scrolls itself.
 */
function SectionScroller({
  titles,
  onSave,
  saving,
  dirty,
}: {
  titles: string[];
  onSave: () => void;
  saving: boolean;
  dirty: boolean;
}) {
  const [open, setOpen] = useState(false);

  const sectionTops = () =>
    titles.map((_, i) => document.getElementById(sectionAnchorId(i))?.getBoundingClientRect().top ?? 0);

  const scrollToSection = (index: number) => {
    document.getElementById(sectionAnchorId(index))?.scrollIntoView({ behavior: "smooth", block: "start" });
    setOpen(false);
  };

  // A few pixels of slack so a section just scrolled to counts as the current one.
  const goNext = () => {
    const next = sectionTops().findIndex((top) => top > 24);
    if (next >= 0) scrollToSection(next);
    else window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
  };

  const goPrevious = () => {
    const tops = sectionTops();
    let previous = -1;
    tops.forEach((top, i) => { if (top < -8) previous = i; });
    if (previous >= 0) scrollToSection(previous);
    else window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const buttonClass =
    "flex items-center justify-center w-9 h-9 rounded-lg text-gray-600 hover:bg-primary-50 hover:text-primary-700 transition-colors";

  return (
    <div className="fixed bottom-6 right-6 z-30 flex flex-col items-end gap-2">
      {open && (
        <div className="bg-white border border-gray-200 rounded-lg shadow-lg py-1 max-h-72 overflow-y-auto">
          {titles.map((title, i) => (
            <button
              key={title}
              type="button"
              onClick={() => scrollToSection(i)}
              className="block w-full text-left px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-primary-50 hover:text-primary-700 whitespace-nowrap"
            >
              {title}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col items-center gap-0.5 bg-white border border-gray-200 rounded-xl shadow-lg p-1">
        <button type="button" onClick={goPrevious} className={buttonClass} title="Previous section">
          <ChevronUp className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className={`${buttonClass} ${open ? "bg-primary-50 text-primary-700" : ""}`}
          title="Jump to a section"
        >
          <List className="w-4 h-4" />
        </button>
        <button type="button" onClick={goNext} className={buttonClass} title="Next section">
          <ChevronDown className="w-5 h-5" />
        </button>
        <div className="w-6 border-t border-gray-200 my-0.5" />
        <button
          type="button"
          onClick={onSave}
          disabled={!dirty || saving}
          className={`${buttonClass} disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-gray-600 ${dirty ? "text-amber-600" : ""}`}
          title={dirty ? "Save results" : "No unsaved changes"}
        >
          <Save className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

/* ── Single result row ───────────────────────────────────────────────────────── */

function ResultEntryRow({
  item,
  draft,
  existingResult,
  onUpdate,
  onValidate,
  getRemark,
  mark,
  onToggleSubcontracted,
  togglingSubcontracted,
  onToggleAccredited,
  togglingAccredited,
}: {
  item: TestCatalogItem;
  draft: ResultDraft;
  existingResult?: TestResult;
  onUpdate: (catalogId: number, field: keyof ResultDraft, value: string) => void;
  onValidate: (resultId: number) => void;
  getRemark: (item: TestCatalogItem, draft: ResultDraft) => Remark;
  /** "*" accredited, "✓" subcontracted, "" neither — as printed on the report. */
  mark: string;
  onToggleSubcontracted: () => void;
  togglingSubcontracted: boolean;
  onToggleAccredited: () => void;
  togglingAccredited: boolean;
}) {
  const value = draft.result_value;
  const remark = getRemark(item, draft);
  const isValidated = existingResult?.status === "validated";
  const isManualRemark = item.remark_rule === "manual";
  // Typed something the evaluator can't read (e.g. "DETECTABLE" against "Not Detectable").
  const unrecognised = !isManualRemark && !isValidated && !!value.trim() && remark.kind === "indeterminate";
  // Validation is judged on what is saved, which the server re-checks.
  const savedRemark = existingResult
    ? getRemark(item, { result_value: existingResult.result_value ?? "", notes: "", remarks: storedRemark(existingResult) })
    : null;
  const validateBlocked = savedRemark?.kind === "indeterminate" || savedRemark?.kind === "not_tested";

  return (
    <tr className={`hover:bg-blue-50/50 transition-colors ${isValidated ? "bg-green-50/30" : ""}`}>
      {/* Parameter name */}
      <td className="px-3 py-1.5 text-gray-900 font-medium text-xs">
        <div className="flex items-center justify-between gap-2">
          <span>
            {item.name}
            {mark && (
              <span
                className={`ml-1 font-semibold ${mark === SUBCONTRACTED_MARK ? "text-amber-600" : "text-primary-600"}`}
                title={mark === SUBCONTRACTED_MARK ? "Subcontracted parameter" : "Accredited parameter"}
              >
                {mark}
              </span>
            )}
          </span>
          {!isValidated && (
            <div className="flex flex-shrink-0 gap-1">
            {mark !== SUBCONTRACTED_MARK && (
              <button
                type="button"
                onClick={onToggleAccredited}
                disabled={togglingAccredited}
                className={`flex-shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded border transition-colors disabled:opacity-50 ${
                  mark === ACCREDITED_MARK
                    ? "bg-primary-50 text-primary-700 border-primary-300"
                    : "bg-white text-gray-400 border-gray-200 hover:text-primary-700 hover:border-primary-300"
                }`}
                title={mark === ACCREDITED_MARK ? "Reported as accredited — click to mark not accredited" : "Mark as accredited"}
              >
                {mark === ACCREDITED_MARK ? "Accredited" : "Not accredited"}
              </button>
            )}
            <button
              type="button"
              onClick={onToggleSubcontracted}
              disabled={togglingSubcontracted}
              className={`flex-shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded border transition-colors disabled:opacity-50 ${
                mark === SUBCONTRACTED_MARK
                  ? "bg-amber-100 text-amber-800 border-amber-300"
                  : "bg-white text-gray-400 border-gray-200 hover:text-amber-700 hover:border-amber-300"
              }`}
              title={mark === SUBCONTRACTED_MARK ? "Subcontracted to an external lab — click to undo" : "Mark as subcontracted to an external lab"}
            >
              {mark === SUBCONTRACTED_MARK ? "Subcontracted" : "Subcontract"}
            </button>
            </div>
          )}
        </div>
      </td>

      {/* Method */}
      <td className="px-3 py-1.5 text-gray-600 text-xs">
        {item.method_name || "—"}
      </td>

      {/* Result input */}
      <td className="px-3 py-1 text-center">
        <input
          type="text"
          list={isManualRemark ? undefined : "result-qualifier-options"}
          className={`w-full ${item.remark_rule === "manual" ? "max-w-[220px]" : "max-w-[100px]"} mx-auto px-2 py-1 text-center text-sm border rounded
            ${isValidated
              ? "bg-green-50 border-green-200 text-green-800 cursor-not-allowed"
              : unrecognised
                ? "border-red-400 bg-red-50 text-red-800 focus:ring-1 focus:ring-red-400"
                : "border-gray-300 focus:border-primary-400 focus:ring-1 focus:ring-primary-400"
            } outline-none`}
          value={value}
          onChange={(e) => onUpdate(item.id, "result_value", e.target.value)}
          placeholder={item.unit || "—"}
          title={unrecognised ? "Not recognised — pick a value from the list or enter a number" : undefined}
          disabled={isValidated}
        />
        {unrecognised && (
          <p className="mt-0.5 text-[10px] text-red-600 leading-tight">Not recognised — pick from the list or enter a number</p>
        )}
      </td>

      {/* Standard limit */}
      <td className="px-3 py-1.5 text-center text-xs text-gray-600 font-medium">
        {item.standard_limit || "—"}
      </td>

      {/* Remarks — written by the analyst for "manual" tests, derived otherwise */}
      <td className="px-3 py-1.5 text-center">
        {isManualRemark ? (
          <input
            type="text"
            className={`w-full max-w-[140px] mx-auto px-2 py-1 text-center text-xs border rounded outline-none
              ${isValidated
                ? "bg-green-50 border-green-200 text-green-800 cursor-not-allowed"
                : value && !draft.remarks.trim()
                  ? "border-amber-400 focus:ring-1 focus:ring-amber-400"
                  : "border-gray-300 focus:border-primary-400 focus:ring-1 focus:ring-primary-400"
              }`}
            value={draft.remarks}
            onChange={(e) => onUpdate(item.id, "remarks", e.target.value)}
            placeholder="e.g. Resistant"
            title={remark.advisory ?? undefined}
            disabled={isValidated}
          />
        ) : value ? (
          <span
            title={remark.advisory ?? undefined}
            className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded ${
              remark.kind === "compliant"
                ? "bg-green-100 text-green-800"
                : remark.kind === "non_compliant"
                  ? "bg-red-100 text-red-800"
                  : remark.kind === "rating"
                    ? "bg-slate-100 text-slate-700"
                    : remark.advisory
                    // Out of range / cannot be evaluated — needs the analyst's attention
                    // even though no conformity statement is possible.
                    ? "bg-amber-100 text-amber-800 cursor-help"
                    : "bg-gray-100 text-gray-500"
            }`}
          >
            {remark.kind === "out_of_range" ? "OUT OF RANGE" : remark.label}
          </span>
        ) : null}
      </td>

      {/* Status / validate */}
      <td className="px-3 py-1.5 text-center">
        {existingResult ? (
          <div className="flex items-center justify-center gap-1">
            {existingResult.status === "validated" ? (
              <CheckCircle className="w-4 h-4 text-green-500" />
            ) : (existingResult.status === "completed" || existingResult.status === "in_progress") ? (
              <button
                onClick={() => onValidate(existingResult.id)}
                disabled={validateBlocked}
                className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded hover:bg-blue-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-blue-100"
                title={
                  validateBlocked
                    ? savedRemark?.advisory ?? "This result can't be evaluated yet — correct it and save first"
                    : "Validate this result"
                }
              >
                Validate
              </button>
            ) : (
              <TestStatusBadge status={existingResult.status} />
            )}
          </div>
        ) : null}
      </td>
    </tr>
  );
}
