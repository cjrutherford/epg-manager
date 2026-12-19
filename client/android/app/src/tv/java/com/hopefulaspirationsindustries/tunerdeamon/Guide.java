package com.hopefulaspirationsindustries.tunerdeamon;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.text.SimpleDateFormat;
import java.util.*;

final class Guide {
    static final class Show {
        final String title, description;
        final long start, stop;
        Show(JSONObject item, SimpleDateFormat xml) throws Exception {
            title = item.getString("title");
            description = item.optString("description", "");
            start = xml.parse(item.getString("start")).getTime();
            stop = xml.parse(item.getString("stop")).getTime();
        }
    }

    final String id, name, number, group, url, logo;
    final List<Show> shows = new ArrayList<>();

    Guide(JSONObject channel, SimpleDateFormat xml) throws Exception {
        id = channel.getString("id");
        name = channel.getString("name");
        number = channel.optString("channel_number", "");
        group = channel.optString("group_title", "");
        url = channel.getString("stream_url");
        logo = channel.optString("logo", "");
        JSONArray items = channel.optJSONArray("programs");
        for (int i = 0; items != null && i < items.length(); i++) {
            try { shows.add(new Show(items.getJSONObject(i), xml)); }
            catch (Exception ignored) { /* Keep the channel when a listing is malformed. */ }
        }
        shows.sort(Comparator.comparingLong(s -> s.start));
    }

    String listing(boolean now) {
        Show show = listingAt(now, System.currentTimeMillis());
        return show == null ? "—" : show.title;
    }

    Show listingAt(boolean now, long time) {
        for (Show s : shows) {
            if (s.stop > time && (s.start <= time) == now) return s;
        }
        return null;
    }

    static List<Guide> load(String server) throws Exception {
        JSONArray items = new JSONObject(request(server + "/api/guide?hours=4")).getJSONArray("channels");
        SimpleDateFormat xml = new SimpleDateFormat("yyyyMMddHHmmss Z", Locale.US);
        List<Guide> channels = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.getJSONObject(i);
            if (!item.isNull("stream_url") && !item.isNull("id") && !item.isNull("name"))
                channels.add(new Guide(item, xml));
        }
        if (channels.isEmpty()) throw new IOException("No channels");
        return channels;
    }

    static String request(String url) throws Exception {
        HttpURLConnection conn = (HttpURLConnection)new URL(url).openConnection();
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(15000);
        try {
            try (Reader reader = new InputStreamReader(conn.getInputStream(), "UTF-8")) {
                char[] buffer = new char[8192];
                StringBuilder result = new StringBuilder();
                int count;
                while ((count = reader.read(buffer)) != -1) result.append(buffer, 0, count);
                return result.toString();
            }
        } finally { conn.disconnect(); }
    }
}
