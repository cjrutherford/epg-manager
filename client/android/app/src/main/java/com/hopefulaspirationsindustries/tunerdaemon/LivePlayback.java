package com.hopefulaspirationsindustries.tunerdaemon;

import android.content.Context;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.exoplayer.DefaultLoadControl;

/** Shared live-edge cushion and retry policy for phone and TV. */
final class LivePlayback {
    static final int MAX_RETRIES = 10;
    static final long STALL_MS = 35000, STABLE_MS = 45000;

    static long delay(int attempt) {
        return Math.min(15000L, 1000L << Math.min(4, attempt - 1));
    }

    static ExoPlayer create(Context context) { return create(context, "", ""); }

    static ExoPlayer create(Context context, String origin, String token) {
        // A cold tune can take up to 30 seconds while the server opens the source.
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setReadTimeoutMs(35000);
        DefaultDataSource.Factory data = new DefaultDataSource.Factory(context, http);
        return new ExoPlayer.Builder(context)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(new androidx.media3.datasource.ResolvingDataSource.Factory(data, spec -> {
                android.net.Uri expected = android.net.Uri.parse(origin);
                if (!token.isEmpty() && expected.getScheme() != null && expected.getScheme().equals(spec.uri.getScheme())
                    && expected.getAuthority() != null && expected.getAuthority().equals(spec.uri.getAuthority())) {
                    return spec.withAdditionalHeaders(java.util.Collections.singletonMap("X-Viewer-Session", token));
                }
                return spec;
            })))
            .setLoadControl(buffer()).build();
    }

    private static DefaultLoadControl buffer() {
        return new DefaultLoadControl.Builder()
            .setBufferDurationsMs(15000, 35000, 2000, 5000)
            .setTargetBufferBytes(20 * 1024 * 1024).build();
    }

    static void configure(MediaItem.Builder item) {
        item.setMimeType(MimeTypes.APPLICATION_M3U8)
            .setLiveConfiguration(new MediaItem.LiveConfiguration.Builder()
                .setTargetOffsetMs(16000).setMaxPlaybackSpeed(1.03f).build());
    }
}
