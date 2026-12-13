package com.smartrecruitment.auth.auth.api;

import com.smartrecruitment.auth.user.application.AuthAccountRecoveryService;
import com.smartrecruitment.auth.user.application.AuthAuthenticationService;
import com.smartrecruitment.auth.user.application.AuthCurrentUserService;
import com.smartrecruitment.auth.user.application.AuthRegistrationService;
import com.smartrecruitment.auth.user.application.AuthSessionManagementService;
import com.smartrecruitment.auth.user.application.InvalidCredentialsException;
import com.smartrecruitment.auth.user.application.RegistrationResult;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.MethodParameter;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;

import java.time.Instant;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class AuthControllerValidationTests {
    private final AuthRegistrationService registrationService = mock(AuthRegistrationService.class);
    private final AuthAuthenticationService authenticationService = mock(AuthAuthenticationService.class);
    private final AuthCurrentUserService currentUserService = mock(AuthCurrentUserService.class);
    private final AuthAccountRecoveryService accountRecoveryService = mock(AuthAccountRecoveryService.class);
    private final AuthSessionManagementService sessionManagementService = mock(AuthSessionManagementService.class);
    private MockMvc http;

    @BeforeEach
    void setUp() {
        AuthController controller = new AuthController(
                registrationService,
                authenticationService,
                currentUserService,
                accountRecoveryService,
                sessionManagementService);
        Jwt testJwt = Jwt.withTokenValue("synthetic")
                .header("alg", "none")
                .subject("1")
                .claim("roles", List.of("CANDIDATE"))
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(300))
                .build();
        http = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new AuthExceptionHandler())
                .setCustomArgumentResolvers(new HandlerMethodArgumentResolver() {
                    @Override
                    public boolean supportsParameter(MethodParameter parameter) {
                        return Jwt.class.isAssignableFrom(parameter.getParameterType());
                    }

                    @Override
                    public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mavContainer,
                                                  NativeWebRequest webRequest, WebDataBinderFactory binderFactory) {
                        return testJwt;
                    }
                })
                .build();
    }

    @Test
    void rejectsPasswordsOver72Utf8BytesOnRegisterResetAndChange() throws Exception {
        String asciiOver = "a".repeat(73);
        String multibyteOver = "á".repeat(37); // 74 UTF-8 bytes
        String token = "a".repeat(64);

        for (String password : List.of(asciiOver, multibyteOver)) {
            http.perform(post("/api/v2/auth/register")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"email\":\"user@example.com\",\"password\":\"" + password + "\",\"accountType\":\"CANDIDATE\"}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));

            http.perform(post("/api/v2/auth/reset-password")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"token\":\"" + token + "\",\"newPassword\":\"" + password + "\"}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));

            http.perform(post("/api/v2/auth/change-password")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"currentPassword\":\"old-password-1\",\"newPassword\":\"" + password + "\"}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        }

        verifyNoInteractions(registrationService, accountRecoveryService);
    }

    @Test
    void acceptsExactly72Utf8BytesOnRegister() throws Exception {
        String exactUtf8Limit = "á".repeat(36); // 72 UTF-8 bytes
        when(registrationService.register(eq("user@example.com"), eq(exactUtf8Limit), eq("CANDIDATE")))
                .thenReturn(new RegistrationResult(1L, "user@example.com", "PENDING", true));

        http.perform(post("/api/v2/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\",\"password\":\"" + exactUtf8Limit + "\",\"accountType\":\"CANDIDATE\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.email").value("user@example.com"));

        verify(registrationService).register("user@example.com", exactUtf8Limit, "CANDIDATE");
    }

    @Test
    void mapsLoginFailureWithOver72BytesTo401InsteadOf500() throws Exception {
        String multibyteOver = "á".repeat(37);
        when(authenticationService.login(eq("user@example.com"), eq(multibyteOver), any(), any(), any(), any()))
                .thenThrow(new InvalidCredentialsException());

        http.perform(post("/api/v2/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\",\"password\":\"" + multibyteOver + "\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
    }

    @Test
    void rejectsMalformedJsonAs400InvalidRequest() throws Exception {
        http.perform(post("/api/v2/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{not-json"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
    }
}
