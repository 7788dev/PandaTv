# 浏览器媒体样本

`cast.mp4` 保留现有静默播放、暂停、跳转和投屏场景。`alignment.mp4` 是 30 秒、160×90、24 fps 的移动纹理样本，用于真实播放器的画面采样和换源测试；空白或纯色画面没有足够的对齐信息。

生成对齐样本的命令（FFmpeg 7.1）：

```sh
ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=160x90:rate=24 -t 30 -an -c:v libx264 -preset ultrafast -crf 32 -pix_fmt yuv420p -g 48 -movflags +faststart e2e/fixtures/alignment.mp4
```
