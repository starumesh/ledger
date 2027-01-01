package io.github.starumesh.ledger;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

/** Shows the live Ledger. What a phone needs on top of the site is in {@link PhonePlugin} and in www/phone.js. */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(PhonePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (getBridge() == null) return;
        PhonePlugin.paint(this, PhonePlugin.wasDark(this));
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    goBack();
                }
            }
        );
    }

    /** Closes whatever is open on top of the screen, then goes to the screen before, then leaves the app. */
    private void goBack() {
        WebView web = getBridge().getWebView();
        web.evaluateJavascript("Boolean(window.ledgerPhone && window.ledgerPhone.closeTop())", (closed) -> {
            if ("true".equals(closed)) return;
            if (web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
        });
    }
}
