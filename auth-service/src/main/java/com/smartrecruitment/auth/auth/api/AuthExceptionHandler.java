package com.smartrecruitment.auth.auth.api;

import com.smartrecruitment.auth.shared.api.ApiError;
import com.smartrecruitment.auth.shared.api.CorrelationIdFilter;
import com.smartrecruitment.auth.user.application.CompanyInvitationAcceptanceException;
import com.smartrecruitment.auth.user.application.EmailAlreadyRegisteredException;
import com.smartrecruitment.auth.user.application.InvalidCredentialsException;
import com.smartrecruitment.auth.user.application.InvalidEmailVerificationTokenException;
import com.smartrecruitment.auth.user.application.InvalidRefreshTokenException;
import com.smartrecruitment.auth.user.application.CurrentUserUnavailableException;
import com.smartrecruitment.auth.user.application.VerificationEmailDeliveryException;
import com.smartrecruitment.auth.user.application.InvalidPasswordResetTokenException;
import com.smartrecruitment.auth.user.application.PasswordPolicyException;
import com.smartrecruitment.auth.user.application.SessionNotFoundException;
import com.smartrecruitment.auth.user.application.GoogleSignInException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.ConstraintViolationException;
import org.springframework.context.MessageSourceResolvable;
import org.springframework.core.MethodParameter;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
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

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.stream.Collectors;

@RestControllerAdvice
public class AuthExceptionHandler {
    @ExceptionHandler(CompanyInvitationAcceptanceException.class)
    ResponseEntity<ApiError> handleCompanyInvitation(CompanyInvitationAcceptanceException exception,
                                                      HttpServletRequest request) {
        return switch (exception.reason()) {
            case ACCOUNT_INELIGIBLE -> error(HttpStatus.FORBIDDEN, "INVITATION_ACCOUNT_INELIGIBLE",
                    "A verified candidate or recruiter account is required", Map.of(), request);
            case NOT_FOUND -> error(HttpStatus.NOT_FOUND, "COMPANY_INVITATION_NOT_FOUND",
                    "Company invitation was not found or is no longer active", Map.of(), request);
            case CONFLICT -> error(HttpStatus.CONFLICT, "COMPANY_INVITATION_CONFLICT",
                    "Invitation email or membership conflicts with the current account", Map.of(), request);
            case UNAVAILABLE -> error(HttpStatus.SERVICE_UNAVAILABLE, "COMPANY_INVITATION_UNAVAILABLE",
                    "Company invitation is temporarily unavailable. Please try again", Map.of(), request);
        };
    }

    @ExceptionHandler(GoogleSignInException.class)
    ResponseEntity<ApiError> handleGoogleSignIn(GoogleSignInException exception, HttpServletRequest request) {
        HttpStatus status = switch (exception.reason()) {
            case INVALID_TOKEN -> HttpStatus.UNAUTHORIZED;
            case NOT_CONFIGURED -> HttpStatus.SERVICE_UNAVAILABLE;
            case LINK_REQUIRED, ACCOUNT_CONFLICT -> HttpStatus.CONFLICT;
        };
        return error(status, "GOOGLE_" + exception.reason().name(), exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(EmailAlreadyRegisteredException.class)
    ResponseEntity<ApiError> handleDuplicateEmail(EmailAlreadyRegisteredException exception,
                                                  HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "EMAIL_ALREADY_REGISTERED", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(InvalidEmailVerificationTokenException.class)
    ResponseEntity<ApiError> handleInvalidToken(InvalidEmailVerificationTokenException exception,
                                                HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_EMAIL_VERIFICATION_TOKEN",
                exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(InvalidPasswordResetTokenException.class)
    ResponseEntity<ApiError> handleInvalidPasswordResetToken(InvalidPasswordResetTokenException exception,
                                                             HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_PASSWORD_RESET_TOKEN",
                exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(PasswordPolicyException.class)
    ResponseEntity<ApiError> handlePasswordPolicy(PasswordPolicyException exception,
                                                   HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "PASSWORD_POLICY_VIOLATION",
                exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(SessionNotFoundException.class)
    ResponseEntity<ApiError> handleSessionNotFound(SessionNotFoundException exception,
                                                   HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "SESSION_NOT_FOUND", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler({InvalidCredentialsException.class, InvalidRefreshTokenException.class})
    ResponseEntity<ApiError> handleAuthenticationFailure(RuntimeException exception, HttpServletRequest request) {
        String code = exception instanceof InvalidCredentialsException ? "INVALID_CREDENTIALS" : "INVALID_REFRESH_TOKEN";
        return error(HttpStatus.UNAUTHORIZED, code, exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(CurrentUserUnavailableException.class)
    ResponseEntity<ApiError> handleCurrentUserUnavailable(CurrentUserUnavailableException exception,
                                                          HttpServletRequest request) {
        return error(HttpStatus.UNAUTHORIZED, "CURRENT_USER_UNAVAILABLE", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(VerificationEmailDeliveryException.class)
    ResponseEntity<ApiError> handleVerificationEmailDelivery(VerificationEmailDeliveryException exception,
                                                             HttpServletRequest request) {
        return error(HttpStatus.SERVICE_UNAVAILABLE, "VERIFICATION_EMAIL_UNAVAILABLE",
                exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    ResponseEntity<ApiError> handleValidation(MethodArgumentNotValidException exception, HttpServletRequest request) {
        Map<String, Object> fields = exception.getBindingResult().getFieldErrors().stream()
                .collect(Collectors.toMap(field -> field.getField(), field -> String.valueOf(field.getDefaultMessage()),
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

    @ExceptionHandler(DataIntegrityViolationException.class)
    ResponseEntity<ApiError> handleDataIntegrity(DataIntegrityViolationException exception,
                                                 HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "CONFLICT", "Request conflicts with existing account data",
                Map.of(), request);
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<ApiError> handleIllegalArgument(IllegalArgumentException exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", exception.getMessage(), Map.of(), request);
    }

    @ExceptionHandler({
            HttpMessageNotReadableException.class,
            MethodArgumentTypeMismatchException.class,
            MissingServletRequestParameterException.class
    })
    ResponseEntity<ApiError> handleMalformedRequest(Exception exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "Request could not be parsed", Map.of(), request);
    }

    private static String resolveParameterName(ParameterValidationResult result) {
        MethodParameter parameter = result.getMethodParameter();
        String name = parameter != null ? parameter.getParameterName() : null;
        if (name == null || name.isBlank()) {
            name = parameter != null ? "arg" + parameter.getParameterIndex() : "request";
        }
        return name;
    }

    private static String resolveMessage(MessageSourceResolvable resolvable) {
        String message = resolvable.getDefaultMessage();
        return (message == null || message.isBlank()) ? "Invalid value" : message;
    }

    private ResponseEntity<ApiError> error(HttpStatus status, String code, String message,
                                           Map<String, Object> details, HttpServletRequest request) {
        return ResponseEntity.status(status)
                .body(ApiError.of(code, message, details, CorrelationIdFilter.current(request)));
    }
}
