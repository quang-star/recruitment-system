package com.smartrecruitment.core.cv.infrastructure.messaging;

import com.smartrecruitment.core.cv.application.port.CvErasureRepository;
import com.smartrecruitment.core.shared.application.port.ObjectStorage;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.function.Supplier;

/** Erasure survives process restarts and temporary object-storage outages. */
@Component
public class CvErasureWorker {
    private final CvErasureRepository erasures;
    private final ObjectStorage storage;
    private final TransactionTemplate transactions;

    public CvErasureWorker(CvErasureRepository erasures, ObjectStorage storage) {
        this(erasures, storage, null);
    }

    @Autowired
    public CvErasureWorker(CvErasureRepository erasures, ObjectStorage storage,
                           PlatformTransactionManager transactionManager) {
        this.erasures = erasures;
        this.storage = storage;
        this.transactions = transactionManager == null ? null : new TransactionTemplate(transactionManager);
    }

    @Scheduled(fixedDelayString = "${core.cv-erasure.poll-delay-ms:5000}")
    public void erasePending() {
        var now = OffsetDateTime.now(ZoneOffset.UTC);
        List<CvErasureRepository.PendingErasure> entries = inTransaction(() -> erasures.claimPending(now, 10));
        if (entries == null || entries.isEmpty()) {
            return;
        }
        for (var entry : entries) {
            try {
                storage.delete(entry.objectKey());
                inTransaction(() -> {
                    erasures.markCompleted(entry.cvVersionId(), now);
                    return null;
                });
            } catch (RuntimeException exception) {
                int attempts = Math.min(1_000_000, entry.attempts() + 1);
                inTransaction(() -> {
                    erasures.scheduleRetry(entry.cvVersionId(), attempts,
                            now.plusSeconds(Math.min(300, 5L * attempts)));
                    return null;
                });
            }
        }
    }

    private <T> T inTransaction(Supplier<T> action) {
        if (transactions == null) {
            return action.get();
        }
        return transactions.execute(status -> action.get());
    }
}
