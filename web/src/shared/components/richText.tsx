import DOMPurify from "dompurify";

/** Converts rich HTML (or plain text) into clean plain text for compact card previews and validation. */
export function richTextToPlainText(content: string): string {
  if (!content) return "";
  if (!/<\/?[a-z][\s\S]*>/i.test(content)) return content;
  const withBreaks = content
    .replace(/<\/(?:p|div|li|h[1-6]|ul|ol)>|<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "");
  if (typeof document !== "undefined") {
    const decoder = document.createElement("textarea");
    decoder.innerHTML = withBreaks;
    return decoder.value.replace(/\s+/g, " ").trim();
  }
  return withBreaks.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/**
 * Safely renders rich HTML (or legacy plain text) from job descriptions/requirements/benefits.
 */
export function RichTextContent({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  const looksLikeHtml = /<\/?[a-z][\s\S]*>/i.test(content);
  if (!looksLikeHtml) {
    return (
      <div className={`whitespace-pre-line text-sm text-ink-700 leading-relaxed ${className}`}>
        {content}
      </div>
    );
  }
  const clean = DOMPurify.sanitize(content, {
    ALLOWED_TAGS: ["p", "br", "strong", "b", "em", "i", "ul", "ol", "li", "h3", "h4"],
    ALLOWED_ATTR: [],
  });
  return (
    <div
      className={`text-sm text-ink-700 leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h3]:text-base [&_h3]:font-bold [&_h3]:text-ink-900 [&_h3]:mt-3 [&_h3]:mb-1 [&_p]:my-1.5 ${className}`}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}
