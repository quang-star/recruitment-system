package com.smartrecruitment.core.job.application;

import com.smartrecruitment.core.job.api.JobDiscoveryController;
import com.smartrecruitment.core.job.domain.EmploymentType;
import com.smartrecruitment.core.job.domain.Job;
import com.smartrecruitment.core.job.domain.JobStatus;
import com.smartrecruitment.core.job.domain.JobVersion;
import com.smartrecruitment.core.job.domain.WorkMode;
import com.smartrecruitment.core.shared.api.GlobalExceptionHandler;
import com.smartrecruitment.core.shared.config.BusinessIdentityJsonConfig;
import org.junit.jupiter.api.Test;
import org.springframework.http.converter.json.JacksonJsonHttpMessageConverter;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.json.JsonMapper;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.LongStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class JobDiscoveryApiTests {
    @Test
    void returnsDiscoveryAndKeepsLargeCategoryIdentitiesPrecise() throws Exception {
        var discovery = new JobDiscovery(List.of("Cần Thơ"), List.of(
                new JobDiscovery.Category(9007199254740993L, null, "Công nghệ thông tin", 14)));
        var service = mock(JobService.class);
        when(service.publishedDiscovery()).thenReturn(discovery);
        var mvc = MockMvcBuilders.standaloneSetup(new JobDiscoveryController(service)).build();
        mvc.perform(get("/api/v2/public/jobs/discovery")).andExpect(status().isOk())
                .andExpect(jsonPath("$.locations[0]").value("Cần Thơ"))
                .andExpect(jsonPath("$.categories[0].jobCount").value(14));
        verify(service).publishedDiscovery();
        var mapper = JsonMapper.builder().addModule(new BusinessIdentityJsonConfig().businessIdentityModule()).build();
        var json = mapper.readTree(mapper.writeValueAsString(discovery));
        assertThat(json.at("/categories/0/industryId").asString()).isEqualTo("9007199254740993");
        assertThat(json.at("/categories/0/industryId").isString()).isTrue();
        assertThat(json.at("/categories/0/jobCount").isIntegralNumber()).isTrue();
    }

    @Test
    void returnsMatchableJobsWithStringIdentitiesAndValidatesFilters() throws Exception {
        var service = mock(JobService.class);
        when(service.findMatchablePublished(any())).thenReturn(List.of(
                new MatchableJobVersion(9007199254740993L, 9007199254740994L, 9007199254740995L)));
        var mapper = JsonMapper.builder().addModule(new BusinessIdentityJsonConfig().businessIdentityModule()).build();
        var mvc = MockMvcBuilders.standaloneSetup(new JobDiscoveryController(service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setMessageConverters(new JacksonJsonHttpMessageConverter(mapper))
                .build();

        mvc.perform(get("/api/v2/public/jobs/matchable")
                        .queryParam("location", "Hà Nội")
                        .queryParam("workMode", "REMOTE")
                        .queryParam("employmentType", "FULL_TIME")
                        .queryParam("limit", "50"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].jobId").value("9007199254740993"))
                .andExpect(jsonPath("$[0].jobVersionId").value("9007199254740994"))
                .andExpect(jsonPath("$[0].companyId").value("9007199254740995"));

        verify(service).findMatchablePublished(new MatchableJobFilter(
                "Hà Nội", WorkMode.REMOTE, "", EmploymentType.FULL_TIME, null, null, null, null, 50));

        for (String badQuery : List.of("limit=0", "limit=501", "minSalary=-1",
                "minSalary=3000&maxSalary=1000", "workMode=INVALID")) {
            mvc.perform(get("/api/v2/public/jobs/matchable?" + badQuery))
                    .andExpect(status().isBadRequest());
        }
    }

    @Test
    void returnsBatchPublishedJobsAndValidatesIds() throws Exception {
        var service = mock(JobService.class);
        var version = new JobVersion(9007199254740994L, 1, "Backend Engineer", "Desc", "Java",
                null, "Hà Nội", "VN", WorkMode.REMOTE, EmploymentType.FULL_TIME, "Junior", 1,
                null, null, null, null, false, null, "a".repeat(64), 10L);
        var job = new Job(9007199254740993L, 9007199254740995L, 10L, JobStatus.PUBLISHED,
                OffsetDateTime.now(ZoneOffset.UTC), null, 1L, version);
        when(service.findPublishedByIds(List.of(9007199254740993L))).thenReturn(List.of(job));
        when(service.findPublishedByIds(argThat(ids -> ids != null && (ids.isEmpty() || ids.size() > 50 || ids.stream().anyMatch(id -> id <= 0)))))
                .thenThrow(new IllegalArgumentException("Invalid ids"));

        var mapper = JsonMapper.builder().addModule(new BusinessIdentityJsonConfig().businessIdentityModule()).build();
        var mvc = MockMvcBuilders.standaloneSetup(new JobDiscoveryController(service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setMessageConverters(new JacksonJsonHttpMessageConverter(mapper))
                .build();

        mvc.perform(get("/api/v2/public/jobs/batch?ids=9007199254740993"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].jobId").value("9007199254740993"))
                .andExpect(jsonPath("$[0].title").value("Backend Engineer"));

        mvc.perform(get("/api/v2/public/jobs/batch")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/v2/public/jobs/batch?ids=0")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/v2/public/jobs/batch?ids=-5")).andExpect(status().isBadRequest());
        String tooMany = LongStream.rangeClosed(1, 51).mapToObj(Long::toString).collect(Collectors.joining(","));
        mvc.perform(get("/api/v2/public/jobs/batch?ids=" + tooMany)).andExpect(status().isBadRequest());
    }
}
