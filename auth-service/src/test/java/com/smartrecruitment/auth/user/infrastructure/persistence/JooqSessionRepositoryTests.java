package com.smartrecruitment.auth.user.infrastructure.persistence;

import com.smartrecruitment.auth.infrastructure.jooq.generated.tables.records.AuthSessionsRecord;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.jooq.tools.jdbc.MockConnection;
import org.jooq.tools.jdbc.MockDataProvider;
import org.jooq.tools.jdbc.MockExecuteContext;
import org.jooq.tools.jdbc.MockResult;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;

import static com.smartrecruitment.auth.infrastructure.jooq.generated.tables.AuthSessions.AUTH_SESSIONS;
import static org.assertj.core.api.Assertions.assertThat;

class JooqSessionRepositoryTests {
    @Test
    void truncatesUserAgentOver512CharsOnInsert() {
        AtomicReference<Object[]> capturedBindings = new AtomicReference<>();
        Instant now = Instant.parse("2026-08-03T08:00:00Z");

        MockDataProvider provider = (MockExecuteContext ctx) -> {
            capturedBindings.set(ctx.bindings());
            DSLContext resultCtx = DSL.using(SQLDialect.POSTGRES);
            AuthSessionsRecord record = resultCtx.newRecord(AUTH_SESSIONS);
            record.setId(10L);
            record.setUserId(42L);
            record.setIdleExpiresAt(OffsetDateTime.ofInstant(now.plusSeconds(3600), ZoneOffset.UTC));
            record.setAbsoluteExpiresAt(OffsetDateTime.ofInstant(now.plusSeconds(7200), ZoneOffset.UTC));
            var result = resultCtx.newResult(AUTH_SESSIONS);
            result.add(record);
            return new MockResult[] { new MockResult(1, result) };
        };

        DSLContext dsl = DSL.using(new MockConnection(provider), SQLDialect.POSTGRES);
        JooqSessionRepository repository = new JooqSessionRepository(dsl);

        String longUserAgent = "Mozilla/5.0 " + "x".repeat(600);
        repository.insert(42L, "WEB", "Chrome", longUserAgent, "127.0.0.1",
                now, now.plusSeconds(3600), now.plusSeconds(7200));

        Object[] bindings = capturedBindings.get();
        assertThat(bindings).isNotNull();
        assertThat(bindings[3]).isInstanceOf(String.class);
        assertThat((String) bindings[3]).hasSize(512);
    }
}
