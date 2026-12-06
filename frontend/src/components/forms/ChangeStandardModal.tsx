"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Select, Textarea } from "@/components/ui/Input";
import { samplesApi } from "@/lib/api";
import { apiErrorMessage } from "@/lib/utils";
import type { Sample, WaterType } from "@/lib/types";

/** Standards a sample can be corrected to — mirrors app.services.standards on the server. */
export const STANDARD_OPTIONS: { value: WaterType; label: string }[] = [
  { value: "dialysis_potable", label: "Dialysis Water (ANSI/AAMI/ISO 23500-3:2019)" },
  { value: "potable_treated", label: "Treated Potable Water (KS EAS 12:2018)" },
  { value: "potable_natural", label: "Natural Potable Water (KS EAS 12:2018)" },
  { value: "packaged_drinking_water", label: "Packaged Drinking Water (KS EAS 153:2018)" },
  { value: "swimming_pool", label: "Swimming Pool Water (WHO recreational water guidelines)" },
  { value: "waste_3", label: "Effluent — NEMA Third Schedule" },
  { value: "waste_4", label: "NEMA Fourth Schedule" },
  { value: "waste_5", label: "Effluent — NEMA Fifth Schedule" },
  { value: "waste_6", label: "NEMA Sixth Schedule" },
];

const standardLabel = (wt?: string | null) =>
  STANDARD_OPTIONS.find((o) => o.value === wt)?.label ?? wt ?? "—";

const remarkTone = (label: string) =>
  label === "NON-COMPLIANT" ? "text-red-700 font-semibold" : label === "COMPLIANT" ? "text-green-700" : "text-gray-600";

/**
 * Correct the standard a sample is judged against, for a genuine registration error.
 * Results are not touched — only the specification, limits and remarks change. An issued
 * report is amended (reason kept, previous version kept, marked [AMENDED]).
 */
export function ChangeStandardModal({ sample, onClose }: { sample: Sample; onClose: () => void }) {
  const qc = useQueryClient();
  const [waterType, setWaterType] = useState<WaterType | "">("");
  // Pairings chosen by hand for this standard; the rest follow the server's name match.
  const [limitIds, setLimitIds] = useState<Record<number, number | null>>({});
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: preview, isFetching, error: previewError } = useQuery({
    queryKey: ["standard-preview", sample.id, waterType, limitIds],
    queryFn: () =>
      samplesApi
        .changeStandard(sample.id, { water_type: waterType as WaterType, limit_ids: limitIds, dry_run: true })
        .then((r) => r.data),
    enabled: !!waterType,
    placeholderData: (prev) => (prev?.water_type === waterType ? prev : undefined),
  });

  const applyMutation = useMutation({
    mutationFn: () =>
      samplesApi.changeStandard(sample.id, {
        water_type: waterType as WaterType,
        limit_ids: limitIds,
        reason: reason.trim(),
      }),
    onMutate: () => setError(null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sample", sample.id] });
      qc.invalidateQueries({ queryKey: ["samples"] });
      qc.invalidateQueries({ queryKey: ["reports"] });
      qc.invalidateQueries({ queryKey: ["report-pdf-preview"] });
      onClose();
    },
    onError: (err) => setError(apiErrorMessage(err, "Could not change the standard.")),
  });

  const unmatched = preview?.rows.filter((r) => r.new_limit_item_id == null) ?? [];
  const changedRemarks = preview?.rows.filter((r) => r.old_remark !== r.new_remark) ?? [];
  const sameStandard = !!preview && preview.current_water_type === waterType;
  const canApply = !!preview && !isFetching && reason.trim().length > 0 && confirmed;

  return (
    <Modal
      open
      onClose={onClose}
      title={`Change Applicable Standard — ${sample.sample_code}`}
      size="xl"
      footer={
        <div className="flex items-center justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => applyMutation.mutate()} loading={applyMutation.isPending} disabled={!canApply}>
            {preview?.report_issued ? "Change Standard & Amend Report" : "Change Standard"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            Use this only to correct a <b>registration error</b>. The specification and decision rule are agreed
            before testing (ISO/IEC 17025 §7.1.3) — it must not be changed because a result fails. Results are not
            altered; only the standard, its limits and the remarks change.
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm font-medium text-gray-700 mb-1">Current standard</p>
            <p className="text-sm text-gray-900">{standardLabel(preview?.current_water_type ?? sample.standard_water_type)}</p>
          </div>
          <Select
            label="Correct standard"
            value={waterType}
            onChange={(e) => {
              setWaterType(e.target.value as WaterType);
              setLimitIds({});
              setConfirmed(false);
            }}
          >
            <option value="">— Choose —</option>
            {STANDARD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </div>

        {waterType && previewError && (
          <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{apiErrorMessage(previewError, "Could not work out the change.")}</span>
          </div>
        )}

        {preview && (
          <>
            {sameStandard && Object.keys(limitIds).length === 0 && (
              <p className="text-sm text-gray-500 italic">The sample is already judged against this standard.</p>
            )}
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              <div className="max-h-80 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 text-gray-600 sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2">Test</th>
                      <th className="text-left px-3 py-2">Result</th>
                      <th className="text-left px-3 py-2">Current limit → remark</th>
                      <th className="text-left px-3 py-2">Limit from new standard</th>
                      <th className="text-left px-3 py-2">New remark</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {preview.rows.map((row) => (
                      <tr key={row.catalog_item_id} className={row.new_limit_item_id == null ? "bg-amber-50" : ""}>
                        <td className="px-3 py-2 text-gray-800">{row.name}</td>
                        <td className="px-3 py-2 font-mono">{row.result ?? "—"}</td>
                        <td className="px-3 py-2">
                          {row.old_limit} → <span className={remarkTone(row.old_remark)}>{row.old_remark}</span>
                        </td>
                        <td className="px-3 py-2">
                          <select
                            value={row.new_limit_item_id ?? ""}
                            onChange={(e) => {
                              const v = e.target.value;
                              setLimitIds((m) => ({ ...m, [row.catalog_item_id]: v ? Number(v) : null }));
                              setConfirmed(false);
                            }}
                            className="w-full border border-gray-300 rounded px-1.5 py-1 text-xs"
                          >
                            <option value="">No limit in this standard (NS)</option>
                            {preview.target_items.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name} — {t.standard_limit || "NS"}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className={`px-3 py-2 ${remarkTone(row.new_remark)}`}>{row.new_remark}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-xs text-gray-500">
              Each test is paired with the same-named test of the new standard.{" "}
              {unmatched.length > 0 && (
                <span className="text-amber-700">
                  {unmatched.length} test{unmatched.length === 1 ? " has" : "s have"} no match (highlighted) — pick its
                  counterpart, or leave it as NS if the standard sets no limit.{" "}
                </span>
              )}
              {changedRemarks.length > 0 && `${changedRemarks.length} remark${changedRemarks.length === 1 ? "" : "s"} will change.`}
            </p>

            {preview.report_number && (
              <p className="text-sm text-gray-700">
                {preview.report_issued
                  ? <>Report <b>{preview.report_number}</b> has been issued: it will be amended and marked [AMENDED]; the previous version is kept in its history.</>
                  : <>Report <b>{preview.report_number}</b> is not issued yet and will simply use the new standard.</>}
              </p>
            )}

            <Textarea
              label="Reason for the change (kept on the record)"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Sample was registered as treated potable water; the request form specifies dialysis water."
            />
            <label className="flex items-start gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5 rounded border-gray-300"
              />
              I confirm this corrects a registration error and the standard was agreed with the client before testing.
            </label>
          </>
        )}

        {error && (
          <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
