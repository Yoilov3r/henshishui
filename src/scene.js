/* 恨逝水 / 纂事近 — 阴雨 · 积水 · 沉没 场景引擎（纯 Canvas 2D，无依赖）
 * 同一份渲染代码同时跑在浏览器与 Node（@napi-rs/canvas）中，方便离线校验画面。
 */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;
  var POOL_AT = 30;      // 秒：开始积水
  var FULL_AT = 600;     // 秒：灌满整屏

  /* 两种形态：细雨沉沦 / 狂风骤雨（后者含雷电与书帛撕裂） */
  var MODES = {
    calm: {
      poolAt: POOL_AT, fullAt: FULL_AT, exponent: 1.12,
      rainDensity: 1, rainSpeed: 1, rainLen: 1, rainAlpha: 1, wind: 1, wave: 1, spray: 1,
      fog: 1, lightning: false, crackAt: Infinity
    },
    storm: {
      poolAt: 3, fullAt: 10, exponent: 0.95,
      rainDensity: 1.8, rainSpeed: 1.4, rainLen: 1.55, rainAlpha: 1.3, wind: 3.0, wave: 2.1, spray: 1.7,
      fog: 1.5, lightning: true, crackAt: 10, crackFullAt: 62
    }
  };

  /* 水面波形：长短波叠加，各自方向、速度、包络都不同，避免“一条正弦线”的廉价感 */
  var WAVE_BANDS = [
    { k: 0.0037, w: 0.34, a: 1.45, dir: 1, off: 0.7, envW: 0.061, envOff: 0.0 },
    { k: 0.0071, w: 0.54, a: 1.05, dir: 1, off: 2.1, envW: 0.083, envOff: 1.2 },
    { k: 0.0124, w: 0.86, a: 0.74, dir: 1, off: 4.3, envW: 0.047, envOff: 2.6 },
    { k: 0.0211, w: 1.24, a: 0.48, dir: -1, off: 1.4, envW: 0.096, envOff: 0.8 },
    { k: 0.0346, w: 1.85, a: 0.31, dir: -1, off: 5.2, envW: 0.073, envOff: 3.4 },
    { k: 0.0558, w: 2.60, a: 0.20, dir: 1, off: 3.0, envW: 0.110, envOff: 1.7 },
    { k: 0.0871, w: 3.75, a: 0.13, dir: 1, off: 0.3, envW: 0.135, envOff: 4.1 }
  ];

  /* ---------------------------------------------------------------- 工具 */

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, k) { return a + (b - a) * k; }

  function makeRand(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), 1 | t);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCanvas(w, h) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (typeof document !== 'undefined' && document.createElement) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      return c;
    }
    return global.__createCanvas(w, h);
  }

  /* 竖排标点的视觉位置：dx/dy 以 em 为单位，rot 为旋转角 */
  /* Ma Shan Zheng / Zhi Mang Xing 未收录的两个生僻字，改用楷体族渲染 */
  var FALLBACK_GLYPHS = { '傔': 1, '飏': 1 };

  var PUNCT = {
    '，': { dx: 0.30, dy: -0.30 },
    '、': { dx: 0.30, dy: -0.26 },
    '。': { dx: 0.24, dy: -0.28 },
    '！': { dx: 0.00, dy: -0.06 },
    '？': { dx: 0.00, dy: -0.08 },
    '；': { dx: 0.26, dy: -0.14 },
    '：': { dx: 0.26, dy: -0.14 },
    '《': { dx: 0.00, dy: 0.02, rot: Math.PI / 2 },
    '》': { dx: 0.00, dy: 0.02, rot: Math.PI / 2 }
  };

  /* ------------------------------------------------------------- 文字排版 */

  function measureColumn(lines, cell) {
    var max = 0;
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].length > max) max = lines[i].length;
    }
    return max * cell;
  }

  function makeColumn(x, w, size, cellH, text, isTitle) {
    var cells = [];
    for (var i = 0; i < text.length; i++) {
      cells.push({
        ch: text.charAt(i),
        x: x + w / 2,
        y: i * cellH + cellH / 2,
        size: size,
        title: !!isTitle
      });
    }
    return { x: x, w: w, y: 0, cells: cells, height: text.length * cellH };
  }

  function computeLayout(w, h, poems) {
    var marginX = Math.max(26, Math.round(w * 0.034));
    var marginTop = Math.max(34, Math.round(h * 0.075));
    var marginBottom = Math.max(26, Math.round(h * 0.05));
    var availW = w - marginX * 2;
    var availH = h - marginTop - marginBottom;
    var sizes = [30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16];

    for (var s = 0; s < sizes.length; s++) {
      var fs = sizes[s];
      var cellH = Math.round(fs * 1.09);
      var pitch = Math.round(fs * 1.27);
      var titleSize = Math.round(fs * 1.46);
      var titleCellH = Math.round(titleSize * 1.10);
      var titleAdv = Math.round(titleSize * 1.24);
      var gapTitleBody = Math.round(fs * 0.72);
      var gapPoems = Math.round(fs * 1.9);

      var width = 0;
      for (var p = 0; p < poems.length; p++) {
        width += titleAdv + gapTitleBody + poems[p].lines.length * pitch;
        if (p < poems.length - 1) width += gapPoems;
      }
      var height = 0;
      for (var q = 0; q < poems.length; q++) {
        height = Math.max(height, measureColumn(poems[q].lines, cellH) + cellH * 1.75);
      }
      if (width <= availW && height <= availH) {
        var columns = [];
        var cursor = width;
        for (var pi = 0; pi < poems.length; pi++) {
          var poem = poems[pi];
          columns.push(makeColumn(cursor - titleAdv, titleAdv, titleSize, titleCellH, poem.title, true));
          cursor -= titleAdv + gapTitleBody;
          for (var li = 0; li < poem.lines.length; li++) {
            columns.push(makeColumn(cursor - pitch, pitch, fs, cellH, poem.lines[li], false));
            cursor -= pitch;
          }
          if (pi < poems.length - 1) cursor -= gapPoems;
        }
        var shift = -cursor;
        for (var c = 0; c < columns.length; c++) {
          columns[c].x += shift;
          for (var m = 0; m < columns[c].cells.length; m++) columns[c].cells[m].x += shift;
        }
        var seals = [];
        for (var z = 0; z < poems.length; z++) {
          var last = columns[columns.length - 1];
          var lines = poems[z].lines;
          var maxLen = 0;
          for (var k = 0; k < lines.length; k++) if (lines[k].length > maxLen) maxLen = lines[k].length;
          var firstColX = null;
          seals.push({
            x: firstColX === null ? null : firstColX,
            y: maxLen * cellH + cellH * 1.35,
            size: fs * 1.72,
            ch: poems[z].seal || poems[z].title.charAt(1)
          });
        }
        // 印章落在每首诗末列（最左一列）下方
        var poemEnds = [];
        var idx = 0;
        for (var pz = 0; pz < poems.length; pz++) {
          idx += 1 + poems[pz].lines.length;
          poemEnds.push(columns[idx - 1]);
        }
        for (var sz = 0; sz < seals.length; sz++) {
          seals[sz].x = poemEnds[sz].x + poemEnds[sz].w / 2;
        }
        return {
          mode: 'row',
          fs: fs, cellH: cellH, pitch: pitch, titleSize: titleSize, titleCellH: titleCellH,
          contentW: width, contentH: height,
          originX: Math.round((w - width) / 2),
          originY: Math.round(marginTop + Math.max(0, availH - height) * 0.26),
          columns: columns, seals: seals,
          docHeight: h, marginX: marginX, marginTop: marginTop
        };
      }
    }
    return buildWrapped(w, h, poems, marginX, marginTop, marginBottom);
  }

  /* 窄屏：保持竖排，列满换行，页面纵向滚动 */
  function buildWrapped(w, h, poems, marginX, marginTop, marginBottom) {
    var fs = w < 420 ? 15 : (w < 780 ? 16 : 17);
    var cellH = Math.round(fs * 1.10);
    var pitch = Math.round(fs * 1.30);
    var titleSize = Math.round(fs * 1.4);
    var titleCellH = Math.round(titleSize * 1.10);
    var titleAdv = Math.round(titleSize * 1.34);
    var perRow = Math.max(3, Math.floor((w - marginX * 2) / pitch));
    var columns = [];
    var seals = [];
    var y = 0;
    var maxHeight = 0;

    for (var p = 0; p < poems.length; p++) {
      var poem = poems[p];
      var rest = poem.lines.slice();
      var first = true;
      var maxLen = 0;
      for (var l = 0; l < poem.lines.length; l++) if (poem.lines[l].length > maxLen) maxLen = poem.lines[l].length;
      while (first || rest.length) {
        var take = Math.max(1, first ? perRow - 1 : perRow);
        var slice = rest.splice(0, take);
        var cursor = w - marginX;
        if (first) {
          var tc = makeColumn(cursor - titleAdv, titleAdv, titleSize, titleCellH, poem.title, true);
          tc.y = y;
          columns.push(tc);
          cursor -= titleAdv + Math.round(fs * 0.6);
        }
        for (var i = 0; i < slice.length; i++) {
          var col = makeColumn(cursor - pitch, pitch, fs, cellH, slice[i], false);
          col.y = y;
          columns.push(col);
          cursor -= pitch;
        }
        y += maxLen * cellH + Math.round(cellH * 1.85);
        first = false;
      }
      seals.push({ x: columns[columns.length - 1].x + pitch / 2, y: y - Math.round(cellH * 1.4), size: fs * 1.7, ch: poem.seal || poem.title.charAt(1) });
      if (p < poems.length - 1) y += Math.round(cellH * 1.6);
      maxHeight = y;
    }
    for (var c = 0; c < columns.length; c++) {
      for (var m = 0; m < columns[c].cells.length; m++) columns[c].cells[m].y += columns[c].y;
    }
    return {
      mode: 'wrap',
      fs: fs, cellH: cellH, pitch: pitch, titleSize: titleSize, titleCellH: titleCellH,
      contentW: w, contentH: maxHeight,
      originX: 0, originY: marginTop,
      columns: columns, seals: seals,
      docHeight: Math.round(maxHeight + marginTop + marginBottom),
      marginX: marginX, marginTop: marginTop
    };
  }

  /* ------------------------------------------------------------ 文字图层 */

  function renderTextLayer(layout, families, dpr) {
    var cw = Math.max(1, Math.round(layout.contentW));
    var ch = Math.max(1, Math.round(layout.contentH + layout.cellH * 2.2));
    var canvas = makeCanvas(cw * dpr, ch * dpr);
    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    var rand = makeRand(0x5eed1);
    for (var i = 0; i < layout.columns.length; i++) {
      var col = layout.columns[i];
      var baseY = col.y || 0;
      for (var j = 0; j < col.cells.length; j++) drawGlyph(ctx, col.cells[j], baseY, families, rand);
    }
    for (var s = 0; s < layout.seals.length; s++) drawSeal(ctx, layout.seals[s], families);
    return { canvas: canvas, w: cw, h: ch };
  }

  function drawGlyph(ctx, cell, offsetY, families, rand) {
    var ch = cell.ch;
    var size = cell.size;
    var rule = PUNCT[ch];
    var jitter = rand() * 0.09;
    ctx.save();
    ctx.translate(cell.x, cell.y + offsetY);
    if (rule) {
      ctx.translate((rule.dx || 0) * size, (rule.dy || 0) * size);
      if (rule.rot) ctx.rotate(rule.rot);
    }
    var fam = cell.title ? families.title : families.poem;
    if (FALLBACK_GLYPHS[ch]) fam = families.fallback || fam;
    ctx.font = size + 'px ' + fam;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (cell.title) {
      ctx.shadowColor = 'rgba(198,88,62,0.36)';
      ctx.shadowBlur = size * 0.5;
      ctx.fillStyle = 'rgba(176,58,42,' + (0.95 - jitter * 0.4).toFixed(3) + ')';
      ctx.fillText(ch, 0, 0);
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(212,94,64,0.82)';
      ctx.fillText(ch, 0, 0);
    } else {
      ctx.shadowColor = 'rgba(186,214,214,0.24)';
      ctx.shadowBlur = size * 0.34;
      ctx.fillStyle = 'rgba(233,239,232,' + (0.97 - jitter).toFixed(3) + ')';
      ctx.fillText(ch, 0, 0);
    }
    ctx.restore();
  }

  function drawSeal(ctx, seal, families) {
    if (seal.x === null) return;
    var s = seal.size;
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = 'rgba(166,52,38,0.94)';
    ctx.fillRect(seal.x - s / 2, seal.y - s / 2, s, s);
    ctx.shadowBlur = 0;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.font = s * 0.72 + 'px ' + families.title;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(seal.ch, seal.x, seal.y + s * 0.02);
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
  }

  /* -------------------------------------------------------------- 静态底 */

  function buildBackdrop(w, h, seed, mode) {
    var canvas = makeCanvas(w, h);
    var ctx = canvas.getContext('2d');
    var rand = makeRand(seed);

    // 从山谷的天光到近岸，按景深逐层落墨。只在视口变化时绘制。
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    const storm = mode === 'storm';
    sky.addColorStop(0, '#040b12');
    sky.addColorStop(.39, storm ? '#192439' : '#142e38');
    sky.addColorStop(.7, storm ? '#536079' : '#577d80');
    sky.addColorStop(1, '#050e14');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    function haze(x, y, rx, ry, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0,0,0,0,0,1);
      g.addColorStop(0, color);
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.fillRect(-1,-1,2,2);
      ctx.restore();
    }

    const unit = Math.min(w,h);
    const mx = w*.23, my = h*.48;
    haze(mx,my,unit*.44,unit*.33,'rgba(179,213,204,.22)');
    ctx.fillStyle = storm ? '#b1c4dc24' : '#fff0cb40';
    ctx.beginPath();
    ctx.arc(mx,my,unit*.064,0,Math.PI*2);
    ctx.fill();
    for (let j=0;j<19;j++)
      haze(mx+(rand()-.5)*unit*.4,my+(rand()-.5)*unit*.16,unit*.22,unit*(.01+rand()*.025),'#12263530');

    function pine(x,y,size) {
      ctx.fillRect(x,y-size,1,size+2);
      for (let k=1;k<=9;k++) {
        const span = size*(.04+k*.019)*(.6+rand()*.65);
        const top = y-size+k*size*.084;
        ctx.beginPath();
        ctx.moveTo(x,top-size*.13);
        ctx.lineTo(x-span,top+size*.09);
        ctx.lineTo(x+span*.85,top+size*.06);
        ctx.fill();
      }
    }

    const inks = ['#344f5b','#213d49','#112934','#091921','#051016'];
    for (let layer=0;layer<5;layer++) {
      const base = h*(.55+layer*.097);
      const phase = 4.3*layer;
      function ridge(x) {
        const u = x/w;
        let v = Math.sin(u*8+phase)*.062 + Math.sin(u*17-phase)*.029;
        for (let j=1;j<7;j++)
          v += Math.sin(u*23*Math.pow(2,j)+phase+j)*.032/Math.pow(1.72,j);
        return base+v*h*(1-layer*.105);
      }
      ctx.fillStyle = inks[layer];
      ctx.beginPath();
      ctx.moveTo(0,h);
      for(let x=0;x<=w;x++) ctx.lineTo(x,ridge(x)+rand()*1.8);
      ctx.lineTo(w,h);
      ctx.fill();
      if(layer>=2) {
        for(let x=0;x<w;x+=1+rand()*5)
          pine(x,ridge(x)+2,unit*(.003+Math.pow(rand(),4)*.004*layer*layer));
      }
      if(layer===2) {
        const tx=w*.73, ty=ridge(tx)+3, size=unit*.046;
        ctx.save();
        ctx.translate(tx,ty);
        ctx.scale(size,size);
        ctx.fillRect(-.02,-3.7,.04,3.8);
        for(let i=0;i<5;i++) {
          ctx.fillStyle = inks[layer];
          ctx.fillRect(-.37,-.54,.74,.59);
          ctx.beginPath();
          ctx.moveTo(-.84,-.72);
          ctx.quadraticCurveTo(-.64,-.52,0,-1.03);
          ctx.quadraticCurveTo(.64,-.52,.84,-.72);
          ctx.quadraticCurveTo(.63,-.32,0,-.41);
          ctx.quadraticCurveTo(-.63,-.32,-.84,-.72);
          ctx.fill();
          ctx.fillStyle = '#f3b474';
          for(let j=-1;j<=1;j++) if(rand()>.26) ctx.fillRect(j*.21-.04,-.32,.075,.16);
          ctx.translate(0,-.64);
          ctx.scale(.89,.94);
        }
        ctx.restore();
        haze(tx,ty-size*1.6,size*1.5,size*2.2,'#ffb66a21');
      }
      if(layer<4) for(let j=0;j<9;j++)
        haze(rand()*w,base+h*rand()*.1,w*.34,h*(.018+rand()*.055),'#97b9be23');
    }
    ctx.fillStyle = storm ? '#060a1c57' : '#020c1345';
    ctx.fillRect(0,0,w,h);
    drawEave(ctx,w,h);
    return canvas;
  }

  function drawEave(ctx, w, h) {
    var right = w + 8;
    var tipX = w - Math.min(w * 0.30, 470);
    var eaveY = h * 0.118;
    var topY = -8;
    function eavePoint(k) {
      var x = lerp(tipX, right, k);
      var base = lerp(eaveY, h * 0.030, Math.pow(k, 0.55));
      var dip = -h * 0.036 * Math.exp(-Math.pow(k / 0.11, 2));
      return [x, base + dip];
    }
    ctx.beginPath();
    ctx.moveTo(right, topY);
    var N = 26;
    for (var s = N; s >= 0; s--) {
      var p = eavePoint(s / N);
      ctx.lineTo(p[0], p[1]);
    }
    ctx.lineTo(tipX + 4, eaveY - h * 0.012);
    ctx.lineTo(tipX + 4, topY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(3,6,8,0.94)';
    ctx.fill();

    // 檐口一线反光
    ctx.beginPath();
    for (var e = 0; e <= N; e++) {
      var pe = eavePoint(e / N);
      if (e === 0) ctx.moveTo(pe[0], pe[1] + 1.5);
      else ctx.lineTo(pe[0], pe[1] + 1.5);
    }
    ctx.strokeStyle = 'rgba(146,178,184,0.10)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // 瓦垄
    for (var i = 1; i < 20; i++) {
      var k = i / 20;
      var x0 = lerp(tipX + 10, right, k);
      var p1 = eavePoint(k);
      ctx.beginPath();
      ctx.moveTo(x0 + (p1[1] - topY) * 0.28, topY);
      ctx.lineTo(p1[0] - 1, p1[1] - 3);
      ctx.strokeStyle = 'rgba(120,150,158,0.055)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    // 瓦当
    for (var t = 0; t < 26; t++) {
      var kk = t / 25;
      var pt = eavePoint(kk);
      var cx = pt[0];
      var cy = pt[1] + 7;
      var r = 3.1 + 1.5 * (1 - kk);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.fillStyle = 'rgba(132,164,170,0.09)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.46, 0, TAU);
      ctx.fillStyle = 'rgba(6,11,14,0.7)';
      ctx.fill();
    }
  }

  /* --------------------------------------------------------------- 灯笼 */

  function lanternSet(w, h) {
    return [
      { x: w - Math.min(w * 0.235, 340), y: h * 0.056, size: Math.max(15, h * 0.021), phase: 0.0, bright: 1.0 },
      { x: w - Math.min(w * 0.150, 214), y: h * 0.046, size: Math.max(12, h * 0.016), phase: 1.7, bright: 0.72 },
      { x: w - Math.min(w * 0.086, 122), y: h * 0.036, size: Math.max(9, h * 0.013), phase: 3.1, bright: 0.5 }
    ];
  }

  function drawLanterns(ctx, lanterns, t, dim, glowWarm, gust) {
    gust = gust || 1;
    for (var i = 0; i < lanterns.length; i++) {
      var L = lanterns[i];
      var sway = (Math.sin(t * 0.55 + L.phase) * 0.028 + Math.sin(t * 1.31 + L.phase * 1.7) * 0.012) * gust;
      var x = L.x + sway * 60;
      var y = L.y;
      var s = L.size;
      var a = 0.15 * L.bright * dim;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.drawImage(glowWarm, x - s * 7.5, y - s * 7.5, s * 15, s * 15);
      ctx.restore();

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(sway * 1.6);
      ctx.beginPath();
      ctx.moveTo(0, -s * 3.4);
      ctx.lineTo(0, -s * 1.05);
      ctx.strokeStyle = 'rgba(10,14,16,0.9)';
      ctx.lineWidth = 1;
      ctx.stroke();
      var body = ctx.createLinearGradient(-s, -s, s, s);
      body.addColorStop(0, 'rgba(196,72,48,' + (0.85 * dim).toFixed(3) + ')');
      body.addColorStop(0.45, 'rgba(238,168,84,' + (0.92 * dim).toFixed(3) + ')');
      body.addColorStop(1, 'rgba(150,56,40,' + (0.8 * dim).toFixed(3) + ')');
      ctx.beginPath();
      ctx.ellipse(0, 0, s * 0.86, s, 0, 0, TAU);
      ctx.fillStyle = body;
      ctx.fill();
      ctx.strokeStyle = 'rgba(60,22,14,0.5)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, s * 0.30, s, 0, 0, TAU);
      ctx.strokeStyle = 'rgba(90,34,22,0.22)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, s * 1.0);
      ctx.lineTo(0, s * 1.5);
      ctx.strokeStyle = 'rgba(196,150,70,0.45)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------ 雨 */

  var RAIN_LAYERS = [
    { share: 0.60, speed: [360, 520], len: [9, 19], width: 1.0, alpha: 0.115, wind: 0.62, splash: 0.35 },
    { share: 0.30, speed: [620, 830], len: [17, 34], width: 1.3, alpha: 0.185, wind: 0.84, splash: 0.75 },
    { share: 0.10, speed: [950, 1280], len: [30, 66], width: 1.9, alpha: 0.30, wind: 1.0, splash: 1.0 }
  ];

  function windAt(t, conf) {
    var base = -30 + 30 * Math.sin(t * 0.105) + 16 * Math.sin(t * 0.335 + 1.7) + 8 * Math.sin(t * 0.94 + 0.4);
    if (!conf || conf.wind === 1) return base;
    var gust = 84 * Math.sin(t * 0.285) + 44 * Math.sin(t * 0.72 + 1.3)
      + 21 * Math.sin(t * 1.68 + 0.5) + 11 * Math.sin(t * 3.13 + 2.2);
    return base + gust;
  }

  /* ----------------------------------------------------------- 引擎主体 */

  function create(canvas, opts) {
    opts = opts || {};
    var poems = (opts.poems || []).map(function (p) {
      return { title: p.title, lines: p.lines.slice(), seal: p.seal || p.title.replace(/[《》]/g, '').charAt(0) };
    });
    var families = opts.families || { poem: 'serif', title: 'serif' };
    var seed = opts.seed || 20261014;
    var reduced = !!opts.reducedMotion;
    var conf = MODES[opts.mode] || MODES.calm;
    var onStrike = opts.onStrike || null;
    var w = 100, h = 100, dpr = 1;
    var mainCtx = canvas.getContext('2d');
    var ctx = mainCtx;
    var tearCanvas = null, tearCtx = null;
    var rand = makeRand(seed);
    var layout = null, textLayer = null, backdrop = null;
    var scratch = makeCanvas(4, 4);
    var noiseTile = null;
    var lanterns = [];
    var drops = [], splashes = [], ripples = [], crowns = [];
    var profile = new Float32Array(2);
    var profileStep = 8;
    var t = 0, animT = 0;
    var level = 0, waterY = 0, scrollY = 0;
    var surge = 0, surgeVel = 0;
    var density = 1, avgDt = 16;
    var postLayer = null, glowCool = null, glowWarm = null;
    var displacement, velocity, mirror, silt = [], tearScale = 1;

    function levelFor(sec) {
      if (sec <= conf.poolAt) return 0;
      var u = clamp((sec - conf.poolAt) / (conf.fullAt - conf.poolAt), 0, 1);
      return Math.pow(u, conf.exponent);
    }

    function buildNoise() {
      var n = 128;
      var c = makeCanvas(n, n);
      var nc = c.getContext('2d');
      var img = nc.createImageData(n, n);
      var nr = makeRand(99);
      for (var i = 0; i < n * n; i++) {
        var light = nr() > 0.5;
        var v = light ? 210 + nr() * 45 : nr() * 26;
        img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v;
        img.data[i * 4 + 3] = nr() * 34;
      }
      nc.putImageData(img, 0, 0);
      return c;
    }

    /* 预烘的柔光贴图：所有“径向渐变光晕”都用它缩放贴出，避免逐像素算渐变 */
    function buildGlow(r, g, b) {
      var n = 128;
      var c = makeCanvas(n, n);
      var gc = c.getContext('2d');
      var grad = gc.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
      grad.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',1)');
      grad.addColorStop(0.42, 'rgba(' + r + ',' + g + ',' + b + ',0.34)');
      grad.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)');
      gc.fillStyle = grad;
      gc.fillRect(0, 0, n, n);
      return c;
    }

    function drawGlow(sprite, x, y, rx, ry, alpha, rot) {
      if (alpha <= 0.002 || rx <= 0 || ry <= 0) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      if (rot) ctx.rotate(rot);
      ctx.drawImage(sprite, -rx, -ry, rx * 2, ry * 2);
      ctx.restore();
    }

    /* 暗角 + 底部压暗 + 颗粒，烘成一层，每帧一次贴图 */
    function buildPostLayer() {
      var layer = makeCanvas(w, h);
      var pc = layer.getContext('2d');
      var g = pc.createRadialGradient(w * 0.5, h * 0.46, Math.min(w, h) * 0.18, w * 0.5, h * 0.52, Math.max(w, h) * 0.78);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.16)');
      g.addColorStop(1, 'rgba(0,0,0,0.66)');
      pc.fillStyle = g;
      pc.fillRect(0, 0, w, h);
      var bottom = pc.createLinearGradient(0, h * 0.72, 0, h);
      bottom.addColorStop(0, 'rgba(2,6,8,0)');
      bottom.addColorStop(1, 'rgba(2,6,8,0.42)');
      pc.fillStyle = bottom;
      pc.fillRect(0, h * 0.72, w, h * 0.28);
      var pat = pc.createPattern(noiseTile, 'repeat');
      if (pat) {
        pc.globalAlpha = 0.3;
        pc.fillStyle = pat;
        pc.fillRect(0, 0, w, h);
        pc.globalAlpha = 1;
      }
      return layer;
    }

    function rebuild() {
      rand = makeRand(seed);
      layout = computeLayout(w, h, poems);
      textLayer = renderTextLayer(layout, families, dpr);
      backdrop = buildBackdrop(Math.round(w), Math.round(h), seed + 7, opts.mode);
      lanterns = lanternSet(w, h);
      var sw = Math.max(1, Math.round(w*dpr)), sh = Math.max(1, Math.round(h*dpr));
      if (scratch.width < sw || scratch.height < sh) {
        scratch = makeCanvas(sw, sh);
      }
      var n = Math.max(48, Math.ceil(w / 4) + 1);
      profile = new Float32Array(n);
      if (!noiseTile) noiseTile = buildNoise();
      displacement = new Float32Array(n);
      velocity = new Float32Array(n);
      mirror = makeCanvas(w,h);
      // 水下悬浮细屑
      silt.length = 0;
      var sr = makeRand(seed + 517);
      for (var si = 0; si < 110; si++) {
        silt.push({
          x: sr(), d: sr(), r: 0.5 + sr() * 1.5,
          ph: sr() * TAU, sp: 0.4 + sr() * 1.2
        });
      }
      glowCool = buildGlow(178, 226, 224);
      glowWarm = buildGlow(234, 170, 92);
      postLayer = buildPostLayer();

      seedDrops(true);
    }

    function waterGradient() {
      var g = ctx.createLinearGradient(0, waterY - 2, 0, h + 2);
      var topA = 0.30;
      var midA = clamp(0.46 + level * 0.24, 0.46, 0.78);
      var botA = clamp(0.78 + level * 0.10, 0.78, 0.9);
      g.addColorStop(0, 'rgba(126,176,178,' + topA.toFixed(3) + ')');
      g.addColorStop(0.14, 'rgba(60,116,126,' + (topA + 0.22).toFixed(3) + ')');
      g.addColorStop(0.42, 'rgba(22,58,68,' + midA.toFixed(3) + ')');
      g.addColorStop(0.75, 'rgba(9,28,34,' + botA.toFixed(3) + ')');
      g.addColorStop(1, 'rgba(4,14,18,' + botA.toFixed(3) + ')');
      return g;
    }

    function dropTarget() {
      var base = clamp((w * h) / 2450, 220, 900);
      return Math.round(base * density * conf.rainDensity * (reduced ? 0.55 : 1));
    }

    function makeDrop(layerIdx, initial) {
      var L = RAIN_LAYERS[layerIdx];
      return {
        layer: layerIdx,
        x: rand() * (w + 240) - 120,
        y: initial ? rand() * (h * 1.0) : -rand() * (h * 0.4) - 14,
        speed: lerp(L.speed[0], L.speed[1], rand()) * conf.rainSpeed,
        len: lerp(L.len[0], L.len[1], rand()) * conf.rainLen,
        jitter: (rand() - 0.5) * 34 * (1 + (conf.wind - 1) * 0.55)
      };
    }

    function seedDrops(initial) {
      var target = dropTarget();
      drops.length = 0;
      for (var i = 0; i < target; i++) {
        var r = rand();
        var li = r < RAIN_LAYERS[0].share ? 0 : (r < RAIN_LAYERS[0].share + RAIN_LAYERS[1].share ? 1 : 2);
        drops.push(makeDrop(li, initial));
      }
    }

    function resize(cssW, cssH, ratio) {
      w = Math.max(240, Math.round(cssW));
      h = Math.max(240, Math.round(cssH));
      dpr = ratio || 1;
      var pixels = w * h * dpr * dpr;
      var maxPixels = 2.6e6;
      if (pixels > maxPixels) dpr = dpr * Math.sqrt(maxPixels / pixels);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (canvas.style) {
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
      }
      ctx = canvas.getContext('2d');
      mainCtx = ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (isFinite(conf.crackAt)) {
        // 撕裂是画面的尾声，内部按像素预算降一档渲染，再放大贴回，省下大量逐片拷贝
        tearScale = Math.min(dpr, Math.sqrt(9.5e5 / (w * h)));
        tearCanvas = makeCanvas(Math.max(1, Math.round(w * tearScale)), Math.max(1, Math.round(h * tearScale)));
        tearCtx = tearCanvas.getContext('2d');
        tearCtx.setTransform(tearScale, 0, 0, tearScale, 0, 0);
        fragments = buildFragments();
      }
      rebuild();
      updateSurface();
      return layout;
    }

    function surfaceBase() { return h - level * h; }

    function updateSurface() {
      waterY = surfaceBase();
      var n = profile.length;
      var step = w / (n - 1);
      profileStep = step;
      var wet = level > 0.002;
      var amp = wet ? (1.2 + 2.6 * level) * conf.wave * clamp(waterY/50,0,1) : 0;
      var wind = windAt(animT, conf);
      var heave = 0;
      if (wet) {
        heave = (Math.sin(animT * 0.50 + 1.3) * 1.9
          + Math.sin(animT * 1.17 + 0.35) * 0.85
          + Math.sin(animT * 0.23 + 2.4) * 2.4) * (0.30 + 0.70 * level) * (0.7 + 0.3 * conf.wave) + surge;
        heave = clamp(heave, -9, 12);
        if (level > 0.985) heave = Math.max(heave, 0);   // 灌满后水面不再整体下移
      }
      for (var i = 0; i < n; i++) {
        var x = i * step;
        var y = waterY - heave;
        if (amp > 0) {
          for (var b = 0; b < WAVE_BANDS.length; b++) {
            var band = WAVE_BANDS[b];
            var env = 0.66 + 0.34 * Math.sin(animT * band.envW + band.envOff);

            y += Math.sin(x * band.k * band.dir + animT * band.w + wind*.004*band.dir + band.off) * band.a * env * amp;
          }
        }
        profile[i] = level>=1 ? -4 : y + displacement[i];
      }
    }

    // 一维阻尼波动方程。碰撞注入向下的速度，波峰向左右传播和反射。
    function propagate(dt) {
      const steps=Math.max(1,Math.ceil(dt*120)), step=dt/steps;
      const c2=Math.pow((112+35*conf.wave)/profileStep,2);
      const n=displacement.length;
      for(let k=0;k<steps;k++){
        for(let i=0;i<n;i++){
          const center=displacement[i];
          const left=i?displacement[i-1]:center;
          const right=i<n-1?displacement[i+1]:center;
          velocity[i]+=step*(c2*(left+right-2*center)-36*center-4.8*velocity[i]);
        }
        for(let i=0;i<n;i++) displacement[i]+=velocity[i]*step;
      }
    }

    function surfaceAt(x) {
      var i = x / profileStep;
      var i0 = Math.floor(i);
      if (i0 < 0) i0 = 0;
      if (i0 > profile.length - 2) i0 = profile.length - 2;
      var f = i - i0;
      return profile[i0] * (1 - f) + profile[i0 + 1] * f;
    }

    function spawnSplash(x, y, strength, impact) {
      var onFloor = level <= 0.002;
      if (x<0 || x>=w || level>=1) return;
      if(!onFloor) velocity[Math.round(x/profileStep)] += 42*strength*impact;
      var lift = onFloor ? .65 : .78;
      var spray = .65+.15*conf.spray;
      var count = Math.round((1 + 2.2 * strength + rand()) * spray);
      for (var i = 0; i < count; i++) {
        var ang = (rand() - 0.5) * 2.6;
        var sp = (34 + 150 * strength) * lerp(0.5, 1.25, rand()) * spray;
        splashes.push({
          x: x + (rand() - 0.5) * 3,
          y: y - 1,
          vx: Math.sin(ang) * sp + windAt(animT, conf) * 0.5,
          vy: (-Math.abs(Math.cos(ang)) * sp * 1.05 - impact * 40 * rand()) * lift,
          life: 0.24 + rand() * 0.55,
          t: 0,
          px: x,
          py: y
        });
      }
      if (level > 0.02) {
        ripples.push({ x: x, z:rand()**2, t: 0, life: 0.5 + rand() * 0.65, maxR: (14 + 46 * strength) * (0.75 + conf.wave * 0.26), amp: (0.5 + strength * 0.8) * conf.wave });
        if (ripples.length > 70) ripples.shift();
      }
      crowns.push({
        x: x, y: y, t: 0, life: 0.16 + rand() * 0.12,
        h: (2 + 6 * strength) * (.4+rand()),
        w: (3 + 4 * rand()) * (onFloor ? 1.3 : 1),
        a: 0.25 + 0.4 * strength
      });
    }

    function stepSim(dt) {
      if(level>0 && level<1) propagate(dt);
      var wind = windAt(animT, conf);
      var i, d;
      for (i = 0; i < drops.length; i++) {
        d = drops[i];
        var L = RAIN_LAYERS[d.layer];
        d.y += d.speed * dt;
        d.x += (wind * L.wind + d.jitter) * dt;
        var sy = surfaceAt(d.x);
        if (d.y >= sy) {
          // 水面漫过视口顶端后，雨点落在屏幕外，不再生成水花
          if (sy > 1.5) spawnSplash(d.x, sy, L.splash * lerp(0.55, 1.15, rand()), clamp(d.speed / 1000, 0.3, 1.3));
          var nd = makeDrop(d.layer, false);
          d.x = nd.x; d.y = nd.y; d.speed = nd.speed; d.len = nd.len; d.jitter = nd.jitter;
        } else if (d.x < -150 || d.x > w + 150) {
          d.x = d.x < 0 ? w + 140 : -140;
        }
      }
      for (i = splashes.length - 1; i >= 0; i--) {
        var p = splashes[i];
        p.t += dt;
        if (p.t >= p.life) { splashes.splice(i, 1); continue; }
        p.px = p.x; p.py = p.y;
        p.vy += 1480 * dt;
        p.vx -= p.vx * 1.5 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.vy > 0 && p.y > surfaceAt(p.x)) { splashes.splice(i, 1); continue; }
      }
      if (splashes.length > 760) splashes.splice(0, splashes.length - 760);
      for (i = ripples.length - 1; i >= 0; i--) {
        ripples[i].t += dt;
        if (ripples[i].t >= ripples[i].life) ripples.splice(i, 1);
      }
      for (i = crowns.length - 1; i >= 0; i--) {
        crowns[i].t += dt;
        if (crowns[i].t >= crowns[i].life) crowns.splice(i, 1);
      }
    }

    function advance(dt) {
      if (!(dt > 0)) return;
      t += dt;
      // 慢帧仍计入真实时长，粒子积分保持稳定。
      dt = Math.min(dt, .05);
      animT += dt;
      var prev = level;
      level = levelFor(t);
      // 水位上升时给水面一点“水势”：弹簧式滞后与回弹 + 升水带来的推出涟漪
      var dLevel = (level - prev) / Math.max(dt, 0.0001);

      surgeVel += (dLevel * 150 - surge * 4.6 - surgeVel * 2.6) * dt;
      surge = clamp(surge + surgeVel * dt, -7, 10);
      if (level > prev && level > 0.001 && ripples.length < 34 && rand() < 0.55) {
        var rush = Math.min(2, Math.max(1, Math.ceil(dLevel * 10)));
        for (var s = 0; s < rush; s++) {
          ripples.push({
            x: rand() * w, t: 0, life: 0.95 + rand() * 0.75,
            maxR: 40 + rand() * 78, amp: 0.30 + level * 0.5
          });
        }
      }
      if (drops.length !== dropTarget()) seedDrops(false);
      stepSim(dt);
      updateStorm(dt);
      avgDt = avgDt * 0.94 + dt * 1000 * 0.06;
      if (avgDt > 26 && density > 0.55) density = Math.max(0.55, density - 0.012);
      else if (avgDt < 15 && density < 1) density = Math.min(1, density + 0.006);
    }

    /* ------------------------------------------------------- 电闪雷鸣 */

    var bolts = [], flash = 0, strikeTimer = 1.1;

    function boltPath(x0, y0, x1, y1, rnd) {
      var pts = [[x0, y0], [x1, y1]];
      var disp = Math.abs(y1 - y0) * 0.24 + 8;
      for (var it = 0; it < 5; it++) {
        var next = [pts[0]];
        for (var i = 1; i < pts.length; i++) {
          var a = pts[i - 1], b = pts[i];
          next.push([(a[0] + b[0]) / 2 + (rnd() - 0.5) * disp, (a[1] + b[1]) / 2 + (rnd() - 0.5) * disp * 0.22]);
          next.push(b);
        }
        pts = next;
        disp *= 0.54;
      }
      return pts;
    }

    function spawnBolt() {
      var rnd = rand;
      var x0 = w * (0.06 + rnd() * 0.88);
      var x1 = clamp(x0 + (rnd() - 0.5) * w * 0.34, w * 0.03, w * 0.97);
      var y1 = h * (0.26 + rnd() * 0.36);
      var main = boltPath(x0, -40, x1, y1, rnd);
      var branches = [];
      var bn = rnd() < 0.78 ? (rnd() < 0.42 ? 2 : 1) : 0;
      for (var i = 0; i < bn; i++) {
        var from = main[Math.floor(main.length * (0.25 + rnd() * 0.5))];
        branches.push(boltPath(
          from[0], from[1],
          from[0] + (rnd() - 0.5) * w * 0.24,
          from[1] + h * (0.10 + rnd() * 0.18),
          rnd
        ));
      }
      var power = 0.45 + rnd() * 0.55;
      bolts.push({ pts: main, branches: branches, t: 0, life: 0.13 + rnd() * 0.14, power: power });
      if (bolts.length > 4) bolts.shift();
      flash = Math.max(flash, power);
      if (onStrike) onStrike({ distance: rnd(), power: power });
      strikeTimer = rnd() < 0.34 ? (0.08 + rnd() * 0.18) : (0.7 + rnd() * 2.0);
    }

    function updateStorm(dt) {
      if (!conf.lightning) return;
      strikeTimer -= dt;
      if (strikeTimer <= 0) spawnBolt();
      for (var i = bolts.length - 1; i >= 0; i--) {
        bolts[i].t += dt;
        if (bolts[i].t >= bolts[i].life) bolts.splice(i, 1);
      }
      flash *= Math.pow(0.0009, dt);
      if (flash < 0.002) flash = 0;
    }

    function traceBolt(paths) {
      for (var p = 0; p < paths.length; p++) {
        var list = paths[p];
        for (var i = 0; i < list.length; i++) {
          if (i === 0) ctx.moveTo(list[i][0], list[i][1]);
          else ctx.lineTo(list[i][0], list[i][1]);
        }
      }
    }

    function drawBolts() {
      if (!bolts.length) return;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (var i = 0; i < bolts.length; i++) {
        var b = bolts[i];
        var a = Math.pow(1 - b.t / b.life, 0.6) * b.power;
        if (a <= 0.012) continue;
        ctx.beginPath();
        traceBolt([b.pts].concat(b.branches));
        ctx.strokeStyle = 'rgba(138,178,222,' + (0.14 * a).toFixed(3) + ')';
        ctx.lineWidth = 8;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(196,222,246,' + (0.5 * a).toFixed(3) + ')';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(242,249,255,' + (0.92 * a).toFixed(3) + ')';
        ctx.lineWidth = 0.9;
        ctx.stroke();
        var end = b.pts[b.pts.length - 1];
        ctx.globalAlpha = 0.45 * a;
        ctx.drawImage(glowCool, end[0] - w * 0.24, end[1] - h * 0.15, w * 0.48, h * 0.30);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    function drawFlash() {
      if (flash <= 0.012) return;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(124,156,204,' + (flash * 0.15).toFixed(3) + ')';
      ctx.fillRect(0, 0, w, h);
      for (var i = 0; i < bolts.length; i++) {
        var b = bolts[i];
        var k = 1 - b.t / b.life;
        ctx.globalAlpha = 0.5 * k * b.power;
        ctx.drawImage(glowCool, b.pts[0][0] - w * 0.5, -h * 0.4, w, h * 0.95);
      }
      ctx.restore();
    }

    /* --------------------------------------------- 灌满后：书帛撕裂 */

    var fragments = null;

    function tearProgress() {
      if (!isFinite(conf.crackAt)) return 0;
      return clamp((t - conf.crackAt) / Math.max(0.001, conf.crackFullAt - conf.crackAt), 0, 1);
    }

    // 两侧共用同一条撕口。每条分支从父裂缝实际经过的点开始。
    function buildFragments() {
      const random = makeRand(seed+909), pieces = [], seams = [];
      const origin = [w*.43,h*.54];
      const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
      function rough(a,b,points) {
        const len = distance(a,b);
        if (len < 3) { points.push(b); return; }
        const d = (random()-.5)*(len>45 ? .22 : .43);
        const mid = [(a[0]+b[0])/2+(a[1]-b[1])*d,(a[1]+b[1])/2+(b[0]-a[0])*d];
        rough(a,mid,points);
        rough(mid,b,points);
      }
      function split(poly, anchor, delay, depth) {
        const xs = poly.map(v=>v[0]), ys = poly.map(v=>v[1]);
        const x = Math.min(...xs), y = Math.min(...ys);
        const width = Math.max(...xs)-x, height = Math.max(...ys)-y;
        const cx=x+width/2, cy=y+height/2;
        if (depth>=6 || (depth>=3 && (width*height<w*h*.047 || random()<.16))) {
          pieces.push({poly,x,y,width,height,cx,cy,delay:delay+.025+random()*.09,
            phase:random()*TAU, spin:random()-.5, speed:.7+random()*.65});
          return;
        }
        const start = poly.indexOf(anchor);
        const ring = poly.slice(start).concat(poly.slice(0,start));
        // 选取穿过内部、朝向对边的弦，避免沿原裂缝折返。
        let best=-Infinity, end=0;
        for(let i=1;i<ring.length-1;i++){
          const b=ring[i], mid=[(anchor[0]+b[0])/2,(anchor[1]+b[1])/2];
          const score=distance(anchor,b)*(.55+random()*.15)-Math.hypot(mid[0]-cx,mid[1]-cy)*1.8;
          if(score>best){best=score;end=i;}
        }
        const path=[anchor];
        rough(anchor,ring[end],path);
        const duration=.04+.19*distance(anchor,ring[end])/Math.hypot(w,h);
        seams.push({path,delay,duration});
        const left=ring.slice(0,end+1).concat(path.slice(1,-1).reverse());
        const right=path.concat(ring.slice(end+1));
        for(const side of [left,right]){
          const u=.28+.46*random();
          const k=Math.floor((path.length-1)*u);
          split(side,path[k],delay+duration*u+.035+random()*.065,depth+1);
        }
      }
      // 从纸心向四边拉开，外框采样点供后续分支落脚。
      const frame=[];
      for(const [a,b] of [[[0,0],[w,0]],[[w,0],[w,h]],[[w,h],[0,h]],[[0,h],[0,0]]]){
        for(let i=0;i<32;i++) frame.push([lerp(a[0],b[0],i/32),lerp(a[1],b[1],i/32)]);
      }
      const tips=[9,43,57,79,111];
      const rays=tips.map((i,k)=>{
        const path=[origin];
        rough(origin,frame[i],path);
        const seam={path,delay:k*.019,duration:.18+random()*.07};
        seams.push(seam);
        return seam;
      });
      for(let i=0;i<tips.length;i++){
        const next=(i+1)%tips.length, ray=rays[i];
        const outer=frame.concat(frame).slice(tips[i]+1,tips[next]+(next?0:128));
        const poly=ray.path.concat(outer,rays[next].path.slice(1).reverse());
        const k=Math.floor(ray.path.length*(.33+random()*.38));
        split(poly,ray.path[k],ray.delay+ray.duration*k/ray.path.length+.025,2);
      }
      return {pieces,seams};
    }

    function trace(points,n=points.length) {
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      for(let i=1;i<n;i++) ctx.lineTo(...points[i]);
    }

    function compositeTorn(p) {
      const {pieces,seams}=fragments;
      const src=tearCanvas;
      ctx.fillStyle='#010609';
      ctx.fillRect(0,0,w,h);
      drawGlow(glowCool,w*.43,h*.54,w*.7,h*.65,.13,0);
      // 未松脱区域保持连续，避免预先露出所有裁片的抗锯齿边缘。
      ctx.save();
      ctx.drawImage(src,0,0,w,h);
      ctx.restore();
      ctx.lineJoin='round';
      for(const seam of seams){
        const u=clamp((p-seam.delay)/seam.duration,0,1);
        if(!u) continue;
        const n=Math.floor(u*(seam.path.length-1))+1;
        trace(seam.path,n);
        ctx.strokeStyle='rgba(2,5,8,.92)';
        ctx.lineWidth=.65+Math.min(3,(p-seam.delay)*14);
        ctx.stroke();
        ctx.save();
        ctx.translate(0,-ctx.lineWidth*.55);
        trace(seam.path,n);
        ctx.strokeStyle='rgba(209,202,166,'+(.52*(1-u*.6)*(1-p))+')';
        ctx.lineWidth=.8;
        ctx.stroke();
        ctx.restore();
      }
      const loose=[];
      for(const f of pieces){
        const age=p-f.delay;
        if(age<=0) continue;
        trace(f.poly);
        ctx.closePath();
        ctx.fillStyle='#010509';
        ctx.fill();
        loose.push(f);
      }
      for(const f of loose){
        const u=clamp((p-f.delay)/(1-f.delay),0,1);
        const lift=u*u*(3-2*u), phase=f.phase+animT*.68;
        const drift=lift*f.speed;
        const dx=(f.cx-w*.43)*drift*.43+Math.sin(phase*.41)*drift*w*.1;
        const dy=(f.cy-h*.54)*drift*.34+drift*h*(.15+f.spin*.43);
        const tilt=lift*(.75+f.spin*.62+Math.sin(phase)*.24);
        ctx.save();
        ctx.translate(f.cx+dx,f.cy+dy);
        ctx.rotate(f.spin*lift*3+.12*lift*Math.sin(phase));
        ctx.transform(1-.17*lift,.17*lift*Math.sin(phase),.24*Math.sin(tilt),Math.cos(tilt),0,0);
        ctx.translate(-f.cx,-f.cy);
        trace(f.poly);
        ctx.closePath();
        ctx.save();
        ctx.clip();
        // 沿纤维方向弯折，逐带采样正面，卷起处出现窄高光和背光阴影。
        const bands=1+Math.ceil(lift*12);
        const bend=Math.min(f.width,f.height)*.085*lift;
        for(let k=0;k<bands;k++){
          const v=k/bands, bh=f.height/bands, y=f.y+v*f.height;
          const offset=bend*Math.sin(v*5+phase);
          ctx.drawImage(src,(f.x-offset)*tearScale,y*tearScale,f.width*tearScale,(bh+1)*tearScale,
            f.x,y,f.width,bh+1);
        }
        const fold=ctx.createLinearGradient(f.x,f.y,f.x+f.width*.25,f.y+f.height);
        const ridge=.5+.32*Math.sin(phase);
        fold.addColorStop(0,'#030910');
        fold.addColorStop(ridge-.14,'#111d24');
        fold.addColorStop(ridge,'#849491');
        fold.addColorStop(ridge+.13,'#162a30');
        fold.addColorStop(1,'#020609');
        ctx.globalAlpha=.28*lift;
        ctx.fillStyle=fold;
        ctx.fillRect(f.x,f.y,f.width,f.height);
        ctx.restore();
        ctx.strokeStyle='rgba(218,207,167,'+(.13+.19*Math.sin(tilt))+')';
        ctx.lineWidth=.9;
        ctx.stroke();
        ctx.beginPath();
        for(let j=3;j<f.poly.length;j+=5){
          const [x,y]=f.poly[j];
          ctx.moveTo(x,y);
          ctx.lineTo(x+Math.sin(j*35)*2,y+Math.cos(j*13)*4);
        }
        ctx.lineWidth=.48;
        ctx.stroke();
        ctx.restore();
      }
    }

    function waterPath() {
      var n = profile.length;
      ctx.beginPath();
      ctx.moveTo(-3, profile[0]);
      for (var i = 1; i < n; i++) {
        var x0 = (i - 1) * profileStep, x1 = i * profileStep;
        ctx.quadraticCurveTo((x0 + x1) / 2, profile[i - 1], x1, profile[i]);
      }
    }

    // 从上方实景取样。视线越贴近水面，反射越强，远处的波纹越密。
    function reflectScene() {
      if(level<=.002 || waterY<2) return;
      const edge=clamp(waterY/60,0,1);
      const depth=Math.min(h-waterY,h*.38);
      const sc=mirror.getContext('2d');
      const bottom=Math.min(h,waterY+36);
      sc.drawImage(ctx.canvas,0,0,ctx.canvas.width,ctx.canvas.height*bottom/h,0,0,w,bottom);
      ctx.save();
      clipWaterRegion(true);
      const quality=clamp(20/avgDt,.54,1);
      const width=Math.max(16,Math.ceil(w/(40*quality)));
      for(let x=0;x<w;x+=width){
        const surface=surfaceAt(x+width*.5);
        const slope=(surfaceAt(x+width)-surfaceAt(x))/width;
        for(let d=-7;d<depth;){
          const u=Math.max(0,d/depth), dh=(1.8+u*7)/quality;
          const v=Math.sqrt(u)*32;
          const a=Math.sin(x*.023+v*2.1+animT*3.7)+Math.sin(x*.009-v*4.5+animT*2.3);
          const b=Math.sin(x*.042+v*3.1-animT*4.1);
          const sy=surface-Math.max(0,d)*(1.25+u*1.2)-(a+b)*(.5+u*14)*conf.wave;
          const shift=(a*3+b*4+slope*38)*(.3+u*1.8);
          ctx.globalAlpha=edge*(.54-.12*b)*(1-u)**2;
          if(sy>0) ctx.drawImage(mirror,x+shift,sy,width,dh*1.6,x,surface+d,width+.3,dh+.4);
          d+=dh;
        }
      }
      ctx.restore();
    }

    function drawWaterBody() {
      if (level <= 0.002) return;
      var depth = h - waterY;
      waterPath();
      ctx.lineTo(w + 3, h + 4);
      ctx.lineTo(-3, h + 4);
      ctx.closePath();
      ctx.fillStyle = waterGradient();
      ctx.fill();
      if (depth > 10) {
        ctx.save();
        ctx.clip();
        var blobs = conf.crackAt < 1e9 && t > conf.crackAt ? 2 : 3;
        for (var b = 0; b < blobs; b++) {
          var phase = animT * (0.10 + b * 0.035) + b * 2.1;
          var by = waterY + depth * (0.16 + 0.26 * b) + Math.sin(phase) * depth * 0.05;
          var bx = w * 0.5 + Math.sin(phase * 0.8) * w * 0.3;
          var al = (0.10 - b * 0.018) * (0.5 + level * 0.5);
          drawGlow(glowCool, bx, by, w * 0.46, depth * 0.52, al, 0);
        }
        // 悬浮细屑
        ctx.beginPath();
        for (var pi = 0; pi < silt.length; pi++) {
          var sp = silt[pi];
          var px = ((sp.x + animT * 0.02 * sp.sp) % 1) * w;
          var py = waterY + depth * (0.06 + 0.9 * sp.d) + Math.sin(animT * 0.35 * sp.sp + sp.ph) * 6;
          var pr = sp.r * (0.7 + 0.5 * sp.d);
          ctx.moveTo(px + pr, py);
          ctx.arc(px, py, pr, 0, TAU);
        }
        ctx.fillStyle = 'rgba(198,222,216,0.05)';
        ctx.fill();
        ctx.restore();
      }
    }

    function drawRipples() {
      if(level<=.002 || waterY<3) return;
      ctx.save();
      clipWaterRegion(true);
      for(const rp of ripples){
        const u=rp.t/rp.life, z=rp.z||0;
        const r=Math.sqrt(u)*rp.maxR*(.26+.67*z);
        const y=surfaceAt(rp.x)+z*Math.min(110,(h-waterY)*.88);
        if(r<1) continue;
        ctx.globalAlpha=(1-u)**2*.42;
        for(let k=0;k<2;k++){
          ctx.beginPath();
          ctx.ellipse(rp.x,y+k,r,r*(.055+.13*z),0,.12,Math.PI-.12);
          ctx.strokeStyle=k?'#b7dddf':'#031621';
          ctx.lineWidth=.75;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    function drawCrest() {
      if(waterY<2) return;
      ctx.save();
      ctx.globalAlpha=clamp(waterY/40,0,1);
      waterPath();
      ctx.lineWidth=3;
      ctx.strokeStyle='#031a2480';
      ctx.stroke();
      for(let i=1;i<profile.length;i++){
        const x=i*profileStep, slope=(profile[i]-profile[i-1])/profileStep;
        const light=Math.max(0,.22+slope*1.45+.22*Math.sin(x*.07+animT*3));
        ctx.strokeStyle='rgba(195,232,225,'+Math.min(.95,light)+')';
        ctx.lineWidth=.6+Math.min(1.2,light);
        ctx.beginPath();
        ctx.moveTo(x-profileStep,profile[i-1]);
        ctx.lineTo(x,profile[i]);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawCrowns() {
      if(waterY<3) return;
      ctx.save();
      ctx.lineWidth=.7;
      ctx.strokeStyle='#c1e2df';
      for(const c of crowns){
        const u=c.t/c.life, r=c.w*(.4+u), y=surfaceAt(c.x);
        const height=c.h*Math.sin(Math.PI*Math.sqrt(u));
        ctx.globalAlpha=c.a*(1-u);
        ctx.beginPath();
        ctx.moveTo(c.x-r,y-height*.72);
        ctx.bezierCurveTo(c.x-r*.36,y+1,c.x+r*.5,y+1,c.x+r,y-height);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawSplashes() {
      var buckets = [[], [], [], []];
      for (var i = 0; i < splashes.length; i++) {
        var p = splashes[i];
        var k = 1 - p.t / p.life;
        var idx = k > 0.7 ? 0 : (k > 0.45 ? 1 : (k > 0.22 ? 2 : 3));
        buckets[idx].push(p);
      }
      var styles = [
        ['rgba(232,250,248,0.66)', 1.9],
        ['rgba(210,240,240,0.44)', 1.5],
        ['rgba(192,226,228,0.26)', 1.15],
        ['rgba(182,216,218,0.13)', 0.95]
      ];
      for (var b = 0; b < buckets.length; b++) {
        var list = buckets[b];
        if (!list.length) continue;
        ctx.beginPath();
        for (var j = 0; j < list.length; j++) {
          var q = list[j];
          ctx.moveTo(q.x, q.y);
          ctx.lineTo(q.x - (q.x - q.px) * .36, q.y - (q.y - q.py) * .36);
        }
        ctx.strokeStyle = styles[b][0];
        ctx.lineWidth = styles[b][1];
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }

    function drawRain(layerIdx) {
      var wind = windAt(animT, conf);
      var L = RAIN_LAYERS[layerIdx];
      var count = 0;
      ctx.beginPath();
      for (var i = 0; i < drops.length; i++) {
        var d = drops[i];
        if (d.layer !== layerIdx) continue;
        var ux = (wind * L.wind + d.jitter) / d.speed;
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - ux * d.len, d.y - d.len);
        count++;
      }
      if (!count) return;
      ctx.strokeStyle = 'rgba(196,224,228,' + Math.min(0.9, L.alpha * conf.rainAlpha).toFixed(3) + ')';
      ctx.lineWidth = L.width;
      ctx.lineCap = 'butt';
      ctx.stroke();
    }

    function clipWaterRegion(below) {
      ctx.beginPath();
      if (below) {
        ctx.moveTo(-4, h + 4);
        ctx.lineTo(w + 4, h + 4);
        for (var i = profile.length - 1; i >= 0; i--) ctx.lineTo(i * profileStep, profile[i]);
      } else {
        ctx.moveTo(-4, -4);
        ctx.lineTo(w + 4, -4);
        for (var j = profile.length - 1; j >= 0; j--) ctx.lineTo(j * profileStep, profile[j]);
      }
      ctx.closePath();
      ctx.clip();
    }

    function drawFog() {
      var k = conf.fog;
      for (var i = 0; i < 2; i++) {
        var ph = i * 2.4;
        var cx = (w * (0.24 + 0.34 * i) + Math.sin(animT * 0.045 + ph) * w * 0.28 + w) % (w * 1.6) - w * 0.3;
        var cy = h * (0.32 + 0.2 * i) + Math.sin(animT * 0.06 + ph) * h * 0.03;
        drawGlow(glowCool, cx, cy, Math.max(w, h) * 0.34, Math.max(w, h) * 0.14, (0.062 - i * 0.014) * k, 0);
      }
    }

    function drawTextLayer() {
      var ox = layout.originX;
      var oy = layout.originY - scrollY;
      var tl = textLayer.canvas;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(-4, -4);
      ctx.lineTo(w + 4, -4);
      for (var i = profile.length - 1; i >= 0; i--) ctx.lineTo(i * profileStep, profile[i]);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(tl, 0, 0, tl.width, tl.height, ox, oy, textLayer.w, textLayer.h);
      ctx.restore();

      if (level <= 0.002) return;

      var sc = scratch.getContext('2d');
      sc.setTransform(1, 0, 0, 1, 0, 0);
      sc.globalCompositeOperation = 'source-over';
      sc.globalAlpha = 1;
      sc.clearRect(0, 0, scratch.width, scratch.height);
      sc.save();
      sc.scale(dpr, dpr);
      sc.beginPath();
      sc.moveTo(-4, h + 4);
      sc.lineTo(w + 4, h + 4);
      for (var j = profile.length - 1; j >= 0; j--) sc.lineTo(j * profileStep, profile[j]);
      sc.closePath();
      sc.clip();
      sc.drawImage(tl, 0, 0, tl.width, tl.height, ox, oy, textLayer.w, textLayer.h);
      var fadeSpan = Math.max(260, h * (conf.lightning ? 1 : .62));
      var sink = 1 - (conf.lightning ? .12 : .46) * level;
      var fade = sc.createLinearGradient(0, waterY, 0, Math.min(h + 40, waterY + fadeSpan));
      fade.addColorStop(0, 'rgba(255,255,255,' + (0.54 * sink).toFixed(3) + ')');
      fade.addColorStop(0.12, 'rgba(255,255,255,' + (0.34 * sink).toFixed(3) + ')');
      fade.addColorStop(0.36, 'rgba(255,255,255,' + (0.15 * sink).toFixed(3) + ')');
      fade.addColorStop(0.68, 'rgba(255,255,255,' + (0.06 * sink).toFixed(3) + ')');
      fade.addColorStop(1, 'rgba(255,255,255,' + (0.015 * sink).toFixed(3) + ')');
      sc.globalCompositeOperation = 'destination-in';
      sc.fillStyle = fade;
      sc.fillRect(0, waterY - 4, w, h - waterY + 8);
      sc.globalCompositeOperation = 'source-atop';
      var tint = sc.createLinearGradient(0, waterY, 0, h);
      tint.addColorStop(0, 'rgba(162,208,206,0.40)');
      tint.addColorStop(0.45, 'rgba(58,116,120,0.62)');
      tint.addColorStop(1, 'rgba(12,40,46,0.80)');
      sc.fillStyle = tint;
      sc.fillRect(0, waterY - 4, w, h - waterY + 8);
      sc.globalCompositeOperation = 'source-over';
      sc.restore();

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(-4, h + 4);
      ctx.lineTo(w + 4, h + 4);
      for (var k = profile.length - 1; k >= 0; k--) ctx.lineTo(k * profileStep, profile[k]);
      ctx.closePath();
      ctx.clip();
      var strips = 14;
      var sw = w / strips;
      var top = Math.max(0, waterY - 3);
      var sh = h - top;
      for (var si = 0; si < strips; si++) {
        var sxp = si * sw;
        var wave = Math.sin(sxp / w * TAU * 1.6 + animT * 1.15) * 2.6 + Math.sin(sxp / w * TAU * 3.7 - animT * 0.85) * 1.6;
        var dx = wave * (0.45 + 0.55 * level);
        ctx.drawImage(scratch, sxp * dpr, top * dpr, sw * dpr, sh * dpr, sxp + dx, top, sw + 1, sh);
      }
      ctx.restore();
    }

    function drawDeepEffects() {
      if (level < 0.32) return;
      var k = clamp((level - 0.32) / 0.68, 0, 1);
      ctx.save();
      for (var i = 0; i < 3; i++) {
        var ph = animT * 0.06 + i * 1.7;
        var x = w * (0.18 + 0.30 * i) + Math.sin(ph) * w * 0.05;
        var rx = w * (0.12 + 0.04 * i);
        var ry = h * 0.5;
        drawGlow(glowCool, x, h * 0.5, rx, ry, 0.05 * k, 0.085 + i * 0.012);
      }
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = 0.30 * k;
      ctx.fillStyle = 'rgba(7,23,28,1)';
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    function drawPost() {
      if (postLayer) ctx.drawImage(postLayer, 0, 0, postLayer.width, postLayer.height, 0, 0, w, h);
    }

    // Reuse the actual rain trajectories inside each pool of lantern light.
    function litRain(dim) {
      var wind = windAt(animT, conf);
      ctx.save();
      ctx.lineWidth = 1.15;
      for (var L of lanterns) {
        var r = L.size * 5, cy = L.y + L.size;
        var light = ctx.createRadialGradient(L.x, cy, 0, L.x, cy, r);
        light.addColorStop(0, 'rgba(255,225,157,0.84)');
        light.addColorStop(1, 'rgba(255,170,80,0)');
        ctx.strokeStyle = light;
        ctx.globalAlpha = dim * L.bright;
        ctx.beginPath();
        for (var d of drops) {
          if (!d.layer || Math.abs(d.x-L.x)>r+d.len || Math.abs(d.y-cy)>r+d.len) continue;
          var dx = (wind * RAIN_LAYERS[d.layer].wind + d.jitter) * d.len / d.speed;
          ctx.moveTo(d.x,d.y);
          ctx.lineTo(d.x-dx,d.y-d.len);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    function brokenLight(L, y, dim) {
      var strength = dim * L.bright * clamp((y-L.y)/(4*L.size),0,1);
      if (strength < 0.01) return;
      var reach = Math.min(h*0.44, L.size*14);
      drawGlow(glowWarm,L.x,y+reach*0.24,L.size*2.6,reach*0.68,0.22*strength,0);
      ctx.save();
      ctx.fillStyle = '#ffcc80';
      for (var j=0; j<86; j++) {
        var u = j/86, phase = animT*2.3 + j*0.48;
        var z = 3 + reach*u + Math.sin(phase)*1.8;
        if (y+z>h+3) break;
        var wave = Math.sin(phase)+0.55*Math.sin(j*1.72-animT*3);
        var x = L.x + L.size*(0.18+u)*(wave+Math.sin(j*73.6+L.phase));
        var span = L.size*(0.22+0.16*Math.cos(j*17+animT))*(1+u);
        ctx.globalAlpha = strength*(1-u)*(0.31+0.23*Math.sin(j*4.2+phase));
        ctx.beginPath();
        ctx.ellipse(x,surfaceAt(x)+z,span,0.65+u,wave*0.06,0,Math.PI*2);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawScene() {
      var dim = 1 - 0.72 * clamp((level - 0.25) / 0.75, 0, 1);
      ctx.drawImage(backdrop, 0, 0, backdrop.width, backdrop.height, 0, 0, w, h);
      drawFog();
      if (conf.lightning) drawBolts();
      drawLanterns(ctx, lanterns, animT, dim, glowWarm, 1 + (conf.wind - 1) * 0.45);
      ctx.save();
      clipWaterRegion(false);
      drawRain(0);
      ctx.restore();
      drawTextLayer();
      reflectScene();
      drawWaterBody();
      drawRipples();
      if (level > 0.002) drawCrest();
      ctx.save();
      clipWaterRegion(false);
      drawRain(1);
      drawRain(2);
      litRain(dim);
      ctx.restore();
      drawCrowns();
      drawSplashes();
      if (level > 0.01) {
        for (var i = 0; i < lanterns.length; i++) {
          var L = lanterns[i];
          var y = surfaceAt(L.x);
          if (y < -20 || y > h + 20) continue;
          brokenLight(L, y, dim);
        }
      }
      drawDeepEffects();
    }

    function draw() {
      updateSurface();
      var p = tearProgress();
      ctx = (p > 0 && tearCtx) ? tearCtx : mainCtx;
      var sceneScale = ctx === tearCtx ? tearScale : dpr;
      ctx.setTransform(sceneScale, 0, 0, sceneScale, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      drawScene();
      if (p > 0 && tearCtx) {
        ctx = mainCtx;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        compositeTorn(p);
      }
      ctx = mainCtx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFlash();
      drawPost();
    }

    return {
      resize: resize,
      advance: advance,
      draw: draw,
      simulate: function (seconds, dtStep) {
        dtStep = dtStep || 1 / 60;
        var steps = Math.max(0, Math.round(seconds / dtStep));
        for (var i = 0; i < steps; i++) { animT += dtStep; stepSim(dtStep); }
      },
      setElapsed: function (sec) { t = sec; level = levelFor(sec); updateSurface(); },
      setScroll: function (y) { scrollY = y || 0; },
      setAnimTime: function (sec) { animT = sec; },
      strike: function () { if (conf.lightning) spawnBolt(); },
      level: function () { return level; },
      info: function () {
        return layout ? {
          mode: layout.mode, fs: layout.fs, contentW: Math.round(layout.contentW),
          contentH: Math.round(layout.contentH), docHeight: layout.docHeight,
          columns: layout.columns.length, originX: layout.originX, originY: layout.originY
        } : null;
      },
      state: function () {
        return {
          t: t, level: level, waterY: waterY, drops: drops.length, splashes: splashes.length,
          ripples: ripples.length, density: density, mode: conf === MODES.storm ? 'storm' : 'calm',
          flash: flash, bolts: bolts.length, tear: tearProgress()
        };
      }
    };

  }

  global.RainScene = {
    create: create,
    POOL_AT: POOL_AT,
    FULL_AT: FULL_AT,
    levelFor: function (sec, mode) {
      const m = MODES[mode] || MODES.calm;
      return Math.pow(clamp((sec-m.poolAt)/(m.fullAt-m.poolAt),0,1),m.exponent);
    },
    timeForLevel: function (lv, mode) {
      const m = MODES[mode] || MODES.calm;
      return lerp(m.poolAt,m.fullAt,Math.pow(clamp(lv,0,1),1/m.exponent));
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
