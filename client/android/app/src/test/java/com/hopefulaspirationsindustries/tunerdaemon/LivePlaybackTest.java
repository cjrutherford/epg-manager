package com.hopefulaspirationsindustries.tunerdaemon;

import org.junit.Test;
import static org.junit.Assert.*;

public class LivePlaybackTest {
    @Test public void recoveryBacksOffAndCoversAMinuteOffline() {
        long total = 0;
        for (int attempt = 1; attempt <= LivePlayback.MAX_RETRIES; attempt++) {
            long delay = LivePlayback.delay(attempt);
            assertEquals(Math.min(15000L, 1000L << (attempt - 1)), delay);
            total += delay;
        }
        assertTrue(total >= 60000);
        assertTrue(LivePlayback.STALL_MS > 30000);
    }
}
