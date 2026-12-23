package com.smartrecruitment.core.job.application;

import com.smartrecruitment.core.shared.domain.ExternalAiConsent;
import com.smartrecruitment.core.catalog.application.CategoryService;
import com.smartrecruitment.core.catalog.domain.CategoryChoice;
import com.smartrecruitment.core.job.domain.JobCategorySnapshot;

import com.smartrecruitment.core.shared.application.ObjectStorage;
import com.smartrecruitment.core.shared.application.OutboxEventRepository;
import com.smartrecruitment.core.job.domain.EmploymentType;
import com.smartrecruitment.core.job.domain.JdProcessingStatus;
import com.smartrecruitment.core.job.domain.Job;
import com.smartrecruitment.core.job.domain.JobStatus;
import com.smartrecruitment.core.job.domain.JobVersion;
import com.smartrecruitment.core.job.domain.WorkMode;
import com.smartrecruitment.core.recruiter.application.CompanyNotFoundException;
import com.smartrecruitment.core.recruiter.application.CompanyRepository;
import com.smartrecruitment.core.recruiter.domain.CompanyStatus;
import com.smartrecruitment.core.shared.application.PageResult;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
public class JobService {
    private final JobRepository jobs;
    private final CompanyRepository companies;
    private final ObjectStorage storage;
    private final OutboxEventRepository outbox;
    private final ObjectMapper objectMapper;
    private final String storageBucket;
    private final CategoryService categories;

    public JobService(JobRepository jobs, CompanyRepository companies) {
        this(jobs, companies, null, null, null, "smart-recruitment-cv");
    }

    public JobService(JobRepository jobs, CompanyRepository companies, ObjectStorage storage,
                      OutboxEventRepository outbox, ObjectMapper objectMapper,
                      @Value("${core.storage.bucket:smart-recruitment-cv}") String storageBucket) {
        this(jobs, companies, storage, outbox, objectMapper, storageBucket, null);
    }

    @Autowired
    public JobService(JobRepository jobs, CompanyRepository companies, ObjectStorage storage,
                      OutboxEventRepository outbox, ObjectMapper objectMapper,
                      @Value("${core.storage.bucket:smart-recruitment-cv}") String storageBucket, CategoryService categories) {
        this.categories = categories;
        this.jobs = jobs;
        this.companies = companies;
        this.storage = storage;
        this.outbox = outbox;
        this.objectMapper = objectMapper;
        this.storageBucket = storageBucket;
    }

    @Transactional
    public Job create(Long userId, Long companyId, String title, String description, String requirementsText,
                      String benefitsText, String locationText, String countryCode, WorkMode workMode,
                      EmploymentType employmentType, String seniorityLevel, int openings,
                      BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                      boolean salaryNegotiable, OffsetDateTime applicationDeadline) {
        return create(userId, companyId, title, description, requirementsText, benefitsText, locationText,
                countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax,
                salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, UUID.randomUUID());
    }

    @Transactional
    public Job create(Long userId, Long companyId, String title, String description, String requirementsText,
                      String benefitsText, String locationText, String countryCode, WorkMode workMode,
                      EmploymentType employmentType, String seniorityLevel, int openings,
                      BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                      boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId) {
        return create(userId, companyId, title, description, requirementsText, benefitsText, locationText,
                countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax,
                salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, correlationId,
                ExternalAiConsent.declined());
    }

    @Transactional
    public Job create(Long userId, Long companyId, String title, String description, String requirementsText,
                      String benefitsText, String locationText, String countryCode, WorkMode workMode,
                      EmploymentType employmentType, String seniorityLevel, int openings,
                      BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                      boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId, ExternalAiConsent consent) {
        return create(userId, companyId, title, description, requirementsText, benefitsText, locationText, countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, correlationId, consent, null);
    }

    @Transactional
    public Job create(Long userId, Long companyId, String title, String description, String requirementsText,
                      String benefitsText, String locationText, String countryCode, WorkMode workMode,
                      EmploymentType employmentType, String seniorityLevel, int openings,
                      BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                      boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId, ExternalAiConsent consent, CategoryChoice categoryChoice) {
        return create(userId, companyId, title, description, requirementsText, benefitsText, locationText,
                countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax,
                salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, correlationId, consent,
                categoryChoice, null);
    }

    @Transactional
    public Job create(Long userId, Long companyId, String title, String description, String requirementsText,
                      String benefitsText, String locationText, String countryCode, WorkMode workMode,
                      EmploymentType employmentType, String seniorityLevel, int openings,
                      BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                      boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId,
                      ExternalAiConsent consent, CategoryChoice categoryChoice, String province) {
        if (!companies.canRecruit(companyId, userId)) throw new CompanyNotFoundException();
        JobVersion version = version(1, userId, title, description, requirementsText, benefitsText, locationText,
                countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax,
                salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, consent,
                resolveCategory(userId, categoryChoice, title), province);
        Job saved = jobs.insert(Job.draft(companyId, userId, version));
        submitForParsing(saved, correlationId);
        return saved;
    }

    @Transactional(readOnly = true)
    public List<Job> findMine(Long userId, Long companyId) { return jobs.findAllForMember(companyId, userId); }

    @Transactional(readOnly = true)
    public List<Job> findPublished() { return jobs.findPublished(); }

    @Transactional(readOnly = true)
    public Map<Long, Integer> publishedCountsByCompany() { return jobs.publishedCountsByCompany(); }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public JobDiscovery publishedDiscovery() { return jobs.publishedDiscovery(); }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PageResult<Job> searchPublished(JobSearch search) {
        return jobs.searchPublished(search);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PageResult<Job> searchMine(Long userId, Long companyId, JobSearch search) {
        return jobs.searchForMember(companyId, userId, search);
    }

    @Transactional(readOnly = true)
    public Job getMine(Long userId, Long jobId) { return jobs.findByIdForMember(jobId, userId).orElseThrow(JobNotFoundException::new); }

    @Transactional
    public Job updateDraft(Long userId, Long jobId, long expectedVersion, String title, String description,
                           String requirementsText, String benefitsText, String locationText, String countryCode,
                           WorkMode workMode, EmploymentType employmentType, String seniorityLevel, int openings,
                           BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                           boolean salaryNegotiable, OffsetDateTime applicationDeadline) {
        return updateDraft(userId, jobId, expectedVersion, title, description, requirementsText, benefitsText,
                locationText, countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin,
                salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, UUID.randomUUID());
    }

    @Transactional
    public Job updateDraft(Long userId, Long jobId, long expectedVersion, String title, String description,
                           String requirementsText, String benefitsText, String locationText, String countryCode,
                           WorkMode workMode, EmploymentType employmentType, String seniorityLevel, int openings,
                           BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                           boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId) {
        return updateDraft(userId, jobId, expectedVersion, title, description, requirementsText, benefitsText,
                locationText, countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin,
                salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, correlationId,
                ExternalAiConsent.declined());
    }

    @Transactional
    public Job updateDraft(Long userId, Long jobId, long expectedVersion, String title, String description,
                           String requirementsText, String benefitsText, String locationText, String countryCode,
                           WorkMode workMode, EmploymentType employmentType, String seniorityLevel, int openings,
                           BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                           boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId, ExternalAiConsent consent) {
        return updateDraft(userId, jobId, expectedVersion, title, description, requirementsText, benefitsText, locationText, countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, correlationId, consent, null);
    }

    @Transactional
    public Job updateDraft(Long userId, Long jobId, long expectedVersion, String title, String description,
                           String requirementsText, String benefitsText, String locationText, String countryCode,
                           WorkMode workMode, EmploymentType employmentType, String seniorityLevel, int openings,
                           BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                           boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId, ExternalAiConsent consent, CategoryChoice categoryChoice) {
        return updateDraft(userId, jobId, expectedVersion, title, description, requirementsText, benefitsText,
                locationText, countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin,
                salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline, correlationId,
                consent, categoryChoice, null);
    }

    @Transactional
    public Job updateDraft(Long userId, Long jobId, long expectedVersion, String title, String description,
                           String requirementsText, String benefitsText, String locationText, String countryCode,
                           WorkMode workMode, EmploymentType employmentType, String seniorityLevel, int openings,
                           BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                           boolean salaryNegotiable, OffsetDateTime applicationDeadline, UUID correlationId,
                           ExternalAiConsent consent, CategoryChoice categoryChoice, String province) {
        Job existing = getMine(userId, jobId);
        ensureCanRecruit(existing.companyId(), userId);
        if (existing.status() != JobStatus.DRAFT) {
            throw new JobStateException("Only draft jobs can be edited");
        }
        JobVersion existingVersion = existing.activeVersion();
        JobCategorySnapshot resolvedCategory = resolveCategory(userId, categoryChoice, title);
        boolean canReuseVersion = existing.jdProcessingStatus() != JdProcessingStatus.FAILED
                && title != null && existingVersion.title().equals(title.trim())
                && description != null && existingVersion.description().equals(description.trim())
                && requirementsText != null && existingVersion.requirementsText().equals(requirementsText.trim())
                && existingVersion.externalAiConsent().equals(consent)
                && existingVersion.category().equals(resolvedCategory);
        if (canReuseVersion) {
            JobVersion metadataVersion = new JobVersion(
                    existingVersion.id(), existingVersion.versionNumber(),
                    existingVersion.title(), existingVersion.description(), existingVersion.requirementsText(),
                    benefitsText, locationText, countryCode, workMode, employmentType, seniorityLevel,
                    openings, salaryMin, salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable,
                    applicationDeadline, existingVersion.sourceHash(), existingVersion.createdByUserId(),
                    existingVersion.externalAiConsent(), existingVersion.category(), province);
            return jobs.updateDraftMetadata(existing, metadataVersion, expectedVersion, userId)
                    .orElseThrow(JobConflictException::new);
        }
        JobVersion newVersion = version(existingVersion.versionNumber() + 1, userId, title, description,
                requirementsText, benefitsText, locationText, countryCode, workMode, employmentType, seniorityLevel,
                openings, salaryMin, salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, applicationDeadline,
                consent, resolvedCategory, province);
        Job saved = jobs.updateDraft(existing, newVersion, expectedVersion, userId)
                .orElseThrow(JobConflictException::new);
        submitForParsing(saved, correlationId);
        return saved;
    }

    @Transactional
    public Job publish(Long userId, Long jobId, long expectedVersion) {
        Job existing = getMine(userId, jobId);
        ensureCanRecruit(existing.companyId(), userId);
        var company = companies.findByIdForMember(existing.companyId(), userId).orElseThrow(CompanyNotFoundException::new);
        if (company.status() != CompanyStatus.ACTIVE) {
            throw new JobStateException("Company must be approved and ACTIVE before publishing jobs");
        }
        if (existing.status() != JobStatus.DRAFT) {
            throw new JobStateException("Only draft jobs can be published");
        }
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (existing.activeVersion().applicationDeadline() != null
                && !existing.activeVersion().applicationDeadline().isAfter(now)) {
            throw new JobStateException("Application deadline has already passed");
        }
        if (existing.activeVersion().category().supportsMatching() && !jobs.isParsedJdConfirmed(existing.activeVersion().id())) {
            throw new JobStateException("Parsed JD must be confirmed before publishing");
        }
        return jobs.publish(jobId, userId, expectedVersion, now).orElseThrow(JobConflictException::new);
    }

    @Transactional(readOnly = true)
    public void requireRecruitAccessForVersion(Long userId, Long jobVersionId) {
        if (!jobs.canRecruitJobVersion(jobVersionId, userId)) {
            throw new JobNotFoundException();
        }
    }

    @Transactional(readOnly = true)
    public void requirePublicPreviewAccessForVersion(Long jobVersionId) {
        if (!jobs.canPreviewJobVersion(jobVersionId)) {
            throw new JobNotFoundException();
        }
    }

    @Transactional(readOnly = true)
    public JobAnalytics analytics(Long userId, Long jobId) {
        return jobs.analyticsForMember(jobId, userId).orElseThrow(JobNotFoundException::new);
    }

    @Transactional(readOnly = true)
    public List<MatchableJobVersion> findMatchablePublished(MatchableJobFilter filter) {
        return jobs.findMatchablePublished(filter);
    }

    @Transactional(readOnly = true)
    public List<Job> findPublishedByIds(List<Long> jobIds) {
        if (jobIds == null || jobIds.isEmpty()) {
            throw new IllegalArgumentException("ids must not be empty");
        }
        if (jobIds.size() > 50) {
            throw new IllegalArgumentException("ids must contain at most 50 items");
        }
        for (Long id : jobIds) {
            if (id == null || id <= 0) {
                throw new IllegalArgumentException("ids must contain positive business identifiers");
            }
        }
        return jobs.findPublishedByIds(jobIds);
    }

    @Transactional
    public Job close(Long userId, Long jobId, long expectedVersion) {
        Job existing = getMine(userId, jobId);
        ensureCanRecruit(existing.companyId(), userId);
        if (existing.status() != JobStatus.PUBLISHED) {
            throw new JobStateException("Only published jobs can be closed");
        }
        return jobs.close(jobId, userId, expectedVersion, OffsetDateTime.now()).orElseThrow(JobConflictException::new);
    }

    private JobVersion version(int number, Long userId, String title, String description, String requirementsText,
                               String benefitsText, String locationText, String countryCode, WorkMode workMode,
                               EmploymentType employmentType, String seniorityLevel, int openings,
                               BigDecimal salaryMin, BigDecimal salaryMax, String salaryCurrency, String salaryPeriod,
                               boolean salaryNegotiable, OffsetDateTime deadline, ExternalAiConsent consent,
                               JobCategorySnapshot category, String province) {
        return new JobVersion(0L, number, title, description, requirementsText, benefitsText,
                locationText, countryCode, workMode, employmentType, seniorityLevel, openings, salaryMin, salaryMax,
                salaryCurrency, salaryPeriod, salaryNegotiable, deadline, hash(title, description, requirementsText,
                benefitsText, locationText, province, countryCode, workMode, employmentType, seniorityLevel, openings,
                salaryMin, salaryMax, salaryCurrency, salaryPeriod, salaryNegotiable, deadline, category), userId,
                consent, category, province);
    }

    private JobCategorySnapshot resolveCategory(Long actor, CategoryChoice choice, String title) {
        String cleanTitle = title == null ? null : title.trim();
        if (categories == null) {
            if (choice != null) throw new IllegalStateException("Category service is unavailable");
            return JobCategorySnapshot.legacyIt(cleanTitle);
        }
        return categories.resolve(actor, choice, cleanTitle);
    }

    private void ensureCanRecruit(Long companyId, Long userId) {
        if (!companies.canRecruit(companyId, userId)) throw new CompanyNotFoundException();
    }

    private String hash(Object... values) {
        try {
            var digest = java.security.MessageDigest.getInstance("SHA-256");
            return java.util.HexFormat.of().formatHex(digest.digest(java.util.Arrays.deepToString(values).getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (java.security.NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private void submitForParsing(Job job, UUID correlationId) {
        if (storage == null || outbox == null || objectMapper == null) return;
        if (correlationId == null) throw new IllegalArgumentException("Correlation ID is required");
        var version = job.activeVersion();
        if (!version.category().supportsMatching()) {
            outbox.append(JobVersionSubmittedEvent.from(job, "unsupported/" + version.id(), correlationId,
                    OffsetDateTime.now(ZoneOffset.UTC)));
            return;
        }
        String objectKey = "jobs/" + job.id() + "/" + version.id() + ".json";
        byte[] content;
        try {
            content = objectMapper.writeValueAsBytes(new Object() {
                public final String title = version.title();
                public final String description = version.description();
                public final String requirementsText = version.requirementsText();
                public final String sourceHash = version.sourceHash();
                public final JobCategorySnapshot category = version.category();
            });
        } catch (JacksonException exception) {
            throw new IllegalStateException("Could not serialize private JD snapshot", exception);
        }
        try {
            storage.put(objectKey, new ByteArrayInputStream(content), content.length, "application/json");
            outbox.append(JobVersionSubmittedEvent.from(job, storageBucket + "/" + objectKey,
                    correlationId, OffsetDateTime.now(ZoneOffset.UTC)));
        } catch (RuntimeException exception) {
            try { storage.delete(objectKey); } catch (RuntimeException ignored) { }
            throw exception;
        }
    }
}
