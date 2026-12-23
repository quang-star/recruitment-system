import { useEffect, useState } from "react";
import { apiRequest } from "../../shared/api/client";
import { LayersIcon } from "../../shared/components/Icon";
import { Badge, Button, Card, ErrorBanner } from "../../shared/ui";

type Candidate = {
  skillId: string;
  canonicalName: string;
  matchedAlias: string;
  fuzzyScore: number;
  semanticScore: number | null;
};
type CandidateResult = {
  taxonomyVersion: string;
  resolution: "EXACT_ALIAS" | "UNRESOLVED";
  requiresReview: boolean;
  candidates: Candidate[];
  semanticStatus: string;
  algorithmVersion: string;
  scorePolicy: string;
  rankingMethod: string;
  fuzzyMethod: string;
  modelId: string | null;
  modelRevision: string | null;
};

const semanticLabel: Record<string, string> = {
  DISABLED: "Đang so sánh theo tên.",
  NOT_NEEDED: "Đã tìm thấy tên hoặc tên gọi khác trùng khớp.",
  AVAILABLE: "Đã so sánh theo nghĩa bằng mô hình cục bộ.",
  MODEL_UNAVAILABLE: "Chưa thể so sánh theo nghĩa. Bạn vẫn có thể đối chiếu theo tên.",
  EMBEDDING_FAILED: "Không tính được độ tương đồng về nghĩa. Bạn vẫn có thể đối chiếu theo tên.",
  INPUT_LIMIT: "Nội dung quá dài để so sánh theo nghĩa. Bạn vẫn có thể đối chiếu theo tên.",
  NO_CANONICAL_SKILLS: "Chưa có kỹ năng chuẩn để đối chiếu."
};

const rankingLabel: Record<string, string> = {
  FUZZY_RATIO: "Độ giống chữ",
  SEMANTIC_COSINE: "Độ tương đồng ngữ nghĩa (cosine)",
  EXACT_ALIAS: "Trùng tên hoặc tên gọi khác"
};

export function SkillCandidateSuggestions({
  accessToken,
  selected,
  catalogVersion,
  onSelectMergeTarget
}: {
  accessToken: string;
  selected: string;
  catalogVersion: number;
  onSelectMergeTarget?: (skillId: string, canonicalName: string) => void;
}) {
  const [semantic, setSemantic] = useState(false);
  const [result, setResult] = useState<CandidateResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setResult(null);
    const query = new URLSearchParams({ semantic: String(semantic), limit: "5" });
    void apiRequest<CandidateResult>(`/api/v2/taxonomy/pending-skills/${selected}/candidates?${query}`, { accessToken })
      .then((value) => {
        if (active) setResult(value);
      })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : "Không tải được gợi ý kỹ năng");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selected, catalogVersion, semantic, accessToken, attempt]);

  return (
    <Card as="section" padding="md" className="mt-5 space-y-3" aria-label="Gợi ý chuẩn hóa kỹ năng">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <LayersIcon size={16} className="text-brand-700 shrink-0" aria-hidden="true" />
            <h3 className="text-base font-bold text-ink-900 m-0">Gợi ý chuẩn hóa kỹ năng</h3>
          </div>
          <p className="text-xs text-ink-600 m-0 leading-relaxed">
            Điểm chỉ dùng để sắp xếp gợi ý. Kiểm tra tên, nguồn và quan hệ trước khi gộp.
          </p>
        </div>
        <Button variant="secondary" size="sm" disabled={loading} onClick={() => setAttempt((value) => value + 1)}>
          Làm mới gợi ý kỹ năng
        </Button>
      </div>

      <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-800 cursor-pointer">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-border-strong text-brand-600 focus:ring-brand-500"
          checked={semantic}
          disabled={loading}
          onChange={(event) => setSemantic(event.target.checked)}
        />
        So sánh thêm theo nghĩa
      </label>

      {loading && (
        <p role="status" className="text-xs text-ink-500 m-0">
          Đang tải gợi ý kỹ năng…
        </p>
      )}
      {error && <ErrorBanner tone="error" message={error} />}

      {result && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p role="status" className="font-medium text-ink-800 m-0">
              {semanticLabel[result.semanticStatus] ?? result.semanticStatus}
            </p>
            <Badge tone={result.requiresReview ? "warning" : "success"}>
              {result.requiresReview ? "Cần kiểm tra" : "Trùng tên hoặc tên gọi khác"}
            </Badge>
          </div>

          {result.candidates.length ? (
            <ol className="divide-y divide-border-subtle border-y border-border-subtle pl-0 list-none m-0">
              {result.candidates.map((candidate) => (
                <li
                  key={candidate.skillId}
                  className="py-3 space-y-2 break-words"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <strong className="text-sm font-bold text-ink-900">{candidate.canonicalName}</strong>
                      <p className="text-xs text-ink-600 m-0 mt-0.5">Tên đối chiếu: {candidate.matchedAlias}</p>
                    </div>
                    {onSelectMergeTarget && candidate.skillId !== selected && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectMergeTarget(candidate.skillId, candidate.canonicalName)}
                      >
                        Chọn làm đích gộp
                      </Button>
                    )}
                  </div>
                  <dl className="grid grid-cols-2 gap-3 text-xs m-0">
                    <div>
                      <dt className="font-medium text-ink-500">Độ giống chữ</dt>
                      <dd className="m-0 font-mono font-bold text-ink-900">{similarity(candidate.fuzzyScore)}</dd>
                    </div>
                    <div>
                      <dt className="font-medium text-ink-500">Độ tương đồng ngữ nghĩa (cosine)</dt>
                      <dd className="m-0 font-mono font-bold text-brand-700">{similarity(candidate.semanticScore)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-ink-500 m-0">Không tìm thấy kỹ năng tương tự.</p>
          )}

          <details className="text-xs text-ink-600">
            <summary className="cursor-pointer font-semibold text-ink-800">Thông tin phương pháp</summary>
            <div className="mt-2 space-y-1">
              <p className="m-0">
                Bộ kỹ năng: {result.taxonomyVersion} · Xếp hạng: {rankingLabel[result.rankingMethod] ?? result.rankingMethod}
              </p>
              <p className="m-0">Phiên bản thuật toán: {result.algorithmVersion}</p>
              {result.modelId && (
                <p className="m-0">
                  Mô hình: {result.modelId} · Phiên bản: {result.modelRevision ?? "Chưa được ghi"}
                </p>
              )}
            </div>
          </details>
        </div>
      )}
    </Card>
  );
}

function similarity(value: number | null): string {
  return value !== null && Number.isFinite(value) ? value.toFixed(4) : "Chưa tính";
}
