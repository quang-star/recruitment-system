package com.smartrecruitment.core.job.application;

import com.smartrecruitment.core.job.domain.EmploymentType;
import com.smartrecruitment.core.job.domain.WorkMode;
import com.smartrecruitment.core.shared.application.PageRequest;

public record MatchableJobFilter(
        String location,
        WorkMode workMode,
        String seniority,
        EmploymentType employmentType,
        Long minSalary,
        Long maxSalary,
        Long industryId,
        Long specializationId,
        Integer limit) {

    public MatchableJobFilter {
        location = PageRequest.text(location);
        seniority = PageRequest.text(seniority);
        limit = limit == null ? 200 : limit;
        if (limit < 1 || limit > 500)
            throw new IllegalArgumentException("limit must be between 1 and 500");
        if (minSalary != null && minSalary < 0)
            throw new IllegalArgumentException("minSalary cannot be negative");
        if (maxSalary != null && maxSalary < 0)
            throw new IllegalArgumentException("maxSalary cannot be negative");
        if (minSalary != null && maxSalary != null && minSalary > maxSalary)
            throw new IllegalArgumentException("minSalary cannot be greater than maxSalary");
    }
}
