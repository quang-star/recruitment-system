import { Badge, Button, cn, getMonogramAvatarClass, getMonogramInitials } from "../../shared/ui";
import { MatchRating } from "../application/MatchRating";
import {
  ApplicationWithMatch,
  candidateDisplayName,
  statusTone,
  translateApplicationStatus
} from "./recruiterApplicationTypes";

/** Master candidate table with selectable rows, match star ratings, and status badges. */
export function RecruiterApplicationsTable({
  applications,
  selectedId,
  onSelect
}: {
  applications: ApplicationWithMatch[];
  selectedId: string | null;
  onSelect: (applicationId: string) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border-subtle bg-white">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">Danh sách ứng viên</caption>
        <thead>
          <tr className="border-b border-border-subtle bg-slate-50/90 text-xs font-semibold uppercase tracking-wider text-ink-500">
            <th className="px-4 py-3 whitespace-nowrap">Hồ sơ</th>
            <th className="px-3 py-3 whitespace-nowrap">Ngày nộp</th>
            <th className="px-3 py-3 whitespace-nowrap">Trạng thái</th>
            <th className="px-4 py-3 whitespace-nowrap">Mức độ phù hợp</th>
            <th className="px-4 py-3 text-right whitespace-nowrap">Thao tác</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {applications.map((application) => {
            const isSelected = selectedId === application.applicationId;
            return (
              <tr
                key={application.applicationId}
                className={cn("transition-colors hover:bg-slate-50/80", isSelected && "bg-brand-50/40")}
              >
                <td className="px-4 py-3 align-middle">
                  <div className="flex items-center gap-2.5" title={`Mã hồ sơ #${application.applicationId}`}>
                    <div
                      className={cn(
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                        getMonogramAvatarClass(candidateDisplayName(application))
                      )}
                    >
                      {getMonogramInitials(candidateDisplayName(application))}
                    </div>
                    <div className="min-w-0">
                      <button
                        type="button"
                        className="text-left text-sm font-semibold text-ink-900 hover:text-brand-700 cursor-pointer bg-transparent border-0 p-0"
                        aria-pressed={isSelected}
                        onClick={() => onSelect(application.applicationId)}
                      >
                        {candidateDisplayName(application)}
                      </button>
                      {application.candidateHeadline ? (
                        <p className="m-0 mt-0.5 text-xs text-ink-500 line-clamp-1">{application.candidateHeadline}</p>
                      ) : (
                        <p className="m-0 mt-0.5 text-xs text-ink-400">Hồ sơ ứng tuyển</p>
                      )}
                    </div>
                  </div>
                </td>
                <td className="px-3 py-3 align-middle text-sm text-ink-600 whitespace-nowrap">
                  {new Date(application.appliedAt).toLocaleDateString("vi-VN")}
                </td>
                <td className="px-3 py-3 align-middle">
                  <Badge tone={statusTone(application.status)}>{translateApplicationStatus(application.status)}</Badge>
                </td>
                <td className="px-4 py-3 align-middle">
                  <MatchRating {...application} compact showScore />
                </td>
                <td className="px-4 py-3 align-middle text-right whitespace-nowrap">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onSelect(application.applicationId)}
                  >
                    Xem hồ sơ →
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
