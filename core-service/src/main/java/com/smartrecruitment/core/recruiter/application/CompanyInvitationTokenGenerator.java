package com.smartrecruitment.core.recruiter.application;

public interface CompanyInvitationTokenGenerator {
    String generate();
    String hash(String rawToken);
}

