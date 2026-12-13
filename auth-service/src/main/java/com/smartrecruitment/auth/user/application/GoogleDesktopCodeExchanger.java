package com.smartrecruitment.auth.user.application;

public interface GoogleDesktopCodeExchanger {
    String clientId();
    String exchangeForIdToken(String code, String codeVerifier, String redirectUri);
}
