package com.smartrecruitment.auth.user.application;

import com.smartrecruitment.auth.user.domain.AuthUser;
import com.smartrecruitment.auth.user.domain.UserStatus;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class GoogleSignInServiceTests {
    private static final Instant NOW = Instant.parse("2026-10-15T08:00:00Z");
    private final GoogleIdentityVerifier verifier = mock(GoogleIdentityVerifier.class);
    private final GoogleDesktopCodeExchanger desktopExchanger = mock(GoogleDesktopCodeExchanger.class);
    private final GoogleIdentityRepository identities = mock(GoogleIdentityRepository.class);
    private final GoogleLoginChallengeRepository challenges = mock(GoogleLoginChallengeRepository.class);
    private final AuthUserRepository users = mock(AuthUserRepository.class);
    private final PasswordCredentialRepository credentials = mock(PasswordCredentialRepository.class);
    private final RoleRepository roles = mock(RoleRepository.class);
    private final VerificationTokenGenerator tokens = mock(VerificationTokenGenerator.class);
    private final AuthAuthenticationService authentication = mock(AuthAuthenticationService.class);
    private final GoogleSignInService service = new GoogleSignInService(verifier, desktopExchanger, identities,
            challenges, users, credentials, roles, tokens, authentication, Clock.fixed(NOW, ZoneOffset.UTC));

    @BeforeEach
    void configure() {
        when(verifier.clientId()).thenReturn("client-id");
        when(desktopExchanger.clientId()).thenReturn("");
        when(verifier.verify("credential", "nonce"))
                .thenReturn(new GoogleIdentityVerifier.VerifiedIdentity("subject", "Candidate@Example.com"));
        when(tokens.generate()).thenReturn("nonce");
        when(tokens.hash("nonce")).thenReturn("nonce-hash");
        when(challenges.consume("nonce-hash", NOW)).thenReturn(true);
        when(identities.link(eq("subject"), anyLong())).thenReturn(true);
        when(users.insert(any())).thenAnswer(invocation -> persisted(invocation.getArgument(0)));
    }

    @Test
    void createsVerifiedCandidateWithNoPasswordAndReusesExistingSessions() {
        var result = service.login("credential", "nonce", null, "browser", "127.0.0.1");
        ArgumentCaptor<AuthUser> saved = ArgumentCaptor.forClass(AuthUser.class);
        verify(users).insert(saved.capture());
        assertThat(saved.getValue().status()).isEqualTo(UserStatus.ACTIVE);
        assertThat(saved.getValue().emailVerifiedAt()).isEqualTo(NOW);
        assertThat(saved.getValue().normalizedEmail()).isEqualTo("candidate@example.com");
        assertThat(result.newAccount()).isTrue();
        assertThat(result.googleProfile()).isEqualTo(new GoogleSignInService.GoogleProfileHint(
                "Candidate", null, "Candidate@Example.com"));
        verify(roles).assignCandidateRole(1L, NOW);
        verify(authentication).loginVerifiedIdentity(1L, "browser", "127.0.0.1");
    }

    @Test
    void returnsTruncatedGoogleNameAndAvatarForNewAccounts() {
        String longName = "Nguyễn ".repeat(30);
        when(verifier.verify("credential", "nonce"))
                .thenReturn(new GoogleIdentityVerifier.VerifiedIdentity(
                        "subject", "an@example.com", longName, "https://lh3.googleusercontent.com/a/photo"));
        var result = service.login("credential", "nonce", "CANDIDATE", "browser", "127.0.0.1");
        assertThat(result.newAccount()).isTrue();
        assertThat(result.googleProfile().displayName()).hasSizeLessThanOrEqualTo(120);
        assertThat(result.googleProfile().displayName()).startsWith("Nguyễn");
        assertThat(result.googleProfile().avatarUrl()).isEqualTo("https://lh3.googleusercontent.com/a/photo");
        assertThat(result.googleProfile().email()).isEqualTo("an@example.com");
    }

    @Test
    void newRecruiterGetsOnlyRequestedAllowedRole() {
        service.login("credential", "nonce", "RECRUITER", null, null);
        verify(roles).assignRecruiterRole(1L, NOW);
        verify(roles, never()).assignCandidateRole(anyLong(), any());
    }

    @Test
    void returningIdentityKeepsRoleAndDoesNotRelinkByChangedEmail() {
        when(identities.findUserId("subject")).thenReturn(Optional.of(42L));
        var result = service.login("credential", "nonce", "RECRUITER", null, null);
        assertThat(result.newAccount()).isFalse();
        verify(authentication).loginVerifiedIdentity(42L, null, null);
        verifyNoInteractions(roles, users);
    }

    @Test
    void nonAuthoritativeEmailCannotActivatePendingAccount() {
        AuthUser pending = persisted(AuthUser.pending("candidate@example.com"));
        when(users.findByNormalizedEmail(pending.normalizedEmail())).thenReturn(Optional.of(pending));
        assertThatThrownBy(() -> service.login("credential", "nonce", null, null, null))
                .isInstanceOfSatisfying(GoogleSignInException.class, exception ->
                        assertThat(exception.reason()).isEqualTo(GoogleSignInException.Reason.ACCOUNT_CONFLICT));
        verifyNoInteractions(authentication, roles, credentials);
        verify(users, never()).insert(any());
        verify(identities, never()).link(anyString(), anyLong());
    }

    @Test
    void conflictingGoogleSubjectLeavesPendingAccountAndPasswordUntouched() {
        AuthUser pending = persisted(AuthUser.pending("candidate@example.com"));
        when(users.findByNormalizedEmail(pending.normalizedEmail())).thenReturn(Optional.of(pending));
        when(verifier.verify("credential", "nonce")).thenReturn(
                new GoogleIdentityVerifier.VerifiedIdentity("subject", pending.email(), null, null, true));
        when(identities.link("subject", pending.id())).thenReturn(false);

        assertThatThrownBy(() -> service.login("credential", "nonce", null, null, null))
                .isInstanceOfSatisfying(GoogleSignInException.class, exception ->
                        assertThat(exception.reason()).isEqualTo(GoogleSignInException.Reason.ACCOUNT_CONFLICT));
        verify(users, never()).activateById(anyLong(), any());
        verifyNoInteractions(authentication, credentials);
    }

    @Test
    void invalidOrReplayedChallengeCannotCreateAccountsOrSessions() {
        when(challenges.consume("nonce-hash", NOW)).thenReturn(false);
        assertThatThrownBy(() -> service.login("credential", "nonce", null, null, null))
                .isInstanceOf(GoogleSignInException.class);
        verifyNoInteractions(users, roles, authentication, identities);
    }

    @Test
    void authenticatedAccountCanLinkSameVerifiedEmail() {
        AuthUser user = persisted(AuthUser.verified("candidate@example.com", NOW));
        when(users.findById(user.id())).thenReturn(Optional.of(user));
        service.link(user.id(), "credential", "nonce");
        verify(identities).link("subject", user.id());
        verifyNoInteractions(authentication, roles);
    }

    @Test
    void cannotLinkAnotherEmailOrStealAnAlreadyLinkedGoogleAccount() {
        AuthUser other = persisted(AuthUser.verified("other@example.com", NOW));
        when(users.findById(other.id())).thenReturn(Optional.of(other));
        assertThatThrownBy(() -> service.link(other.id(), "credential", "nonce"))
                .isInstanceOf(GoogleSignInException.class);
        AuthUser user = persisted(AuthUser.verified("candidate@example.com", NOW));
        when(users.findById(user.id())).thenReturn(Optional.of(user));
        when(identities.findUserId("subject")).thenReturn(Optional.of(99L));
        assertThatThrownBy(() -> service.link(user.id(), "credential", "nonce"))
                .isInstanceOf(GoogleSignInException.class);
        verify(identities, never()).link(anyString(), anyLong());
    }

    @Test
    void createsFiveMinuteChallengeAndStoresOnlyItsDigest() {
        var challenge = service.challenge();
        assertThat(challenge.nonce()).isEqualTo("nonce");
        assertThat(challenge.expiresAt()).isEqualTo(NOW.plusSeconds(300));
        verify(challenges).insert("nonce-hash", NOW.plusSeconds(300), NOW);
    }

    @Test
    void exchangesDesktopCodeWhenConfiguredEvenIfWebClientIsEmpty() {
        when(verifier.clientId()).thenReturn("");
        when(desktopExchanger.clientId()).thenReturn("desktop-client-id");
        when(desktopExchanger.exchangeForIdToken("code", "verifier", "http://127.0.0.1:54321/oauth2/google/callback"))
                .thenReturn("desktop-id-token");
        when(verifier.verifyDesktop("desktop-id-token", "nonce"))
                .thenReturn(new GoogleIdentityVerifier.VerifiedIdentity(
                        "desktop-sub", "desktop@example.com", "Desktop User", null, true));
        when(identities.link(eq("desktop-sub"), anyLong())).thenReturn(true);

        assertThat(service.challenge().nonce()).isEqualTo("nonce");
        var result = service.exchangeDesktopCode(
                "code", "verifier", "http://127.0.0.1:54321/oauth2/google/callback",
                "nonce", "RECRUITER", "Electron", "127.0.0.1");

        assertThat(result.newAccount()).isTrue();
        verify(roles).assignRecruiterRole(1L, NOW);
        verify(authentication).loginVerifiedIdentity(1L, "Electron", "127.0.0.1");
    }

    @Test
    void rejectsDesktopExchangeWhenDesktopClientIsNotConfigured() {
        assertThatThrownBy(() -> service.exchangeDesktopCode(
                "code", "verifier", "http://127.0.0.1:54321/oauth2/google/callback",
                "nonce", null, null, null))
                .isInstanceOfSatisfying(GoogleSignInException.class, exception ->
                        assertThat(exception.reason()).isEqualTo(GoogleSignInException.Reason.NOT_CONFIGURED));
        verifyNoInteractions(users, roles, authentication);
    }

    private AuthUser persisted(AuthUser user) {
        return new AuthUser(1L, user.email(), user.normalizedEmail(), user.status(),
                user.emailVerifiedAt(), null, user.createdAt(), user.updatedAt(), 0);
    }
}
