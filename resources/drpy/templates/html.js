// 将 host、路径和 CSS 选择器替换为你有权访问的网站；此文件不包含实际片源。
var rule = {
  title: 'HTML 源模板',
  host: 'https://video.example.org',
  class_name: '电影&剧集',
  class_url: 'movie&series',
  homeUrl: '/',
  url: '/category/fyclass?page=fypage',
  searchUrl: '/search?q=**&page=fypage',
  推荐: '.card;h2&&Text;img&&src;.status&&Text;a&&href',
  一级: '.card;h2&&Text;img&&src;.status&&Text;a&&href',
  搜索: '*',
  二级: {
    title: 'h1&&Text;.type&&Text',
    desc: '.status&&Text;.year&&Text;.area&&Text;.actors&&Text;.director&&Text',
    img: '.poster&&src',
    content: '.description&&Text',
    tabs: '.line-name',
    lists: '.playlist:eq(#id)&&a',
    list_text: 'a&&Text',
    list_url: 'a&&href',
  },
  lazy: async function(input, ctx) {
    // 示例：选集链接是返回 { url, type, headers } 的 JSON 解析接口。
    // 若选集已经是 m3u8/mp4 地址，可直接返回 { parse: 0, url: input }。
    var media = await ctx.json(input);
    if (!/^https?:\/\//i.test(media.url || '')) throw Error('站点没有返回播放地址');
    return { parse: 0, url: media.url, type: media.type, header: media.headers || {} };
  },
};
