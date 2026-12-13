package com.smartrecruitment.gateway.security;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.ReactiveJwtDecoder;
import org.springframework.test.web.reactive.server.WebTestClient;
import reactor.core.publisher.Mono;

import java.time.Instant;
import java.util.List;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class GatewaySecurityRoutesTests {
    @LocalServerPort
    private int port;

    @TestConfiguration
    static class StubJwtDecoderConfig {
        @Bean
        @Primary
        ReactiveJwtDecoder stubJwtDecoder() {
            return token -> {
                List<String> roles = switch (token) {
                    case "candidate-token" -> List.of("CANDIDATE");
                    case "recruiter-token" -> List.of("RECRUITER");
                    case "admin-token" -> List.of("SYSTEM_ADMIN");
                    default -> List.of();
                };
                return Mono.just(Jwt.withTokenValue(token)
                        .header("alg", "RS256")
                        .subject("42")
                        .audience(List.of("smart-recruitment-api"))
                        .claim("roles", roles)
                        .issuedAt(Instant.now())
                        .expiresAt(Instant.now().plusSeconds(300))
                        .build());
            };
        }
    }

    @Test
    void internalEndpointsAreDeniedEvenForAuthenticatedUsers() {
        WebTestClient client = WebTestClient.bindToServer()
                .baseUrl("http://localhost:" + port)
                .build();

        for (String path : List.of(
                "/api/v2/companies/invitations/accept-for-account",
                "/api/v2/jobs/versions/1/recruit-access",
                "/api/v2/jobs/versions/1/preview-access",
                "/api/v2/dashboard/reprocessing/eligibility"
        )) {
            for (String token : List.of("candidate-token", "recruiter-token", "admin-token")) {
                client.get().uri(path)
                        .header("Authorization", "Bearer " + token)
                        .exchange()
                        .expectStatus().isForbidden();
            }
        }
    }

    @Test
    void adminEndpointsRejectNonSystemAdminRoles() {
        WebTestClient client = WebTestClient.bindToServer()
                .baseUrl("http://localhost:" + port)
                .build();

        for (String path : List.of(
                "/api/v2/dashboard/companies/1",
                "/api/v2/dashboard/catalog",
                "/api/v2/taxonomy/skills"
        )) {
            for (String token : List.of("candidate-token", "recruiter-token")) {
                client.get().uri(path)
                        .header("Authorization", "Bearer " + token)
                        .exchange()
                        .expectStatus().isForbidden();
            }
        }
    }

    @Test
    void googleDesktopExchangeEndpointIsPermittedWithoutJwt() {
        WebTestClient client = WebTestClient.bindToServer()
                .baseUrl("http://localhost:" + port)
                .build();

        client.post().uri("/api/v2/auth/google/desktop/exchange")
                .exchange()
                .expectStatus().value(status -> org.assertj.core.api.Assertions.assertThat(status)
                        .isNotIn(401, 403));
    }
}
