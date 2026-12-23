import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import {
  createCvEntry,
  getSectionLabel,
  isSafeCvPhotoDataUrl,
  MAX_SECTION_TITLE_LENGTH,
  optionalScalarLimits,
  reorderArray,
  reorderSectionOrder,
  scalarLimits,
  SECTION_LABELS,
  SECTION_LABELS_BY_LANG,
  toggleSectionVisibility,
  type BodySection,
  type CvDocument,
  type CvEntry,
  type CvFontFamily,
  type CvFontSize,
  type CvLanguage,
  type CvLineSpacing,
  type Section,
} from "./cvDocument";
import { applyRichFormatToText, parseRichTextLines, type RichFormatAction } from "./cvRichText";

type SectionKey = BodySection | "header";

type Props = {
  doc: CvDocument;
  editable?: boolean;
  disabled?: boolean;
  activeSection?: SectionKey | null;
  onFocusSection?: (section: SectionKey) => void;
  onChangeDoc?: (next: CvDocument, coalesceKey?: string) => void;
  onReorderSection?: (fromIndex: number, toIndex: number) => void;
  onMoveSection?: (index: number, direction: -1 | 1) => void;
  onUploadAvatar?: (file: File) => void;
  onRemoveAvatar?: () => void;
  onRequestSuggestion?: (section: BodySection) => void;
};

const OPTIONAL_SECTIONS = new Set<BodySection>(["awards", "activities", "hobbies"]);

const FONT_FAMILY_CSS: Record<CvFontFamily, string> = {
  sans: '"Noto Sans", ui-sans-serif, system-ui, sans-serif',
  serif: '"Noto Serif", Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
};

const FONT_SIZE_CSS: Record<CvFontSize, { body: string; title: string; subtitle: string; heading: string; meta: string }> = {
  small: { body: "11px", title: "11.5px", subtitle: "10.5px", heading: "12px", meta: "10px" },
  medium: { body: "12px", title: "12.5px", subtitle: "11.5px", heading: "13px", meta: "10.5px" },
  large: { body: "13px", title: "13.5px", subtitle: "12px", heading: "14px", meta: "11px" },
};

const LINE_HEIGHT_CSS: Record<CvLineSpacing, string> = {
  compact: "1.35",
  normal: "1.52",
  relaxed: "1.7",
};

function hasContent(entry: CvEntry): boolean {
  return [entry.title, entry.subtitle, entry.description].some(v => v.trim().length > 0);
}

function formatDates(entry: CvEntry, language: CvLanguage): string {
  const currentLabel = language === "en" ? "Present" : "Hiện tại";
  return [entry.startMonth, entry.current ? currentLabel : entry.endMonth].filter(Boolean).join(" - ");
}

function hasSectionContent(doc: CvDocument, section: BodySection): boolean {
  if (section === "introduction") return doc.introduction.trim().length > 0;
  if (section === "skills") return doc.skills.trim().length > 0;
  return doc[section as Section].some(hasContent);
}

function splitLinkLines(raw: string): string[] {
  if (!raw.trim()) return [];
  const parts = raw.includes("\n") || raw.includes("\r")
    ? raw.split(/\r?\n/)
    : raw.split(/\s+·\s+/);
  return parts.map(item => item.trim()).filter(Boolean);
}

function ContactGlyph({ kind, color }: { kind: "email" | "phone" | "location" | "link"; color: string }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="mt-0.5 shrink-0"
    >
      {kind === "email" && (
        <>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </>
      )}
      {kind === "phone" && (
        <path d="M6.5 4h3l1.5 4-2 1.5a12 12 0 0 0 5.5 5.5L16 13l4 1.5v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.5 6.2 2 2 0 0 1 6.5 4z" />
      )}
      {kind === "location" && (
        <>
          <path d="M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10z" />
          <circle cx="12" cy="11" r="2" />
        </>
      )}
      {kind === "link" && (
        <path d="M10 13a5 5 0 0 0 7.1 0l2.8-2.8a5 5 0 0 0-7.1-7.1L11 4.8M14 11a5 5 0 0 0-7.1 0L4.1 13.8a5 5 0 0 0 7.1 7.1L13 19.2" />
      )}
    </svg>
  );
}

function AvatarSlot({
  photoDataUrl,
  accent,
  round = true,
  inverted = false,
  editable,
  onUploadAvatar,
  onRemoveAvatar,
}: {
  photoDataUrl: string;
  accent: string;
  round?: boolean;
  inverted?: boolean;
  editable: boolean;
  onUploadAvatar?: (file: File) => void;
  onRemoveAvatar?: () => void;
}) {
  const safePhoto = photoDataUrl && isSafeCvPhotoDataUrl(photoDataUrl) ? photoDataUrl : "";
  if (!safePhoto && !editable) return null;

  const shape = round ? "rounded-full" : "rounded-xl";
  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onUploadAvatar?.(file);
  };

  if (!safePhoto) {
    return (
      <label
        className={`flex h-20 w-20 shrink-0 cursor-pointer flex-col items-center justify-center border-2 border-dashed text-center text-[10px] font-medium transition ${shape} ${
          inverted
            ? "border-white/70 bg-white/10 text-white hover:bg-white/20"
            : "border-slate-300 bg-slate-100/70 text-ink-500 hover:border-brand-600 hover:text-brand-700"
        }`}
      >
        <span>+ Ảnh thẻ</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Tải ảnh đại diện CV"
          className="sr-only"
          onChange={handleFile}
        />
      </label>
    );
  }

  return (
    <div className="group/avatar relative shrink-0">
      <img
        src={safePhoto}
        alt="Ảnh đại diện CV"
        style={{ borderColor: inverted ? "#ffffff" : accent }}
        className={`h-20 w-20 border-2 object-cover shadow-xs ${shape}`}
      />
      {editable && (
        <div className="absolute inset-x-0 -bottom-2 flex justify-center gap-1 opacity-0 transition group-hover/avatar:opacity-100 group-focus-within/avatar:opacity-100">
          <label className="cursor-pointer rounded bg-ink-900/90 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-ink-900">
            Đổi
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Đổi ảnh đại diện CV"
              className="sr-only"
              onChange={handleFile}
            />
          </label>
          {onRemoveAvatar && (
            <button
              type="button"
              onClick={onRemoveAvatar}
              className="cursor-pointer rounded bg-rose-700/95 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-rose-800"
            >
              Xóa
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const inlineFieldBase =
  "w-full rounded border border-brand-500 bg-white/95 px-1.5 py-0.5 text-ink-900 focus:outline-none focus:ring-2 focus:ring-brand-500/20";

function RichHtmlText({ text, fontSize, lineHeight }: { text: string; fontSize: string; lineHeight: string }) {
  const lines = parseRichTextLines(text);
  return (
    <div style={{ fontSize, lineHeight }} className="space-y-0.5 text-ink-800">
      {lines.map((line, i) => {
        const inline = line.runs.map((run, idx) => {
          if (run.bold) return <strong key={idx}>{run.text}</strong>;
          if (run.italic) return <em key={idx}>{run.text}</em>;
          return <span key={idx}>{run.text}</span>;
        });
        if (line.isBullet) {
          return (
            <div key={i} className="flex items-start gap-1.5">
              <span aria-hidden="true" className="shrink-0">•</span>
              <span className="min-w-0 flex-1">{inline}</span>
            </div>
          );
        }
        return (
          <p key={i} className="m-0">
            {inline}
          </p>
        );
      })}
    </div>
  );
}

function RichInlineTextarea({
  ariaLabel,
  value,
  maxLength,
  placeholder,
  rows,
  fontSize,
  lineHeight,
  autoFocus,
  onChangeValue,
}: {
  ariaLabel: string;
  value: string;
  maxLength: number;
  placeholder: string;
  rows: number;
  fontSize: string;
  lineHeight: string;
  autoFocus?: boolean;
  onChangeValue: (next: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (autoFocus && ref.current) {
      ref.current.focus();
    }
  }, [autoFocus]);

  const handleFormat = (action: RichFormatAction) => {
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
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-end gap-1">
        <button
          type="button"
          title="In đậm (**text**)"
          aria-label={`In đậm ${ariaLabel}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => handleFormat("bold")}
          className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[10px] font-bold text-ink-700 hover:bg-slate-100"
        >
          B
        </button>
        <button
          type="button"
          title="In nghiêng (*text*)"
          aria-label={`In nghiêng ${ariaLabel}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => handleFormat("italic")}
          className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[10px] italic text-ink-700 hover:bg-slate-100"
        >
          I
        </button>
        <button
          type="button"
          title="Danh sách dấu đầu dòng (• )"
          aria-label={`Danh sách ${ariaLabel}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => handleFormat("bullet")}
          className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[10px] font-semibold text-ink-700 hover:bg-slate-100"
        >
          • List
        </button>
      </div>
      <textarea
        ref={ref}
        aria-label={ariaLabel}
        rows={rows}
        maxLength={maxLength}
        value={value}
        placeholder={placeholder}
        onChange={e => onChangeValue(e.target.value)}
        style={{ fontSize, lineHeight }}
        className={`${inlineFieldBase} resize-y placeholder:text-ink-400`}
      />
    </div>
  );
}

function entryPlaceholder(section: Section, language: CvLanguage) {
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

function SectionBlock({
  section,
  doc,
  accent,
  minimal = false,
  sidebar = false,
  editable = false,
  interactive,
  editingKey,
  onSetEditingKey,
  onFocusSection,
  orderIndex,
  totalSections,
  isDragged,
  isDropTarget,
  isActiveSection,
  onChangeDoc,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMoveSection,
  onRequestSuggestion,
}: {
  section: BodySection;
  doc: CvDocument;
  accent: string;
  minimal?: boolean;
  sidebar?: boolean;
  editable?: boolean;
  interactive: boolean;
  editingKey: string | null;
  onSetEditingKey: (key: string | null) => void;
  onFocusSection?: (section: SectionKey) => void;
  orderIndex: number;
  totalSections: number;
  isDragged: boolean;
  isDropTarget: boolean;
  isActiveSection: boolean;
  onChangeDoc?: (next: CvDocument, coalesceKey?: string) => void;
  onDragStart?: (index: number) => (event: DragEvent<HTMLElement>) => void;
  onDragOver?: (index: number) => (event: DragEvent<HTMLElement>) => void;
  onDrop?: (index: number) => (event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
  onMoveSection?: (index: number, direction: -1 | 1) => void;
  onRequestSuggestion?: (section: BodySection) => void;
}) {
  const hasContentNow = hasSectionContent(doc, section);
  if (!editable && !hasContentNow) return null;
  if (editable && OPTIONAL_SECTIONS.has(section) && doc[section as Section].length === 0) return null;

  const typo = FONT_SIZE_CSS[doc.fontSize];
  const lineHeight = LINE_HEIGHT_CSS[doc.lineSpacing];
  const label = getSectionLabel(section, doc.language, doc.sectionTitles);
  const stableLabel = SECTION_LABELS[section];
  const isEntrySection = section !== "introduction" && section !== "skills";
  const isTimeline = !minimal && !sidebar && (section === "experiences" || section === "projects" || section === "activities");

  const wrapperClass = interactive
    ? `group/sec relative rounded-lg p-1.5 -m-1.5 transition ${
        isDragged
          ? "opacity-50"
          : isDropTarget
            ? "bg-brand-50/50 ring-2 ring-brand-500"
            : isActiveSection
              ? "ring-1 ring-brand-400/70 bg-brand-50/20"
              : "hover:bg-slate-50/75 hover:ring-1 hover:ring-slate-300"
      }`
    : "";

  const dragProps = interactive
    ? {
        draggable: !editable,
        onDragOver: onDragOver?.(orderIndex),
        onDrop: onDrop?.(orderIndex),
        onDragEnd,
      }
    : {};

  function addEntryToSection(target: Section) {
    if (!onChangeDoc) return;
    const entry = createCvEntry();
    onChangeDoc({ ...doc, [target]: [...doc[target], entry] });
    onFocusSection?.(target);
    onSetEditingKey(`entry:${target}:${entry.id}`);
  }

  function hideSection() {
    if (!onChangeDoc) return;
    onChangeDoc({ ...doc, hiddenSections: toggleSectionVisibility(doc.hiddenSections, section) });
  }

  const handleContainerBlur = (key: string) => (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      if (editingKey === key) onSetEditingKey(null);
    }
  };

  const handleEscapeKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onSetEditingKey(null);
    }
  };

  const headingKey = `heading:${section}`;
  const isEditingHeading = editable && editingKey === headingKey;
  const introKey = "intro";
  const isEditingIntro = editable && editingKey === introKey;
  const skillsKey = "skills";
  const isEditingSkills = editable && editingKey === skillsKey;

  return (
    <section
      className={`space-y-1.5 ${wrapperClass}`}
      onClick={() => {
        if (editable) onFocusSection?.(section);
      }}
      {...dragProps}
    >
      {interactive && (
        <div
          className="absolute right-1.5 top-1 z-10 flex flex-wrap items-center gap-0.5 rounded-md border border-border-subtle bg-white/95 px-1.5 py-0.5 text-[10px] text-ink-700 shadow-xs opacity-0 transition group-hover/sec:opacity-100 group-focus-within/sec:opacity-100"
        >
          <span
            draggable
            onDragStart={onDragStart?.(orderIndex)}
            className="cursor-grab px-1 font-bold text-ink-400 select-none"
            title="Kéo khối để đổi vị trí"
            aria-hidden="true"
          >
            ⋮⋮
          </span>
          {onMoveSection && (
            <>
              <button
                type="button"
                disabled={orderIndex === 0}
                aria-label={`Đưa mục ${stableLabel} lên`}
                onClick={e => {
                  e.stopPropagation();
                  onMoveSection(orderIndex, -1);
                }}
                className="cursor-pointer rounded px-1 py-0.5 font-semibold hover:bg-slate-100 disabled:opacity-35"
              >
                ↑
              </button>
              <button
                type="button"
                disabled={orderIndex === totalSections - 1}
                aria-label={`Đưa mục ${stableLabel} xuống`}
                onClick={e => {
                  e.stopPropagation();
                  onMoveSection(orderIndex, 1);
                }}
                className="cursor-pointer rounded px-1 py-0.5 font-semibold hover:bg-slate-100 disabled:opacity-35"
              >
                ↓
              </button>
            </>
          )}
          {editable && isEntrySection && onChangeDoc && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                addEntryToSection(section as Section);
              }}
              className="cursor-pointer rounded px-1.5 py-0.5 font-semibold text-brand-700 hover:bg-brand-50"
            >
              + Thêm
            </button>
          )}
          {editable && onRequestSuggestion && (section === "introduction" || section === "skills" || section === "experiences" || section === "projects") && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onRequestSuggestion(section);
              }}
              className="cursor-pointer rounded px-1.5 py-0.5 font-medium text-ink-600 hover:bg-slate-100"
            >
              Gợi ý
            </button>
          )}
          {editable && onChangeDoc && (
            <button
              type="button"
              aria-label={`Ẩn mục ${stableLabel}`}
              onClick={e => {
                e.stopPropagation();
                hideSection();
              }}
              className="cursor-pointer rounded px-1.5 py-0.5 font-medium text-ink-500 hover:bg-rose-50 hover:text-rose-700"
            >
              Ẩn
            </button>
          )}
        </div>
      )}

      <div
        style={{ borderBottomColor: minimal ? accent : "#e2e8f0" }}
        className="flex items-center gap-1.5 border-b pb-1"
      >
        {!minimal && (
          <span
            aria-hidden="true"
            className="inline-block h-3.5 w-1 shrink-0 rounded-full"
            style={{ backgroundColor: accent }}
          />
        )}
        {isEditingHeading && onChangeDoc ? (
          <div
            className="flex flex-1 items-center gap-1"
            onBlur={handleContainerBlur(headingKey)}
            onKeyDown={handleEscapeKey}
          >
            <input
              type="text"
              autoFocus
              aria-label={`Sửa trực tiếp Tiêu đề mục ${stableLabel}`}
              maxLength={MAX_SECTION_TITLE_LENGTH}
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
                  `preview:title:${section}`,
                )
              }
              style={{
                color: minimal ? "#0f172a" : accent,
                fontSize: typo.heading,
                letterSpacing: minimal ? "0.06em" : undefined,
              }}
              className={`${inlineFieldBase} font-bold ${minimal ? "uppercase" : ""}`}
            />
            <button
              type="button"
              onClick={() => onSetEditingKey(null)}
              className="cursor-pointer rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold text-white"
            >
              Xong
            </button>
          </div>
        ) : editable && onChangeDoc ? (
          <button
            type="button"
            title="Nhấp để đổi tiêu đề mục"
            onClick={e => {
              e.stopPropagation();
              onFocusSection?.(section);
              onSetEditingKey(headingKey);
            }}
            style={{
              color: minimal ? "#0f172a" : accent,
              fontSize: typo.heading,
              letterSpacing: minimal ? "0.06em" : undefined,
            }}
            className={`cursor-text rounded border-0 bg-transparent p-0 text-left font-bold hover:underline ${minimal ? "uppercase" : ""}`}
          >
            {label}
          </button>
        ) : (
          <h4
            style={{
              color: minimal ? "#0f172a" : accent,
              fontSize: typo.heading,
              letterSpacing: minimal ? "0.06em" : undefined,
            }}
            className={`m-0 font-bold ${minimal ? "uppercase" : ""}`}
          >
            {label}
          </h4>
        )}
      </div>

      {section === "introduction" && (
        isEditingIntro && onChangeDoc ? (
          <div
            className="space-y-1 rounded border border-brand-200 bg-white/95 p-1.5"
            onBlur={handleContainerBlur(introKey)}
            onKeyDown={handleEscapeKey}
          >
            <RichInlineTextarea
              ariaLabel="Sửa trực tiếp Giới thiệu"
              autoFocus
              rows={Math.max(3, Math.min(8, doc.introduction.split("\n").length + 1))}
              maxLength={scalarLimits.introduction}
              value={doc.introduction}
              placeholder={
                doc.language === "en"
                  ? "Summarize your experience, core strengths and career goals..."
                  : "Viết mục tiêu nghề nghiệp, thế mạnh chuyên môn và giá trị bạn mang lại..."
              }
              fontSize={typo.body}
              lineHeight={lineHeight}
              onChangeValue={next => onChangeDoc({ ...doc, introduction: next }, "preview:intro")}
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onSetEditingKey(null)}
                className="cursor-pointer rounded bg-brand-600 px-2 py-0.5 text-[10px] font-semibold text-white"
              >
                Xong
              </button>
            </div>
          </div>
        ) : editable && onChangeDoc ? (
          <div
            role="button"
            tabIndex={0}
            title="Nhấp để sửa trực tiếp"
            onClick={e => {
              e.stopPropagation();
              onFocusSection?.("introduction");
              onSetEditingKey(introKey);
            }}
            onKeyDown={e => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onFocusSection?.("introduction");
                onSetEditingKey(introKey);
              }
            }}
            className="cursor-text rounded p-1 -mx-1 transition hover:ring-1 hover:ring-brand-400/70"
          >
            {doc.introduction.trim() ? (
              <RichHtmlText text={doc.introduction.trim()} fontSize={typo.body} lineHeight={lineHeight} />
            ) : (
              <p className="m-0 rounded border border-dashed border-slate-300 bg-slate-50/70 px-2.5 py-2 text-[11px] text-ink-400">
                Nhấp để viết mục tiêu nghề nghiệp…
              </p>
            )}
          </div>
        ) : (
          <RichHtmlText text={doc.introduction.trim()} fontSize={typo.body} lineHeight={lineHeight} />
        )
      )}

      {section === "skills" && (
        isEditingSkills && onChangeDoc ? (
          <div
            className="space-y-1 rounded border border-brand-200 bg-white/95 p-1.5"
            onBlur={handleContainerBlur(skillsKey)}
            onKeyDown={handleEscapeKey}
          >
            <textarea
              autoFocus
              aria-label="Sửa trực tiếp Kỹ năng"
              rows={Math.max(3, Math.min(8, doc.skills.split("\n").length + 1))}
              maxLength={scalarLimits.skills}
              value={doc.skills}
              placeholder={
                doc.language === "en"
                  ? "Enter skills (comma-separated tags or grouped lines)..."
                  : "Nhập kỹ năng chuyên môn (phân cách bằng dấu phẩy hoặc theo từng dòng)..."
              }
              onChange={event => onChangeDoc({ ...doc, skills: event.target.value }, "preview:skills")}
              style={{ fontSize: typo.body, lineHeight }}
              className={`${inlineFieldBase} resize-y placeholder:text-ink-400`}
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onSetEditingKey(null)}
                className="cursor-pointer rounded bg-brand-600 px-2 py-0.5 text-[10px] font-semibold text-white"
              >
                Xong
              </button>
            </div>
          </div>
        ) : (
          (() => {
            const raw = doc.skills.trim();
            const lines = raw.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
            const isTagList = lines.length === 1 && raw.includes(",") && raw.length <= 220;
            const rendered = !raw ? (
              <p className="m-0 rounded border border-dashed border-slate-300 bg-slate-50/70 px-2.5 py-2 text-[11px] text-ink-400">
                Nhấp để nhập kỹ năng chuyên môn…
              </p>
            ) : isTagList ? (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {raw.split(",").map(s => s.trim()).filter(Boolean).slice(0, 24).map((tag, i) => (
                  <span
                    key={i}
                    style={{ borderColor: accent, fontSize: typo.meta }}
                    className={`rounded border bg-slate-50 font-medium text-ink-800 ${
                      sidebar ? "px-1.5 py-0.5" : "px-2 py-0.5"
                    }`}
                  >
                    {tag}
                  </span>
                ))}
              </div>
            ) : (
              <p style={{ fontSize: typo.body, lineHeight }} className="m-0 whitespace-pre-line text-ink-800">
                {raw}
              </p>
            );

            if (editable && onChangeDoc) {
              return (
                <div
                  role="button"
                  tabIndex={0}
                  title="Nhấp để sửa trực tiếp"
                  onClick={e => {
                    e.stopPropagation();
                    onFocusSection?.("skills");
                    onSetEditingKey(skillsKey);
                  }}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onFocusSection?.("skills");
                      onSetEditingKey(skillsKey);
                    }
                  }}
                  className="cursor-text rounded p-1 -mx-1 transition hover:ring-1 hover:ring-brand-400/70"
                >
                  {rendered}
                </div>
              );
            }
            return rendered;
          })()
        )
      )}

      {isEntrySection && (
        <div className="space-y-2.5 pt-0.5">
          {editable && onChangeDoc && doc[section as Section].length === 0 ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                addEntryToSection(section as Section);
              }}
              className="w-full cursor-pointer rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-3 py-2 text-left text-xs font-medium text-ink-500 transition hover:border-brand-600 hover:bg-brand-50/40 hover:text-brand-700"
            >
              + Thêm mục {label.toLowerCase()}
            </button>
          ) : (
            doc[section as Section]
              .filter(entry => editable || hasContent(entry))
              .map((entry, idx, arr) => {
                const entryKey = `entry:${section}:${entry.id}`;
                const isEditingEntry = editable && onChangeDoc && editingKey === entryKey;
                const ph = entryPlaceholder(section as Section, doc.language);
                const period = formatDates(entry, doc.language);

                const updateEntry = (patch: Partial<CvEntry>, coalesceField?: string) =>
                  onChangeDoc?.(
                    {
                      ...doc,
                      [section]: doc[section as Section].map(item =>
                        item.id === entry.id ? { ...item, ...patch } : item,
                      ),
                    },
                    coalesceField ? `preview:${section}:${entry.id}:${coalesceField}` : undefined,
                  );

                if (isEditingEntry) {
                  return (
                    <div
                      key={entry.id}
                      onBlur={handleContainerBlur(entryKey)}
                      onKeyDown={handleEscapeKey}
                      className={`space-y-1.5 rounded-md border border-brand-400 bg-white/95 p-2 shadow-2xs ${
                        isTimeline ? "border-l-2 border-l-brand-600" : ""
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <input
                            type="text"
                            autoFocus
                            aria-label={`Sửa trực tiếp ${label} ${idx + 1} - Tiêu đề`}
                            value={entry.title}
                            maxLength={240}
                            placeholder={ph.title}
                            onChange={e => updateEntry({ title: e.target.value }, "title")}
                            style={{ fontSize: typo.title }}
                            className={`${inlineFieldBase} font-bold`}
                          />
                          <input
                            type="text"
                            aria-label={`Sửa trực tiếp ${label} ${idx + 1} - Tổ chức`}
                            value={entry.subtitle}
                            maxLength={240}
                            placeholder={ph.subtitle}
                            onChange={e => updateEntry({ subtitle: e.target.value }, "subtitle")}
                            style={{ fontSize: typo.subtitle }}
                            className={`${inlineFieldBase} font-medium text-ink-700`}
                          />
                        </div>
                        {section !== "languages" && section !== "hobbies" && (
                          <div className="flex flex-wrap items-center gap-1 text-[10px] text-ink-700">
                            <input
                              type="month"
                              aria-label={`Sửa trực tiếp ${label} ${idx + 1} - Bắt đầu`}
                              value={entry.startMonth}
                              onChange={e => updateEntry({ startMonth: e.target.value })}
                              className="rounded border border-border-strong bg-white px-1 py-0.5 text-[10px]"
                            />
                            <span>–</span>
                            {!entry.current && (
                              <input
                                type="month"
                                aria-label={`Sửa trực tiếp ${label} ${idx + 1} - Kết thúc`}
                                min={entry.startMonth || undefined}
                                value={entry.endMonth}
                                onChange={e => updateEntry({ endMonth: e.target.value })}
                                className="rounded border border-border-strong bg-white px-1 py-0.5 text-[10px]"
                              />
                            )}
                            <label className="inline-flex cursor-pointer items-center gap-1 rounded px-1 text-[10px]">
                              <input
                                type="checkbox"
                                checked={entry.current}
                                onChange={e =>
                                  updateEntry({
                                    current: e.target.checked,
                                    endMonth: e.target.checked ? "" : entry.endMonth,
                                  })
                                }
                              />
                              <span>{doc.language === "en" ? "Now" : "Hiện tại"}</span>
                            </label>
                          </div>
                        )}
                      </div>

                      <RichInlineTextarea
                        ariaLabel={`Sửa trực tiếp ${label} ${idx + 1} - Mô tả`}
                        rows={Math.max(2, Math.min(6, (entry.description || "").split("\n").length))}
                        maxLength={8000}
                        value={entry.description}
                        placeholder={
                          doc.language === "en"
                            ? "• Key responsibilities & measurable achievements..."
                            : "• Mô tả công việc chính và thành tích nổi bật..."
                        }
                        fontSize={typo.body}
                        lineHeight={lineHeight}
                        onChangeValue={nextVal => updateEntry({ description: nextVal }, "description")}
                      />

                      <div className="flex items-center justify-between gap-1 pt-0.5">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() =>
                              onChangeDoc({
                                ...doc,
                                [section]: reorderArray(doc[section as Section], idx, idx - 1),
                              })
                            }
                            className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[10px] text-ink-600 hover:bg-slate-100 disabled:opacity-35"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            disabled={idx === arr.length - 1}
                            onClick={() =>
                              onChangeDoc({
                                ...doc,
                                [section]: reorderArray(doc[section as Section], idx, idx + 1),
                              })
                            }
                            className="cursor-pointer rounded border border-border-subtle bg-white px-1.5 py-0.5 text-[10px] text-ink-600 hover:bg-slate-100 disabled:opacity-35"
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onChangeDoc({
                                ...doc,
                                [section]: doc[section as Section].filter(item => item.id !== entry.id),
                              });
                              onSetEditingKey(null);
                            }}
                            className="cursor-pointer rounded border border-rose-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-50"
                          >
                            Xóa
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => onSetEditingKey(null)}
                          className="cursor-pointer rounded bg-brand-600 px-2 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Xong
                        </button>
                      </div>
                    </div>
                  );
                }

                const entryContent = (
                  <div
                    key={entry.id}
                    role={editable ? "button" : undefined}
                    tabIndex={editable ? 0 : undefined}
                    title={editable ? "Nhấp để sửa trực tiếp" : undefined}
                    onClick={editable ? e => {
                      e.stopPropagation();
                      onFocusSection?.(section);
                      onSetEditingKey(entryKey);
                    } : undefined}
                    onKeyDown={editable ? e => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onFocusSection?.(section);
                        onSetEditingKey(entryKey);
                      }
                    } : undefined}
                    className={`space-y-0.5 ${isTimeline ? "border-l-2 border-slate-200 pl-3" : ""} ${
                      editable ? "cursor-text rounded p-1 -mx-1 transition hover:ring-1 hover:ring-brand-400/70" : ""
                    }`}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <div
                        style={{ fontSize: typo.title }}
                        className={`font-bold ${entry.title.trim() ? "text-ink-900" : "text-ink-400 italic"}`}
                      >
                        {entry.title.trim() || ph.title}
                      </div>
                      {period && (
                        <div style={{ fontSize: typo.meta }} className="font-medium text-ink-500">
                          {period}
                        </div>
                      )}
                    </div>
                    {entry.subtitle.trim() ? (
                      <div style={{ fontSize: typo.subtitle }} className="font-medium text-ink-600">
                        {entry.subtitle.trim()}
                      </div>
                    ) : editable ? (
                      <div style={{ fontSize: typo.subtitle }} className="text-ink-400 italic">
                        {ph.subtitle}
                      </div>
                    ) : null}
                    {entry.description.trim() && (
                      <RichHtmlText text={entry.description.trim()} fontSize={typo.body} lineHeight={lineHeight} />
                    )}
                  </div>
                );

                return entryContent;
              })
          )}
        </div>
      )}
    </section>
  );
}

export function CvLivePreview({
  doc,
  editable = false,
  disabled = false,
  activeSection = null,
  onFocusSection,
  onChangeDoc,
  onReorderSection,
  onMoveSection,
  onUploadAvatar,
  onRemoveAvatar,
  onRequestSuggestion,
}: Props) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!editable || disabled) {
      setEditingKey(null);
    }
  }, [editable, disabled]);

  const interactive = Boolean(editable || onReorderSection || onMoveSection);
  const accent = doc.accentColor;
  const fullName = doc.fullName.trim() || "Họ và tên ứng viên";
  const hiddenSet = new Set(doc.hiddenSections);
  const visibleSections = doc.sectionOrder.filter(section => !hiddenSet.has(section));
  const hasAnyBody = visibleSections.some(section => hasSectionContent(doc, section));
  const typo = FONT_SIZE_CSS[doc.fontSize];

  const handleReorder = (fromIndex: number, toIndex: number) => {
    if (onReorderSection) {
      onReorderSection(fromIndex, toIndex);
    } else if (onChangeDoc) {
      onChangeDoc({ ...doc, sectionOrder: reorderSectionOrder(doc.sectionOrder, fromIndex, toIndex) });
    }
  };

  const handleMoveInList = (list: BodySection[], listIdx: number, direction: -1 | 1) => {
    const targetIdx = listIdx + direction;
    if (listIdx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const fromFull = doc.sectionOrder.indexOf(list[listIdx]);
    const toFull = doc.sectionOrder.indexOf(list[targetIdx]);
    if (fromFull < 0 || toFull < 0) return;
    if (list === visibleSections && onMoveSection && Math.abs(fromFull - toFull) === 1) {
      onMoveSection(fromFull, fromFull < toFull ? 1 : -1);
    } else {
      handleReorder(fromFull, toFull);
    }
  };

  const makeDragStart = (fullIndex: number) => (event: DragEvent<HTMLElement>) => {
    setDragIndex(fullIndex);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(fullIndex));
  };

  const makeDragOver = (fullIndex: number) => (event: DragEvent<HTMLElement>) => {
    if (dragIndex === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropIndex !== fullIndex) setDropIndex(fullIndex);
  };

  const makeDrop = (fullIndex: number) => (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    const raw = event.dataTransfer.getData("text/plain");
    const from = dragIndex ?? (raw !== "" ? Number(raw) : -1);
    if (from >= 0 && from !== fullIndex) {
      handleReorder(from, fullIndex);
    }
    setDragIndex(null);
    setDropIndex(null);
  };

  const clearDrag = () => {
    setDragIndex(null);
    setDropIndex(null);
  };

  const handleContainerBlur = (key: string) => (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      if (editingKey === key) setEditingKey(null);
    }
  };

  const handleEscapeKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      setEditingKey(null);
    }
  };

  const renderSection = (
    section: BodySection,
    opts: { minimal?: boolean; sidebar?: boolean; columnSections?: BodySection[] } = {},
  ) => {
    const columnList = opts.columnSections ?? visibleSections;
    const fullIndex = doc.sectionOrder.indexOf(section);
    const columnIndex = columnList.indexOf(section);
    return (
      <SectionBlock
        key={section}
        section={section}
        doc={doc}
        accent={accent}
        minimal={opts.minimal}
        sidebar={opts.sidebar}
        editable={editable}
        interactive={interactive}
        editingKey={editingKey}
        onSetEditingKey={setEditingKey}
        onFocusSection={onFocusSection}
        orderIndex={columnIndex}
        totalSections={columnList.length}
        isDragged={dragIndex === fullIndex}
        isDropTarget={dropIndex === fullIndex && dragIndex !== fullIndex}
        isActiveSection={editable && activeSection === section}
        onChangeDoc={onChangeDoc}
        onDragStart={() => makeDragStart(fullIndex)}
        onDragOver={() => makeDragOver(fullIndex)}
        onDrop={() => makeDrop(fullIndex)}
        onDragEnd={clearDrag}
        onMoveSection={(idx, dir) => handleMoveInList(columnList, idx, dir)}
        onRequestSuggestion={onRequestSuggestion}
      />
    );
  };

  const renderContactFields = (iconColor: string, textClass: string, stacked = true) => {
    const isEditingContact = editable && onChangeDoc && editingKey === "contact";

    if (isEditingContact) {
      return (
        <div
          onBlur={handleContainerBlur("contact")}
          onKeyDown={handleEscapeKey}
          className="space-y-1.5 rounded-md border border-brand-400 bg-white/95 p-2 text-ink-900 shadow-2xs"
        >
          <div className={stacked ? "space-y-1.5" : "grid grid-cols-1 gap-1.5 sm:grid-cols-2"}>
            <input
              type="email"
              autoFocus
              aria-label="Sửa trực tiếp Email liên hệ"
              maxLength={scalarLimits.email}
              value={doc.email}
              placeholder="email@example.com"
              onChange={e => onChangeDoc({ ...doc, email: e.target.value }, "preview:email")}
              style={{ fontSize: typo.meta }}
              className={inlineFieldBase}
            />
            <input
              type="text"
              aria-label="Sửa trực tiếp Số điện thoại"
              maxLength={scalarLimits.phone}
              value={doc.phone}
              placeholder="09xx xxx xxx"
              onChange={e => onChangeDoc({ ...doc, phone: e.target.value }, "preview:phone")}
              style={{ fontSize: typo.meta }}
              className={inlineFieldBase}
            />
            <input
              type="text"
              aria-label="Sửa trực tiếp Địa điểm"
              maxLength={scalarLimits.location}
              value={doc.location}
              placeholder={doc.language === "en" ? "City, Country" : "Quận/Huyện, Tỉnh/Thành phố"}
              onChange={e => onChangeDoc({ ...doc, location: e.target.value }, "preview:location")}
              style={{ fontSize: typo.meta }}
              className={inlineFieldBase}
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                aria-label="Sửa trực tiếp Ngày sinh"
                maxLength={optionalScalarLimits.dateOfBirth}
                value={doc.dateOfBirth}
                placeholder={doc.language === "en" ? "DOB" : "Ngày sinh"}
                onChange={e => onChangeDoc({ ...doc, dateOfBirth: e.target.value }, "preview:dob")}
                style={{ fontSize: typo.meta }}
                className={inlineFieldBase}
              />
              <input
                type="text"
                aria-label="Sửa trực tiếp Giới tính"
                maxLength={optionalScalarLimits.gender}
                value={doc.gender}
                placeholder={doc.language === "en" ? "Gender" : "Giới tính"}
                onChange={e => onChangeDoc({ ...doc, gender: e.target.value }, "preview:gender")}
                style={{ fontSize: typo.meta }}
                className={inlineFieldBase}
              />
            </div>
            <textarea
              rows={2}
              aria-label="Sửa trực tiếp Liên kết cá nhân"
              maxLength={scalarLimits.links}
              value={doc.links}
              placeholder="https://linkedin.com/in/...&#10;https://github.com/..."
              onChange={e => onChangeDoc({ ...doc, links: e.target.value }, "preview:links")}
              style={{ fontSize: typo.meta }}
              className={`${inlineFieldBase} resize-y ${stacked ? "" : "sm:col-span-2"}`}
            />
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setEditingKey(null)}
              className="cursor-pointer rounded bg-brand-600 px-2 py-0.5 text-[10px] font-semibold text-white"
            >
              Xong
            </button>
          </div>
        </div>
      );
    }

    const items: { kind: "email" | "phone" | "location" | "link"; value: string }[] = [];
    if (doc.email.trim()) items.push({ kind: "email", value: doc.email.trim() });
    if (doc.phone.trim()) items.push({ kind: "phone", value: doc.phone.trim() });
    if (doc.location.trim()) items.push({ kind: "location", value: doc.location.trim() });
    for (const link of splitLinkLines(doc.links)) {
      items.push({ kind: "link", value: link });
    }
    const personal = [doc.dateOfBirth.trim(), doc.gender.trim()].filter(Boolean).join(" · ");

    if (items.length === 0 && !personal) {
      if (!editable) return null;
      return (
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            onFocusSection?.("header");
            setEditingKey("contact");
          }}
          className="w-full cursor-text rounded border border-dashed border-slate-300 bg-slate-50/70 px-2 py-1.5 text-left text-[11px] text-ink-400 hover:border-brand-400"
        >
          Nhấp để thêm email, SĐT, địa điểm, liên kết…
        </button>
      );
    }

    const body = (
      <div className={stacked ? "space-y-1.5" : "flex flex-wrap gap-x-4 gap-y-1"}>
        {items.map((item, i) => (
          <div key={i} style={{ fontSize: typo.meta }} className={`flex items-start gap-1.5 break-words ${textClass}`}>
            <ContactGlyph kind={item.kind} color={iconColor} />
            <span className="break-all">{item.value}</span>
          </div>
        ))}
        {personal && (
          <div style={{ fontSize: typo.meta }} className={`${textClass}`}>
            {personal}
          </div>
        )}
      </div>
    );

    if (editable && onChangeDoc) {
      return (
        <div
          role="button"
          tabIndex={0}
          title="Nhấp để sửa thông tin liên hệ"
          onClick={e => {
            e.stopPropagation();
            onFocusSection?.("header");
            setEditingKey("contact");
          }}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onFocusSection?.("header");
              setEditingKey("contact");
            }
          }}
          className="cursor-text rounded p-1 -mx-1 transition hover:ring-1 hover:ring-brand-400/70"
        >
          {body}
        </div>
      );
    }

    return body;
  };

  const renderIdentityHeader = (inverted = false, centered = false) => {
    const isEditingHeader = editable && onChangeDoc && editingKey === "header";

    if (isEditingHeader) {
      return (
        <div
          onBlur={handleContainerBlur("header")}
          onKeyDown={handleEscapeKey}
          className={`min-w-0 flex-1 space-y-1 rounded-md border border-brand-400 bg-white/95 p-2 text-ink-900 shadow-2xs ${
            centered ? "text-center" : ""
          }`}
        >
          <input
            type="text"
            autoFocus
            aria-label="Sửa trực tiếp Họ và tên"
            maxLength={scalarLimits.fullName}
            value={doc.fullName}
            placeholder={doc.language === "en" ? "YOUR FULL NAME" : "HỌ VÀ TÊN ỨNG VIÊN"}
            onChange={e => onChangeDoc({ ...doc, fullName: e.target.value }, "preview:fullName")}
            className={`${inlineFieldBase} text-xl font-bold leading-snug ${centered ? "text-center" : ""}`}
          />
          <input
            type="text"
            aria-label="Sửa trực tiếp Vị trí ứng tuyển"
            maxLength={scalarLimits.headline}
            value={doc.headline}
            placeholder={doc.language === "en" ? "Target Position / Job Title" : "Vị trí ứng tuyển / Chức danh"}
            onChange={e => onChangeDoc({ ...doc, headline: e.target.value }, "preview:headline")}
            className={`${inlineFieldBase} text-xs font-semibold ${centered ? "text-center" : ""}`}
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setEditingKey(null)}
              className="cursor-pointer rounded bg-brand-600 px-2 py-0.5 text-[10px] font-semibold text-white"
            >
              Xong
            </button>
          </div>
        </div>
      );
    }

    const display = (
      <div className={`min-w-0 flex-1 ${centered ? "text-center" : ""}`}>
        <h3 className={`m-0 text-xl font-bold leading-snug ${inverted ? "text-white" : doc.fullName.trim() ? "text-ink-900" : "text-ink-400"}`}>
          {fullName}
        </h3>
        {doc.headline.trim() ? (
          <p
            style={inverted ? undefined : { color: doc.templateId === "minimal" ? "#475569" : accent }}
            className={`m-0 mt-1 text-xs font-semibold ${inverted ? "text-white/95" : ""}`}
          >
            {doc.headline.trim()}
          </p>
        ) : editable ? (
          <p className={`m-0 mt-1 text-xs font-medium italic ${inverted ? "text-white/75" : "text-ink-400"}`}>
            {doc.language === "en" ? "Click to add target position" : "Nhấp để thêm vị trí ứng tuyển"}
          </p>
        ) : null}
      </div>
    );

    if (editable && onChangeDoc) {
      return (
        <div
          role="button"
          tabIndex={0}
          title="Nhấp để sửa họ tên & chức danh"
          onClick={e => {
            e.stopPropagation();
            onFocusSection?.("header");
            setEditingKey("header");
          }}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onFocusSection?.("header");
              setEditingKey("header");
            }
          }}
          className={`min-w-0 flex-1 cursor-text rounded p-1 -m-1 transition ${
            inverted ? "hover:ring-1 hover:ring-white/80" : "hover:ring-1 hover:ring-brand-400/70"
          }`}
        >
          {display}
        </div>
      );
    }

    return display;
  };

  const wrapEditable = (node: ReactNode) =>
    editable ? (
      <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0">
        {node}
      </fieldset>
    ) : (
      <>{node}</>
    );

  const paperFont = { fontFamily: FONT_FAMILY_CSS[doc.fontFamily] };

  if (doc.templateId === "executive") {
    const sidebarSet = new Set<BodySection>(["skills", "languages", "certificates", "hobbies"]);
    const sidebarSections = visibleSections.filter(section => sidebarSet.has(section));
    const mainSections = visibleSections.filter(section => !sidebarSet.has(section));
    return wrapEditable(
      <article
        aria-label="Bản xem nhanh CV Executive"
        style={paperFont}
        className="overflow-hidden rounded-lg border border-border-subtle bg-white shadow-sm"
      >
        <header
          style={{ backgroundColor: accent }}
          className="flex flex-wrap items-center gap-4 px-6 py-5 text-white"
        >
          <AvatarSlot
            photoDataUrl={doc.photoDataUrl}
            accent="#ffffff"
            round
            inverted
            editable={editable}
            onUploadAvatar={onUploadAvatar}
            onRemoveAvatar={onRemoveAvatar}
          />
          {renderIdentityHeader(true)}
        </header>
        <div className="grid min-h-[1000px] grid-cols-1 sm:grid-cols-3">
          <aside className="space-y-4 border-b border-border-subtle bg-slate-50/90 p-5 sm:border-r sm:border-b-0">
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 border-b border-slate-200 pb-1">
                <span className="inline-block h-3.5 w-1 rounded-full" style={{ backgroundColor: accent }} />
                <h4 style={{ color: accent, fontSize: typo.heading }} className="m-0 font-bold">
                  {doc.language === "en" ? "Contact" : "Liên hệ"}
                </h4>
              </div>
              {renderContactFields(accent, "text-ink-700", true)}
            </div>
            {sidebarSections.map(section => renderSection(section, { sidebar: true, columnSections: sidebarSections }))}
          </aside>
          <div className="space-y-4 p-6 sm:col-span-2">
            {editable || hasAnyBody ? (
              mainSections.map(section => renderSection(section, { columnSections: mainSections }))
            ) : (
              <p className="m-0 text-xs text-ink-400">Nhập giới thiệu, kinh nghiệm hoặc dự án để xem bố cục cột chính…</p>
            )}
          </div>
        </div>
      </article>,
    );
  }

  if (doc.templateId === "modern") {
    const sidebarSet = new Set<BodySection>(["skills", "languages", "certificates", "hobbies"]);
    const sidebarSections = visibleSections.filter(section => sidebarSet.has(section));
    const mainSections = visibleSections.filter(section => !sidebarSet.has(section));
    return wrapEditable(
      <article
        aria-label="Bản xem nhanh CV Modern"
        style={paperFont}
        className="grid min-h-[1123px] grid-cols-1 overflow-hidden rounded-lg border border-border-subtle bg-white shadow-sm sm:grid-cols-3"
      >
        <aside
          style={{ borderTopColor: accent }}
          className="space-y-4 border-t-4 border-b border-border-subtle bg-slate-50 p-4 sm:border-r sm:border-b-0"
        >
          <div className="flex flex-col items-center gap-2.5 text-center">
            <AvatarSlot
              photoDataUrl={doc.photoDataUrl}
              accent={accent}
              round
              editable={editable}
              onUploadAvatar={onUploadAvatar}
              onRemoveAvatar={onRemoveAvatar}
            />
            {renderIdentityHeader(false, true)}
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 border-b border-slate-200 pb-1">
              <span className="inline-block h-3.5 w-1 rounded-full" style={{ backgroundColor: accent }} />
              <h4 style={{ color: accent, fontSize: typo.heading }} className="m-0 font-bold">
                {doc.language === "en" ? "Contact" : "Liên hệ"}
              </h4>
            </div>
            {renderContactFields(accent, "text-ink-700", true)}
          </div>
          {sidebarSections.map(section => renderSection(section, { sidebar: true, columnSections: sidebarSections }))}
        </aside>
        <div className="space-y-4 p-5 sm:col-span-2">
          {editable || hasAnyBody ? (
            mainSections.map(section => renderSection(section, { columnSections: mainSections }))
          ) : (
            <p className="m-0 text-xs text-ink-400">Nhập giới thiệu, kinh nghiệm hoặc dự án để xem bố cục cột chính…</p>
          )}
        </div>
      </article>,
    );
  }

  const minimal = doc.templateId === "minimal";
  return wrapEditable(
    <article
      aria-label={`Bản xem nhanh CV ${minimal ? "Minimal" : "Classic"}`}
      style={paperFont}
      className="min-h-[1123px] space-y-4 rounded-lg border border-border-subtle bg-white p-6 shadow-sm"
    >
      <header
        style={minimal ? { borderLeftColor: accent } : { borderBottomColor: accent }}
        className={`flex flex-wrap items-center justify-between gap-4 ${
          minimal ? "border-l-4 pl-3.5" : "border-b-2 pb-3.5"
        }`}
      >
        <div className="min-w-0 flex-1 space-y-2">
          {renderIdentityHeader(false)}
          {renderContactFields(accent, "text-ink-600", false)}
        </div>
        <AvatarSlot
          photoDataUrl={doc.photoDataUrl}
          accent={accent}
          round={minimal}
          editable={editable}
          onUploadAvatar={onUploadAvatar}
          onRemoveAvatar={onRemoveAvatar}
        />
      </header>
      <div className="space-y-4">
        {editable || hasAnyBody ? (
          visibleSections.map(section => renderSection(section, { minimal, columnSections: visibleSections }))
        ) : (
          <p className="m-0 text-xs text-ink-400">Nội dung bạn nhập sẽ hiển thị trực tiếp tại đây…</p>
        )}
      </div>
    </article>,
  );
}
