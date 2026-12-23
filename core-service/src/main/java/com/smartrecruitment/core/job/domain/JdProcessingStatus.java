package com.smartrecruitment.core.job.domain;

public enum JdProcessingStatus {
    PENDING,
    PARSED,
    CONFIRMED,
    FAILED,
    NOT_REQUIRED;

    public static JdProcessingStatus resolve(boolean matchingSupported, String projectionStatus) {
        if (!matchingSupported) {
            return NOT_REQUIRED;
        }
        if (projectionStatus == null || projectionStatus.isBlank()) {
            return PENDING;
        }
        return switch (projectionStatus) {
            case "PARSED" -> PARSED;
            case "CONFIRMED" -> CONFIRMED;
            case "FAILED" -> FAILED;
            default -> PENDING;
        };
    }
}
