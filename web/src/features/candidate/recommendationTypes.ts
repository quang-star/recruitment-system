import { ApiClientError } from "../../shared/api/client";
import type { ApplicationMatch } from "../application/MatchBreakdown";
import type { MatchPreviewSummary } from "../application/PreApplyMatchWidget";
import type { PublicJob } from "../public/types";

export type JobRecommendationItem = ApplicationMatch & {
  rank: number;
  jobId: string;
  jobVersionId: string;
  companyId: string;
  summary: MatchPreviewSummary;
};

export type JobRecommendationsResponse = {
  cvVersionId: string;
  cvRevisionId: string;
  algorithmVersion: string;
  taxonomyVersion: string;
  asOfMonth: string;
  evaluatedJobsCount: number;
  totalMatchedCount: number;
  degradedCount: number;
  cvQualityFlags: string[];
  items: JobRecommendationItem[];
};

export type EnrichedRecommendation = {
  recommendation: JobRecommendationItem;
  job: PublicJob;
};

export function recommendationErrorMessage(error: unknown): string {
  if (!(error instanceof ApiClientError)) {
    return "Không thể tải gợi ý việc làm lúc này. Vui lòng thử lại sau.";
  }
  if (error.status === 504) {
    return "Đối chiếu CV mất quá nhiều thời gian. Hãy chọn một địa điểm hoặc chế độ làm việc rồi thử lại.";
  }
  if (error.status === 422 && error.error.code === "HTTP_ERROR") {
    return "Không thể xử lý yêu cầu gợi ý. Hãy đặt lại bộ lọc hoặc chọn CV khác rồi thử lại.";
  }
  const messages: Record<string, string> = {
    CV_NOT_FOUND: "Không tìm thấy dữ liệu phân tích của CV đã chọn. Vui lòng kiểm tra CV trong thư viện rồi thử lại.",
    CV_NOT_CONFIRMED: "CV đã chọn chưa được xác nhận kết quả phân tích. Vui lòng xác nhận CV trong thư viện rồi thử lại.",
    CV_DELETED: "CV đã chọn không còn khả dụng trong thư viện.",
    FORBIDDEN: "Tính năng gợi ý việc làm từ CV chỉ áp dụng cho tài khoản Ứng viên.",
    CORE_JOB_POOL_UNAVAILABLE: "Chưa thể tải danh sách việc làm đang mở tuyển dụng. Vui lòng thử lại sau."
  };
  return `${messages[error.error.code] ?? error.error.message} (Mã lỗi: ${error.error.code})`;
}
