package io.github.starumesh.ledger;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** What www/phone.js asks of the phone. */
@CapacitorPlugin(name = "LedgerPhone")
public class PhonePlugin extends Plugin {

    private static final String SETTINGS = "ledger";
    private static final String DARK = "dark";

    private String script = "";

    @Override
    public void load() {
        try (InputStream file = getContext().getAssets().open("public/phone.js")) {
            ByteArrayOutputStream read = new ByteArrayOutputStream();
            byte[] part = new byte[4096];
            for (int size = file.read(part); size > 0; size = file.read(part)) read.write(part, 0, size);
            script = read.toString(StandardCharsets.UTF_8.name());
        } catch (IOException e) {
            Logger.error("phone.js could not be read", e);
        }
        getBridge().addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView view) {
                    view.evaluateJavascript(script, null);
                }
            }
        );
    }

    static boolean wasDark(Context context) {
        return context.getSharedPreferences(SETTINGS, Context.MODE_PRIVATE).getBoolean(DARK, false);
    }

    /** The bars of the phone above and below the app take the color of Ledger's own bars. */
    static void paint(Activity activity, boolean dark) {
        Window window = activity.getWindow();
        View decor = window.getDecorView();
        decor.setBackgroundColor(ContextCompat.getColor(activity, dark ? R.color.surface_dark : R.color.surface_light));
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, decor);
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
    }

    /** Ledger has its own light and dark setting, which need not be the phone's. It is kept for the next start. */
    @PluginMethod
    public void setDark(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        getContext().getSharedPreferences(SETTINGS, Context.MODE_PRIVATE).edit().putBoolean(DARK, dark).apply();
        getActivity().runOnUiThread(() -> {
            paint(getActivity(), dark);
            call.resolve();
        });
    }

    /** Asks where to keep a file, then writes it there. */
    @PluginMethod
    public void save(PluginCall call) {
        Intent ask = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("type", "application/octet-stream"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("name", "ledger"));
        startActivityForResult(call, ask, "placeChosen");
    }

    @ActivityCallback
    private void placeChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri place = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || place == null) {
            call.resolve();
            return;
        }
        getBridge().execute(() -> {
            try (OutputStream file = getContext().getContentResolver().openOutputStream(place, "wt")) {
                if (file == null) throw new IOException("The chosen place could not be opened");
                file.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
                call.resolve();
            } catch (IOException | IllegalArgumentException | SecurityException e) {
                call.reject("The file was not saved", e);
            }
        });
    }
}
