/**
 * Pure browser-side Canvas generator for TripCircle souvenir Polaroid posters (.png).
 * Zero cloud storage required.
 */

function wrapTextLines(ctx, text, maxWidth, maxLines = 3) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const lines = [];
  let line = '';
  for (const ch of raw) {
    const candidate = line + ch;
    if (ctx.measureText(candidate).width > maxWidth && line) {
      lines.push(line);
      line = ch;
      if (lines.length >= maxLines - 1) break;
    } else {
      line = candidate;
    }
  }
  const used = lines.join('').length;
  const remainder = raw.slice(used).trim();
  if (remainder) {
    let last = remainder;
    while (ctx.measureText(last).width > maxWidth && last.length > 1) {
      last = `${last.slice(0, -2)}…`;
    }
    lines.push(last);
  } else if (line) {
    lines.push(line);
  }
  return lines.slice(0, maxLines);
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function downloadTripMemoryPoster(trip, circleName = '旅伴圈') {
  if (typeof document === 'undefined') {
    throw new Error('紀念卡僅支援在瀏覽器中產生下載。');
  }

  const days = (Array.isArray(trip?.days) ? trip.days : []).slice(0, 12);
  const totalDays = Math.max(1, Number(trip?.daysCount) || 1, (trip?.days || []).length);
  const totalStops = (trip?.days || []).reduce((acc, d) => acc + (Array.isArray(d?.stops) ? d.stops.length : 0), 0);
  const summaryNote = String(trip?.memories?.summaryNote || '').trim();
  const highlights = trip?.memories?.dayHighlights || {};

  const width = 1080;
  const pad = 64;
  const cardW = width - pad * 2;
  const headerH = 290;
  const statsH = 120;
  const summaryH = summaryNote ? 150 : 0;
  const dayCardH = 164;
  const dayGap = 20;
  const footerH = 120;
  const height = headerH + statsH + summaryH + 40 + days.length * (dayCardH + dayGap) + footerH;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.max(960, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('您的瀏覽器不支援產生圖片（Canvas）。');

  const fontFamily = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';

  // Background
  ctx.fillStyle = '#FAF7F2';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Header gradient banner
  const grad = ctx.createLinearGradient(0, 0, width, headerH);
  grad.addColorStop(0, '#0E5A5A');
  grad.addColorStop(1, '#147A7A');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, headerH);

  // Subtle decorative circle
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.beginPath();
  ctx.arc(width - 90, 70, 150, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = `600 26px ${fontFamily}`;
  ctx.fillText(`🧭 ${circleName} · 旅途回憶紀念卡`, pad, 76);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 54px ${fontFamily}`;
  const titleLines = wrapTextLines(ctx, trip?.title || '精彩出遊計畫', cardW, 2);
  let ty = 148;
  for (const tl of titleLines) {
    ctx.fillText(tl, pad, ty);
    ty += 66;
  }

  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = `500 28px ${fontFamily}`;
  const metaLine = `${trip?.destination || '共同出遊'}${trip?.startDate ? `  ·  ${trip.startDate} 出發` : ''}`;
  ctx.fillText(metaLine, pad, headerH - 36);

  let y = headerH + 30;

  // Stats strip
  ctx.fillStyle = '#FFFFFF';
  drawRoundedRect(ctx, pad, y, cardW, 88, 18);
  ctx.fill();
  ctx.strokeStyle = '#E5DFD3';
  ctx.lineWidth = 2;
  ctx.stroke();

  const stats = [
    { label: '總天數', value: `${totalDays} 天` },
    { label: '精彩站點', value: `${totalStops} 站` },
    { label: '精選紀錄', value: `${Object.keys(highlights).length} 篇` },
  ];
  stats.forEach((st, i) => {
    const cx = pad + (cardW / 3) * i + cardW / 6;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#0E5A5A';
    ctx.font = `700 32px ${fontFamily}`;
    ctx.fillText(st.value, cx, y + 44);
    ctx.fillStyle = '#6B726E';
    ctx.font = `500 20px ${fontFamily}`;
    ctx.fillText(st.label, cx, y + 72);
  });
  ctx.textAlign = 'left';
  y += 116;

  // Overall reflection quote
  if (summaryNote) {
    ctx.fillStyle = '#E7F3F2';
    drawRoundedRect(ctx, pad, y, cardW, 122, 18);
    ctx.fill();
    ctx.fillStyle = '#0E5A5A';
    ctx.font = `700 22px ${fontFamily}`;
    ctx.fillText('“ 旅程總結心得', pad + 26, y + 40);
    ctx.fillStyle = '#1E2A28';
    ctx.font = `500 24px ${fontFamily}`;
    const qLines = wrapTextLines(ctx, summaryNote, cardW - 52, 2);
    qLines.forEach((ql, idx) => {
      ctx.fillText(ql, pad + 26, y + 74 + idx * 32);
    });
    y += 148;
  }

  // Day highlight cards
  days.forEach((d, idx) => {
    const hl = highlights[String(d.dayNumber)] || highlights[String(idx)] || {};
    ctx.fillStyle = '#FFFFFF';
    drawRoundedRect(ctx, pad, y, cardW, dayCardH, 16);
    ctx.fill();
    ctx.strokeStyle = '#E5DFD3';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Accent bar
    ctx.fillStyle = idx % 2 === 0 ? '#0E5A5A' : '#D96B4F';
    drawRoundedRect(ctx, pad, y, 10, dayCardH, 6);
    ctx.fill();

    ctx.fillStyle = '#0E5A5A';
    ctx.font = `700 26px ${fontFamily}`;
    ctx.fillText(wrapTextLines(ctx, d.title || `Day ${d.dayNumber}`, cardW - 60, 1)[0] || `Day ${d.dayNumber}`, pad + 28, y + 44);

    const routeText = (d.stops || []).map((s) => s.title).filter(Boolean).join(' → ') || '自由漫步';
    ctx.fillStyle = '#5C635F';
    ctx.font = `400 22px ${fontFamily}`;
    ctx.fillText(wrapTextLines(ctx, routeText, cardW - 60, 1)[0] || '', pad + 28, y + 82);

    const mvpLine = hl.mvp ? `🏆 MVP：${hl.mvp}` : '';
    const quoteLine = hl.quote ? `💬 ${hl.quote}` : '';
    ctx.fillStyle = '#B54708';
    ctx.font = `600 22px ${fontFamily}`;
    if (mvpLine) {
      ctx.fillText(wrapTextLines(ctx, mvpLine, cardW - 60, 1)[0] || '', pad + 28, y + 118);
    }
    ctx.fillStyle = '#2F3D3B';
    ctx.font = `500 21px ${fontFamily}`;
    if (quoteLine) {
      ctx.fillText(wrapTextLines(ctx, quoteLine, cardW - 60, 1)[0] || '', pad + 28, y + (mvpLine ? 148 : 122));
    }

    y += dayCardH + dayGap;
  });

  // Footer stamp
  ctx.textAlign = 'center';
  ctx.fillStyle = '#7D8580';
  ctx.font = `500 22px ${fontFamily}`;
  ctx.fillText('旅伴圈 TripCircle · 與家人朋友一起蒐集、投票、出發', width / 2, canvas.height - 48);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('紀念卡輸出失敗，請再試一次。');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = String(trip?.title || 'trip').replace(/[\\/:*?"<>|]+/g, '_');
  a.href = url;
  a.download = `${safeName}_旅途紀念卡.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}
