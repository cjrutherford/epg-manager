package com.hopefulaspirationsindustries.tunerdaemon;

import android.content.res.Configuration;
import com.getcapacitor.BridgeActivity;
import androidx.activity.OnBackPressedCallback;

public class MainActivity extends BridgeActivity {
    MiniPlayer playback;

    @Override protected void load() {
        registerPlugin(MiniPlayer.class);
        super.load();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (playback != null && playback.exitFullscreen()) return;
                bridge.getWebView().evaluateJavascript(
                    "window.dispatchEvent(new Event('phoneback',{cancelable:true}))", result -> {
                        if (!"false".equals(result)) {
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        }
                    });
            }
        });
    }

    @Override public void onPictureInPictureModeChanged(boolean active, Configuration config) {
        super.onPictureInPictureModeChanged(active, config);
        if (playback != null) playback.pictureChanged(active);
        if (bridge != null) bridge.triggerWindowJSEvent(active ? "pipentered" : "pipexited");
    }
}
