import { sanitizeSheetCell } from './securityUtils.mjs';

export const EXPENSE_CATEGORIES = {
  food: { label: '餐飲', emoji: '🍜' },
  transport: { label: '交通', emoji: '🚄' },
  stay: { label: '住宿', emoji: '🏨' },
  ticket: { label: '門票體驗', emoji: '🎟️' },
  shopping: { label: '購物', emoji: '🛍️' },
  other: { label: '其他', emoji: '🧾' },
};

export const SUPPORTED_CURRENCIES = [
  { code: 'TWD', label: '新台幣 (TWD)', symbol: 'NT$' },
  { code: 'JPY', label: '日圓 (JPY)', symbol: '¥' },
  { code: 'KRW', label: '韓元 (KRW)', symbol: '₩' },
  { code: 'USD', label: '美元 (USD)', symbol: '$' },
  { code: 'EUR', label: '歐元 (EUR)', symbol: '€' },
  { code: 'THB', label: '泰銖 (THB)', symbol: '฿' },
  { code: 'HKD', label: '港幣 (HKD)', symbol: 'HK$' },
  { code: 'SGD', label: '新幣 (SGD)', symbol: 'S$' },
  { code: 'GBP', label: '英鎊 (GBP)', symbol: '£' },
  { code: 'AUD', label: '澳幣 (AUD)', symbol: 'A$' },
  { code: 'CAD', label: '加幣 (CAD)', symbol: 'C$' },
  { code: 'CNY', label: '人民幣 (CNY)', symbol: 'CN¥' },
  { code: 'VND', label: '越南盾 (VND)', symbol: '₫' },
];

export function parseParticipantsList(raw) {
  const parts = String(raw || '')
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const unique = [];
  for (const name of parts) {
    if (!unique.includes(name)) {
      unique.push(name);
    }
    if (unique.length >= 30) break;
  }
  return unique;
}

export function parseCustomShares(raw) {
  const entries = String(raw || '')
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    return { ok: false, error: '請輸入自訂分攤明細，例如：小明:600, 小華:400' };
  }
  const shares = {};
  for (const entry of entries) {
    const m = entry.match(/^(.+?)[:：]\s*([0-9]+(?:\.[0-9]+)?)$/);
    if (!m) {
      return { ok: false, error: `無法解析「${entry}」，請使用「姓名:金額」格式。` };
    }
    const name = m[1].trim();
    const val = Number(m[2]);
    if (!name || !Number.isFinite(val) || val <= 0) {
      return { ok: false, error: `「${entry}」的金額必須大於 0。` };
    }
    shares[name] = (shares[name] || 0) + val;
  }
  return { ok: true, shares };
}

export async function fetchLiveRateToTwd(currencyCode) {
  const code = String(currencyCode || 'TWD').trim().toUpperCase();
  if (code === 'TWD') {
    return { rate: 1, source: 'base' };
  }
  try {
    const resp = await fetch(
      `https://open.er-api.com/v6/latest/${encodeURIComponent(code)}`,
    );
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const rate = Number(data?.rates?.TWD);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error('缺少 TWD 匯率資料');
    }
    return {
      rate: Number(rate.toFixed(6)),
      source: 'open.er-api.com',
      updatedAt: String(data?.time_last_update_utc || ''),
    };
  } catch {
    throw new Error(`暫時無法自動取得 ${code} 匯率，請直接手動輸入折合台幣的匯率。`);
  }
}

export function calculateExpenseSummary(expenses) {
  const list = Array.isArray(expenses) ? expenses : [];
  let totalBaseCents = 0;
  const byCurrency = {};
  const paidMap = new Map();
  const shareMap = new Map();

  const addCents = (map, person, cents) => {
    map.set(person, (map.get(person) || 0) + cents);
  };

  for (const exp of list) {
    if (!exp) continue;
    const amount = Number(exp.amount);
    const rateToBase = Number(exp.rateToBase || (exp.currency === 'TWD' ? 1 : 0));
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(rateToBase) || rateToBase <= 0) {
      continue;
    }
    const currency = String(exp.currency || 'TWD').toUpperCase();
    const payer = String(exp.payer || '').trim() || '未指定';
    const amountBaseCents = Math.round(amount * rateToBase * 100);

    totalBaseCents += amountBaseCents;
    byCurrency[currency] = Math.round(((byCurrency[currency] || 0) + amount) * 100) / 100;
    addCents(paidMap, payer, amountBaseCents);

    const customEntries =
      exp.splitMode === 'custom' && exp.customShares && typeof exp.customShares === 'object'
        ? Object.entries(exp.customShares)
            .map(([name, val]) => [String(name).trim(), Number(val)])
            .filter(([name, val]) => name && Number.isFinite(val) && val > 0)
        : [];

    if (customEntries.length > 0) {
      const weightSum = customEntries.reduce((acc, [, v]) => acc + v, 0);
      const allocs = customEntries.map(([name, v], idx) => {
        const exact = (amountBaseCents * v) / weightSum;
        const floored = Math.floor(exact);
        return { name, weight: v, cents: floored, frac: exact - floored, idx };
      });
      let rem = amountBaseCents - allocs.reduce((acc, a) => acc + a.cents, 0);
      // Assign rounding remainder cents to largest share(s) (tie-break by fractional part then index)
      const order = [...allocs].sort(
        (a, b) => b.weight - a.weight || b.frac - a.frac || a.idx - b.idx,
      );
      for (let i = 0; i < rem; i += 1) {
        order[i % order.length].cents += 1;
      }
      for (const a of allocs) {
        addCents(shareMap, a.name, a.cents);
      }
    } else {
      const rawParticipants = Array.isArray(exp.participants)
        ? exp.participants.map((p) => String(p).trim()).filter(Boolean)
        : [];
      const participants = [];
      for (const p of rawParticipants) {
        if (!participants.includes(p)) participants.push(p);
      }
      if (participants.length === 0) participants.push(payer);

      const base = Math.floor(amountBaseCents / participants.length);
      const rem = amountBaseCents - base * participants.length;
      participants.forEach((p, idx) => {
        addCents(shareMap, p, base + (idx < rem ? 1 : 0));
      });
    }
  }

  const allPeople = new Set([...paidMap.keys(), ...shareMap.keys()]);
  const balanceEntries = [...allPeople].map((person) => {
    const paidCents = paidMap.get(person) || 0;
    const shareCents = shareMap.get(person) || 0;
    const netCents = paidCents - shareCents;
    return {
      person,
      paidCents,
      shareCents,
      netCents,
    };
  });

  balanceEntries.sort((a, b) => b.netCents - a.netCents || a.person.localeCompare(b.person, 'zh-Hant'));

  const balances = balanceEntries.map((b) => ({
    person: b.person,
    paid: b.paidCents / 100,
    share: b.shareCents / 100,
    net: b.netCents / 100,
  }));

  // Greedy minimal-transfer settlement matching largest debtor with largest creditor
  const creditors = balanceEntries
    .filter((b) => b.netCents > 0)
    .map((b) => ({ person: b.person, amount: b.netCents }))
    .sort((a, b) => b.amount - a.amount);
  const debtors = balanceEntries
    .filter((b) => b.netCents < 0)
    .map((b) => ({ person: b.person, amount: -b.netCents }))
    .sort((a, b) => b.amount - a.amount);

  const transfers = [];
  let ci = 0;
  let di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const cred = creditors[ci];
    const debt = debtors[di];
    const settleCents = Math.min(cred.amount, debt.amount);
    if (settleCents >= 1) {
      transfers.push({
        from: debt.person,
        to: cred.person,
        amount: Math.round(settleCents) / 100,
      });
    }
    cred.amount -= settleCents;
    debt.amount -= settleCents;
    if (cred.amount < 1) ci += 1;
    if (debt.amount < 1) di += 1;
  }

  return {
    totalBase: Math.round(totalBaseCents) / 100,
    byCurrency,
    balances,
    transfers,
  };
}

function escapeCsvCell(value, neutralizeFormula = true) {
  const str = neutralizeFormula ? sanitizeSheetCell(value, 2000) : String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildExpensesCsv(tripTitle, expenses, summary) {
  const list = Array.isArray(expenses) ? expenses : [];
  const computed = summary || calculateExpenseSummary(list);
  const lines = [];

  lines.push(
    ['日期', '項目', '分類', '付款人', '原幣別', '原幣金額', '匯率(轉TWD)', '折合台幣(TWD)', '分攤方式', '分攤對象', '備註']
      .map((h) => escapeCsvCell(h, false))
      .join(','),
  );

  for (const exp of list) {
    if (!exp) continue;
    const catLabel = EXPENSE_CATEGORIES[exp.category]?.label || exp.category || '其他';
    const amount = Number(exp.amount) || 0;
    const rate = Number(exp.rateToBase || (exp.currency === 'TWD' ? 1 : 0)) || 0;
    const twd = Math.round(amount * rate * 100) / 100;
    const isCustom = exp.splitMode === 'custom' && exp.customShares && typeof exp.customShares === 'object';
    const splitLabel = isCustom ? '自訂金額' : '均分';
    const splitDetail = isCustom
      ? Object.entries(exp.customShares).map(([k, v]) => `${k}:${v}`).join(' / ')
      : (Array.isArray(exp.participants) ? exp.participants.join('、') : exp.payer || '');

    lines.push([
      escapeCsvCell(exp.date || ''),
      escapeCsvCell(exp.title || ''),
      escapeCsvCell(catLabel),
      escapeCsvCell(exp.payer || ''),
      escapeCsvCell(String(exp.currency || 'TWD').toUpperCase()),
      escapeCsvCell(amount.toFixed(2), false),
      escapeCsvCell(String(rate), false),
      escapeCsvCell(twd.toFixed(2), false),
      escapeCsvCell(splitLabel),
      escapeCsvCell(splitDetail),
      escapeCsvCell(exp.notes || ''),
    ].join(','));
  }

  lines.push('');
  lines.push(
    ['結清建議', '付款人', '收款人', '建議轉帳金額(TWD)']
      .map((h) => escapeCsvCell(h, false))
      .join(','),
  );
  if (computed.transfers.length === 0) {
    lines.push([escapeCsvCell(tripTitle || '行程'), escapeCsvCell('已結清'), '', '0.00'].join(','));
  } else {
    for (const tr of computed.transfers) {
      lines.push([
        escapeCsvCell(tripTitle || '行程'),
        escapeCsvCell(tr.from),
        escapeCsvCell(tr.to),
        escapeCsvCell(tr.amount.toFixed(2), false),
      ].join(','));
    }
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
