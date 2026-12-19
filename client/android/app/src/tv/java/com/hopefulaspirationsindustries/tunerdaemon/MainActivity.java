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
    private enum Page { LIVE, GUIDE, GROUPS, ACTIONS, DVR, PAIRING, SERVERS }
    private final List<String> servers = new ArrayList<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newFixedThreadPool(2);
    private final List<Guide> visible = new ArrayList<>();
    private final List<String> options = new ArrayList<>();
    private List<DvrRows.Line> dvrLines = new ArrayList<>();
    private int pairRun;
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
        syncSession();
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
                    message(playing.number + "    " + playing.name + "     •     " + playing.listing(true) + "     /     OK  Guide     ←  Server     DVR  Recordings", true);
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
        Collections.addAll(options, "Server     " + server, "DVR",
            signedIn() ? "Signed in  (OK to sign out)" : "Sign in to schedule recordings",
            "Admin on phone", "All channels", "Favorites");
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
            : page == Page.SERVERS ? "Select server" : page == Page.GROUPS ? "Menu" : page == Page.ACTIONS ? selected.name : "DVR";
        chrome.begin(title, cursor, count, grid, page == Page.DVR);
        int first = Math.max(0, Math.min(cursor - 2, count - 6));
        for (int i = first; i < Math.min(count, first + 6); i++) {
            if (grid) {
                Guide c = visible.get(i);
                chrome.channel(i - first, c, favorites.contains(c.id),
                    !recorded && playing != null && c.id.equals(playing.id), i == cursor);
            } else if (page == Page.DVR && dvrLines.get(i).type == DvrRows.HEADER) {
                chrome.header(i - first, options.get(i));
            } else {
                chrome.option(i - first, options.get(i), i == cursor);
            }
        }
    }

    private boolean signedIn() { return !Guide.sessionToken.isEmpty(); }

    private void syncSession() {
        Guide.sessionServer = server;
        Guide.sessionToken = prefs.getString("viewer:" + server, "");
    }

    private void setToken(String token) {
        SharedPreferences.Editor edit = prefs.edit();
        if (token.isEmpty()) edit.remove("viewer:" + server); else edit.putString("viewer:" + server, token);
        edit.apply();
        syncSession();
    }

    /** The server refused our session. Forget it so the UI shows signed out. */
    private void sessionRejected(int code) {
        if (code == 401 && signedIn()) {
            setToken("");
            Toast.makeText(this, "Signed out. Sign in again to continue.", Toast.LENGTH_LONG).show();
        }
    }

    private void showDvr() {
        options.clear();
        DateFormat day = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT);
        for (DvrRows.Line l : dvrLines)
            options.add(l.item != null ? l.item.title + "     " + DvrRows.detail(l.item, day) : l.text);
        int first = DvrRows.focusable(dvrLines, 0, 1);
        cursor = first < 0 ? 0 : first;
        draw();
    }

    private void openRecordings() {
        page = Page.DVR;
        dvrLines = new ArrayList<>();
        dvrLines.add(DvrRows.Line.note("Loading…"));
        showDvr();
        String source = server;
        io.execute(() -> {
            List<DvrRows.Line> lines;
            int rejected = 0;
            try {
                JSONArray list = new JSONArray(Guide.request(source + "/api/recordings/system"));
                List<DvrRows.Item> items = new ArrayList<>();
                for (int i = 0; i < list.length(); i++) {
                    JSONObject r = list.getJSONObject(i);
                    items.add(new DvrRows.Item(r.optLong("id"), r.optString("program_title", "Recording"),
                        r.isNull("channel_name") ? "" : r.optString("channel_name", ""),
                        r.optString("status", "scheduled"), r.isNull("url") ? "" : r.optString("url", ""),
                        DvrRows.parseTime(r.optString("start_time", "")), DvrRows.parseTime(r.optString("end_time", "")),
                        r.optBoolean("owned", false)));
                }
                lines = DvrRows.group(items, !Guide.sessionToken.isEmpty());
            } catch (Exception e) {
                lines = new ArrayList<>();
                if (e instanceof Guide.HttpError) rejected = ((Guide.HttpError)e).code;
                lines.add(DvrRows.Line.note(rejected == 401 ? "Sign in required" : "Recordings unavailable"));
                if (rejected == 401) lines.addAll(DvrRows.group(new ArrayList<>(), false));
            }
            List<DvrRows.Line> result = lines;
            int code = rejected;
            main.post(() -> {
                if (isDestroyed() || page != Page.DVR || !source.equals(server)) return;
                sessionRejected(code);
                dvrLines = result;
                showDvr();
            });
        });
    }

    private void chooseDvr() {
        if (cursor >= dvrLines.size()) return;
        DvrRows.Line line = dvrLines.get(cursor);
        if (line.type == DvrRows.SIGN_IN) { signIn(); return; }
        DvrRows.Item item = line.item;
        if (item == null) return;
        if (item.playable()) play(item.url, true);
        else if (item.cancellable()) {
            boolean active = "recording".equals(item.status);
            chrome.dialog(new AlertDialog.Builder(this).setNegativeButton("Keep it", null)
                .setPositiveButton(active ? "Stop recording" : "Cancel recording", (d, w) -> cancelRecording(item)),
                item.title, active ? "RECORDING NOW" : "SCHEDULED",
                active ? "Stop this recording? What was captured so far is kept." : "Remove this scheduled recording?", null);
        } else Toast.makeText(this, item.owned ? "Nothing to do for this recording" : "Not your recording", Toast.LENGTH_SHORT).show();
    }

    private void cancelRecording(DvrRows.Item item) {
        String source = server;
        io.execute(() -> {
            String error = "";
            int code = 0;
            try { Guide.request(source + "/api/viewer/recordings/" + item.id, "DELETE", null); }
            catch (Exception e) {
                code = e instanceof Guide.HttpError ? ((Guide.HttpError)e).code : 0;
                error = code == 404 ? "That recording is no longer available"
                    : e instanceof Guide.HttpError ? e.getMessage() : "Server unavailable";
            }
            String text = error.isEmpty() ? "Recording cancelled" : error;
            int status = code;
            main.post(() -> {
                if (isDestroyed() || !source.equals(server)) return;
                sessionRejected(status);
                Toast.makeText(this, text, Toast.LENGTH_LONG).show();
                if (page == Page.DVR) openRecordings();
            });
        });
    }

    private void signIn() {
        int run = ++pairRun;
        message("Starting sign in…", true);
        String source = server;
        io.execute(() -> {
            try {
                JSONObject start = new JSONObject(Guide.request(source + "/api/viewer/pair/start", "POST", "{}"));
                String device = start.getString("device_code"), code = start.getString("user_code");
                String url = start.optString("verify_url", source + "/watch/link");
                int every = Math.max(2, start.optInt("interval", 5)) * 1000;
                long until = System.currentTimeMillis() + start.optInt("expires_in", 600) * 1000L;
                main.post(() -> {
                    if (isDestroyed() || run != pairRun || !source.equals(server)) return;
                    page = Page.PAIRING;
                    chrome.pairing(url, code);
                    main.postDelayed(() -> pollPairing(run, source, device, every, until), every);
                });
            } catch (Exception e) {
                main.post(() -> {
                    if (run != pairRun || isDestroyed()) return;
                    message(e instanceof Guide.HttpError && ((Guide.HttpError)e).code == 429
                        ? "Too many sign-ins in progress. Try again shortly." : "Sign in unavailable", true);
                });
            }
        });
    }

    private void pollPairing(int run, String source, String device, int every, long until) {
        if (run != pairRun || isDestroyed() || page != Page.PAIRING) return;
        io.execute(() -> {
            String status = "pending", token = "";
            try {
                JSONObject r = new JSONObject(Guide.request(source + "/api/viewer/pair/poll", "POST",
                    new JSONObject().put("device_code", device).toString()));
                status = r.optString("status", "pending");
                token = r.optString("session_token", "");
            } catch (Exception ignored) { /* Transient. Keep polling until the code expires. */ }
            String state = status, value = token;
            main.post(() -> {
                if (run != pairRun || isDestroyed() || page != Page.PAIRING || !source.equals(server)) return;
                if ("approved".equals(state) && !value.isEmpty()) {
                    setToken(value);
                    finishPairing("Signed in");
                } else if ("expired".equals(state) || System.currentTimeMillis() > until) {
                    finishPairing("Sign in code expired");
                } else main.postDelayed(() -> pollPairing(run, source, device, every, until), every);
            });
        });
    }

    private void finishPairing(String text) {
        pairRun++;
        chrome.hidePairing();
        groups();
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    private void signOut() {
        String source = server;
        io.execute(() -> { try { Guide.request(source + "/api/viewer/logout", "POST", "{}"); } catch (Exception ignored) {} });
        // Drop the token locally right away. The revoke above is best effort.
        setToken("");
        Toast.makeText(this, "Signed out", Toast.LENGTH_SHORT).show();
        groups();
    }

    private void record(Guide channel, Guide.Show show) {
        String source = server;
        String body;
        try {
            body = new JSONObject().put("channel_id", channel.id).put("program_title", show.title)
                .put("start_time", DvrRows.iso(show.start)).put("end_time", DvrRows.iso(show.stop)).toString();
        } catch (JSONException e) { return; }
        io.execute(() -> {
            String error = "";
            int code = 0;
            try { Guide.request(source + "/api/dvr", "POST", body); }
            catch (Exception e) {
                code = e instanceof Guide.HttpError ? ((Guide.HttpError)e).code : 0;
                error = e instanceof Guide.HttpError ? e.getMessage() : "Server unavailable";
            }
            String text = error.isEmpty() ? "Scheduled  " + show.title : error;
            int status = code;
            main.post(() -> {
                if (isDestroyed()) return;
                sessionRejected(status);
                Toast.makeText(this, text, Toast.LENGTH_LONG).show();
            });
        });
    }

    private void details(Guide.Show show) {
        DateFormat time = DateFormat.getTimeInstance(DateFormat.SHORT);
        String range = time.format(new Date(show.start)) + " – " + time.format(new Date(show.stop));
        Guide channel = selected;
        boolean in = signedIn();
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setNegativeButton("Close", null)
            .setPositiveButton(in ? "Record" : "Sign in", (d, w) -> { if (in) record(channel, show); else signIn(); });
        chrome.dialog(builder, show.title, range, show.description, null);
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
                else if (cursor == 1) openRecordings();
                else if (cursor == 2) { if (signedIn()) signOut(); else signIn(); }
                else if (cursor == 3) chrome.admin(server);
                else { group = cursor == 4 ? "" : options.get(cursor); guide(playing); }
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
            case DVR: chooseDvr(); break;
            case PAIRING: break;
        }
    }

    @Override public void onBackPressed() {
        if (!digits.isEmpty()) {
            main.removeCallbacks(tuneNumber);
            digits = "";
            hide.run();
        } else if (page == Page.PAIRING) finishPairing("Sign in canceled");
        else if (page == Page.SERVERS && server.isEmpty()) super.onBackPressed();
        else if (page == Page.SERVERS && channels.isEmpty()) live();
        else if (page == Page.DVR || page == Page.SERVERS) groups();
        else if (page == Page.GROUPS || page == Page.ACTIONS) guide(selected);
        else if (page == Page.GUIDE) live();
        else if (recorded) tune(playing);
        else super.onBackPressed();
    }

    @Override public boolean onKeyDown(int key, KeyEvent event) {
        if (key == KeyEvent.KEYCODE_BACK) return super.onKeyDown(key, event);
        if (page == Page.PAIRING) return true;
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
        else if (key == KeyEvent.KEYCODE_DVR || key == KeyEvent.KEYCODE_MEDIA_RECORD) openRecordings();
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
            } else if (page == Page.DVR) { cursor = DvrRows.move(dvrLines, cursor, delta); draw(); }
            else { cursor += delta; draw(); }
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
