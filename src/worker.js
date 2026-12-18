/**
 * Google Material Design Lite (MDL / MD1-2) Blog + Admin Console for Cloudflare Workers
 * Single-file Worker · Ready-made Google MDL Template · Ultra-low KV & HTTP request design
 */

const DEFAULT_SETTINGS = {
  siteTitle: '我的极简博客',
  siteSubtitle: '记录想法、技术与生活碎片',
  authorName: '博主',
  accentColor: '#4F63FF',
  footerText: 'Powered by Cloudflare Workers',
};

const DEFAULT_POSTS = [
  {
    id: 'welcome-to-cf-blog',
    title: '欢迎来到你的 Cloudflare Workers 博客',
    slug: 'welcome-to-cf-blog',
    tags: ['公告', '指南'],
    status: 'published',
    coverUrl: 'https://images.unsplash.com/photo-1499750310107-5fef28a66643?auto=format&fit=crop&w=1200&q=80',
    content: `这是一个运行在 **Cloudflare Workers** 全球边缘网络上的轻量级博客系统，直接套用谷歌官方 **Material Design Lite (MDL)** 平面风格模板。\n\n### 核心特性\n- **谷歌标准平面 UI（MD1/MD2 模板）**：蓝顶白底抽屉导航、扁平 AppBar、图标选项卡、描边/纯色按钮与虚线空状态容器。\n- **外链图片直插**：支持直接粘贴图床或网络图片 URL，实时预览并插入正文或存入图库。\n- **极低请求开销**：使用单个 KV Key（\`site_data\`）存储全部站点数据，配合 SSR 直出与 Edge 缓存，把 Worker/KV 请求压到最低。\n\n![工作台示例图](https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=1000&q=80)\n\n点击右上角或侧边栏的 **控制台**，使用管理员密码登录后即可开始写作！`,
    createdAt: '2026-12-16T08:00:00.000Z',
    updatedAt: '2026-12-16T08:00:00.000Z',
  },
];

// Single-isolate in-memory cache to drastically cut KV reads (zero extra KV calls on warm requests)
let MEM_CACHE = null;
let MEM_CACHE_TS = 0;
const MEM_TTL_MS = 60_000;

// ---------- Helpers ----------

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeUrl(url = '') {
  const trimmed = String(url).trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return '';
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function htmlResponse(html, status = 200, cacheSeconds = 0) {
  const headers = { 'Content-Type': 'text/html; charset=utf-8' };
  if (cacheSeconds > 0) {
    headers['Cache-Control'] = `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`;
  }
  return new Response(html, { status, headers });
}

// ---------- Auth (HMAC-SHA256 Cookie) ----------

async function signToken(payload, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  const b64Sig = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return `${btoa(payload)}.${b64Sig}`;
}

async function verifyToken(token, secret) {
  if (!token || !token.includes('.')) return false;
  const [b64Payload] = token.split('.');
  try {
    const payload = atob(b64Payload);
    const data = JSON.parse(payload);
    if (!data.exp || Date.now() > data.exp) return false;
    return (await signToken(payload, secret)) === token;
  } catch {
    return false;
  }
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get('Cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(name + '=')) {
      return decodeURIComponent(trimmed.slice(name.length + 1));
    }
  }
  return null;
}

function getAdminSecret(env) {
  return env.ADMIN_PASSWORD || 'admin123';
}

async function isAuthenticated(request, env) {
  return verifyToken(getCookie(request, 'blog_session'), getAdminSecret(env));
}

// ---------- Single-Key KV Storage (1 KV read total instead of 3+) ----------

async function loadSiteData(env, bypassCache = false) {
  if (!env.BLOG_KV) {
    return { settings: { ...DEFAULT_SETTINGS, kvBound: false }, posts: [...DEFAULT_POSTS], images: [] };
  }
  if (!bypassCache && MEM_CACHE && Date.now() - MEM_CACHE_TS < MEM_TTL_MS) {
    return MEM_CACHE;
  }
  const raw = await env.BLOG_KV.get('site_data');
  let parsed = null;
  if (raw) {
    try { parsed = JSON.parse(raw); } catch {}
  }
  const data = {
    settings: { ...DEFAULT_SETTINGS, ...(parsed?.settings || {}), kvBound: true },
    posts: Array.isArray(parsed?.posts) ? parsed.posts : [...DEFAULT_POSTS],
    images: Array.isArray(parsed?.images) ? parsed.images : [],
  };
  MEM_CACHE = data;
  MEM_CACHE_TS = Date.now();
  return data;
}

async function saveSiteData(env, data) {
  MEM_CACHE = {
    settings: { ...DEFAULT_SETTINGS, ...data.settings, kvBound: Boolean(env.BLOG_KV) },
    posts: data.posts || [],
    images: (data.images || []).slice(0, 100),
  };
  MEM_CACHE_TS = Date.now();
  if (!env.BLOG_KV) return false;
  await env.BLOG_KV.put('site_data', JSON.stringify({
    settings: {
      siteTitle: String(MEM_CACHE.settings.siteTitle || DEFAULT_SETTINGS.siteTitle).slice(0, 80),
      siteSubtitle: String(MEM_CACHE.settings.siteSubtitle || '').slice(0, 160),
      authorName: String(MEM_CACHE.settings.authorName || DEFAULT_SETTINGS.authorName).slice(0, 50),
      accentColor: /^#[0-9a-fA-F]{6}$/.test(MEM_CACHE.settings.accentColor) ? MEM_CACHE.settings.accentColor : DEFAULT_SETTINGS.accentColor,
      footerText: String(MEM_CACHE.settings.footerText || DEFAULT_SETTINGS.footerText).slice(0, 120),
    },
    posts: MEM_CACHE.posts,
    images: MEM_CACHE.images,
  }));
  return true;
}

// ---------- Markdown Renderer ----------

function renderMarkdown(md = '') {
  let html = escapeHtml(md);
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => `<pre class="md-pre"><code>${code.trim()}</code></pre>`);
  html = html.replace(/`([^`\n]+)`/g, '<code class="md-code">$1</code>');
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
    const safe = sanitizeUrl(url.replace(/&amp;/g, '&'));
    if (!safe) return '<span>[无效图片链接]</span>';
    return `<figure class="md-figure"><img src="${escapeHtml(safe)}" alt="${alt}" loading="lazy" />${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`;
  });
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, url) => {
    const safe = sanitizeUrl(url.replace(/&amp;/g, '&'));
    return safe ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text;
  });
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');
  html = html.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/^(?:- |\* )(.+)$/gm, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`);
  return html.split(/\n{2,}/).map((b) => {
    const t = b.trim();
    if (!t) return '';
    return /^<(h[1-3]|ul|pre|blockquote|figure)/.test(t) ? t : `<p>${t.replace(/\n/g, '<br>')}</p>`;
  }).join('\n');
}

// ---------- Official Google Material Design Lite (MDL) Template Shell ----------

const MDL_HEAD = (title, accent = '#4F63FF') => `
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <!-- Google Official Material Design Lite (MD1/MD2 Classic Flat Template) -->
  <link rel="stylesheet" href="https://fonts.googleapis.com/icon?family=Material+Icons" />
  <link rel="stylesheet" href="https://code.getmdl.io/1.3.0/material.indigo-pink.min.css" />
  <script defer src="https://code.getmdl.io/1.3.0/material.min.js"></script>
  <style>
    :root { --primary: ${accent}; }
    body { background: #F5F6F8; color: #202124; }
    .mdl-layout__header { background: #FFFFFF !important; color: #202124 !important; border-top: 3px solid var(--primary); border-bottom: 1px solid #E0E0E0; box-shadow: none !important; }
    .mdl-layout__drawer-button { color: #202124 !important; }
    .mdl-layout-title { font-weight: 500; font-size: 18px; }
    .mdl-layout__header-row .mdl-navigation__link { color: var(--primary) !important; font-weight: 500; }
    .mdl-layout__drawer { border-right: none; }
    .mdl-layout__drawer .mdl-layout-title { background: var(--primary); color: #fff; padding: 36px 24px 18px; line-height: 1.3; font-size: 20px; }
    .mdl-layout__drawer .mdl-navigation .mdl-navigation__link { display: flex; align-items: center; gap: 18px; color: #202124; font-weight: 500; }
    .mdl-layout__drawer .mdl-navigation .mdl-navigation__link .material-icons { color: #5F6368; }
    .mdl-card { width: 100%; min-height: auto; border: 1px solid #E0E0E0; box-shadow: none !important; border-radius: 6px; }
    .page-wrap { max-width: 920px; margin: 0 auto; padding: 20px 16px 64px; }
    .btn-outline-mdl { border: 1px solid var(--primary) !important; color: var(--primary) !important; background: #fff !important; text-transform: none !important; }
    .btn-coral-mdl { background: #F27474 !important; color: #fff !important; text-transform: none !important; }
    .btn-primary-mdl { background: var(--primary) !important; color: #fff !important; text-transform: none !important; }
    .dashed-empty { border: 2px dashed #D5D7DB; border-radius: 6px; padding: 48px 20px; text-align: center; color: #5F6368; background: #FFFFFF; font-size: 15px; }
    .icon-tabs { display: flex; border-bottom: 1px solid #E0E0E0; background: #fff; border-radius: 6px 6px 0 0; margin-bottom: 16px; overflow-x: auto; }
    .icon-tab { flex: 1; min-width: 68px; border: none; background: transparent; padding: 10px 6px; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 4px; color: #5F6368; font-size: 12px; border-bottom: 2px solid transparent; }
    .icon-tab.active { color: var(--primary); border-bottom-color: var(--primary); font-weight: 500; }
    .md-pre { background: #202124; color: #F8F9FA; padding: 14px; border-radius: 4px; overflow-x: auto; font-size: 13px; }
    .md-code { background: #F1F3F4; padding: 2px 5px; border-radius: 3px; color: #D93025; }
    .md-figure { margin: 16px 0; text-align: center; }
    .md-figure img { max-width: 100%; border-radius: 4px; border: 1px solid #E0E0E0; }
    .md-figure figcaption { font-size: 12px; color: #5F6368; margin-top: 6px; }
    .post-cover { width: 100%; height: 210px; object-fit: cover; display: block; background: #eee; }
    .tag-chip { display: inline-block; background: #EEF2FF; color: var(--primary); padding: 2px 8px; border-radius: 4px; font-size: 12px; margin-right: 6px; text-decoration: none; }
    .input, .textarea, .select { width: 100%; padding: 8px 10px; border: 1px solid #DADCE0; border-radius: 4px; font-size: 14px; box-sizing: border-box; font-family: inherit; }
    .input:focus, .textarea:focus, .select:focus { outline: none; border-color: var(--primary); }
    .label { display: block; font-size: 13px; color: #5F6368; margin: 10px 0 4px; font-weight: 500; }
  </style>
`;

// ---------- Public Blog View ----------

function renderPublicBlogPage(data, activeTag = '', activePost = null) {
  const { settings, posts } = data;
  const published = posts
    .filter((p) => p.status === 'published')
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const allTags = Array.from(new Set(published.flatMap((p) => p.tags || [])));
  const filtered = activeTag ? published.filter((p) => (p.tags || []).includes(activeTag)) : published;

  const mainHtml = activePost
    ? `
      <div class="mdl-card mdl-card__supporting-text" style="padding:24px;">
        <a href="/" style="color:var(--primary);text-decoration:none;display:inline-flex;align-items:center;gap:4px;margin-bottom:14px;">
          <i class="material-icons" style="font-size:18px;">arrow_back</i> 返回文章列表
        </a>
        ${activePost.coverUrl ? `<img src="${escapeHtml(sanitizeUrl(activePost.coverUrl))}" style="width:100%;max-height:360px;object-fit:cover;border-radius:4px;margin-bottom:16px;" />` : ''}
        <h2 style="margin:0 0 10px;font-size:24px;font-weight:500;">${escapeHtml(activePost.title)}</h2>
        <div style="color:#5F6368;font-size:13px;margin-bottom:18px;">
          ${escapeHtml(settings.authorName)} · ${new Date(activePost.createdAt).toLocaleDateString('zh-CN')}
          ${(activePost.tags || []).map((t) => `<a class="tag-chip" href="/?tag=${encodeURIComponent(t)}">#${escapeHtml(t)}</a>`).join('')}
        </div>
        <div style="line-height:1.8;font-size:15px;">${renderMarkdown(activePost.content)}</div>
      </div>`
    : `
      <div class="mdl-card" style="padding:20px 24px;margin-bottom:16px;">
        <h4 style="margin:0 0 6px;font-weight:500;">${escapeHtml(settings.siteTitle)}</h4>
        <div style="color:#5F6368;font-size:14px;">${escapeHtml(settings.siteSubtitle)}</div>
        ${allTags.length ? `<div style="margin-top:12px;">
          <a href="/" class="tag-chip" style="${!activeTag ? 'background:var(--primary);color:#fff;' : ''}">全部 (${published.length})</a>
          ${allTags.map((t) => `<a href="/?tag=${encodeURIComponent(t)}" class="tag-chip" style="${activeTag === t ? 'background:var(--primary);color:#fff;' : ''}">#${escapeHtml(t)}</a>`).join('')}
        </div>` : ''}
      </div>
      ${filtered.length ? filtered.map((p) => `
        <a href="/post/${encodeURIComponent(p.slug || p.id)}" style="text-decoration:none;color:inherit;display:block;margin-bottom:14px;">
          <div class="mdl-card">
            ${p.coverUrl ? `<img class="post-cover" src="${escapeHtml(sanitizeUrl(p.coverUrl))}" loading="lazy" />` : ''}
            <div style="padding:16px 20px;">
              <h5 style="margin:0 0 6px;font-size:18px;font-weight:500;color:#202124;">${escapeHtml(p.title)}</h5>
              <p style="margin:0 0 10px;color:#5F6368;font-size:14px;line-height:1.6;">${escapeHtml(p.content.replace(/[#>*`!\[\]()]/g, '').slice(0, 120))}...</p>
              <div style="font-size:12px;color:#5F6368;">${new Date(p.createdAt).toLocaleDateString('zh-CN')} &nbsp; ${(p.tags || []).map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`).join('')}</div>
            </div>
          </div>
        </a>`).join('') : `<div class="dashed-empty">暂无已发布文章，前往 <a href="/admin">控制台</a> 创建第一篇。</div>`}
    `;

  return htmlResponse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>${MDL_HEAD((activePost ? `${escapeHtml(activePost.title)} - ` : '') + escapeHtml(settings.siteTitle), settings.accentColor)}</head>
<body>
  <div class="mdl-layout mdl-js-layout mdl-layout--fixed-header">
    <header class="mdl-layout__header">
      <div class="mdl-layout__header-row">
        <span class="mdl-layout-title">${escapeHtml(settings.siteTitle)}</span>
        <div class="mdl-layout-spacer"></div>
        <nav class="mdl-navigation">
          <a class="mdl-navigation__link" href="/admin">控制台</a>
        </nav>
      </div>
    </header>
    <div class="mdl-layout__drawer">
      <span class="mdl-layout-title">BLOG 4.0</span>
      <nav class="mdl-navigation">
        <a class="mdl-navigation__link" href="/"><i class="material-icons">home</i>主页</a>
        <a class="mdl-navigation__link" href="/admin"><i class="material-icons">dashboard</i>控制台</a>
      </nav>
    </div>
    <main class="mdl-layout__content">
      <div class="page-wrap">${mainHtml}</div>
      <footer style="text-align:center;color:#5F6368;font-size:12px;padding:16px;">${escapeHtml(settings.footerText)}</footer>
    </main>
  </div>
</body>
</html>`, 200, 30);
}

// ---------- Admin Login View ----------

function renderLoginPage(settings, errorMsg = '') {
  return htmlResponse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>${MDL_HEAD(`登录控制台 - ${escapeHtml(settings.siteTitle)}`, settings.accentColor)}</head>
<body>
  <div class="mdl-layout mdl-js-layout mdl-layout--fixed-header">
    <header class="mdl-layout__header">
      <div class="mdl-layout__header-row">
        <span class="mdl-layout-title">${escapeHtml(settings.siteTitle)} · 控制台</span>
        <div class="mdl-layout-spacer"></div>
        <nav class="mdl-navigation"><a class="mdl-navigation__link" href="/">← 返回博客</a></nav>
      </div>
    </header>
    <main class="mdl-layout__content">
      <div class="page-wrap" style="max-width:400px;padding-top:60px;">
        <form class="mdl-card" method="POST" action="/admin/login" style="padding:24px;">
          <h5 style="margin:0 0 6px;font-weight:500;">管理员登录</h5>
          <p style="margin:0 0 18px;color:#5F6368;font-size:13px;">请输入 ADMIN_PASSWORD（默认: admin123）</p>
          ${errorMsg ? `<div style="color:#EA5455;font-size:13px;margin-bottom:10px;">${escapeHtml(errorMsg)}</div>` : ''}
          <label class="label">管理密码</label>
          <input class="input" name="password" type="password" required autofocus placeholder="输入密码..." style="margin-bottom:16px;" />
          <button type="submit" class="mdl-button mdl-js-button mdl-button--raised btn-primary-mdl" style="width:100%;">进入控制台</button>
        </form>
      </div>
    </main>
  </div>
</body>
</html>`);
}

// ---------- Admin Console (SSR-Embedded Data = 0 Extra Initial API Requests!) ----------

function renderAdminConsole(data) {
  const safeState = JSON.stringify(data).replace(/</g, '\\u003c');
  return htmlResponse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>${MDL_HEAD(`控制台 - ${escapeHtml(data.settings.siteTitle)}`, data.settings.accentColor)}</head>
<body>
  <div class="mdl-layout mdl-js-layout mdl-layout--fixed-header">
    <header class="mdl-layout__header">
      <div class="mdl-layout__header-row">
        <span class="mdl-layout-title">${escapeHtml(data.settings.siteTitle)}</span>
        <div class="mdl-layout-spacer"></div>
        <nav class="mdl-navigation">
          <a class="mdl-navigation__link" href="/" style="display:flex;align-items:center;gap:4px;">
            <i class="material-icons" style="font-size:18px;">arrow_back</i>返回博客
          </a>
        </nav>
      </div>
    </header>
    <div class="mdl-layout__drawer">
      <span class="mdl-layout-title">BLOG 4.0</span>
      <nav class="mdl-navigation">
        <a class="mdl-navigation__link" href="/"><i class="material-icons">home</i>主页</a>
        <a class="mdl-navigation__link" href="javascript:void(0)" onclick="switchTab('posts');closeDrawer()"><i class="material-icons">dashboard</i>控制台</a>
        <a class="mdl-navigation__link" href="javascript:void(0)" onclick="openEditor();closeDrawer()"><i class="material-icons">code</i>写文章</a>
        <form method="POST" action="/admin/logout" style="margin:0;">
          <button type="submit" class="mdl-navigation__link" style="width:100%;border:none;background:none;cursor:pointer;text-align:left;padding:16px 40px;">
            <i class="material-icons">logout</i>登出
          </button>
        </form>
      </nav>
    </div>

    <main class="mdl-layout__content">
      <div class="page-wrap">
        <div id="kvNotice" style="display:${data.settings.kvBound ? 'none' : 'block'};background:#FFF8E1;border:1px solid #FFE082;color:#795548;padding:10px 14px;border-radius:4px;font-size:13px;margin-bottom:14px;">
          提示：当前未绑定 <code>BLOG_KV</code>，处于演示模式。请在 Cloudflare Worker 设置中绑定名为 <code>BLOG_KV</code> 的 KV 命名空间以永久保存。
        </div>

        <h4 style="margin:0 0 8px;font-weight:400;color:#202124;">欢迎使用博客控制台！</h4>
        <div id="welcomeMeta" style="font-size:14px;color:#5F6368;margin-bottom:16px;"></div>

        <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:20px;">
          <button class="mdl-button mdl-js-button btn-outline-mdl" onclick="openEditor()">+ 新建文章</button>
          <button class="mdl-button mdl-js-button mdl-button--raised btn-coral-mdl" onclick="openImgModal(false)">
            <i class="material-icons" style="font-size:16px;vertical-align:middle;margin-right:4px;">image</i>添加外链图片
          </button>
          <button class="mdl-button mdl-js-button btn-outline-mdl" onclick="switchTab('settings')">站点设置</button>
        </div>

        <div class="icon-tabs">
          <button class="icon-tab active" data-tab="posts" onclick="switchTab('posts')"><i class="material-icons">article</i>文章</button>
          <button class="icon-tab" data-tab="drafts" onclick="switchTab('drafts')"><i class="material-icons">edit_note</i>草稿</button>
          <button class="icon-tab" data-tab="images" onclick="switchTab('images')"><i class="material-icons">photo_library</i>图库</button>
          <button class="icon-tab" data-tab="settings" onclick="switchTab('settings')"><i class="material-icons">settings</i>设置</button>
          <button class="icon-tab" data-tab="editor" onclick="openEditor()"><i class="material-icons">add_box</i>写作</button>
        </div>

        <div id="tabContent"></div>
      </div>
    </main>
  </div>

  <!-- Insert External Image Modal -->
  <div id="imgModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.42);z-index:999;align-items:center;justify-content:center;padding:16px;">
    <div class="mdl-card" style="max-width:440px;padding:20px;">
      <h5 style="margin:0 0 12px;font-weight:500;">插入外链图片</h5>
      <label class="label">图片链接 URL (https://...)</label>
      <input class="input" id="imgUrlInput" placeholder="https://example.com/photo.jpg" oninput="previewModalImg()" />
      <label class="label">图片描述 (Alt)</label>
      <input class="input" id="imgAltInput" placeholder="例如：工作台示例" />
      <div id="imgModalPreview" style="border:1px dashed #DADCE0;min-height:110px;display:flex;align-items:center;justify-content:center;margin:12px 0;color:#5F6368;font-size:13px;overflow:hidden;">输入链接实时预览</div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button class="mdl-button mdl-js-button" onclick="closeImgModal()">取消</button>
        <button class="mdl-button mdl-js-button mdl-button--raised btn-primary-mdl" id="imgModalConfirmBtn" onclick="confirmImgModal()">插入图片</button>
      </div>
    </div>
  </div>

  <div id="toast" style="display:none;position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#323232;color:#fff;padding:10px 18px;border-radius:4px;font-size:13px;z-index:1000;"></div>

  <script>
    // Initial data SSR-embedded directly in HTML (0 extra fetch requests on page load!)
    const state = { ...${safeState}, tab: 'posts', editingPost: null, insertToEditor: true };

    function esc(s = '') { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
    function showToast(msg) { const el = document.getElementById('toast'); el.textContent = msg; el.style.display = 'block'; setTimeout(() => el.style.display = 'none', 2200); }
    function closeDrawer() { const d = document.querySelector('.mdl-layout'); if (d && d.MaterialLayout) d.MaterialLayout.toggleDrawer(); }

    function updateMeta() {
      const pub = state.posts.filter(p => p.status === 'published').length;
      const draft = state.posts.length - pub;
      document.getElementById('welcomeMeta').innerHTML = \`站点: <strong>\${esc(state.settings.siteTitle)}</strong> | 已发布: \${pub} 篇 | 草稿: \${draft} 篇 | 图库: \${state.images.length} 张\`;
    }

    function switchTab(tab) {
      state.tab = tab;
      document.querySelectorAll('.icon-tab').forEach(el => el.classList.toggle('active', el.dataset.tab === tab));
      renderTab();
    }

    function renderTab() {
      updateMeta();
      const box = document.getElementById('tabContent');
      if (state.tab === 'posts' || state.tab === 'drafts') {
        const list = state.posts.filter(p => state.tab === 'posts' ? p.status === 'published' : p.status !== 'published');
        if (!list.length) { box.innerHTML = \`<div class="dashed-empty">\${state.tab === 'posts' ? '暂无已发布文章，点击上方「+ 新建文章」开始创作。' : '暂无草稿文章。'}</div>\`; return; }
        box.innerHTML = list.map(p => \`
          <div class="mdl-card" style="padding:16px 20px;margin-bottom:10px;display:flex;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
            <div>
              <div style="font-size:16px;font-weight:500;margin-bottom:4px;">\${esc(p.title)}</div>
              <div style="font-size:12px;color:#5F6368;">\${p.status === 'published' ? '已发布' : '草稿'} · \${new Date(p.createdAt).toLocaleDateString('zh-CN')} \${(p.tags||[]).map(t=>'#'+esc(t)).join(' ')}</div>
            </div>
            <div style="display:flex;gap:6px;">
              <a class="mdl-button mdl-js-button" href="/post/\${encodeURIComponent(p.slug || p.id)}" target="_blank">查看</a>
              <button class="mdl-button mdl-js-button btn-outline-mdl" onclick="editPost('\${esc(p.id)}')">编辑</button>
              <button class="mdl-button mdl-js-button" style="color:#EA5455;" onclick="deletePost('\${esc(p.id)}')">删除</button>
            </div>
          </div>\`).join('');
      } else if (state.tab === 'images') {
        if (!state.images.length) { box.innerHTML = '<div class="dashed-empty">暂无外链图片，点击上方「添加外链图片」添加。</div>'; return; }
        box.innerHTML = \`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;">\${state.images.map((img, i) => \`
          <div class="mdl-card" style="overflow:hidden;">
            <img src="\${esc(img.url)}" style="width:100%;height:120px;object-fit:cover;background:#eee;" />
            <div style="padding:8px;font-size:12px;">
              <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:6px;">\${esc(img.alt)}</div>
              <div style="display:flex;gap:4px;">
                <button class="mdl-button mdl-js-button btn-outline-mdl" style="flex:1;padding:0;min-width:0;" onclick="copyMd(\${i})">复制MD</button>
                <button class="mdl-button mdl-js-button" style="color:#EA5455;min-width:0;padding:0 8px;" onclick="removeImage(\${i})">删</button>
              </div>
            </div>
          </div>\`).join('')}</div>\`;
      } else if (state.tab === 'settings') {
        const s = state.settings;
        box.innerHTML = \`<div class="mdl-card" style="padding:20px;">
          <label class="label">博客标题</label><input class="input" id="setTitle" value="\${esc(s.siteTitle)}" />
          <label class="label">作者名称</label><input class="input" id="setAuthor" value="\${esc(s.authorName)}" />
          <label class="label">副标题</label><input class="input" id="setSub" value="\${esc(s.siteSubtitle)}" />
          <label class="label">主题色 (Hex)</label><input class="input" id="setColor" value="\${esc(s.accentColor)}" />
          <label class="label">页脚文字</label><input class="input" id="setFooter" value="\${esc(s.footerText)}" />
          <div style="margin-top:16px;"><button class="mdl-button mdl-js-button mdl-button--raised btn-primary-mdl" onclick="saveSettings()">保存设置</button></div>
        </div>\`;
      } else if (state.tab === 'editor') {
        const p = state.editingPost || { id:'', title:'', slug:'', tags:[], status:'published', coverUrl:'', content:'' };
        box.innerHTML = \`<div class="mdl-card" style="padding:20px;">
          <label class="label">文章标题</label><input class="input" id="edTitle" value="\${esc(p.title)}" />
          <label class="label">URL 别名 (Slug)</label><input class="input" id="edSlug" value="\${esc(p.slug)}" placeholder="留空自动生成" />
          <label class="label">标签 (逗号分隔)</label><input class="input" id="edTags" value="\${esc((p.tags||[]).join(', '))}" />
          <label class="label">封面图链接 (选填)</label><input class="input" id="edCover" value="\${esc(p.coverUrl||'')}" placeholder="https://..." />
          <label class="label">状态</label>
          <select class="select" id="edStatus"><option value="published" \${p.status==='published'?'selected':''}>立即发布</option><option value="draft" \${p.status!=='published'?'selected':''}>存为草稿</option></select>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:14px;padding:8px;background:#F8F9FA;border:1px solid #DADCE0;border-bottom:none;">
            <button type="button" class="mdl-button mdl-js-button" style="min-width:0;padding:0 8px;height:30px;line-height:30px;" onclick="wrapText('**','**')">B</button>
            <button type="button" class="mdl-button mdl-js-button" style="min-width:0;padding:0 8px;height:30px;line-height:30px;" onclick="wrapText('### ','')">H3</button>
            <button type="button" class="mdl-button mdl-js-button" style="min-width:0;padding:0 8px;height:30px;line-height:30px;" onclick="wrapText('[文字](',')')">链接</button>
            <button type="button" class="mdl-button mdl-js-button btn-outline-mdl" style="min-width:0;padding:0 10px;height:30px;line-height:28px;" onclick="openImgModal(true)">+ 插入图片链接</button>
          </div>
          <textarea class="textarea" id="edContent" style="min-height:280px;border-radius:0 0 4px 4px;font-family:monospace;">\${esc(p.content)}</textarea>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
            <button class="mdl-button mdl-js-button" onclick="switchTab('posts')">取消</button>
            <button class="mdl-button mdl-js-button mdl-button--raised btn-primary-mdl" onclick="savePost()">保存文章</button>
          </div>
        </div>\`;
      }
    }

    function openEditor(post = null) { state.editingPost = post; switchTab('editor'); }
    function editPost(id) { const f = state.posts.find(p => p.id === id); if (f) openEditor(f); }
    function wrapText(b, a) { const ta = document.getElementById('edContent'); const s = ta.selectionStart, e = ta.selectionEnd; ta.value = ta.value.slice(0,s) + b + ta.value.slice(s,e) + a + ta.value.slice(e); ta.focus(); }
    function openImgModal(toEd) { state.insertToEditor = toEd; document.getElementById('imgUrlInput').value=''; document.getElementById('imgAltInput').value=''; document.getElementById('imgModalPreview').innerHTML='输入链接实时预览'; document.getElementById('imgModal').style.display='flex'; }
    function closeImgModal() { document.getElementById('imgModal').style.display='none'; }
    function previewModalImg() { const u = document.getElementById('imgUrlInput').value.trim(); const box = document.getElementById('imgModalPreview'); box.innerHTML = /^https?:\\/\\//i.test(u) ? \`<img src="\${esc(u)}" style="max-width:100%;max-height:180px;" />\` : '请输入有效 URL'; }
    function copyMd(i) { const img = state.images[i]; if (img) { navigator.clipboard.writeText(\`![\${img.alt}](\${img.url})\`); showToast('已复制 Markdown'); } }

    // Single atomic mutation API call (updates state locally without extra reload fetch!)
    async function syncSave(action, payload) {
      const res = await fetch('/api/admin/action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      });
      if (res.status === 401) { location.href = '/admin'; return null; }
      const json = await res.json();
      if (json.ok) { state.settings = json.data.settings; state.posts = json.data.posts; state.images = json.data.images; }
      return json;
    }

    async function confirmImgModal() {
      const url = document.getElementById('imgUrlInput').value.trim();
      const alt = document.getElementById('imgAltInput').value.trim() || '图片';
      if (!/^https?:\\/\\//i.test(url)) return showToast('请输入有效图片 URL');
      if (state.insertToEditor) {
        const ta = document.getElementById('edContent');
        if (ta) { const pos = ta.selectionStart || ta.value.length; ta.value = ta.value.slice(0,pos) + \`\\n![\${alt}](\${url})\\n\` + ta.value.slice(pos); }
      }
      await syncSave('add_image', { url, alt });
      closeImgModal(); updateMeta();
      showToast(state.insertToEditor ? '已插入并存入图库' : '已存入图库');
      if (!state.insertToEditor && state.tab === 'images') renderTab();
    }

    async function removeImage(index) { await syncSave('delete_image', { index }); renderTab(); showToast('已删除'); }
    async function savePost() {
      const title = document.getElementById('edTitle').value.trim();
      if (!title) return showToast('请填写标题');
      const payload = {
        id: state.editingPost?.id || '',
        title,
        slug: document.getElementById('edSlug').value.trim(),
        tags: document.getElementById('edTags').value.split(/[,，]/).map(s=>s.trim()).filter(Boolean),
        coverUrl: document.getElementById('edCover').value.trim(),
        status: document.getElementById('edStatus').value,
        content: document.getElementById('edContent').value,
      };
      const r = await syncSave('save_post', payload);
      state.editingPost = null;
      switchTab(payload.status === 'published' ? 'posts' : 'drafts');
      showToast(r?.kvSaved ? '已保存至 KV' : '演示模式：未绑定 KV');
    }
    async function deletePost(id) { if (!confirm('确定删除？')) return; await syncSave('delete_post', { id }); renderTab(); showToast('已删除'); }
    async function saveSettings() {
      await syncSave('save_settings', {
        siteTitle: document.getElementById('setTitle').value.trim(),
        authorName: document.getElementById('setAuthor').value.trim(),
        siteSubtitle: document.getElementById('setSub').value.trim(),
        accentColor: document.getElementById('setColor').value.trim(),
        footerText: document.getElementById('setFooter').value.trim(),
      });
      showToast('已保存');
      setTimeout(() => location.reload(), 400);
    }

    renderTab();
  </script>
</body>
</html>`);
}

// ---------- Main Worker Router ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/' && request.method === 'GET') {
      return renderPublicBlogPage(await loadSiteData(env), url.searchParams.get('tag') || '', null);
    }

    if (path.startsWith('/post/') && request.method === 'GET') {
      const slugOrId = decodeURIComponent(path.slice(6));
      const data = await loadSiteData(env);
      const found = data.posts.find((p) => p.slug === slugOrId || p.id === slugOrId);
      return found ? renderPublicBlogPage(data, '', found) : new Response('文章不存在', { status: 404 });
    }

    if (path === '/admin/login' && request.method === 'POST') {
      const form = await request.formData();
      const data = await loadSiteData(env);
      if (String(form.get('password') || '') !== getAdminSecret(env)) {
        return renderLoginPage(data.settings, '密码错误，请重试');
      }
      const token = await signToken(JSON.stringify({ exp: Date.now() + 7 * 86400_000 }), getAdminSecret(env));
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/admin',
          'Set-Cookie': `blog_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
        },
      });
    }

    if (path === '/admin/logout' && request.method === 'POST') {
      return new Response(null, { status: 302, headers: { Location: '/admin', 'Set-Cookie': 'blog_session=; Path=/; HttpOnly; Max-Age=0' } });
    }

    if (path === '/admin' && request.method === 'GET') {
      const data = await loadSiteData(env, true);
      return (await isAuthenticated(request, env)) ? renderAdminConsole(data) : renderLoginPage(data.settings);
    }

    // Single unified write endpoint (replaces 5 separate endpoints)
    if (path === '/api/admin/action' && request.method === 'POST') {
      if (!(await isAuthenticated(request, env))) return jsonResponse({ error: 'Unauthorized' }, 401);
      const { action, payload = {} } = await request.json();
      const data = await loadSiteData(env, true);

      if (action === 'save_post') {
        const now = new Date().toISOString();
        const id = payload.id || 'post-' + Date.now();
        const slug = (payload.slug || payload.title || id).toLowerCase().replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '') || id;
        const rec = {
          id,
          title: String(payload.title || '').slice(0, 120),
          slug,
          tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 10) : [],
          status: payload.status === 'draft' ? 'draft' : 'published',
          coverUrl: sanitizeUrl(payload.coverUrl || ''),
          content: String(payload.content || ''),
          createdAt: payload.id ? (data.posts.find((p) => p.id === payload.id)?.createdAt || now) : now,
          updatedAt: now,
        };
        const idx = data.posts.findIndex((p) => p.id === id);
        if (idx >= 0) data.posts[idx] = rec; else data.posts.unshift(rec);
      } else if (action === 'delete_post') {
        data.posts = data.posts.filter((p) => p.id !== payload.id);
      } else if (action === 'add_image') {
        const cleanUrl = sanitizeUrl(payload.url);
        if (cleanUrl && !data.images.some((i) => i.url === cleanUrl)) {
          data.images.unshift({ url: cleanUrl, alt: String(payload.alt || '图片').slice(0, 80) });
        }
      } else if (action === 'delete_image') {
        const i = Number(payload.index);
        if (!Number.isNaN(i) && i >= 0 && i < data.images.length) data.images.splice(i, 1);
      } else if (action === 'save_settings') {
        data.settings = { ...data.settings, ...payload };
      } else {
        return jsonResponse({ error: 'Unknown action' }, 400);
      }

      const kvSaved = await saveSiteData(env, data);
      return jsonResponse({ ok: true, kvSaved, data: MEM_CACHE });
    }

    return new Response('Not Found', { status: 404 });
  },
};
