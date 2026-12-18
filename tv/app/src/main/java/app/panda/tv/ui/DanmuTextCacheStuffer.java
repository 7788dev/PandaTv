package app.panda.tv.ui;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.TextPaint;
import android.util.LruCache;

import master.flame.danmaku.danmaku.model.BaseDanmaku;
import master.flame.danmaku.danmaku.model.android.AndroidDisplayer;
import master.flame.danmaku.danmaku.model.android.BaseCacheStuffer;

final class DanmuTextCacheStuffer extends BaseCacheStuffer {
    private static final int ALPHA = 212;
    private static final int MAX_SPRITE_WIDTH_PX = 4096;

    private static final class SpriteKey {
        final String text;
        final int color;
        final int textSizeBits;

        SpriteKey(String text, int color, float textSize) {
            this.text = text;
            this.color = color;
            this.textSizeBits = Float.floatToIntBits(textSize);
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) return true;
            if (!(other instanceof SpriteKey)) return false;
            SpriteKey key = (SpriteKey) other;
            return color == key.color && textSizeBits == key.textSizeBits && text.equals(key.text);
        }

        @Override
        public int hashCode() {
            int result = text.hashCode();
            result = 31 * result + color;
            return 31 * result + textSizeBits;
        }
    }

    private static final class TextSprite {
        final Bitmap bitmap;

        TextSprite(Bitmap bitmap) {
            this.bitmap = bitmap;
        }
    }

    private final Typeface typeface;
    private final float outlineWidth;
    private final float shadowRadius;
    private final float shadowDy;
    private final int padding;
    private final LruCache<SpriteKey, TextSprite> cache;
    private final Paint spritePaint;
    private volatile int generation;

    DanmuTextCacheStuffer(
            Typeface typeface,
            float outlineWidth,
            float shadowRadius,
            float shadowDy,
            int cacheSizeKb) {
        this.typeface = typeface;
        this.outlineWidth = outlineWidth;
        this.shadowRadius = shadowRadius;
        this.shadowDy = shadowDy;
        this.padding = (int) Math.ceil(outlineWidth / 2f + shadowRadius + shadowDy) + 1;
        this.cache = new LruCache<SpriteKey, TextSprite>(cacheSizeKb) {
            @Override
            protected int sizeOf(SpriteKey key, TextSprite value) {
                return Math.max(1, value.bitmap.getAllocationByteCount() / 1024);
            }
        };
        this.spritePaint = new Paint(Paint.FILTER_BITMAP_FLAG);
        this.spritePaint.setAlpha(ALPHA);
    }

    @Override
    public void measure(BaseDanmaku danmaku, TextPaint paint, boolean fromWorkerThread) {
        CharSequence text = danmaku.text;
        danmaku.paintWidth = text == null ? 0f : paint.measureText(text, 0, text.length());
        Paint.FontMetrics metrics = paint.getFontMetrics();
        danmaku.paintHeight = metrics.descent - metrics.ascent;
    }

    @Override
    public boolean drawCache(
            BaseDanmaku danmaku,
            Canvas canvas,
            float left,
            float top,
            Paint alphaPaint,
            TextPaint paint) {
        if (danmaku.text == null) return false;
        TextSprite sprite = cache.get(keyFor(danmaku));
        if (sprite == null || sprite.bitmap.isRecycled()) return false;
        drawSprite(canvas, sprite, left, top);
        return true;
    }

    @Override
    public void drawDanmaku(
            BaseDanmaku danmaku,
            Canvas canvas,
            float left,
            float top,
            boolean fromWorkerThread,
            AndroidDisplayer.DisplayerConfig displayerConfig) {
        TextSprite sprite = danmaku.text == null ? null : spriteFor(danmaku);
        if (sprite != null) {
            drawSprite(canvas, sprite, left, top);
            return;
        }
        drawFallback(danmaku, canvas, left, top);
    }

    void prewarm(CharSequence text, int color, float textSize) {
        if (text == null) return;
        String value = text.toString();
        if (value.isEmpty()) return;
        SpriteKey key = new SpriteKey(value, color | Color.BLACK, textSize);
        if (cache.get(key) != null) return;
        int startGeneration = generation;
        TextSprite sprite = buildSprite(value, color | Color.BLACK, textSize);
        if (sprite != null && startGeneration == generation) {
            cache.put(key, sprite);
        }
    }

    void clearAll() {
        generation++;
        cache.evictAll();
    }

    @Override
    public void clearCaches() {
        clearAll();
    }

    private SpriteKey keyFor(BaseDanmaku danmaku) {
        return new SpriteKey(danmaku.text.toString(), danmaku.textColor | Color.BLACK, danmaku.textSize);
    }

    private TextSprite spriteFor(BaseDanmaku danmaku) {
        SpriteKey key = keyFor(danmaku);
        TextSprite cached = cache.get(key);
        if (cached != null) return cached;
        int startGeneration = generation;
        TextSprite built = buildSprite(key.text, key.color, danmaku.textSize);
        if (built == null) return null;
        if (startGeneration == generation) {
            TextSprite raced = cache.get(key);
            if (raced != null) return raced;
            cache.put(key, built);
        }
        return built;
    }

    private TextSprite buildSprite(String text, int color, float textSize) {
        Paint base = newBasePaint(textSize);
        int textWidth = (int) Math.ceil(base.measureText(text));
        if (textWidth < 1 || textWidth > MAX_SPRITE_WIDTH_PX - padding * 2) return null;
        Paint fillPaint = new Paint(base);
        fillPaint.setColor(color);
        Paint outlinePaint = new Paint(base);
        outlinePaint.setColor(Color.BLACK);
        outlinePaint.setStyle(Paint.Style.STROKE);
        outlinePaint.setStrokeWidth(outlineWidth);
        outlinePaint.setStrokeJoin(Paint.Join.ROUND);
        outlinePaint.setShadowLayer(shadowRadius, 0f, shadowDy, Color.BLACK);
        Paint.FontMetrics metrics = fillPaint.getFontMetrics();
        int bitmapWidth = textWidth + padding * 2;
        int bitmapHeight = (int) Math.ceil(metrics.descent - metrics.ascent) + padding * 2;
        if (bitmapWidth <= 0 || bitmapHeight <= 0) return null;
        try {
            Bitmap bitmap = Bitmap.createBitmap(bitmapWidth, bitmapHeight, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            float baseline = padding - metrics.ascent;
            canvas.drawText(text, padding, baseline, outlinePaint);
            canvas.drawText(text, padding, baseline, fillPaint);
            return new TextSprite(bitmap);
        } catch (OutOfMemoryError | RuntimeException error) {
            return null;
        }
    }

    private void drawSprite(Canvas canvas, TextSprite sprite, float left, float top) {
        canvas.drawBitmap(sprite.bitmap, left - padding, top - padding, spritePaint);
    }

    private void drawFallback(BaseDanmaku danmaku, Canvas canvas, float left, float top) {
        if (danmaku.text == null) return;
        String text = danmaku.text.toString();
        float textSize = danmaku.textSize > 0f ? danmaku.textSize : 22f;
        Paint base = newBasePaint(textSize);
        float baseline = top - base.getFontMetrics().ascent;
        Paint fillPaint = new Paint(base);
        fillPaint.setColor(danmaku.textColor | Color.BLACK);
        fillPaint.setAlpha(ALPHA);
        Paint outlinePaint = new Paint(base);
        outlinePaint.setColor(Color.BLACK);
        outlinePaint.setAlpha(ALPHA);
        outlinePaint.setStyle(Paint.Style.STROKE);
        outlinePaint.setStrokeWidth(outlineWidth);
        outlinePaint.setStrokeJoin(Paint.Join.ROUND);
        outlinePaint.setShadowLayer(shadowRadius, 0f, shadowDy, Color.BLACK);
        canvas.drawText(text, left, baseline, outlinePaint);
        canvas.drawText(text, left, baseline, fillPaint);
    }

    private Paint newBasePaint(float textSize) {
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setTypeface(typeface);
        paint.setTextSize(textSize);
        paint.setFakeBoldText(false);
        paint.setSubpixelText(true);
        paint.setDither(true);
        return paint;
    }
}
