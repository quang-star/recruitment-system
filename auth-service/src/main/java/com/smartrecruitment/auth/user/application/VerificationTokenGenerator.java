package com.smartrecruitment.auth.user.application;

public interface VerificationTokenGenerator {

    String generate();

    String hash(String rawToken);
}
