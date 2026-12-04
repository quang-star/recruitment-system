package com.smartrecruitment.core.dashboard.application;

import com.smartrecruitment.core.dashboard.application.port.DashboardRepository;
import com.smartrecruitment.core.recruiter.application.CompanyNotFoundException;
import com.smartrecruitment.core.recruiter.application.port.CompanyRepository;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;

@Service
public class DashboardService {
    private final DashboardRepository dashboard;
    private final CompanyRepository companies;

    public DashboardService(DashboardRepository dashboard, CompanyRepository companies) {
        this.dashboard = dashboard;
        this.companies = companies;
    }

    @Transactional(readOnly = true)
    public DashboardResult get(Long userId, List<String> roles, Long companyId) {
        return get(userId, roles, companyId, null);
    }

    @Transactional(readOnly = true)
    public DashboardResult get(Long userId, List<String> roles, Long companyId, Integer days) {
        if (companyId != null) {
            if (!roles.contains("RECRUITER")) {
                throw new AccessDeniedException("Recruiter role is required");
            }
            if (!companies.isActiveMember(companyId, userId)) {
                throw new CompanyNotFoundException();
            }
            Integer normalizedDays = days != null && days > 0 ? Math.min(days, 3650) : null;
            var pendingJob = dashboard.findPendingActionJob(userId, companyId);
            return new DashboardResult(
                    "RECRUITER",
                    dashboard.recruiterMetrics(userId, companyId, normalizedDays),
                    pendingJob != null ? pendingJob.jobId() : null,
                    pendingJob != null ? pendingJob.jobTitle() : null
            );
        }
        if (roles.contains("CANDIDATE")) {
            return new DashboardResult("CANDIDATE", dashboard.candidateMetrics(userId), null, null);
        }
        if (roles.contains("RECRUITER")) {
            throw new CompanyNotFoundException();
        }
        throw new AccessDeniedException("Dashboard is available only for candidate or recruiter accounts");
    }

    public record DashboardResult(
            String audience,
            Map<String, Long> metrics,
            Long pendingJobId,
            String pendingJobTitle
    ) { }
}

