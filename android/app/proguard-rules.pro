# Mantém os métodos chamados pelo JavaScript da WebView.
-keepclassmembers class com.fabetagames.fbtdeck.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
