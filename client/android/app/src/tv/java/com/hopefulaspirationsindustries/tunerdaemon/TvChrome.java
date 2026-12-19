package com.hopefulaspirationsindustries.tunerdaemon;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.view.*;
import android.widget.*;
import androidx.core.content.res.ResourcesCompat;
import java.io.InputStream;
import java.io.IOException;

/** Native counterpart of the watch page's Cinematic Noir theme. */
final class TvChrome {
    private static final int AMBER = 0xffe8a854, LIGHT = 0xfff0c078, INK = 0xff1a1408;
    private static final int WHITE = 0xfff5f2eb, MUTED = 0xffb5ac9d, SURFACE = 0xff201d19;
    private final Activity screen;
    private final Typeface heading, body, mono;
    private final Bitmap mascot;
    private final LinearLayout panel, banner, columns, footer;
    private final TextView section, index, status, empty, settings;
    private final Row[] rows = new Row[6];
    private boolean grid;
    private int mode = -1;
    private final FrameLayout root;
    private LinearLayout pairing;
    private final String server;
    private final com.squareup.picasso.Picasso images;
    private final java.text.DateFormat format = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT);

    TvChrome(Activity activity, FrameLayout root, String server) {
        this.server = server;
        this.root = root;
        images = new com.squareup.picasso.Picasso.Builder(activity)
            .memoryCache(new com.squareup.picasso.LruCache(2 * 1024 * 1024)).build();
        screen = activity;
        heading = ResourcesCompat.getFont(screen, R.font.syne);
        body = ResourcesCompat.getFont(screen, R.font.libre_franklin);
        mono = ResourcesCompat.getFont(screen, R.font.jetbrains_mono);
        Bitmap icon = null;
        try (InputStream stream = screen.getAssets().open("public/assets/mascot.jpg")) {
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = 8;
            icon = BitmapFactory.decodeStream(stream, null, options);
        } catch (IOException ignored) { /* The wordmark also works without the web assets. */ }
        mascot = icon;

        banner = line();
        banner.setPadding(dp(36), 0, dp(36), 0);
        banner.setBackground(surface());
        brand(banner);
        status = text("", 16, WHITE, body);
        banner.addView(status, flex(1));
        root.addView(banner, new FrameLayout.LayoutParams(-1, dp(74), Gravity.BOTTOM));

        panel = new LinearLayout(screen);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackground(surface());
        panel.setPadding(dp(34), dp(8), dp(34), dp(12));
        LinearLayout top = line();
        brand(top);
        section = text("", 19, WHITE, heading);
        top.addView(section, flex(1));
        settings = text(server.isEmpty() ? "Add a server" : "←  Server    " + android.net.Uri.parse(server).getAuthority(), 14, LIGHT, body);
        settings.setMaxWidth(dp(340));
        settings.setBackground(rounded(0x24e8a854, 14));
        top.addView(settings, -2, dp(30));
        index = text("", 13, MUTED, mono);

        TextClock clock = new TextClock(screen);
        clock.setTypeface(mono);
        clock.setTextSize(16);
        clock.setTextColor(LIGHT);
        clock.setPadding(dp(24), 0, dp(10), 0);
        top.addView(clock);
        panel.addView(top, -1, dp(56));
        View divider = new View(screen);
        divider.setBackgroundColor(0x55e8a854);
        panel.addView(divider, -1, dp(1));
        columns = line();
        columns.setPadding(dp(12), 0, dp(8), 0);
        columns.addView(caption("CHANNEL"), flex(34));
        columns.addView(caption("ON NOW"), flex(34));
        columns.addView(caption("UP NEXT"), flex(32));
        panel.addView(columns, -1, dp(32));
        for (int i = 0; i < rows.length; i++) rows[i] = new Row();
        empty = text("Nothing here yet", 18, MUTED, body);
        panel.addView(empty, -1, dp(62));
        footer = line();
        footer.setGravity(Gravity.CENTER);
        panel.addView(footer, -1, dp(52));
        panel.setVisibility(View.GONE);
        root.addView(panel, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
    }

    private int dp(int value) {
        return Math.round(value * screen.getResources().getDisplayMetrics().density);
    }

    private GradientDrawable surface() {
        return new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{0xfb241c13, 0xfa0a0908, 0xfc100f13});
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(radius));
        return bg;
    }

    private LinearLayout line() {
        LinearLayout v = new LinearLayout(screen);
        v.setGravity(Gravity.CENTER_VERTICAL);
        return v;
    }

    private LinearLayout.LayoutParams flex(float weight) {
        return new LinearLayout.LayoutParams(0, -1, weight);
    }

    private TextView text(String value, int size, int color, Typeface font) {
        TextView v = new TextView(screen);
        v.setText(value);
        v.setTypeface(font);
        v.setTextSize(size);
        v.setTextColor(color);
        v.setSingleLine();
        v.setEllipsize(TextUtils.TruncateAt.END);
        v.setGravity(Gravity.CENTER_VERTICAL);
        v.setPadding(dp(8), 0, dp(8), 0);
        return v;
    }

    private TextView caption(String value) {
        TextView v = text(value, 13, LIGHT, mono);
        v.setLetterSpacing(.1f);
        return v;
    }

    private void brand(LinearLayout parent) {
        if (mascot != null) {
            ImageView image = new ImageView(screen);
            image.setBackground(rounded(INK, 6));
            image.setClipToOutline(true);
            image.setImageBitmap(mascot);
            parent.addView(image, dp(34), dp(34));
        }
        TextView name = text("TUNER DAEMON", 17, WHITE, heading);
        name.setLetterSpacing(.05f);
        name.getPaint().setShader(new LinearGradient(0, 0, name.getPaint().measureText("TUNER DAEMON"),
            dp(20), WHITE, AMBER, Shader.TileMode.CLAMP));
        parent.addView(name);
        View rule = new View(screen);
        rule.setBackgroundColor(0x55b5ac9d);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(1), dp(23));
        p.setMargins(dp(9), 0, dp(9), 0);
        parent.addView(rule, p);
    }

    private void hint(String key, String action) {
        TextView cap = text(key, 13, LIGHT, mono);
        cap.setGravity(Gravity.CENTER);
        GradientDrawable fill = rounded(0x24e8a854, 5);
        fill.setStroke(dp(1), 0x70e8a854);
        cap.setBackground(fill);
        footer.addView(cap, -2, dp(26));
        TextView label = text(action, 14, WHITE, body);
        label.setPadding(dp(7), 0, dp(22), 0);
        footer.addView(label);
    }

    void begin(String title, int position, int count, boolean guide) { begin(title, position, count, guide, false); }

    void begin(String title, int position, int count, boolean guide, boolean dvr) {
        section.setText(title);
        index.setText((count == 0 ? 0 : position + 1) + " / " + count);
        empty.setVisibility(count == 0 ? View.VISIBLE : View.GONE);
        columns.setVisibility(guide ? View.VISIBLE : View.GONE);
        int next = guide ? 1 : dvr ? 2 : 0;
        if (mode != next || footer.getChildCount() == 0) {
            mode = next;
            footer.removeAllViews();
            settings.setVisibility(guide ? View.VISIBLE : View.GONE);
            if (guide) hint("←", "Menu & server");
            hint("↑ ↓", "Move");
            hint("OK", guide ? "Watch" : dvr ? "Play / Cancel" : "Select");
            if (guide) hint("→", "Options");
            if (guide) hint("DVR", "Recordings");
            hint("Back", guide ? "Live TV" : "Return");
            footer.addView(index);
        }
        grid = guide;
        for (int i = 0; i < rows.length; i++)
            rows[i].line.setVisibility(i < count ? View.VISIBLE : View.GONE);
        hidePairing();
        panel.setVisibility(View.VISIBLE);
    }

    void channel(int i, Guide c, boolean favorite, boolean playing, boolean focused) {
        Row row = rows[i];
        row.bind(focused, true);
        row.title.setText((favorite ? "★  " : "") + c.name);
        row.number.setText((playing ? "▶  LIVE   " : "") + c.number);
        row.number.setTextColor(playing ? LIGHT : AMBER);
        row.logo.setVisibility(View.VISIBLE);
        row.icon.setImageDrawable(null);
        row.initials.setText(c.name.substring(0, Math.min(2, c.name.length())).toUpperCase(java.util.Locale.ROOT));
        images.cancelRequest(row.icon);
        String url = c.logo.startsWith("/") ? server + c.logo : c.logo;
        if (url.startsWith("https://")) {
            images.load(url).resize(dp(36), dp(36)).centerInside().onlyScaleDown().noFade()
                .into(row.icon, new com.squareup.picasso.Callback() {
                    @Override public void onSuccess() { row.initials.setText(""); }
                    @Override public void onError(Exception error) { /* Keep the channel initials. */ }
                });
        }
        long time = System.currentTimeMillis();
        row.now.show(c.listingAt(true, time), true, time);
        row.next.show(c.listingAt(false, time), false, time);
    }

    /** Non-focusable caption row used for DVR sections. */
    void header(int i, String value) {
        Row row = rows[i];
        row.bind(false, false);
        row.line.setBackground(null);
        row.title.setText(value.toUpperCase(java.util.Locale.ROOT));
        row.title.setTextSize(13);
        row.title.setTextColor(LIGHT);
        row.title.setTypeface(mono);
    }

    void option(int i, String value, boolean focused) {
        Row row = rows[i];
        row.bind(focused, false);
        row.title.setText(value);
    }

    private final class Program {
        final LinearLayout box = new LinearLayout(screen);
        final TextView title = text("", 15, WHITE, heading);
        final TextView time = text("", 12, MUTED, mono);
        final View progress = new View(screen);
        final LinearLayout track = line();

        Program(boolean current) {
            box.setOrientation(LinearLayout.VERTICAL);
            box.setGravity(Gravity.CENTER_VERTICAL);
            box.setPadding(dp(4), dp(3), dp(4), dp(2));
            box.setBackground(rounded(current ? 0x25e8a854 : 0x12e8a854, 4));
            box.addView(title, -1, dp(21));
            box.addView(time, -1, dp(17));
            track.setWeightSum(1);
            progress.setBackgroundColor(AMBER);
            track.addView(progress, flex(1));
            box.addView(track, -1, dp(2));
        }

        void show(Guide.Show show, boolean current, long clock) {
            title.setText(show == null ? (current ? "No guide data" : "—") : show.title);
            title.setTextColor(show == null ? MUTED : WHITE);
            time.setText(show == null ? "" : format.format(new java.util.Date(show.start))
                + " – " + format.format(new java.util.Date(show.stop)));
            time.setVisibility(show == null ? View.GONE : View.VISIBLE);
            track.setVisibility(current && show != null ? View.VISIBLE : View.INVISIBLE);
            if (current && show != null)
                progress.setLayoutParams(flex((float)(clock - show.start) / (show.stop - show.start)));
        }
    }

    // Keep the six visible rows and their image targets across D-pad moves.
    private final class Row {
        final LinearLayout line = line(), station = line(), info = new LinearLayout(screen);
        final TextView number = text("", 12, LIGHT, mono);
        final TextView title = text("", 15, WHITE, heading);
        final FrameLayout logo = new FrameLayout(screen);
        final TextView initials = text("", 14, LIGHT, heading);
        final ImageView icon = new ImageView(screen);
        final Program now = new Program(true), next = new Program(false);
        final GradientDrawable normal = rounded(0x660a0806, 7);
        final GradientDrawable focus = rounded(0x38e8a854, 7);

        Row() {
            focus.setStroke(dp(2), AMBER);
            line.setPadding(dp(8), dp(3), dp(4), dp(3));
            initials.setPadding(0, 0, 0, 0);
            initials.setGravity(Gravity.CENTER);
            logo.setBackground(rounded(0xff262420, 5));
            logo.setClipToOutline(true);
            logo.addView(initials);
            logo.addView(icon);
            station.addView(logo, dp(36), dp(36));
            info.setOrientation(LinearLayout.VERTICAL);
            info.setGravity(Gravity.CENTER_VERTICAL);
            info.addView(title, -1, -2);
            info.addView(number, -1, -2);
            station.addView(info, flex(1));
            line.addView(station, flex(34));
            line.addView(now.box, flex(34));
            LinearLayout.LayoutParams nextParams = flex(32);
            nextParams.leftMargin = dp(3);
            line.addView(next.box, nextParams);
            panel.addView(line, -1, dp(52));
        }

        void bind(boolean focused, boolean guide) {
            line.setBackground(focused ? focus : normal);
            int visibility = guide ? View.VISIBLE : View.GONE;
            number.setVisibility(visibility);
            logo.setVisibility(visibility);
            now.box.setVisibility(visibility);
            next.box.setVisibility(visibility);
            title.setTypeface(heading);
            title.setTextSize(guide ? 15 : 18);
            title.setTextColor(focused ? LIGHT : WHITE);
        }
    }

    void release() { images.shutdown(); }

    void admin(String address) {
        String url = address + "/admin";
        LinearLayout content = new LinearLayout(screen);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        content.setPadding(dp(18), dp(16), dp(18), dp(8));
        content.addView(caption("TUNER DAEMON    /    ADMIN"));
        content.addView(text("Scan with your phone", 22, WHITE, heading), -2, dp(44));
        try {
            int size = dp(182);
            com.google.zxing.common.BitMatrix code = new com.google.zxing.qrcode.QRCodeWriter()
                .encode(url, com.google.zxing.BarcodeFormat.QR_CODE, size, size);
            int[] pixels = new int[size * size];
            for (int y = 0; y < size; y++)
                for (int x = 0; x < size; x++) pixels[y * size + x] = code.get(x, y) ? Color.BLACK : Color.WHITE;
            ImageView image = new ImageView(screen);
            image.setImageBitmap(Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888));
            content.addView(image, size, size);
        } catch (com.google.zxing.WriterException e) {
            content.addView(text("Open this address in a browser", 16, WHITE, body));
        }
        TextView link = text(url, 14, LIGHT, mono);
        link.setSingleLine(false);
        link.setGravity(Gravity.CENTER);
        content.addView(link, -1, dp(48));
        showCard(new AlertDialog.Builder(screen).setPositiveButton("Close", null), content);
    }

    void message(String value) {
        status.setText(value);
        banner.setVisibility(View.VISIBLE);
    }
    void hideMessage() { banner.setVisibility(View.GONE); }
    void live() { panel.setVisibility(View.GONE); hidePairing(); }

    /** Full-screen device sign-in panel: where to go and the code to type there. */
    void pairing(String url, String code) {
        hidePairing();
        panel.setVisibility(View.GONE);
        banner.setVisibility(View.GONE);
        pairing = new LinearLayout(screen);
        pairing.setOrientation(LinearLayout.VERTICAL);
        pairing.setGravity(Gravity.CENTER);
        pairing.setBackground(surface());
        pairing.setClickable(true);
        pairing.addView(caption("TUNER DAEMON    /    SIGN IN"), -2, dp(34));
        pairing.addView(text("On your phone or computer, open", 22, WHITE, heading), -2, dp(48));
        TextView link = text(url, 28, LIGHT, mono);
        link.setSingleLine(false);
        link.setGravity(Gravity.CENTER);
        pairing.addView(link, -2, dp(56));
        pairing.addView(text("and enter this code", 22, WHITE, heading), -2, dp(48));
        TextView big = text(code, 72, AMBER, mono);
        big.setLetterSpacing(.12f);
        big.setGravity(Gravity.CENTER);
        pairing.addView(big, -2, dp(120));
        pairing.addView(text("Waiting for approval…     Back  Cancel", 16, MUTED, body), -2, dp(48));
        root.addView(pairing, new FrameLayout.LayoutParams(-1, -1));
    }

    void hidePairing() {
        if (pairing != null) { root.removeView(pairing); pairing = null; }
    }

    void dialog(AlertDialog.Builder builder, String title, String subtitle, String description, EditText field) {
        LinearLayout content = new LinearLayout(screen);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(22), dp(20), dp(6));
        content.addView(caption(subtitle), -1, dp(28));
        TextView headingView = text(title, 23, WHITE, heading);
        headingView.setSingleLine(false);
        headingView.setMaxLines(2);
        content.addView(headingView);
        if (field != null) {
            field.setTypeface(body);
            field.setTextColor(WHITE);
            field.setBackgroundTintList(ColorStateList.valueOf(AMBER));
            content.addView(field);
        } else {
            TextView copy = text(description, 17, WHITE, body);
            copy.setSingleLine(false);
            copy.setLineSpacing(dp(4), 1);
            copy.setPadding(dp(8), dp(12), dp(8), dp(10));
            ScrollView scroll = new ScrollView(screen);
            scroll.addView(copy);
            content.addView(scroll);
        }
        showCard(builder, content);
    }

    private void showCard(AlertDialog.Builder builder, LinearLayout content) {
        AlertDialog dialog = builder.setView(content).show();
        GradientDrawable card = surface();
        card.setCornerRadius(dp(14));
        card.setStroke(dp(1), 0x80e8a854);
        dialog.getWindow().setBackgroundDrawable(card);
        for (int id : new int[]{AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE}) {
            Button button = dialog.getButton(id);
            button.setTypeface(mono);
            button.setTextColor(new ColorStateList(new int[][]{{android.R.attr.state_focused}, {}},
                new int[]{INK, LIGHT}));
            android.graphics.drawable.StateListDrawable states = new android.graphics.drawable.StateListDrawable();
            states.addState(new int[]{android.R.attr.state_focused}, rounded(AMBER, 7));
            states.addState(new int[]{}, rounded(SURFACE, 7));
            button.setBackgroundTintList(null);
            button.setBackground(states);
            button.setPadding(dp(16), dp(6), dp(16), dp(6));
        }
    }
}
