package com.smartrecruitment.core.job.application;

import com.smartrecruitment.core.application.application.ApplicationSubmittedEvent;
import com.smartrecruitment.core.cv.application.CvUploadedEvent;
import com.smartrecruitment.core.shared.application.ObjectStorage;
import com.smartrecruitment.core.shared.application.OutboxEventRepository;
import com.smartrecruitment.core.job.domain.Job;
import com.smartrecruitment.core.job.domain.JobStatus;
import com.smartrecruitment.core.job.domain.JobVersion;
import com.smartrecruitment.core.recruiter.application.CompanyRepository;
import com.smartrecruitment.core.recruiter.domain.Company;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.io.InputStream;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class JobServiceTests {
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.EnumSource(value = com.smartrecruitment.core.recruiter.domain.CompanyStatus.class,
            names = {"PENDING", "SUSPENDED", "CLOSED"})
    void cannotPublishForAnUnapprovedCompany(com.smartrecruitment.core.recruiter.domain.CompanyStatus status) {
        var jobs = new FakeJobs();
        jobs.job = draft(com.smartrecruitment.core.support.TestIds.next());
        var companies = org.mockito.Mockito.mock(CompanyRepository.class);
        var company = new Company(jobs.job.companyId(), "Test Legal", "Test", "test", null, null, "VN", null, null,
                null, null, status, com.smartrecruitment.core.recruiter.domain.CompanyVerificationStatus.UNVERIFIED,
                jobs.job.createdByUserId(), 0);
        org.mockito.Mockito.when(companies.canRecruit(company.id(), jobs.job.createdByUserId())).thenReturn(true);
        org.mockito.Mockito.when(companies.findByIdForMember(company.id(), jobs.job.createdByUserId())).thenReturn(Optional.of(company));
        assertThatThrownBy(() -> new JobService(jobs, companies).publish(jobs.job.createdByUserId(), jobs.job.id(), 0))
                .isInstanceOf(JobStateException.class).hasMessageContaining("approved");
        assertThat(jobs.job.status()).isEqualTo(JobStatus.DRAFT);
    }
    @Test
    void outsideIndustrySkipsParsingAndCanPublishWithoutParsedJd() {
        var jobs = new FakeJobs();
        var storage = new RecordingStorage();
        var outbox = new RecordingOutbox(false);
        var categories = org.mockito.Mockito.mock(com.smartrecruitment.core.catalog.application.CategoryService.class);
        var classification = new com.smartrecruitment.core.job.domain.JobCategorySnapshot(null, "Accounting", null, "Finance",
                null, "Accountant", com.smartrecruitment.core.job.domain.JobCategorySnapshot.MatchingDomain.OUTSIDE_IT);
        org.mockito.Mockito.when(categories.resolve(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(classification);
        var service = new JobService(jobs, new AllowCompany(), storage, outbox, JsonMapper.builder().build(), "private-jd", categories);
        var created = service.create(com.smartrecruitment.core.support.TestIds.next(), com.smartrecruitment.core.support.TestIds.next(), "Accountant", "Description", "Accounting", null,
                null, "VN", null, null, null, 1, null, null, null, null, false, null, java.util.UUID.randomUUID(),
                com.smartrecruitment.core.shared.domain.ExternalAiConsent.declined(),
                new com.smartrecruitment.core.catalog.domain.CategoryChoice(null, "Accounting", null, "Finance", null, "Accountant"));
        assertThat(created.activeVersion().category()).isEqualTo(classification);
        assertThat(storage.objectKey).isNull();
        assertThat(outbox.event.matchingDomain()).isEqualTo("OUTSIDE_IT");
        service.publish(created.createdByUserId(), created.id(), 0);
    }
    @Test
    void createsDraftWithContentHash() {
        FakeJobs jobs = new FakeJobs();
        Long companyId = com.smartrecruitment.core.support.TestIds.next();
        JobService service = new JobService(jobs, new AllowCompany());

        Job created = service.create(com.smartrecruitment.core.support.TestIds.next(), companyId, "Backend", "Description", "Java", null,
                null, "VN", null, null, null, 1, null, null, null, null, false, null);

        assertThat(created.status()).isEqualTo(JobStatus.DRAFT);
        assertThat(created.activeVersion().sourceHash()).hasSize(64);
    }

    @Test
    void cannotEditPublishedJob() {
        FakeJobs jobs = new FakeJobs();
        Long userId = com.smartrecruitment.core.support.TestIds.next();
        jobs.job = draft(userId);
        jobs.job = new Job(jobs.job.id(), jobs.job.companyId(), userId, JobStatus.PUBLISHED,
                OffsetDateTime.now(), null, 1, jobs.job.activeVersion());
        JobService service = new JobService(jobs, new AllowCompany());

        assertThatThrownBy(() -> service.updateDraft(userId, jobs.job.id(), 1, "x", "d", "r", null,
                null, "VN", null, null, null, 1, null, null, null, null, false, null))
                .isInstanceOf(JobStateException.class);
    }

    @Test
    void storesPrivateSnapshotAndPublishesReferenceOnly() throws Exception {
        FakeJobs jobs = new FakeJobs();
        RecordingStorage storage = new RecordingStorage();
        RecordingOutbox outbox = new RecordingOutbox(false);
        ObjectMapper mapper = JsonMapper.builder().build();
        Long userId = com.smartrecruitment.core.support.TestIds.next();
        Long companyId = com.smartrecruitment.core.support.TestIds.next();
        UUID correlationId = UUID.randomUUID();
        JobService service = new JobService(jobs, new AllowCompany(), storage, outbox, mapper, "private-jd");

        Job created = service.create(userId, companyId, "Backend Engineer", "Build internal APIs",
                "Java and Kafka", null, null, "VN", null, null, null, 1,
                null, null, null, null, false, null, correlationId,
                com.smartrecruitment.core.shared.domain.ExternalAiConsent.fromChoice(true,
                        com.smartrecruitment.core.shared.domain.ExternalAiConsent.POLICY_VERSION));

        assertThat(storage.objectKey).isEqualTo("jobs/" + created.id() + "/"
                + created.activeVersion().id() + ".json");
        assertThat(storage.contentType).isEqualTo("application/json");
        var snapshot = mapper.readTree(storage.content);
        assertThat(snapshot.get("title").asText()).isEqualTo("Backend Engineer");
        assertThat(snapshot.get("description").asText()).isEqualTo("Build internal APIs");
        assertThat(snapshot.get("requirementsText").asText()).isEqualTo("Java and Kafka");
        assertThat(snapshot.get("sourceHash").asText()).isEqualTo(created.activeVersion().sourceHash());
        assertThat(outbox.event.jobId()).isEqualTo(created.id());
        assertThat(outbox.event.jobVersionId()).isEqualTo(created.activeVersion().id());
        assertThat(outbox.event.recruiterUserId()).isEqualTo(userId);
        assertThat(outbox.event.objectRef()).isEqualTo("private-jd/" + storage.objectKey);
        assertThat(outbox.event.sourceHash()).isEqualTo(created.activeVersion().sourceHash());
        assertThat(outbox.event.correlationId()).isEqualTo(correlationId);
        assertThat(outbox.event.externalAiConsent().granted()).isTrue();
        assertThat(outbox.event.externalAiConsent()).isEqualTo(created.activeVersion().externalAiConsent());
    }

    @Test
    void requirePublicPreviewAccessRejectsUnpublishedVersions() {
        FakeJobs jobs = new FakeJobs();
        JobService service = new JobService(jobs, new AllowCompany());
        assertThatThrownBy(() -> service.requirePublicPreviewAccessForVersion(999L))
                .isInstanceOf(JobNotFoundException.class);
    }

    @Test
    void removesPrivateSnapshotWhenOutboxAppendFails() {
        FakeJobs jobs = new FakeJobs();
        RecordingStorage storage = new RecordingStorage();
        RecordingOutbox outbox = new RecordingOutbox(true);
        JobService service = new JobService(jobs, new AllowCompany(), storage, outbox,
                JsonMapper.builder().build(), "private-jd");

        assertThatThrownBy(() -> service.create(com.smartrecruitment.core.support.TestIds.next(), com.smartrecruitment.core.support.TestIds.next(), "Backend", "Description",
                "Java", null, null, "VN", null, null, null, 1,
                null, null, null, null, false, null, java.util.UUID.randomUUID()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("outbox unavailable");
        assertThat(storage.deletedKey).isEqualTo(storage.objectKey);
    }

    @Test
    void cannotPublishExpiredJob() {
        FakeJobs jobs = new FakeJobs();
        Long userId = com.smartrecruitment.core.support.TestIds.next();
        JobVersion expiredVersion = new JobVersion(com.smartrecruitment.core.support.TestIds.next(), 1, "Expired",
                "Description", "Requirements", null, null, "VN", null, null, null, 1,
                null, null, null, null, false, OffsetDateTime.now().minusHours(1), "a".repeat(64), userId);
        jobs.job = Job.draft(com.smartrecruitment.core.support.TestIds.next(), userId, expiredVersion);
        JobService service = new JobService(jobs, new AllowCompany());

        assertThatThrownBy(() -> service.publish(userId, jobs.job.id(), 0))
                .isInstanceOf(JobStateException.class)
                .hasMessageContaining("deadline");
    }

    @Test
    void requireRecruitAccessForVersionChecksMembership() {
        FakeJobs jobs = new FakeJobs();
        Long userId = com.smartrecruitment.core.support.TestIds.next();
        Long versionId = com.smartrecruitment.core.support.TestIds.next();
        jobs.allowedVersionId = versionId;
        jobs.allowedUserId = userId;
        JobService service = new JobService(jobs, new AllowCompany());

        service.requireRecruitAccessForVersion(userId, versionId);
        assertThatThrownBy(() -> service.requireRecruitAccessForVersion(com.smartrecruitment.core.support.TestIds.next(), versionId))
                .isInstanceOf(JobNotFoundException.class);
    }

    @Test
    void findPublishedByIdsValidatesInputsAndDelegates() {
        FakeJobs jobs = new FakeJobs();
        JobService service = new JobService(jobs, new AllowCompany());

        assertThatThrownBy(() -> service.findPublishedByIds(null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.findPublishedByIds(List.of()))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.findPublishedByIds(List.of(0L)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.findPublishedByIds(List.of(-5L)))
                .isInstanceOf(IllegalArgumentException.class);
        var tooMany = java.util.stream.LongStream.rangeClosed(1, 51).boxed().toList();
        assertThatThrownBy(() -> service.findPublishedByIds(tooMany))
                .isInstanceOf(IllegalArgumentException.class);

        assertThat(service.findPublishedByIds(List.of(1L, 2L))).isEmpty();
    }

    @Test
    void metadataOnlyDraftEditPreservesJobVersionAndSkipsReparsing() {
        FakeJobs jobs = new FakeJobs();
        RecordingStorage storage = new RecordingStorage();
        RecordingOutbox outbox = new RecordingOutbox(false);
        Long userId = com.smartrecruitment.core.support.TestIds.next();
        Long companyId = com.smartrecruitment.core.support.TestIds.next();
        JobService service = new JobService(jobs, new AllowCompany(), storage, outbox,
                JsonMapper.builder().build(), "private-jd");

        Job created = service.create(userId, companyId, "Backend Engineer", "Build APIs", "Java",
                null, "Hà Nội", "VN", com.smartrecruitment.core.job.domain.WorkMode.HYBRID,
                com.smartrecruitment.core.job.domain.EmploymentType.FULL_TIME, "SENIOR", 1,
                null, null, null, null, true, null, UUID.randomUUID(),
                com.smartrecruitment.core.shared.domain.ExternalAiConsent.declined());
        jobs.job = new Job(created.id(), created.companyId(), created.createdByUserId(), created.status(),
                created.publishedAt(), created.closedAt(), created.version(), created.activeVersion(),
                com.smartrecruitment.core.job.domain.JdProcessingStatus.CONFIRMED);
        storage.objectKey = null;
        outbox.event = null;

        Job updated = service.updateDraft(userId, created.id(), created.version(),
                "  Backend Engineer  ", "  Build APIs  ", "  Java  ",
                "<p>Health insurance</p>", "Cầu Giấy", "VN",
                com.smartrecruitment.core.job.domain.WorkMode.REMOTE,
                com.smartrecruitment.core.job.domain.EmploymentType.FULL_TIME, "LEAD", 3,
                java.math.BigDecimal.valueOf(30000000), java.math.BigDecimal.valueOf(50000000),
                "VND", "MONTH", false, OffsetDateTime.now().plusDays(14),
                UUID.randomUUID(), com.smartrecruitment.core.shared.domain.ExternalAiConsent.declined(), null, "Hà Nội");

        assertThat(jobs.updateDraftMetadataCalls).isEqualTo(1);
        assertThat(jobs.updateDraftCalls).isZero();
        assertThat(updated.version()).isEqualTo(created.version() + 1);
        assertThat(updated.activeVersion().id()).isEqualTo(created.activeVersion().id());
        assertThat(updated.activeVersion().versionNumber()).isEqualTo(1);
        assertThat(updated.activeVersion().sourceHash()).isEqualTo(created.activeVersion().sourceHash());
        assertThat(updated.activeVersion().openings()).isEqualTo(3);
        assertThat(updated.activeVersion().province()).isEqualTo("Hà Nội");
        assertThat(updated.jdProcessingStatus()).isEqualTo(com.smartrecruitment.core.job.domain.JdProcessingStatus.CONFIRMED);
        assertThat(storage.objectKey).isNull();
        assertThat(outbox.event).isNull();
    }

    @Test
    void contentConsentOrFailedDraftEditCreatesNewVersionAndQueuesParsing() {
        FakeJobs jobs = new FakeJobs();
        RecordingStorage storage = new RecordingStorage();
        RecordingOutbox outbox = new RecordingOutbox(false);
        Long userId = com.smartrecruitment.core.support.TestIds.next();
        Long companyId = com.smartrecruitment.core.support.TestIds.next();
        JobService service = new JobService(jobs, new AllowCompany(), storage, outbox,
                JsonMapper.builder().build(), "private-jd");

        Job created = service.create(userId, companyId, "Backend Engineer", "Build APIs", "Java",
                null, null, "VN", null, null, null, 1, null, null, null, null, false, null,
                UUID.randomUUID(), com.smartrecruitment.core.shared.domain.ExternalAiConsent.declined());
        storage.objectKey = null;
        outbox.event = null;

        // Changing external AI consent must create a new immutable version and queue parsing.
        Job consentUpdated = service.updateDraft(userId, created.id(), created.version(),
                "Backend Engineer", "Build APIs", "Java",
                null, null, "VN", null, null, null, 1, null, null, null, null, false, null,
                UUID.randomUUID(),
                com.smartrecruitment.core.shared.domain.ExternalAiConsent.fromChoice(true,
                        com.smartrecruitment.core.shared.domain.ExternalAiConsent.POLICY_VERSION),
                null, null);
        assertThat(jobs.updateDraftCalls).isEqualTo(1);
        assertThat(consentUpdated.activeVersion().versionNumber()).isEqualTo(2);
        assertThat(consentUpdated.activeVersion().id()).isNotEqualTo(created.activeVersion().id());
        assertThat(storage.objectKey).isNotNull();
        assertThat(outbox.event).isNotNull();

        // A FAILED draft retries parsing with a new version even when only metadata is saved.
        jobs.job = new Job(consentUpdated.id(), consentUpdated.companyId(), consentUpdated.createdByUserId(),
                consentUpdated.status(), consentUpdated.publishedAt(), consentUpdated.closedAt(),
                consentUpdated.version(), consentUpdated.activeVersion(),
                com.smartrecruitment.core.job.domain.JdProcessingStatus.FAILED);
        storage.objectKey = null;
        outbox.event = null;
        Job retried = service.updateDraft(userId, consentUpdated.id(), consentUpdated.version(),
                "Backend Engineer", "Build APIs", "Java",
                null, null, "VN", null, null, null, 2, null, null, null, null, false, null,
                UUID.randomUUID(), consentUpdated.activeVersion().externalAiConsent(), null, null);
        assertThat(jobs.updateDraftCalls).isEqualTo(2);
        assertThat(retried.activeVersion().versionNumber()).isEqualTo(3);
        assertThat(storage.objectKey).isNotNull();
        assertThat(outbox.event).isNotNull();
    }

    private static Job draft(Long userId) {
        JobVersion version = new JobVersion(com.smartrecruitment.core.support.TestIds.next(), 1, "Title", "Description", "Requirements", null,
                null, "VN", null, null, null, 1, null, null, null, null, false, null, "a".repeat(64), userId);
        return Job.draft(com.smartrecruitment.core.support.TestIds.next(), userId, version);
    }

    private static final class FakeJobs implements JobRepository {
        public java.util.Map<Long, Integer> publishedCountsByCompany() { return java.util.Map.of(); }
        public com.smartrecruitment.core.shared.application.PageResult<Job> searchPublished(
                com.smartrecruitment.core.job.application.JobSearch search) {
            throw new UnsupportedOperationException("Paging is covered by repository integration tests");
        }
        public com.smartrecruitment.core.shared.application.PageResult<Job> searchForMember(Long companyId, Long userId,
                com.smartrecruitment.core.job.application.JobSearch search) {
            throw new UnsupportedOperationException("Paging is covered by repository integration tests");
        }

        private Job job;
        private Long allowedVersionId;
        private Long allowedUserId;
        private int updateDraftCalls;
        private int updateDraftMetadataCalls;
        @Override public Job insert(Job value) {
            JobVersion v = value.activeVersion();
            JobVersion persisted = new JobVersion(
                    v.id() > 0 ? v.id() : com.smartrecruitment.core.support.TestIds.next(),
                    v.versionNumber(), v.title(), v.description(), v.requirementsText(), v.benefitsText(),
                    v.locationText(), v.countryCode(), v.workMode(), v.employmentType(), v.seniorityLevel(),
                    v.openings(), v.salaryMin(), v.salaryMax(), v.salaryCurrency(), v.salaryPeriod(),
                    v.salaryNegotiable(), v.applicationDeadline(), v.sourceHash(), v.createdByUserId(),
                    v.externalAiConsent(), v.category(), v.province());
            job = new Job(value.id() > 0 ? value.id() : com.smartrecruitment.core.support.TestIds.next(),
                    value.companyId(), value.createdByUserId(), value.status(),
                    value.publishedAt(), value.closedAt(), value.version(), persisted, value.jdProcessingStatus());
            return job;
        }
        @Override public boolean canRecruitJobVersion(Long jobVersionId, Long userId) {
            return jobVersionId.equals(allowedVersionId) && userId.equals(allowedUserId);
        }
        @Override public Optional<Job> findByIdForMember(Long jobId, Long userId) { return Optional.ofNullable(job).filter(value -> value.id().equals(jobId)); }
        @Override public List<Job> findAllForMember(Long companyId, Long userId) { return job == null ? List.of() : List.of(job); }
        @Override public List<Job> findPublished() { return job == null ? List.of() : List.of(job); }
        @Override public Optional<Job> updateDraft(Job value, JobVersion newVersion, long expectedVersion, Long userId) {
            if (job == null || expectedVersion != job.version()) return Optional.empty();
            updateDraftCalls += 1;
            JobVersion persisted = new JobVersion(
                    com.smartrecruitment.core.support.TestIds.next(),
                    newVersion.versionNumber(), newVersion.title(), newVersion.description(), newVersion.requirementsText(),
                    newVersion.benefitsText(), newVersion.locationText(), newVersion.countryCode(), newVersion.workMode(),
                    newVersion.employmentType(), newVersion.seniorityLevel(), newVersion.openings(), newVersion.salaryMin(),
                    newVersion.salaryMax(), newVersion.salaryCurrency(), newVersion.salaryPeriod(), newVersion.salaryNegotiable(),
                    newVersion.applicationDeadline(), newVersion.sourceHash(), newVersion.createdByUserId(),
                    newVersion.externalAiConsent(), newVersion.category(), newVersion.province());
            job = new Job(job.id(), job.companyId(), job.createdByUserId(), job.status(),
                    job.publishedAt(), job.closedAt(), job.version() + 1, persisted);
            return Optional.of(job);
        }
        @Override public Optional<Job> updateDraftMetadata(Job value, JobVersion updatedVersion, long expectedVersion, Long userId) {
            if (job == null || expectedVersion != job.version() || !job.activeVersion().id().equals(updatedVersion.id())) {
                return Optional.empty();
            }
            updateDraftMetadataCalls += 1;
            job = new Job(job.id(), job.companyId(), job.createdByUserId(), job.status(),
                    job.publishedAt(), job.closedAt(), job.version() + 1, updatedVersion, job.jdProcessingStatus());
            return Optional.of(job);
        }
        @Override public Optional<Job> publish(Long jobId, Long userId, long expectedVersion, OffsetDateTime publishedAt) {
            if (job == null || expectedVersion != job.version()) return Optional.empty();
            job = new Job(job.id(), job.companyId(), job.createdByUserId(), JobStatus.PUBLISHED,
                    publishedAt, null, job.version() + 1, job.activeVersion());
            return Optional.of(job);
        }
        @Override public Optional<Job> close(Long jobId, Long userId, long expectedVersion, OffsetDateTime closedAt) { return Optional.empty(); }
    }

    private static final class AllowCompany implements CompanyRepository {
        @Override public Company insertWithOwner(Company company, Long ownerUserId) { return company; }
        @Override public Optional<Company> findByIdForMember(Long companyId, Long userId) {
            return Optional.of(new Company(companyId, "Test Legal", "Test Company", "test-company", null, null, "VN",
                    null, null, null, null, com.smartrecruitment.core.recruiter.domain.CompanyStatus.ACTIVE,
                    com.smartrecruitment.core.recruiter.domain.CompanyVerificationStatus.UNVERIFIED, userId, 0));
        }
        @Override public List<Company> findAllForMember(Long userId) { return List.of(); }
        @Override public boolean isActiveMember(Long companyId, Long userId) { return true; }
        @Override public boolean canManage(Long companyId, Long userId) { return true; }
        @Override public Optional<Company> update(Company company, long expectedVersion) { return Optional.empty(); }
    }

    private static final class RecordingStorage implements ObjectStorage {
        private String objectKey;
        private byte[] content;
        private String contentType;
        private String deletedKey;

        @Override
        public void put(String objectKey, InputStream input, long size, String contentType) {
            try {
                this.objectKey = objectKey;
                this.content = input.readAllBytes();
                this.contentType = contentType;
                assertThat(this.content).hasSize((int) size);
            } catch (IOException exception) {
                throw new IllegalStateException(exception);
            }
        }

        @Override
        public void delete(String objectKey) {
            deletedKey = objectKey;
        }
    }

    private static final class RecordingOutbox implements OutboxEventRepository {
        private final boolean fail;
        private JobVersionSubmittedEvent event;

        private RecordingOutbox(boolean fail) {
            this.fail = fail;
        }

        @Override
        public void append(CvUploadedEvent event) { }

        @Override
        public void append(ApplicationSubmittedEvent event) { }

        @Override
        public void append(JobVersionSubmittedEvent event) {
            if (fail) throw new IllegalStateException("outbox unavailable");
            this.event = event;
        }
    }
}
