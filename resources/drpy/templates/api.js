// 示例接口结构见 docs/drpy-source-guide.md；请替换为实际授权接口。
var rule = {
  title: 'JSON API 源模板',
  host: 'https://video.example.org',
  class_name: '电影&剧集',
  class_url: 'movie&series',
  homeUrl: '/api/recommend',
  url: '/api/category/fyclass?page=fypage',
  searchUrl: '/api/search?q=**&page=fypage',
  推荐: 'json:items;title;poster;status;id;year;kind',
  一级: 'json:items;title;poster;status;id;year;kind',
  搜索: '*',
  二级: async function(input, ctx) {
    var data = await ctx.json('/api/detail/' + encodeURIComponent(ctx.id));
    var names = [], lists = [];
    (data.lines || []).forEach(function(line) {
      var episodes = (line.episodes || []).filter(function(episode) { return episode.name && episode.id; });
      if (!episodes.length) return;
      names.push(String(line.name).replace(/[$#]/g, ' '));
      lists.push(episodes.map(function(episode) {
        return String(episode.name).replace(/[$#]/g, ' ') + '$' + encodeURIComponent(episode.id);
      }).join('#'));
    });
    return { vod_id: ctx.id, vod_name: data.title, vod_year: data.year, type_name: data.kind,
      vod_pic: ctx.absolute(data.poster), vod_content: data.description || '',
      vod_play_from: names.join('$$$'), vod_play_url: lists.join('$$$') };
  },
  lazy: async function(input, ctx) {
    var media = await ctx.json('/api/resolve?id=' + encodeURIComponent(decodeURIComponent(input)));
    if (!/^https?:\/\//i.test(media.url || '')) throw Error('接口没有返回播放地址');
    return { parse: 0, url: media.url, type: media.type, header: media.headers || {} };
  },
};
