package com.smartrecruitment.gateway.filter;

import org.junit.jupiter.api.Test;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import reactor.core.publisher.Mono;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

class CorrelationIdFilterTests {
    @Test
    void keepsAValidCorrelationId() {
        String id = UUID.randomUUID().toString();
        assertThat(CorrelationIdFilter.normalize(id)).isEqualTo(id);
    }

    @Test
    void replacesAnInvalidCorrelationId() {
        assertThat(UUID.fromString(CorrelationIdFilter.normalize("not-a-uuid"))).isNotNull();
    }

    @Test
    void overwritesDownstreamCorrelationIdWithoutDuplicatingHeaderOnCommit() {
        CorrelationIdFilter filter = new CorrelationIdFilter();
        String expectedId = UUID.randomUUID().toString();
        MockServerWebExchange exchange = MockServerWebExchange.from(
                MockServerHttpRequest.get("/api/v2/public/jobs")
                        .header(CorrelationIdFilter.HEADER_NAME, expectedId)
                        .build()
        );
        GatewayFilterChain downstreamAddsSameHeader = mutated -> {
            String forwarded = mutated.getRequest().getHeaders().getFirst(CorrelationIdFilter.HEADER_NAME);
            mutated.getResponse().getHeaders().add(CorrelationIdFilter.HEADER_NAME, forwarded);
            return mutated.getResponse().setComplete();
        };

        filter.filter(exchange, downstreamAddsSameHeader).block();

        assertThat(exchange.getResponse().getHeaders().get(CorrelationIdFilter.HEADER_NAME))
                .containsExactly(expectedId);
    }

    @Test
    void setsSingleCorrelationIdHeaderWhenDownstreamOmitsIt() {
        CorrelationIdFilter filter = new CorrelationIdFilter();
        MockServerWebExchange exchange = MockServerWebExchange.from(
                MockServerHttpRequest.get("/api/v2/public/job-categories")
                        .header(CorrelationIdFilter.HEADER_NAME, "not-a-uuid")
                        .build()
        );
        GatewayFilterChain downstreamSilent = mutated -> mutated.getResponse().setComplete();

        filter.filter(exchange, downstreamSilent).block();

        var values = exchange.getResponse().getHeaders().get(CorrelationIdFilter.HEADER_NAME);
        assertThat(values).hasSize(1);
        assertThat(UUID.fromString(values.getFirst())).isNotNull();
    }
}
