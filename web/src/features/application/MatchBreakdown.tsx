import { Badge, Button } from "../../shared/ui";
import { MatchRating } from "./MatchRating";

export type MatchComponent = {
  name: string;
  weight: number;
  score: number;
  contribution: number;
  details: Record<string, unknown>;
};

export type MatchClaim = {
  type: "SUPPORTED" | "MISSING" | "UNCERTAIN" | "COMPONENT_SUPPORTED" | "COMPONENT_PARTIAL" | "COMPONENT_MISSING" | string;
  component?: string;
  subject: string;
  skillId?: string;
  label?: string;
  cvEvidenceIds?: string[];
  jdEvidenceIds?: string[];
  jdConfirmedByRecruiter?: boolean;
  cvLocations?: Array<{ id: string; page: number | null; start: number; end: number }>;
  jdLocations?: Array<{ id: string; page: number | null; start: number; end: number }>;
  limitationCode?: string | null;
  relatedSkills?: string[];
};

export type ApplicationMatch = {
  status: "COMPLETED" | "DEGRADED" | "INSUFFICIENT_DATA";
  finalScore: number;
  algorithmVersion: string;
  taxonomyVersion: string;
  qualityFlags: string[];
  explanation: {
    components: MatchComponent[];
    claims: MatchClaim[];
    penalty?: number;
    penaltyVersion?: string;
    confidence?: number;
    inputRevisions?: {
      cv: string | null;
      jd: string | null;
      asOfMonth: string | null;
      taxonomyVersions?: { cv: string; jd: string } | null;
    };
  };
};

const componentLabels: Record<string, string> = {
  REQUIRED_SKILLS: "Kỹ năng bắt buộc",
  PREFERRED_SKILLS: "Kỹ năng ưu tiên",
  EXPERIENCE: "Kinh nghiệm",
  TITLE_SENIORITY: "Chức danh & cấp bậc",
  EDUCATION_LANGUAGE: "Học vấn/ngôn ngữ",
  RESPONSIBILITY_SIMILARITY: "Trách nhiệm tương đồng",
  SEMANTIC_SIMILARITY: "Tương đồng ngữ nghĩa (Embedding)"
};

const statusConfig: Record<ApplicationMatch["status"], { label: string; tone: "success" | "warning" | "neutral" }> = {
  COMPLETED: { label: "Đã đối chiếu", tone: "success" },
  DEGRADED: { label: "Chưa đủ căn cứ chấm điểm · Cần xem thủ công", tone: "warning" },
  INSUFFICIENT_DATA: { label: "Chưa đủ dữ liệu", tone: "neutral" }
};

const qualityFlagLabels: Record<string, string> = {
  JOB_SCOPED_SKILLS: "Có kỹ năng riêng ngoài danh mục chuẩn",
  UNCONFIRMED_JOB_SKILLS: "JD còn kỹ năng chưa được nhà tuyển dụng xác nhận",
  RELEVANT_EXPERIENCE_DATES_MISSING: "Một số kinh nghiệm liên quan thiếu mốc thời gian",
  CV_SENIORITY_UNVERIFIED: "CV chưa nêu rõ cấp bậc ở vị trí liên quan",
  LANGUAGE_PROFICIENCY_UNVERIFIED: "Chưa đủ thông tin trình độ ngoại ngữ trong CV",
  NO_REQUIRED_SKILLS: "JD chưa có kỹ năng bắt buộc",
  CV_SKILLS_UNAVAILABLE: "CV chưa có kỹ năng được xác minh",
  UNVERIFIED_SKILL_ASSERTIONS: "Có kỹ năng ứng viên tự khai chưa kèm bằng chứng trong CV",
  CRITICAL_REQUIREMENT_PENALTY: "Đã áp dụng giảm trừ do thiếu kỹ năng trọng yếu",
  PARTIAL_REQUIREMENTS: "Đáp ứng một phần các tiêu chí yêu cầu",
  NO_APPLICABLE_COMPONENTS: "Không có tiêu chí nào đủ dữ liệu để áp dụng",
  RELATED_SKILL_INFERRED: "Có kỹ năng được ghi nhận bán phần qua công nghệ liên quan",
  INPUT_REVISION_UNAVAILABLE: "Chưa có dữ liệu CV hoặc JD đã xác nhận"
};

const limitationLabels: Record<string, string> = {
  LEXICAL_NGRAM_SIMILARITY_ONLY: "Chỉ so sánh mức độ trùng khớp từ khóa mô tả công việc",
  PARTIAL_PREFERRED_MATCH: "Đáp ứng một phần kỹ năng ưu tiên",
  NO_CV_EVIDENCE: "Chưa tìm thấy đoạn trích bằng chứng tương ứng trong CV",
  EXPERIENCE_DATES_MISSING: "Kinh nghiệm liên quan thiếu ngày bắt đầu/kết thúc",
  NO_JD_EXPERIENCE_OFFSET: "Không xác định được vị trí bằng chứng kinh nghiệm",
  CV_SENIORITY_UNVERIFIED: "Chưa xác minh được cấp bậc từ kinh nghiệm trong CV",
  LANGUAGE_PROFICIENCY_UNVERIFIED: "CV có ngoại ngữ nhưng chưa rõ chứng chỉ/trình độ",
  USER_ASSERTED_NO_EVIDENCE: "Kỹ năng tự khai, chưa có bằng chứng trích từ PDF",
  NOT_FOUND_IN_CV: "Không tìm thấy trong CV",
  CV_OFFSET_UNAVAILABLE: "Chưa định vị được vị trí ký tự trên PDF",
  RELATED_SKILL_MATCH: "Ghi nhận bán phần qua kỹ năng liên quan trong CV"
};

/** Displays transparent rubric scores, verified skill claims, and clickable CV evidence jumps. */
export function MatchBreakdown({ match, onViewCv }: { match: ApplicationMatch; onViewCv?: (page: number) => void }) {
  const components = match.explanation?.components ?? [];
  const claims = match.explanation?.claims ?? [];
  const requiredSkillClaims = claims.filter((c) => !c.component || c.component === "REQUIRED_SKILLS");
  const componentClaims = claims.filter((c) => c.component && c.component !== "REQUIRED_SKILLS");
  const supportedClaims = requiredSkillClaims.filter((c) => c.type === "SUPPORTED");
  const missingClaims = requiredSkillClaims.filter((c) => c.type === "MISSING");
  const uncertainClaims = requiredSkillClaims.filter(
    (c) => c.type === "UNCERTAIN" || (c.type !== "SUPPORTED" && c.type !== "MISSING")
  );
  const confidencePct =
    typeof match.explanation?.confidence === "number"
      ? Math.round(Math.max(0, Math.min(1, match.explanation.confidence)) * 100)
      : null;
  const penaltyValue = typeof match.explanation?.penalty === "number" ? match.explanation.penalty : 0;
  const semanticComponent = components.find((c) => c.name === "SEMANTIC_SIMILARITY");
  const semanticDetails = semanticComponent?.details ?? {};
  const hybridBaselineScore = typeof semanticDetails.baselineScore === "number" ? semanticDetails.baselineScore : null;
  const hybridSemanticScore = typeof semanticDetails.semanticScore === "number" ? semanticDetails.semanticScore : null;
  const hybridBaselineWeight = typeof semanticDetails.baselineWeight === "number" ? semanticDetails.baselineWeight : 85;
  const hybridSemanticWeight = typeof semanticDetails.semanticWeight === "number" ? semanticDetails.semanticWeight : 15;
  const badge = statusConfig[match.status] ?? { label: match.status, tone: "neutral" as const };

  const claimGroups = [
    {
      key: "supported",
      items: supportedClaims,
      heading: "Đã tìm thấy bằng chứng trong CV",
      prefix: "Đáp ứng:",
      boxClass: "border-l-2 border-emerald-500 pl-3.5 py-0.5",
      headingClass: "text-emerald-800"
    },
    {
      key: "missing",
      items: missingClaims,
      heading: "Chưa tìm thấy trong CV",
      prefix: "Chưa tìm thấy trong CV:",
      boxClass: "border-l-2 border-rose-500 pl-3.5 py-0.5",
      headingClass: "text-rose-800"
    },
    {
      key: "uncertain",
      items: uncertainClaims,
      heading: "Chưa chắc chắn · Cần phỏng vấn hoặc kiểm tra thêm",
      prefix: "Chưa chắc chắn:",
      boxClass: "border-l-2 border-amber-500 pl-3.5 py-0.5",
      headingClass: "text-amber-800"
    }
  ] as const;

  return (
    <div className="space-y-4">
      <div className="match-summary pb-3 border-b border-border-subtle space-y-1.5">
        <div className="match-summary-score flex flex-wrap items-center justify-between gap-2">
          {match.status === "INSUFFICIENT_DATA" ? (
            <strong className="text-sm font-bold text-ink-900">Chưa đủ dữ liệu để đánh giá</strong>
          ) : match.status === "DEGRADED" ? (
            <strong className="text-sm font-bold text-ink-900">Chưa đủ căn cứ xếp hạng bằng sao</strong>
          ) : (
            <MatchRating match={match} showScore />
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {confidencePct !== null && match.status !== "INSUFFICIENT_DATA" && (
              <Badge tone={confidencePct >= 80 ? "success" : confidencePct >= 55 ? "neutral" : "warning"}>
                Độ tin cậy rubric: {confidencePct}%
              </Badge>
            )}
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </div>
        </div>
        <p className="text-xs text-ink-500 m-0 leading-relaxed">
          Mức độ phù hợp với vị trí trên thang 1–5 sao, không phải xác suất trúng tuyển. Nhà tuyển dụng quyết định sau khi xem hồ sơ.
        </p>
        {match.status === "DEGRADED" && (
          <p className="text-xs text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5 m-0">
            Chưa đủ căn cứ chấm điểm đầy đủ (JD thiếu kỹ năng bắt buộc, CV thiếu dữ liệu kỹ năng hoặc có mục chưa đối chiếu được). Cần xem hồ sơ thủ công thay vì dùng điểm để đánh giá năng lực.
          </p>
        )}
      </div>

      <details className="rounded-md border border-border-subtle bg-slate-50/70 px-3.5 py-2.5 text-xs text-ink-600">
        <summary className="cursor-pointer font-semibold text-ink-800">Chi tiết phương pháp &amp; chất lượng dữ liệu</summary>
        <div className="mt-2 space-y-2">
          <small className="block text-xs text-ink-500">
            Thuật toán {match.algorithmVersion} · taxonomy {match.taxonomyVersion}
          </small>
          {penaltyValue > 0 && (
            <p className="text-xs text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5 m-0">
              Giảm trừ thiếu tiêu chí trọng yếu ({match.explanation.penaltyVersion ?? "penalty-v1"}): −{penaltyValue.toFixed(1)} điểm rubric (chỉ hỗ trợ ưu tiên xem xét, không tự động loại).
            </p>
          )}
          {match.status === "COMPLETED" && hybridBaselineScore !== null && hybridSemanticScore !== null && (
            <p className="text-xs text-brand-900 bg-brand-50/70 border border-brand-200 rounded-lg px-2.5 py-1.5 m-0">
              Điểm kết hợp Hybrid ({hybridBaselineWeight}% tiêu chí cấu trúc + {hybridSemanticWeight}% ngữ nghĩa): rule-based{" "}
              {hybridBaselineScore.toFixed(1)} · embedding {hybridSemanticScore.toFixed(1)} → tổng {match.finalScore.toFixed(1)}.
            </p>
          )}
          {match.qualityFlags?.length > 0 && (
            <p className="text-xs text-amber-800 m-0">
              Cảnh báo chất lượng: {match.qualityFlags.map((flag) => qualityFlagLabels[flag] ?? flag).join(", ")}. Kết quả chỉ hỗ trợ sàng lọc, không tự động quyết định.
            </p>
          )}
        </div>
      </details>

      {components.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {components.map((component) => (
            <div
              className="flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-white px-3.5 py-2.5 text-xs"
              key={component.name}
            >
              <span className="font-medium text-ink-800">{componentLabels[component.name] ?? component.name}</span>
              {component.weight > 0 ? (
                <MatchRating match={{ status: match.status, finalScore: component.score * 100 }} compact />
              ) : (
                <small className="text-xs text-ink-400">Không áp dụng</small>
              )}
            </div>
          ))}
        </div>
      )}

      {requiredSkillClaims.length > 0 && (
        <div className="match-claims space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm font-bold text-ink-900">Đối chiếu kỹ năng bắt buộc</strong>
            <div className="flex flex-wrap gap-1.5">
              {supportedClaims.length > 0 && <Badge tone="success">{supportedClaims.length} đáp ứng</Badge>}
              {missingClaims.length > 0 && <Badge tone="danger">{missingClaims.length} chưa tìm thấy</Badge>}
              {uncertainClaims.length > 0 && <Badge tone="warning">{uncertainClaims.length} chưa chắc chắn</Badge>}
            </div>
          </div>

          {claimGroups.map(
            (group) =>
              group.items.length > 0 && (
                <div key={group.key} className={`space-y-1.5 ${group.boxClass}`}>
                  <span className={`block text-xs font-bold ${group.headingClass}`}>
                    {group.heading}
                  </span>
                  <ul className="space-y-1.5 pl-4 m-0 text-xs text-ink-800 list-disc">
                    {group.items.map((claim, index) => (
                      <li key={`${claim.skillId ?? claim.subject}-${index}`} className="leading-relaxed">
                        <span>
                          {group.prefix} {claim.label ?? claim.skillId ?? claim.subject}
                        </span>
                        {claim.subject === "JOB_REQUIRED_SKILL" && (
                          <small className="text-ink-500"> · kỹ năng riêng của Job, đối chiếu tên chính xác</small>
                        )}
                        {claim.limitationCode === "RELATED_SKILL_MATCH" && (claim.relatedSkills?.length ?? 0) > 0 && (
                          <small className="text-ink-500"> · ghi nhận bán phần từ: {claim.relatedSkills!.join(", ")}</small>
                        )}
                        {((claim.cvEvidenceIds?.length ?? 0) > 0 || (claim.jdEvidenceIds?.length ?? 0) > 0) && (
                          <small className="text-ink-500">
                            {" "}
                            · tham chiếu CV {claim.cvEvidenceIds?.length ?? 0}, JD {claim.jdEvidenceIds?.length ?? 0}
                          </small>
                        )}
                        {claim.cvLocations?.map((location) => (
                          <span key={location.id} className="inline-flex items-center ml-1.5">
                            {location.page && onViewCv ? (
                              <Button variant="secondary" size="sm" onClick={() => onViewCv(location.page!)}>
                                Xem CV trang {location.page}
                              </Button>
                            ) : (
                              <small className="text-ink-500">
                                {" "}
                                · CV {location.page ? `trang ${location.page}` : "chưa xác định trang"}, ký tự{" "}
                                {location.start}–{location.end}
                              </small>
                            )}
                          </span>
                        ))}
                        {claim.jdLocations?.map((location) => (
                          <small key={location.id} className="text-ink-500">
                            {" "}
                            · JD: ký tự {location.start}–{location.end}
                          </small>
                        ))}
                      </li>
                    ))}
                  </ul>
                </div>
              )
          )}
        </div>
      )}

      {componentClaims.length > 0 && (
        <div className="border-t border-border-subtle pt-3 space-y-2">
          <strong className="block text-xs font-bold text-ink-800">
            Căn cứ từng tiêu chí &amp; giới hạn đánh giá
          </strong>
          <ul className="space-y-1.5 pl-4 m-0 text-xs text-ink-700 list-disc">
            {componentClaims.map((claim, idx) => (
              <li key={`comp-claim-${claim.component ?? idx}-${idx}`} className="leading-relaxed">
                <span className="font-medium text-ink-900">
                  {componentLabels[claim.component ?? ""] ?? claim.component}:
                </span>{" "}
                <span>{claim.label ?? claim.subject}</span>
                {claim.limitationCode && (
                  <small className="text-amber-700"> · lưu ý: {limitationLabels[claim.limitationCode] ?? claim.limitationCode}</small>
                )}
                {claim.cvLocations?.slice(0, 2).map((location) => (
                  <span key={location.id} className="inline-flex items-center ml-1.5">
                    {location.page && onViewCv ? (
                      <Button variant="secondary" size="sm" onClick={() => onViewCv(location.page!)}>
                        Xem CV trang {location.page}
                      </Button>
                    ) : (
                      <small className="text-ink-500">
                        · CV {location.page ? `trang ${location.page}` : "vị trí ký tự"} {location.start}–{location.end}
                      </small>
                    )}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}

      {match.explanation.inputRevisions?.asOfMonth && (
        <small className="block text-xs text-ink-500">
          Kinh nghiệm được tính đến {match.explanation.inputRevisions.asOfMonth}.
        </small>
      )}
    </div>
  );
}
