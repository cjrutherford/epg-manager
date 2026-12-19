package com.hopefulaspirationsindustries.tunerdaemon;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.widget.*;
import androidx.media3.common.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import org.json.*;
import java.text.DateFormat;
import java.util.*;
import java.util.concurrent.*;

public class MainActivity extends Activity {
    private enum Page { LIVE, GUIDE, GROUPS, ACTIONS, RECORDINGS, SERVERS }
    private final List<String> servers = new ArrayList<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newFixedThreadPool(2);
    private final List<Guide> visible = new ArrayList<>();
    private final List<String> options = new ArrayList<>(), recordings = new ArrayList<>();
    private final List<Guide.Show> schedule = new ArrayList<>();
    private List<Guide> channels = Collections.emptyList();
    private SharedPreferences prefs;
    private Set<String> favorites;
    private String server, group = "", digits = "";
    private Guide playing, selected;
    private boolean recorded, foreground, failed;
    private int cursor;
    private Page page = Page.LIVE;
    private ExoPlayer player;
    private TvChrome chrome;
    private final Runnable hide = () -> chrome.hideMessage();
    private final Runnable tuneNumber = () -> {
        String number = digits;
        digits = "";
        for (Guide c : channels) {
            if (number.equals(c.number)) { group = ""; tune(c); return; }
        }
        message("Channel " + number + " unavailable", true);
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("tv", MODE_PRIVATE);
        server = prefs.getString("server", "");
        favorites = new HashSet<>(prefs.getStringSet("favorites", Collections.emptySet()));
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xff000000);
        PlayerView video = new PlayerView(this);
        video.setUseController(false);
        video.setKeepScreenOn(true);
        root.addView(video);
        chrome = new TvChrome(this, root, server);
        setContentView(root);
        player = LivePlayback.create(this);
        video.setPlayer(player);
        player.setAudioAttributes(AudioAttributes.DEFAULT, true);
        player.addListener(new Player.Listener() {
            @Override public void onPlayerError(PlaybackException error) {
                recover();
            }
            @Override public void onIsPlayingChanged(boolean active) {
                main.removeCallbacks(stable);
                if (active && !recorded) {
                    failed = false;
                    retryPending = false;
                    main.removeCallbacks(retry);
                    main.postDelayed(stable, LivePlayback.STABLE_MS);
                }
            }
            @Override public void onPlaybackStateChanged(int state) {
                main.removeCallbacks(stall);
                if (state == Player.STATE_BUFFERING && !recorded && foreground)
                    main.postDelayed(stall, LivePlayback.STALL_MS);
                if (state == Player.STATE_ENDED && !recorded) recover();
                if (state == Player.STATE_READY && page == Page.LIVE && playing != null && !recorded && digits.isEmpty())
                    message(playing.number + "    " + playing.name + "     •     " + playing.listing(true) + "     /     OK  Guide     ←  Server", true);
                if (state == Player.STATE_ENDED && recorded) tune(playing);
            }
        });
        if (server.isEmpty()) {
            settings();
            addServer();
            return;
        }
        message("Loading channels…     ←  Server settings", false);
        refresh.run();
    }

    private final Runnable refresh = new Runnable() {
        public void run() {
            String source = server;
            io.execute(() -> {
                try {
                    List<Guide> list = Guide.load(source);
                    main.post(() -> {
                        if (isDestroyed() || !source.equals(server)) return;
                        channels = list;
                        String id = playing == null ? prefs.getString("channel", "") : playing.id;
                        Guide match = list.get(0);
                        for (Guide c : list) if (c.id.equals(id)) match = c;
                        if (playing == null) {
                            boolean selecting = page == Page.SERVERS;
                            tune(match);
                            if (selecting) settings();
                        }
                        else if (match.id.equals(id)) playing = match;
                        if (page == Page.GUIDE) guide(selected);
                        else if (page == Page.LIVE) {
                            visible.clear();
                            selected = null;
                        }
                    });
                } catch (Exception e) {
                    main.post(() -> {
                        if (playing == null && source.equals(server))
                            message("Guide unavailable     OK  Retry     ←  Server settings", false);
                    });
                }
            });
            main.postDelayed(this, 15 * 60_000);
        }
    };

    private final Runnable ping = new Runnable() {
        public void run() {
            if (playing == null || recorded || !foreground) return;
            String url = server + "/api/stream/keepalive/" + Uri.encode(playing.id);
            io.execute(() -> { try { Guide.request(url); } catch (Exception ignored) {} });
            main.postDelayed(this, 10000);
        }
    };

    private void tune(Guide channel) {
        if (channel == null) return;
        playing = channel;
        prefs.edit().putString("channel", channel.id).apply();
        play(channel.url, false);
    }

    private boolean retryPending;
    private int attempts;
    private final Runnable stable = () -> attempts = 0;
    private final Runnable stall = this::recover;
    private final Runnable retry = () -> {
        retryPending = false;
        if (!foreground || recorded || playing == null || player.isPlaying()) return;
        MediaItem item = player.getCurrentMediaItem();
        if (item == null) return;
        player.setMediaItem(item);
        player.prepare();
        player.play();
        armBufferTimeout();
    };

    private void armBufferTimeout() {
        main.removeCallbacks(stall);
        if (!recorded && foreground && player.getPlaybackState() == Player.STATE_BUFFERING)
            main.postDelayed(stall, LivePlayback.STALL_MS);
    }

    private void cancelRecovery() {
        main.removeCallbacks(stall);
        main.removeCallbacks(stable);
        retryPending = false;
        main.removeCallbacks(retry);
    }

    private void recover() {
        if (!foreground || playing == null || failed || retryPending) return;
        main.removeCallbacks(stall);
        if (recorded || ++attempts > LivePlayback.MAX_RETRIES) {
            failed = true;
            player.stop();
            message("Stream unavailable     OK  Choose channel     →  Retry", false);
            return;
        }
        if (page == Page.LIVE) message("Reconnecting  " + playing.name + "     •     " + attempts, false);
        retryPending = true;
        main.postDelayed(retry, LivePlayback.delay(attempts));
    }

    private void play(String url, boolean recording) {
        cancelRecovery();
        attempts = 0;
        live();
        recorded = recording;
        failed = false;
        message(recording ? "Opening recording…" : "Tuning  " + playing.name, true);
        MediaItem.Builder item = new MediaItem.Builder().setUri(url.startsWith("/") ? server + url : url);
        if (!recording) LivePlayback.configure(item);
        player.setMediaItem(item.build());
        player.prepare();
        player.setPlayWhenReady(foreground);
        armBufferTimeout();
        main.removeCallbacks(ping);
        ping.run();
    }

    private void message(String text, boolean temporary) {
        main.removeCallbacks(hide);
        chrome.message(text);
        if (temporary) main.postDelayed(hide, 3600);
    }
    private void live() {
        page = Page.LIVE;
        chrome.live();
    }
    private void guide(Guide target) {
        visible.clear();
        cursor = 0;
        for (Guide c : channels) {
            if (!group.isEmpty() && !(group.equals("Favorites") ? favorites.contains(c.id) : group.equals(c.group))) continue;
            if (target != null && target.id.equals(c.id)) cursor = visible.size();
            visible.add(c);
        }
        page = Page.GUIDE;
        draw();
    }
    private void groups() {
        options.clear();
        Collections.addAll(options, "Server     " + server, "Admin on phone", "All channels", "Favorites", "Recordings");
        Set<String> names = new TreeSet<>();
        for (Guide c : channels) if (!c.group.isEmpty()) names.add(c.group);
        options.addAll(names);
        cursor = 0;
        page = Page.GROUPS;
        draw();
    }
    private void actions() {
        options.clear();
        options.add("Watch live");
        options.add(favorites.contains(selected.id) ? "Remove from favorites" : "Add to favorites");
        schedule.clear();
        DateFormat time = DateFormat.getTimeInstance(DateFormat.SHORT);
        for (Guide.Show s : selected.shows) if (s.stop > System.currentTimeMillis()) {
            schedule.add(s);
            options.add(time.format(new Date(s.start)) + "     " + s.title);
        }
        cursor = 0;
        page = Page.ACTIONS;
        draw();
    }
    private void draw() {
        boolean grid = page == Page.GUIDE;
        int count = grid ? visible.size() : options.size();
        cursor = Math.max(0, Math.min(count - 1, cursor));
        if (grid) selected = count > 0 ? visible.get(cursor) : null;
        String title = grid ? (group.isEmpty() ? "All channels" : group)
            : page == Page.SERVERS ? "Select server" : page == Page.GROUPS ? "Menu" : page == Page.ACTIONS ? selected.name : "Recordings";
        chrome.begin(title, cursor, count, grid);
        int first = Math.max(0, Math.min(cursor - 2, count - 6));
        for (int i = first; i < Math.min(count, first + 6); i++) {
            if (grid) {
                Guide c = visible.get(i);
                chrome.channel(i - first, c, favorites.contains(c.id),
                    !recorded && playing != null && c.id.equals(playing.id), i == cursor);
            } else {
                chrome.option(i - first, options.get(i), i == cursor);
            }
        }
    }

    private void openRecordings() {
        page = Page.RECORDINGS;
        cursor = 0;
        options.clear();
        recordings.clear();
        options.add("Loading…");
        draw();
        String source = server;
        io.execute(() -> {
            List<String> titles = new ArrayList<>(), urls = new ArrayList<>();
            try {
                JSONArray list = new JSONArray(Guide.request(source + "/api/recordings/system"));
                for (int i = 0; i < list.length(); i++) {
                    JSONObject r = list.getJSONObject(i);
                    if (r.isNull("url") || r.optString("url").isEmpty()) continue;
                    urls.add(r.getString("url"));
                    titles.add(r.optString("program_title", "Recording"));
                }
            } catch (Exception e) { titles.add("Recordings unavailable"); }
            main.post(() -> {
                if (isDestroyed() || page != Page.RECORDINGS || !source.equals(server)) return;
                recordings.clear();
                recordings.addAll(urls);
                options.clear();
                options.addAll(titles);
                draw();
            });
        });
    }

    private void details(Guide.Show show) {
        DateFormat time = DateFormat.getTimeInstance(DateFormat.SHORT);
        String range = time.format(new Date(show.start)) + " – " + time.format(new Date(show.stop));
        chrome.dialog(new AlertDialog.Builder(this).setPositiveButton("Close", null),
            show.title, range, show.description, null);
    }

    private void settings() {
        Set<String> saved = new LinkedHashSet<>();
        if (!server.isEmpty()) saved.add(server);
        saved.addAll(new TreeSet<>(prefs.getStringSet("servers", Collections.emptySet())));
        servers.clear();
        servers.addAll(saved);
        options.clear();
        if (!server.isEmpty()) options.add("✓   " + server + "     ·     Current");
        options.add("+   Add HTTPS server");
        if (!server.isEmpty()) options.add("Admin on phone");
        options.addAll(servers.subList(server.isEmpty() ? 0 : 1, servers.size()));
        page = Page.SERVERS;
        cursor = 0;
        draw();
    }

    private void addServer() {
        EditText field = new EditText(this);
        field.setHint("host.example.com");
        field.setHintTextColor(0xffb5ac9d);
        field.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        field.setSingleLine();
        chrome.dialog(new AlertDialog.Builder(this).setNegativeButton("Cancel", null)
            .setPositiveButton("Connect", (dialog, which) -> {
                String url = field.getText().toString().trim().replaceAll("/+$", "");
                if (!url.contains("://")) url = "https://" + url;
                try {
                    java.net.URI uri = java.net.URI.create(url);
                    if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                        || uri.getQuery() != null || uri.getFragment() != null) throw new IllegalArgumentException();
                    connect(url);
                } catch (IllegalArgumentException e) {
                    Toast.makeText(this, "Enter an HTTPS server address", Toast.LENGTH_LONG).show();
                }
            }), "Add server", "TUNER DAEMON", "", field);
    }

    private void connect(String url) {
        if (url.equals(server) && !channels.isEmpty()) { guide(playing); return; }
        AlertDialog check = new AlertDialog.Builder(this).setMessage("Checking " + url)
            .setNegativeButton("Cancel", null).show();
        io.execute(() -> {
            boolean healthy = false;
            try {
                JSONObject health = new JSONObject(Guide.request(url + "/api/health"));
                healthy = "healthy".equals(health.optString("status")) && health.has("channels");
            } catch (Exception ignored) {}
            boolean valid = healthy;
            main.post(() -> {
                if (isDestroyed() || isFinishing() || !check.isShowing()) return;
                check.dismiss();
                if (!valid) {
                    Toast.makeText(this, "Server unavailable. Your current server is unchanged.", Toast.LENGTH_LONG).show();
                    return;
                }
                Set<String> saved = new HashSet<>(servers);
                saved.add(url);
                SharedPreferences.Editor edit = prefs.edit().putString("server", url).putStringSet("servers", saved);
                if (!url.equals(server)) edit.remove("channel");
                edit.apply();
                recreate();
            });
        });
    }

    private void choose() {
        switch (page) {
            case LIVE: guide(playing); break;
            case GUIDE: tune(selected); break;
            case GROUPS:
                if (cursor == 0) settings();
                else if (cursor == 1) chrome.admin(server);
                else if (cursor == 4) openRecordings();
                else { group = cursor == 2 ? "" : options.get(cursor); guide(playing); }
                break;
            case SERVERS:
                if (server.isEmpty()) {
                    if (cursor == 0) addServer();
                    else connect(servers.get(cursor - 1));
                } else if (cursor == 1) addServer();
                else if (cursor == 2) chrome.admin(server);
                else connect(servers.get(cursor == 0 ? 0 : cursor - 2));
                break;
            case ACTIONS:
                if (cursor == 0) tune(selected);
                else if (cursor == 1) {
                    if (!favorites.add(selected.id)) favorites.remove(selected.id);
                    prefs.edit().putStringSet("favorites", new HashSet<>(favorites)).apply();
                    guide(selected);
                } else details(schedule.get(cursor - 2));
                break;
            case RECORDINGS:
                if (cursor < recordings.size()) play(recordings.get(cursor), true);
                break;
        }
    }

    @Override public void onBackPressed() {
        if (!digits.isEmpty()) {
            main.removeCallbacks(tuneNumber);
            digits = "";
            hide.run();
        } else if (page == Page.SERVERS && server.isEmpty()) super.onBackPressed();
        else if (page == Page.SERVERS && channels.isEmpty()) live();
        else if (page == Page.RECORDINGS || page == Page.SERVERS) groups();
        else if (page == Page.GROUPS || page == Page.ACTIONS) guide(selected);
        else if (page == Page.GUIDE) live();
        else if (recorded) tune(playing);
        else super.onBackPressed();
    }

    @Override public boolean onKeyDown(int key, KeyEvent event) {
        if (key == KeyEvent.KEYCODE_BACK) return super.onKeyDown(key, event);
        boolean ok = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER || key == KeyEvent.KEYCODE_NUMPAD_ENTER;
        if (ok && event.getRepeatCount() > 0) return true;
        if (key == KeyEvent.KEYCODE_MENU || key == KeyEvent.KEYCODE_SETTINGS) {
            settings();
            return true;
        }
        if (channels.isEmpty() && page != Page.SERVERS) {
            if (key == KeyEvent.KEYCODE_DPAD_LEFT) settings();
            else if (ok) recreate();
            else return super.onKeyDown(key, event);
            return true;
        }
        if (!channels.isEmpty() && key >= KeyEvent.KEYCODE_0 && key <= KeyEvent.KEYCODE_9) {
            live();
            if (digits.length() >= 6) digits = "";
            digits += key - KeyEvent.KEYCODE_0;
            message(digits, false);
            main.removeCallbacks(tuneNumber);
            main.postDelayed(tuneNumber, 1800);
            return true;
        }
        if (!digits.isEmpty()) {
            main.removeCallbacks(tuneNumber);
            if (ok) { tuneNumber.run(); return true; }
            digits = "";
            hide.run();
        }
        if (ok) choose();
        else if (key == KeyEvent.KEYCODE_GUIDE && !channels.isEmpty()) guide(playing);
        else if (key == KeyEvent.KEYCODE_DPAD_LEFT) {
            if (page == Page.GUIDE || page == Page.LIVE) groups();
            else onBackPressed();
        } else if (key == KeyEvent.KEYCODE_DPAD_RIGHT) {
            if (page == Page.GUIDE && selected != null) actions();
            else if (page == Page.LIVE && failed) tune(playing);
            else if (page == Page.LIVE) guide(playing);
        } else {
            int delta;
            switch (key) {
                case KeyEvent.KEYCODE_DPAD_UP: delta = -1; break;
                case KeyEvent.KEYCODE_DPAD_DOWN: delta = 1; break;
                case KeyEvent.KEYCODE_CHANNEL_UP: case KeyEvent.KEYCODE_PAGE_UP: delta = -6; break;
                case KeyEvent.KEYCODE_CHANNEL_DOWN: case KeyEvent.KEYCODE_PAGE_DOWN: delta = 6; break;
                default: return super.onKeyDown(key, event);
            }
            if (page == Page.LIVE) {
                guide(playing);
                if (!visible.isEmpty()) tune(visible.get(Math.floorMod(cursor + Integer.signum(delta), visible.size())));
            } else { cursor += delta; draw(); }
        }
        return true;
    }

    @Override protected void onStart() {
        super.onStart();
        foreground = true;
        if (!recorded && playing != null) {
            if (player.getPlaybackState() == Player.STATE_IDLE || player.getPlaybackState() == Player.STATE_ENDED) {
                failed = false;
                attempts = 0;
                retry.run();
            } else player.seekToDefaultPosition();
            armBufferTimeout();
        }
        player.play();
        ping.run();
    }
    @Override protected void onStop() {
        foreground = false;
        cancelRecovery();
        main.removeCallbacks(ping);
        player.pause();
        super.onStop();
    }
    @Override protected void onDestroy() {
        retryPending = false;
        main.removeCallbacksAndMessages(null);
        io.shutdownNow();
        chrome.release();
        player.release();
        super.onDestroy();
    }
}
