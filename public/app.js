// ==================== VidSaver Pro — Frontend Logic ====================

const API_BASE = '';

// DOM Elements
const urlInput = document.getElementById('url-input');
const btnPaste = document.getElementById('btn-paste');
const btnClear = document.getElementById('btn-clear');
const btnParse = document.getElementById('btn-parse');
const platformIcon = document.getElementById('platform-icon');
const platformIndicator = document.getElementById('platform-indicator');

const loadingSection = document.getElementById('loading-section');
const loadingText = document.getElementById('loading-text');
const errorSection = document.getElementById('error-section');
const errorText = document.getElementById('error-text');
const btnRetry = document.getElementById('btn-retry');

const videoSection = document.getElementById('video-section');
const videoCover = document.getElementById('video-cover');
const videoTitle = document.getElementById('video-title');
const videoAuthor = document.getElementById('video-author');
const videoDuration = document.getElementById('video-duration');
const platformBadge = document.getElementById('platform-badge');
const qualityGrid = document.getElementById('quality-grid');
const pathDisplay = document.getElementById('path-display');
const btnChangePath = document.getElementById('btn-change-path');
const btnDownload = document.getElementById('btn-download');

const progressSection = document.getElementById('progress-section');
const progressTitle = document.getElementById('progress-title');
const progressFill = document.getElementById('progress-fill');
const progressPercent = document.getElementById('progress-percent');
const progressSpeed = document.getElementById('progress-speed');
const progressEta = document.getElementById('progress-eta');

const doneSection = document.getElementById('done-section');
const doneFilename = document.getElementById('done-filename');
const btnNewDownload = document.getElementById('btn-new-download');

const cookieSection = document.getElementById('cookie-section');
const btnUploadCookie = document.getElementById('btn-upload-cookie');
const cookieFileInput = document.getElementById('cookie-file-input');
const cookieStatus = document.getElementById('cookie-status');

// State
let currentVideoInfo = null;
let selectedFormatId = null;
let downloadPath = '';
let eventSource = null;

// ==================== 平台识别 ====================
const PLATFORMS = {
  bilibili: { icon: '📺', name: 'Bilibili', color: '#00A1D6' },
  douyin:   { icon: '🎵', name: '抖音', color: '#000' },
  youtube:  { icon: '▶️', name: 'YouTube', color: '#FF0000' },
  instagram:{ icon: '📷', name: 'Instagram', color: '#E1306C' }
};

function detectPlatform(url) {
  if (/bilibili\.com|b23\.tv/i.test(url)) return 'bilibili';
  if (/douyin\.com|iesdouyin\.com/i.test(url)) return 'douyin';
  if (/youtube\.com|youtu\.be/i.test(url)) return 'youtube';
  if (/instagram\.com|instagr\.am/i.test(url)) return 'instagram';
  return null;
}

function updatePlatformIndicator(text) {
  const platform = detectPlatform(text);
  if (platform && PLATFORMS[platform]) {
    platformIcon.textContent = PLATFORMS[platform].icon;
    platformIcon.style.transform = 'scale(1.2)';
    setTimeout(() => platformIcon.style.transform = 'scale(1)', 200);
  } else {
    platformIcon.textContent = '🔗';
  }
}

// ==================== 工具函数 ====================
function showSection(section) {
  [loadingSection, errorSection, videoSection, progressSection, doneSection, cookieSection].forEach(s => {
    s.style.display = 'none';
  });
  if (section) {
    section.style.display = '';
    section.style.animation = 'none';
    section.offsetHeight; // trigger reflow
    section.style.animation = 'card-in 0.4s ease-out';
  }
}

function formatDuration(seconds) {
  if (!seconds) return '';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function showToast(message) {
  let toast = document.querySelector('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3000);
}

// ==================== 粒子背景 ====================
function initParticles() {
  const canvas = document.getElementById('particles-canvas');
  const ctx = canvas.getContext('2d');
  let particles = [];
  const PARTICLE_COUNT = 50;

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  class Particle {
    constructor() {
      this.reset();
    }
    reset() {
      this.x = Math.random() * canvas.width;
      this.y = Math.random() * canvas.height;
      this.size = Math.random() * 2 + 0.5;
      this.speedX = (Math.random() - 0.5) * 0.4;
      this.speedY = (Math.random() - 0.5) * 0.4;
      this.opacity = Math.random() * 0.5 + 0.1;
      this.hue = Math.random() * 60 + 240; // Purple to blue range
    }
    update() {
      this.x += this.speedX;
      this.y += this.speedY;
      if (this.x < 0 || this.x > canvas.width || this.y < 0 || this.y > canvas.height) {
        this.reset();
      }
    }
    draw() {
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${this.hue}, 80%, 70%, ${this.opacity})`;
      ctx.fill();
    }
  }

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    particles.push(new Particle());
  }

  function animate() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles.forEach(p => { p.update(); p.draw(); });
    requestAnimationFrame(animate);
  }
  animate();
}

// ==================== 事件处理 ====================

// 输入变化 → 识别平台
urlInput.addEventListener('input', () => {
  updatePlatformIndicator(urlInput.value);
  btnClear.style.display = urlInput.value.length > 0 ? 'flex' : 'none';
});

// 粘贴按钮
btnPaste.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    urlInput.value = text;
    updatePlatformIndicator(text);
    showToast('已从剪贴板粘贴');
  } catch (err) {
    showToast('无法访问剪贴板，请手动粘贴');
  }
});

// 清空按钮
btnClear.addEventListener('click', () => {
  urlInput.value = '';
  updatePlatformIndicator('');
  btnClear.style.display = 'none';
  urlInput.focus();
});

// 解析按钮
btnParse.addEventListener('click', () => parseVideo());

// 输入框回车
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') parseVideo();
});

// 重试按钮
btnRetry.addEventListener('click', () => parseVideo());

// 更改下载路径
btnChangePath.addEventListener('click', () => {
  // 回退: 使用输入框让用户输入真实绝对路径
  const newPath = prompt('由于浏览器安全限制，无法自动获取文件夹完整绝对路径。\n\n请输入您想要保存视频的完整绝对路径\n（例如: D:\\Videos 或 /Users/name/Downloads）:', downloadPath || '');
  if (newPath !== null && newPath.trim()) {
    downloadPath = newPath.trim();
    pathDisplay.textContent = downloadPath;
    showToast(`下载路径已设置为: ${downloadPath}`);
  }
});

// 下载按钮
btnDownload.addEventListener('click', () => startDownload());

// 继续下载
btnNewDownload.addEventListener('click', () => {
  showSection(null);
  urlInput.value = '';
  platformIcon.textContent = '🔗';
  currentVideoInfo = null;
  selectedFormatId = null;
  urlInput.focus();
});

// ==================== 解析视频 ====================
async function parseVideo() {
  const url = urlInput.value.trim();
  if (!url) {
    showToast('请先输入视频链接');
    urlInput.focus();
    return;
  }

  const platform = detectPlatform(url);
  if (!platform) {
    showToast('不支持的平台，请粘贴 Bilibili/抖音/YouTube/Instagram 的链接');
    return;
  }

  showSection(loadingSection);
  loadingText.textContent = `正在解析${PLATFORMS[platform].name}视频...`;
  btnParse.disabled = true;

  try {
    const resp = await fetch(`${API_BASE}/api/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });

    const result = await resp.json();

    if (!resp.ok || !result.success) {
      throw new Error(result.error || '解析失败');
    }

    currentVideoInfo = result.data;
    displayVideoInfo(result.data);
  } catch (err) {
    const platform = detectPlatform(url);
    const errMsg = err.message || '网络错误，请稍后重试';
    // Instagram 解析失败时显示 cookie 上传提示
    if (platform === 'instagram' && (errMsg.includes('Instagram') || errMsg.includes('login') || errMsg.includes('解析失败'))) {
      // 检查是否已有 cookies
      try {
        const cookieResp = await fetch(`${API_BASE}/api/cookies`);
        const cookieData = await cookieResp.json();
        if (!cookieData.hasCookies) {
          showSection(cookieSection);
          return;
        }
      } catch(e) { /* ignore */ }
    }
    showSection(errorSection);
    errorText.textContent = errMsg;
  } finally {
    btnParse.disabled = false;
  }
}

// ==================== 展示视频信息 ====================
function displayVideoInfo(info) {
  showSection(videoSection);

  // 封面
  videoCover.src = info.cover || '';
  videoCover.onerror = () => {
    videoCover.src = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect fill="%23111128" width="320" height="200"/><text x="160" y="100" text-anchor="middle" fill="%236b6b99" font-size="14">无法加载封面</text></svg>'
    );
  };

  // 标题 & 作者
  videoTitle.textContent = info.title || '未知标题';
  videoAuthor.textContent = info.author || '';
  videoDuration.textContent = info.duration ? formatDuration(info.duration) : '';

  // 平台徽标
  const platform = info.platform;
  platformBadge.textContent = PLATFORMS[platform]?.name || platform;
  platformBadge.className = 'platform-badge ' + platform;

  // 清晰度列表
  qualityGrid.innerHTML = '';
  selectedFormatId = null;

  if (info.formats && info.formats.length > 0) {
    info.formats.forEach((fmt, idx) => {
      const item = document.createElement('div');
      item.className = 'quality-item' + (idx === 0 ? ' selected' : '');
      item.innerHTML = `
        <div class="quality-radio"></div>
        <span class="quality-label">${fmt.label}</span>
      `;
      item.addEventListener('click', () => {
        qualityGrid.querySelectorAll('.quality-item').forEach(el => el.classList.remove('selected'));
        item.classList.add('selected');
        selectedFormatId = fmt.id;
      });
      qualityGrid.appendChild(item);

      if (idx === 0) selectedFormatId = fmt.id;
    });
  }

  // 默认下载路径
  if (!downloadPath) {
    pathDisplay.textContent = 'downloads/ (默认)';
  }
}

// ==================== 开始下载 ====================
async function startDownload() {
  if (!currentVideoInfo) return;

  const url = urlInput.value.trim();
  const selectedFormat = currentVideoInfo.formats?.find(f => f.id === selectedFormatId);

  showSection(progressSection);
  progressTitle.textContent = `正在下载: ${currentVideoInfo.title}`;
  progressFill.style.width = '0%';
  progressPercent.textContent = '0%';
  progressSpeed.textContent = '';
  progressEta.textContent = '';
  btnDownload.disabled = true;

  try {
    const body = {
      url,
      formatId: selectedFormatId || 'bestvideo+bestaudio/best',
      platform: currentVideoInfo.platform,
      directDownload: currentVideoInfo.directDownload || false,
      videoUrl: selectedFormat?.url || currentVideoInfo.videoUrl || '',
      title: currentVideoInfo.title || '视频',
    };

    if (downloadPath) {
      body.savePath = downloadPath;
    }

    const resp = await fetch(`${API_BASE}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const result = await resp.json();
    if (!result.success) throw new Error(result.error);

    // 监听下载进度
    listenProgress(result.taskId);
  } catch (err) {
    showSection(errorSection);
    errorText.textContent = err.message || '启动下载失败';
    btnDownload.disabled = false;
  }
}

// ==================== 进度监听 ====================
function listenProgress(taskId) {
  if (eventSource) {
    eventSource.close();
  }

  eventSource = new EventSource(`${API_BASE}/api/progress/${taskId}`);

  eventSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      updateProgress(data);

      if (data.status === 'done') {
        eventSource.close();
        showDone(data);
      } else if (data.status === 'error') {
        eventSource.close();
        showSection(errorSection);
        errorText.textContent = data.error || '下载失败';
        btnDownload.disabled = false;
      }
    } catch (e) {
      console.error('Progress parse error:', e);
    }
  };

  eventSource.onerror = () => {
    // SSE 连接断开，可能是完成了
    setTimeout(() => {
      if (eventSource.readyState === EventSource.CLOSED) return;
      eventSource.close();
    }, 3000);
  };
}

function updateProgress(data) {
  const pct = data.progress || 0;
  progressFill.style.width = pct + '%';
  progressPercent.textContent = pct + '%';
  progressSpeed.textContent = data.speed || '';
  progressEta.textContent = data.eta ? `ETA: ${data.eta}` : '';

  if (data.speed && data.speed.includes('合并')) {
    progressTitle.textContent = '正在合并音视频...';
  }
}

function showDone(data) {
  showSection(doneSection);
  doneFilename.textContent = data.filename || '文件已保存';
  btnDownload.disabled = false;
}

// ==================== Cookie 上传 ====================
btnUploadCookie.addEventListener('click', () => {
  cookieFileInput.click();
});

cookieFileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const resp = await fetch(`${API_BASE}/api/cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text })
    });
    const result = await resp.json();
    if (result.success) {
      cookieStatus.textContent = '✅ Cookies 已保存，正在重新解析...';
      cookieStatus.style.color = 'var(--accent-green)';
      setTimeout(() => parseVideo(), 1000);
    } else {
      cookieStatus.textContent = '❌ ' + (result.error || '保存失败');
      cookieStatus.style.color = '#ef4444';
    }
  } catch (err) {
    cookieStatus.textContent = '❌ 上传失败: ' + err.message;
    cookieStatus.style.color = '#ef4444';
  }
});

// ==================== 初始化 ====================
document.addEventListener('DOMContentLoaded', () => {
  initParticles();
  urlInput.focus();

  // 自动检测剪贴板（需用户允许）
  document.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text');
    if (text && detectPlatform(text)) {
      urlInput.value = text;
      updatePlatformIndicator(text);
    }
  });
});
