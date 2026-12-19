package com.hopefulaspirationsindustries.tunerdaemon;

import java.text.SimpleDateFormat;
import java.util.*;

/** Pure grouping and formatting for the TV DVR page, kept free of Android types for unit tests. */
final class DvrRows {
    static final int HEADER = 0, ITEM = 1, SIGN_IN = 2, NOTE = 3;
    static final String[] SECTIONS = {"Recording now", "Scheduled", "Recorded", "Failed"};

    static final class Item {
        final long id, start, end;
        final String title, channel, status, url;
        final boolean owned;
        Item(long id, String title, String channel, String status, String url, long start, long end, boolean owned) {
            this.id = id; this.title = title; this.channel = channel; this.status = status;
            this.url = url == null ? "" : url; this.start = start; this.end = end; this.owned = owned;
        }
        boolean cancellable() { return owned && ("scheduled".equals(status) || "recording".equals(status)); }
        boolean playable() { return "completed".equals(status) && !url.isEmpty(); }
    }

    static final class Line {
        final int type;
        final String text;
        final Item item;
        private Line(int type, String text, Item item) { this.type = type; this.text = text; this.item = item; }
        static Line note(String text) { return new Line(NOTE, text, null); }
        boolean focusable() { return type == ITEM || type == SIGN_IN; }
    }

    /** Index into SECTIONS for a recording status. Anything unrecognised that is not finished counts as failed. */
    static int section(String status) {
        if ("recording".equals(status)) return 0;
        if ("scheduled".equals(status)) return 1;
        if ("completed".equals(status)) return 2;
        return 3;
    }

    static List<Line> group(List<Item> items, boolean signedIn) {
        List<Line> lines = new ArrayList<>();
        if (!signedIn) lines.add(new Line(SIGN_IN, "Sign in to schedule recordings", null));
        for (int s = 0; s < SECTIONS.length; s++) {
            List<Item> bucket = new ArrayList<>();
            for (Item i : items) if (section(i.status) == s) bucket.add(i);
            if (bucket.isEmpty()) continue;
            // Upcoming work reads soonest first; history reads newest first.
            final boolean ascending = s < 2;
            Collections.sort(bucket, (a, b) -> ascending ? Long.compare(a.start, b.start) : Long.compare(b.start, a.start));
            lines.add(new Line(HEADER, SECTIONS[s], null));
            for (Item i : bucket) lines.add(new Line(ITEM, i.title, i));
        }
        return lines;
    }

    /** First focusable line at or after from, scanning in step direction; -1 when none. */
    static int focusable(List<Line> lines, int from, int step) {
        for (int i = from; i >= 0 && i < lines.size(); i += step) if (lines.get(i).focusable()) return i;
        return -1;
    }

    /** Move the cursor by delta, skipping section headers and notes; stays put when nothing is reachable. */
    static int move(List<Line> lines, int cursor, int delta) {
        if (lines.isEmpty() || delta == 0) return cursor;
        int step = delta > 0 ? 1 : -1;
        int target = Math.max(0, Math.min(lines.size() - 1, cursor + delta));
        int hit = focusable(lines, target, step);
        if (hit < 0) hit = focusable(lines, target, -step);
        return hit < 0 ? cursor : hit;
    }

    static long parseTime(String value) {
        if (value == null || value.length() < 19) return 0;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            long t = f.parse(value.substring(0, 19)).getTime();
            int ms = value.length() > 20 && value.charAt(19) == '.' ? millis(value) : 0;
            return t + ms;
        } catch (Exception e) { return 0; }
    }

    private static int millis(String value) {
        int end = 20;
        while (end < value.length() && end < 23 && Character.isDigit(value.charAt(end))) end++;
        String digits = value.substring(20, end);
        while (digits.length() < 3) digits += "0";
        return Integer.parseInt(digits);
    }

    static String iso(long time) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(time));
    }

    /** Detail shown beside the title: channel and either a time or the recording state. */
    static String detail(Item i, java.text.DateFormat day) {
        String when = i.start > 0 ? day.format(new Date(i.start)) : "";
        String state;
        switch (section(i.status)) {
            case 0: state = "Recording now"; break;
            case 1: state = when; break;
            case 2: state = when; break;
            default: state = "Failed" + (when.isEmpty() ? "" : "  " + when);
        }
        StringBuilder out = new StringBuilder(i.channel);
        if (!state.isEmpty()) out.append(out.length() > 0 ? "  ·  " : "").append(state);
        return out.toString();
    }
}
