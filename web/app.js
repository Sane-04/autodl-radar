(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  /* ---------- Global Platform State ---------- */
  let platform = 'adl'; // 'adl' | 'gp'
  let mainTab = 'market'; // 'market' | 'inst'
  let audioCtx = null;
  let alarmTimer = null;
  let toastTimer = null;

  /* ---------- AutoDL State ---------- */
  let cfg = {};
  let adlState = null;
  let adlRunning = false;
  let balanceVal = null;
  let lastAlertSeq = 0;
  let adlFirstLoad = true;
  let prevTokOk = false;
  let adlWin = null;
  let lastInsts = [];
  let extInsts = [];
  let adlDismissedKey = '';
  let adlCurAlertKey = '';
  let lastSrcShown = '';
  let adlGpuFilter = '';

  /* ---------- Zhichuan State ---------- */
  let gpCfg = {};
  let gpState = null;
  let gpRunning = false;
  let gpLastAlertSeq = 0;
  let gpFirstLoad = true;
  let gpPrevTokOk = false;
  let gpWin = null;
  let gpInsts = [];
  let gpDismissedKey = '';
  let gpCurAlertKey = '';
  let gpGpuFilter = '';
  let gpMeta = { datacenters: [], gpu_names: [], dc_gpu_map: {} };
  let gpViewingDcId = '';

  function openAdl() {
    try { adlWin = window.open('https://www.autodl.com/login', '_blank'); }
    catch (_) { adlWin = null; }
  }

  function openGp() {
    try { gpWin = window.open('https://gpuhome.cc/auth/login', '_blank'); }
    catch (_) { gpWin = null; }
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

  function saveAdl(patch) {
    Object.assign(cfg, patch);
    return api('/api/config', 'POST', patch);
  }

  function saveGp(patch) {
    Object.assign(gpCfg, patch);
    return api('/api/gp/config', 'POST', patch);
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
  bindAccordion('accGpTokMore', 'gpTokMoreBox');
  bindAccordion('accGpOrderMore', 'gpOrderMoreBox');
  bindAccordion('accGpAdvNotify', 'gpAdvNotifyBox');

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

  /* ---------- Sliding Segmented Controls ---------- */
  function syncSeg(segId) {
    const seg = $(segId);
    if (!seg) return;
    const thumb = seg.querySelector('.seg-thumb');
    const active = seg.querySelector('.seg-btn.is-on');
    if (!thumb || !active) return;
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.transform = `translateX(${active.offsetLeft - 3}px)`;
  }

  function syncAllSegs() {
    syncSeg('platSeg');
    syncSeg('mainSeg');
  }

  function syncActivePanes() {
    const isAdl = platform === 'adl';
    const isMarket = mainTab !== 'inst';

    $('paneAdlMarket').classList.toggle('is-on', isAdl && isMarket);
    $('paneAdlInst').classList.toggle('is-on', isAdl && !isMarket);
    $('paneGpMarket').classList.toggle('is-on', !isAdl && isMarket);
    $('paneGpInst').classList.toggle('is-on', !isAdl && !isMarket);

    $('acctAdlPane').style.display = isAdl ? '' : 'none';
    $('acctGpPane').style.display = isAdl ? 'none' : '';
    $('drawerAdl').style.display = isAdl ? '' : 'none';
    $('drawerGp').style.display = isAdl ? 'none' : '';
    $('drawerTitle').textContent = isAdl ? 'AutoDL 监控配置' : '智川云 监控配置';

    $('marketLink').href = isAdl
      ? 'https://www.autodl.com/market/list'
      : 'https://gpuhome.cc/market/create-instance';
    $('btnRefreshInst').style.display = !isMarket ? '' : 'none';

    const curFilter = isAdl ? adlGpuFilter : gpGpuFilter;
    $('gpuFilterTag').style.display = curFilter ? '' : 'none';
    $('gpuFilterText').textContent = curFilter;
  }

  function setMainTab(tab) {
    mainTab = tab === 'inst' ? 'inst' : 'market';
    const isMarket = mainTab !== 'inst';
    $('tabMarket').classList.toggle('is-on', isMarket);
    $('tabMarket').setAttribute('aria-selected', String(isMarket));
    $('tabInst').classList.toggle('is-on', !isMarket);
    $('tabInst').setAttribute('aria-selected', String(!isMarket));
    syncActivePanes();
    syncSeg('mainSeg');
    if (!isMarket) {
      if (platform === 'adl') loadInstances();
      else loadGpInstances();
    }
    try { localStorage.setItem('radar_tab', mainTab); } catch (_) {}
  }

  function setPlatform(next) {
    platform = next === 'gp' ? 'gp' : 'adl';
    const isAdl = platform === 'adl';
    $('platAdl').classList.toggle('is-on', isAdl);
    $('platAdl').setAttribute('aria-selected', String(isAdl));
    $('platGp').classList.toggle('is-on', !isAdl);
    $('platGp').setAttribute('aria-selected', String(!isAdl));
    closeAllSelects();
    togglePopover(false);
    syncActivePanes();
    renderActivePlatform();
    requestAnimationFrame(syncAllSegs);
    if (!isAdl && !gpMeta.datacenters.length) {
      loadGpMeta();
    }
    try { localStorage.setItem('radar_platform', platform); } catch (_) {}
  }

  $('platAdl').onclick = () => setPlatform('adl');
  $('platGp').onclick = () => setPlatform('gp');
  $('tabMarket').onclick = () => setMainTab('market');
  $('tabInst').onclick = () => setMainTab('inst');
  $('btnRefreshInst').onclick = async () => {
    if (platform === 'adl') {
      await loadInstances();
    } else {
      await loadGpInstances();
    }
    renderActivePlatform();
    showToast('已刷新实例列表');
  };
  window.addEventListener('resize', syncAllSegs);

  /* ---------- Log Collapse ---------- */
  $('logHead').onclick = e => {
    if (e.target.closest('button')) return;
    const collapsed = $('logCard').classList.toggle('is-collapsed');
    try { localStorage.setItem('radar_log_collapsed', collapsed ? '1' : '0'); } catch (_) {}
  };
  try {
    if (localStorage.getItem('radar_log_collapsed') === '0') {
      $('logCard').classList.remove('is-collapsed');
    }
  } catch (_) {}

  /* ---------- Right Drawer ---------- */
  function openDrawer() {
    togglePopover(false);
    $('drawerBackdrop').classList.add('is-open');
    $('drawer').classList.add('is-open');
    $('drawer').setAttribute('aria-hidden', 'false');
    if (platform === 'gp' && !gpMeta.datacenters.length) {
      loadGpMeta();
    }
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
      saveAdl({ grab_mode: v });
      syncProgressiveAdlUI();
    },
  });

  const csImage = createSelect($('csImage'), {
    placeholder: '选择镜像',
    options: [],
    onChange: v => {
      saveAdl(v.startsWith('priv:')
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
      saveAdl({ charge_type: v });
      syncProgressiveAdlUI();
    },
  });

  const csAlertMode = createSelect($('csAlertMode'), {
    options: [
      { value: 'first', label: '卡型从无到有' },
      { value: 'new', label: '每台新空闲机器' },
    ],
    onChange: v => saveAdl({ alert_mode: v }),
  });

  const csGpImage = createSelect($('csGpImage'), {
    placeholder: '选择镜像',
    options: [],
    onChange: v => {
      if (v) saveGp({ image_id: Number(v) });
    },
  });

  const csGpChargeType = createSelect($('csGpChargeType'), {
    options: [
      { value: 'payg', label: '按量计费' },
      { value: 'daily', label: '包日' },
      { value: 'weekly', label: '包周' },
      { value: 'monthly', label: '包月' },
    ],
    onChange: v => {
      saveGp({ charge_type: v });
      syncProgressiveGpUI();
    },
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

  function startAlarm(soundOn, durSec) {
    if (alarmTimer || !soundOn) return;
    beep();
    alarmTimer = setInterval(beep, 500);
    if (durSec > 0) setTimeout(stopAlarm, durSec * 1000);
    $('btnMute').style.display = '';
  }

  function stopAlarm() {
    clearInterval(alarmTimer);
    alarmTimer = null;
    $('btnMute').style.display = 'none';
  }

  function desktopNotify(title, text) {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
      new Notification(title || 'GPU Radar', { body: text });
    } else if (Notification.permission !== 'denied') {
      Notification.requestPermission();
    }
  }

  $('btnMute').onclick = stopAlarm;
  $('btnDismissAlert').onclick = () => {
    if (platform === 'adl') adlDismissedKey = adlCurAlertKey;
    else gpDismissedKey = gpCurAlertKey;
    $('alertBar').classList.remove('is-show');
    stopAlarm();
  };
  $('btnTestAlarm').onclick = () => {
    startAlarm(true, cfg.alarm_duration || 4);
    desktopNotify('GPU Radar · AutoDL', '测试通知');
    showToast('已发送测试报警');
  };
  $('btnGpTestAlarm').onclick = () => {
    startAlarm(true, gpCfg.alarm_duration || 4);
    desktopNotify('GPU Radar · 智川云', '测试通知');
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

  /* =====================================================================
   * AutoDL Region-Scoped Multi-GPU Target Selector
   * ===================================================================== */
  let regionMap = new Map();
  let viewingRegion = '';

  function getAdlTargets() {
    return (cfg.targets && typeof cfg.targets === 'object') ? cfg.targets : {};
  }

  function flattenAdlTargets(targets) {
    const regSet = new Set();
    const gpuSet = new Set();
    Object.values(targets).forEach(entry => {
      if (!entry || !entry.gpu_names || !entry.gpu_names.length) return;
      (entry.region_signs || []).forEach(s => regSet.add(s));
      entry.gpu_names.forEach(g => gpuSet.add(g));
    });
    return { region_sign_list: [...regSet], gpu_names: [...gpuSet] };
  }

  async function commitAdlTargets(nextTargets) {
    const cleaned = {};
    Object.entries(nextTargets).forEach(([rName, entry]) => {
      const gpus = (entry && entry.gpu_names || []).filter(Boolean);
      const signs = (entry && entry.region_signs || []).filter(Boolean);
      if (gpus.length && signs.length) {
        cleaned[rName] = { region_signs: signs, gpu_names: gpus };
      }
    });
    const flat = flattenAdlTargets(cleaned);
    await saveAdl({ targets: cleaned, ...flat });
    renderAdlTargetUI();
    refreshAll();
  }

  function renderAdlTargetUI() {
    const targets = getAdlTargets();
    const entries = Object.entries(targets);
    let totalCombos = 0;
    entries.forEach(([, e]) => { totalCombos += (e.gpu_names || []).length; });

    document.querySelectorAll('#regionChips .chip').forEach(el => {
      const rName = el.dataset.name;
      const cnt = (targets[rName] && targets[rName].gpu_names ? targets[rName].gpu_names.length : 0);
      el.classList.toggle('is-viewing', rName === viewingRegion);
      el.classList.toggle('has-sel', cnt > 0);
      el.querySelector('.chip-cnt').textContent = cnt ? String(cnt) : '';
    });

    const curGpus = new Set((targets[viewingRegion] && targets[viewingRegion].gpu_names) || []);
    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      el.classList.toggle('is-sel', curGpus.has(el.dataset.g));
    });

    const pill = $('targetSummaryPill');
    if (pill) {
      pill.textContent = totalCombos ? `${entries.length} 区 · ${totalCombos} 卡` : '未选';
      pill.className = 'count-pill' + (totalCombos ? '' : ' is-zero');
    }

    if (platform === 'adl') {
      const lbl = $('btnDrawerLabel');
      if (totalCombos === 1) {
        const [rn, ent] = entries[0];
        lbl.textContent = `${rn} · ${ent.gpu_names[0]}`;
      } else if (totalCombos > 1) {
        lbl.textContent = `配置 · ${entries.length}区${totalCombos}卡`;
      } else {
        lbl.textContent = '配置';
      }
    }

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
    const next = JSON.parse(JSON.stringify(getAdlTargets()));
    if (next[rName]) {
      next[rName].gpu_names = (next[rName].gpu_names || []).filter(x => x !== gName);
    }
    await commitAdlTargets(next);
  });

  $('btnClearTargets').onclick = async () => { await commitAdlTargets({}); };

  let gpuLoadSeq = 0;
  async function loadGpuTypesForRegion(rName) {
    const seq = ++gpuLoadSeq;
    viewingRegion = rName || '';
    renderAdlTargetUI();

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
        const next = JSON.parse(JSON.stringify(getAdlTargets()));
        const cur = next[viewingRegion] || { region_signs: signs.slice(), gpu_names: [] };
        const idx = cur.gpu_names.indexOf(gName);
        if (idx >= 0) cur.gpu_names.splice(idx, 1);
        else cur.gpu_names.push(gName);
        next[viewingRegion] = cur;
        await commitAdlTargets(next);
      };
    });
    renderAdlTargetUI();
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

    const existingTargets = getAdlTargets();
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
        await saveAdl({ targets: migrated });
      }
    }

    $('regionChips').innerHTML = [...regionMap.entries()].map(([name, signs]) => (
      `<button type="button" class="chip" data-name="${esc(name)}" title="${signs.join(', ')}">${esc(name)}<span class="chip-cnt"></span></button>`
    )).join('');

    document.querySelectorAll('#regionChips .chip').forEach(el => {
      el.onclick = () => loadGpuTypesForRegion(el.dataset.name);
    });

    const firstSelected = Object.keys(getAdlTargets()).find(n => regionMap.has(n));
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

  /* =====================================================================
   * Zhichuan Cloud Datacenter-Scoped Multi-GPU Target Selector
   * ===================================================================== */
  function getGpTargets() {
    return (gpCfg.targets && typeof gpCfg.targets === 'object') ? gpCfg.targets : {};
  }

  async function commitGpTargets(nextTargets) {
    const cleaned = {};
    const flatDcs = [];
    const flatGpus = [];
    Object.entries(nextTargets).forEach(([dcKey, ent]) => {
      const gpus = (ent && ent.gpu_names || []).filter(Boolean);
      const dcId = Number(ent && ent.dc_id != null ? ent.dc_id : dcKey);
      if (!gpus.length || !Number.isFinite(dcId)) return;
      cleaned[String(dcId)] = {
        dc_id: dcId,
        dc_name: (ent && ent.dc_name) || `机房 ${dcId}`,
        gpu_names: gpus,
      };
      if (!flatDcs.includes(dcId)) flatDcs.push(dcId);
      gpus.forEach(g => { if (!flatGpus.includes(g)) flatGpus.push(g); });
    });
    await saveGp({ targets: cleaned, datacenters: flatDcs, gpu_names: flatGpus });
    renderGpTargetUI();
    refreshAll();
  }

  function renderGpTargetUI() {
    const targets = getGpTargets();
    const entries = Object.entries(targets);
    let totalCombos = 0;
    entries.forEach(([, e]) => { totalCombos += (e.gpu_names || []).length; });
    const legacyCount = !totalCombos ? (gpCfg.gpu_names || []).length : 0;

    document.querySelectorAll('#gpDcChips .chip').forEach(el => {
      const dcKey = el.dataset.dc;
      const cnt = (targets[dcKey] && targets[dcKey].gpu_names ? targets[dcKey].gpu_names.length : 0);
      el.classList.toggle('is-viewing', dcKey === gpViewingDcId);
      el.classList.toggle('has-sel', cnt > 0);
      el.querySelector('.chip-cnt').textContent = cnt ? String(cnt) : '';
    });

    const curGpus = new Set((targets[gpViewingDcId] && targets[gpViewingDcId].gpu_names) || []);
    const cands = (gpState && gpState.candidates) || [];
    document.querySelectorAll('#gpGpuChips .chip').forEach(el => {
      el.classList.toggle('is-sel', curGpus.has(el.dataset.g));
      const hit = cands
        .filter(c => String(c.dc_id) === gpViewingDcId && c.gpu_name === el.dataset.g)
        .reduce((acc, c) => acc + (c.nodes_left || 0), 0);
      el.querySelector('.chip-cnt').textContent = hit ? String(hit) : '';
    });

    const pill = $('gpTargetSummaryPill');
    if (pill) {
      if (totalCombos) {
        pill.textContent = `${entries.length} 机房 · ${totalCombos} 卡`;
        pill.className = 'count-pill';
      } else if (legacyCount) {
        pill.textContent = `全部机房 · ${legacyCount} 卡`;
        pill.className = 'count-pill';
      } else {
        pill.textContent = '未选';
        pill.className = 'count-pill is-zero';
      }
    }

    if (platform === 'gp') {
      const lbl = $('btnDrawerLabel');
      if (totalCombos === 1) {
        const [, ent] = entries[0];
        lbl.textContent = `${ent.dc_name} · ${ent.gpu_names[0]}`;
      } else if (totalCombos > 1) {
        lbl.textContent = `配置 · ${entries.length}机房${totalCombos}卡`;
      } else if (legacyCount) {
        lbl.textContent = `配置 · ${legacyCount}卡`;
      } else {
        lbl.textContent = '配置';
      }
    }

    const sumBox = $('gpSelSummary');
    const tagsBox = $('gpSelTags');
    if (sumBox && tagsBox) {
      sumBox.classList.toggle('is-show', totalCombos > 0);
      const html = [];
      entries.forEach(([dcKey, ent]) => {
        (ent.gpu_names || []).forEach(g => {
          html.push(
            `<span class="sel-tag"><span class="sel-tag-reg">${esc(ent.dc_name)}</span><span>${esc(g)}</span><button type="button" data-dc="${esc(dcKey)}" data-g="${esc(g)}" aria-label="移除">×</button></span>`
          );
        });
      });
      tagsBox.innerHTML = html.join('');
    }
  }

  $('gpSelTags').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-dc][data-g]');
    if (!btn) return;
    const dcKey = btn.dataset.dc;
    const gName = btn.dataset.g;
    const next = JSON.parse(JSON.stringify(getGpTargets()));
    if (next[dcKey]) {
      next[dcKey].gpu_names = (next[dcKey].gpu_names || []).filter(x => x !== gName);
    }
    await commitGpTargets(next);
  });

  $('btnGpClearTargets').onclick = async () => {
    await commitGpTargets({});
  };

  function showGpGpusForDc(dcIdStr) {
    gpViewingDcId = String(dcIdStr || '');
    const dc = (gpMeta.datacenters || []).find(d => String(d.id) === gpViewingDcId);
    if (!dc) {
      $('gpGpuRegionLabel').textContent = '请选择机房查看卡型';
      $('gpGpuChips').innerHTML = '';
      renderGpTargetUI();
      return;
    }

    const list = (dc.gpu_names && dc.gpu_names.length)
      ? dc.gpu_names
      : ((gpMeta.dc_gpu_map || {})[gpViewingDcId] || gpMeta.gpu_names || []);

    $('gpGpuRegionLabel').textContent = `${dc.name} 可选卡型（可多选）`;
    if (!list.length) {
      $('gpGpuChips').innerHTML = '<span class="note-line">该机房暂无可用卡型</span>';
      renderGpTargetUI();
      return;
    }

    $('gpGpuChips').innerHTML = list.map(g => (
      `<button type="button" class="chip" data-g="${esc(g)}">${esc(g)}<span class="chip-cnt"></span></button>`
    )).join('');

    document.querySelectorAll('#gpGpuChips .chip').forEach(el => {
      el.onclick = async () => {
        const gName = el.dataset.g;
        const next = JSON.parse(JSON.stringify(getGpTargets()));
        const cur = next[gpViewingDcId] || { dc_id: dc.id, dc_name: dc.name, gpu_names: [] };
        const idx = cur.gpu_names.indexOf(gName);
        if (idx >= 0) cur.gpu_names.splice(idx, 1);
        else cur.gpu_names.push(gName);
        next[gpViewingDcId] = cur;
        await commitGpTargets(next);
      };
    });
    renderGpTargetUI();
  }

  async function loadGpMeta(force) {
    let r;
    try { r = await api('/api/gp/meta' + (force ? '?force=1' : '')); }
    catch (_) { r = {}; }
    const dcs = r.datacenters || [];
    gpMeta = {
      datacenters: dcs,
      gpu_names: r.gpu_names || [],
      dc_gpu_map: r.dc_gpu_map || {},
    };

    if (!dcs.length) {
      $('gpDcChips').innerHTML = '<span class="note-line">连接智川云账号后加载机房</span>';
      $('gpGpuChips').innerHTML = '';
      renderGpTargetUI();
      return;
    }

    // 如果旧配置指定了具体 datacenters + gpu_names 但无 targets，则自动迁移到 targets
    const existingTargets = getGpTargets();
    if (!Object.keys(existingTargets).length && (gpCfg.datacenters || []).length && (gpCfg.gpu_names || []).length) {
      const migrated = {};
      (gpCfg.datacenters || []).forEach(id => {
        const dc = dcs.find(d => d.id === Number(id));
        if (!dc) return;
        const avail = dc.gpu_names && dc.gpu_names.length ? dc.gpu_names : gpMeta.gpu_names;
        const matched = (gpCfg.gpu_names || []).filter(g => !avail.length || avail.includes(g));
        if (matched.length) {
          migrated[String(dc.id)] = { dc_id: dc.id, dc_name: dc.name, gpu_names: matched };
        }
      });
      if (Object.keys(migrated).length) {
        gpCfg.targets = migrated;
        await saveGp({ targets: migrated });
      }
    }

    $('gpDcChips').innerHTML = dcs.map(d => (
      `<button type="button" class="chip" data-dc="${esc(d.id)}">${esc(d.name)}<span class="chip-cnt"></span></button>`
    )).join('');

    document.querySelectorAll('#gpDcChips .chip').forEach(el => {
      el.onclick = () => showGpGpusForDc(el.dataset.dc);
    });

    const firstSelected = Object.keys(getGpTargets()).find(k => dcs.some(d => String(d.id) === k));
    const initialDc = (gpViewingDcId && dcs.some(d => String(d.id) === gpViewingDcId))
      ? gpViewingDcId
      : (firstSelected || String(dcs[0].id));
    showGpGpusForDc(initialDc);
  }

  async function loadGpImages() {
    let r;
    try { r = await api('/api/gp/images'); } catch (_) { return; }
    const list = r.data || [];
    const base = list.filter(i => i.kind !== 'community');
    const comm = list.filter(i => i.kind === 'community');
    const groups = [];
    if (base.length) {
      groups.push({
        group: '基础镜像',
        items: base.map(i => ({ value: String(i.image_id), label: i.text || `${i.label} ${i.version}` })),
      });
    }
    if (comm.length) {
      groups.push({
        group: '社区镜像',
        items: comm.map(i => ({ value: String(i.image_id), label: i.text || i.version })),
      });
    }
    csGpImage.setOptions(groups);
    if (gpCfg.image_id) csGpImage.setValue(String(gpCfg.image_id));
  }

  async function loadGpInstances() {
    try {
      const r = await api('/api/gp/instances');
      if (r && r.ok) gpInsts = r.data || [];
    } catch (_) {}
  }

  /* =====================================================================
   * Progressive Disclosure & Config Bindings
   * ===================================================================== */
  function syncProgressiveAdlUI() {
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

  function syncProgressiveGpUI() {
    const armed = Boolean(gpCfg.auto_create);
    const isPrepay = (gpCfg.charge_type || 'payg') !== 'payg';

    $('gpActionGroup').classList.toggle('is-armed', armed);
    $('gpAutoOrderBox').classList.toggle('is-open', armed);
    $('gpPrepayCollapse').classList.toggle('is-open', isPrepay);
  }

  const adlBindings = [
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

  function applyAdlConfig() {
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
    syncProgressiveAdlUI();
  }

  adlBindings.forEach(([id, key, conv]) => {
    const el = $(id);
    el.onchange = async () => {
      await saveAdl({ [key]: conv(el.type === 'checkbox' ? el.checked : el.value) });
      syncProgressiveAdlUI();
      if (key === 'req_gpu_amount' || key === 'max_price') refreshAll();
    };
  });

  const gpBindings = [
    ['gpInterval', 'interval', v => +v],
    ['gpReqGpu', 'req_gpu_amount', v => +v],
    ['gpMaxPrice', 'max_price', v => +v],
    ['gpAutoOpen', 'auto_open_page', v => v],
    ['gpAutoCreate', 'auto_create', v => v],
    ['gpPrepayDuration', 'prepay_duration', v => +v],
    ['gpAutoStop', 'auto_stop_after_create', v => v],
    ['gpExpandDisk', 'expand_disk_gb', v => +v],
    ['gpSelfImageId', 'self_image_id', v => +v],
    ['gpNotifySound', 'notify_sound', v => v],
    ['gpWebhook', 'webhook_url', v => v],
    ['gpAlarmDuration', 'alarm_duration', v => +v],
  ];

  function applyGpConfig() {
    $('gpInterval').value = gpCfg.interval ?? 5;
    $('gpReqGpu').value = gpCfg.req_gpu_amount ?? 1;
    $('gpMaxPrice').value = gpCfg.max_price ?? 0;
    $('gpAutoOpen').checked = !!gpCfg.auto_open_page;
    $('gpAutoCreate').checked = !!gpCfg.auto_create;
    $('gpPrepayDuration').value = gpCfg.prepay_duration ?? 1;
    $('gpAutoStop').checked = gpCfg.auto_stop_after_create !== false;
    $('gpExpandDisk').value = gpCfg.expand_disk_gb ?? 0;
    $('gpSelfImageId').value = gpCfg.self_image_id ?? 0;
    $('gpNotifySound').checked = gpCfg.notify_sound !== false;
    $('gpWebhook').value = gpCfg.webhook_url || '';
    $('gpAlarmDuration').value = gpCfg.alarm_duration ?? 8;

    csGpChargeType.setValue(gpCfg.charge_type || 'payg');
    if (gpCfg.image_id) csGpImage.setValue(String(gpCfg.image_id));
    syncProgressiveGpUI();
  }

  gpBindings.forEach(([id, key, conv]) => {
    const el = $(id);
    el.onchange = async () => {
      await saveGp({ [key]: conv(el.type === 'checkbox' ? el.checked : el.value) });
      syncProgressiveGpUI();
      if (key === 'req_gpu_amount' || key === 'max_price') refreshAll();
    };
  });

  /* =====================================================================
   * Table & Strip Interactions
   * ===================================================================== */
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
    if (platform === 'adl') {
      adlGpuFilter = adlGpuFilter === g ? '' : g;
    } else {
      gpGpuFilter = gpGpuFilter === g ? '' : g;
    }
    syncActivePanes();
    renderActivePlatform();
  });

  $('btnClearGpuFilter').onclick = () => {
    if (platform === 'adl') adlGpuFilter = '';
    else gpGpuFilter = '';
    syncActivePanes();
    renderActivePlatform();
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
      saveAdl({ watch_boot_uuids: cur.size === lastInsts.length ? null : [...cur] });
      return;
    }
    const rd = e.target.closest('input.clone-src');
    if (rd) {
      saveAdl({ clone_source_uuid: rd.dataset.u });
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

  $('gpCandTable').addEventListener('click', async e => {
    const a = e.target.closest('a.gp-buy-go');
    if (!a) return;
    e.preventDefault();
    const label = a.dataset.label || a.dataset.k;
    if (!confirm(`确认按当前镜像与计费方式下单 ${label}？`)) return;
    let r;
    try { r = await api('/api/gp/create', 'POST', { key: a.dataset.k }); }
    catch (_) { showToast('下单请求失败'); return; }
    showToast(r.ok ? '智川云下单成功' : `下单失败: ${r.msg || '未知错误'}`);
    if (r.ok) loadGpInstances();
    refreshAll();
  });

  $('gpInstTable').addEventListener('click', async e => {
    const a = e.target.closest('a.gp-inst-act');
    if (!a) return;
    e.preventDefault();
    const act = a.dataset.act;
    const actName = act === 'start' ? '开机' : '关机';
    if (!confirm(`确认${actName}实例 ${a.dataset.name || a.dataset.u}？`)) return;
    let r;
    try { r = await api('/api/gp/instance_action', 'POST', { uuid: a.dataset.u, action: act }); }
    catch (_) { showToast(`${actName}请求失败`); return; }
    showToast(r.ok ? `${actName}指令已发送` : `${actName}失败: ${r.msg || '未知错误'}`);
    await loadGpInstances();
    renderActivePlatform();
  });

  /* =====================================================================
   * Start / Stop & Token Actions
   * ===================================================================== */
  $('btnToggleRun').onclick = async () => {
    if (platform === 'adl') {
      if (adlRunning) {
        await api('/api/control', 'POST', { action: 'stop' });
        stopAlarm();
        showToast('AutoDL 监控已停止');
      } else {
        if (!(cfg.gpu_names && cfg.gpu_names.length) && !cfg.watch_boot) {
          openDrawer();
          showToast('请先选择监控卡型');
          return;
        }
        await api('/api/control', 'POST', { action: 'start' });
        showToast('AutoDL 监控已启动');
      }
    } else {
      if (gpRunning) {
        await api('/api/gp/control', 'POST', { action: 'stop' });
        stopAlarm();
        showToast('智川云监控已停止');
      } else {
        const hasTargets = Object.keys(getGpTargets()).length > 0 || (gpCfg.gpu_names || []).length > 0;
        if (!hasTargets) {
          openDrawer();
          showToast('请先选择要监控的机房和卡型');
          return;
        }
        const r = await api('/api/gp/control', 'POST', { action: 'start' });
        if (r && r.ok === false) {
          showToast(r.msg || '启动失败');
          return;
        }
        showToast('智川云监控已启动');
      }
    }
    refreshAll();
  };

  $('btnLoginAdl').onclick = openAdl;
  $('btnLoginGp').onclick = openGp;

  $('btnAutoTok').onclick = async () => {
    const btn = $('btnAutoTok');
    btn.disabled = true;
    $('autoTokHint').textContent = '正在同步浏览器登录状态...';
    try {
      const r = await api('/api/auto_token');
      if (r.ok) {
        $('autoTokHint').textContent = '已同步登录状态';
        showToast('AutoDL 账号已连接');
        togglePopover(false);
        await Promise.all([loadImages(), loadInstances(), fetchBalance()]);
        refreshAll();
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
        showToast('AutoDL 账号已连接');
        togglePopover(false);
        await Promise.all([loadImages(), loadInstances(), fetchBalance()]);
      } else {
        $('autoTokHint').textContent = 'Token 无效或已过期，请核对后重试';
        showToast('Token 无效或已过期');
      }
      refreshAll();
    } finally {
      btn.disabled = false;
    }
  }

  $('btnSaveTok').onclick = saveManualToken;
  $('tokenIn').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); saveManualToken(); }
  });

  $('btnGpAutoTok').onclick = async () => {
    const btn = $('btnGpAutoTok');
    btn.disabled = true;
    $('gpAutoTokHint').textContent = '正在同步浏览器登录状态...';
    try {
      const r = await api('/api/gp/auto_token');
      if (r.ok) {
        $('gpAutoTokHint').textContent = '已同步登录状态';
        showToast('智川云账号已连接');
        togglePopover(false);
        await Promise.all([loadGpMeta(true), loadGpImages(), loadGpInstances()]);
        refreshAll();
      } else {
        const msg = r.msg || '未检测到智川云登录态，请先登录 gpuhome.cc';
        $('gpAutoTokHint').textContent = msg;
        showToast(msg);
      }
    } finally {
      btn.disabled = false;
    }
  };

  async function saveGpManualToken() {
    const val = $('gpTokenIn').value.trim();
    if (!val) { showToast('请先粘贴 accessToken'); return; }
    const btn = $('btnGpSaveTok');
    btn.disabled = true;
    $('gpAutoTokHint').textContent = '校验 Token 中...';
    try {
      const r = await api('/api/gp/token', 'POST', { token: val });
      $('gpTokenIn').value = '';
      if (r.ok) {
        $('gpAutoTokHint').textContent = 'Token 有效，已连接';
        showToast('智川云账号已连接');
        togglePopover(false);
        await Promise.all([loadGpMeta(true), loadGpImages(), loadGpInstances()]);
      } else {
        $('gpAutoTokHint').textContent = r.msg || 'Token 无效或已过期';
        showToast(r.msg || 'Token 无效或已过期');
      }
      refreshAll();
    } finally {
      btn.disabled = false;
    }
  }

  $('btnGpSaveTok').onclick = saveGpManualToken;
  $('gpTokenIn').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); saveGpManualToken(); }
  });

  /* ---------- Logs ---------- */
  let curRawLogs = [];

  $('btnCopyLog').onclick = () => {
    if (!curRawLogs.length) { showToast('暂无日志'); return; }
    navigator.clipboard.writeText(curRawLogs.join('\n')).then(() => showToast('已复制日志'));
  };

  function renderLogs(lines) {
    const box = $('logs');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 44;
    curRawLogs = lines || [];
    $('logCount').textContent = String(curRawLogs.length);
    $('logPreview').textContent = curRawLogs.length ? curRawLogs[curRawLogs.length - 1] : '暂无日志';
    if (!curRawLogs.length) {
      box.innerHTML = '<div class="log-empty">暂无日志</div>';
      return;
    }
    box.innerHTML = curRawLogs.map(line => {
      const m = /^(\d{2}:\d{2}:\d{2})\s+(.*)$/.exec(line);
      const ts = m ? m[1] : '';
      const msg = m ? m[2] : line;
      let cls = '';
      if (/成功|已自动更新|已导入|监控已启动|首轮完成/.test(msg)) cls = 'is-ok';
      else if (/失败|异常|错误|失效|不足|未关机/.test(msg)) cls = 'is-err';
      else if (/限流|退避|过滤|跳过|429/.test(msg)) cls = 'is-warn';
      else if (/发现空闲|可开机/.test(msg)) cls = 'is-info';
      return `<div class="log-line ${cls}">${ts ? `<span class="log-ts">${esc(ts)}</span>` : ''}<span class="log-msg">${esc(msg)}</span></div>`;
    }).join('');
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  /* =====================================================================
   * Render Active Platform View
   * ===================================================================== */
  function renderActivePlatform() {
    $('dotAdl').classList.toggle('is-live', adlRunning);
    $('dotGp').classList.toggle('is-live', gpRunning);

    if (platform === 'adl') renderAdlView();
    else renderGpView();
  }

  function renderAdlView() {
    const s = adlState;
    if (!s) return;

    const runBtn = $('btnToggleRun');
    runBtn.className = 'btn ' + (adlRunning ? 'btn--running' : 'btn--primary');
    $('runDot').style.display = adlRunning ? '' : 'none';
    $('runBtnLabel').textContent = adlRunning ? '监控中' : '开始监控';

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

    renderAdlTargetUI();

    const strip = $('gpuStrip');
    if ((s.summary || []).length > 1) {
      strip.classList.add('is-show');
      strip.innerHTML = s.summary.map(g => (
        `<button type="button" class="gpu-tile${adlGpuFilter === g.gpu_name ? ' is-active' : ''}" data-gpu="${esc(g.gpu_name)}">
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
      if (adlGpuFilter) {
        adlGpuFilter = '';
        syncActivePanes();
      }
    }

    document.querySelectorAll('#gpuChips .chip').forEach(el => {
      const hit = (s.candidates || [])
        .filter(c => c.region_name === viewingRegion && c.gpu_name === el.dataset.g)
        .reduce((acc, c) => acc + (c.idle || 0), 0);
      el.querySelector('.chip-cnt').textContent = hit ? String(hit) : '';
    });

    const gNames = cfg.gpu_names || [];
    const filteredCands = adlGpuFilter
      ? (s.candidates || []).filter(c => c.gpu_name === adlGpuFilter)
      : (s.candidates || []);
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
          <div class="empty-title">${gNames.length ? (adlRunning ? '暂无空闲机器' : '点击右上角开始监控') : '尚未选择监控卡型'}</div>
          ${!gNames.length ? '<button class="btn btn--sm btn--primary" id="btnEmptyPickAdl" type="button">选择卡型</button>' : ''}
        </td></tr>`;
    const emptyBtn = $('btnEmptyPickAdl');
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

    const cr = s.create_result;
    const crTs = (cr && cr.ts) || 0;
    adlCurAlertKey = `${s.alert_seq}/${crTs}`;
    let bannerText = '';
    let bannerOk = false;
    if (adlCurAlertKey !== adlDismissedKey) {
      if (cr && s.time - crTs < 900) {
        bannerText = cr.ok ? '已抢到 AutoDL 实例，请前往控制台查看' : 'AutoDL 自动下单失败，可手动创建';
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
    requestAnimationFrame(syncAllSegs);
  }

  function renderGpView() {
    const s = gpState;
    if (!s) return;

    const runBtn = $('btnToggleRun');
    runBtn.className = 'btn ' + (gpRunning ? 'btn--running' : 'btn--primary');
    $('runDot').style.display = gpRunning ? '' : 'none';
    $('runBtnLabel').textContent = gpRunning ? '监控中' : '开始监控';

    const tokOk = s.has_token && !s.token_error;
    const acctPill = $('acctPill');
    const bal = s.balance;
    if (!tokOk) {
      acctPill.className = 'pill pill--btn is-warn';
      $('acctText').textContent = s.has_token ? '登录已失效' : '未登录';
    } else {
      acctPill.className = 'pill pill--btn is-ok';
      $('acctText').textContent = (bal && bal.total != null) ? `¥${Number(bal.total).toFixed(2)}` : '已连接';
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

    renderGpTargetUI();

    const strip = $('gpuStrip');
    if ((s.summary || []).length > 1) {
      strip.classList.add('is-show');
      strip.innerHTML = s.summary.map(g => (
        `<button type="button" class="gpu-tile${gpGpuFilter === g.gpu_name ? ' is-active' : ''}" data-gpu="${esc(g.gpu_name)}">
          <div class="gpu-tile-top">
            <span class="gpu-tile-name">${esc(g.gpu_name)}</span>
            ${sparkline((s.history || {})[g.gpu_name])}
          </div>
          <div class="gpu-tile-bot">
            <span class="gpu-tile-num">${g.nodes}<small>节点 / ${g.skus}规格</small></span>
            <span class="gpu-tile-price">¥${Number(g.min_price || 0).toFixed(2)}/卡</span>
          </div>
        </button>`
      )).join('');
    } else {
      strip.classList.remove('is-show');
      strip.innerHTML = '';
      if (gpGpuFilter) {
        gpGpuFilter = '';
        syncActivePanes();
      }
    }

    const hasTarget = Object.keys(getGpTargets()).length > 0 || (gpCfg.gpu_names || []).length > 0;
    const filteredCands = gpGpuFilter
      ? (s.candidates || []).filter(c => c.gpu_name === gpGpuFilter)
      : (s.candidates || []);
    $('candCount').textContent = String(filteredCands.length);

    const candTbody = document.querySelector('#gpCandTable tbody');
    candTbody.innerHTML = filteredCands.length
      ? filteredCands.map(c => {
        const specParts = [];
        if (c.gpu_memory_gb) specParts.push(`${c.gpu_memory_gb}G显存`);
        if (c.cpu_per_gpu) specParts.push(`${c.cpu_per_gpu}C/${c.mem_per_gpu_gb || 0}G`);
        if (c.disk_type) specParts.push(c.disk_type);
        const q = new URLSearchParams({
          gpu_model: c.gpu_name,
          gpu_count: String(c.gpu_num),
          data_center_id: String(c.dc_id),
          gpu_sku_id: String(c.sku_id),
        }).toString();
        const url = `https://gpuhome.cc/market/create-instance?${q}`;
        const label = `${c.gpu_name} × ${c.gpu_num}卡 (${c.dc_name})`;
        return `<tr>
          <td><span class="gpu-badge">${esc(c.gpu_name)}</span>${c.fresh ? '<span class="fresh-tag">新</span>' : ''}</td>
          <td><span class="name-strong">${esc(c.dc_name)}</span></td>
          <td class="mono">${c.gpu_num} 卡</td>
          <td><span class="idle-strong">${c.nodes_left}</span></td>
          <td><span class="price-strong">¥${Number(c.price_per_card).toFixed(2)}</span><span class="sub-id"> (整机 ¥${Number(c.price_total).toFixed(2)})</span></td>
          <td class="mono sub-id">${esc(specParts.join(' · ') || '--')}</td>
          <td><div class="row-acts">
            <a class="act-link" href="${esc(url)}" target="_blank" rel="noopener">去创建</a>
            <a class="act-link act-link--alt gp-buy-go" href="#" data-k="${esc(c.key)}" data-label="${esc(label)}">下单</a>
          </div></td>
        </tr>`;
      }).join('')
      : `<tr class="empty-row"><td class="empty-cell" colspan="7">
          <div class="empty-title">${hasTarget ? (gpRunning ? '暂无符合条件的空闲资源' : '点击右上角开始监控') : '尚未选择机房与卡型'}</div>
          ${!hasTarget ? '<button class="btn btn--sm btn--primary" id="btnEmptyPickGp" type="button">选择卡型</button>' : ''}
        </td></tr>`;
    const emptyBtn = $('btnEmptyPickGp');
    if (emptyBtn) emptyBtn.onclick = openDrawer;

    const insts = (s.instances && s.instances.length) ? s.instances : gpInsts;
    $('instCount').textContent = String(insts.length);
    const instTbody = document.querySelector('#gpInstTable tbody');
    instTbody.innerHTML = insts.length
      ? insts.map(i => {
        const stCls = i.status === 3 ? 'st-badge is-ok' : 'st-badge';
        const actBtn = i.can_start
          ? `<a class="act-link gp-inst-act" href="#" data-act="start" data-u="${esc(i.uuid)}" data-name="${esc(i.name)}">开机</a>`
          : (i.can_stop
            ? `<a class="act-link act-link--alt gp-inst-act" href="#" data-act="stop" data-u="${esc(i.uuid)}" data-name="${esc(i.name)}">关机</a>`
            : '');
        return `<tr>
          <td><div class="name-strong">${esc(i.name) || '未命名'}</div><div class="mono sub-id" title="${esc(i.uuid)}">${esc(i.uuid)}</div></td>
          <td><span class="gpu-badge">${esc(i.gpu) || '--'}${i.gpu_num ? ` ×${i.gpu_num}` : ''}</span></td>
          <td>${esc(i.dc_name) || '--'}</td>
          <td class="sub-id">${esc(i.image) || '--'}</td>
          <td><span class="${stCls}">${esc(i.status_text || i.status)}</span></td>
          <td><div class="row-acts">${actBtn}<a class="act-link act-link--alt" href="https://gpuhome.cc/console/instances/list" target="_blank" rel="noopener">控制台</a></div></td>
        </tr>`;
      }).join('')
      : `<tr class="empty-row"><td class="empty-cell" colspan="6"><div class="empty-title">${tokOk ? '暂无实例' : '连接智川云账号后自动加载'}</div></td></tr>`;

    const cr = s.create_result;
    const crTs = (cr && cr.ts) || 0;
    gpCurAlertKey = `${s.alert_seq}/${crTs}`;
    let bannerText = '';
    let bannerOk = false;
    if (gpCurAlertKey !== gpDismissedKey) {
      if (cr && s.time - crTs < 900) {
        bannerText = cr.ok
          ? `智川云下单成功: ${cr.gpu_name || ''} ${cr.dc_name || ''}`.trim()
          : `智川云下单失败: ${cr.msg || '请检查配置'}`;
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
    requestAnimationFrame(syncAllSegs);
  }

  /* =====================================================================
   * Background State Sync (Both Platforms)
   * ===================================================================== */
  async function refreshAll() {
    const [sAdl, sGp] = await Promise.all([
      api('/api/state').catch(() => null),
      api('/api/gp/state').catch(() => null),
    ]);

    if (sAdl && sAdl.config) {
      adlState = sAdl;
      cfg = sAdl.config;
      adlRunning = Boolean(sAdl.running);

      if (adlFirstLoad) {
        applyAdlConfig();
        lastAlertSeq = sAdl.alert_seq;
        adlFirstLoad = false;
      }
      syncProgressiveAdlUI();

      if (cfg.grab_mode === 'clone' && cfg.clone_source_uuid && cfg.clone_source_uuid !== lastSrcShown) {
        lastSrcShown = cfg.clone_source_uuid;
        showCloneSrc();
      }

      const tokOk = sAdl.has_token && !sAdl.token_error;
      if (tokOk && !prevTokOk) {
        try { if (adlWin && !adlWin.closed) adlWin.close(); } catch (_) {}
        try { window.focus(); } catch (_) {}
        if (viewingRegion) loadGpuTypesForRegion(viewingRegion);
        loadImages();
        loadInstances();
        fetchBalance();
        if (!sAdl.running && (cfg.gpu_names || []).length && cfg.monitor_enabled !== false) {
          api('/api/control', 'POST', { action: 'start' });
        }
      }
      prevTokOk = tokOk;

      if (sAdl.alert_seq !== lastAlertSeq && !adlFirstLoad) {
        lastAlertSeq = sAdl.alert_seq;
        const msg = sAdl.alert_msg || ((sAdl.summary || []).length ? sAdl.summary.map(g => `${g.gpu_name} x${g.idle_gpus}`).join(' ') : '');
        if (msg) {
          startAlarm(cfg.notify_sound, cfg.alarm_duration);
          desktopNotify('GPU Radar · AutoDL', msg);
        }
      }
    }

    if (sGp && sGp.config) {
      gpState = sGp;
      gpCfg = sGp.config;
      gpRunning = Boolean(sGp.running);

      if (gpFirstLoad) {
        applyGpConfig();
        gpLastAlertSeq = sGp.alert_seq;
        gpFirstLoad = false;
      }
      syncProgressiveGpUI();

      const gpTokOk = sGp.has_token && !sGp.token_error;
      if (gpTokOk && !gpPrevTokOk) {
        try { if (gpWin && !gpWin.closed) gpWin.close(); } catch (_) {}
        try { window.focus(); } catch (_) {}
        loadGpMeta(true);
        loadGpImages();
        loadGpInstances();
      }
      gpPrevTokOk = gpTokOk;

      if (sGp.alert_seq !== gpLastAlertSeq && !gpFirstLoad) {
        gpLastAlertSeq = sGp.alert_seq;
        if (sGp.alert_msg) {
          startAlarm(gpCfg.notify_sound !== false, gpCfg.alarm_duration ?? 8);
          desktopNotify('GPU Radar · 智川云', sGp.alert_msg);
        }
      }
    }

    renderActivePlatform();
  }

  /* =====================================================================
   * Boot
   * ===================================================================== */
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

    // Determine initial platform from path or saved preference
    const pth = location.pathname.toLowerCase();
    let initPlat = 'adl';
    if (pth.startsWith('/gpuhome')) {
      initPlat = 'gp';
    } else {
      try {
        if (localStorage.getItem('radar_platform') === 'gp') initPlat = 'gp';
      } catch (_) {}
    }

    try {
      if (localStorage.getItem('radar_tab') === 'inst') mainTab = 'inst';
    } catch (_) {}

    const [sAdl, sGp] = await Promise.all([
      api('/api/state').catch(() => null),
      api('/api/gp/state').catch(() => null),
    ]);
    if (sAdl && sAdl.config) {
      adlState = sAdl;
      cfg = sAdl.config;
      applyAdlConfig();
    }
    if (sGp && sGp.config) {
      gpState = sGp;
      gpCfg = sGp.config;
      applyGpConfig();
    }

    setPlatform(initPlat);
    setMainTab(mainTab);

    await Promise.all([
      loadRegions(),
      loadImages(),
      loadInstances(),
      fetchBalance(),
      loadGpMeta(),
      loadGpImages(),
      loadGpInstances(),
    ]);
    await refreshAll();
    requestAnimationFrame(syncAllSegs);
    setInterval(refreshAll, 1500);
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }

  boot();
})();
