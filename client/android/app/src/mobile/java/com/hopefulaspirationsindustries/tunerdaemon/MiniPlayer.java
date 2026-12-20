package com.hopefulaspirationsindustries.tunerdaemon;

import android.app.PictureInPictureParams;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.*;
import android.util.Rational;
import android.view.*;
import android.widget.FrameLayout;
import androidx.media3.common.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The activity owns one decoder for inline, fullscreen and floating playback. */
@CapacitorPlugin(name = "MiniPlayer")
public class MiniPlayer extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Rect inline = new Rect();
    private PlayerView video;
    private ExoPlayer player;
    private MediaSession session;
    private boolean pinned, full, hidden, stopped, paused, live;
    private boolean retryPending;
    private int attempts;
    private final Runnable stable = () -> attempts = 0;

    private MainActivity screen() { return (MainActivity)getActivity(); }

    @Override public void load() {
        screen().playback = this;
    }

    boolean exitFullscreen() {
        if (!full) return false;
        expand(false);
        return true;
    }

    private void create(String origin, String token) {
        video = new PlayerView(screen());
        video.setUseController(false);
        video.setBackgroundColor(0xff000000);
        video.setContentDescription("Toggle full screen video");
        video.setOnClickListener(v -> expand(!full));
        FrameLayout root = screen().findViewById(android.R.id.content);
        root.addView(video, new FrameLayout.LayoutParams(1, 1));
        player = LivePlayback.create(screen(), origin, token);
        player.setAudioAttributes(AudioAttributes.DEFAULT, true);
        player.setHandleAudioBecomingNoisy(true);
        video.setPlayer(player);
        session = new MediaSession(screen(), "Tuner Daemon");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { pause(false); }
            @Override public void onPause() { pause(true); }
        }, main);
        player.addListener(new Player.Listener() {
            @Override public void onIsPlayingChanged(boolean playing) {
                if (player == null) return;
                video.setKeepScreenOn(playing);
                updateSession();
                main.removeCallbacks(stable);
                if (playing) {
                    retryPending = false;
                    main.removeCallbacks(retry);
                    // Replaying the same short frozen manifest must not reset the retry budget.
                    main.postDelayed(stable, LivePlayback.STABLE_MS);
                    event("ready");
                }
            }
            @Override public void onPlayWhenReadyChanged(boolean ready, int reason) {
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) pause(true);
            }
            @Override public void onPlaybackStateChanged(int state) {
                if (player == null) return;
                main.removeCallbacks(stall);
                if (state == Player.STATE_BUFFERING && !paused) {
                    event("buffering");
                    main.postDelayed(stall, LivePlayback.STALL_MS);
                } else if (state == Player.STATE_ENDED) {
                    if (live) recover();
                    else event("ended");
                }
            }
            @Override public void onPlayerError(PlaybackException error) { recover(); }
        });
    }

    private void event(String state) { bridge.triggerWindowJSEvent("phone" + state); }

    private final Runnable stall = this::recover;
    private final Runnable retry = () -> {
        retryPending = false;
        if (player == null || paused || stopped) return;
        if (live) {
            MediaItem item = player.getCurrentMediaItem();
            if (attempts > 0 && item != null) player.setMediaItem(item);
            else player.seekToDefaultPosition();
        }
        player.prepare();
        player.play();
        main.removeCallbacks(stall);
        if (player.getPlaybackState() == Player.STATE_BUFFERING)
            main.postDelayed(stall, LivePlayback.STALL_MS);
    };

    private void recover() {
        main.removeCallbacks(stall);
        if (player == null || stopped || paused || retryPending) return;
        if (++attempts > (live ? LivePlayback.MAX_RETRIES : 3)) {
            player.stop();
            if (full) expand(false);
            event("failed");
            return;
        }
        event("reconnecting");
        retryPending = true;
        main.postDelayed(retry, LivePlayback.delay(attempts));
    }

    private void pause(boolean value) {
        if (player == null) return;
        paused = value;
        if (paused) {
            retryPending = false;
            main.removeCallbacksAndMessages(null);
            player.pause();
        } else if (!stopped) {
            attempts = 0;
            retry.run();
        }
        updateSession();
        event(value ? "paused" : "resumed");
    }

    private void updateSession() {
        boolean playing = player.isPlaying();
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                player.getCurrentPosition(), playing ? 1f : 0f).build());
        session.setActive(!stopped);
        updateAutoPip();
    }

    private boolean supported() {
        return Build.VERSION.SDK_INT >= 26 && screen().getPackageManager()
            .hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private PictureInPictureParams params() {
        PictureInPictureParams.Builder p = new PictureInPictureParams.Builder()
            .setAspectRatio(new Rational(16, 9));
        Rect source = new Rect();
        if (video != null && video.getGlobalVisibleRect(source) && !pinned) p.setSourceRectHint(source);
        if (Build.VERSION.SDK_INT >= 31)
            p.setAutoEnterEnabled(player != null && player.isPlaying() && !hidden && !stopped);
        return p.build();
    }

    private void updateAutoPip() {
        if (Build.VERSION.SDK_INT >= 31 && supported() && !pinned && !screen().isFinishing()) {
            try { screen().setPictureInPictureParams(params()); }
            catch (IllegalStateException | IllegalArgumentException | SecurityException ignored) {}
        }
    }

    private void expand(boolean value) {
        full = value;
        layout();
        event(full ? "expanded" : "inline");
    }

    void pictureChanged(boolean active) {
        pinned = active;
        layout();
    }

    private void layout() {
        if (video == null) return;
        boolean fill = pinned || full;
        video.setVisibility(!pinned && (hidden || (!full && inline.isEmpty())) ? View.INVISIBLE : View.VISIBLE);
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(fill ? -1 : inline.width(), fill ? -1 : inline.height());
        if (!fill) { p.leftMargin = inline.left; p.topMargin = inline.top; }
        video.setLayoutParams(p);
        updateAutoPip();
    }

    @PluginMethod public void bounds(PluginCall call) {
        screen().runOnUiThread(() -> {
            if (!pinned) {
                hidden = call.getBoolean("hidden", false);
                View web = bridge.getWebView();
                int[] origin = new int[2], root = new int[2];
                web.getLocationInWindow(origin);
                screen().findViewById(android.R.id.content).getLocationInWindow(root);
                double scale = web.getWidth() / Math.max(1.0, call.getDouble("viewport", 1.0));
                int left = origin[0] - root[0] + (int)Math.round(call.getDouble("x", 0.0) * scale);
                int top = origin[1] - root[1] + (int)Math.round(call.getDouble("y", 0.0) * scale);
                inline.set(left, top, left + (int)Math.round(call.getDouble("width", 0.0) * scale),
                    top + (int)Math.round(call.getDouble("height", 0.0) * scale));
                layout();
            }
            call.resolve();
        });
    }

    @PluginMethod public void openSignIn(PluginCall call) {
        Uri uri = Uri.parse(call.getString("url", ""));
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
            || !"/watch/link".equals(uri.getPath())) {
            call.reject("Sign-in requires an HTTPS server");
            return;
        }
        try {
            getActivity().startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, uri));
            call.resolve();
        } catch (android.content.ActivityNotFoundException e) {
            call.reject("No browser available");
        }
    }

    @PluginMethod public void play(PluginCall call) {
        Uri uri = Uri.parse(call.getString("url", ""));
        if (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) {
            call.reject("Unsupported stream");
            return;
        }
        screen().runOnUiThread(() -> {
            retryPending = false;
            main.removeCallbacksAndMessages(null);
            // A new channel can have a different decoder output size. Keep the
            // surface for window changes, but never reuse the old channel's buffers.
            if (player != null) release();
            create(call.getString("origin", ""), call.getString("session", ""));
            live = call.getBoolean("live", true);
            paused = false;
            attempts = 0;
            MediaItem.Builder item = new MediaItem.Builder().setUri(uri);
            if (live) LivePlayback.configure(item);
            player.setVolume(call.getBoolean("muted", false) ? 0f : 1f);
            player.setMediaItem(item.build());
            player.prepare();
            player.setPlayWhenReady(!stopped);
            layout();
            call.resolve();
        });
    }

    @PluginMethod public void control(PluginCall call) {
        screen().runOnUiThread(() -> {
            switch (call.getString("action", "")) {
                case "pause": pause(true); break;
                case "resume": pause(false); break;
                case "fullscreen": if (video != null) expand(!full); break;
                case "mute": if (player != null) player.setVolume(call.getBoolean("muted", false) ? 0f : 1f); break;
                case "stop": release(); break;
            }
            call.resolve();
        });
    }

    @PluginMethod public void enter(PluginCall call) {
        screen().runOnUiThread(() -> {
            if (supported() && player != null && player.isPlaying()) {
                try {
                    if (screen().enterPictureInPictureMode(params())) {
                        call.resolve();
                        return;
                    }
                } catch (IllegalStateException | IllegalArgumentException | SecurityException ignored) {}
            }
            call.reject("Picture-in-picture unavailable");
        });
    }

    // PiP pauses the activity while it remains visible. Only stop when actually hidden.
    @Override protected void handleOnStop() {
        stopped = true;
        retryPending = false;
        main.removeCallbacksAndMessages(null);
        if (player != null) { player.pause(); updateSession(); }
    }
    @Override protected void handleOnStart() {
        stopped = false;
        if (player != null && !paused && attempts <= (live ? LivePlayback.MAX_RETRIES : 3)) retry.run();
    }
    private void release() {
        retryPending = false;
        main.removeCallbacksAndMessages(null);
        if (player == null) return;
        video.setKeepScreenOn(false);
        video.setPlayer(null);
        ((ViewGroup)video.getParent()).removeView(video);
        player.release();
        session.release();
        player = null;
        video = null;
        full = false;
        updateAutoPip();
    }
    @Override protected void handleOnDestroy() { release(); }
}
