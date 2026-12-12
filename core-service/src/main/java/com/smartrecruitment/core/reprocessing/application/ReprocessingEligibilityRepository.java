package com.smartrecruitment.core.reprocessing.application;


public interface ReprocessingEligibilityRepository {
    Reason check(ReprocessingEligibilityCheck check);

    enum Reason { LIVE, SOURCE_NOT_AVAILABLE, SOURCE_CHANGED, ACCESS_REVOKED, OUTSIDE_IT }
}
