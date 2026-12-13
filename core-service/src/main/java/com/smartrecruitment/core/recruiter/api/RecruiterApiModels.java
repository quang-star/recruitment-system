package com.smartrecruitment.core.recruiter.api;

import com.smartrecruitment.core.recruiter.domain.Company;
import com.smartrecruitment.core.recruiter.domain.CompanyInvitation;
import com.smartrecruitment.core.recruiter.domain.CompanyMember;
import com.smartrecruitment.core.recruiter.domain.CompanyStatus;
import com.smartrecruitment.core.recruiter.domain.CompanyVerificationStatus;
import com.smartrecruitment.core.recruiter.domain.RecruiterProfile;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;

public final class RecruiterApiModels {
    private RecruiterApiModels() {}

    public record AcceptCompanyInvitationRequest(@NotBlank @Size(min = 64, max = 128) String token) {
    }

    public record CompanyInvitationResponse(Long invitationId, Long companyId, String email, String role,
                                            Long invitedByUserId, OffsetDateTime expiresAt,
                                            Long acceptedByUserId, OffsetDateTime acceptedAt,
                                            OffsetDateTime revokedAt, OffsetDateTime createdAt, long version) {
        public static CompanyInvitationResponse from(CompanyInvitation invitation) {
            return new CompanyInvitationResponse(invitation.id(), invitation.companyId(), invitation.email(),
                    invitation.role(), invitation.invitedByUserId(), invitation.expiresAt(),
                    invitation.acceptedByUserId(), invitation.acceptedAt(), invitation.revokedAt(),
                    invitation.createdAt(), invitation.version());
        }
    }

    public record CompanyMemberResponse(Long memberId, Long companyId, Long userId, String role, String status,
                                        OffsetDateTime joinedAt, long version) {
        public static CompanyMemberResponse from(CompanyMember member) {
            return new CompanyMemberResponse(member.id(), member.companyId(), member.userId(), member.role(),
                    member.status(), member.joinedAt(), member.version());
        }
    }

    public record CompanyResponse(Long companyId, String legalName, String displayName, String slug,
                                  String description, String websiteUrl, String countryCode,
                                  String registrationNumber, String sizeRange, String logoUrl, String coverImageUrl,
                                  CompanyStatus status, CompanyVerificationStatus verificationStatus,
                                  Long createdByUserId, long version) {
        public CompanyResponse(Long companyId, String legalName, String displayName, String slug,
                               String description, String websiteUrl, String countryCode,
                               String registrationNumber, String sizeRange, CompanyStatus status,
                               CompanyVerificationStatus verificationStatus, Long createdByUserId,
                               long version) {
            this(companyId, legalName, displayName, slug, description, websiteUrl, countryCode,
                    registrationNumber, sizeRange, null, null, status, verificationStatus, createdByUserId, version);
        }

        public static CompanyResponse from(Company company) {
            return new CompanyResponse(company.id(), company.legalName(), company.displayName(), company.slug(),
                    company.description(), company.websiteUrl(), company.countryCode(), company.registrationNumber(),
                    company.sizeRange(), company.logoUrl(), company.coverImageUrl(), company.status(),
                    company.verificationStatus(), company.createdByUserId(), company.version());
        }
    }

    public record CreateCompanyRequest(
            @NotBlank @Size(max = 240) String legalName,
            @NotBlank @Size(max = 240) String displayName,
            @NotBlank @Size(max = 160) @Pattern(regexp = "^[a-z0-9]+(?:-[a-z0-9]+)*$") String slug,
            @Size(max = 10000) String description,
            @Size(max = 500) String websiteUrl,
            @NotBlank @Pattern(regexp = "^[A-Z]{2}$") String countryCode,
            @Size(max = 80) String registrationNumber,
            @Size(max = 30) String sizeRange,
            @Size(max = 1000) String logoUrl,
            @Size(max = 1000) String coverImageUrl,
            Long version) {
        public CreateCompanyRequest(String legalName, String displayName, String slug, String description,
                                    String websiteUrl, String countryCode, String registrationNumber, String sizeRange,
                                    Long version) {
            this(legalName, displayName, slug, description, websiteUrl, countryCode, registrationNumber, sizeRange, null, null, version);
        }
    }

    public record InviteCompanyMemberRequest(
            @NotBlank @Email @Size(max = 320) String email,
            @NotBlank @Pattern(regexp = "COMPANY_ADMIN|RECRUITER|VIEWER") String role) {
    }

    public record PutRecruiterProfileRequest(
            @NotBlank @Size(max = 160) String displayName,
            @Size(max = 160) String businessTitle,
            @Size(max = 32) String businessPhone,
            Long version) {
    }

    public record RecruiterProfileResponse(Long recruiterProfileId, Long userId, String displayName,
                                           String businessTitle, String businessPhone, long version) {
        public static RecruiterProfileResponse from(RecruiterProfile profile) {
            return new RecruiterProfileResponse(profile.id(), profile.userId(), profile.displayName(),
                    profile.businessTitle(), profile.businessPhone(), profile.version());
        }
    }

    public record UpdateCompanyMemberRequest(
            @NotBlank @Pattern(regexp = "COMPANY_ADMIN|RECRUITER|VIEWER") String role,
            @NotBlank @Pattern(regexp = "ACTIVE|SUSPENDED|LEFT") String status,
            @NotNull Long version) {
    }
}
