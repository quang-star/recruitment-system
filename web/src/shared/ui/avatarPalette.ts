const MONOGRAM_PALETTE = [
  "bg-indigo-100 text-indigo-800 ring-1 ring-inset ring-indigo-200/80",
  "bg-emerald-100 text-emerald-800 ring-1 ring-inset ring-emerald-200/80",
  "bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-200/80",
  "bg-rose-100 text-rose-800 ring-1 ring-inset ring-rose-200/80",
  "bg-teal-100 text-teal-800 ring-1 ring-inset ring-teal-200/80",
  "bg-violet-100 text-violet-800 ring-1 ring-inset ring-violet-200/80",
  "bg-sky-100 text-sky-800 ring-1 ring-inset ring-sky-200/80",
  "bg-slate-200 text-slate-800 ring-1 ring-inset ring-slate-300/80"
] as const;

/** Deterministic jewel-tone surface + text class for candidate/user monogram avatars. */
export function getMonogramAvatarClass(seed: string): string {
  const normalized = (seed || "").trim();
  if (!normalized) return MONOGRAM_PALETTE[0];
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return MONOGRAM_PALETTE[Math.abs(hash) % MONOGRAM_PALETTE.length];
}

/** Extracts up to 2 uppercase initials from a full display name (e.g. "Nguyễn Đức Quang" -> "NQ"). */
export function getMonogramInitials(name: string): string {
  const parts = (name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
}
