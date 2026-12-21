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
    try { adlWin = window.open('https://www.autodl.com/login', '_blank'); }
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
    return api('/api/config', 'POST', patch);
  }

  function fmtTime(ts) {
    return ts ? new Date(ts * 1000).toLocaleTimeString() : '--';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  /* ---------- Custom Animated Dropdown Component ---------- */
  const allSelects = [];

  function closeAllSelects(except) {
    allSelects.forEach(s => {
      if (s !== except) s.close();
    });
  }

  function createSelect(mountEl, { placeholder = '请选择', options = [], onChange = () => {} }) {
    let curVal = '';
    let flatOpts = [];

    mountEl.innerHTML = `
      <button type="button" class="cselect-btn" aria-haspopup="listbox" aria-expanded="false">
        <span class="cselect-val is-placeholder">${esc(placeholder)}</span>
        <svg class="cselect-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      <div class="cselect-menu" role="listbox"></div>
    `;

    const btn = mountEl.querySelector('.cselect-btn');
    const valSpan = mountEl.querySelector('.cselect-val');
    const menu = mountEl.querySelector('.cselect-menu');

    const checkSvg = '<svg class="cselect-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

    function renderOptions(items) {
      flatOpts = [];
      let html = '';
      items.forEach(it => {
        if (it.group) {
          html += `<div class="cselect-group">${esc(it.group)}</div>`;
          (it.items || []).forEach(sub => {
            flatOpts.push(sub);
            html += `<button type="button" class="cselect-opt" role="option" data-v="${esc(sub.value)}"><span class="cselect-opt-txt">${esc(sub.label)}</span>${checkSvg}</button>`;
          });
        } else {
          flatOpts.push(it);
          html += `<button type="button" class="cselect-opt" role="option" data-v="${esc(it.value)}"><span class="cselect-opt-txt">${esc(it.label)}</span>${checkSvg}</button>`;
        }
      });
      menu.innerHTML = html;
      syncUI();
    }

    function syncUI() {
      const hit = flatOpts.find(o => o.value === curVal);
      valSpan.textContent = hit ? hit.label : placeholder;
      valSpan.classList.toggle('is-placeholder', !hit || curVal === '');
      menu.querySelectorAll('.cselect-opt').forEach(opt => {
        const sel = opt.dataset.v === curVal;
        opt.classList.toggle('is-selected', sel);
        opt.setAttribute('aria-selected', String(sel));
      });
    }

    function open() {
      closeAllSelects(inst);
      const rect = btn.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      mountEl.classList.toggle('is-up', spaceBelow < 220 && rect.top > spaceBelow);
      mountEl.classList.add('is-open');
      btn.setAttribute('aria-expanded', 'true');
    }

    function close() {
      mountEl.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
    }

    btn.onclick = e => {
      e.stopPropagation();
      mountEl.classList.contains('is-open') ? close() : open();
    };

    menu.onclick = e => {
      const opt = e.target.closest('.cselect-opt');
      if (!opt) return;
      e.stopPropagation();
      const next = opt.dataset.v;
      if (next !== curVal) {
        curVal = next;
        syncUI();
        onChange(curVal);
      }
      close();
    };

    const inst = {
      setValue(v) { curVal = v == null ? '' : String(v); syncUI(); },
      getValue() { return curVal; },
      setOptions(items) { renderOptions(items); },
      close,
    };

    renderOptions(options);
    allSelects.push(inst);
    return inst;
  }

  /* ---------- Animated Accordions ---------- */
  function bindAccordion(triggerId, boxId) {
    const btn = $(triggerId);
    const box = $(boxId);
    if (!btn || !box) return;
    btn.onclick = () => {
      const open = box.classList.toggle('is-open');
      btn.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', String(open));
    };
  }

  bindAccordion('accTokMore', 'tokMoreBox');
  bindAccordion('accOrderMore', 'orderMoreBox');
  bindAccordion('accAdvNotify', 'advNotifyBox');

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

  /* ---------- Account Popover ---------- */
  function togglePopover(force) {
    const pop = $('acctPopover');
    const next = typeof force === 'boolean' ? force : !pop.classList.contains('is-open');
    pop.classList.toggle('is-open', next);
    $('acctPill').setAttribute('aria-expanded', String(next));
  }

  $('acctPill').onclick = e => {
    e.stopPropagation();
    closeAllSelects();
    togglePopover();
  };

  $('acctPopover').onclick = e => e.stopPropagation();

  document.addEventListener('click', () => {
    closeAllSelects();
    togglePopover(false);
  });

  /* ---------- Sliding Segmented Control ---------- */
  function syncSegThumb() {
    const seg = $('mainSeg');
    if (!seg) return;
    const thumb = seg.querySelector('.seg-thumb');
    const active = seg.querySelector('.seg-btn.is-on');
    if (!thumb || !active) return;
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.transform = `translateX(${active.offsetLeft - 3}px)`;
  }

  function setMainTab(tab) {
    const isMarket = tab !== 'inst';
    $('tabMarket').classList.toggle('is-on', isMarket);
    $('tabMarket').setAttribute('aria-selected', String(isMarket));
    $('tabInst').classList.toggle('is-on', !isMarket);
    $('tabInst').setAttribute('aria-selected', String(!isMarket));
    $('paneMarket').classList.toggle('is-on', isMarket);
    $('paneInst').classList.toggle('is-on', !isMarket);
    syncSegThumb();
    try { localStorage.setItem('radar_tab', isMarket ? 'market' : 'inst'); } catch (_) {}
  }

  $('tabMarket').onclick = () => setMainTab('market');
  $('tabInst').onclick = () => setMainTab('inst');
  try {
    if (localStorage.getItem('radar_tab') === 'inst') setMainTab('inst');
  } catch (_) {}
  window.addEventListener('resize', syncSegThumb);

  /* ---------- Log Collapse ---------- */
  $('logHead').onclick = e => {
    if (e.target.closest('button')) return;
    const collapsed = $('logCard').classList.toggle('is-collapsed');
    try { localStorage.setItem('radar_log_collapsed', collapsed ? '1' : '0'); } catch (_) {}
  };
  try {
    const lc = localStorage.getItem('radar_log_collapsed');
    if (lc === '0') $('logCard').classList.remove('is-collapsed');
  } catch (_) {}

  /* ---------- Right Drawer ---------- */
  function openDrawer() {
    togglePopover(false);
    $('drawerBackdrop').classList.add('is-open');
    $('drawer').classList.add('is-open');
    $('drawer').setAttribute('aria-hidden', 'false');
  }

  function closeDrawer() {
    closeAllSelects();
    $('drawerBackdrop').classList.remove('is-open');
    $('drawer').classList.remove('is-open');
    $('drawer').setAttribute('aria-hidden', 'true');
  }

  $('btnOpenDrawer').onclick = openDrawer;
  $('btnCloseDrawer').onclick = closeDrawer;
  $('drawerBackdrop').onclick = closeDrawer;

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeAllSelects();
      togglePopover(false);
      if ($('drawer').classList.contains('is-open')) closeDrawer();
    }
  });

  /* ---------- Custom Selects Instances ---------- */
  const csGrabMode = createSelect($('csGrabMode'), {
    options: [
      { value: 'image', label: '新建实例 (镜像)' },
      { value: 'clone', label: '克隆已有实例' },
    ],
    onChange: v => {
      save({ grab_mode: v });
      syncProgressiveUI();
    },
  });

  const csImage = createSelect($('csImage'), {
    placeholder: '选择镜像',
    options: [],
    onChange: v => {
      save(v.startsWith('priv:')
        ? { private_image_uuid: v.slice(5), base_image_uuid: '' }
        : { base_image_uuid: v, private_image_uuid: '' });
    },
  });

  const csChargeType = createSelect($('csChargeType'), {
    options: [
      { value: 'payg', label: '按量计费' },
      { value: 'daily', label: '包日' },
      { value: 'weekly', label: '包周' },
      { value: 'monthly', label: '包月' },
    ],
    onChange: v => {
      save({ charge_type: v });
      syncProgressiveUI();
    },
  });

  const csAlertMode = createSelect($('csAlertMode'), {
    options: [
      { value: 'first', label: '卡型从无到有' },
      { value: 'new', label: '每台新空闲机器' },
    ],
    onChange: v => save({ alert_mode: v }),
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
    const w = 64;
    const h = 20;
    const mx = Math.max(...pts, 1);
    const step = w / (pts.length - 1);
    const coords = pts
      .map((v, i) => `${(i * step).toFixed(1)},${(h - 3 - (v / mx) * (h - 6)).toFixed(1)}`)
      .join(' ');
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${coords}" fill="none" stroke="var(--emerald)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  /* ---------- Region-Switched Multi-GPU Target Selector ---------- */
  let regionMap = new Map(); // region_name -> [region_sign, ...]
  let viewingRegion = '';

  function getTargets() {
    return (cfg.targets && typeof cfg.targets === 'object') ? cfg.targets : {};
  }

  function flattenTargets(targets) {
    const regSet = new Set();
    const gpuSet = new Set();
    Object.values(targets).forEach(entry => {
      if (!entry || !entry.gpu_names || !entry.gpu_names.length) return;
      (entry.region_signs || []).forEach(s => regSet.add(s));
      entry.gpu_names.forEach(g => gpuSet.add(g));
    });
    return {
      region_sign_list: [...regSet],
      gpu_names: [...gpuSet],
    };
  }

  async function commitTargets(nextTargets) {
    // 清理掉空卡型的地区项
    const cleaned = {};
    Object.entries(nextTargets).forEach(([rName, entry]) => {
      const gpus = (entry && entry.gpu_names || []).filter(Boolean);
      const signs = (entry && entry.region_signs || []).filter(Boolean);
      if (gpus.length && signs.length) {
        cleaned[rName] = { region_signs: signs, gpu_names: gpus };
      }
    });
    const flat = flattenTargets(cleaned);
    await save({ targets: cleaned, ...flat });
    renderTargetSelectionUI();
    refresh();
  }

  function renderTargetSelectionUI() {
    const targets = getTargets();
    const entries = Object.entries(targets);
    let totalCombos = 0;
    entries.forEach(([, e]) => { totalCombos += (e.gpu_names || []).length; });

    // 更新地区按钮的浏览态 & 已选卡数角标
    document.querySelectorAll('#regionChips .chip').forEach(el => {
      const rName = el.dataset.name;
      const cnt = (targets[rName] && targets[rName].gpu_names ? targets[rName].gpu_names.length : 0);
      el.classList.toggle('is-viewing', rName === viewingRegion);
      el.classList.toggle('has-sel', cnt > 0);
      el.querySelector('.chip-cnt').textContent = cnt ? String(cnt) : '';
    });

    // 更新当前浏览地区的卡型高亮
    const curGpus = new Set((targets[viewingRegion] && targets[viewingRegion].gpu_names) || []);
    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      el.classList.toggle('is-sel', curGpus.has(el.dataset.g));
    });

    // 更新汇总角标与顶栏按钮文案
    const pill = $('targetSummaryPill');
    if (pill) {
      pill.textContent = totalCombos ? `${entries.length} 区 · ${totalCombos} 卡` : '未选';
      pill.className = 'count-pill' + (totalCombos ? '' : ' is-zero');
    }
    const lbl = $('btnDrawerLabel');
    if (lbl) {
      if (totalCombos === 1) {
        const [rn, ent] = entries[0];
        lbl.textContent = `${rn} · ${ent.gpu_names[0]}`;
      } else if (totalCombos > 1) {
        lbl.textContent = `配置 · ${entries.length}区${totalCombos}卡`;
      } else {
        lbl.textContent = '配置';
      }
    }

    // 渲染已选「地区 · 卡型 ×」胶囊条
    const sumBox = $('selSummary');
    const tagsBox = $('selTags');
    if (sumBox && tagsBox) {
      sumBox.classList.toggle('is-show', totalCombos > 0);
      const html = [];
      entries.forEach(([rName, ent]) => {
        (ent.gpu_names || []).forEach(g => {
          html.push(
            `<span class="sel-tag"><span class="sel-tag-reg">${esc(rName)}</span><span>${esc(g)}</span><button type="button" data-r="${esc(rName)}" data-g="${esc(g)}" aria-label="移除">×</button></span>`
          );
        });
      });
      tagsBox.innerHTML = html.join('');
    }
  }

  $('selTags').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-r][data-g]');
    if (!btn) return;
    const rName = btn.dataset.r;
    const gName = btn.dataset.g;
    const next = JSON.parse(JSON.stringify(getTargets()));
    if (next[rName]) {
      next[rName].gpu_names = (next[rName].gpu_names || []).filter(x => x !== gName);
    }
    await commitTargets(next);
  });

  $('btnClearTargets').onclick = async () => {
    await commitTargets({});
  };

  let gpuLoadSeq = 0;
  async function loadGpuTypesForRegion(rName) {
    const seq = ++gpuLoadSeq;
    viewingRegion = rName || '';
    renderTargetSelectionUI();

    const signs = regionMap.get(viewingRegion) || [];
    if (!viewingRegion || !signs.length) {
      $('gpuRegionLabel').textContent = '请选择地区查看卡型';
      $('gpuChips').innerHTML = '';
      return;
    }

    $('gpuRegionLabel').textContent = `${viewingRegion} 可选卡型（可多选）`;
    $('gpuChips').innerHTML = '<span class="note-line">加载中...</span>';

    let r;
    try { r = await api('/api/gpu_types?regions=' + encodeURIComponent(signs.join(','))); }
    catch (_) { r = {}; }
    if (seq !== gpuLoadSeq) return;

    const list = (r.data || []).sort((a, b) => (b.gpu_rank || 0) - (a.gpu_rank || 0));
    if (!list.length) {
      $('gpuChips').innerHTML = '<span class="note-line">该地区暂无可用卡型</span>';
      return;
    }

    $('gpuChips').innerHTML = list.map(g => (
      `<button type="button" class="chip" data-g="${esc(g.gpu_name)}">${esc(g.gpu_name)}<span class="chip-cnt"></span></button>`
    )).join('');

    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      el.onclick = async () => {
        const gName = el.dataset.g;
        const next = JSON.parse(JSON.stringify(getTargets()));
        const cur = next[viewingRegion] || { region_signs: signs.slice(), gpu_names: [] };
        const idx = cur.gpu_names.indexOf(gName);
        if (idx >= 0) cur.gpu_names.splice(idx, 1);
        else cur.gpu_names.push(gName);
        next[viewingRegion] = cur;
        await commitTargets(next);
      };
    });
    renderTargetSelectionUI();
  }

  async function loadRegions() {
    let r;
    try { r = await api('/api/regions'); } catch (_) { r = {}; }
    regionMap = new Map();
    (r.data || []).forEach(x => {
      if (!regionMap.has(x.region_name)) regionMap.set(x.region_name, []);
      regionMap.get(x.region_name).push(x.region_sign);
    });
    if (!regionMap.size) {
      $('regionChips').innerHTML = '<span class="note-line">地区加载失败</span>';
      return;
    }

    // 兼容迁移旧配置（无 targets 但有 region_sign_list + gpu_names）
    const existingTargets = getTargets();
    if (!Object.keys(existingTargets).length && (cfg.gpu_names || []).length) {
      const savedSigns = cfg.region_sign_list || [];
      const migrated = {};
      for (const [name, signs] of regionMap.entries()) {
        if (savedSigns.length && signs.some(s => savedSigns.includes(s))) {
          migrated[name] = { region_signs: signs.slice(), gpu_names: (cfg.gpu_names || []).slice() };
        }
      }
      if (Object.keys(migrated).length) {
        cfg.targets = migrated;
        await save({ targets: migrated });
      }
    }

    $('regionChips').innerHTML = [...regionMap.entries()].map(([name, signs]) => (
      `<button type="button" class="chip" data-name="${esc(name)}" title="${signs.join(', ')}">${esc(name)}<span class="chip-cnt"></span></button>`
    )).join('');

    document.querySelectorAll('#regionChips .chip').forEach(el => {
      el.onclick = () => loadGpuTypesForRegion(el.dataset.name);
    });

    // 默认聚焦到第一个已选地区，否则聚焦第一个地区
    const firstSelected = Object.keys(getTargets()).find(n => regionMap.has(n));
    const initialRegion = firstSelected || [...regionMap.keys()][0];
    await loadGpuTypesForRegion(initialRegion);
  }

  async function loadImages() {
    let r;
    try { r = await api('/api/images'); } catch (_) { return; }
    const d = r.data || {};
    const base = d.base || [];
    const priv = d.private || [];
    const groups = [];
    if (priv.length) {
      groups.push({
        group: '私有镜像',
        items: priv.map(i => ({
          value: 'priv:' + i.image_uuid,
          label: `${i.image_name || i.name || i.image_uuid}${i.cuda_v ? ' / cuda' + i.cuda_v : ''}`,
        })),
      });
    }
    if (base.length) {
      groups.push({
        group: '基础镜像',
        items: base.map(i => ({
          value: i.uuid,
          label: `${i.framework_name} ${i.framework_version} / py${i.python_version} / cuda${i.cuda_version}`,
        })),
      });
    }
    csImage.setOptions(groups);
    if (cfg.private_image_uuid) csImage.setValue('priv:' + cfg.private_image_uuid);
    else if (cfg.base_image_uuid) csImage.setValue(cfg.base_image_uuid);
  }

  async function loadInstances() {
    try { extInsts = (await api('/api/instances')).data || []; }
    catch (_) { extInsts = []; }
  }

  async function fetchBalance() {
    try {
      const r = await api('/api/balance');
      if (r.data && r.data.assets != null) balanceVal = (r.data.assets || 0) / 1000;
    } catch (_) {}
  }

  /* ---------- Progressive Disclosure Logic ---------- */
  function syncProgressiveUI() {
    const armed = Boolean(cfg.auto_create);
    const isClone = (cfg.grab_mode || 'image') === 'clone';
    const isPrepay = (cfg.charge_type || 'payg') !== 'payg';
    const winOn = Boolean(cfg.grab_window_enable);

    $('actionGroup').classList.toggle('is-armed', armed);
    $('autoOrderBox').classList.toggle('is-open', armed);
    $('imageCollapse').classList.toggle('is-open', !isClone);
    $('cloneCollapse').classList.toggle('is-open', isClone);
    $('prepayCollapse').classList.toggle('is-open', isPrepay);
    $('windowCollapse').classList.toggle('is-open', winOn);
  }

  const bindings = [
    ['interval', 'interval', v => +v],
    ['reqGpu', 'req_gpu_amount', v => +v],
    ['maxPrice', 'max_price', v => +v],
    ['notifySound', 'notify_sound', v => v],
    ['autoOpen', 'auto_open_page', v => v],
    ['webhook', 'webhook_url', v => v],
    ['alertCooldown', 'alert_cooldown', v => +v],
    ['alarmDuration', 'alarm_duration', v => +v],
    ['verifyTtl', 'verify_ttl', v => +v],
    ['autoCreate', 'auto_create', v => v],
    ['autoStop', 'auto_stop_after_create', v => v],
    ['prepayDuration', 'prepay_duration', v => +v],
    ['expandDisk', 'expand_data_disk_gb', v => +v],
    ['grabWindowEn', 'grab_window_enable', v => v],
    ['grabStart', 'grab_start', v => v],
    ['grabEnd', 'grab_end', v => v],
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
    $('alertCooldown').value = cfg.alert_cooldown;
    $('alarmDuration').value = cfg.alarm_duration;
    $('verifyTtl').value = cfg.verify_ttl;
    $('autoCreate').checked = !!cfg.auto_create;
    $('autoStop').checked = !!cfg.auto_stop_after_create;
    $('prepayDuration').value = cfg.prepay_duration;
    $('expandDisk').value = cfg.expand_data_disk_gb;
    $('grabWindowEn').checked = !!cfg.grab_window_enable;
    $('grabStart').value = cfg.grab_start || '00:00';
    $('grabEnd').value = cfg.grab_end || '23:59';
    $('cloneDataDisk').checked = cfg.clone_copy_data_disk !== false;
    $('cloneSparse').checked = cfg.clone_ft_sparse !== false;
    $('watchBoot').checked = cfg.watch_boot !== false;
    $('autoPowerOn').checked = !!cfg.auto_power_on;
    $('instName').value = cfg.instance_name || '';
    $('lowBalance').value = cfg.low_balance || 0;

    csGrabMode.setValue(cfg.grab_mode || 'image');
    csChargeType.setValue(cfg.charge_type || 'payg');
    csAlertMode.setValue(cfg.alert_mode || 'first');
    if (cfg.private_image_uuid) csImage.setValue('priv:' + cfg.private_image_uuid);
    else if (cfg.base_image_uuid) csImage.setValue(cfg.base_image_uuid);
    syncProgressiveUI();
  }

  bindings.forEach(([id, key, conv]) => {
    const el = $(id);
    el.onchange = async () => {
      await save({ [key]: conv(el.type === 'checkbox' ? el.checked : el.value) });
      syncProgressiveUI();
      if (key === 'req_gpu_amount' || key === 'max_price') refresh();
    };
  });

  /* ---------- Clone Source & Table Actions ---------- */
  function updateSrcPick() {
    const src = lastInsts.find(i => i.uuid === cfg.clone_source_uuid);
    const link = '<a href="#" id="goPickClone">去实例表选择</a>';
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
    const reg = d.region_name ? `${d.region_name} ` : '';
    $('cloneSrcInfo').textContent = `${reg}${d.framework} CUDA ${d.cuda} 数据盘 ${used}G${d.status === 'shutdown' ? '' : ' (未关机)'}`;
  }

  $('gpuStrip').addEventListener('click', e => {
    const tile = e.target.closest('.gpu-tile[data-gpu]');
    if (!tile) return;
    const g = tile.dataset.gpu;
    activeGpuFilter = activeGpuFilter === g ? '' : g;
    $('gpuFilterTag').style.display = activeGpuFilter ? '' : 'none';
    $('gpuFilterText').textContent = activeGpuFilter;
    refresh();
  });

  $('btnClearGpuFilter').onclick = () => {
    activeGpuFilter = '';
    $('gpuFilterTag').style.display = 'none';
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

  /* ---------- Start/Stop & Token ---------- */
  $('btnToggleRun').onclick = async () => {
    if (isRunning) {
      await api('/api/control', 'POST', { action: 'stop' });
      stopAlarm();
      showToast('监控已停止');
    } else {
      if (!(cfg.gpu_names && cfg.gpu_names.length) && !cfg.watch_boot) {
        openDrawer();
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
    const btn = $('btnAutoTok');
    btn.disabled = true;
    $('autoTokHint').textContent = '正在同步浏览器登录状态...';
    try {
      const r = await api('/api/auto_token');
      if (r.ok) {
        $('autoTokHint').textContent = '已同步登录状态';
        showToast('账号已连接');
        togglePopover(false);
        await Promise.all([loadImages(), loadInstances(), fetchBalance()]);
        refresh();
      } else {
        const msg = r.stale ? '浏览器登录已过期，请先点「去官网登录」重新登录' : '未检测到浏览器登录，请先点「去官网登录」';
        $('autoTokHint').textContent = msg;
        showToast(msg);
      }
    } finally {
      btn.disabled = false;
    }
  };

  async function saveManualToken() {
    const val = $('tokenIn').value.trim();
    if (!val) { showToast('请先粘贴 Token'); return; }
    const btn = $('btnSaveTok');
    btn.disabled = true;
    $('autoTokHint').textContent = '校验 Token 中...';
    try {
      const r = await api('/api/config', 'POST', { token: val });
      $('tokenIn').value = '';
      if (r.token_valid) {
        $('autoTokHint').textContent = 'Token 有效，已连接';
        showToast('账号已连接');
        togglePopover(false);
        await Promise.all([loadImages(), loadInstances(), fetchBalance()]);
      } else {
        $('autoTokHint').textContent = 'Token 无效或已过期，请核对后重试';
        showToast('Token 无效或已过期');
      }
      refresh();
    } finally {
      btn.disabled = false;
    }
  }

  $('btnSaveTok').onclick = saveManualToken;
  $('tokenIn').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveManualToken();
    }
  });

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

  /* ---------- Refresh Loop ---------- */
  async function refresh() {
    let s;
    try { s = await api('/api/state'); } catch (_) { return; }
    cfg = s.config;
    isRunning = Boolean(s.running);

    const runBtn = $('btnToggleRun');
    runBtn.className = 'btn ' + (isRunning ? 'btn--running' : 'btn--primary');
    $('runDot').style.display = isRunning ? '' : 'none';
    $('runBtnLabel').textContent = isRunning ? '监控中' : '开始监控';

    const tokOk = s.has_token && !s.token_error;
    const acctPill = $('acctPill');
    if (!tokOk) {
      acctPill.className = 'pill pill--btn is-warn';
      $('acctText').textContent = s.has_token ? '登录已失效' : '未登录';
    } else if (s.low_balance != null) {
      acctPill.className = 'pill pill--btn is-err';
      $('acctText').textContent = `¥${s.low_balance.toFixed(2)} 偏低`;
    } else {
      acctPill.className = 'pill pill--btn is-ok';
      $('acctText').textContent = balanceVal != null ? `¥${balanceVal.toFixed(2)}` : '已连接';
    }

    const retrySec = (s.retry_at && s.retry_at > s.time) ? Math.ceil(s.retry_at - s.time) : 0;
    const pollPill = $('pollPill');
    if (retrySec) {
      pollPill.textContent = `退避 ${retrySec}s`;
      pollPill.className = 'pill is-err';
      pollPill.style.display = '';
    } else if (s.last_poll) {
      pollPill.textContent = `${fmtTime(s.last_poll)} ${s.poll_ms}ms`;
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
    syncProgressiveUI();
    renderTargetSelectionUI();

    if (cfg.grab_mode === 'clone' && cfg.clone_source_uuid && cfg.clone_source_uuid !== lastSrcShown) {
      lastSrcShown = cfg.clone_source_uuid;
      showCloneSrc();
    }

    // Live Per-GPU Filter Strip (only useful when multiple GPU types exist)
    const strip = $('gpuStrip');
    if (s.summary.length > 1) {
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
        $('gpuFilterTag').style.display = 'none';
      }
    }

    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      const hit = s.candidates
        .filter(c => c.region_name === viewingRegion && c.gpu_name === el.dataset.g)
        .reduce((acc, c) => acc + (c.idle || 0), 0);
      el.querySelector('.chip-cnt').textContent = hit ? String(hit) : '';
    });

    const gNames = cfg.gpu_names || [];
    const filteredCands = activeGpuFilter
      ? s.candidates.filter(c => c.gpu_name === activeGpuFilter)
      : s.candidates;
    $('candCount').textContent = String(filteredCands.length);
    const srcInst = lastInsts.find(i => i.uuid === cfg.clone_source_uuid);
    const srcReg = srcInst ? (srcInst.region_name || '') : '';
    const candTbody = document.querySelector('#candTable tbody');
    candTbody.innerHTML = filteredCands.length
      ? filteredCands.map(c => {
        const canClone = Boolean(cfg.clone_source_uuid) && (!srcReg || !c.region_name || srcReg === c.region_name);
        return `<tr>
          <td><span class="gpu-badge">${esc(c.gpu_name)}</span></td>
          <td><span class="name-strong">${esc(c.alias)}</span>${c.fresh ? '<span class="fresh-tag">新</span>' : ''}</td>
          <td>${esc(c.region_name)}</td>
          <td><span class="idle-strong">${c.idle}</span><span class="sub-id"> / ${c.total_gpu}</span></td>
          <td class="price-strong">¥${c.price.toFixed(3)}</td>
          <td class="mono sub-id">${esc(c.cuda)}</td>
          <td><div class="row-acts">
            <a class="act-link" href="https://www.autodl.com/create/${c.region_sign}/${c.machine_id}/${cfg.req_gpu_amount || 1}/payg" target="_blank" rel="noopener">去创建</a>
            ${canClone ? `<a class="act-link act-link--alt clone-go" href="#" data-m="${esc(c.machine_id)}">克隆</a>` : ''}
          </div></td>
        </tr>`;
      }).join('')
      : `<tr class="empty-row"><td class="empty-cell" colspan="7">
          <div class="empty-title">${gNames.length ? (isRunning ? '暂无空闲机器' : '点击右上角开始监控') : '尚未选择监控卡型'}</div>
          ${!gNames.length ? '<button class="btn btn--sm btn--primary" id="btnEmptyPick" type="button">选择卡型</button>' : ''}
        </td></tr>`;
    const emptyBtn = $('btnEmptyPick');
    if (emptyBtn) emptyBtn.onclick = openDrawer;

    const insts = lastInsts = (s.instances && s.instances.length) ? s.instances : extInsts;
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
    requestAnimationFrame(syncSegThumb);

    if (tokOk && !prevTokOk) {
      try { if (adlWin && !adlWin.closed) adlWin.close(); } catch (_) {}
      try { window.focus(); } catch (_) {}
      if (viewingRegion) loadGpuTypesForRegion(viewingRegion);
      loadImages();
      loadInstances();
      fetchBalance();
      if (!s.running && gNames.length && s.config.monitor_enabled !== false) {
        api('/api/control', 'POST', { action: 'start' });
      }
    }
    prevTokOk = tokOk;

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

    await loadRegions();
    await Promise.all([loadImages(), loadInstances(), fetchBalance()]);
    refresh();
    requestAnimationFrame(syncSegThumb);
    setInterval(refresh, 1500);
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }

  boot();
})();
