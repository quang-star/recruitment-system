package com.smartrecruitment.auth.user.infrastructure;

import com.smartrecruitment.auth.user.application.GoogleDesktopCodeExchanger;
import com.smartrecruitment.auth.user.application.GoogleSignInException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static com.smartrecruitment.auth.user.application.GoogleSignInException.Reason.INVALID_TOKEN;
import static com.smartrecruitment.auth.user.application.GoogleSignInException.Reason.NOT_CONFIGURED;

@Component
public class GoogleDesktopTokenExchanger implements GoogleDesktopCodeExchanger {
    private static final String DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
    private static final Pattern LOOPBACK_REDIRECT = Pattern.compile(
            "^http://127\\.0\\.0\\.1:([1-9][0-9]{0,4})/oauth2/google/callback$");

    private final String clientId;
    private final String clientSecret;
    private final String tokenUri;
    private final RestTemplate restTemplate;

    @Autowired
    public GoogleDesktopTokenExchanger(
            @Value("${auth.google.desktop-client-id:}") String clientId,
            @Value("${auth.google.desktop-client-secret:}") String clientSecret) {
        this(clientId, clientSecret, DEFAULT_TOKEN_URI, defaultRestTemplate());
    }

    GoogleDesktopTokenExchanger(String clientId, String clientSecret, String tokenUri, RestTemplate restTemplate) {
        this.clientId = clientId == null ? "" : clientId.trim();
        this.clientSecret = clientSecret == null ? "" : clientSecret.trim();
        this.tokenUri = tokenUri;
        this.restTemplate = restTemplate;
    }

    private static RestTemplate defaultRestTemplate() {
        SimpleClientHttpRequestFactory requests = new SimpleClientHttpRequestFactory();
        requests.setConnectTimeout(Duration.ofSeconds(3));
        requests.setReadTimeout(Duration.ofSeconds(5));
        return new RestTemplate(requests);
    }

    @Override
    public String clientId() {
        return (!clientId.isBlank() && !clientSecret.isBlank()) ? clientId : "";
    }

    @Override
    public String exchangeForIdToken(String code, String codeVerifier, String redirectUri) {
        if (clientId().isBlank()) throw new GoogleSignInException(NOT_CONFIGURED);
        if (!isAllowedLoopbackRedirect(redirectUri) || code == null || code.isBlank()
                || codeVerifier == null || codeVerifier.isBlank()) {
            throw new GoogleSignInException(INVALID_TOKEN);
        }

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("grant_type", "authorization_code");
        form.add("code", code);
        form.add("code_verifier", codeVerifier);
        form.add("redirect_uri", redirectUri);
        form.add("client_id", clientId);
        form.add("client_secret", clientSecret);

        try {
            Map<?, ?> response = restTemplate.postForObject(tokenUri, new HttpEntity<>(form, headers), Map.class);
            if (response == null) throw new GoogleSignInException(INVALID_TOKEN);
            Object idToken = response.get("id_token");
            if (!(idToken instanceof String token) || token.isBlank()) {
                throw new GoogleSignInException(INVALID_TOKEN);
            }
            return token;
        } catch (RestClientException exception) {
            // Never surface upstream response bodies, authorization codes, or client secrets.
            throw new GoogleSignInException(INVALID_TOKEN);
        }
    }

    static boolean isAllowedLoopbackRedirect(String redirectUri) {
        if (redirectUri == null) return false;
        Matcher matcher = LOOPBACK_REDIRECT.matcher(redirectUri);
        if (!matcher.matches()) return false;
        int port = Integer.parseInt(matcher.group(1));
        return port >= 1024 && port <= 65535;
    }
}
