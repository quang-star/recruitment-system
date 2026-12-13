package com.smartrecruitment.core.candidate.api;

import com.smartrecruitment.core.candidate.domain.CandidateProfile;
import com.smartrecruitment.core.candidate.domain.ProfileVisibility;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

public final class CandidateApiModels {
    private CandidateApiModels() {}

    public record CandidateProfileResponse(Long candidateProfileId, Long userId, String displayName, String headline,
                                           String locationText, ProfileVisibility visibility, long version,
                                           String phoneNumber, String contactEmail, String linkedinUrl,
                                           String githubUrl, String portfolioUrl, String avatarUrl, String bio) {
        public static CandidateProfileResponse from(CandidateProfile profile) {
            return new CandidateProfileResponse(profile.id(), profile.userId(), profile.displayName(),
                    profile.headline(), profile.locationText(), profile.visibility(), profile.version(),
                    profile.phoneNumber(), profile.contactEmail(), profile.linkedinUrl(),
                    profile.githubUrl(), profile.portfolioUrl(), profile.avatarUrl(), profile.bio());
        }
    }

    public record PutCandidateProfileRequest(
            @NotBlank @Size(max = 120) String displayName,
            @Size(max = 200) String headline,
            @Size(max = 160) String locationText,
            @NotNull ProfileVisibility visibility,
            Long version,
            @Size(max = 30) String phoneNumber,
            @Email @Size(max = 255) String contactEmail,
            @Size(max = 300) String linkedinUrl,
            @Size(max = 300) String githubUrl,
            @Size(max = 300) String portfolioUrl,
            @Size(max = 500) String avatarUrl,
            @Size(max = 2000) String bio) {
    }
}
