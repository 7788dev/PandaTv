/** Shared by the guest VM and the statically compiled, package-owned iOS worker. */
export const DRPY_FACTORY = String.raw`function createSpider(rule) {
  if (!rule || typeof rule !== 'object') throw Error('drpy 源缺少 rule 对象');
  let extension = {};
  const text = value => value == null ? '' : String(value).trim();
  const cleanLabel = value => text(value).replace(/[$#]/g, ' ');
  const pageNumber = value => Math.max(1, Number(value) || 1);
  const pathValue = (value, path) => text(path).replace(/^\$\.?/, '').split('.').filter(Boolean)
    .reduce((item, key) => item == null ? undefined : item[key], value);
  const valueAt = (node, selector, json) => !selector ? '' : json ? text(pathValue(node, selector)) : pdfh(node, selector);
  const absolute = (value, base) => value ? joinUrl(base || rule.host, value) : '';
  function urlTemplate(template, ctx) {
    let url = text(template);
    const first = url.match(/^(.*?)\[([^\]]+)\]$/);
    if (first) url = ctx.page === 1 ? first[2] : first[1];
    return absolute(url.replace(/fyclass/g, encodeURIComponent(ctx.category || ''))
      .replace(/fypage/g, String(ctx.page)).replace(/fyid/g, encodeURIComponent(ctx.id || ''))
      .replace(/\*\*/g, encodeURIComponent(ctx.keyword || '')));
  }
  function context(values) {
    const ctx = { rule, ext: extension, host: rule.host, headers: rule.headers || {}, page: 1, ...values };
    ctx.url = ctx.url || rule.host;
    const base = () => /^https?:\/\//i.test(ctx.url) ? ctx.url : rule.host;
    ctx.fetch = async (path, options = {}) => {
      const url = absolute(path, base());
      const origin = value => (String(value).match(/^https?:\/\/[^/]+/i) || [''])[0].toLowerCase();
      const headers = { ...ctx.headers, ...(options.headers || {}) };
      if (origin(url) !== origin(rule.host)) for (const key of Object.keys(headers)) {
        if (/^(cookie|authorization)$/i.test(key)) delete headers[key];
      }
      const response = await req(url, { ...options, headers });
      if (response.code < 200 || response.code >= 300) throw Error('站点请求失败（HTTP ' + response.code + '）');
      return response;
    };
    ctx.request = async (path, options) => (await ctx.fetch(path, options)).content;
    ctx.json = async (path, options) => JSON.parse(await ctx.request(path, options));
    ctx.absolute = value => absolute(value, base());
    ctx.pdfa = pdfa; ctx.pdfh = pdfh; ctx.pd = (html, selector) => pd(html, selector, base());
    return ctx;
  }
  async function hook(spec, ctx, stage, fallback) {
    if (typeof spec === 'function') return spec.call(rule, ctx.url, ctx);
    if (typeof spec !== 'string' || !spec.startsWith('js:')) return fallback();
    const scope = { ...ctx, input: ctx.url, MY_CATE: ctx.category, MY_PAGE: ctx.page, MY_FL: ctx.extend || {},
      KEY: ctx.keyword, flag: ctx.flag, VOD: {}, VODS: [], request: ctx.request, req: ctx.fetch,
      setResult(rows) { scope.VODS = rows; }, setHomeResult(rows) { scope.VODS = rows.list || rows; } };
    const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
    const result = stage === 'detail' ? 'VOD' : stage === 'play' ? 'input' : 'VODS';
    return new AsyncFunction('ctx', 'with (ctx) { ' + spec.slice(3) + '; return ' + result + '; }')(scope);
  }
  function normalizeList(value, ctx) {
    if (typeof value === 'string') value = JSON.parse(value);
    const result = Array.isArray(value) ? { list: value } : value;
    if (!result || !Array.isArray(result.list)) throw Error('drpy 列表规则必须返回影片数组或 { list }');
    return { page: ctx.page, pagecount: result.list.length ? ctx.page : 0, total: result.list.length,
      ...result, list: result.list.slice(0, 250) };
  }
  async function selectorList(spec, ctx) {
    if (!spec) return [];
    const parts = String(spec).split(';');
    if (parts.length < 5) throw Error('drpy 列表选择器需要五段：列表;名称;图片;状态;链接');
    const json = parts[0].startsWith('json:');
    const response = await ctx.fetch(ctx.url);
    ctx.url = response.url || ctx.url;
    const nodes = json ? pathValue(JSON.parse(response.content), parts[0].slice(5)) : pdfa(response.content, parts[0]);
    if (!Array.isArray(nodes)) throw Error('drpy JSON 列表路径没有返回数组');
    return nodes.slice(0, 250).flatMap(node => {
      const id = valueAt(node, parts[4], json), name = valueAt(node, parts[1], json);
      if (!id || !name) return [];
      const image = valueAt(node, parts[2], json);
      return [{ vod_id: json ? id : absolute(id, ctx.url), vod_name: name,
        vod_pic: image ? absolute(image, ctx.url) : '', vod_remarks: valueAt(node, parts[3], json),
        ...(parts[5] ? { vod_year: valueAt(node, parts[5], json) } : {}),
        ...(parts[6] ? { type_name: valueAt(node, parts[6], json) } : {}) }];
    });
  }
  async function list(stage, ctx) {
    const spec = rule[stage] === '*' ? rule.一级 : rule[stage];
    return normalizeList(await hook(spec, ctx, stage, () => selectorList(spec, ctx)), ctx);
  }
  async function selectorDetail(spec, ctx) {
    if (!spec || spec === '*') return { vod_id: ctx.id, vod_name: rule.title || ctx.id,
      vod_play_from: '在线播放', vod_play_url: '正片$' + ctx.url };
    if (typeof spec !== 'object') throw Error('drpy 二级需要对象、函数或 js: 规则');
    const response = await ctx.fetch(ctx.url), html = response.content;
    ctx.url = response.url || ctx.url;
    const title = text(spec.title).split(';'), desc = text(spec.desc).split(';');
    const vod = { vod_id: ctx.id, vod_name: pdfh(html, title[0] || 'h1&&Text'),
      type_name: valueAt(html, title[1]), vod_pic: spec.img ? ctx.pd(html, spec.img) : '',
      vod_content: valueAt(html, spec.content), vod_remarks: valueAt(html, desc[0]),
      vod_year: valueAt(html, desc[1]), vod_area: valueAt(html, desc[2]),
      vod_actor: valueAt(html, desc[3]), vod_director: valueAt(html, desc[4]) };
    let tabs = spec.tabs ? pdfa(html, spec.tabs) : [];
    if (!tabs.length) tabs = [''];
    const names = [], lists = [];
    tabs.slice(0, 64).forEach((tab, index) => {
      const name = cleanLabel(tab ? pdfh(tab, spec.tab_text || '*:eq(0)&&Text') : '在线播放');
      const items = pdfa(html, String(spec.lists || '').replace(/#id/g, String(index)));
      const entries = items.map(item => {
        const label = cleanLabel(pdfh(item, spec.list_text || 'a&&Text'));
        const url = ctx.pd(item, spec.list_url || 'a&&href');
        return label && url ? label + '$' + url : '';
      }).filter(Boolean);
      if (entries.length) { names.push(name || '线路 ' + (index + 1)); lists.push(entries.join('#')); }
    });
    return { ...vod, vod_play_from: names.join('$$$'), vod_play_url: lists.join('$$$') };
  }
  return {
    async init(ext) {
      if (ext && typeof ext === 'object') extension = ext;
      else if (typeof ext === 'string' && ext.trim().startsWith('{')) extension = JSON.parse(ext);
      if (typeof extension.host === 'string' && extension.host.trim()) rule.host = extension.host.trim();
      if (!/^https?:\/\//i.test(rule.host || '')) throw Error('drpy 源需要 HTTP 或 HTTPS host');
      rule.host = rule.host.replace(/\/+$/, '');
      if (typeof rule.init === 'function') await rule.init(extension, context({}));
    },
    async home() {
      const ctx = context({});
      ctx.url = urlTemplate(rule.homeUrl || '/', ctx);
      const names = text(rule.class_name).split('&'), ids = text(rule.class_url).split('&');
      const classes = names.flatMap((name, index) => name && ids[index] ? [{ type_id: ids[index], type_name: name }] : []);
      const result = rule.推荐 ? await list('推荐', ctx) : { list: [] };
      return { ...result, class: classes, ...(rule.filter && typeof rule.filter === 'object' ? { filters: rule.filter } : {}) };
    },
    async category(id, page, filter, extend) {
      const ctx = context({ category: text(id), page: pageNumber(page), extend: extend || {} });
      ctx.url = urlTemplate(rule.url || '/', ctx);
      return list('一级', ctx);
    },
    async search(keyword, quick, page) {
      const ctx = context({ keyword: text(keyword), page: pageNumber(page), quick });
      ctx.url = urlTemplate(rule.searchUrl || '/', ctx);
      return list('搜索', ctx);
    },
    async detail(id) {
      const ctx = context({ id: text(Array.isArray(id) ? id[0] : id) });
      ctx.url = rule.detailUrl ? urlTemplate(rule.detailUrl, ctx) : absolute(ctx.id);
      let vod = await hook(rule.二级, ctx, 'detail', () => selectorDetail(rule.二级, ctx));
      if (typeof vod === 'string') vod = JSON.parse(vod);
      if (Array.isArray(vod)) return { list: vod };
      if (vod && Array.isArray(vod.list)) return vod;
      if (!vod || !vod.vod_name) throw Error('drpy 二级没有返回影片信息');
      return { list: [{ vod_id: ctx.id, ...vod }] };
    },
    async play(flag, id, flags) {
      const ctx = context({ flag, id, flags, url: text(id) });
      const result = await hook(rule.lazy, ctx, 'play', () => ({ parse: 1, url: ctx.url }));
      return typeof result === 'string' ? { parse: 1, url: result } : result;
    },
  };
}`

export const DRPY_MODULE = String.raw`
export ${DRPY_FACTORY}

// A single TVBox JSON can carry several independent classic rules in ext.script.
// Function is the guest VM's constructor: scripts never execute in the host/UI.
let inlineSpider;
function activeSpider() {
  if (!inlineSpider) throw Error('drpy 源尚未初始化');
  return inlineSpider;
}
export default {
  async init(ext) {
    const config = typeof ext === 'string' ? ext.trim() ? JSON.parse(ext) : null : ext;
    if (!config || typeof config.script !== 'string' || !config.script.trim()) {
      throw Error('drpy JSON 源需要 ext.script 规则代码');
    }
    if (config.script.length > 2 * 1024 * 1024) throw Error('drpy 规则代码超出限制');
    const rule = new Function(config.script + '\n; return typeof rule !== "undefined" ? rule : null;')();
    inlineSpider = createSpider(rule);
    const { script, ...options } = config;
    await inlineSpider.init(options);
  },
  home(...args) { return activeSpider().home(...args); },
  category(...args) { return activeSpider().category(...args); },
  search(...args) { return activeSpider().search(...args); },
  detail(...args) { return activeSpider().detail(...args); },
  play(...args) { return activeSpider().play(...args); },
};
`;
