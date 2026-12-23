package com.smartrecruitment.core.job.api;

import com.smartrecruitment.core.job.api.JobApiModels.JobResponse;
import com.smartrecruitment.core.job.application.JobDiscovery;
import com.smartrecruitment.core.job.application.JobService;
import com.smartrecruitment.core.job.application.MatchableJobFilter;
import com.smartrecruitment.core.job.application.MatchableJobVersion;
import com.smartrecruitment.core.job.domain.EmploymentType;
import com.smartrecruitment.core.job.domain.WorkMode;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
public class JobDiscoveryController {
    private final JobService jobs;

    public JobDiscoveryController(JobService jobs) { this.jobs = jobs; }

    @GetMapping("/api/v2/public/jobs/discovery")
    public JobDiscovery discovery() { return jobs.publishedDiscovery(); }

    @GetMapping("/api/v2/public/jobs/matchable")
    public List<MatchableJobVersion> matchable(
            @RequestParam(defaultValue = "") String location,
            @RequestParam(required = false) WorkMode workMode,
            @RequestParam(defaultValue = "") String seniority,
            @RequestParam(required = false) EmploymentType employmentType,
            @RequestParam(required = false) Long minSalary,
            @RequestParam(required = false) Long maxSalary,
            @RequestParam(required = false) Long industryId,
            @RequestParam(required = false) Long specializationId,
            @RequestParam(defaultValue = "200") Integer limit) {
        return jobs.findMatchablePublished(new MatchableJobFilter(
                location, workMode, seniority, employmentType, minSalary, maxSalary,
                industryId, specializationId, limit));
    }

    @GetMapping("/api/v2/public/jobs/batch")
    public List<JobResponse> batch(@RequestParam List<Long> ids) {
        return jobs.findPublishedByIds(ids).stream().map(JobResponse::from).toList();
    }
}
