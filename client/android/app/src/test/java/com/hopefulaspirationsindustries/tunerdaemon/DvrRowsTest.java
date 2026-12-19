package com.hopefulaspirationsindustries.tunerdaemon;

import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

public class DvrRowsTest {
    private static DvrRows.Item item(long id, String status, long start, boolean owned) {
        return new DvrRows.Item(id, "Show " + id, "News", status, "completed".equals(status) ? "/f/" + id : null, start, start + 1000, owned);
    }

    @Test public void groupsInSectionOrderWithSortedRows() {
        List<DvrRows.Item> items = Arrays.asList(
            item(1, "failed", 10, false), item(2, "completed", 20, false), item(3, "scheduled", 300, true),
            item(4, "recording", 50, true), item(5, "scheduled", 100, true), item(6, "completed", 40, false));
        List<DvrRows.Line> lines = DvrRows.group(items, true);
        List<String> out = new ArrayList<>();
        for (DvrRows.Line l : lines) out.add(l.type == DvrRows.HEADER ? "#" + l.text : String.valueOf(l.item.id));
        assertEquals(Arrays.asList("#Recording now", "4", "#Scheduled", "5", "3", "#Recorded", "6", "2", "#Failed", "1"), out);
    }

    @Test public void signedOutAddsHintAndEmptySectionsAreOmitted() {
        List<DvrRows.Line> lines = DvrRows.group(Collections.singletonList(item(1, "completed", 5, false)), false);
        assertEquals(DvrRows.SIGN_IN, lines.get(0).type);
        assertEquals("Sign in to schedule recordings", lines.get(0).text);
        assertEquals(3, lines.size());
        assertEquals(1, DvrRows.group(Collections.emptyList(), false).size());
        assertTrue(DvrRows.group(Collections.emptyList(), true).isEmpty());
    }

    @Test public void cursorSkipsHeaders() {
        List<DvrRows.Line> lines = DvrRows.group(Arrays.asList(item(1, "recording", 1, true), item(2, "completed", 2, false)), true);
        // 0 header, 1 item, 2 header, 3 item
        assertEquals(1, DvrRows.focusable(lines, 0, 1));
        assertEquals(3, DvrRows.move(lines, 1, 1));
        assertEquals(1, DvrRows.move(lines, 3, -1));
        assertEquals(3, DvrRows.move(lines, 3, 1));
        assertEquals(1, DvrRows.move(lines, 1, -1));
        assertEquals(5, DvrRows.move(Collections.singletonList(DvrRows.Line.note("x")), 5, 1));
    }

    @Test public void onlyOwnedScheduledOrActiveCanBeCancelled() {
        assertTrue(item(1, "scheduled", 1, true).cancellable());
        assertTrue(item(1, "recording", 1, true).cancellable());
        assertFalse(item(1, "scheduled", 1, false).cancellable());
        assertFalse(item(1, "completed", 1, true).cancellable());
        assertTrue(item(1, "completed", 1, false).playable());
        assertFalse(item(1, "failed", 1, false).playable());
    }

    @Test public void timesRoundTrip() {
        long t = 1_700_000_000_123L;
        assertEquals("2023-11-14T22:13:20.123Z", DvrRows.iso(t));
        assertEquals(t, DvrRows.parseTime(DvrRows.iso(t)));
        assertEquals(1_700_000_000_000L, DvrRows.parseTime("2023-11-14T22:13:20Z"));
        assertEquals(0, DvrRows.parseTime("garbage"));
    }
}
