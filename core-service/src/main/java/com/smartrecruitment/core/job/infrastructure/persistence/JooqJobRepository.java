package com.smartrecruitment.core.job.infrastructure.persistence;

import com.smartrecruitment.core.shared.domain.ExternalAiConsent;
import com.smartrecruitment.core.job.domain.JobCategorySnapshot;

import com.smartrecruitment.core.job.application.JobAnalytics;
import com.smartrecruitment.core.job.application.JobSearch;
import com.smartrecruitment.core.job.application.JobDiscovery;
import com.smartrecruitment.core.job.application.JobRepository;
import com.smartrecruitment.core.job.domain.EmploymentType;
import com.smartrecruitment.core.job.domain.JdProcessingStatus;
import com.smartrecruitment.core.job.domain.Job;
import com.smartrecruitment.core.job.domain.JobStatus;
import com.smartrecruitment.core.job.domain.JobVersion;
import com.smartrecruitment.core.job.domain.WorkMode;
import com.smartrecruitment.core.shared.application.PageResult;
import com.smartrecruitment.core.shared.infrastructure.SearchText;
import com.smartrecruitment.core.shared.infrastructure.persistence.TimestampGuards;

import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.SortField;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.Collectors;

import com.smartrecruitment.core.job.application.MatchableJobFilter;
import com.smartrecruitment.core.job.application.MatchableJobVersion;

import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.ApplicationStatusHistory.APPLICATION_STATUS_HISTORY;
import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.Applications.APPLICATIONS;
import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.Companies.COMPANIES;
import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.CompanyMembers.COMPANY_MEMBERS;
import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.JobProcessingProjections.JOB_PROCESSING_PROJECTIONS;
import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.JobVersions.JOB_VERSIONS;
import static com.smartrecruitment.core.infrastructure.jooq.generated.tables.Jobs.JOBS;

@Repository
public class JooqJobRepository implements JobRepository {
    private final DSLContext dsl;

    public JooqJobRepository(DSLContext dsl) { this.dsl = dsl; }

    private Condition publishedVisibility() {
        return JOBS.STATUS.eq(JobStatus.PUBLISHED.name())
                .and(COMPANIES.STATUS.eq("ACTIVE"))
                .and(JOB_VERSIONS.APPLICATION_DEADLINE.isNull()
                        .or(JOB_VERSIONS.APPLICATION_DEADLINE.gt(OffsetDateTime.now(ZoneOffset.UTC))));
    }

    @Override
    public JobDiscovery publishedDiscovery() {
        Condition visible = publishedVisibility();
        var location = DSL.trim(DSL.coalesce(
                DSL.nullif(DSL.trim(JOB_VERSIONS.PROVINCE), DSL.inline("")),
                JOB_VERSIONS.LOCATION_TEXT
        ));
        var locations = dsl.select(location).from(JOBS)
                .join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .where(visible).and(location.isNotNull()).and(location.ne(""))
                .groupBy(location).orderBy(DSL.count().desc(), location.asc()).limit(100)
                .fetch(location);

        var hasSpecialization = JOB_VERSIONS.SPECIALIZATION_ID.isNotNull()
                .and(DSL.trim(JOB_VERSIONS.SPECIALIZATION_NAME).ne(DSL.inline("")));
        var specializationId = DSL.when(hasSpecialization, JOB_VERSIONS.SPECIALIZATION_ID)
                .otherwise(DSL.inline((Long) null));
        var name = DSL.when(hasSpecialization, JOB_VERSIONS.SPECIALIZATION_NAME)
                .otherwise(JOB_VERSIONS.INDUSTRY_NAME);
        // Snapshot labels can differ after a rename; counts and filters share the same identities.
        var label = DSL.min(name);
        var categories = dsl.select(JOB_VERSIONS.INDUSTRY_ID, specializationId, label, DSL.count())
                .from(JOBS).join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .where(visible).and(JOB_VERSIONS.INDUSTRY_ID.isNotNull())
                .groupBy(JOB_VERSIONS.INDUSTRY_ID, specializationId)
                .orderBy(DSL.count().desc(), label.asc(), JOB_VERSIONS.INDUSTRY_ID.asc(), specializationId.asc())
                .limit(12).fetch(record -> new JobDiscovery.Category(record.value1(), record.value2(),
                        record.value3(), record.value4()));
        return new JobDiscovery(locations, categories);
    }

    @Override
    public Map<Long, Integer> publishedCountsByCompany() {
        return dsl.select(COMPANIES.ID, DSL.count()).from(JOBS)
                .join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .where(JOBS.STATUS.eq("PUBLISHED"))
                .and(COMPANIES.STATUS.eq("ACTIVE"))
                .and(JOB_VERSIONS.APPLICATION_DEADLINE.isNull()
                        .or(JOB_VERSIONS.APPLICATION_DEADLINE.gt(OffsetDateTime.now(ZoneOffset.UTC))))
                .groupBy(COMPANIES.ID).fetchMap(COMPANIES.ID, DSL.count());
    }

    @Override
    public PageResult<Job> searchPublished(JobSearch search) {
        return search(search, publishedVisibility(), JOBS.PUBLISHED_AT);
    }

    @Override
    public List<MatchableJobVersion> findMatchablePublished(MatchableJobFilter filter) {
        Condition filters = publishedVisibility()
                .and(JOB_VERSIONS.MATCHING_DOMAIN.eq(JobCategorySnapshot.MatchingDomain.IT.name()));
        filters = applyCommonFilters(filters, filter.industryId(), filter.specializationId(), null,
                null, null, filter.location(), filter.workMode(), null, filter.seniority(),
                filter.employmentType(), filter.minSalary(), filter.maxSalary());
        return dsl.select(JOBS.ID, JOB_VERSIONS.ID, COMPANIES.ID)
                .from(JOBS).join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .where(filters)
                .orderBy(JOBS.PUBLISHED_AT.desc().nullsLast(), JOBS.ID.asc())
                .limit(filter.limit())
                .fetch(record -> new MatchableJobVersion(record.value1(), record.value2(), record.value3()));
    }

    @Override
    public List<Job> findPublishedByIds(List<Long> jobIds) {
        if (jobIds == null || jobIds.isEmpty()) {
            return List.of();
        }
        var uniqueIds = new LinkedHashSet<>(jobIds);
        Map<Long, Job> byId = dsl.select(JOBS.fields()).select(JOB_VERSIONS.fields()).select(COMPANIES.ID)
                .select(JOB_PROCESSING_PROJECTIONS.STATUS)
                .from(JOBS).join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .leftJoin(JOB_PROCESSING_PROJECTIONS).on(JOB_PROCESSING_PROJECTIONS.JOB_VERSION_ID.eq(JOB_VERSIONS.ID))
                .where(publishedVisibility().and(JOBS.ID.in(uniqueIds)))
                .fetch(record -> toDomain(record.into(JOBS), record.into(JOB_VERSIONS), record.get(COMPANIES.ID),
                        record.get(JOB_PROCESSING_PROJECTIONS.STATUS)))
                .stream()
                .collect(Collectors.toMap(Job::id, Function.identity(), (first, ignored) -> first));
        return uniqueIds.stream().map(byId::get).filter(Objects::nonNull).toList();
    }

    @Override
    public PageResult<Job> searchForMember(Long companyId, Long userId, JobSearch search) {
        Condition visibility = COMPANIES.ID.eq(companyId).and(DSL.exists(dsl.selectOne()
                .from(COMPANY_MEMBERS).where(COMPANY_MEMBERS.COMPANY_ID.eq(COMPANIES.ID))
                .and(COMPANY_MEMBERS.USER_ID.eq(userId)).and(COMPANY_MEMBERS.STATUS.eq("ACTIVE"))));
        return search(search, visibility, JOBS.UPDATED_AT);
    }

    private Condition applyCommonFilters(Condition filters, Long industryId, Long specializationId, Long positionId,
                                         Long companyId, Long jobId, String location, WorkMode workMode,
                                         JobStatus status, String seniority, EmploymentType employmentType,
                                         Long minSalary, Long maxSalary) {
        if (industryId != null) filters = filters.and(categoryFilter(JOB_VERSIONS.INDUSTRY_ID, industryId));
        if (specializationId != null) filters = filters.and(categoryFilter(JOB_VERSIONS.SPECIALIZATION_ID, specializationId));
        if (positionId != null) filters = filters.and(categoryFilter(JOB_VERSIONS.POSITION_ID, positionId));
        if (companyId != null) filters = filters.and(COMPANIES.ID.eq(companyId));
        if (jobId != null) filters = filters.and(JOBS.ID.eq(jobId));
        if (!location.isEmpty()) {
            filters = filters.and(
                    SearchText.contains(JOB_VERSIONS.PROVINCE, location)
                            .or(SearchText.contains(JOB_VERSIONS.LOCATION_TEXT, location))
            );
        }
        if (workMode != null) filters = filters.and(JOB_VERSIONS.WORK_MODE.eq(workMode.name()));
        if (status != null) filters = filters.and(JOBS.STATUS.eq(status.name()));
        if (!seniority.isEmpty()) {
            Condition levels = DSL.falseCondition();
            for (String level : seniority.split("\\|")) {
                if (!level.isBlank()) levels = levels.or(SearchText.contains(JOB_VERSIONS.SENIORITY_LEVEL, level.strip()));
            }
            filters = filters.and(levels);
        }
        if (employmentType != null) filters = filters.and(JOB_VERSIONS.EMPLOYMENT_TYPE.eq(employmentType.name()));
        if (minSalary != null || maxSalary != null) {
            filters = filters.and(JOB_VERSIONS.SALARY_NEGOTIABLE.isFalse())
                    .and(JOB_VERSIONS.SALARY_CURRENCY.eq("VND"))
                    .and(JOB_VERSIONS.SALARY_PERIOD.eq("MONTH"));
        }
        if (minSalary != null) {
            var min = BigDecimal.valueOf(minSalary);
            filters = filters.and(JOB_VERSIONS.SALARY_MAX.ge(min)
                    .or(JOB_VERSIONS.SALARY_MAX.isNull().and(JOB_VERSIONS.SALARY_MIN.ge(min))));
        }
        if (maxSalary != null) {
            var max = BigDecimal.valueOf(maxSalary);
            filters = filters.and(JOB_VERSIONS.SALARY_MIN.le(max)
                    .or(JOB_VERSIONS.SALARY_MIN.isNull().and(JOB_VERSIONS.SALARY_MAX.le(max))));
        }
        return filters;
    }

    private PageResult<Job> search(JobSearch search, Condition visibility,
                                   org.jooq.Field<OffsetDateTime> timestamp) {
        Condition filters = visibility;
        if (!search.q().isEmpty()) filters = filters.and(SearchText.contains(JOB_VERSIONS.TITLE, search.q())
                .or(SearchText.contains(JOB_VERSIONS.INDUSTRY_NAME, search.q()))
                .or(SearchText.contains(JOB_VERSIONS.SPECIALIZATION_NAME, search.q()))
                .or(SearchText.contains(JOB_VERSIONS.POSITION_NAME, search.q()))
                .or(SearchText.contains(JOB_VERSIONS.DESCRIPTION, search.q()))
                .or(SearchText.contains(JOB_VERSIONS.REQUIREMENTS_TEXT, search.q()))
                .or(SearchText.contains(JOB_VERSIONS.PROVINCE, search.q()))
                .or(SearchText.contains(JOB_VERSIONS.LOCATION_TEXT, search.q()))
                .or(SearchText.contains(COMPANIES.DISPLAY_NAME, search.q()))
                .or(SearchText.contains(COMPANIES.LEGAL_NAME, search.q())));
        filters = applyCommonFilters(filters, search.industryId(), search.specializationId(), search.positionId(),
                search.companyId(), search.jobId(), search.location(), search.workMode(), search.status(),
                search.seniority(), search.employmentType(), search.minSalary(), search.maxSalary());
        var query = dsl.select(JOBS.fields()).select(JOB_VERSIONS.fields()).select(COMPANIES.ID)
                .select(JOB_PROCESSING_PROJECTIONS.STATUS)
                .from(JOBS).join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .leftJoin(JOB_PROCESSING_PROJECTIONS).on(JOB_PROCESSING_PROJECTIONS.JOB_VERSION_ID.eq(JOB_VERSIONS.ID))
                .where(filters);
        long total = dsl.fetchCount(query);
        List<SortField<?>> orders = new ArrayList<>();
        switch (search.sort()) {
            case "oldest" -> orders.add(timestamp.asc().nullsLast());
            case "title" -> orders.add(DSL.lower(JOB_VERSIONS.TITLE).asc());
            case "salary_desc" -> {
                orders.add(DSL.when(JOB_VERSIONS.SALARY_NEGOTIABLE.isFalse()
                        .and(JOB_VERSIONS.SALARY_CURRENCY.eq("VND"))
                        .and(JOB_VERSIONS.SALARY_PERIOD.eq("MONTH"))
                        .and(JOB_VERSIONS.SALARY_MAX.isNotNull().or(JOB_VERSIONS.SALARY_MIN.isNotNull())), 1)
                        .otherwise(0).desc());
                orders.add(DSL.coalesce(JOB_VERSIONS.SALARY_MAX, JOB_VERSIONS.SALARY_MIN).desc().nullsLast());
            }
            default -> orders.add(timestamp.desc().nullsLast());
        }
        orders.add(JOBS.ID.asc());
        var items = query.orderBy(orders).limit(search.size()).offset(search.offset())
                .fetch(record -> toDomain(record.into(JOBS), record.into(JOB_VERSIONS), record.get(COMPANIES.ID),
                        record.get(JOB_PROCESSING_PROJECTIONS.STATUS)));
        return new PageResult<>(items, total, search.page(), search.size());
    }

    @Override
    public Job insert(Job job) {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        Long companyInternalId = dsl.select(COMPANIES.ID).from(COMPANIES)
                .where(COMPANIES.ID.eq(job.companyId())).fetchOne(COMPANIES.ID);
        if (companyInternalId == null) throw new IllegalStateException("Company was not found");
        var jobRecord = dsl.insertInto(JOBS)

                .set(JOBS.COMPANY_ID, companyInternalId)
                .set(JOBS.CREATED_BY_USER_ID, job.createdByUserId())
                .set(JOBS.STATUS, job.status().name())
                .set(JOBS.CREATED_AT, now)
                .set(JOBS.UPDATED_AT, now)
                .set(JOBS.VERSION, 0L)
                .returning().fetchOne();
        if (jobRecord == null) throw new IllegalStateException("Insert job returned no record");
        var versionRecord = insertVersion(jobRecord.getId(), job.activeVersion());
        dsl.update(JOBS).set(JOBS.ACTIVE_VERSION_ID, versionRecord.getId())
                .where(JOBS.ID.eq(jobRecord.getId())).execute();
        return toDomain(jobRecord, versionRecord, job.companyId());
    }

    @Override
    public Optional<Job> findByIdForMember(Long jobId, Long userId) {
        return baseQuery(userId).and(JOBS.ID.eq(jobId)).fetchOptional(record ->
                toDomain(record.into(JOBS), record.into(JOB_VERSIONS), record.get(COMPANIES.ID),
                        record.get(JOB_PROCESSING_PROJECTIONS.STATUS)));
    }

    @Override
    public List<Job> findAllForMember(Long companyId, Long userId) {
        return baseQuery(userId).and(COMPANIES.ID.eq(companyId))
                .orderBy(JOBS.UPDATED_AT.desc())
                .fetch(record -> toDomain(record.into(JOBS), record.into(JOB_VERSIONS), companyId,
                        record.get(JOB_PROCESSING_PROJECTIONS.STATUS)));
    }

    @Override
    public List<Job> findPublished() {
        return dsl.select(JOBS.fields()).select(JOB_VERSIONS.fields()).select(COMPANIES.ID)
                .select(JOB_PROCESSING_PROJECTIONS.STATUS)
                .from(JOBS).join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .leftJoin(JOB_PROCESSING_PROJECTIONS).on(JOB_PROCESSING_PROJECTIONS.JOB_VERSION_ID.eq(JOB_VERSIONS.ID))
                .where(JOBS.STATUS.eq(JobStatus.PUBLISHED.name()))
                .and(COMPANIES.STATUS.eq("ACTIVE"))
                .and(JOB_VERSIONS.APPLICATION_DEADLINE.isNull()
                        .or(JOB_VERSIONS.APPLICATION_DEADLINE.gt(OffsetDateTime.now(ZoneOffset.UTC))))
                .orderBy(JOBS.PUBLISHED_AT.desc())
                .fetch(record -> toDomain(record.into(JOBS), record.into(JOB_VERSIONS), record.get(COMPANIES.ID),
                        record.get(JOB_PROCESSING_PROJECTIONS.STATUS)));
    }

    @Override
    public boolean isParsedJdConfirmed(Long jobVersionId) {
        return dsl.fetchExists(dsl.selectOne()
                .from(JOB_PROCESSING_PROJECTIONS)
                .where(JOB_PROCESSING_PROJECTIONS.JOB_VERSION_ID.eq(jobVersionId))
                .and(JOB_PROCESSING_PROJECTIONS.STATUS.eq("CONFIRMED")));
    }

    @Override
    public Optional<Job> updateDraft(Job job, JobVersion newVersion, long expectedVersion, Long userId) {
        Long internalId = internalId(job.id());
        if (internalId == null) return Optional.empty();
        var updated = dsl.update(JOBS)
                .set(JOBS.UPDATED_AT, TimestampGuards.atLeast(JOBS.CREATED_AT, OffsetDateTime.now(ZoneOffset.UTC)))
                .set(JOBS.VERSION, JOBS.VERSION.plus(1L))
                .where(JOBS.ID.eq(internalId)).and(JOBS.STATUS.eq(JobStatus.DRAFT.name()))
                .and(JOBS.VERSION.eq(expectedVersion)).execute();
        if (updated != 1) return Optional.empty();
        var versionRecord = insertVersion(internalId, newVersion);
        dsl.update(JOBS).set(JOBS.ACTIVE_VERSION_ID, versionRecord.getId())
                .where(JOBS.ID.eq(internalId)).execute();
        return findByIdForMember(job.id(), userId);
    }

    @Override
    public Optional<Job> updateDraftMetadata(Job job, JobVersion updatedVersion, long expectedVersion, Long userId) {
        Long internalId = internalId(job.id());
        if (internalId == null) return Optional.empty();
        var updated = dsl.update(JOBS)
                .set(JOBS.UPDATED_AT, TimestampGuards.atLeast(JOBS.CREATED_AT, OffsetDateTime.now(ZoneOffset.UTC)))
                .set(JOBS.VERSION, JOBS.VERSION.plus(1L))
                .where(JOBS.ID.eq(internalId))
                .and(JOBS.STATUS.eq(JobStatus.DRAFT.name()))
                .and(JOBS.ACTIVE_VERSION_ID.eq(updatedVersion.id()))
                .and(JOBS.VERSION.eq(expectedVersion))
                .execute();
        if (updated != 1) return Optional.empty();
        dsl.update(JOB_VERSIONS)
                .set(JOB_VERSIONS.BENEFITS_TEXT, updatedVersion.benefitsText())
                .set(JOB_VERSIONS.LOCATION_TEXT, updatedVersion.locationText())
                .set(JOB_VERSIONS.PROVINCE, updatedVersion.province())
                .set(JOB_VERSIONS.COUNTRY_CODE, updatedVersion.countryCode())
                .set(JOB_VERSIONS.WORK_MODE, updatedVersion.workMode() == null ? null : updatedVersion.workMode().name())
                .set(JOB_VERSIONS.EMPLOYMENT_TYPE, updatedVersion.employmentType() == null ? null : updatedVersion.employmentType().name())
                .set(JOB_VERSIONS.SENIORITY_LEVEL, updatedVersion.seniorityLevel())
                .set(JOB_VERSIONS.OPENINGS, updatedVersion.openings())
                .set(JOB_VERSIONS.SALARY_MIN, updatedVersion.salaryMin())
                .set(JOB_VERSIONS.SALARY_MAX, updatedVersion.salaryMax())
                .set(JOB_VERSIONS.SALARY_CURRENCY, updatedVersion.salaryCurrency())
                .set(JOB_VERSIONS.SALARY_PERIOD, updatedVersion.salaryPeriod())
                .set(JOB_VERSIONS.SALARY_NEGOTIABLE, updatedVersion.salaryNegotiable())
                .set(JOB_VERSIONS.APPLICATION_DEADLINE, updatedVersion.applicationDeadline())
                .where(JOB_VERSIONS.ID.eq(updatedVersion.id()))
                .and(JOB_VERSIONS.JOB_ID.eq(internalId))
                .execute();
        return findByIdForMember(job.id(), userId);
    }

    @Override
    public Optional<Job> publish(Long jobId, Long userId, long expectedVersion, OffsetDateTime publishedAt) {
        return changeLifecycle(jobId, userId, expectedVersion, JobStatus.DRAFT, JobStatus.PUBLISHED,
                publishedAt, null);
    }

    @Override
    public Optional<Job> close(Long jobId, Long userId, long expectedVersion, OffsetDateTime closedAt) {
        return changeLifecycle(jobId, userId, expectedVersion, JobStatus.PUBLISHED, JobStatus.CLOSED,
                null, closedAt);
    }

    @Override
    public boolean canRecruitJobVersion(Long jobVersionId, Long userId) {
        return dsl.fetchExists(dsl.selectOne()
                .from(JOB_VERSIONS)
                .join(JOBS).on(JOBS.ID.eq(JOB_VERSIONS.JOB_ID))
                .join(COMPANY_MEMBERS).on(COMPANY_MEMBERS.COMPANY_ID.eq(JOBS.COMPANY_ID))
                .where(JOB_VERSIONS.ID.eq(jobVersionId))
                .and(COMPANY_MEMBERS.USER_ID.eq(userId))
                .and(COMPANY_MEMBERS.STATUS.eq("ACTIVE"))
                .and(COMPANY_MEMBERS.ROLE.in("OWNER", "COMPANY_ADMIN", "RECRUITER")));
    }

    @Override
    public boolean canPreviewJobVersion(Long jobVersionId) {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        return dsl.fetchExists(dsl.selectOne()
                .from(JOB_VERSIONS)
                .join(JOBS).on(JOBS.ACTIVE_VERSION_ID.eq(JOB_VERSIONS.ID).and(JOBS.ID.eq(JOB_VERSIONS.JOB_ID)))
                .join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .where(JOB_VERSIONS.ID.eq(jobVersionId))
                .and(JOBS.STATUS.eq(JobStatus.PUBLISHED.name()))
                .and(COMPANIES.STATUS.eq("ACTIVE"))
                .and(JOB_VERSIONS.APPLICATION_DEADLINE.isNull()
                        .or(JOB_VERSIONS.APPLICATION_DEADLINE.gt(now))));
    }

    @Override
    public Optional<JobAnalytics> analyticsForMember(Long jobId, Long userId) {
        Long internalId = internalIdForMember(jobId, userId);
        if (internalId == null) return Optional.empty();
        var currentRows = dsl.select(APPLICATIONS.STATUS, DSL.count())
                .from(APPLICATIONS)
                .where(APPLICATIONS.JOB_ID.eq(internalId))
                .groupBy(APPLICATIONS.STATUS)
                .fetchMap(APPLICATIONS.STATUS, DSL.count());
        long submitted = currentRows.getOrDefault("SUBMITTED", 0);
        long underReview = currentRows.getOrDefault("UNDER_REVIEW", 0);
        long shortlisted = currentRows.getOrDefault("SHORTLISTED", 0);
        long interview = currentRows.getOrDefault("INTERVIEW", 0);
        long offered = currentRows.getOrDefault("OFFERED", 0);
        long hired = currentRows.getOrDefault("HIRED", 0);
        long rejected = currentRows.getOrDefault("REJECTED", 0);
        long withdrawn = currentRows.getOrDefault("WITHDRAWN", 0);
        long total = submitted + underReview + shortlisted + interview + offered + hired + rejected + withdrawn;

        var reachedRows = dsl.select(APPLICATION_STATUS_HISTORY.TO_STATUS, DSL.countDistinct(APPLICATION_STATUS_HISTORY.APPLICATION_ID))
                .from(APPLICATION_STATUS_HISTORY)
                .join(APPLICATIONS).on(APPLICATIONS.ID.eq(APPLICATION_STATUS_HISTORY.APPLICATION_ID))
                .where(APPLICATIONS.JOB_ID.eq(internalId))
                .groupBy(APPLICATION_STATUS_HISTORY.TO_STATUS)
                .fetchMap(APPLICATION_STATUS_HISTORY.TO_STATUS, DSL.countDistinct(APPLICATION_STATUS_HISTORY.APPLICATION_ID));

        long reachedUnderReview = Math.max(reachedRows.getOrDefault("UNDER_REVIEW", 0), underReview);
        long reachedShortlisted = Math.max(reachedRows.getOrDefault("SHORTLISTED", 0), shortlisted);
        long reachedInterview = Math.max(reachedRows.getOrDefault("INTERVIEW", 0), interview);
        long reachedOffered = Math.max(reachedRows.getOrDefault("OFFERED", 0), offered);
        long reachedHired = Math.max(reachedRows.getOrDefault("HIRED", 0), hired);

        return Optional.of(new JobAnalytics(
                total,
                submitted + underReview,
                submitted,
                underReview,
                reachedUnderReview,
                reachedShortlisted,
                reachedInterview,
                reachedOffered,
                reachedHired,
                rejected,
                withdrawn
        ));
    }

    private Optional<Job> changeLifecycle(Long jobId, Long userId, long expectedVersion, JobStatus from,
                                           JobStatus to, OffsetDateTime publishedAt, OffsetDateTime closedAt) {
        Long internalId = internalIdForMember(jobId, userId);
        if (internalId == null) return Optional.empty();
        var closedField = closedAt == null
                ? DSL.val((OffsetDateTime) null, JOBS.CLOSED_AT)
                : TimestampGuards.atLeast(JOBS.PUBLISHED_AT, closedAt);
        var step = dsl.update(JOBS).set(JOBS.STATUS, to.name())
                .set(JOBS.UPDATED_AT, TimestampGuards.atLeast(JOBS.CREATED_AT, OffsetDateTime.now(ZoneOffset.UTC)))
                .set(JOBS.VERSION, JOBS.VERSION.plus(1L));
        if (publishedAt != null) {
            step = step.set(JOBS.PUBLISHED_AT, publishedAt);
        }
        var update = step.set(JOBS.CLOSED_AT, closedField)
                .where(JOBS.ID.eq(internalId)).and(JOBS.STATUS.eq(from.name()))
                .and(to == JobStatus.PUBLISHED ? DSL.exists(dsl.selectOne().from(COMPANIES)
                        .where(COMPANIES.ID.eq(JOBS.COMPANY_ID)).and(COMPANIES.STATUS.eq("ACTIVE"))) : DSL.trueCondition())
                .and(JOBS.VERSION.eq(expectedVersion)).execute();
        if (update != 1) return Optional.empty();
        return findByIdForMember(jobId, userId);
    }

    private org.jooq.SelectConditionStep<org.jooq.Record> baseQuery(Long userId) {
        return dsl.select(JOBS.fields()).select(JOB_VERSIONS.fields()).select(COMPANIES.ID)
                .select(JOB_PROCESSING_PROJECTIONS.STATUS)
                .from(JOBS).join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(JOB_VERSIONS).on(JOB_VERSIONS.ID.eq(JOBS.ACTIVE_VERSION_ID))
                .leftJoin(JOB_PROCESSING_PROJECTIONS).on(JOB_PROCESSING_PROJECTIONS.JOB_VERSION_ID.eq(JOB_VERSIONS.ID))
                .join(COMPANY_MEMBERS).on(COMPANY_MEMBERS.COMPANY_ID.eq(COMPANIES.ID))
                .where(COMPANY_MEMBERS.USER_ID.eq(userId)).and(COMPANY_MEMBERS.STATUS.eq("ACTIVE"))
                .and(COMPANIES.STATUS.ne("CLOSED"));
    }

    private Condition categoryFilter(org.jooq.Field<Long> field, Long id) {
        // Follow catalog merge aliases when filtering, without rewriting any JD snapshot.
        return DSL.condition("{0} in (with recursive category_ids(id) as ("
                + "select id from job_category_catalog where id = {1} "
                + "union select c.id from job_category_catalog c join category_ids d on c.merged_into_id = d.id) "
                + "select id from category_ids)", field, DSL.val(id));
    }

    private Long internalId(Long id) {
        return dsl.select(JOBS.ID).from(JOBS).where(JOBS.ID.eq(id)).fetchOne(JOBS.ID);
    }

    private Long internalIdForMember(Long id, Long userId) {
        return dsl.select(JOBS.ID).from(JOBS).join(COMPANIES).on(COMPANIES.ID.eq(JOBS.COMPANY_ID))
                .join(COMPANY_MEMBERS).on(COMPANY_MEMBERS.COMPANY_ID.eq(COMPANIES.ID))
                .where(JOBS.ID.eq(id)).and(COMPANY_MEMBERS.USER_ID.eq(userId))
                .and(COMPANY_MEMBERS.STATUS.eq("ACTIVE")).fetchOne(JOBS.ID);
    }

    private com.smartrecruitment.core.infrastructure.jooq.generated.tables.records.JobVersionsRecord insertVersion(
            Long jobId, JobVersion version) {
        return dsl.insertInto(JOB_VERSIONS)

                .set(JOB_VERSIONS.JOB_ID, jobId)
                .set(JOB_VERSIONS.VERSION_NUMBER, version.versionNumber())
                .set(JOB_VERSIONS.TITLE, version.title())
                .set(JOB_VERSIONS.DESCRIPTION, version.description())
                .set(JOB_VERSIONS.REQUIREMENTS_TEXT, version.requirementsText())
                .set(JOB_VERSIONS.BENEFITS_TEXT, version.benefitsText())
                .set(JOB_VERSIONS.LOCATION_TEXT, version.locationText())
                .set(JOB_VERSIONS.PROVINCE, version.province())
                .set(JOB_VERSIONS.COUNTRY_CODE, version.countryCode())
                .set(JOB_VERSIONS.WORK_MODE, version.workMode() == null ? null : version.workMode().name())
                .set(JOB_VERSIONS.EMPLOYMENT_TYPE, version.employmentType() == null ? null : version.employmentType().name())
                .set(JOB_VERSIONS.SENIORITY_LEVEL, version.seniorityLevel())
                .set(JOB_VERSIONS.OPENINGS, version.openings())
                .set(JOB_VERSIONS.SALARY_MIN, version.salaryMin())
                .set(JOB_VERSIONS.SALARY_MAX, version.salaryMax())
                .set(JOB_VERSIONS.SALARY_CURRENCY, version.salaryCurrency())
                .set(JOB_VERSIONS.SALARY_PERIOD, version.salaryPeriod())
                .set(JOB_VERSIONS.SALARY_NEGOTIABLE, version.salaryNegotiable())
                .set(JOB_VERSIONS.APPLICATION_DEADLINE, version.applicationDeadline())
                .set(JOB_VERSIONS.SOURCE_HASH, version.sourceHash())
                .set(JOB_VERSIONS.EXTERNAL_AI_CONSENT, version.externalAiConsent().granted())
                .set(JOB_VERSIONS.EXTERNAL_AI_POLICY_VERSION, version.externalAiConsent().policyVersion())
                .set(JOB_VERSIONS.INDUSTRY_ID, version.category().industryId())
                .set(JOB_VERSIONS.INDUSTRY_NAME, version.category().industryName())
                .set(JOB_VERSIONS.SPECIALIZATION_ID, version.category().specializationId())
                .set(JOB_VERSIONS.SPECIALIZATION_NAME, version.category().specializationName())
                .set(JOB_VERSIONS.POSITION_ID, version.category().positionId())
                .set(JOB_VERSIONS.POSITION_NAME, version.category().positionName())
                .set(JOB_VERSIONS.MATCHING_DOMAIN, version.category().matchingDomain().name())
                .set(JOB_VERSIONS.CREATED_BY_USER_ID, version.createdByUserId())
                .set(JOB_VERSIONS.CREATED_AT, OffsetDateTime.now(ZoneOffset.UTC))
                .returning().fetchOne();
    }

    private Job toDomain(com.smartrecruitment.core.infrastructure.jooq.generated.tables.records.JobsRecord job,
                         com.smartrecruitment.core.infrastructure.jooq.generated.tables.records.JobVersionsRecord version,
                         Long companyId) {
        return toDomain(job, version, companyId, null);
    }

    private Job toDomain(com.smartrecruitment.core.infrastructure.jooq.generated.tables.records.JobsRecord job,
                         com.smartrecruitment.core.infrastructure.jooq.generated.tables.records.JobVersionsRecord version,
                         Long companyId,
                         String projectionStatus) {
        JobVersion domainVersion = toVersion(version);
        return new Job(job.getId(), companyId, job.getCreatedByUserId(), JobStatus.valueOf(job.getStatus()),
                job.getPublishedAt(), job.getClosedAt(), job.getVersion(), domainVersion,
                JdProcessingStatus.resolve(domainVersion.category().supportsMatching(), projectionStatus));
    }

    private JobVersion toVersion(com.smartrecruitment.core.infrastructure.jooq.generated.tables.records.JobVersionsRecord record) {
        return new JobVersion(record.getId(), record.getVersionNumber(), record.getTitle(), record.getDescription(),
                record.getRequirementsText(), record.getBenefitsText(), record.getLocationText(), record.getCountryCode(),
                enumValue(WorkMode.class, record.getWorkMode()), enumValue(EmploymentType.class, record.getEmploymentType()),
                record.getSeniorityLevel(), record.getOpenings(), record.getSalaryMin(), record.getSalaryMax(),
                record.getSalaryCurrency(), record.getSalaryPeriod(), record.getSalaryNegotiable(),
                record.getApplicationDeadline(), record.getSourceHash(), record.getCreatedByUserId(),
                new ExternalAiConsent(record.getExternalAiConsent(), record.getExternalAiPolicyVersion()),
                new JobCategorySnapshot(record.getIndustryId(), record.getIndustryName(), record.getSpecializationId(),
                        record.getSpecializationName(), record.getPositionId(), record.getPositionName(),
                        JobCategorySnapshot.MatchingDomain.valueOf(record.getMatchingDomain())),
                record.getProvince());
    }

    private <T extends Enum<T>> T enumValue(Class<T> type, String value) {
        return value == null ? null : Enum.valueOf(type, value);
    }
}
