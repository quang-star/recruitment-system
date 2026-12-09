package com.smartrecruitment.core.shared.domain;

import java.net.URI;
import java.util.Locale;

/** Validates external and internal asset URLs in framework-free domain records. */
public final class SafeUrls {
    private SafeUrls() {
    }

    public static String requireHttpUrl(String value, String field, int maxLength) {
        String normalized = normalize(value, field, maxLength);
        if (normalized == null) {
            return null;
        }
        return validateHttpUri(normalized, field);
    }

    public static String requireImageOrRelativeUrl(String value, String field, int maxLength) {
        String normalized = normalize(value, field, maxLength);
        if (normalized == null) {
            return null;
        }
        if (normalized.startsWith("/")) {
            if (normalized.startsWith("//") || normalized.indexOf('\\') >= 0
                    || normalized.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
                throw new IllegalArgumentException(field + " has invalid relative path");
            }
            return normalized;
        }
        return validateHttpUri(normalized, field);
    }

    private static String normalize(String value, String field, int maxLength) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String normalized = value.trim();
        if (normalized.length() > maxLength) {
            throw new IllegalArgumentException(field + " is too long");
        }
        return normalized;
    }

    private static String validateHttpUri(String normalized, String field) {
        URI uri;
        try {
            uri = URI.create(normalized);
        } catch (IllegalArgumentException exception) {
            throw new IllegalArgumentException(field + " must be a valid http or https URL");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if ((!"http".equals(scheme) && !"https".equals(scheme))
                || uri.getHost() == null || uri.getHost().isBlank()) {
            throw new IllegalArgumentException(field + " must use http or https URL");
        }
        return normalized;
    }
}
