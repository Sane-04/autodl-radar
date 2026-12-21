(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  let cfg = {};
  let isRunning = false;
  let balanceVal = null;
  let lastAlertSeq = 0;
  let firstLoad = true;
  let audioCtx = null;
  let alarmTimer = null;
  let prevTokOk = false;
  let adlWin = null;
  let lastInsts = [];
  let extInsts = [];
  let dismissedKey = '';
  let curAlertKey = '';
  let lastRawLogs = [];
  let lastSrcShown = '';
  let activeGpuFilter = '';
  let toastTimer = null;

  function openAdl() {
    try { adlWin = window.open('https://www.autodl.com/market/list', '_blank'); }
    catch (_) { adlWin = null; }
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-show'), 2200);
  }

  async function api(path, method, body) {
    const r = await fetch(path, {
      method: method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json();
  }

  function save(patch) {
    Object.assign(cfg, patch);
    api('/api/config', 'POST', patch);
  }

  function fmtTime(ts) {
    return ts ? new Date(ts * 1000).toLocaleTimeString() : '--';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  /* ---------- Theme ---------- */
  function applyTheme(theme) {
    const dark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    $('icoMoon').style.display = dark ? 'none' : '';
    $('icoSun').style.display = dark ? '' : 'none';
    $('btnTheme').title = dark ? '切换亮色' : '切换深色';
    try { localStorage.setItem('radar_theme', dark ? 'dark' : 'light'); } catch (_) {}
  }

  (() => {
    let saved = '';
    try { saved = localStorage.getItem('radar_theme') || ''; } catch (_) {}
    if (!saved && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      saved = 'dark';
    }
    applyTheme(saved === 'dark' ? 'dark' : 'light');
  })();

  $('btnTheme').onclick = () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  };

  /* ---------- Sliding Segmented Indicator ---------- */
  function syncSegThumb(segId) {
    const seg = $(segId);
    if (!seg) return;
    const thumb = seg.querySelector('.seg-thumb');
    const active = seg.querySelector('.seg-btn.is-on');
    if (!thumb || !active) return;
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.transform = `translateX(${active.offsetLeft - 3}px)`;
  }

  /* ---------- Main Tabs & Log Collapse ---------- */
  function setMainTab(tab) {
    const isMarket = tab !== 'inst';
    $('tabMarket').classList.toggle('is-on', isMarket);
    $('tabMarket').setAttribute('aria-selected', String(isMarket));
    $('tabInst').classList.toggle('is-on', !isMarket);
    $('tabInst').setAttribute('aria-selected', String(!isMarket));
    $('paneMarket').classList.toggle('is-on', isMarket);
    $('paneInst').classList.toggle('is-on', !isMarket);
    syncSegThumb('mainSeg');
    try { localStorage.setItem('radar_tab', isMarket ? 'market' : 'inst'); } catch (_) {}
  }

  $('tabMarket').onclick = () => setMainTab('market');
  $('tabInst').onclick = () => setMainTab('inst');
  try {
    if (localStorage.getItem('radar_tab') === 'inst') setMainTab('inst');
  } catch (_) {}
  window.addEventListener('resize', () => {
    syncSegThumb('mainSeg');
    syncSegThumb('drawerSeg');
  });

  $('logHead').onclick = e => {
    if (e.target.closest('button')) return;
    const collapsed = $('logCard').classList.toggle('is-collapsed');
    try { localStorage.setItem('radar_log_collapsed', collapsed ? '1' : '0'); } catch (_) {}
  };
  try {
    if (localStorage.getItem('radar_log_collapsed') === '1') $('logCard').classList.add('is-collapsed');
  } catch (_) {}

  /* ---------- Right Drawer ---------- */
  function setDrawerTab(tab) {
    const isStrat = tab !== 'settings';
    $('dTabStrategy').classList.toggle('is-on', isStrat);
    $('dTabStrategy').setAttribute('aria-selected', String(isStrat));
    $('dTabSettings').classList.toggle('is-on', !isStrat);
    $('dTabSettings').setAttribute('aria-selected', String(!isStrat));
    $('dPaneStrategy').classList.toggle('is-on', isStrat);
    $('dPaneSettings').classList.toggle('is-on', !isStrat);
    requestAnimationFrame(() => syncSegThumb('drawerSeg'));
  }

  function openDrawer(tab) {
    setDrawerTab(tab || 'strategy');
    $('drawerBackdrop').classList.add('is-open');
    $('drawer').classList.add('is-open');
    $('drawer').setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => syncSegThumb('drawerSeg'));
  }

  function closeDrawer() {
    $('drawerBackdrop').classList.remove('is-open');
    $('drawer').classList.remove('is-open');
    $('drawer').setAttribute('aria-hidden', 'true');
  }

  $('btnOpenStrategy').onclick = () => openDrawer('strategy');
  $('btnOpenSettings').onclick = () => openDrawer('settings');
  $('acctPill').onclick = () => openDrawer('settings');
  $('kpiTarget').onclick = () => openDrawer('strategy');
  $('kpiIdle').onclick = () => { setMainTab('market'); };
  $('kpiPrice').onclick = () => openDrawer('strategy');
  $('kpiInst').onclick = () => { setMainTab('inst'); };
  $('dTabStrategy').onclick = () => setDrawerTab('strategy');
  $('dTabSettings').onclick = () => setDrawerTab('settings');
  $('btnCloseDrawer').onclick = closeDrawer;
  $('drawerBackdrop').onclick = closeDrawer;

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('drawer').classList.contains('is-open')) closeDrawer();
  });

  /* ---------- Alarm & Notification ---------- */
  function beep() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.value = 0.14;
    osc.start();
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.38);
    osc.stop(audioCtx.currentTime + 0.42);
  }

  function startAlarm() {
    if (alarmTimer || !cfg.notify_sound) return;
    beep();
    alarmTimer = setInterval(beep, 500);
    const dur = cfg.alarm_duration;
    if (dur > 0) setTimeout(stopAlarm, dur * 1000);
    $('btnMute').style.display = '';
  }

  function stopAlarm() {
    clearInterval(alarmTimer);
    alarmTimer = null;
    $('btnMute').style.display = 'none';
  }

  function desktopNotify(text) {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
      new Notification('AutoDL Radar', { body: text });
    } else if (Notification.permission !== 'denied') {
      Notification.requestPermission();
    }
  }

  $('btnMute').onclick = stopAlarm;
  $('btnDismissAlert').onclick = () => {
    dismissedKey = curAlertKey;
    $('alertBar').classList.remove('is-show');
    stopAlarm();
  };
  $('btnTestAlarm').onclick = () => {
    startAlarm();
    desktopNotify('测试通知');
    showToast('已发送测试报警');
  };

  /* ---------- Sparkline ---------- */
  function sparkline(pts) {
    if (!pts || pts.length < 2) return '';
    const w = 68;
    const h = 22;
    const mx = Math.max(...pts, 1);
    const step = w / (pts.length - 1);
    const coords = pts
      .map((v, i) => `${(i * step).toFixed(1)},${(h - 3 - (v / mx) * (h - 6)).toFixed(1)}`)
      .join(' ');
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${coords}" fill="none" stroke="var(--emerald)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  /* ---------- Chips ---------- */
  function updateSelectionCounters() {
    const gCnt = (cfg.gpu_names || []).length;
    $('gpuSelCount').textContent = `已选 ${gCnt}`;
    $('gpuSelCount').className = 'count-pill' + (gCnt ? '' : ' is-zero');
    $('navGpuBadge').textContent = gCnt ? String(gCnt) : '';

    const rCnt = document.querySelectorAll('#regionChips .chip.is-sel').length;
    $('regSelCount').textContent = rCnt ? `已选 ${rCnt} 区` : '全部公开区域';
    $('regSelCount').className = 'count-pill' + (rCnt ? '' : ' is-zero');
  }

  $('gpuSearch').oninput = () => {
    const q = $('gpuSearch').value.trim().toLowerCase();
    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      el.style.display = !q || el.dataset.g.toLowerCase().includes(q) ? '' : 'none';
    });
  };

  $('btnClearGpu').onclick = () => {
    document.querySelectorAll('#gpuChips .chip.is-sel').forEach(el => el.classList.remove('is-sel'));
    save({ gpu_names: [] });
    updateSelectionCounters();
  };

  $('btnClearReg').onclick = () => {
    document.querySelectorAll('#regionChips .chip.is-sel').forEach(el => el.classList.remove('is-sel'));
    save({ region_sign_list: [] });
    updateSelectionCounters();
  };

  async function loadGpuTypes() {
    let r;
    try { r = await api('/api/gpu_types'); } catch (_) { r = {}; }
    const list = (r.data || []).sort((a, b) => (b.gpu_rank || 0) - (a.gpu_rank || 0));
    if (!list.length) {
      $('gpuChips').textContent = '卡型加载失败';
      return;
    }
    $('gpuChips').innerHTML = list.map(g => (
      `<button type="button" class="chip" data-g="${esc(g.gpu_name)}">${esc(g.gpu_name)}<span class="chip-cnt"></span></button>`
    )).join('');
    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      if ((cfg.gpu_names || []).includes(el.dataset.g)) el.classList.add('is-sel');
      el.onclick = () => {
        el.classList.toggle('is-sel');
        const selected = [...document.querySelectorAll('#gpuChips .chip.is-sel')].map(x => x.dataset.g);
        save({ gpu_names: selected });
        updateSelectionCounters();
      };
    });
    updateSelectionCounters();
  }

  async function loadRegions() {
    let r;
    try { r = await api('/api/regions'); } catch (_) { r = {}; }
    const byName = new Map();
    (r.data || []).forEach(x => {
      if (!byName.has(x.region_name)) byName.set(x.region_name, []);
      byName.get(x.region_name).push(x.region_sign);
    });
    $('regionChips').innerHTML = [...byName].map(([name, signs]) => (
      `<button type="button" class="chip" data-r="${signs.join(',')}" title="${signs.join(', ')}">${esc(name)}<span class="chip-cnt">${signs.length > 1 ? signs.length : ''}</span></button>`
    )).join('');
    document.querySelectorAll('#regionChips .chip').forEach(el => {
      const signs = el.dataset.r.split(',');
      if (signs.every(s => (cfg.region_sign_list || []).includes(s))) el.classList.add('is-sel');
      el.onclick = () => {
        el.classList.toggle('is-sel');
        const set = new Set();
        document.querySelectorAll('#regionChips .chip.is-sel').forEach(x => {
          x.dataset.r.split(',').forEach(s => set.add(s));
        });
        save({ region_sign_list: [...set] });
        updateSelectionCounters();
      };
    });
    updateSelectionCounters();
  }

  async function loadImages() {
    let r;
    try { r = await api('/api/images'); } catch (_) { return; }
    const d = r.data || {};
    const base = d.base || [];
    const priv = d.private || [];
    let html = '<option value="">选择镜像</option>';
    if (priv.length) {
      html += `<optgroup label="私有镜像">${priv.map(i => (
        `<option value="priv:${esc(i.image_uuid)}">${esc(i.image_name || i.name || i.image_uuid)}${i.cuda_v ? ' / cuda' + esc(i.cuda_v) : ''}</option>`
      )).join('')}</optgroup>`;
    }
    html += `<optgroup label="基础镜像">${base.map(i => (
      `<option value="${esc(i.uuid)}">${esc(i.framework_name)} ${esc(i.framework_version)} / py${esc(i.python_version)} / cuda${esc(i.cuda_version)}</option>`
    )).join('')}</optgroup>`;
    $('imageSel').innerHTML = html;
    if (cfg.private_image_uuid) $('imageSel').value = 'priv:' + cfg.private_image_uuid;
    else if (cfg.base_image_uuid) $('imageSel').value = cfg.base_image_uuid;
  }

  async function loadInstances() {
    try { extInsts = (await api('/api/instances')).data || []; }
    catch (_) { extInsts = []; }
  }

  async function fetchBalance() {
    try {
      const r = await api('/api/balance');
      if (r.data && r.data.assets != null) {
        balanceVal = (r.data.assets || 0) / 1000;
      }
    } catch (_) {}
  }

  /* ---------- Form Bindings ---------- */
  const bindings = [
    ['interval', 'interval', v => +v],
    ['reqGpu', 'req_gpu_amount', v => +v],
    ['maxPrice', 'max_price', v => +v],
    ['notifySound', 'notify_sound', v => v],
    ['autoOpen', 'auto_open_page', v => v],
    ['webhook', 'webhook_url', v => v],
    ['alertMode', 'alert_mode', v => v],
    ['alertCooldown', 'alert_cooldown', v => +v],
    ['alarmDuration', 'alarm_duration', v => +v],
    ['verifyTtl', 'verify_ttl', v => +v],
    ['autoCreate', 'auto_create', v => v],
    ['autoStop', 'auto_stop_after_create', v => v],
    ['chargeType', 'charge_type', v => v],
    ['prepayDuration', 'prepay_duration', v => +v],
    ['expandDisk', 'expand_data_disk_gb', v => +v],
    ['grabWindowEn', 'grab_window_enable', v => v],
    ['grabStart', 'grab_start', v => v],
    ['grabEnd', 'grab_end', v => v],
    ['grabMode', 'grab_mode', v => v],
    ['cloneDataDisk', 'clone_copy_data_disk', v => v],
    ['cloneSparse', 'clone_ft_sparse', v => v],
    ['watchBoot', 'watch_boot', v => v],
    ['autoPowerOn', 'auto_power_on', v => v],
    ['instName', 'instance_name', v => v],
    ['lowBalance', 'low_balance', v => +v],
  ];

  function applyConfig() {
    $('interval').value = cfg.interval;
    $('reqGpu').value = cfg.req_gpu_amount;
    $('maxPrice').value = cfg.max_price;
    $('notifySound').checked = !!cfg.notify_sound;
    $('autoOpen').checked = !!cfg.auto_open_page;
    $('webhook').value = cfg.webhook_url || '';
    $('alertMode').value = cfg.alert_mode || 'first';
    $('alertCooldown').value = cfg.alert_cooldown;
    $('alarmDuration').value = cfg.alarm_duration;
    $('verifyTtl').value = cfg.verify_ttl;
    $('autoCreate').checked = !!cfg.auto_create;
    $('autoStop').checked = !!cfg.auto_stop_after_create;
    $('chargeType').value = cfg.charge_type || 'payg';
    $('prepayDuration').value = cfg.prepay_duration;
    $('expandDisk').value = cfg.expand_data_disk_gb;
    $('grabWindowEn').checked = !!cfg.grab_window_enable;
    $('grabStart').value = cfg.grab_start || '00:00';
    $('grabEnd').value = cfg.grab_end || '23:59';
    $('grabMode').value = cfg.grab_mode || 'image';
    $('cloneDataDisk').checked = cfg.clone_copy_data_disk !== false;
    $('cloneSparse').checked = cfg.clone_ft_sparse !== false;
    $('watchBoot').checked = cfg.watch_boot !== false;
    $('autoPowerOn').checked = !!cfg.auto_power_on;
    $('instName').value = cfg.instance_name || '';
    $('lowBalance').value = cfg.low_balance || 0;
    syncFormStates();
  }

  function syncFormStates() {
    const isClone = (cfg.grab_mode || 'image') === 'clone';
    $('cloneBox').style.display = isClone ? '' : 'none';
    $('imageBox').style.display = isClone ? 'none' : '';
    $('prepayDuration').disabled = (cfg.charge_type || 'payg') === 'payg';
    $('grabStart').disabled = $('grabEnd').disabled = !cfg.grab_window_enable;
    $('actionGroup').classList.toggle('is-armed', !!cfg.auto_create);
    $('kpiTarget').classList.toggle('is-armed', !!cfg.auto_create);
  }

  bindings.forEach(([id, key, conv]) => {
    const el = $(id);
    el.onchange = () => {
      save({ [key]: conv(el.type === 'checkbox' ? el.checked : el.value) });
      syncFormStates();
    };
  });

  $('imageSel').onchange = () => {
    const v = $('imageSel').value;
    save(v.startsWith('priv:')
      ? { private_image_uuid: v.slice(5), base_image_uuid: '' }
      : { base_image_uuid: v, private_image_uuid: '' });
  };

  /* ---------- Clone Source & Table Actions ---------- */
  function updateSrcPick() {
    const src = lastInsts.find(i => i.uuid === cfg.clone_source_uuid);
    const link = `<a href="#" id="goPickClone">去实例表选择</a>`;
    $('cloneSrcPick').innerHTML = src
      ? `克隆源: <strong>${esc(src.machine_alias || src.uuid)}</strong> (${src.status === 'shutdown' ? '已关机' : esc(src.status)}) ${link}`
      : `未选克隆源 ${link}`;
    const a = $('goPickClone');
    if (a) {
      a.onclick = e => {
        e.preventDefault();
        closeDrawer();
        setMainTab('inst');
      };
    }
  }

  async function showCloneSrc() {
    const u = cfg.clone_source_uuid;
    if (!u) { $('cloneSrcInfo').textContent = ''; return; }
    let r;
    try { r = await api('/api/clone_source?uuid=' + encodeURIComponent(u)); }
    catch (_) { $('cloneSrcInfo').textContent = '源信息读取失败'; return; }
    if (r.code !== 'Success') { $('cloneSrcInfo').textContent = '源信息获取失败'; return; }
    const d = r.data;
    const used = (d.data_disk_used / (2 ** 30)).toFixed(0);
    $('cloneSrcInfo').textContent = `${d.framework} CUDA ${d.cuda} 数据盘 ${used}G${d.status === 'shutdown' ? '' : ' (未关机)'}`;
  }

  $('gpuStrip').addEventListener('click', e => {
    const tile = e.target.closest('.gpu-tile[data-gpu]');
    if (!tile) return;
    const g = tile.dataset.gpu;
    activeGpuFilter = activeGpuFilter === g ? '' : g;
    updateFilterTag();
    refresh();
  });

  function updateFilterTag() {
    const show = Boolean(activeGpuFilter);
    $('gpuFilterTag').style.display = show ? '' : 'none';
    $('gpuFilterText').textContent = activeGpuFilter;
  }

  $('btnClearGpuFilter').onclick = () => {
    activeGpuFilter = '';
    updateFilterTag();
    refresh();
  };

  $('candTable').addEventListener('click', async e => {
    const a = e.target.closest('a.clone-go');
    if (!a) return;
    e.preventDefault();
    if (!confirm(`确认将 ${cfg.clone_source_uuid} 克隆到 ${a.dataset.m}？`)) return;
    let r;
    try { r = await api('/api/clone', 'POST', { machine_id: a.dataset.m }); }
    catch (_) { showToast('克隆请求失败'); return; }
    showToast(r.ok ? '克隆下单成功' : `克隆失败: ${r.msg || '未知错误'}`);
  });

  $('instTable').addEventListener('change', e => {
    const cb = e.target.closest('input.boot-w');
    if (cb) {
      const cur = new Set(cfg.watch_boot_uuids ?? lastInsts.map(i => i.uuid));
      cb.checked ? cur.add(cb.dataset.u) : cur.delete(cb.dataset.u);
      save({ watch_boot_uuids: cur.size === lastInsts.length ? null : [...cur] });
      return;
    }
    const rd = e.target.closest('input.clone-src');
    if (rd) {
      save({ clone_source_uuid: rd.dataset.u });
      lastSrcShown = rd.dataset.u;
      showCloneSrc();
      updateSrcPick();
    }
  });

  $('instTable').addEventListener('click', async e => {
    const a = e.target.closest('a.power-go');
    if (!a) return;
    e.preventDefault();
    if (!confirm(`确认开机实例 ${a.dataset.u}？`)) return;
    let r;
    try { r = await api('/api/power_on', 'POST', { instance_uuid: a.dataset.u }); }
    catch (_) { showToast('开机请求失败'); return; }
    showToast(r.ok ? '开机指令已发送' : `开机失败: ${r.msg || '未知错误'}`);
  });

  /* ---------- Unified Start/Stop & Token ---------- */
  $('btnToggleRun').onclick = async () => {
    if (isRunning) {
      await api('/api/control', 'POST', { action: 'stop' });
      stopAlarm();
      showToast('监控已停止');
    } else {
      if (!(cfg.gpu_names && cfg.gpu_names.length) && !cfg.watch_boot) {
        openDrawer('strategy');
        showToast('请先选择监控卡型');
        return;
      }
      await api('/api/control', 'POST', { action: 'start' });
      showToast('监控已启动');
    }
    refresh();
  };

  $('btnLoginAdl').onclick = openAdl;

  $('btnAutoTok').onclick = async () => {
    $('autoTokHint').textContent = '扫描浏览器中...';
    const r = await api('/api/auto_token');
    if (r.ok) {
      $('autoTokHint').textContent = '已导入 Token';
      showToast('Token 已导入');
      refresh();
    } else {
      const msg = r.stale ? '浏览器 Token 已过期，请重新登录 AutoDL' : '未读取到登录态，请先登录或手动粘贴';
      $('autoTokHint').textContent = msg;
      showToast(msg);
    }
  };

  $('tokenIn').onchange = () => {
    const val = $('tokenIn').value.trim();
    if (val) {
      save({ token: val });
      showToast('Token 已保存');
      refresh();
    }
    $('tokenIn').value = '';
  };

  $('btnCopyLog').onclick = () => {
    if (!lastRawLogs.length) { showToast('暂无日志'); return; }
    navigator.clipboard.writeText(lastRawLogs.join('\n')).then(() => showToast('已复制日志'));
  };

  /* ---------- Logs ---------- */
  function renderLogs(lines) {
    const box = $('logs');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 44;
    lastRawLogs = lines || [];
    $('logCount').textContent = String(lastRawLogs.length);
    $('logPreview').textContent = lastRawLogs.length ? lastRawLogs[lastRawLogs.length - 1] : '暂无日志';
    if (!lastRawLogs.length) {
      box.innerHTML = '<div class="log-empty">暂无日志</div>';
      return;
    }
    box.innerHTML = lastRawLogs.map(line => {
      const m = /^(\d{2}:\d{2}:\d{2})\s+(.*)$/.exec(line);
      const ts = m ? m[1] : '';
      const msg = m ? m[2] : line;
      let cls = '';
      if (/成功|已自动更新|已导入|监控已启动/.test(msg)) cls = 'is-ok';
      else if (/失败|异常|错误|失效|不足|未关机/.test(msg)) cls = 'is-err';
      else if (/限流|退避|过滤|跳过|429/.test(msg)) cls = 'is-warn';
      else if (/发现空闲|可开机/.test(msg)) cls = 'is-info';
      return `<div class="log-line ${cls}">${ts ? `<span class="log-ts">${esc(ts)}</span>` : ''}<span class="log-msg">${esc(msg)}</span></div>`;
    }).join('');
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  /* ---------- Main Refresh Loop ---------- */
  async function refresh() {
    let s;
    try { s = await api('/api/state'); } catch (_) { return; }
    cfg = s.config;
    isRunning = Boolean(s.running);

    // Unified Run Button
    const runBtn = $('btnToggleRun');
    runBtn.className = 'btn ' + (isRunning ? 'btn--running' : 'btn--primary');
    $('runDot').style.display = isRunning ? '' : 'none';
    $('runBtnLabel').textContent = isRunning ? '监控中' : '开始监控';

    // Account / Balance Pill
    const tokOk = s.has_token && !s.token_error;
    const acctPill = $('acctPill');
    if (!tokOk) {
      acctPill.className = 'pill pill--btn is-warn';
      $('acctText').textContent = s.has_token ? 'Token 失效 · 点击重连' : '未连接账号 · 点击配置';
    } else if (s.low_balance != null) {
      acctPill.className = 'pill pill--btn is-err';
      $('acctText').textContent = `余额 ¥${s.low_balance.toFixed(2)} 偏低`;
    } else {
      acctPill.className = 'pill pill--btn is-ok';
      $('acctText').textContent = balanceVal != null ? `已连接 · ¥${balanceVal.toFixed(2)}` : '已连接 AutoDL';
    }

    // Poll / Backoff Pill
    const retrySec = (s.retry_at && s.retry_at > s.time) ? Math.ceil(s.retry_at - s.time) : 0;
    const pollPill = $('pollPill');
    if (retrySec) {
      pollPill.textContent = `退避 ${retrySec}s`;
      pollPill.className = 'pill is-err';
      pollPill.style.display = '';
    } else if (s.last_poll) {
      pollPill.textContent = `${fmtTime(s.last_poll)} · ${s.poll_ms}ms`;
      pollPill.className = 'pill';
      pollPill.style.display = '';
    } else {
      pollPill.style.display = 'none';
    }

    if (firstLoad) {
      applyConfig();
      lastAlertSeq = s.alert_seq;
      firstLoad = false;
    }
    syncFormStates();
    updateSelectionCounters();

    if (cfg.grab_mode === 'clone' && cfg.clone_source_uuid && cfg.clone_source_uuid !== lastSrcShown) {
      lastSrcShown = cfg.clone_source_uuid;
      showCloneSrc();
    }

    // KPI Cards
    const gNames = cfg.gpu_names || [];
    $('kpiGpuCount').innerHTML = `${gNames.length}<small>种</small>`;
    $('kpiGpuSummary').textContent = gNames.length
      ? `${gNames.slice(0, 3).join(', ')}${gNames.length > 3 ? ` 等${gNames.length}种` : ''}${cfg.auto_create ? ' · 自动下单开' : ''}`
      : '点击配置目标卡型';

    const totalIdleGpus = s.summary.reduce((acc, g) => acc + (g.idle_gpus || 0), 0);
    const totalIdleMachs = s.candidates.length;
    $('kpiIdleGpus').innerHTML = `${totalIdleGpus}<small>卡</small>`;
    $('kpiIdleSub').textContent = totalIdleMachs ? `${totalIdleMachs} 台在线可抢` : (isRunning ? '持续监控中' : '等待启动监控');
    $('kpiIdle').classList.toggle('is-live', totalIdleGpus > 0);

    if (s.candidates.length) {
      const cheapest = s.candidates[0];
      $('kpiMinPrice').innerHTML = `¥${cheapest.price.toFixed(2)}<small>/h</small>`;
      $('kpiPriceSub').textContent = `${cheapest.gpu_name} · ${cheapest.region_name}`;
    } else {
      $('kpiMinPrice').textContent = '--';
      $('kpiPriceSub').textContent = cfg.max_price > 0 ? `单价上限 ¥${cfg.max_price}/h` : '单价上限不限';
    }

    const insts = lastInsts = (s.instances && s.instances.length) ? s.instances : extInsts;
    const bootableCnt = insts.filter(i => i.bootable).length;
    $('kpiInstCount').innerHTML = `${insts.length}<small>台</small>`;
    $('kpiInstSub').textContent = bootableCnt
      ? `${bootableCnt} 台可开机 · 已抢 ${cfg.created_count || 0} 台`
      : `已自动抢卡 ${cfg.created_count || 0} 台`;

    // Live Per-GPU Filter Strip
    const strip = $('gpuStrip');
    if (s.summary.length) {
      strip.classList.add('is-show');
      strip.innerHTML = s.summary.map(g => (
        `<button type="button" class="gpu-tile${activeGpuFilter === g.gpu_name ? ' is-active' : ''}" data-gpu="${esc(g.gpu_name)}">
          <div class="gpu-tile-top">
            <span class="gpu-tile-name">${esc(g.gpu_name)}</span>
            ${sparkline((s.history || {})[g.gpu_name])}
          </div>
          <div class="gpu-tile-bot">
            <span class="gpu-tile-num">${g.idle_gpus}<small>卡 / ${g.idle_machines}台</small></span>
            <span class="gpu-tile-price">¥${g.min_price.toFixed(2)}/h</span>
          </div>
        </button>`
      )).join('');
    } else {
      strip.classList.remove('is-show');
      strip.innerHTML = '';
      if (activeGpuFilter) {
        activeGpuFilter = '';
        updateFilterTag();
      }
    }

    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      const hit = s.summary.find(x => x.gpu_name === el.dataset.g);
      el.querySelector('.chip-cnt').textContent = hit ? String(hit.idle_gpus) : '';
    });

    // Candidates Table
    const filteredCands = activeGpuFilter
      ? s.candidates.filter(c => c.gpu_name === activeGpuFilter)
      : s.candidates;
    $('candCount').textContent = String(filteredCands.length);
    requestAnimationFrame(() => syncSegThumb('mainSeg'));
    const candTbody = document.querySelector('#candTable tbody');
    candTbody.innerHTML = filteredCands.length
      ? filteredCands.map(c => (
        `<tr>
          <td><span class="gpu-badge">${esc(c.gpu_name)}</span></td>
          <td><span class="name-strong">${esc(c.alias)}</span>${c.fresh ? '<span class="fresh-tag">新</span>' : ''}</td>
          <td>${esc(c.region_name)}</td>
          <td><span class="idle-strong">${c.idle}</span><span class="sub-id"> / ${c.total_gpu}</span></td>
          <td class="price-strong">¥${c.price.toFixed(3)}</td>
          <td class="mono sub-id">${esc(c.cuda)}</td>
          <td><div class="row-acts">
            <a class="act-link" href="https://www.autodl.com/create/${c.region_sign}/${c.machine_id}/${cfg.req_gpu_amount || 1}/payg" target="_blank" rel="noopener">去创建</a>
            ${cfg.clone_source_uuid ? `<a class="act-link act-link--alt clone-go" href="#" data-m="${esc(c.machine_id)}">克隆</a>` : ''}
          </div></td>
        </tr>`
      )).join('')
      : `<tr class="empty-row"><td class="empty-cell" colspan="7">
          <div class="empty-title">${gNames.length ? (isRunning ? '暂无空闲机器，持续监控中' : '监控未启动') : '尚未选择监控卡型'}</div>
          ${!gNames.length ? '<button class="btn btn--sm btn--primary" id="btnEmptyPick" type="button">选择卡型</button>' : ''}
        </td></tr>`;
    const emptyBtn = $('btnEmptyPick');
    if (emptyBtn) emptyBtn.onclick = () => openDrawer('strategy');

    // Instances Table
    $('instCount').textContent = String(insts.length);
    const sel = cfg.watch_boot_uuids;
    const instTbody = document.querySelector('#instTable tbody');
    instTbody.innerHTML = insts.length
      ? insts.map(i => {
        const w = sel == null || sel.includes(i.uuid);
        const stCls = i.status === 'running' ? 'st-badge is-ok' : 'st-badge';
        const stTxt = i.status === 'shutdown' ? '已关机' : (i.status === 'running' ? '运行中' : esc(i.status));
        const bootTag = (i.bootable && w) ? ' <span class="st-badge is-ok">可开机</span>' : '';
        const idleCell = i.gpu_idle_num == null
          ? '--'
          : `<span class="${i.bootable ? 'idle-strong' : 'mono'}">${i.gpu_idle_num}</span><span class="sub-id"> / ${i.gpu_all_num ?? ''}</span>`;
        const powerBtn = i.status === 'shutdown'
          ? `<a class="act-link power-go" href="#" data-u="${esc(i.uuid)}">开机</a>`
          : '';
        const isSrc = i.uuid === cfg.clone_source_uuid;
        return `<tr>
          <td><input type="checkbox" class="mini-check boot-w" data-u="${esc(i.uuid)}" ${w ? 'checked' : ''} aria-label="监控开机"></td>
          <td><input type="radio" name="cloneSrc" class="mini-radio clone-src" data-u="${esc(i.uuid)}" ${isSrc ? 'checked' : ''} ${i.status !== 'shutdown' ? 'disabled title="须关机才能克隆"' : ''} aria-label="设为克隆源"></td>
          <td><div class="name-strong">${esc(i.name) || '未命名'}</div><div class="mono sub-id" title="${esc(i.uuid)}">${esc(i.uuid)}</div></td>
          <td><span class="gpu-badge">${esc(i.gpu) || '--'}</span></td>
          <td>${esc(i.machine_alias) || '--'}</td>
          <td>${esc(i.region_name)}</td>
          <td><span class="${stCls}">${stTxt}</span>${bootTag}</td>
          <td class="mono">${idleCell}</td>
          <td><div class="row-acts">${powerBtn}<a class="act-link act-link--alt" href="https://www.autodl.com/console/instance/list" target="_blank" rel="noopener">控制台</a></div></td>
        </tr>`;
      }).join('')
      : `<tr class="empty-row"><td class="empty-cell" colspan="9"><div class="empty-title">${tokOk ? '暂无实例' : '连接账号后自动加载'}</div></td></tr>`;
    updateSrcPick();

    // Auto-resume when token arrives
    if (tokOk && !prevTokOk) {
      try { if (adlWin && !adlWin.closed) adlWin.close(); } catch (_) {}
      try { window.focus(); } catch (_) {}
      loadImages();
      loadInstances();
      fetchBalance();
      if (!s.running && gNames.length && s.config.monitor_enabled !== false) {
        api('/api/control', 'POST', { action: 'start' });
      }
    }
    prevTokOk = tokOk;

    // Alerts
    if (s.alert_seq !== lastAlertSeq && !firstLoad) {
      lastAlertSeq = s.alert_seq;
      const msg = s.alert_msg || (s.summary.length ? s.summary.map(g => `${g.gpu_name} x${g.idle_gpus}`).join(' ') : '');
      if (msg) {
        startAlarm();
        desktopNotify(msg);
      }
    }

    const cr = s.create_result;
    const crTs = (cr && cr.ts) || 0;
    curAlertKey = `${s.alert_seq}/${crTs}`;
    let bannerText = '';
    let bannerOk = false;
    if (curAlertKey !== dismissedKey) {
      if (cr && s.time - crTs < 900) {
        bannerText = cr.ok ? '已抢到实例，请前往 AutoDL 控制台查看' : '自动下单失败，可手动创建';
        bannerOk = Boolean(cr.ok);
      } else if (s.alert_msg) {
        bannerText = s.alert_msg;
      }
    }
    const ab = $('alertBar');
    ab.className = 'alert-bar' + (bannerOk ? ' is-ok' : '') + (bannerText ? ' is-show' : '');
    $('alertBarMsg').textContent = bannerText;
    if (!bannerText) stopAlarm();

    renderLogs(s.logs);
  }

  async function boot() {
    const port = location.port || '8920';
    const bm = "javascript:(()=>{const t=localStorage.getItem('token');"
      + "if(!t){alert('请先登录 AutoDL');location.href='https://www.autodl.com/login';}"
      + "else{location.href='http://127.0.0.1:" + port + "/?token='+encodeURIComponent(t);}})()";
    $('bmLink').href = bm;
    $('consoleCode').textContent =
      "fetch('http://127.0.0.1:" + port + "/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:localStorage.getItem('token')})}).then(()=>alert('Token 已导入'))";
    $('consoleCode').onclick = () => {
      navigator.clipboard.writeText($('consoleCode').textContent).then(() => showToast('已复制命令'));
    };

    try {
      const s = await api('/api/state');
      cfg = s.config || {};
      applyConfig();
    } catch (_) {}

    await Promise.all([loadGpuTypes(), loadRegions(), loadImages(), loadInstances(), fetchBalance()]);
    refresh();
    requestAnimationFrame(() => {
      syncSegThumb('mainSeg');
      syncSegThumb('drawerSeg');
    });
    setInterval(refresh, 1500);
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }

  boot();
})();
