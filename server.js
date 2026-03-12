const express = require('express');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DOWNLOADS_DIR = path.join(__dirname, 'downloads');
if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

// Cookie 文件路径 (用于 Instagram 等需要登录的平台)
const COOKIES_FILE = path.join(__dirname, 'cookies.txt');

// ==================== 代理自动检测 ====================
let detectedProxy = null;

async function checkPort(host, port, timeout = 800) {
  return new Promise(resolve => {
    const socket = require('net').createConnection({ host, port });
    socket.setTimeout(timeout);
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => { socket.destroy(); resolve(false); });
  });
}

async function detectProxy() {
  // 1. 检查环境变量
  const envProxy = process.env.HTTP_PROXY || process.env.http_proxy ||
                   process.env.HTTPS_PROXY || process.env.https_proxy ||
                   process.env.ALL_PROXY || process.env.all_proxy;
  if (envProxy) {
    console.log(`[代理] 从环境变量检测到代理: ${envProxy}`);
    return envProxy;
  }

  // 2. 检查 Windows 系统代理
  try {
    const result = execSync(
      'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyEnable',
      { encoding: 'utf-8', timeout: 3000 }
    );
    if (result.includes('0x1')) {
      const serverResult = execSync(
        'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer',
        { encoding: 'utf-8', timeout: 3000 }
      );
      const match = serverResult.match(/ProxyServer\s+REG_SZ\s+(.+)/);
      if (match) {
        const proxy = `http://${match[1].trim()}`;
        console.log(`[代理] 从系统设置检测到代理: ${proxy}`);
        return proxy;
      }
    }
  } catch (e) { /* Windows 系统代理检测失败，继续尝试端口扫描 */ }

  // 3. 扫描常用代理端口
  const proxyPorts = [
    { port: 7890, name: 'Clash' },
    { port: 7897, name: 'Clash Verge' },
    { port: 7891, name: 'Clash' },
    { port: 10809, name: 'V2Ray' },
    { port: 10808, name: 'V2Ray' },
    { port: 1080, name: 'SOCKS' },
    { port: 1087, name: 'Clash (macOS)' },
    { port: 8080, name: 'Common HTTP Proxy' },
    { port: 8118, name: 'Privoxy' },
    { port: 9090, name: 'Clash Dashboard' },
    { port: 2080, name: 'V2Ray Alt' },
    { port: 33210, name: 'Hiddify' },
    { port: 20171, name: 'V2Ray Alt' },
  ];

  for (const { port, name } of proxyPorts) {
    const open = await checkPort('127.0.0.1', port);
    if (open) {
      const proxy = `http://127.0.0.1:${port}`;
      console.log(`[代理] 扫描到活跃代理端口 ${port} (${name}): ${proxy}`);
      return proxy;
    }
  }

  console.log('[代理] 未检测到本地代理');
  return null;
}

// ==================== 平台识别 ====================
function detectPlatform(url) {
  if (/bilibili\.com|b23\.tv/i.test(url)) return 'bilibili';
  if (/douyin\.com|iesdouyin\.com/i.test(url)) return 'douyin';
  if (/youtube\.com|youtu\.be/i.test(url)) return 'youtube';
  if (/instagram\.com|instagr\.am/i.test(url)) return 'instagram';
  return null;
}

// 从文本中提取 URL
function extractUrl(text) {
  // 严格匹配标准 URL 字符 (ASCII可打印且无特殊全角符号)，防止含有中文(如 【)传给 yt-dlp 导致 python latin-1 解析报错
  const urlMatch = text.match(/https?:\/\/[A-Za-z0-9\-\.\_\~\:\/\?\#\[\]\@\!\$\&\'\(\)\*\+\,\;\=\%]+/);
  if (urlMatch) {
    return urlMatch[0];
  }
  return text.trim();
}

// ==================== HTTP 请求工具 ====================

// 通过代理建立 HTTPS CONNECT 隧道
function connectViaProxy(targetHost, targetPort, proxyUrl) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl);
    const req = http.request({
      host: proxy.hostname,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode === 200) {
        resolve(socket);
      } else {
        reject(new Error(`CONNECT failed: ${res.statusCode}`));
      }
    });
    req.on('error', reject);
    req.setTimeout(8000, () => { req.destroy(); reject(new Error('Proxy connect timeout')); });
    req.end();
  });
}

function httpGet(url, options = {}) {
  return new Promise(async (resolve, reject) => {
    try {
      const parsedUrl = new URL(url);
      const isHttps = parsedUrl.protocol === 'https:';
      const mod = isHttps ? https : http;
      const needsProxy = detectedProxy && /douyin\.com|iesdouyin\.com/i.test(parsedUrl.hostname);

      const reqOpts = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Referer': 'https://www.douyin.com/',
          ...options.headers
        },
        timeout: 10000,
        rejectUnauthorized: false,
      };

      // 如果需要代理且是 HTTPS，通过 CONNECT 隧道
      if (needsProxy && isHttps) {
        try {
          const socket = await connectViaProxy(parsedUrl.hostname, parsedUrl.port || 443, detectedProxy);
          reqOpts.socket = socket;
          reqOpts.agent = new https.Agent({ socket, rejectUnauthorized: false });
          delete reqOpts.hostname;
          delete reqOpts.port;
        } catch (proxyErr) {
          console.log(`[代理隧道] 失败: ${proxyErr.message}，尝试直连`);
        }
      }

      const req = mod.request(reqOpts, (res) => {
        if (options.maxRedirects === 0) {
          resolve({ statusCode: res.statusCode, headers: res.headers, body: '' });
          req.destroy();
          return;
        }
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          let nextUrl = res.headers.location;
          if (nextUrl.startsWith('/')) {
            nextUrl = `${parsedUrl.protocol}//${parsedUrl.host}${nextUrl}`;
          }
          resolve(httpGet(nextUrl, options));
          return;
        }
        let data = '';
        res.setEncoding('utf-8');
        res.on('data', chunk => data += chunk);
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: data }));
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
      req.end();
    } catch (err) {
      reject(err);
    }
  });
}

async function parseDouyin(shareText) {
  const url = extractUrl(shareText);
  console.log(`[抖音] 解析链接: ${url}`);

  // 方式1: 先尝试通过直接HTTP请求解析
  try {
    const info = await parseDouyinDirect(url);
    if (info) return info;
  } catch (err) {
    console.log(`[抖音] 直接API解析失败: ${err.message}`);
  }

  // 方式2: 回退到 yt-dlp
  console.log(`[抖音] 回退到 yt-dlp 方式`);
  return await parseWithYtdlp(url, 'douyin');
}

async function parseDouyinDirect(url) {
  // 第一步: 跟随短链接重定向获取真实URL
  let realUrl = url;
  try {
    const res = await httpGet(url, { maxRedirects: 0 });
    if (res.headers.location) {
      realUrl = res.headers.location;
    }
  } catch (e) {
    try {
      const pageRes = await httpGet(url);
      const locMatch = pageRes.body.match(/video\/(\d+)/);
      if (locMatch) realUrl = `https://www.douyin.com/video/${locMatch[1]}`;
    } catch (e2) { /* ignore */ }
  }
  console.log(`[抖音] 真实链接: ${realUrl}`);

  // 提取视频 ID
  let videoId = null;
  const idMatch = realUrl.match(/\/video\/(\d+)/);
  if (idMatch) videoId = idMatch[1];
  if (!videoId) {
    const noteMatch = realUrl.match(/\/note\/(\d+)/);
    if (noteMatch) videoId = noteMatch[1];
  }
  if (!videoId) {
    try {
      const pageRes = await httpGet(url);
      const vidMatch = pageRes.body.match(/video\/(\d+)/);
      if (vidMatch) videoId = vidMatch[1];
    } catch (e) { /* ignore */ }
  }

  if (!videoId) {
    console.log('[抖音] 无法提取视频ID');
    return null;
  }
  console.log(`[抖音] 视频ID: ${videoId}`);

  // 第二步: 通过抖音Web API获取视频信息
  const apiUrl = `https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=${videoId}&aid=1128&version_name=23.5.0&device_platform=android&os_version=2333`;
  const apiRes = await httpGet(apiUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.douyin.com/',
      'Cookie': 'msToken=abcdefg',
    }
  });

  let videoInfo;
  try {
    const data = JSON.parse(apiRes.body);
    if (data.aweme_detail) {
      videoInfo = data.aweme_detail;
    } else {
      console.log('[抖音] API 返回数据无 aweme_detail');
      return null;
    }
  } catch (e) {
    console.log(`[抖音] API 数据解析失败: ${e.message}`);
    return null;
  }

  // 提取无水印视频链接
  const video = videoInfo.video;
  const title = videoInfo.desc || '抖音视频';
  const author = videoInfo.author?.nickname || '未知';
  const cover = video.cover?.url_list?.[0] || video.origin_cover?.url_list?.[0] || '';

  let videoUrl = '';
  let formats = [];

  if (video.play_addr?.url_list?.length > 0) {
    videoUrl = video.play_addr.url_list[0].replace('playwm', 'play');
    const width = video.play_addr.width || video.width || 720;
    const height = video.play_addr.height || video.height || 1280;
    formats.push({
      id: 'nowatermark',
      label: `${height}p (无水印)`,
      width, height, url: videoUrl, ext: 'mp4',
      filesize: video.play_addr.data_size || 0
    });
  }

  if (video.bit_rate && video.bit_rate.length > 0) {
    video.bit_rate.forEach((br, i) => {
      if (br.play_addr?.url_list?.length > 0) {
        const brUrl = br.play_addr.url_list[0].replace('playwm', 'play');
        const h = br.play_addr.height || br.gear_name?.replace('adapt_', '') || '未知';
        formats.push({
          id: `br_${i}`,
          label: `${h}p - ${br.gear_name || ''}`,
          width: br.play_addr.width || 0,
          height: typeof h === 'number' ? h : parseInt(h) || 0,
          url: brUrl, ext: 'mp4',
          filesize: br.play_addr.data_size || 0
        });
      }
    });
  }

  if (formats.length === 0 && videoUrl) {
    formats.push({ id: 'default', label: '默认清晰度 (无水印)', url: videoUrl, ext: 'mp4', filesize: 0 });
  }

  if (formats.length === 0) {
    console.log('[抖音] 无法提取视频格式');
    return null;
  }

  return {
    platform: 'douyin', title, author, cover,
    duration: video.duration ? Math.floor(video.duration / 1000) : 0,
    formats, videoUrl, directDownload: true
  };
}

// ==================== yt-dlp 通用解析 ====================
function getYtdlpProxy(platform) {
  if ((platform === 'youtube' || platform === 'instagram' || platform === 'douyin') && detectedProxy) {
    return ['--proxy', detectedProxy];
  }
  return [];
}

function getYtdlpCookies(platform) {
  if ((platform === 'instagram' || platform === 'bilibili') && fs.existsSync(COOKIES_FILE)) {
    console.log(`[Cookies] 使用 cookies.txt 用于 ${platform}`);
    return ['--cookies', COOKIES_FILE];
  }
  return [];
}

function getYtdlpHeaders(platform) {
  if (platform === 'bilibili') {
    return [
      '--add-header', 'Referer:https://www.bilibili.com',
      '--add-header', 'User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    ];
  }
  return [];
}

function parseWithYtdlp(url, platform) {
  return new Promise((resolve, reject) => {
    const args = [
      '--dump-json',
      '--no-warnings',
      '--no-playlist',
      '--no-check-certificates',
      ...getYtdlpProxy(platform),
      ...getYtdlpCookies(platform),
      ...getYtdlpHeaders(platform),
      url
    ];

    console.log(`[yt-dlp] 执行: yt-dlp ${args.join(' ')}`);
    const proc = spawn('yt-dlp', args, {
      timeout: 60000,
      env: { ...process.env }
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', d => stdout += d.toString());
    proc.stderr.on('data', d => stderr += d.toString());

    proc.on('close', code => {
      if (code !== 0) {
        console.error(`[yt-dlp] 错误: ${stderr}`);
        return reject(new Error(`yt-dlp 解析失败: ${stderr || '未知错误'}`));
      }
      try {
        const info = JSON.parse(stdout);
        const formats = [];
        const seen = new Set();

        // 筛选视频格式
        if (info.formats) {
          // 按分辨率分组，选最佳
          const byHeight = {};
          for (const f of info.formats) {
            if (!f.height || f.height < 240) continue;
            if (f.vcodec === 'none') continue;
            const key = f.height;
            if (!byHeight[key] || (f.tbr || 0) > (byHeight[key].tbr || 0)) {
              byHeight[key] = f;
            }
          }

          const heights = Object.keys(byHeight).map(Number).sort((a, b) => b - a);
          for (const h of heights) {
            const f = byHeight[h];
            formats.push({
              id: f.format_id,
              label: `${h}p${f.fps && f.fps > 30 ? ' ' + f.fps + 'fps' : ''} - ${f.ext}${f.filesize ? ' (' + formatSize(f.filesize) + ')' : ''}`,
              height: h,
              ext: f.ext || 'mp4',
              filesize: f.filesize || f.filesize_approx || 0,
              hasAudio: f.acodec !== 'none',
              formatNote: f.format_note || ''
            });
          }
        }

        // 添加"最佳"选项
        formats.unshift({
          id: 'bestvideo+bestaudio/best',
          label: '🌟 最佳质量 (自动合并音视频)',
          height: 9999,
          ext: 'mp4',
          filesize: 0,
          hasAudio: true,
          formatNote: 'best'
        });

        resolve({
          platform,
          title: info.title || '未知标题',
          author: info.uploader || info.channel || '未知',
          cover: info.thumbnail || '',
          duration: info.duration || 0,
          formats,
          directDownload: false
        });
      } catch (e) {
        reject(new Error(`解析 yt-dlp 输出失败: ${e.message}`));
      }
    });

    proc.on('error', err => {
      reject(new Error(`启动 yt-dlp 失败，请确认已安装: ${err.message}`));
    });
  });
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// ==================== 下载任务管理 ====================
const tasks = new Map();
const progressListeners = new Map();

function emitProgress(taskId, data) {
  const listeners = progressListeners.get(taskId) || [];
  listeners.forEach(res => {
    try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch (e) {}
  });
}

// ==================== API 路由 ====================

// 解析视频链接
app.post('/api/parse', async (req, res) => {
  try {
    let { url } = req.body;
    if (!url) return res.status(400).json({ error: '请提供视频链接' });

    // 从文本中提取URL
    const realUrl = extractUrl(url);
    const platform = detectPlatform(realUrl);
    if (!platform) {
      return res.status(400).json({ error: '不支持的平台，仅支持 Bilibili、抖音、YouTube、Instagram' });
    }

    console.log(`\n[解析] 平台: ${platform}, 链接: ${realUrl}`);

    let info;
    if (platform === 'douyin') {
      info = await parseDouyin(url); // 传原始文本以处理抖音分享格式
    } else {
      info = await parseWithYtdlp(realUrl, platform);
    }

    res.json({ success: true, data: info });
  } catch (err) {
    console.error('[解析错误]', err);
    res.status(500).json({ error: err.message || '解析失败' });
  }
});

// 启动下载
app.post('/api/download', async (req, res) => {
  try {
    const { url, formatId, platform, directDownload, videoUrl, savePath } = req.body;
    if (!url) return res.status(400).json({ error: '请提供视频链接' });

    const taskId = uuidv4();
    // 确保如果用户提供了路径，那么解析为绝对路径，如果没提供则使用默认下载文件夹
    const downloadDir = savePath ? path.resolve(savePath) : DOWNLOADS_DIR;

    // 确保下载目录存在
    if (!fs.existsSync(downloadDir)) {
      fs.mkdirSync(downloadDir, { recursive: true });
    }

    tasks.set(taskId, {
      id: taskId,
      status: 'downloading',
      progress: 0,
      filename: '',
      filepath: '',
      error: null,
      speed: '',
      eta: ''
    });

    res.json({ success: true, taskId });

    // 异步执行下载
    if (directDownload && videoUrl) {
      // 抖音直接下载
      downloadDirect(taskId, videoUrl, downloadDir, req.body.title || '抖音视频');
    } else {
      // yt-dlp 下载
      downloadWithYtdlp(taskId, extractUrl(url), formatId, platform || detectPlatform(extractUrl(url)), downloadDir);
    }
  } catch (err) {
    console.error('[下载错误]', err);
    res.status(500).json({ error: err.message });
  }
});

// 下载进度 SSE
app.get('/api/progress/:id', (req, res) => {
  const taskId = req.params.id;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });

  // 发送当前状态
  const task = tasks.get(taskId);
  if (task) {
    res.write(`data: ${JSON.stringify(task)}\n\n`);
  }

  // 注册监听器
  if (!progressListeners.has(taskId)) {
    progressListeners.set(taskId, []);
  }
  progressListeners.get(taskId).push(res);

  req.on('close', () => {
    const listeners = progressListeners.get(taskId) || [];
    const idx = listeners.indexOf(res);
    if (idx > -1) listeners.splice(idx, 1);
  });
});

// 下载文件
app.get('/api/file/:id', (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task || task.status !== 'done') {
    return res.status(404).json({ error: '文件未找到或下载未完成' });
  }
  if (!fs.existsSync(task.filepath)) {
    return res.status(404).json({ error: '文件不存在' });
  }
  res.download(task.filepath, task.filename);
});

// Cookie 管理
app.get('/api/cookies', (req, res) => {
  const exists = fs.existsSync(COOKIES_FILE);
  res.json({ hasCookies: exists });
});

app.post('/api/cookies', (req, res) => {
  try {
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: '请提供 cookies 内容' });
    fs.writeFileSync(COOKIES_FILE, content, 'utf-8');
    console.log('[Cookies] cookies.txt 已保存');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== 下载执行 ====================

function downloadDirect(taskId, videoUrl, downloadDir, title) {
  const safeName = title.replace(/[\\/:*?"<>|]/g, '_').substring(0, 80);
  const filename = `${safeName}.mp4`;
  const filepath = path.join(downloadDir, filename);

  console.log(`[直接下载] ${videoUrl} => ${filepath}`);

  const parsedUrl = new URL(videoUrl);
  const mod = parsedUrl.protocol === 'https:' ? https : http;

  const doDownload = (url) => {
    const parsed = new URL(url);
    const m = parsed.protocol === 'https:' ? https : http;
    
    m.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://www.douyin.com/'
      }
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        doDownload(response.headers.location);
        return;
      }

      const totalSize = parseInt(response.headers['content-length'], 10) || 0;
      let downloaded = 0;
      const fileStream = fs.createWriteStream(filepath);

      response.on('data', chunk => {
        downloaded += chunk.length;
        fileStream.write(chunk);
        const progress = totalSize > 0 ? Math.round((downloaded / totalSize) * 100) : 0;
        const task = tasks.get(taskId);
        if (task) {
          task.progress = progress;
          task.speed = formatSize(downloaded) + ' / ' + (totalSize > 0 ? formatSize(totalSize) : '未知');
          emitProgress(taskId, task);
        }
      });

      response.on('end', () => {
        fileStream.end();
        const task = tasks.get(taskId);
        if (task) {
          task.status = 'done';
          task.progress = 100;
          task.filename = filename;
          task.filepath = filepath;
          emitProgress(taskId, task);
        }
        console.log(`[直接下载] 完成: ${filepath}`);
      });

      response.on('error', err => {
        fileStream.end();
        const task = tasks.get(taskId);
        if (task) {
          task.status = 'error';
          task.error = err.message;
          emitProgress(taskId, task);
        }
      });
    }).on('error', err => {
      const task = tasks.get(taskId);
      if (task) {
        task.status = 'error';
        task.error = err.message;
        emitProgress(taskId, task);
      }
    });
  };

  doDownload(videoUrl);
}

function downloadWithYtdlp(taskId, url, formatId, platform, downloadDir) {
  const outputTemplate = path.join(downloadDir, '%(title)s.%(ext)s');
  const args = [
    '-f', formatId || 'bestvideo+bestaudio/best',
    '--merge-output-format', 'mp4',
    '-o', outputTemplate,
    '--no-playlist',
    '--no-check-certificates',
    '--newline',
    '--progress',
    ...getYtdlpProxy(platform),
    ...getYtdlpCookies(platform),
    ...getYtdlpHeaders(platform),
    url
  ];

  console.log(`[yt-dlp 下载] yt-dlp ${args.join(' ')}`);
  const proc = spawn('yt-dlp', args, {
    env: { ...process.env }
  });

  let lastFilename = '';

  proc.stdout.on('data', (data) => {
    const line = data.toString().trim();
    // 解析下载进度
    // [download]  42.3% of ~15.6MiB at 2.3MiB/s ETA 00:05
    const progressMatch = line.match(/\[download\]\s+([\d.]+)%\s+of\s+~?([\d.]+\w+)\s+at\s+([\d.]+\w+\/s)\s+ETA\s+(\S+)/);
    if (progressMatch) {
      const task = tasks.get(taskId);
      if (task) {
        task.progress = Math.round(parseFloat(progressMatch[1]));
        task.speed = progressMatch[3];
        task.eta = progressMatch[4];
        task.totalSize = progressMatch[2];
        emitProgress(taskId, task);
      }
    }

    // 合并进度
    const mergeMatch = line.match(/\[Merger\]|Merging formats/i);
    if (mergeMatch) {
      const task = tasks.get(taskId);
      if (task) {
        task.progress = 95;
        task.speed = '合并音视频中...';
        task.eta = '';
        emitProgress(taskId, task);
      }
    }

    // 获取输出文件名
    const destMatch = line.match(/\[download\] Destination:\s+(.+)/);
    if (destMatch) lastFilename = destMatch[1];

    const mergeDestMatch = line.match(/\[Merger\] Merging formats into "(.+)"/);
    if (mergeDestMatch) lastFilename = mergeDestMatch[1];

    // 已下载
    const alreadyMatch = line.match(/\[download\]\s+(.+)\s+has already been downloaded/);
    if (alreadyMatch) lastFilename = alreadyMatch[1];
  });

  proc.stderr.on('data', (data) => {
    const line = data.toString().trim();
    if (line) console.log(`[yt-dlp stderr] ${line}`);
  });

  proc.on('close', (code) => {
    const task = tasks.get(taskId);
    if (!task) return;

    if (code === 0) {
      // 查找实际生成的文件
      let filepath = lastFilename;
      if (!filepath || !fs.existsSync(filepath)) {
        // 尝试查找最新文件
        const files = fs.readdirSync(downloadDir)
          .map(f => ({ name: f, time: fs.statSync(path.join(downloadDir, f)).mtime }))
          .sort((a, b) => b.time - a.time);
        if (files.length > 0) {
          filepath = path.join(downloadDir, files[0].name);
        }
      }

      task.status = 'done';
      task.progress = 100;
      task.filepath = filepath;
      task.filename = path.basename(filepath);
      task.speed = '';
      task.eta = '';
      emitProgress(taskId, task);
      console.log(`[yt-dlp 下载] 完成: ${filepath}`);
    } else {
      task.status = 'error';
      task.error = '下载失败，请检查链接是否有效';
      emitProgress(taskId, task);
    }
  });

  proc.on('error', (err) => {
    const task = tasks.get(taskId);
    if (task) {
      task.status = 'error';
      task.error = `启动 yt-dlp 失败: ${err.message}`;
      emitProgress(taskId, task);
    }
  });
}

// ==================== 启动服务 ====================
const PORT = 3000;

(async () => {
  detectedProxy = await detectProxy();
  app.listen(PORT, () => {
    console.log(`\n========================================`);
    console.log(`  VidSaver Pro 视频下载器已启动`);
    console.log(`  http://localhost:${PORT}`);
    console.log(`  代理: ${detectedProxy || '未检测到'}`);
    console.log(`========================================\n`);
  });
})();
