package com.smartrecruitment.auth.auth.api;

import com.smartrecruitment.auth.user.application.AuthenticationResult;
import com.smartrecruitment.auth.user.application.GoogleSignInException;
import com.smartrecruitment.auth.user.application.GoogleSignInService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.Instant;
import java.util.List;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class GoogleAuthControllerTests {
    private final GoogleSignInService service = mock(GoogleSignInService.class);
    private MockMvc http;

    @BeforeEach
    void setUp() {
        http = MockMvcBuilders.standaloneSetup(new GoogleAuthController(service))
                .setControllerAdvice(new AuthExceptionHandler()).build();
    }

    @Test
    void returnsPublicClientIdAndNonCachedChallenge() throws Exception {
        when(service.clientId()).thenReturn("public-client-id");
        when(service.desktopClientId()).thenReturn("desktop-client-id");
        when(service.challenge()).thenReturn(new GoogleSignInService.Challenge("n".repeat(64), Instant.now().plusSeconds(300)));
        http.perform(get("/api/v2/auth/google/config")).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.clientId").value("public-client-id"))
                .andExpect(jsonPath("$.desktopClientId").value("desktop-client-id"));
        http.perform(post("/api/v2/auth/google/challenge")).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.nonce").value("n".repeat(64)));
    }

    @Test
    void rejectsMissingNonceOversizedTokenAndAdminRoleBeforeCallingService() throws Exception {
        String prefix = "{\"credential\":\"token\",\"nonce\":\"" + "n".repeat(64) + "\",";
        for (String body : new String[] {
                "{\"credential\":\"token\"}",
                prefix + "\"accountType\":\"SYSTEM_ADMIN\"}",
                "{\"credential\":\"" + "x".repeat(16385) + "\",\"nonce\":\"" + "n".repeat(64) + "\"}" }) {
            http.perform(post("/api/v2/auth/google/login").contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        }
        verifyNoInteractions(service);
    }

    @Test
    void returnsSessionWithGoogleProfileHintOnFirstLogin() throws Exception {
        Instant now = Instant.parse("2026-11-18T10:00:00Z");
        when(service.login(eq("google-token"), eq("n".repeat(64)), eq("CANDIDATE"), any(), any()))
                .thenReturn(new GoogleSignInService.GoogleLoginResult(
                        new AuthenticationResult(42L, "app-access", "app-refresh",
                                now.plusSeconds(900), now.plusSeconds(86400), List.of("CANDIDATE")),
                        true,
                        new GoogleSignInService.GoogleProfileHint(
                                "Nguyễn Văn An", "https://lh3.googleusercontent.com/a/an", "an@example.com")));
        http.perform(post("/api/v2/auth/google/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"credential\":\"google-token\",\"nonce\":\"" + "n".repeat(64)
                                + "\",\"accountType\":\"CANDIDATE\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.userId").value("42"))
                .andExpect(jsonPath("$.accessToken").value("app-access"))
                .andExpect(jsonPath("$.refreshToken").value("app-refresh"))
                .andExpect(jsonPath("$.roles[0]").value("CANDIDATE"))
                .andExpect(jsonPath("$.newAccount").value(true))
                .andExpect(jsonPath("$.googleProfile.displayName").value("Nguyễn Văn An"))
                .andExpect(jsonPath("$.googleProfile.avatarUrl").value("https://lh3.googleusercontent.com/a/an"))
                .andExpect(jsonPath("$.googleProfile.email").value("an@example.com"));
    }

    @Test
    void returnsActionableLinkRequiredErrorWithoutEchoingGoogleCredential() throws Exception {
        when(service.login(anyString(), anyString(), isNull(), any(), any()))
                .thenThrow(new GoogleSignInException(GoogleSignInException.Reason.LINK_REQUIRED));
        http.perform(post("/api/v2/auth/google/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"credential\":\"sensitive-provider-token\",\"nonce\":\"" + "n".repeat(64) + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("GOOGLE_LINK_REQUIRED"))
                .andExpect(jsonPath("$.message").value("Email này đã đăng ký tài khoản bằng mật khẩu. Vui lòng đăng nhập bằng email và mật khẩu hiện có."))
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("sensitive-provider-token"))));
    }

    @Test
    void validatesAndExchangesDesktopAuthorizationCode() throws Exception {
        String validNonce = "n".repeat(64);
        String validVerifier = "v".repeat(43);
        String validRedirect = "http://127.0.0.1:54321/oauth2/google/callback";

        for (String invalidBody : new String[] {
                "{\"code\":\"abc\",\"codeVerifier\":\"" + validVerifier + "\",\"redirectUri\":\"http://localhost:54321/oauth2/google/callback\",\"nonce\":\"" + validNonce + "\"}",
                "{\"code\":\"abc\",\"codeVerifier\":\"short\",\"redirectUri\":\"" + validRedirect + "\",\"nonce\":\"" + validNonce + "\"}",
                "{\"code\":\"abc\",\"codeVerifier\":\"" + validVerifier + "\",\"redirectUri\":\"" + validRedirect + "\",\"nonce\":\"" + validNonce + "\",\"accountType\":\"SYSTEM_ADMIN\"}"
        }) {
            http.perform(post("/api/v2/auth/google/desktop/exchange")
                            .contentType(MediaType.APPLICATION_JSON).content(invalidBody))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        }
        verifyNoInteractions(service);

        Instant now = Instant.parse("2026-11-18T10:00:00Z");
        when(service.exchangeDesktopCode(eq("sensitive-code"), eq(validVerifier), eq(validRedirect),
                eq(validNonce), eq("CANDIDATE"), any(), any()))
                .thenReturn(new GoogleSignInService.GoogleLoginResult(
                        new AuthenticationResult(42L, "app-access", "app-refresh",
                                now.plusSeconds(900), now.plusSeconds(86400), List.of("CANDIDATE")),
                        false,
                        new GoogleSignInService.GoogleProfileHint("An", null, "an@example.com")));

        http.perform(post("/api/v2/auth/google/desktop/exchange")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"sensitive-code\",\"codeVerifier\":\"" + validVerifier
                                + "\",\"redirectUri\":\"" + validRedirect + "\",\"nonce\":\"" + validNonce
                                + "\",\"accountType\":\"CANDIDATE\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.userId").value("42"))
                .andExpect(jsonPath("$.accessToken").value("app-access"))
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("sensitive-code"))))
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString(validVerifier))));
    }
}
