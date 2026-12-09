package com.smartrecruitment.core.shared.api;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.ConstraintViolationException;
import jakarta.validation.Path;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MaxUploadSizeExceededException;

import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class GlobalExceptionHandlerTests {
    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    @Test
    void mapsMaxUploadSizeExceededByUploadEndpointUri() {
        var exception = new MaxUploadSizeExceededException(1024L);

        assertUploadError("/api/v2/candidates/me/avatar", "AVATAR_UPLOAD_TOO_LARGE",
                "Avatar image exceeds maximum allowed size", exception);
        assertUploadError("/api/v2/companies/1/logo", "COMPANY_IMAGE_TOO_LARGE",
                "Company image exceeds maximum allowed size", exception);
        assertUploadError("/api/v2/companies/1/cover", "COMPANY_IMAGE_TOO_LARGE",
                "Company image exceeds maximum allowed size", exception);
        assertUploadError("/api/v2/cvs", "CV_UPLOAD_TOO_LARGE",
                "CV file must not exceed 10 MiB", exception);

        HttpServletRequest nullUriRequest = mock(HttpServletRequest.class);
        when(nullUriRequest.getRequestURI()).thenReturn(null);
        var nullUriResponse = handler.handleMaxUpload(exception, nullUriRequest);
        assertEquals(HttpStatus.BAD_REQUEST, nullUriResponse.getStatusCode());
        assertNotNull(nullUriResponse.getBody());
        assertEquals("CV_UPLOAD_TOO_LARGE", nullUriResponse.getBody().code());
        assertEquals("CV file must not exceed 10 MiB", nullUriResponse.getBody().message());

        var nullRequestResponse = handler.handleMaxUpload(exception, null);
        assertEquals(HttpStatus.BAD_REQUEST, nullRequestResponse.getStatusCode());
        assertNotNull(nullRequestResponse.getBody());
        assertEquals("CV_UPLOAD_TOO_LARGE", nullRequestResponse.getBody().code());
        assertEquals("CV file must not exceed 10 MiB", nullRequestResponse.getBody().message());
    }

    @Test
    void mapsConstraintViolationExceptionToValidationFailedWithMergedFields() {
        Set<ConstraintViolation<?>> violations = new LinkedHashSet<>();
        violations.add(mockViolation("delete.version", "must be greater than or equal to 0"));
        violations.add(mockViolation("delete.version", "duplicate message should be ignored"));
        violations.add(mockViolation("upload.title", "size must be between 0 and 160"));

        var request = new MockHttpServletRequest("DELETE", "/api/v2/cvs/drafts/1");
        var exception = new ConstraintViolationException(violations) {
            @Override
            public Set<ConstraintViolation<?>> getConstraintViolations() {
                return violations;
            }
        };
        var response = handler.handleConstraintViolation(exception, request);

        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        ApiError body = response.getBody();
        assertNotNull(body);
        assertEquals("VALIDATION_FAILED", body.code());
        assertEquals("Request contains invalid fields", body.message());

        Object fieldsObj = body.details().get("fields");
        Map<?, ?> fields = assertInstanceOf(Map.class, fieldsObj);
        assertEquals("must be greater than or equal to 0", fields.get("delete.version"));
        assertEquals("size must be between 0 and 160", fields.get("upload.title"));
        assertEquals(2, fields.size());
    }

    @Test
    void mapsHandlerMethodValidationExceptionThroughMockMvc() throws Exception {
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new ValidationTestController())
                .setControllerAdvice(handler)
                .build();

        mvc.perform(post("/test/validate")
                        .param("version", "-1")
                        .param("title", "too-long-title"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.message").value("Request contains invalid fields"))
                .andExpect(jsonPath("$.details.fields.version").isNotEmpty())
                .andExpect(jsonPath("$.details.fields.title").isNotEmpty());

        mvc.perform(post("/test/validate-body")
                        .param("version", "-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.message").value("Request contains invalid fields"))
                .andExpect(jsonPath("$.details.fields.version").isNotEmpty())
                .andExpect(jsonPath("$.details.fields.name").isNotEmpty());
    }

    @Test
    void mapsAccessDeniedAndResponseStatusToApiError() {
        var request = new MockHttpServletRequest("GET", "/api/v2/dashboard/metrics");
        var denied = handler.handleAccessDenied(
                new org.springframework.security.access.AccessDeniedException("Not allowed"), request);
        assertEquals(HttpStatus.FORBIDDEN, denied.getStatusCode());
        assertNotNull(denied.getBody());
        assertEquals("FORBIDDEN", denied.getBody().code());

        var rse = handler.handleResponseStatus(
                new org.springframework.web.server.ResponseStatusException(HttpStatus.FORBIDDEN, "Admin required"), request);
        assertEquals(HttpStatus.FORBIDDEN, rse.getStatusCode());
        assertNotNull(rse.getBody());
        assertEquals("Admin required", rse.getBody().message());
    }

    private void assertUploadError(String uri, String expectedCode, String expectedMessage,
                                   MaxUploadSizeExceededException exception) {
        var request = new MockHttpServletRequest("POST", uri);
        var response = handler.handleMaxUpload(exception, request);
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertNotNull(response.getBody());
        assertEquals(expectedCode, response.getBody().code());
        assertEquals(expectedMessage, response.getBody().message());
    }

    private static ConstraintViolation<?> mockViolation(String pathText, String message) {
        ConstraintViolation<?> violation = mock(ConstraintViolation.class);
        Path path = mock(Path.class);
        when(path.toString()).thenReturn(pathText);
        when(violation.getPropertyPath()).thenReturn(path);
        when(violation.getMessage()).thenReturn(message);
        return violation;
    }

    record SamplePayload(@NotBlank String name) {
    }

    @RestController
    static class ValidationTestController {
        @PostMapping("/test/validate")
        String validateParams(@RequestParam @Min(0) Long version,
                              @RequestParam @Size(max = 5) String title) {
            return version + ":" + title;
        }

        @PostMapping("/test/validate-body")
        String validateParamAndBody(@RequestParam @Min(0) Long version,
                                    @Valid @RequestBody SamplePayload payload) {
            return version + ":" + payload.name();
        }
    }
}
