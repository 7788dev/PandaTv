-dontwarn javax.annotation.**
-dontwarn org.checkerframework.**
-dontwarn com.google.errorprone.**
-dontwarn com.google.j2objc.**
-dontwarn org.codehaus.mojo.animal_sniffer.**
-dontwarn org.jspecify.**
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
-keep class org.brotli.dec.** { *; }
-keep class com.google.gson.** { *; }
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
