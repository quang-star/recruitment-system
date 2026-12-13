package com.smartrecruitment.auth.user.infrastructure;

import com.smartrecruitment.auth.user.application.GoogleSignInException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class GoogleDesktopTokenExchangerTests {
    private static final String CLIENT_ID = "desktop-client.apps.googleusercontent.com";
    private static final String CLIENT_SECRET = "desktop-super-secret";
    private static final String TOKEN_URI = "https://oauth2.googleapis.com/token";
    private static final String VALID_REDIRECT = "http://127.0.0.1:54321/oauth2/google/callback";
    private static final String VALID_VERIFIER = "a".repeat(43);

    @Test
    void requiresBothClientIdAndClientSecretToBeConfigured() {
        var missingSecret = new GoogleDesktopTokenExchanger(CLIENT_ID, "", TOKEN_URI, new RestTemplate());
        assertThat(missingSecret.clientId()).isEmpty();
        assertThatThrownBy(() -> missingSecret.exchangeForIdToken("auth-code", VALID_VERIFIER, VALID_REDIRECT))
                .isInstanceOfSatisfying(GoogleSignInException.class, exception ->
                        assertThat(exception.reason()).isEqualTo(GoogleSignInException.Reason.NOT_CONFIGURED));

        var missingClientId = new GoogleDesktopTokenExchanger("", CLIENT_SECRET, TOKEN_URI, new RestTemplate());
        assertThat(missingClientId.clientId()).isEmpty();
    }

    @Test
    void enforcesStrictLoopbackCallbackRedirectUri() {
        assertThat(GoogleDesktopTokenExchanger.isAllowedLoopbackRedirect(VALID_REDIRECT)).isTrue();
        assertThat(GoogleDesktopTokenExchanger.isAllowedLoopbackRedirect("http://127.0.0.1:1024/oauth2/google/callback")).isTrue();
        assertThat(GoogleDesktopTokenExchanger.isAllowedLoopbackRedirect("http://127.0.0.1:65535/oauth2/google/callback")).isTrue();

        for (String invalid : new String[] {
                null,
                "http://localhost:54321/oauth2/google/callback",
                "https://127.0.0.1:54321/oauth2/google/callback",
                "http://127.0.0.1:80/oauth2/google/callback",
                "http://127.0.0.1:65536/oauth2/google/callback",
                "http://127.0.0.1:54321/other",
                "http://127.0.0.1:54321/oauth2/google/callback?extra=1",
                "https://evil.example.com/oauth2/google/callback"
        }) {
            assertThat(GoogleDesktopTokenExchanger.isAllowedLoopbackRedirect(invalid)).isFalse();
        }
    }

    @Test
    void exchangesAuthorizationCodeViaFormPostAndReturnsIdToken() {
        RestTemplate restTemplate = new RestTemplate();
        MockRestServiceServer server = MockRestServiceServer.createServer(restTemplate);
        server.expect(requestTo(TOKEN_URI))
                .andExpect(method(HttpMethod.POST))
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_FORM_URLENCODED))
                .andExpect(content().formDataContains(java.util.Map.of(
                        "grant_type", "authorization_code",
                        "code", "auth-code",
                        "code_verifier", VALID_VERIFIER,
                        "redirect_uri", VALID_REDIRECT,
                        "client_id", CLIENT_ID,
                        "client_secret", CLIENT_SECRET)))
                .andRespond(withSuccess("{\"id_token\":\"signed-google-id-token\",\"access_token\":\"unused\"}",
                        MediaType.APPLICATION_JSON));

        var exchanger = new GoogleDesktopTokenExchanger(CLIENT_ID, CLIENT_SECRET, TOKEN_URI, restTemplate);
        assertThat(exchanger.clientId()).isEqualTo(CLIENT_ID);
        assertThat(exchanger.exchangeForIdToken("auth-code", VALID_VERIFIER, VALID_REDIRECT))
                .isEqualTo("signed-google-id-token");
        server.verify();
    }

    @Test
    void mapsUpstreamTokenFailuresWithoutLeakingSecretsOrCodes() {
        RestTemplate restTemplate = new RestTemplate();
        MockRestServiceServer server = MockRestServiceServer.createServer(restTemplate);
        server.expect(requestTo(TOKEN_URI))
                .andRespond(withStatus(HttpStatus.BAD_REQUEST)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"error\":\"invalid_grant\",\"secret\":\"desktop-super-secret\"}"));

        var exchanger = new GoogleDesktopTokenExchanger(CLIENT_ID, CLIENT_SECRET, TOKEN_URI, restTemplate);
        assertThatThrownBy(() -> exchanger.exchangeForIdToken("sensitive-code", VALID_VERIFIER, VALID_REDIRECT))
                .isInstanceOfSatisfying(GoogleSignInException.class, exception -> {
                    assertThat(exception.reason()).isEqualTo(GoogleSignInException.Reason.INVALID_TOKEN);
                    assertThat(exception.getMessage()).doesNotContain(CLIENT_SECRET);
                    assertThat(exception.getMessage()).doesNotContain("sensitive-code");
                });
        server.verify();
    }
}
