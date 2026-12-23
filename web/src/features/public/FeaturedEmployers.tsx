import { ArrowRightIcon, MapPinIcon } from "../../shared/components/Icon";
import { Card } from "../../shared/ui";
import { CompanyCover } from "./CompanyCover";
import { CompanyLogo } from "./CompanyLogo";
import { CompanyInfo, FEATURED_COMPANIES } from "./companyData";

type FeaturedEmployersProps = {
  companies?: CompanyInfo[];
  onSelectCompany?: (companyName: string) => void;
};

export function FeaturedEmployers({ companies, onSelectCompany }: FeaturedEmployersProps) {
  const employers = companies ?? FEATURED_COMPANIES;
  if (!employers.length) return null;

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pb-10">
      <h2 className="mb-4 mt-0 text-xl font-bold tracking-tight text-ink-900">
        Công ty đang tuyển
      </h2>

      <div className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 sm:grid sm:grid-cols-2 lg:grid-cols-3">
        {employers.slice(0, 6).map((company) => {
          const displayLocation =
            company.location && company.location !== "Chưa có thông tin địa điểm"
              ? company.location
              : "Việt Nam";
          return (
          <Card key={company.id} as="article" interactive padding="none" className="flex w-[85%] shrink-0 snap-start flex-col overflow-hidden sm:w-auto">
            <CompanyCover src={company.coverImage} name={company.shortName} eager className="h-28 w-full" />
            <div className="flex flex-1 flex-col gap-3 p-4">
              <CompanyLogo
                src={company.logo}
                name={company.shortName || company.name}
                className="h-14 w-14 rounded-md border border-border-subtle bg-white"
              />
              <div className="min-w-0">
                <h3 className="text-base font-bold text-ink-900 m-0 line-clamp-2">{company.shortName || company.name}</h3>
                <p className="text-sm text-ink-500 m-0 mt-1 flex items-center gap-1 truncate">
                  <MapPinIcon size={13} aria-hidden="true" />
                  <span className="truncate">{displayLocation}</span>
                </p>
                {company.openJobsCount != null && (
                  <p className="text-sm font-semibold text-emerald-700 m-0 mt-1.5">
                    {company.openJobsCount} vị trí đang mở
                  </p>
                )}
              </div>

              {onSelectCompany && (
                <div className="mt-auto pt-3 border-t border-border-subtle/80">
                  <button
                    type="button"
                    aria-label={`Xem việc làm tại ${company.shortName || company.name}`}
                    onClick={() => onSelectCompany(company.id)}
                    className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:text-brand-800 cursor-pointer bg-transparent border-0 p-0"
                  >
                    <span>Xem việc làm</span>
                    <ArrowRightIcon size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </Card>
          );
        })}
      </div>
    </section>
  );
}
