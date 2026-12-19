/* dji-rc.js - dung tay cam DJI Mavic Mini / Mini SE (va RC-N1) nhu mot gamepad tren web.
   Android Chrome: WebUSB (hoac Web Serial). May tinh Chrome/Edge: Web Serial.
   Cach dung: <script src="dji-rc.js"></script> dat TRUOC script cua game.
   Game doc navigator.getGamepads() se thay gamepad chuan:
   axes[0] trai-ngang, axes[1] trai-doc, axes[2] phai-ngang, axes[3] phai-doc (day len = -1).
   Giao thuc tham khao: github.com/justin97530/miniDjiController, github.com/IvanYaky/DJI_RC-N1_SIMULATOR_FLY_DCL */
(function () {
  'use strict';
  var PINGS = ['550d04330a0e0300400601f44a', '550d04330a06eb344006017424'].map(function (h) {
    return new Uint8Array(h.match(/../g).map(function (x) { return parseInt(x, 16); }));
  });
  var rc = window.DJIRC = {
    connected: false, status: 'Chưa kết nối', bytes: 0, frames: 0,
    sticks: { lh: 0, lv: 0, rh: 0, rv: 0, cam: 0 },  // -1..1, day len / sang phai = duong
    onchange: null
  };
  var pingIdx = 0, locked = false, lastFrame = 0, session = 0, busy = false;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  function say(s) { rc.status = s; paint(); if (rc.onchange) rc.onchange(rc); }

  /* ---- giai ma goi DUML ---- */
  function crc8(b, n) {
    var c = 0x77;
    for (var i = 0; i < n; i++) { c ^= b[i]; for (var k = 0; k < 8; k++) c = c & 1 ? (c >> 1) ^ 0x8c : c >> 1; }
    return c;
  }
  var buf = [];
  function feed(chunk) {
    rc.bytes += chunk.length;
    for (var i = 0; i < chunk.length; i++) buf.push(chunk[i]);
    while (buf.length >= 4) {
      if (buf[0] !== 0x55 || crc8(buf, 3) !== buf[3]) { buf.shift(); continue; }
      var len = buf[1] | (buf[2] & 3) << 8;
      if (len < 13) { buf.shift(); continue; }
      if (buf.length < len) break;
      frame(buf.splice(0, len));
    }
  }
  function frame(d) {
    if (d.length !== 38 || d[9] !== 6 || d[10] !== 1) return;
    var v = [13, 16, 19, 22, 25].map(function (o) { return d[o] | d[o + 1] << 8; });
    if (v.slice(0, 4).some(function (x) { return x < 300 || x > 1750; })) return;
    var n = v.map(function (x) {
      x = Math.max(-1, Math.min(1, (x - 1024) / 660));
      return Math.abs(x) < 0.03 ? 0 : x;
    });
    rc.sticks = { rh: n[0], rv: n[1], lv: n[2], lh: n[3], cam: n[4] };
    rc.frames++; lastFrame = Date.now(); locked = true;
    if (!rc.connected) {
      rc.connected = true; say('Đã kết nối tay cầm');
      fire('gamepadconnected');
    }
  }
  function fire(type) {
    var e = new Event(type);
    Object.defineProperty(e, 'gamepad', { value: pad() });
    window.dispatchEvent(e);
  }
  function drop(msg) {
    session++; locked = false; buf = [];
    rc.sticks = { lh: 0, lv: 0, rh: 0, rv: 0, cam: 0 };
    var was = rc.connected; rc.connected = false;
    say(msg); if (was) fire('gamepaddisconnected');
  }

  /* ---- vong gui / nhan chung ---- */
  async function pump(id, write, alive) {
    var t = 0;
    while (session === id && alive()) {
      if (!locked && t++ % 10 === 0) pingIdx ^= 1;   // thu ca hai kieu goi cho den khi tay cam tra loi
      await write(PINGS[pingIdx]);
      if (rc.connected && Date.now() - lastFrame > 2000) throw new Error('mất tín hiệu');
      await sleep(16);
    }
  }
  async function waitFrame(id, ms) {
    var end = Date.now() + ms;
    while (Date.now() < end && session === id) { if (rc.connected) return true; await sleep(50); }
    return rc.connected;
  }

  /* ---- WebUSB ---- */
  async function openUSB(dev) {
    await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(1);
    var list = [], ctrl = [];
    dev.configuration.interfaces.forEach(function (itf) {
      itf.alternates.forEach(function (a) {
        if (a.interfaceClass === 2) ctrl.push(itf.interfaceNumber);
        var i = a.endpoints.find(function (e) { return e.type === 'bulk' && e.direction === 'in'; });
        var o = a.endpoints.find(function (e) { return e.type === 'bulk' && e.direction === 'out'; });
        if (i && o && a.interfaceClass !== 8) list.push({ n: itf.interfaceNumber, alt: a.alternateSetting, i: i, o: o, c: a.interfaceClass });
      });
    });
    list.sort(function (a, b) { return (b.c === 10) - (a.c === 10); });
    if (!list.length) { await dev.close(); throw new Error('thiết bị này không có cổng dữ liệu phù hợp'); }
    for (var c of ctrl) {
      try {
        await dev.claimInterface(c);
        var s = function (request, value) { return { requestType: 'class', recipient: 'interface', request: request, value: value, index: c }; };
        await dev.controlTransferOut(s(0x20, 0), new Uint8Array([0x00, 0xc2, 0x01, 0x00, 0, 0, 8])); // 115200 8N1
        await dev.controlTransferOut(s(0x22, 3));
      } catch (e) { /* khong bat buoc */ }
    }
    var err = null;
    for (var p of list) {
      var id = ++session, ok = false; buf = [];
      try {
        await dev.claimInterface(p.n);
        if (p.alt) await dev.selectAlternateInterface(p.n, p.alt);
        readUSB(dev, p, id);
        pump(id, function (b) { return dev.transferOut(p.o.endpointNumber, b); }, function () { return dev.opened; })
          .catch(function (e) { if (session === id) { err = e; if (rc.connected) { drop('Mất kết nối: ' + e.message); dev.close().catch(function () {}); } } });
        ok = await waitFrame(id, 2500);
      } catch (e) { err = e; }
      if (ok) return;
      session++;
      try { await dev.releaseInterface(p.n); } catch (e) {}
    }
    try { await dev.close(); } catch (e) {}
    throw new Error(err ? err.message : 'đã mở USB nhưng tay cầm không trả lời');
  }
  async function readUSB(dev, p, id) {
    try {
      while (session === id) {
        var r = await dev.transferIn(p.i.endpointNumber, Math.max(512, p.i.packetSize));
        if (session !== id) return;
        if (r.status === 'stall') await dev.clearHalt('in', p.i.endpointNumber);
        else if (r.data) feed(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
      }
    } catch (e) { if (session === id && rc.connected) drop('Mất kết nối tay cầm'); }
  }

  /* ---- Web Serial ---- */
  async function openSerial(port) {
    await port.open({ baudRate: 115200 });
    var id = ++session, reader = port.readable.getReader(), writer = port.writable.getWriter(); buf = [];
    async function shut() {
      try { await reader.cancel(); } catch (e) {}
      try { reader.releaseLock(); } catch (e) {}
      try { writer.releaseLock(); } catch (e) {}
      try { await port.close(); } catch (e) {}
    }
    function lost() { if (session === id && rc.connected) { drop('Mất kết nối tay cầm'); shut(); } }
    (async function () {
      while (session === id) { var r = await reader.read(); if (r.done) break; if (session === id) feed(r.value); }
    })().catch(lost);
    pump(id, function (b) { return writer.write(b); }, function () { return true; }).catch(lost);
    if (await waitFrame(id, 4000)) return;
    session++; await shut();
    throw new Error('đã mở cổng nhưng tay cầm không trả lời');
  }

  /* ---- ket noi ---- */
  // trang nam trong khung nhung (vd. claude.ai) co the bi cam USB / Serial
  rc.allowed = function (kind) {
    if (!navigator[kind]) return false;
    var p = document.permissionsPolicy || document.featurePolicy;
    try { return !p || !p.allowsFeature || p.allowsFeature(kind); } catch (e) { return true; }
  };
  rc.connect = async function (kind) {
    if (busy || rc.connected) return;
    busy = true;
    try {
      var android = /Android/i.test(navigator.userAgent);
      if (!kind) kind = android ? (navigator.usb ? 'usb' : 'serial') : (navigator.serial ? 'serial' : 'usb');
      if (!rc.allowed(kind) && rc.allowed(kind === 'usb' ? 'serial' : 'usb')) kind = kind === 'usb' ? 'serial' : 'usb';
      if (navigator[kind] && !rc.allowed(kind)) throw new Error('khung trang này chặn cổng USB. Hãy mở bản web riêng của game (https) bằng Chrome');
      if (!navigator[kind]) throw new Error('trình duyệt không hỗ trợ, hãy dùng Chrome và trang https');
      say('Chọn tay cầm trong bảng hiện ra…');
      var d = kind === 'usb' ? await navigator.usb.requestDevice({ filters: [] }) : await navigator.serial.requestPort();
      say('Đang hỏi tay cầm…');
      await (kind === 'usb' ? openUSB(d) : openSerial(d));
    } catch (e) {
      say(e.name === 'NotFoundError' ? 'Chưa chọn thiết bị nào (nếu bảng trống: kiểm tra dây OTG)' : 'Lỗi: ' + e.message);
    } finally { busy = false; }
  };

  /* ---- gia lam gamepad chuan ---- */
  function pad() {
    var s = rc.sticks, b = [];
    for (var i = 0; i < 17; i++) b.push({ pressed: false, touched: false, value: 0 });
    return { id: 'DJI RC (dji-rc.js)', index: slot(), connected: rc.connected, mapping: 'standard',
      timestamp: performance.now(), axes: [s.lh, -s.lv, s.rh, -s.rv], buttons: b, vibrationActuator: null };
  }
  var real = navigator.getGamepads ? navigator.getGamepads.bind(navigator) : function () { return []; };
  function slot() { var g = Array.from(real()), i = g.findIndex(function (x) { return !x; }); return i < 0 ? g.length : i; }
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: function () {
    var g = Array.from(real());
    if (rc.connected) { var p = pad(); g[p.index] = p; }
    return g;
  } });

  /* ---- nut noi goc man hinh ---- */
  var btn;
  function paint() {
    if (!btn) return;
    btn.textContent = rc.status === 'Chưa kết nối' ? '🎮 Kết nối tay cầm DJI' : '🎮 ' + rc.status;
    btn.style.display = rc.connected ? 'none' : 'block';
  }
  addEventListener('DOMContentLoaded', function () {
    if (document.documentElement.hasAttribute('data-dji-no-button')) return;
    btn = document.createElement('button');
    btn.style.cssText = 'position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:99999;max-width:90vw;padding:12px 18px;border:0;border-radius:24px;background:#111;color:#fff;font:600 15px system-ui,sans-serif';
    btn.onclick = function () { rc.connect(); };
    document.body.appendChild(btn); paint();
  });
})();
