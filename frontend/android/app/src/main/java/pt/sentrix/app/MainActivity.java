package pt.sentrix.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin próprio da app (cofre da chave do telemóvel): tem de ser registado antes do arranque da ponte.
        registerPlugin(PhoneKeyPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
