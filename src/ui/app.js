'use strict';
/* FCT AndroidFarm —— 渲染进程 */

const $ = (id) => document.getElementById(id);

let KERNELS = [];
let INSTANCES = [];

// ---------- 工具 ----------
function toast(msg, type) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (type ? ' ' + type : '');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast'; }, 3200);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function statusText(s) {
  return ({ stopped: '已停止', starting: '启动中', booting: '开机中', running: '运行中', error: '异常' }[s] || s);
}

function dpLog(msg) {
  const el = $('dpLog');
  if (!el) return;
  const line = document.createElement('div');
  const t = new Date().toTimeString().slice(0, 8);
  line.textContent = `[${t}] ${msg}`;
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}

// ---------- 环境 ----------
async function loadEnv() {
  const e = await window.farm.checkEnv();
  const items = [];
  const dot = (ok) => `<span class="dot ${ok ? 'ok' : 'err'}"></span>`;

  items.push(`<div class="item">${dot(e.emulator)}emulator</div>`);
  items.push(`<div class="item">${dot(e.adb)}adb</div>`);
  items.push(`<div class="item">${dot(e.avdmanager)}avdmanager</div>`);
  items.push(`<div class="item">${dot(e.systemImages.length > 0)}系统镜像 ${e.systemImages.length}</div>`);
  items.push(`<div class="item">内存 ${e.freeMemGB}/${e.totalMemGB} GB</div>`);
  items.push(`<div class="item">Node ${e.node}</div>`);
  items.push(`<div class="item">Electron ${e.electron}</div>`);

  $('envbar').innerHTML = items.join('');

  if (!e.emulator || !e.adb) {
    $('envbar').innerHTML +=
      '<div class="item" style="color:#fbbf24;width:100%;margin-top:6px">' +
      '⚠ 未检测到 Android SDK 运行时，请先部署</div>';
    $('deployPanel').style.display = 'block';
    try {
      const mirror = await window.farm.runtimeMirror();
      $('dpMirror').textContent = mirror;
      const m = await window.farm.runtimeManifest();
      if (m.ok) {
        const list = m.manifest.items || [];
        const pend = list.filter((x) => !x.installed && x.required !== false);
        dpLog(`清单 ${m.manifest.version || ''}：${list.length} 项，待装 ${pend.length} 项`);
        for (const p of pend) {
          dpLog(`  · ${p.name}  ${p.size ? (p.size / 1048576).toFixed(0) + ' MB' : ''}`);
        }
      } else {
        dpLog('清单获取失败：' + m.error);
      }
    } catch (_) {}
  } else {
    $('deployPanel').style.display = 'none';
  }
}

// ---------- 实例列表 ----------
async function loadInstances() {
  INSTANCES = await window.farm.list();
  render();
}

function render() {
  const grid = $('grid');
  $('empty').style.display = INSTANCES.length ? 'none' : 'block';

  grid.innerHTML = INSTANCES.map((i) => {
    const k = i.kernel || {};
    const running = i.running || i.status === 'running' || i.status === 'booting';
    return `
    <div class="card ${running ? 'running' : ''}" data-id="${esc(i.id)}">
      <div class="card-head">
        <div>
          <div class="name">${esc(i.name)}</div>
          <div class="serial">${esc(i.adbSerial)}</div>
        </div>
        <span class="status ${esc(i.status)}">${esc(statusText(i.status))}</span>
      </div>
      <div class="card-body">
        <div class="row">
          <label>内核</label>
          <select class="selKernel" data-id="${esc(i.id)}">
            ${KERNELS.map((kk) => `<option value="${esc(kk.id)}" ${kk.id === i.kernelId ? 'selected' : ''}>${esc(kk.label)} · ${esc(kk.kernel)}</option>`).join('')}
          </select>
        </div>
        <div class="row">
          <label>API</label>
          <span class="val">${esc(i.api)}</span>
          <span class="kernel-tag">${esc(k.kernel || i.kernelVersion || '')}</span>
        </div>
        <div class="row">
          <label>资源</label>
          <span class="val">${esc(i.cores)} 核 · ${esc(i.ramMB)}MB · ${esc(i.diskGB)}GB</span>
        </div>
        <div class="row">
          <label>来源</label>
          <span class="val">${i.source === 'rom' ? 'ROM: ' + esc((i.romPath || '').split(/[\\/]/).pop()) : 'Google 官方镜像'}</span>
        </div>
      </div>
      <div class="actions">
        <button class="btnStart" data-id="${esc(i.id)}" ${running ? 'disabled' : ''}>启动</button>
        <button class="btnStop" data-id="${esc(i.id)}" ${running ? '' : 'disabled'}>停止</button>
        <button class="btnDel danger" data-id="${esc(i.id)}">删除</button>
      </div>
    </div>`;
  }).join('');

  bind();
}

function bind() {
  document.querySelectorAll('.btnStart').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      b.textContent = '启动中…';
      const r = await window.farm.start(b.dataset.id);
      if (!r.ok) {
        toast('启动失败: ' + r.error, 'err');
        b.disabled = false;
        b.textContent = '启动';
      } else {
        toast('已启动 ' + r.serial, 'ok');
      }
      loadInstances();
    };
  });

  document.querySelectorAll('.btnStop').forEach((b) => {
    b.onclick = async () => {
      await window.farm.stop(b.dataset.id);
      toast('已停止');
      loadInstances();
    };
  });

  document.querySelectorAll('.btnDel').forEach((b) => {
    b.onclick = async () => {
      const inst = INSTANCES.find((x) => x.id === b.dataset.id);
      if (!confirm(`删除实例「${inst ? inst.name : b.dataset.id}」？\n磁盘数据会一并删除。`)) return;
      await window.farm.remove(b.dataset.id, false);
      toast('已删除');
      loadInstances();
    };
  });

  document.querySelectorAll('.selKernel').forEach((s) => {
    s.onchange = async () => {
      const r = await window.farm.switchKernel(s.dataset.id, s.value);
      if (r.ok) {
        toast(`已切换到 ${r.kernel.label}（${r.kernel.kernel}），下次启动生效`, 'ok');
        loadInstances();
      } else {
        toast('切换失败: ' + r.error, 'err');
      }
    };
  });
}

// ---------- 新建 ----------
function openNew() {
  const sel = $('fKernel');
  sel.innerHTML = KERNELS.map(
    (k) => `<option value="${esc(k.id)}" ${k.recommended ? 'selected' : ''}>${esc(k.label)} · ${esc(k.kernel)}${k.recommended ? ' ★' : ''}</option>`
  ).join('');
  $('fKernelHint').textContent = hintFor(sel.value);
  sel.onchange = () => { $('fKernelHint').textContent = hintFor(sel.value); };
  $('mdNew').classList.add('show');
}

function hintFor(id) {
  const k = KERNELS.find((x) => x.id === id);
  if (!k) return '';
  return `system-image: ${k.image}  ·  约 ${k.approxSizeGB}GB`;
}

$('mdNewCancel').onclick = () => $('mdNew').classList.remove('show');

$('mdNewOk').onclick = async () => {
  const opts = {
    name: $('fName').value.trim() || undefined,
    kernel: $('fKernel').value,
    ramMB: Number($('fRam').value),
    cores: Number($('fCores').value),
    diskGB: Number($('fDisk').value),
  };
  const r = await window.farm.create(opts);
  if (r.ok) {
    $('mdNew').classList.remove('show');
    $('fName').value = '';
    toast('已创建 ' + r.instance.name, 'ok');
    loadInstances();
  } else {
    toast('创建失败: ' + r.error, 'err');
  }
};

// ---------- ROM ----------
$('btnImportRom').onclick = async () => {
  const r = await window.farm.pickRom();
  if (!r.ok) return;
  const i = r.info;
  const lines = [];
  lines.push(`文件: ${i.file}`);
  lines.push(`类型: ${i.kind}`);
  lines.push(`可启动: ${i.bootable ? '是' : '否'}`);
  lines.push('');
  lines.push('分区:');
  for (const p of i.partitions) {
    lines.push(`  ${p.part || '(未识别)'}  ${p.name}  ${(p.size / 1048576).toFixed(1)}MB${p.fs ? '  ' + p.fs : ''}`);
  }
  if (i.reasons.length) {
    lines.push('');
    lines.push('说明:');
    for (const rr of i.reasons) lines.push('  · ' + rr);
  }
  if (i.error) lines.push('\n错误: ' + i.error);
  $('romInfo').textContent = lines.join('\n');
  $('mdRom').classList.add('show');
};

$('mdRomClose').onclick = () => $('mdRom').classList.remove('show');

// ---------- 其他按钮 ----------
$('btnRefresh').onclick = () => { loadEnv(); loadInstances(); };
$('btnNew').onclick = openNew;
$('btnDataDir').onclick = () => window.farm.openDataDir();

// ---------- 部署 ----------
document.addEventListener('click', async (ev) => {
  if (ev.target && ev.target.id === 'dpInstall') {
    const btn = ev.target;
    btn.disabled = true;
    btn.textContent = '部署中…';
    dpLog('开始部署，请勿关闭窗口');
    const r = await window.farm.runtimeInstall(null);
    btn.disabled = false;
    btn.textContent = '一键部署';
    if (r.ok) {
      dpLog('✓ 全部完成');
      toast('运行时部署完成', 'ok');
      loadEnv();
    } else {
      dpLog('✗ ' + (r.error || `${(r.failed || []).length} 项失败`));
      toast('部署未完全成功，见日志', 'err');
      loadEnv();
    }
  }
});

window.farm.onRuntimeLog((d) => dpLog(d.msg));
window.farm.onRuntimeProgress((p) => {
  if (p && p.total) {
    const pct = typeof p.percent === 'number'
      ? ((p.done + p.percent / 100) / p.total) * 100
      : (p.done / p.total) * 100;
    const bar = $('dpBar');
    if (bar) bar.style.width = Math.min(100, pct).toFixed(1) + '%';
  }
});

window.farm.onReady((d) => {
  toast(`实例 ${d.id} ${d.boot ? '开机完成' : d.device ? '设备已连但系统未就绪' : '连接失败'}`, d.boot ? 'ok' : 'err');
  loadInstances();
});
window.farm.onExited((d) => {
  loadInstances();
});

// ---------- 启动 ----------
(async () => {
  KERNELS = await window.farm.kernels();
  await loadEnv();
  await loadInstances();
})();
