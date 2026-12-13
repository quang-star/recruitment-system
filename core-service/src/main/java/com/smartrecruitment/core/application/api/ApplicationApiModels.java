package com.smartrecruitment.core.application.api;

import com.smartrecruitment.core.application.domain.Application;
import com.smartrecruitment.core.application.domain.ApplicationStatus;
import com.smartrecruitment.core.application.domain.ApplicationStatusChange;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;

public final class ApplicationApiModels {
    private ApplicationApiModels() {}

    public record ApplicationResponse(Long applicationId, Long candidateUserId, Long companyId, Long cvId,
                                      Long cvVersionId, Long jobId, Long jobVersionId, String coverLetter,
                                      String status, String source,
                                      OffsetDateTime appliedAt, OffsetDateTime updatedAt, long version,
                                      boolean matchingSupported, boolean cvAccessGranted,
                                      String candidateName, String candidateHeadline,
                                      String candidateEmail, String candidatePhone, String jobTitle, String companyName) {
        public static ApplicationResponse from(Application application) {
            return new ApplicationResponse(application.id(), application.candidateUserId(), application.companyId(),
                    application.cvId(), application.cvVersionId(), application.jobId(), application.jobVersionId(),
                    application.coverLetter(), application.status().name(), application.source().name(), application.appliedAt(),
                    application.updatedAt(), application.version(), application.matchingSupported(), application.cvAccessGranted(),
                    application.candidateName(), application.candidateHeadline(),
                    application.candidateEmail(), application.candidatePhone(), application.jobTitle(), application.companyName());
        }
    }

    public record ApplicationStatusChangeResponse(Long statusChangeId, String fromStatus, String toStatus,
                                                  Long actorUserId, String reason, OffsetDateTime occurredAt) {
        public static ApplicationStatusChangeResponse from(ApplicationStatusChange change) {
            return new ApplicationStatusChangeResponse(change.id(),
                    change.fromStatus() == null ? null : change.fromStatus().name(), change.toStatus().name(),
                    change.actorUserId(), change.reason(), change.occurredAt());
        }
    }

    public record ApplyRequest(@NotNull Long jobId, @NotNull Long cvId, @NotNull Long cvVersionId,
                               @Size(max = 5000) String coverLetter,
                               @NotNull Boolean consentAccepted, @NotNull @Size(max = 80) String policyVersion) {}

    public record UpdateApplicationStatusRequest(@NotNull ApplicationStatus status, @Size(max = 2000) String reason,
                                                 @NotNull Long version) {}

    public record WithdrawApplicationRequest(@NotBlank @Size(max = 2000) String reason, @NotNull Long version) { }
}
