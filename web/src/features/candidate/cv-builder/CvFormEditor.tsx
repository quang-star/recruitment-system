import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "../../../shared/ui";
import {
  createCvEntry,
  getSectionLabel,
  isSafeCvPhotoDataUrl,
  MAX_SECTION_ENTRIES,
  MAX_SECTION_TITLE_LENGTH,
  optionalScalarLimits,
  reorderArray,
  scalarLimits,
  SECTION_LABELS,
  SECTION_LABELS_BY_LANG,
  toggleSectionVisibility,
  type BodySection,
  type CvDocument,
  type CvEntry,
  type Section,
} from "./cvDocument";
import { formatCvLinks, parseCvLinks } from "./cvProfileSync";
import { applyRichFormatToText, type RichFormatAction } from "./cvRichText";

type SectionKey = BodySection | "header";

type Props = {
  doc: CvDocument;
  disabled?: boolean;
  busy?: string | null;
  profileSummary?: { displayName: string; hasAvatar: boolean } | null;
  activeSection?: SectionKey | null;
  onChangeDoc: (next: CvDocument, coalesceKey?: string) => void;
  onUploadAvatar: (file: File) => void;
  onRemoveAvatar: () => void;
  onPullFromProfile: () => void;
  onOpenSyncToProfile: () => void;
  onRequestSuggestion: (section: BodySection) => void;
};

const QUICK_IT_SKILLS = [
  "TypeScript",
  "React",
  "Java",
  "Spring Boot",
  "PostgreSQL",
  "Docker",
  "Kafka",
  "Python",
  "Node.js",
  "SQL",
  "Git",
  "REST API",
] as const;

const OPTIONAL_SECTIONS: readonly Section[] = ["awards", "activities", "hobbies"];

const OPTIONAL_ADD_BUTTON_LABELS: Record<"awards" | "activities" | "hobbies", string> = {
  awards: "+ Thêm mục giải thưởng",
  activities: "+ Thêm mục hoạt động",
  hobbies: "+ Thêm mục sở thích",
};

const inputClass =
  "mt-1 h-9 w-full rounded-md border border-border-strong bg-white px-2.5 text-xs text-ink-900 placeholder:text-ink-400 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-100 disabled:text-ink-500";
const textareaClass =
  "mt-1 w-full rounded-md border border-border-strong bg-white px-2.5 py-2 text-xs text-ink-900 placeholder:text-ink-400 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-100 disabled:text-ink-500";

function entryPlaceholder(section: Section, language: CvDocument["language"]) {
  if (language === "en") {
    switch (section) {
      case "experiences":
        return { title: "Job Title (e.g. Backend Engineer)", subtitle: "Company Name" };
      case "education":
        return { title: "Degree / Major", subtitle: "University / School" };
      case "projects":
        return { title: "Project Name", subtitle: "Role & Team Size" };
      case "certificates":
        return { title: "Certificate Title", subtitle: "Issuing Organization" };
      case "languages":
        return { title: "Language (e.g. English)", subtitle: "Proficiency (e.g. IELTS 7.0)" };
      case "awards":
        return { title: "Award / Honor", subtitle: "Issuing Organization" };
      case "activities":
        return { title: "Club / Volunteer Role", subtitle: "Organization / Event" };
      case "hobbies":
        return { title: "Hobby / Personal Interest", subtitle: "Short note (optional)" };
    }
  }
  switch (section) {
    case "experiences":
      return { title: "Vị trí công việc (VD: Kỹ sư Backend)", subtitle: "Tên công ty / Tổ chức" };
    case "education":
      return { title: "Chuyên ngành / Bằng cấp", subtitle: "Trường học / Cơ sở đào tạo" };
    case "projects":
      return { title: "Tên dự án", subtitle: "Vai trò · Quy mô nhóm" };
    case "certificates":
      return { title: "Tên chứng chỉ / Bằng cấp", subtitle: "Đơn vị cấp" };
    case "languages":
      return { title: "Ngoại ngữ (VD: Tiếng Anh)", subtitle: "Trình độ (VD: IELTS 7.0)" };
    case "awards":
      return { title: "Tên giải thưởng / Danh hiệu", subtitle: "Đơn vị trao giải" };
    case "activities":
      return { title: "Vai trò / Hoạt động ngoại khóa", subtitle: "CLB / Tổ chức" };
    case "hobbies":
      return { title: "Sở thích (VD: Đọc sách công nghệ, Chạy bộ)", subtitle: "Mô tả ngắn (không bắt buộc)" };
  }
}

function RichTextEditorField({
  ariaLabel,
  value,
  maxLength,
  placeholder,
  rows,
  disabled,
  onChangeValue,
}: {
  ariaLabel: string;
  value: string;
  maxLength: number;
  placeholder: string;
  rows: number;
  disabled?: boolean;
  onChangeValue: (next: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  function applyFormat(action: RichFormatAction) {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const result = applyRichFormatToText(value, start, end, action);
    onChangeValue(result.nextValue);
    requestAnimationFrame(() => {
      if (!ref.current) return;
      ref.current.focus();
      ref.current.setSelectionRange(result.nextStart, result.nextEnd);
    });
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-end gap-1">
        <button
          type="button"
          disabled={disabled}
          title="In đậm (**text**)"
          aria-label={`In đậm ${ariaLabel}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => applyFormat("bold")}
          className="cursor-pointer rounded border border-border-subtle bg-white px-2 py-0.5 text-[11px] font-bold text-ink-700 hover:bg-slate-100 disabled:opacity-50"
        >
          B
        </button>
        <button
          type="button"
          disabled={disabled}
          title="In nghiêng (*text*)"
          aria-label={`In nghiêng ${ariaLabel}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => applyFormat("italic")}
          className="cursor-pointer rounded border border-border-subtle bg-white px-2 py-0.5 text-[11px] italic text-ink-700 hover:bg-slate-100 disabled:opacity-50"
        >
          I
        </button>
        <button
          type="button"
          disabled={disabled}
          title="Danh sách dấu đầu dòng (• )"
          aria-label={`Danh sách ${ariaLabel}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => applyFormat("bullet")}
          className="cursor-pointer rounded border border-border-subtle bg-white px-2 py-0.5 text-[11px] font-semibold text-ink-700 hover:bg-slate-100 disabled:opacity-50"
        >
          • Danh sách
        </button>
      </div>
      <textarea
        ref={ref}
        aria-label={ariaLabel}
        rows={rows}
        maxLength={maxLength}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={event => onChangeValue(event.target.value)}
        className={textareaClass}
      />
    </div>
  );
}

export function CvFormEditor({
  doc,
  disabled = false,
  busy = null,
  profileSummary,
  activeSection,
  onChangeDoc,
  onUploadAvatar,
  onRemoveAvatar,
  onPullFromProfile,
  onOpenSyncToProfile,
  onRequestSuggestion,
}: Props) {
  const [expanded, setExpanded] = useState<Set<SectionKey>>(
    () => new Set<SectionKey>(["header", "introduction", "skills", "experiences"]),
  );
  const [skillMode, setSkillMode] = useState<"tags" | "grouped">(() =>
    doc.skills.includes("\n") ? "grouped" : "tags",
  );
  const [tagDraft, setTagDraft] = useState("");
  const sectionRefs = useRef<Partial<Record<SectionKey, HTMLDivElement | null>>>({});

  useEffect(() => {
    if (doc.skills.includes("\n") && skillMode !== "grouped") {
      setSkillMode("grouped");
    }
  }, [doc.skills, skillMode]);

  useEffect(() => {
    if (!activeSection) return;
    setExpanded(prev => {
      if (prev.has(activeSection)) return prev;
      const next = new Set(prev);
      next.add(activeSection);
      return next;
    });
    const node = sectionRefs.current[activeSection];
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [activeSection]);

  const toggleExpand = (key: SectionKey) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const parsedLinks = parseCvLinks(doc.links);
  const updateLinkPart = (field: keyof typeof parsedLinks, value: string) => {
    const nextLinks = formatCvLinks({ ...parsedLinks, [field]: value });
    onChangeDoc({ ...doc, links: nextLinks }, `links:${field}`);
  };

  const skillTokens = doc.skills
    .split(/[,\n]/)
    .map(item => item.trim())
    .filter(Boolean);

  const addSkillTag = (rawTag: string) => {
    const clean = rawTag.replace(/,/g, "").trim();
    if (!clean) return;
    if (skillTokens.some(existing => existing.toLowerCase() === clean.toLowerCase())) {
      setTagDraft("");
      return;
    }
    const next = [...skillTokens, clean].join(", ").slice(0, scalarLimits.skills);
    onChangeDoc({ ...doc, skills: next }, "skills");
    setTagDraft("");
  };

  const removeSkillTag = (indexToRemove: number) => {
    const next = skillTokens.filter((_, idx) => idx !== indexToRemove).join(", ");
    onChangeDoc({ ...doc, skills: next }, "skills");
  };

  const toggleQuickSkill = (skill: string) => {
    const existsIndex = skillTokens.findIndex(item => item.toLowerCase() === skill.toLowerCase());
    if (existsIndex >= 0) {
      removeSkillTag(existsIndex);
    } else {
      addSkillTag(skill);
    }
  };

  const safePhoto = doc.photoDataUrl && isSafeCvPhotoDataUrl(doc.photoDataUrl) ? doc.photoDataUrl : "";

  const handleAvatarSelect = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onUploadAvatar(file);
  };

  const addEntry = (section: Section) => {
    if (doc[section].length >= MAX_SECTION_ENTRIES) return;
    onChangeDoc({
      ...doc,
      [section]: [...doc[section], createCvEntry()],
      hiddenSections: doc.hiddenSections.filter(item => item !== section),
    });
    setExpanded(prev => new Set(prev).add(section));
  };

  const inactiveOptionalSections = OPTIONAL_SECTIONS.filter(
    section => doc[section].length === 0 && !expanded.has(section) && activeSection !== section,
  );

  const visibleFormSections = doc.sectionOrder.filter(section => {
    if (!(OPTIONAL_SECTIONS as readonly string[]).includes(section)) return true;
    return doc[section as Section].length > 0 || expanded.has(section) || activeSection === section;
  });

  return (
    <div className="space-y-3">
      {/* Bi-directional Profile Sync Banner */}
      <div className="rounded-lg border border-brand-200 bg-brand-50/70 p-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="m-0 text-xs font-bold text-brand-900">
              {profileSummary?.displayName
                ? `Liên kết Hồ sơ: ${profileSummary.displayName}`
                : "Đồng bộ với Hồ sơ cá nhân"}
            </p>
            <p className="m-0 mt-0.5 text-[11px] leading-snug text-brand-800/85">
              Tự động nạp thông tin liên hệ, ảnh đại diện hoặc đẩy thay đổi ngược về Hồ sơ.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled || Boolean(busy)}
            onClick={onPullFromProfile}
          >
            {busy === "profile" ? "Đang lấy hồ sơ…" : "Lấy từ Hồ sơ"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={disabled || Boolean(busy)}
            onClick={onOpenSyncToProfile}
          >
            {busy === "syncProfile" ? "Đang đồng bộ…" : "Lưu về Hồ sơ"}
          </Button>
        </div>
      </div>

      {/* Personal Info & Contact Accordion */}
      <div
        ref={node => { sectionRefs.current.header = node; }}
        className={`rounded-lg border bg-white transition ${
          activeSection === "header" ? "border-brand-500 ring-1 ring-brand-500/30" : "border-border-subtle"
        }`}
      >
        <button
          type="button"
          onClick={() => toggleExpand("header")}
          aria-expanded={expanded.has("header")}
          className="flex w-full cursor-pointer items-center justify-between gap-2 bg-transparent px-3.5 py-2.5 text-left"
        >
          <span className="text-xs font-bold uppercase tracking-wide text-ink-800">
            Thông tin cá nhân &amp; Liên hệ
          </span>
          <span className="text-xs font-semibold text-ink-400">
            {expanded.has("header") ? "Thu gọn" : "Mở rộng"}
          </span>
        </button>

        {expanded.has("header") && (
          <div className="space-y-3.5 border-t border-border-subtle px-3.5 py-3">
            {/* Avatar Card Row */}
            <div className="flex items-center gap-3 rounded-lg border border-dashed border-border-strong bg-slate-50/70 p-2.5">
              <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-white flex items-center justify-center">
                {safePhoto ? (
                  <img src={safePhoto} alt="Ảnh thẻ CV" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-[11px] font-medium text-ink-400 text-center px-1">Chưa có ảnh</span>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center rounded-md border border-border-strong bg-white px-2.5 py-1 text-xs font-semibold text-ink-800 hover:bg-slate-50">
                    {safePhoto ? "Đổi ảnh thẻ" : "Tải ảnh thẻ"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label="Chọn ảnh thẻ trong form"
                      disabled={disabled}
                      onChange={handleAvatarSelect}
                      className="sr-only"
                    />
                  </label>
                  {safePhoto && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={onRemoveAvatar}
                    >
                      Xóa ảnh
                    </Button>
                  )}
                </div>
                <p className="m-0 text-[11px] text-ink-500">
                  Hỗ trợ cắt/xoay vuông 1:1. Ảnh có thể đồng bộ về Hồ sơ.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block text-xs font-semibold text-ink-700">
                <span>Họ và tên</span>
                <input
                  type="text"
                  aria-label="Họ và tên"
                  maxLength={scalarLimits.fullName}
                  disabled={disabled}
                  value={doc.fullName}
                  placeholder={doc.language === "en" ? "YOUR FULL NAME" : "Ví dụ: Nguyễn Minh An"}
                  onChange={e => onChangeDoc({ ...doc, fullName: e.target.value }, "fullName")}
                  className={inputClass}
                />
              </label>

              <label className="block text-xs font-semibold text-ink-700">
                <span>Vị trí / tiêu đề nghề nghiệp</span>
                <input
                  type="text"
                  aria-label="Vị trí / tiêu đề nghề nghiệp"
                  maxLength={scalarLimits.headline}
                  disabled={disabled}
                  value={doc.headline}
                  placeholder={doc.language === "en" ? "Target Position" : "Ví dụ: Backend Engineer"}
                  onChange={e => onChangeDoc({ ...doc, headline: e.target.value }, "headline")}
                  className={inputClass}
                />
              </label>

              <label className="block text-xs font-semibold text-ink-700">
                <span>Email liên hệ</span>
                <input
                  type="email"
                  aria-label="Email liên hệ"
                  maxLength={scalarLimits.email}
                  disabled={disabled}
                  value={doc.email}
                  placeholder="email@example.com"
                  onChange={e => onChangeDoc({ ...doc, email: e.target.value }, "email")}
                  className={inputClass}
                />
              </label>

              <label className="block text-xs font-semibold text-ink-700">
                <span>Số điện thoại</span>
                <input
                  type="text"
                  aria-label="Số điện thoại"
                  maxLength={scalarLimits.phone}
                  disabled={disabled}
                  value={doc.phone}
                  placeholder="09xx xxx xxx"
                  onChange={e => onChangeDoc({ ...doc, phone: e.target.value }, "phone")}
                  className={inputClass}
                />
              </label>

              <label className="block text-xs font-semibold text-ink-700 sm:col-span-2">
                <span>Địa điểm</span>
                <input
                  type="text"
                  aria-label="Địa điểm"
                  maxLength={scalarLimits.location}
                  disabled={disabled}
                  value={doc.location}
                  placeholder={doc.language === "en" ? "City, Country" : "Quận/Huyện, Tỉnh/Thành phố"}
                  onChange={e => onChangeDoc({ ...doc, location: e.target.value }, "location")}
                  className={inputClass}
                />
              </label>

              <label className="block text-xs font-semibold text-ink-700">
                <span>Ngày sinh (tuỳ chọn)</span>
                <input
                  type="text"
                  aria-label="Ngày sinh"
                  maxLength={optionalScalarLimits.dateOfBirth}
                  disabled={disabled}
                  value={doc.dateOfBirth}
                  placeholder="DD/MM/YYYY"
                  onChange={e => onChangeDoc({ ...doc, dateOfBirth: e.target.value }, "dateOfBirth")}
                  className={inputClass}
                />
              </label>

              <label className="block text-xs font-semibold text-ink-700">
                <span>Giới tính (tuỳ chọn)</span>
                <input
                  type="text"
                  aria-label="Giới tính"
                  maxLength={optionalScalarLimits.gender}
                  disabled={disabled}
                  value={doc.gender}
                  placeholder={doc.language === "en" ? "Optional" : "Nam / Nữ"}
                  onChange={e => onChangeDoc({ ...doc, gender: e.target.value }, "gender")}
                  className={inputClass}
                />
              </label>
            </div>

            <div className="space-y-2 border-t border-border-subtle pt-2.5">
              <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-ink-500">
                Liên kết chuyên môn
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block text-xs font-semibold text-ink-700">
                  <span>LinkedIn URL</span>
                  <input
                    type="url"
                    aria-label="LinkedIn URL"
                    disabled={disabled}
                    value={parsedLinks.linkedin}
                    placeholder="https://linkedin.com/in/..."
                    onChange={e => updateLinkPart("linkedin", e.target.value)}
                    className={inputClass}
                  />
                </label>

                <label className="block text-xs font-semibold text-ink-700">
                  <span>GitHub URL</span>
                  <input
                    type="url"
                    aria-label="GitHub URL"
                    disabled={disabled}
                    value={parsedLinks.github}
                    placeholder="https://github.com/..."
                    onChange={e => updateLinkPart("github", e.target.value)}
                    className={inputClass}
                  />
                </label>

                <label className="block text-xs font-semibold text-ink-700 sm:col-span-2">
                  <span>Portfolio / Website</span>
                  <input
                    type="url"
                    aria-label="Portfolio / Website"
                    disabled={disabled}
                    value={parsedLinks.portfolio}
                    placeholder="https://portfolio.dev"
                    onChange={e => updateLinkPart("portfolio", e.target.value)}
                    className={inputClass}
                  />
                </label>

                <label className="block text-xs font-semibold text-ink-700 sm:col-span-2">
                  <span>Liên kết khác (mỗi dòng 1 link)</span>
                  <textarea
                    rows={2}
                    aria-label="Liên kết khác"
                    disabled={disabled}
                    value={parsedLinks.other}
                    placeholder="https://..."
                    onChange={e => updateLinkPart("other", e.target.value)}
                    className={textareaClass}
                  />
                </label>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Body Sections */}
      {visibleFormSections.map(section => {
        const isOpen = expanded.has(section);
        const isHidden = doc.hiddenSections.includes(section);
        const stableLabel = SECTION_LABELS[section];
        const displayLabel = getSectionLabel(section, doc.language, doc.sectionTitles);
        const isEntrySection = section !== "introduction" && section !== "skills";
        const entries = isEntrySection ? doc[section as Section] : [];

        return (
          <div
            key={section}
            ref={node => { sectionRefs.current[section] = node; }}
            className={`rounded-lg border bg-white transition ${
              activeSection === section ? "border-brand-500 ring-1 ring-brand-500/30" : "border-border-subtle"
            } ${isHidden ? "opacity-75" : ""}`}
          >
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => toggleExpand(section)}
                aria-expanded={isOpen}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 bg-transparent p-0 text-left"
              >
                <span className="truncate text-xs font-bold uppercase tracking-wide text-ink-800">
                  {displayLabel}
                </span>
                {isEntrySection && (
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-ink-600">
                    {entries.length}
                  </span>
                )}
                {isHidden && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    Đang ẩn
                  </span>
                )}
              </button>
              <div className="flex shrink-0 items-center gap-1">
                {isEntrySection && (
                  <button
                    type="button"
                    disabled={disabled || entries.length >= MAX_SECTION_ENTRIES}
                    onClick={() => addEntry(section as Section)}
                    className="cursor-pointer rounded border border-brand-200 bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 hover:bg-brand-100 disabled:opacity-40"
                  >
                    + Thêm
                  </button>
                )}
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={isHidden ? `Hiện ${stableLabel} trên CV` : `Ẩn ${stableLabel} trên CV`}
                  onClick={() =>
                    onChangeDoc({
                      ...doc,
                      hiddenSections: toggleSectionVisibility(doc.hiddenSections, section),
                    })
                  }
                  className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-ink-500 hover:bg-slate-100"
                >
                  {isHidden ? "Hiện" : "Ẩn"}
                </button>
                <button
                  type="button"
                  onClick={() => toggleExpand(section)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-ink-500 hover:bg-slate-100"
                >
                  {isOpen ? "▾" : "▸"}
                </button>
              </div>
            </div>

            {isOpen && (
              <div className="space-y-3 border-t border-border-subtle px-3.5 py-3">
                <div className="flex items-end justify-between gap-2">
                  <label className="min-w-0 flex-1 text-[11px] font-medium text-ink-600">
                    <span>Tiêu đề hiển thị trên CV</span>
                    <input
                      type="text"
                      aria-label={`Tiêu đề mục ${stableLabel}`}
                      maxLength={MAX_SECTION_TITLE_LENGTH}
                      disabled={disabled}
                      value={doc.sectionTitles[section] ?? ""}
                      placeholder={SECTION_LABELS_BY_LANG[doc.language][section]}
                      onChange={e =>
                        onChangeDoc(
                          {
                            ...doc,
                            sectionTitles: {
                              ...doc.sectionTitles,
                              [section]: e.target.value,
                            },
                          },
                          `title:${section}`,
                        )
                      }
                      className={inputClass}
                    />
                  </label>
                  {(section === "introduction" || section === "skills" || section === "experiences" || section === "projects") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => onRequestSuggestion(section)}
                    >
                      Gợi ý viết
                    </Button>
                  )}
                </div>

                {section === "introduction" && (
                  <RichTextEditorField
                    ariaLabel="Giới thiệu"
                    rows={4}
                    maxLength={scalarLimits.introduction}
                    disabled={disabled}
                    value={doc.introduction}
                    placeholder={
                      doc.language === "en"
                        ? "Summarize your experience, core strengths and career goals..."
                        : "Tóm tắt kinh nghiệm, thế mạnh chuyên môn và mục tiêu nghề nghiệp..."
                    }
                    onChangeValue={nextVal => onChangeDoc({ ...doc, introduction: nextVal }, "introduction")}
                  />
                )}

                {section === "skills" && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-ink-600">Kiểu nhập kỹ năng</span>
                      <div className="inline-flex rounded-md border border-border-subtle bg-slate-50 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setSkillMode("tags")}
                          className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                            skillMode === "tags" ? "bg-white text-brand-700 shadow-2xs" : "text-ink-600"
                          }`}
                        >
                          Dạng thẻ (Tags)
                        </button>
                        <button
                          type="button"
                          onClick={() => setSkillMode("grouped")}
                          className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                            skillMode === "grouped" ? "bg-white text-brand-700 shadow-2xs" : "text-ink-600"
                          }`}
                        >
                          Nhóm theo dòng
                        </button>
                      </div>
                    </div>

                    {skillMode === "tags" ? (
                      <div className="space-y-2">
                        <label className="block text-[11px] font-medium text-ink-600">
                          <span>Danh sách kỹ năng (phân cách bằng dấu phẩy)</span>
                          <input
                            type="text"
                            aria-label="Kỹ năng"
                            maxLength={scalarLimits.skills}
                            disabled={disabled}
                            value={doc.skills}
                            placeholder="VD: Java, Spring Boot, PostgreSQL, React"
                            onChange={e => onChangeDoc({ ...doc, skills: e.target.value }, "skills")}
                            className={inputClass}
                          />
                        </label>

                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            aria-label="Thêm nhanh kỹ năng"
                            disabled={disabled}
                            value={tagDraft}
                            placeholder="Nhập kỹ năng rồi nhấn Enter…"
                            onChange={e => setTagDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === "Enter" || e.key === ",") {
                                e.preventDefault();
                                addSkillTag(tagDraft);
                              }
                            }}
                            className="h-8 flex-1 rounded-md border border-border-subtle bg-slate-50 px-2.5 text-xs text-ink-900 placeholder:text-ink-400 focus:border-brand-600 focus:bg-white focus:outline-none"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={disabled || !tagDraft.trim()}
                            onClick={() => addSkillTag(tagDraft)}
                          >
                            + Thẻ
                          </Button>
                        </div>

                        {skillTokens.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {skillTokens.map((token, idx) => (
                              <span
                                key={`${token}-${idx}`}
                                className="inline-flex items-center gap-1 rounded-md border border-brand-200 bg-brand-50 px-2.5 py-0.5 text-[11px] font-medium text-brand-900"
                              >
                                <span>{token}</span>
                                <button
                                  type="button"
                                  disabled={disabled}
                                  aria-label={`Xóa kỹ năng ${token}`}
                                  onClick={() => removeSkillTag(idx)}
                                  className="cursor-pointer bg-transparent p-0 text-brand-700 hover:text-rose-700"
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="space-y-1">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                            Gợi ý nhanh
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {QUICK_IT_SKILLS.map(skill => {
                              const active = skillTokens.some(t => t.toLowerCase() === skill.toLowerCase());
                              return (
                                <button
                                  key={skill}
                                  type="button"
                                  disabled={disabled}
                                  onClick={() => toggleQuickSkill(skill)}
                                  className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-medium transition ${
                                    active
                                      ? "border-brand-600 bg-brand-600 text-white"
                                      : "border-border-subtle bg-white text-ink-600 hover:border-brand-400"
                                  }`}
                                >
                                  {active ? `✓ ${skill}` : `+ ${skill}`}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <textarea
                        aria-label="Kỹ năng"
                        rows={4}
                        maxLength={scalarLimits.skills}
                        disabled={disabled}
                        value={doc.skills}
                        placeholder={
                          doc.language === "en"
                            ? "Languages & Frameworks: TypeScript, React\nDatabases: PostgreSQL, Redis"
                            : "Ngôn ngữ & Framework: TypeScript, React, Spring Boot\nCơ sở dữ liệu: PostgreSQL, Kafka, Docker"
                        }
                        onChange={e => onChangeDoc({ ...doc, skills: e.target.value }, "skills")}
                        className={textareaClass}
                      />
                    )}
                  </div>
                )}

                {isEntrySection && (
                  <div className="space-y-2.5">
                    {entries.length === 0 ? (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => addEntry(section as Section)}
                        className="w-full cursor-pointer rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-3 py-2 text-left text-xs font-medium text-ink-500 transition hover:border-brand-600 hover:bg-brand-50/40 hover:text-brand-700"
                      >
                        + Thêm dòng {displayLabel.toLowerCase()}
                      </button>
                    ) : (
                      entries.map((entry, idx, arr) => {
                        const ph = entryPlaceholder(section as Section, doc.language);
                        const updateEntry = (patch: Partial<CvEntry>, coalesceField?: string) =>
                          onChangeDoc(
                            {
                              ...doc,
                              [section]: arr.map(item => (item.id === entry.id ? { ...item, ...patch } : item)),
                            },
                            coalesceField ? `${section}:${entry.id}:${coalesceField}` : undefined,
                          );
                        const showDates = section !== "languages" && section !== "hobbies";
                        const invalidRange =
                          Boolean(entry.startMonth && entry.endMonth && entry.startMonth > entry.endMonth);

                        return (
                          <div
                            key={entry.id}
                            className="space-y-2.5 rounded-lg border border-border-subtle bg-slate-50/60 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold text-ink-600">
                                #{idx + 1} · {entry.title.trim() || displayLabel}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={disabled || idx === 0}
                                  aria-label={`Đưa mục ${displayLabel} ${idx + 1} lên`}
                                  onClick={() =>
                                    onChangeDoc({ ...doc, [section]: reorderArray(arr, idx, idx - 1) })
                                  }
                                  className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[11px] text-ink-600 hover:bg-slate-100 disabled:opacity-40"
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  disabled={disabled || idx === arr.length - 1}
                                  aria-label={`Đưa mục ${displayLabel} ${idx + 1} xuống`}
                                  onClick={() =>
                                    onChangeDoc({ ...doc, [section]: reorderArray(arr, idx, idx + 1) })
                                  }
                                  className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[11px] text-ink-600 hover:bg-slate-100 disabled:opacity-40"
                                >
                                  ↓
                                </button>
                                <button
                                  type="button"
                                  disabled={disabled || arr.length >= MAX_SECTION_ENTRIES}
                                  aria-label={`Nhân bản mục ${displayLabel} ${idx + 1}`}
                                  onClick={() => {
                                    const copy: CvEntry = { ...createCvEntry(), ...entry, id: createCvEntry().id };
                                    const nextArr = [...arr.slice(0, idx + 1), copy, ...arr.slice(idx + 1)];
                                    onChangeDoc({ ...doc, [section]: nextArr });
                                  }}
                                  className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[11px] text-ink-600 hover:bg-slate-100 disabled:opacity-40"
                                >
                                  Nhân bản
                                </button>
                                <button
                                  type="button"
                                  disabled={disabled}
                                  onClick={() =>
                                    onChangeDoc({
                                      ...doc,
                                      [section]: arr.filter(item => item.id !== entry.id),
                                    })
                                  }
                                  className="cursor-pointer rounded border border-rose-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
                                >
                                  Xóa
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <label className="block text-[11px] font-semibold text-ink-700">
                                <span>Tiêu đề</span>
                                <input
                                  type="text"
                                  aria-label={`${displayLabel} ${idx + 1} - Tiêu đề`}
                                  maxLength={240}
                                  disabled={disabled}
                                  value={entry.title}
                                  placeholder={ph.title}
                                  onChange={e => updateEntry({ title: e.target.value }, "title")}
                                  className={inputClass}
                                />
                              </label>
                              <label className="block text-[11px] font-semibold text-ink-700">
                                <span>Tổ chức / Ghi chú phụ</span>
                                <input
                                  type="text"
                                  aria-label={`${displayLabel} ${idx + 1} - Tổ chức`}
                                  maxLength={240}
                                  disabled={disabled}
                                  value={entry.subtitle}
                                  placeholder={ph.subtitle}
                                  onChange={e => updateEntry({ subtitle: e.target.value }, "subtitle")}
                                  className={inputClass}
                                />
                              </label>
                            </div>

                            {showDates && (
                              <div className="space-y-1">
                                <div className="grid grid-cols-2 gap-2 items-end">
                                  <label className="block text-[11px] font-semibold text-ink-700">
                                    <span>Từ tháng</span>
                                    <input
                                      type="month"
                                      aria-label={`${displayLabel} ${idx + 1} - Bắt đầu`}
                                      disabled={disabled}
                                      value={entry.startMonth}
                                      onChange={e => updateEntry({ startMonth: e.target.value })}
                                      className={inputClass}
                                    />
                                  </label>
                                  <label className="block text-[11px] font-semibold text-ink-700">
                                    <span>Đến tháng</span>
                                    <input
                                      type="month"
                                      aria-label={`${displayLabel} ${idx + 1} - Kết thúc`}
                                      disabled={disabled || entry.current}
                                      min={entry.startMonth || undefined}
                                      value={entry.current ? "" : entry.endMonth}
                                      onChange={e => updateEntry({ endMonth: e.target.value })}
                                      className={inputClass}
                                    />
                                  </label>
                                </div>
                                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-ink-700">
                                  <input
                                    type="checkbox"
                                    disabled={disabled}
                                    checked={entry.current}
                                    onChange={e =>
                                      updateEntry({
                                        current: e.target.checked,
                                        endMonth: e.target.checked ? "" : entry.endMonth,
                                      })
                                    }
                                  />
                                  <span>{doc.language === "en" ? "Currently active / Present" : "Đang làm việc / Hiện tại"}</span>
                                </label>
                                {invalidRange && (
                                  <p className="m-0 text-[11px] font-medium text-amber-700">
                                    Tháng bắt đầu đang lớn hơn tháng kết thúc.
                                  </p>
                                )}
                              </div>
                            )}

                            <RichTextEditorField
                              ariaLabel={`${displayLabel} ${idx + 1} - Mô tả`}
                              rows={3}
                              maxLength={8000}
                              disabled={disabled}
                              value={entry.description}
                              placeholder={
                                doc.language === "en"
                                  ? "• Key responsibilities & measurable achievements..."
                                  : "• Mô tả công việc chính và thành tích nổi bật..."
                              }
                              onChangeValue={nextVal => updateEntry({ description: nextVal }, "description")}
                            />
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Add Optional Sections Bar */}
      {inactiveOptionalSections.length > 0 && (
        <div className="rounded-lg border border-dashed border-border-strong bg-white p-3 space-y-2">
          <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-ink-500">
            Thêm mục mở rộng
          </p>
          <div className="flex flex-wrap gap-1.5">
            {inactiveOptionalSections.map(section => (
              <button
                key={section}
                type="button"
                disabled={disabled}
                onClick={() => addEntry(section)}
                className="cursor-pointer rounded-md border border-border-subtle bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-ink-700 hover:border-brand-400 hover:bg-brand-50 hover:text-brand-800 disabled:opacity-40"
              >
                {OPTIONAL_ADD_BUTTON_LABELS[section as "awards" | "activities" | "hobbies"]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
