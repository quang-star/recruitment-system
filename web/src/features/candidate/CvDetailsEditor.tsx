import { PlusIcon, TrashIcon } from "../../shared/components/Icon";
import { Button, cn } from "../../shared/ui";
import { AutoGrowTextarea } from "./AutoGrowTextarea";

type EvidenceFields = { evidenceIds: string[]; confidence: number };
type Education = EvidenceFields & {
  institutionRedacted: string | null;
  degreeLevel: string | null;
  fieldOfStudy: string | null;
  startMonth: string | null;
  endMonth: string | null;
};
type Language = EvidenceFields & { languageCode: string; proficiency: string | null };
type Project = EvidenceFields & { name: string; description: string | null; skillIds: string[] };
type Certificate = EvidenceFields & { name: string; issuer: string | null; issuedMonth: string | null };

export type CvDetails = {
  education: Education[];
  languages: Language[];
  projects: Project[];
  certificates: Certificate[];
};

export const cvFormLabelClass = "block text-xs font-medium text-ink-600";
export const cvFormInputClass =
  "mt-1.5 h-9 w-full rounded-md border border-border-strong bg-white px-3 text-sm font-normal text-ink-900 placeholder:text-ink-400 transition-colors focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50 disabled:text-ink-600";
export const cvFormTextareaClass =
  "mt-1.5 block w-full min-h-[6.5rem] rounded-md border border-border-strong bg-white px-3 py-2.5 text-sm font-normal leading-relaxed text-ink-900 placeholder:text-ink-400 transition-colors focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50 disabled:text-ink-600";

export function CvSectionHeader({
  title,
  count,
  addLabel,
  onAdd
}: {
  title: string;
  count: number;
  addLabel: string;
  onAdd: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <h4 className="m-0 text-sm font-semibold text-ink-900">{title}</h4>
        {count > 0 && (
          <span className="rounded-sm bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-ink-600 tabular-nums-kpi">
            {count}
          </span>
        )}
      </div>
      <Button type="button" size="sm" variant="secondary" onClick={onAdd}>
        <PlusIcon size={14} aria-hidden="true" />
        <span>{addLabel}</span>
      </Button>
    </div>
  );
}

export function CvEntryRemoveButton({
  ariaLabel,
  onClick,
  className
}: {
  ariaLabel: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={ariaLabel}
      onClick={onClick}
      className={cn("h-7 px-2 text-xs text-ink-500 hover:bg-rose-50 hover:text-rose-600", className)}
    >
      <TrashIcon size={13} aria-hidden="true" />
      <span>Xóa</span>
    </Button>
  );
}

export function CvDetailsEditor({
  value,
  onChange
}: {
  value: CvDetails;
  onChange: (patch: Partial<CvDetails>) => void;
}) {
  const education = value.education ?? [];
  const languages = value.languages ?? [];
  const projects = value.projects ?? [];
  const certificates = value.certificates ?? [];

  return (
    <div className="space-y-6">
      <section className="border-t border-border-subtle pt-6 space-y-3.5">
        <CvSectionHeader
          title="Học vấn"
          count={education.length}
          addLabel="Thêm học vấn"
          onAdd={() =>
            onChange({
              education: [
                ...education,
                {
                  institutionRedacted: null,
                  degreeLevel: null,
                  fieldOfStudy: null,
                  startMonth: null,
                  endMonth: null,
                  evidenceIds: [],
                  confidence: 1
                }
              ]
            })
          }
        />
        {education.length === 0 ? (
          <p className="m-0 text-xs text-ink-500">Chưa có thông tin học vấn nào được trích xuất.</p>
        ) : (
          <div className="divide-y divide-border-subtle">
            {education.map((item, index) => {
              const update = (patch: Partial<Education>) =>
                onChange({ education: education.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)) });
              return (
                <div className="py-4 first:pt-1 last:pb-0 space-y-3" key={index}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink-600">Học vấn {index + 1}</span>
                    <CvEntryRemoveButton
                      ariaLabel={`Xóa học vấn ${index + 1}`}
                      onClick={() => onChange({ education: education.filter((_, i) => i !== index) })}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className={cvFormLabelClass}>
                      Bằng cấp<span className="sr-only"> {index + 1}</span>
                      <select
                        value={item.degreeLevel ?? ""}
                        onChange={(e) => update({ degreeLevel: e.target.value || null })}
                        className={cvFormInputClass}
                      >
                        <option value="">Chưa rõ</option>
                        {[
                          ["HIGH_SCHOOL", "THPT"],
                          ["VOCATIONAL", "Trung cấp"],
                          ["ASSOCIATE", "Cao đẳng"],
                          ["BACHELOR", "Đại học"],
                          ["MASTER", "Thạc sĩ"],
                          ["DOCTORATE", "Tiến sĩ"]
                        ].map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={cvFormLabelClass}>
                      Chuyên ngành<span className="sr-only"> {index + 1}</span>
                      <input
                        maxLength={180}
                        value={item.fieldOfStudy ?? ""}
                        placeholder="Ví dụ: Công nghệ thông tin"
                        onChange={(e) => update({ fieldOfStudy: e.target.value || null })}
                        className={cvFormInputClass}
                      />
                    </label>
                    <label className={cvFormLabelClass}>
                      Bắt đầu học<span className="sr-only"> {index + 1}</span>
                      <input
                        type="month"
                        value={item.startMonth ?? ""}
                        onChange={(e) => update({ startMonth: e.target.value || null })}
                        className={cvFormInputClass}
                      />
                    </label>
                    <label className={cvFormLabelClass}>
                      Kết thúc học<span className="sr-only"> {index + 1}</span>
                      <input
                        type="month"
                        min={item.startMonth ?? undefined}
                        value={item.endMonth ?? ""}
                        onChange={(e) => update({ endMonth: e.target.value || null })}
                        className={cvFormInputClass}
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="border-t border-border-subtle pt-6 space-y-3.5">
        <CvSectionHeader
          title="Ngoại ngữ"
          count={languages.length}
          addLabel="Thêm ngoại ngữ"
          onAdd={() =>
            onChange({
              languages: [
                ...languages,
                { languageCode: "en", proficiency: null, evidenceIds: [], confidence: 1 }
              ]
            })
          }
        />
        {languages.length === 0 ? (
          <p className="m-0 text-xs text-ink-500">Chưa có ngoại ngữ nào được trích xuất.</p>
        ) : (
          <div className="divide-y divide-border-subtle">
            {languages.map((item, index) => {
              const update = (patch: Partial<Language>) =>
                onChange({ languages: languages.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)) });
              return (
                <div
                  className="py-3 first:pt-1 last:pb-0 grid grid-cols-1 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] gap-3 items-end"
                  key={index}
                >
                  <label className={cvFormLabelClass}>
                    Ngôn ngữ<span className="sr-only"> {index + 1}</span>
                    <input
                      maxLength={6}
                      pattern="[a-z]{2,3}(-[A-Z]{2})?"
                      value={item.languageCode}
                      placeholder="en, vi, ja…"
                      onChange={(e) => update({ languageCode: e.target.value })}
                      className={cvFormInputClass}
                    />
                  </label>
                  <label className={cvFormLabelClass}>
                    Trình độ<span className="sr-only"> {index + 1}</span>
                    <input
                      maxLength={80}
                      value={item.proficiency ?? ""}
                      placeholder="B2, IELTS 6.5, N2…"
                      onChange={(e) => update({ proficiency: e.target.value || null })}
                      className={cvFormInputClass}
                    />
                  </label>
                  <div className="flex justify-end">
                    <CvEntryRemoveButton
                      ariaLabel={`Xóa ngoại ngữ ${index + 1}`}
                      onClick={() => onChange({ languages: languages.filter((_, i) => i !== index) })}
                      className="h-9 px-2.5"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="border-t border-border-subtle pt-6 space-y-3.5">
        <CvSectionHeader
          title="Dự án"
          count={projects.length}
          addLabel="Thêm dự án"
          onAdd={() =>
            onChange({
              projects: [
                ...projects,
                { name: "", description: null, skillIds: [], evidenceIds: [], confidence: 1 }
              ]
            })
          }
        />
        {projects.length === 0 ? (
          <p className="m-0 text-xs text-ink-500">Chưa có dự án nào được trích xuất.</p>
        ) : (
          <div className="divide-y divide-border-subtle">
            {projects.map((item, index) => {
              const update = (patch: Partial<Project>) =>
                onChange({ projects: projects.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)) });
              return (
                <div className="py-4 first:pt-1 last:pb-0 space-y-3" key={index}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink-600">Dự án {index + 1}</span>
                    <CvEntryRemoveButton
                      ariaLabel={`Xóa dự án ${index + 1}`}
                      onClick={() => onChange({ projects: projects.filter((_, i) => i !== index) })}
                    />
                  </div>
                  <label className={cvFormLabelClass}>
                    Tên dự án<span className="sr-only"> {index + 1}</span>
                    <input
                      maxLength={240}
                      value={item.name}
                      placeholder="Ví dụ: Hệ thống quản lý tuyển dụng"
                      onChange={(e) => update({ name: e.target.value })}
                      className={cvFormInputClass}
                    />
                  </label>
                  <label className={cvFormLabelClass}>
                    Mô tả dự án<span className="sr-only"> {index + 1}</span>
                    <AutoGrowTextarea
                      maxLength={2000}
                      rows={4}
                      value={item.description ?? ""}
                      placeholder="Vai trò, thời gian, công nghệ và kết quả nổi bật…"
                      onChange={(e) => update({ description: e.target.value || null })}
                      className={cvFormTextareaClass}
                    />
                  </label>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="border-t border-border-subtle pt-6 space-y-3.5">
        <CvSectionHeader
          title="Chứng chỉ"
          count={certificates.length}
          addLabel="Thêm chứng chỉ"
          onAdd={() =>
            onChange({
              certificates: [
                ...certificates,
                { name: "", issuer: null, issuedMonth: null, evidenceIds: [], confidence: 1 }
              ]
            })
          }
        />
        {certificates.length === 0 ? (
          <p className="m-0 text-xs text-ink-500">Chưa có chứng chỉ nào được trích xuất.</p>
        ) : (
          <div className="divide-y divide-border-subtle">
            {certificates.map((item, index) => {
              const update = (patch: Partial<Certificate>) =>
                onChange({
                  certificates: certificates.map((entry, i) => (i === index ? { ...entry, ...patch } : entry))
                });
              return (
                <div className="py-4 first:pt-1 last:pb-0 space-y-3" key={index}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink-600">Chứng chỉ {index + 1}</span>
                    <CvEntryRemoveButton
                      ariaLabel={`Xóa chứng chỉ ${index + 1}`}
                      onClick={() => onChange({ certificates: certificates.filter((_, i) => i !== index) })}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,11rem)] gap-3">
                    <label className={cvFormLabelClass}>
                      Tên chứng chỉ<span className="sr-only"> {index + 1}</span>
                      <input
                        maxLength={240}
                        value={item.name}
                        placeholder="Ví dụ: AWS Certified Developer"
                        onChange={(e) => update({ name: e.target.value })}
                        className={cvFormInputClass}
                      />
                    </label>
                    <label className={cvFormLabelClass}>
                      Đơn vị cấp<span className="sr-only"> {index + 1}</span>
                      <input
                        maxLength={240}
                        value={item.issuer ?? ""}
                        placeholder="Ví dụ: Amazon Web Services"
                        onChange={(e) => update({ issuer: e.target.value || null })}
                        className={cvFormInputClass}
                      />
                    </label>
                    <label className={cvFormLabelClass}>
                      Tháng cấp<span className="sr-only"> {index + 1}</span>
                      <input
                        type="month"
                        value={item.issuedMonth ?? ""}
                        onChange={(e) => update({ issuedMonth: e.target.value || null })}
                        className={cvFormInputClass}
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
