package com.smartrecruitment.core.job.api;

import com.smartrecruitment.core.job.domain.EmploymentType;
import com.smartrecruitment.core.job.domain.Job;
import com.smartrecruitment.core.job.domain.JobVersion;
import com.smartrecruitment.core.job.domain.WorkMode;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.OffsetDateTime;

public final class JobApiModels {
    private JobApiModels() {}

    public record JobResponse(Long jobId, Long companyId, Long createdByUserId, String status,
                              OffsetDateTime publishedAt, OffsetDateTime closedAt, long version,
                              Long jobVersionId, int jobVersionNumber, String title, String description,
                              String requirementsText, String benefitsText, String locationText, String province, String countryCode,
                              String workMode, String employmentType, String seniorityLevel, int openings,
                              BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                              boolean salaryNegotiable, OffsetDateTime applicationDeadline, String sourceHash,
                              boolean externalAiConsent, String externalAiPolicyVersion,
                              com.smartrecruitment.core.job.domain.JobCategorySnapshot category, boolean matchingSupported,
                              String jdProcessingStatus) {
        public static JobResponse from(Job job) {
            JobVersion v = job.activeVersion();
            return new JobResponse(job.id(), job.companyId(), job.createdByUserId(), job.status().name(),
                    job.publishedAt(), job.closedAt(), job.version(), v.id(), v.versionNumber(), v.title(),
                    v.description(), v.requirementsText(), v.benefitsText(), v.locationText(), v.province(), v.countryCode(),
                    v.workMode() == null ? null : v.workMode().name(),
                    v.employmentType() == null ? null : v.employmentType().name(), v.seniorityLevel(), v.openings(),
                    v.salaryMin(), v.salaryMax(), v.salaryCurrency(), v.salaryPeriod(), v.salaryNegotiable(),
                    v.applicationDeadline(), v.sourceHash(), v.externalAiConsent().granted(), v.externalAiConsent().policyVersion(),
                    v.category(), v.category().supportsMatching(), job.jdProcessingStatus().name());
        }
    }

    public record PutJobRequest(
            @NotBlank @Size(max = 240) String title,
            @NotBlank @Size(max = 30000) String description,
            @NotBlank @Size(max = 30000) String requirementsText,
            @Size(max = 30000) String benefitsText,
            @Size(max = 300) String locationText,
            @Size(max = 120) String province,
            @Pattern(regexp = "[A-Z]{2}") String countryCode,
            WorkMode workMode,
            EmploymentType employmentType,
            @Size(max = 30) String seniorityLevel,
            @Min(1) int openings,
            BigDecimal salaryMin,
            BigDecimal salaryMax,
            @Pattern(regexp = "[A-Z]{3}") String salaryCurrency,
            @Pattern(regexp = "HOUR|MONTH|YEAR") String salaryPeriod,
            boolean salaryNegotiable,
            OffsetDateTime applicationDeadline,
            Long version,
            boolean externalAiConsent,
            @Size(max = 40) String externalAiPolicyVersion,
            com.smartrecruitment.core.catalog.domain.CategoryChoice category) {
    }
}
