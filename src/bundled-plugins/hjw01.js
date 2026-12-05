export const meta = {
  id: 'hjw01',
  name: '海角01',
  version: '1.0.0',
  protocol: 1,
  description: 'hjw01.com 海角社区仿站（Typecho 海角3主题）：视频帖聚合。首页/分类/搜索/详情 HTML 解析，m3u8 直链播放（播放地址带时效签名，每次播放现抓页面）。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['hjw01.com', 'www.hjw01.com'],
  defaultHeaders: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  },
  timeouts: { read: 25, playback: 40 },
};

const SITE = 'https://www.hjw01.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

// 分类 slug → 中文名（站内导航，2026-12-06 快照）
const CATS = [
  { id: 'hjyc', label: '海角原创' },
  { id: 'hjll', label: '海角乱伦' },
  { id: 'hjcg', label: '热门吃瓜' },
  { id: 'hjwh', label: '网黄精品' },
  { id: 'hjaidj', label: 'AI短剧' },
  { id: 'lmyq', label: '绿帽淫妻' },
  { id: 'zthj', label: '主题合集' },
  { id: 'hjkp', label: '看片娱乐' },
  { id: 'hjth', label: '探花合集' },
  { id: 'hjdm', label: '成人动漫' },
  { id: 'hjby', label: '海角搬运' },
];

export default function (hg) {
  function fail(code, message, extra) {
    throw new hg.PluginError(code, message, extra);
  }

  function headers(extra) {
    return Object.assign({ 'User-Agent': UA, Referer: SITE + '/' }, extra || {});
  }

  async function fetchHtml(path, ctx) {
    const res = await hg.http.fetch({
      url: SITE + path,
      headers: headers(),
      responseType: 'text',
      timeoutMs: 20000,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (!res.ok) fail('UPSTREAM_ERROR', '站点暂时不可用（HTTP ' + res.status + '）');
    return res.data;
  }

  function clean(s) {
    return String(s == null ? '' : s)
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .trim();
  }

  function pageOf(cursor) {
    const n = parseInt(cursor || '1', 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  // 卡片封面：z-image-loader-url 属性值被模板反引号包裹，剥掉
  function coverOf(img) {
    if (!img) return undefined;
    let u = String(img.attr('z-image-loader-url') || img.attr('src') || '');
    u = u.replace(/^`|`$/g, '').trim();
    if (!u) return undefined;
    if (u.indexOf('//') === 0) u = 'https:' + u;
    return u;
  }

  function parseCards(html) {
    const doc = hg.html.parse(html);
    const cards = doc.select('.xqbj-list-rows-image');
    const items = [];
    const seen = {};
    for (let i = 0; i < cards.length; i++) {
      const a = cards[i].first('a[href^="/archives/"]');
      const m = a ? String(a.attr('href') || '').match(/\/archives\/(\d+)\//) : null;
      if (!m) continue;
      const id = m[1];
      if (seen[id]) continue;
      seen[id] = 1;
      const title = clean(a.attr('title')) || clean(cards[i].first('h3') ? cards[i].first('h3').text() : '');
      if (!title) continue;
      const item = { id, title, type: 'short' };
      const cover = coverOf(cards[i].first('img'));
      if (cover) { item.cover = cover; item.backdrop = cover; }
      // 底部标签：第 1 个是作者，第 2 个是播放量
      const bottom = cards[i].first('.xqbj-list-rows-bottom');
      if (bottom) {
        const tags = bottom.select('.xqbj-list-rows-bottom-tags-text');
        if (tags.length > 1) {
          const plays = clean(tags[1].text()).replace(/[^\d.]/g, '');
          const n = parseFloat(plays);
          if (Number.isFinite(n) && n > 0) {
            const mult = /K/i.test(clean(tags[1].text())) ? 1000 : /M/i.test(clean(tags[1].text())) ? 1000000 : 1;
            item.stats = { plays: Math.round(n * mult) };
          }
        }
        if (tags.length > 0) {
          const author = clean(tags[0].text());
          if (author) item.author = { id: author, name: author };
        }
      }
      items.push(item);
    }
    return items;
  }

  async function listPath(path, ctx) {
    const html = await fetchHtml(path, ctx);
    const items = parseCards(html);
    return { items, next: null };
  }

  // 首页 /page/N/ 分页
  async function listHome(cursor, ctx) {
    const page = pageOf(cursor);
    const path = page > 1 ? '/page/' + page + '/' : '/';
    const html = await fetchHtml(path, ctx);
    const items = parseCards(html);
    return { items, next: items.length ? String(page + 1) : null };
  }

  // ---- 详情 ----
  function parseDetails(html) {
    // videoplayer 的 data-config 是单引号包裹的 JSON（内部 \/ 转义）
    const doc = hg.html.parse(html);
    const players = doc.select('.videoplayer');
    const vids = [];
    for (let i = 0; i < players.length; i++) {
      const cfg = players[i].attr('data-config');
      if (!cfg) continue;
      try {
        const j = JSON.parse(String(cfg).replace(/\\\//g, '/'));
        const v = j && j.video;
        if (v && v.url) vids.push({ url: v.url, type: v.type || 'hls' });
      } catch (_) {}
    }
    return vids;
  }

  function parsePost(html, id) {
    const doc = hg.html.parse(html);
    const player = doc.first('.videoplayer');
    let title = clean(player ? player.attr('data-video_title') : '');
    if (!title) {
      const h1 = doc.first('h1');
      title = clean(h1 ? h1.text() : '');
    }
    if (!title) title = '帖子 ' + id;
    const detail = { id, title, type: 'short', playlists: [] };
    // 封面：正文第一张大图（排除头像/图标）
    let cover;
    const imgs = doc.select('img[z-image-loader-url]');
    for (let i = 0; i < imgs.length && !cover; i++) {
      const c = coverOf(imgs[i]);
      if (c && c.indexOf('/upload_') > -1) cover = c;
    }
    if (cover) { detail.cover = cover; detail.backdrop = cover; }
    // 正文摘要
    const article = doc.first('.article-content, article, .post-content');
    if (article) {
      const desc = clean(article.text()).slice(0, 300);
      if (desc) detail.description = desc;
    }
    // 作者与标签
    const tags = [];
    const tagEls = doc.select('a[href^="/tag/"]');
    for (let i = 0; i < tagEls.length && tags.length < 8; i++) {
      const t = clean(tagEls[i].text());
      if (t && tags.indexOf(t) < 0) tags.push(t);
    }
    if (tags.length) detail.tags = tags;
    const vids = parseDetails(html);
    if (!vids.length) fail('NOT_FOUND', '该帖子没有可解析的视频');
    detail.playlists = [{
      id: 'main',
      label: '默认',
      episodes: vids.map(function (v, i) {
        return { id: id + ':' + i, index: i + 1, episodeNumber: i + 1, label: vids.length > 1 ? '视频 ' + (i + 1) : '播放' };
      }),
    }];
    if (vids.length > 1) detail.episodeCount = vids.length;
    return detail;
  }

  return {
    endpoints: {
      list() { return [{ id: 'main', label: '主站', url: SITE }]; },
    },

    home: {
      async getSections(params, ctx) {
        const sections = [];
        const latest = await listHome('1', ctx);
        if (latest.items.length) sections.push({ id: 'latest', title: '最新', layout: 'grid', imageAspect: 'portrait', items: latest.items, more: true });
        try {
          const today = await listPath('/order/today/', ctx);
          if (today.items.length) sections.push({ id: 'today', title: '今日热播', layout: 'grid', imageAspect: 'portrait', items: today.items });
        } catch (e) { /* 热播榜失败不拖垮首页 */ }
        if (!sections.length) fail('UPSTREAM_CHANGED', '首页没有解析到内容');
        return { items: sections, next: null };
      },
      async listSection(params, ctx) {
        const id = String(params.sectionId || 'latest');
        if (id === 'latest') return listHome(params.cursor, ctx);
        const path = id === 'hot' ? '/order/hot/' : '/order/today/';
        return listPath(path, ctx);
      },
    },

    catalog: {
      async getCategories(params, ctx) {
        return [{ id: 'latest', label: '最新' }, { id: 'hot', label: '热门' }, { id: 'today', label: '今日热播' }]
          .concat(CATS.map(function (c) { return { id: 'c:' + c.id, label: c.label }; }));
      },
      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'latest');
        if (id === 'latest') return listHome(params.cursor, ctx);
        if (id === 'hot') return listPath('/order/hot/', ctx);
        if (id === 'today') return listPath('/order/today/', ctx);
        if (id.indexOf('c:') !== 0) fail('INVALID_ARGUMENT', '未知分类');
        return listPath('/category/' + id.slice(2) + '/', ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const q = params && params.query ? String(params.query).trim() : '';
        if (!q) return { items: [], next: null };
        return listPath('/search/' + encodeURIComponent(q) + '/', ctx);
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').match(/^\d+/);
        if (!id) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const html = await fetchHtml('/archives/' + id[0] + '/', ctx);
        return parsePost(html, id[0]);
      },

      async resolvePlayback(params, ctx) {
        const ep = String((params && params.episodeId) || '');
        const parts = ep.split(':');
        if (parts.length !== 2 || !/^\d+$/.test(parts[0])) fail('INVALID_ARGUMENT', '分集 ID 无效');
        const index = parseInt(parts[1], 10);
        // auth_key 有时效：每次播放都重新抓详情页拿新鲜地址
        const html = await fetchHtml('/archives/' + parts[0] + '/', ctx);
        const vids = parseDetails(html);
        const v = vids[index];
        if (!v) fail('UNAVAILABLE', '视频不存在或已失效');
        return {
          streams: [{ url: v.url, kind: 'media', format: v.type === 'hls' ? 'hls' : 'progressive', headers: headers(), label: '默认' }],
        };
      },
    },
  };
}
