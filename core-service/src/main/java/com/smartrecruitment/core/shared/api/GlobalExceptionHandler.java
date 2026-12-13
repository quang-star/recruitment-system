package com.smartrecruitment.core.shared.api;

import com.smartrecruitment.core.candidate.application.CandidateProfileConflictException;
import com.smartrecruitment.core.candidate.application.CandidateProfileNotFoundException;
import com.smartrecruitment.core.cv.application.CandidateCvNotFoundException;
import com.smartrecruitment.core.cv.application.CvDraftConflictException;
import com.smartrecruitment.core.cv.application.CvDraftNotFoundException;
import com.smartrecruitment.core.cv.application.CvDraftValidationException;
import com.smartrecruitment.core.cv.application.CvStorageException;
import com.smartrecruitment.core.cv.application.CvUploadException;
import com.smartrecruitment.core.cv.application.CvRetryConflictException;
import com.smartrecruitment.core.recruiter.application.CompanyConflictException;
import com.smartrecruitment.core.recruiter.application.CompanyNotFoundException;
import com.smartrecruitment.core.recruiter.application.RecruiterProfileConflictException;
import com.smartrecruitment.core.recruiter.application.RecruiterProfileNotFoundException;
import com.smartrecruitment.core.recruiter.application.CompanyInvitationConflictException;
import com.smartrecruitment.core.recruiter.application.CompanyInvitationNotFoundException;
import com.smartrecruitment.core.recruiter.application.CompanyInvitationDeliveryException;
import com.smartrecruitment.core.recruiter.application.CompanyMemberConflictException;
import com.smartrecruitment.core.recruiter.application.CompanyMemberNotFoundException;
import com.smartrecruitment.core.job.application.JobConflictException;
import com.smartrecruitment.core.job.application.JobNotFoundException;
import com.smartrecruitment.core.job.application.JobStateException;
import com.smartrecruitment.core.application.application.ApplicationConflictException;
import com.smartrecruitment.core.application.application.ApplicationNotFoundException;
import com.smartrecruitment.core.application.application.ApplicationStateException;
import com.smartrecruitment.core.notification.application.NotificationNotFoundException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.ConstraintViolationException;
import org.springframework.context.MessageSourceResolvable;
import org.springframework.core.MethodParameter;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.validation.FieldError;
import org.springframework.validation.ObjectError;
import org.springframework.validation.method.ParameterErrors;
import org.springframework.validation.method.ParameterValidationResult;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.server.ResponseStatusException;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

@RestControllerAdvice
public class GlobalExceptionHandler {
    @ExceptionHandler(com.smartrecruitment.core.catalog.application.CategoryConflictException.class)
    ResponseEntity<ApiError> handleCategoryConflict(com.smartrecruitment.core.catalog.application.CategoryConflictException exception,
                                                   HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "CATEGORY_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CandidateProfileNotFoundException.class)
    ResponseEntity<ApiError> handleNotFound(CandidateProfileNotFoundException exception, HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "CANDIDATE_PROFILE_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(RecruiterProfileNotFoundException.class)
    ResponseEntity<ApiError> handleRecruiterProfileNotFound(RecruiterProfileNotFoundException exception,
                                                            HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "RECRUITER_PROFILE_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyNotFoundException.class)
    ResponseEntity<ApiError> handleCompanyNotFound(CompanyNotFoundException exception, HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "COMPANY_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CandidateCvNotFoundException.class)
    ResponseEntity<ApiError> handleCvNotFound(CandidateCvNotFoundException exception, HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "CV_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CvDraftNotFoundException.class)
    ResponseEntity<ApiError> handleCvDraftNotFound(CvDraftNotFoundException exception, HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "CV_DRAFT_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CvDraftConflictException.class)
    ResponseEntity<ApiError> handleCvDraftConflict(CvDraftConflictException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "CV_DRAFT_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CvDraftValidationException.class)
    ResponseEntity<ApiError> handleCvDraftValidation(CvDraftValidationException exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "CV_DRAFT_INVALID", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CvUploadException.class)
    ResponseEntity<ApiError> handleCvUpload(CvUploadException exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "CV_UPLOAD_INVALID", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CvStorageException.class)
    ResponseEntity<ApiError> handleCvStorage(CvStorageException exception, HttpServletRequest request) {
        return error(HttpStatus.SERVICE_UNAVAILABLE, "CV_STORAGE_UNAVAILABLE", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CvRetryConflictException.class)
    ResponseEntity<ApiError> handleCvRetryConflict(CvRetryConflictException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "CV_RETRY_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<ApiError> handleMaxUpload(MaxUploadSizeExceededException exception, HttpServletRequest request) {
        String uri = request != null ? request.getRequestURI() : null;
        if (uri != null && uri.contains("/avatar")) {
            return error(HttpStatus.BAD_REQUEST, "AVATAR_UPLOAD_TOO_LARGE",
                    "Avatar image exceeds maximum allowed size", Map.of(), request);
        }
        if (uri != null && (uri.contains("/logo") || uri.contains("/cover"))) {
            return error(HttpStatus.BAD_REQUEST, "COMPANY_IMAGE_TOO_LARGE",
                    "Company image exceeds maximum allowed size", Map.of(), request);
        }
        return error(HttpStatus.BAD_REQUEST, "CV_UPLOAD_TOO_LARGE", "CV file must not exceed 10 MiB", Map.of(), request);
    }

    @ExceptionHandler(CandidateProfileConflictException.class)
    ResponseEntity<ApiError> handleConflict(CandidateProfileConflictException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "OPTIMISTIC_LOCK_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(RecruiterProfileConflictException.class)
    ResponseEntity<ApiError> handleRecruiterProfileConflict(RecruiterProfileConflictException exception,
                                                             HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "OPTIMISTIC_LOCK_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyConflictException.class)
    ResponseEntity<ApiError> handleCompanyConflict(CompanyConflictException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "COMPANY_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyInvitationNotFoundException.class)
    ResponseEntity<ApiError> handleInvitationNotFound(CompanyInvitationNotFoundException exception,
                                                       HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "COMPANY_INVITATION_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyMemberNotFoundException.class)
    ResponseEntity<ApiError> handleCompanyMemberNotFound(CompanyMemberNotFoundException exception,
                                                          HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "COMPANY_MEMBER_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyInvitationConflictException.class)
    ResponseEntity<ApiError> handleInvitationConflict(CompanyInvitationConflictException exception,
                                                       HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "COMPANY_INVITATION_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyMemberConflictException.class)
    ResponseEntity<ApiError> handleCompanyMemberConflict(CompanyMemberConflictException exception,
                                                          HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "COMPANY_MEMBER_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CompanyInvitationDeliveryException.class)
    ResponseEntity<ApiError> handleInvitationDelivery(CompanyInvitationDeliveryException exception,
                                                       HttpServletRequest request) {
        return error(HttpStatus.SERVICE_UNAVAILABLE, "COMPANY_INVITATION_DELIVERY_FAILED",
                exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(JobNotFoundException.class)
    ResponseEntity<ApiError> handleJobNotFound(JobNotFoundException exception, HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "JOB_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(JobConflictException.class)
    ResponseEntity<ApiError> handleJobConflict(JobConflictException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "JOB_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(JobStateException.class)
    ResponseEntity<ApiError> handleJobState(JobStateException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "JOB_INVALID_STATE", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(ApplicationNotFoundException.class)
    ResponseEntity<ApiError> handleApplicationNotFound(ApplicationNotFoundException exception, HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "APPLICATION_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(ApplicationConflictException.class)
    ResponseEntity<ApiError> handleApplicationConflict(ApplicationConflictException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "APPLICATION_CONFLICT", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(ApplicationStateException.class)
    ResponseEntity<ApiError> handleApplicationState(ApplicationStateException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "APPLICATION_INVALID_STATE", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(NotificationNotFoundException.class)
    ResponseEntity<ApiError> handleNotificationNotFound(NotificationNotFoundException exception,
                                                         HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "NOTIFICATION_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<ApiError> handleIllegalArgument(IllegalArgumentException exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(AccessDeniedException.class)
    ResponseEntity<ApiError> handleAccessDenied(AccessDeniedException exception, HttpServletRequest request) {
        String message = exception.getMessage() == null || exception.getMessage().isBlank()
                ? "Access denied" : exception.getMessage();
        return error(HttpStatus.FORBIDDEN, "FORBIDDEN", message, Map.of(), request);
    }

    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<ApiError> handleResponseStatus(ResponseStatusException exception, HttpServletRequest request) {
        HttpStatus status = HttpStatus.resolve(exception.getStatusCode().value());
        HttpStatus resolved = status != null ? status : HttpStatus.BAD_REQUEST;
        String message = exception.getReason() != null && !exception.getReason().isBlank()
                ? exception.getReason() : resolved.getReasonPhrase();
        String code = resolved == HttpStatus.FORBIDDEN ? "FORBIDDEN"
                : resolved == HttpStatus.NOT_FOUND ? "NOT_FOUND"
                : resolved == HttpStatus.CONFLICT ? "CONFLICT"
                : "INVALID_REQUEST";
        return error(resolved, code, message, Map.of(), request);
    }

    @ExceptionHandler({
            HttpMessageNotReadableException.class,
            MethodArgumentTypeMismatchException.class,
            MissingServletRequestParameterException.class
    })
    ResponseEntity<ApiError> handleMalformedRequest(Exception exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "Request could not be parsed", Map.of(), request);
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    ResponseEntity<ApiError> handleValidation(MethodArgumentNotValidException exception, HttpServletRequest request) {
        Map<String, Object> fields = exception.getBindingResult().getFieldErrors().stream()
                .collect(Collectors.toMap(error -> error.getField(), error -> String.valueOf(error.getDefaultMessage()),
                        (first, ignored) -> first));
        return error(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request contains invalid fields",
                Map.of("fields", fields), request);
    }

    @ExceptionHandler(ConstraintViolationException.class)
    ResponseEntity<ApiError> handleConstraintViolation(ConstraintViolationException exception,
                                                       HttpServletRequest request) {
        Map<String, Object> fields = new LinkedHashMap<>();
        for (ConstraintViolation<?> violation : exception.getConstraintViolations()) {
            String path = violation.getPropertyPath() != null ? violation.getPropertyPath().toString() : "";
            String key = path.isBlank() ? "request" : path;
            String message = violation.getMessage() != null ? violation.getMessage() : "Invalid value";
            fields.putIfAbsent(key, message);
        }
        return error(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request contains invalid fields",
                Map.of("fields", Map.copyOf(fields)), request);
    }

    @ExceptionHandler(HandlerMethodValidationException.class)
    ResponseEntity<ApiError> handleMethodValidation(HandlerMethodValidationException exception,
                                                    HttpServletRequest request) {
        Map<String, Object> fields = new LinkedHashMap<>();
        for (ParameterValidationResult result : exception.getParameterValidationResults()) {
            if (result instanceof ParameterErrors parameterErrors) {
                for (FieldError fieldError : parameterErrors.getFieldErrors()) {
                    fields.putIfAbsent(fieldError.getField(), resolveMessage(fieldError));
                }
                for (ObjectError objectError : parameterErrors.getGlobalErrors()) {
                    fields.putIfAbsent(resolveParameterName(result), resolveMessage(objectError));
                }
                continue;
            }
            String paramName = resolveParameterName(result);
            for (MessageSourceResolvable resolvable : result.getResolvableErrors()) {
                String key = resolvable instanceof FieldError fieldError ? fieldError.getField() : paramName;
                fields.putIfAbsent(key, resolveMessage(resolvable));
            }
        }
        return error(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request contains invalid fields",
                Map.of("fields", Map.copyOf(fields)), request);
    }

    private static String resolveParameterName(ParameterValidationResult result) {
        MethodParameter parameter = result.getMethodParameter();
        String name = parameter != null ? parameter.getParameterName() : null;
        if (name == null || name.isBlank()) {
            name = parameter != null ? "arg" + parameter.getParameterIndex() : "request";
        }
        if (result.getContainerIndex() != null) {
            return name + "[" + result.getContainerIndex() + "]";
        }
        if (result.getContainerKey() != null) {
            return name + "[" + result.getContainerKey() + "]";
        }
        return name;
    }

    private static String resolveMessage(MessageSourceResolvable resolvable) {
        String message = resolvable.getDefaultMessage();
        return (message == null || message.isBlank()) ? "Invalid value" : message;
    }

    private ResponseEntity<ApiError> error(HttpStatus status, String code, String message,
                                           Map<String, Object> details, HttpServletRequest request) {
        String correlationId = request != null ? CorrelationIdFilter.current(request) : UUID.randomUUID().toString();
        return ResponseEntity.status(status)
                .body(ApiError.of(code, message, details, correlationId));
    }
}
