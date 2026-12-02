-dontwarn javax.annotation.**
-dontwarn org.checkerframework.**
-dontwarn com.google.errorprone.**
-dontwarn com.google.j2objc.**
-dontwarn org.codehaus.mojo.animal_sniffer.**
-dontwarn org.jspecify.**
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}

# PlayerScreen reads Media3's video decoder counters reflectively for speed/drop-frame QA.
-keepclassmembers class androidx.media3.exoplayer.mediacodec.MediaCodecRenderer {
    androidx.media3.exoplayer.DecoderCounters decoderCounters;
}

# Preserve CatVod/TVBox Spider host ABI and runtime libraries invoked by dynamic DEX jars.
-keep class com.github.catvod.** { *; }
-keep class okhttp3.** { *; }
-keep class okio.** { *; }
-keep class com.google.gson.** { *; }
-keep class org.jsoup.** { *; }
-keep class com.google.zxing.** { *; }
-keep class org.slf4j.** { *; }
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.jsoup.**
-dontwarn org.slf4j.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
