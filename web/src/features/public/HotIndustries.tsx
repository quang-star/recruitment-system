import { JobDiscoveryCategory } from "./types";

type HotIndustriesProps = {
  categories: JobDiscoveryCategory[];
  onSelectCategory?: (category: JobDiscoveryCategory) => void;
};

export function HotIndustries({ categories, onSelectCategory }: HotIndustriesProps) {
  if (!categories.length) return null;

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pb-12">
      <h2 className="mb-4 mt-0 text-xl font-bold tracking-tight text-ink-900">
        Việc làm theo chuyên môn
      </h2>

      <div className="grid grid-cols-1 gap-x-8 border-t border-border-subtle sm:grid-cols-2 lg:grid-cols-3">
        {categories.map((cat) => (
          <button
            key={`${cat.industryId}:${cat.specializationId ?? ""}`}
            type="button"
            onClick={() => onSelectCategory?.(cat)}
            className="group flex items-center justify-between gap-3 border-b border-border-subtle py-3 text-left cursor-pointer"
          >
            <span className="text-sm font-medium text-ink-900 group-hover:text-brand-700 group-hover:underline">
              {cat.name}
            </span>
            <span className="shrink-0 text-xs text-ink-500 tabular-nums-kpi">
              {cat.jobCount} việc làm
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
