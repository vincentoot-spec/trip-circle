import { parseAgencyItineraryText } from './itineraryImporter.mjs';
import { sanitizeHttpUrl } from './securityUtils.mjs';
import { classifyCategory, detectDestination } from './smartClassifier.mjs';
import { isGeocodableStop } from './tripTools.mjs';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 600;
const MAX_ENTRY_UNCOMP_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_UNCOMP_BYTES = 12 * 1024 * 1024;
const MAX_PDF_PAGES = 60;

const PDFJS_VERSION = '4.10.38';
const PDFJS_BASES = [
  `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`,
  `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}`,
];
const MAX_OCR_PDF_PAGES = 15;
const MIN_NATIVE_PAGE_CHARS = 25;
const TESSERACT_VERSION = '5.1.1';
const TESSERACT_CORE_VERSION = '5.1.1';
const TESSERACT_CDNS = [
  {
    esmUrl: `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.esm.min.js`,
    workerPath: `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/worker.min.js`,
    corePath: `https://cdn.jsdelivr.net/npm/tesseract.js-core@${TESSERACT_CORE_VERSION}`,
  },
  {
    esmUrl: `https://unpkg.com/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.esm.min.js`,
    workerPath: `https://unpkg.com/tesseract.js@${TESSERACT_VERSION}/dist/worker.min.js`,
    corePath: `https://unpkg.com/tesseract.js-core@${TESSERACT_CORE_VERSION}`,
    langPath: 'https://tessdata.projectnaptha.com/4.0.0',
  },
];

const XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeXmlEntities(input) {
  return String(input || '')
    .replace(/&([a-zA-Z]+);/g, (full, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(XML_ENTITIES, key) ? XML_ENTITIES[key] : full;
    })
    .replace(/&#(\d+);/g, (full, num) => {
      const code = Number(num);
      return Number.isInteger(code) && code >= 0x09 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex) => {
      const code = parseInt(hex, 16);
      return Number.isInteger(code) && code >= 0x09 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    });
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return new Uint8Array();
}

function isOle2Header(bytes) {
  return bytes.length >= 4
    && bytes[0] === 0xd0
    && bytes[1] === 0xcf
    && bytes[2] === 0x11
    && bytes[3] === 0xe0;
}

function isZipHeader(bytes) {
  return bytes.length >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && (bytes[2] === 0x03 || bytes[2] === 0x05)
    && (bytes[3] === 0x04 || bytes[3] === 0x06);
}

function isPdfHeader(bytes) {
  return bytes.length >= 5
    && bytes[0] === 0x25 // %
    && bytes[1] === 0x50 // P
    && bytes[2] === 0x44 // D
    && bytes[3] === 0x46 // F
    && bytes[4] === 0x2d; // -
}

function isPngHeader(bytes) {
  return bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47;
}

function isJpegHeader(bytes) {
  return bytes.length >= 3
    && bytes[0] === 0xff
    && bytes[1] === 0xd8
    && bytes[2] === 0xff;
}

function isWebpHeader(bytes) {
  return bytes.length >= 12
    && bytes[0] === 0x52 // R
    && bytes[1] === 0x49 // I
    && bytes[2] === 0x46 // F
    && bytes[3] === 0x46 // F
    && bytes[8] === 0x57 // W
    && bytes[9] === 0x45 // E
    && bytes[10] === 0x42 // B
    && bytes[11] === 0x50; // P
}

function detectImageMime(bytes, ext) {
  if (isPngHeader(bytes) || ext === 'png') return 'image/png';
  if (isJpegHeader(bytes) || ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (isWebpHeader(bytes) || ext === 'webp') return 'image/webp';
  return '';
}

function normalizeExtractedText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function inflateRawBytes(compressed, maxBytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('您的瀏覽器版本較舊，不支援直接解壓縮 Office 檔案，請改用新版 Chrome／Safari／Edge 或改貼文字。');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([compressed]).stream().pipeThrough(ds);
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel errors
        }
        throw new Error('壓縮檔案解壓後超過安全上限（8 MB），請精簡後再試。');
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Pure native ZIP reader using the Central Directory so files written with
 * data descriptors (Excel, Google Sheets, LibreOffice) decode reliably.
 */
export async function readZipEntries(rawBytes, filterFn = () => true) {
  const bytes = toUint8Array(rawBytes);
  if (bytes.length < 22) {
    throw new Error('檔案內容損毀或不是有效的 Office ZIP 格式。');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('找不到 ZIP 目錄結構，檔案可能已損毀或加密。');
  }

  const cdEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdEntries > MAX_ZIP_ENTRIES) {
    throw new Error('檔案內部項目過多，超過安全解析上限。');
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new Error('ZIP 目錄範圍無效，檔案可能不完整。');
  }

  const utf8Decoder = new TextDecoder('utf-8');
  const results = new Map();
  let ptr = cdOffset;
  let totalUncomp = 0;

  for (let i = 0; i < cdEntries; i += 1) {
    if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) {
      break;
    }
    const flags = view.getUint16(ptr + 8, true);
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const nameStart = ptr + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) break;
    const fileName = utf8Decoder.decode(bytes.subarray(nameStart, nameEnd));
    ptr = nameEnd + extraLen + commentLen;

    if (!filterFn(fileName)) continue;

    if (flags & 0x1) {
      throw new Error('此 Office 檔案已加密（需要密碼），請先移除密碼保護後再匯入。');
    }
    if (uncompSize > MAX_ENTRY_UNCOMP_BYTES) {
      throw new Error('檔案單頁內容超過安全上限（8 MB），請精簡後再試。');
    }
    if (totalUncomp + uncompSize > MAX_TOTAL_UNCOMP_BYTES) {
      throw new Error('檔案解壓總量超過安全上限（12 MB），請拆分檔案後再試。');
    }
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error('Office 檔案內部標頭無效。');
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) {
      throw new Error('Office 檔案資料不完整。');
    }

    const compressed = bytes.subarray(dataStart, dataEnd);
    let plainBytes;
    if (method === 0) {
      if (compressed.byteLength > MAX_ENTRY_UNCOMP_BYTES) {
        throw new Error('檔案內容超過安全上限（8 MB）。');
      }
      plainBytes = compressed;
    } else if (method === 8) {
      plainBytes = await inflateRawBytes(compressed, MAX_ENTRY_UNCOMP_BYTES);
    } else {
      throw new Error(`不支援的 Office 壓縮方式（method=${method}）。`);
    }

    totalUncomp += plainBytes.byteLength;
    if (totalUncomp > MAX_TOTAL_UNCOMP_BYTES) {
      throw new Error('檔案解壓總量超過安全上限（12 MB），請拆分檔案後再試。');
    }
    results.set(fileName, utf8Decoder.decode(plainBytes));
  }

  return results;
}

export async function extractDocxText(rawBytes) {
  const entries = await readZipEntries(rawBytes, (name) => name === 'word/document.xml');
  const xml = entries.get('word/document.xml');
  if (!xml) {
    throw new Error('找不到 Word 文件主內容（word/document.xml），請確認檔案未損毀。');
  }
  const withBreaks = xml
    .replace(/<w:br\b[^>]*\/>/gi, '\n')
    .replace(/<w:tab\b[^>]*\/>/gi, '  ')
    .replace(/<\/w:tc>/gi, '  ')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return normalizeExtractedText(decodeXmlEntities(withBreaks));
}

export async function extractPptxText(rawBytes) {
  const entries = await readZipEntries(
    rawBytes,
    (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name),
  );
  if (entries.size === 0) {
    throw new Error('找不到 PowerPoint 投影片內容，請確認為有效的 .pptx 檔案。');
  }
  const sortedNames = [...entries.keys()].sort((a, b) => {
    const na = Number((a.match(/slide(\d+)\.xml$/i) || [])[1] || 0);
    const nb = Number((b.match(/slide(\d+)\.xml$/i) || [])[1] || 0);
    return na - nb;
  });

  const slideTexts = sortedNames.map((name) => {
    const xml = entries.get(name) || '';
    const withBreaks = xml
      .replace(/<a:br\b[^>]*\/>/gi, '\n')
      .replace(/<a:tab\b[^>]*\/>/gi, '  ')
      .replace(/<\/a:tc>/gi, '  ')
      .replace(/<\/a:tr>/gi, '\n')
      .replace(/<\/a:p>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return normalizeExtractedText(decodeXmlEntities(withBreaks));
  }).filter(Boolean);

  return slideTexts.join('\n\n');
}

function colLettersToIndex(letters) {
  let idx = 0;
  const upper = String(letters || '').toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let siMatch;
  while ((siMatch = siRe.exec(xml)) !== null) {
    const body = siMatch[1];
    // Skip phonetic ruby runs (<rPh>...</rPh>) so Japanese/Chinese readings don't pollute text
    const cleanBody = body.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, '');
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
    let tMatch;
    let joined = '';
    while ((tMatch = tRe.exec(cleanBody)) !== null) {
      joined += decodeXmlEntities(tMatch[1]);
    }
    out.push(joined.trim());
  }
  return out;
}

export async function extractXlsxRows(rawBytes) {
  const entries = await readZipEntries(
    rawBytes,
    (name) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  );
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml') || '');
  const sheetNames = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number((a.match(/sheet(\d+)\.xml$/i) || [])[1] || 0);
      const nb = Number((b.match(/sheet(\d+)\.xml$/i) || [])[1] || 0);
      return na - nb;
    });

  if (sheetNames.length === 0) {
    throw new Error('找不到 Excel 工作表內容，請確認為有效的 .xlsx 檔案。');
  }

  const allRows = [];
  for (const sheetName of sheetNames) {
    const xml = entries.get(sheetName) || '';
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rowMatch;
    while ((rowMatch = rowRe.exec(xml)) !== null) {
      const rowXml = rowMatch[1];
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      const row = [];
      let fallbackCol = 0;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowXml)) !== null) {
        const attrs = cellMatch[1] || '';
        const body = cellMatch[2] || '';
        const refMatch = attrs.match(/\br="([A-Za-z]+)\d+"/);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : fallbackCol;
        fallbackCol = colIdx + 1;

        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const cellType = typeMatch ? typeMatch[1] : '';
        let val = '';

        if (cellType === 'inlineStr') {
          const tMatches = body.match(/<t\b[^>]*>[\s\S]*?<\/t>/gi) || [];
          val = tMatches.map((tag) => decodeXmlEntities(tag.replace(/<[^>]+>/g, ''))).join('');
        } else {
          const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          if (cellType === 's') {
            val = sharedStrings[Number(rawV)] ?? '';
          } else {
            val = rawV;
          }
        }

        while (row.length <= colIdx) row.push('');
        row[colIdx] = String(val || '').replace(/\r?\n/g, ' ').trim();
      }
      if (row.some((cell) => cell.length > 0)) {
        allRows.push(row);
      }
    }
  }

  const flatText = allRows
    .map((row) => row.filter(Boolean).join('  '))
    .filter(Boolean)
    .join('\n');

  return { rows: allRows, flatText };
}

export function decodeTextBytes(rawBytes) {
  const bytes = toUint8Array(rawBytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\ufeff/, '');
  } catch {
    try {
      return new TextDecoder('big5').decode(bytes).replace(/^\ufeff/, '');
    } catch {
      return new TextDecoder('utf-8').decode(bytes).replace(/^\ufeff/, '');
    }
  }
}

export function parseCsvText(rawText, delimiter = ',') {
  const text = String(rawText || '').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

/**
 * Reconstructs readable lines from pdf.js textContent items by grouping
 * items that share the same baseline (adaptive to font height, min 3.5pt),
 * and supports predominantly vertical (ttb) CJK pages ordered right-to-left.
 */
export function reconstructPdfPageLines(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const parsedItems = [];
  let verticalCount = 0;

  for (const item of items) {
    const str = String(item?.str || '').replace(/\s+/g, ' ');
    if (!str.trim()) continue;
    const tr = Array.isArray(item?.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
    const x = Number(tr[4]) || 0;
    const y = Number(tr[5]) || 0;
    const fontHeight = Math.abs(Number(item?.height) || Number(tr[3]) || Number(tr[0]) || 0);
    const tol = Math.max(3.5, Math.min(12, fontHeight * 0.45));
    if (item?.dir === 'ttb') verticalCount += 1;
    parsedItems.push({ str, x, y, tol });
  }

  if (parsedItems.length === 0) return [];
  const isVertical = verticalCount > parsedItems.length / 2;
  const buckets = [];

  for (const part of parsedItems) {
    const coord = isVertical ? part.x : part.y;
    const pos = isVertical ? part.y : part.x;
    let bucket = buckets.find((b) => Math.abs(b.coord - coord) <= Math.max(b.tol, part.tol));
    if (!bucket) {
      bucket = { coord, tol: part.tol, parts: [] };
      buckets.push(bucket);
    } else if (part.tol > bucket.tol) {
      bucket.tol = part.tol;
    }
    bucket.parts.push({ pos, str: part.str });
  }

  // Horizontal: top-to-bottom (descending Y); Vertical CJK: right-to-left (descending X)
  buckets.sort((a, b) => b.coord - a.coord);
  return buckets.map((bucket) => {
    // Horizontal: left-to-right (ascending X); Vertical CJK: top-to-bottom (descending Y)
    bucket.parts.sort((a, b) => (isVertical ? b.pos - a.pos : a.pos - b.pos));
    let line = '';
    for (const part of bucket.parts) {
      if (!line) {
        line = part.str;
      } else if (
        /[\u4e00-\u9fff：，。；、（）「」『』【】]$/.test(line)
        && /^[\u4e00-\u9fff：，。；、（）「」『』【】]/.test(part.str)
      ) {
        line += part.str;
      } else if (/\s$/.test(line) || /^\s/.test(part.str)) {
        line += part.str;
      } else {
        line += ` ${part.str}`;
      }
    }
    return line.replace(/[ \t]{2,}/g, ' ').trim();
  }).filter(Boolean);
}

function createAbortError(message = '已依使用者指示停止辨識') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err, signal) {
  return Boolean(
    signal?.aborted
    || err?.name === 'AbortError'
    || err?.name === 'RenderingCancelledException',
  );
}

function isPdfPasswordError(err) {
  return Boolean(
    err?.name === 'PasswordException'
    || /PasswordException|No password given|Incorrect Password/i.test(String(err?.message || '')),
  );
}

function safeCleanupPdfPage(page) {
  if (typeof page?.cleanup !== 'function') return;
  try {
    page.cleanup();
  } catch {
    // Ignore page cleanup errors
  }
}

async function safeDestroyPdf(loadingTask, pdf) {
  try {
    if (typeof loadingTask?.destroy === 'function') {
      await loadingTask.destroy();
    } else if (typeof pdf?.destroy === 'function') {
      await pdf.destroy();
    }
  } catch {
    // Ignore destroy errors
  }
}

async function openPdfDocumentWithFallback(bytes, options = {}) {
  const hasCustomLoader = typeof options.pdfjsLoader === 'function';
  const candidates = hasCustomLoader
    ? [options.pdfjsLoader]
    : PDFJS_BASES.map((base) => async () => {
      const mod = await import(`${base}/build/pdf.min.mjs`);
      if (mod?.GlobalWorkerOptions) {
        mod.GlobalWorkerOptions.workerSrc = `${base}/build/pdf.worker.min.mjs`;
      }
      return {
        pdfjs: mod,
        cMapUrl: `${base}/cmaps/`,
        standardFontDataUrl: `${base}/standard_fonts/`,
      };
    });

  let lastErr = null;
  for (const loadCandidate of candidates) {
    let loadingTask = null;
    try {
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      const loaded = await loadCandidate();
      const pdfjs = loaded?.pdfjs || loaded;
      if (typeof pdfjs?.getDocument !== 'function') {
        throw new Error('PDF 解析元件初始化失敗，請改貼文字。');
      }
      loadingTask = pdfjs.getDocument({
        // Slice buffer when multiple CDN candidates exist so Worker transfer cannot detach bytes for retry
        data: candidates.length > 1 ? bytes.slice() : bytes,
        isEvalSupported: false,
        ...(loaded?.cMapUrl ? { cMapUrl: loaded.cMapUrl, cMapPacked: true } : {}),
        ...(loaded?.standardFontDataUrl ? { standardFontDataUrl: loaded.standardFontDataUrl } : {}),
      });
      const pdf = await loadingTask.promise;
      return { loadingTask, pdf };
    } catch (err) {
      await safeDestroyPdf(loadingTask, null);
      if (isAbortError(err, options.signal)) {
        throw createAbortError();
      }
      if (isPdfPasswordError(err)) {
        throw new Error(
          '這份 PDF 受密碼保護，請先移除密碼或列印成無密碼 PDF，或直接複製文字貼到「方式 C」。',
          { cause: err },
        );
      }
      if (err?.name === 'InvalidPDFException' || hasCustomLoader) {
        throw err;
      }
      lastErr = err;
    }
  }
  throw new Error(
    `無法載入免費 PDF 解析元件（可能網路阻擋 CDN），請改用複製 PDF 文字貼到「方式 C」。${lastErr?.message ? ` (${lastErr.message})` : ''}`,
    { cause: lastErr },
  );
}

/**
 * Post-processes Traditional Chinese + English OCR output for travel itineraries:
 * normalizes full-width alphanumerics, collapses spurious single spaces between CJK glyphs
 * while keeping multi-space column separators, and fixes common Day/time/arrow OCR glitches.
 */
const CJK_DIGITS = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function cjkNumToInt(raw) {
  const s = String(raw || '').replace(/\s+/g, '');
  if (!s) return '';
  if (/^\d+$/.test(s)) return String(Number(s));
  if (s === '十') return '10';
  if (s.includes('十')) {
    const [tens, ones] = s.split('十');
    const tVal = tens ? (CJK_DIGITS[tens] || 0) : 1;
    const oVal = ones ? (CJK_DIGITS[ones] || 0) : 0;
    const total = tVal * 10 + oVal;
    return total >= 1 && total <= 90 ? String(total) : s;
  }
  if (s.length === 1 && Object.prototype.hasOwnProperty.call(CJK_DIGITS, s)) {
    return String(CJK_DIGITS[s]);
  }
  return s;
}

export function cleanOcrExtractedText(rawOcrText) {
  const halfWidth = String(rawOcrText || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));

  const lines = halfWidth.split('\n').map((rawLine) => {
    let s = rawLine;
    // Fix spaced/misread Day headers and CJK Day ranges (converting 第二天 -> 第2天 for itinerary parser)
    s = s.replace(/\bD[ \t]*a[ \t]*y[ \t]*([0-9lI|]{1,2})\b/gi, (_, d) => `Day ${d.replace(/[lI|]/g, '1')}`);
    s = s.replace(
      /第[ \t]*(\d{1,2}(?:[ \t]*[~～\-－][ \t]*\d{1,2})?|[一二三四五六七八九十兩]+)[ \t]*([天日])/g,
      (_, d, u) => {
        const compact = d.replace(/\s+/g, '');
        if (/[~～\-－]/.test(compact)) return `第${compact}${u}`;
        return `第${cjkNumToInt(compact)}${u}`;
      },
    );
    // Fix spaced time colons (e.g. "09 : 30" -> "09:30"), avoiding "Day 1 ： 09 : 30"
    s = s.replace(/(?<!Day\s)\b([012]?\d)[ \t]*[:：][ \t]*([0-5]\d)\b(?![ \t]*[:：])/gi, '$1:$2');
    // Collapse single spaces between adjacent CJK characters (preserve 2+ space column gaps)
    s = s.replace(/([\u4e00-\u9fff\u3040-\u30ff])[ \t](?=[\u4e00-\u9fff\u3040-\u30ff])/g, '$1');
    // Keep separator space right after start-of-line CJK Day header (e.g. "第1天 台北")
    s = s.replace(/^(第(?:\d{1,2}(?:[~～\-－]\d{1,2})?|[一二三四五六七八九十百]+)[天日])(?![ \t:：·\-–—•]|$)/, '$1 ');
    // Collapse spaces around CJK punctuation
    s = s.replace(/([\u4e00-\u9fff\u3040-\u30ffA-Za-z0-9])[ \t]+([（《【「『：，。、；！？）》】」』])/g, '$1$2');
    s = s.replace(/([（《【「『：])[ \t]+([\u4e00-\u9fff\u3040-\u30ffA-Za-z0-9])/g, '$1$2');
    // Normalize ASCII/OCR arrows
    s = s.replace(/[ \t]*(?:-->|->|—>|－>|=>|⇒|▶|►)[ \t]*/g, ' → ');
    return s.trim();
  });

  return normalizeExtractedText(lines.join('\n'));
}

function preprocessCanvasForOcr(canvas, ctx) {
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255;
      const r = d[i] * a + 255 * (1 - a);
      const g = d[i + 1] * a + 255 * (1 - a);
      const b = d[i + 2] * a + 255 * (1 - a);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const stretched = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.18 + 128)));
      d[i] = stretched;
      d[i + 1] = stretched;
      d[i + 2] = stretched;
      d[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Skip pixel preprocessing if canvas context is tainted or unavailable
  }
}

async function renderPdfPageToCanvas(page, signal) {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (typeof document === 'undefined' || typeof page?.getViewport !== 'function' || typeof page?.render !== 'function') {
    throw new Error('目前環境不支援將 PDF 圖形頁繪製至畫布進行辨識。');
  }
  const baseVp = page.getViewport({ scale: 1 });
  const maxDim = Math.max(baseVp.width || 1, baseVp.height || 1);
  const scale = Math.min(2.2, Math.max(1.2, 1800 / maxDim));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const renderTask = page.render({ canvasContext: ctx, viewport });
  const onAbort = () => {
    try {
      renderTask?.cancel?.();
    } catch {
      // Ignore render cancel errors
    }
  };
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    await renderTask.promise;
    if (signal?.aborted) {
      throw createAbortError();
    }
  } catch (err) {
    canvas.width = 0;
    canvas.height = 0;
    if (isAbortError(err, signal)) {
      throw createAbortError();
    }
    throw err;
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
  }
  preprocessCanvasForOcr(canvas, ctx);
  return canvas;
}

async function renderImageBytesToCanvas(rawBytes, mimeType) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') {
    throw new Error('目前環境不支援圖片畫布解析。');
  }
  const blob = new Blob([rawBytes], { type: mimeType || 'image/png' });
  let source = null;
  let objectUrl = '';
  try {
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(blob);
    } else {
      objectUrl = URL.createObjectURL(blob);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('無法解碼此圖片，請確認圖片未損毀。'));
        img.src = objectUrl;
      });
    }
    const rawW = source.width || source.naturalWidth || 1;
    const rawH = source.height || source.naturalHeight || 1;
    const ratio = Math.min(1, 2000 / Math.max(rawW, rawH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(rawW * ratio));
    canvas.height = Math.max(1, Math.round(rawH * ratio));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    preprocessCanvasForOcr(canvas, ctx);
    return canvas;
  } finally {
    if (source && typeof source.close === 'function') {
      try { source.close(); } catch { /* Ignore */ }
    }
    if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

async function createBrowserOcrSession({ tesseractLoader, langs = 'chi_tra+eng', signal } = {}) {
  if (signal?.aborted) {
    throw createAbortError();
  }
  const hasCustomLoader = typeof tesseractLoader === 'function';
  const candidates = hasCustomLoader
    ? [{ load: tesseractLoader, workerOptions: {} }]
    : TESSERACT_CDNS.map((cdn) => ({
      load: async () => import(cdn.esmUrl),
      workerOptions: {
        workerPath: cdn.workerPath,
        corePath: cdn.corePath,
        ...(cdn.langPath ? { langPath: cdn.langPath } : {}),
      },
    }));

  let lastErr = null;
  let worker = null;
  let currentLogger = null;
  let activeReject = null;
  let fatalWorkerError = null;
  let terminated = false;

  const errorHandler = (err) => {
    if (terminated) return;
    const wrapped = err instanceof Error ? err : new Error(String(err || 'OCR 辨識引擎執行失敗'));
    fatalWorkerError = wrapped;
    if (activeReject) activeReject(wrapped);
  };

  for (const candidate of candidates) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    let initAbortListener = null;
    try {
      const loaded = await candidate.load();
      const tess = loaded?.tesseract || loaded?.default || loaded;
      const createWorker = tess?.createWorker;
      if (typeof createWorker !== 'function') {
        throw new Error('免費 OCR 元件初始化失敗，請改貼文字。');
      }
      const workerOpts = {
        ...(loaded?.workerOptions || candidate.workerOptions || {}),
        logger: (msg) => {
          if (currentLogger) currentLogger(msg);
        },
        errorHandler,
      };
      fatalWorkerError = null;
      const workerPromise = Promise.resolve().then(() => createWorker(langs, 1, workerOpts));
      workerPromise.catch(() => {});
      const abortInitPromise = new Promise((_, reject) => {
        activeReject = reject;
        initAbortListener = () => {
          terminated = true;
          workerPromise.then((w) => w?.terminate?.()).catch(() => {});
          reject(createAbortError());
        };
        signal?.addEventListener?.('abort', initAbortListener, { once: true });
      });
      if (signal?.aborted) {
        initAbortListener();
      }
      try {
        worker = await Promise.race([workerPromise, abortInitPromise]);
      } finally {
        activeReject = null;
        if (initAbortListener) {
          signal?.removeEventListener?.('abort', initAbortListener);
        }
      }
      if (signal?.aborted) {
        terminated = true;
        try { await worker?.terminate?.(); } catch { /* Ignore */ }
        throw createAbortError();
      }
      break;
    } catch (err) {
      if (worker) {
        try { await worker.terminate(); } catch { /* Ignore */ }
        worker = null;
      }
      if (isAbortError(err, signal)) {
        throw createAbortError();
      }
      if (hasCustomLoader) {
        throw err;
      }
      lastErr = err;
    }
  }

  if (!worker) {
    throw new Error(
      `無法載入免費 OCR 辨識元件（可能網路阻擋 CDN）。免費替代方案：上傳到 Google 雲端硬碟 ➔ 按右鍵「以 Google 文件開啟」自動轉文字，再貼到下方「方式 C」。${lastErr?.message ? ` (${lastErr.message})` : ''}`,
      { cause: lastErr },
    );
  }

  return {
    async recognize(imageSource, onLogger, recognizeSignal = signal) {
      if (recognizeSignal?.aborted) {
        throw createAbortError();
      }
      if (fatalWorkerError) {
        throw fatalWorkerError;
      }
      currentLogger = typeof onLogger === 'function' ? onLogger : null;
      let onAbort = null;
      try {
        const recognizePromise = Promise.resolve().then(() => worker.recognize(imageSource));
        // Prevent unhandled rejection if worker.terminate() or errorHandler wins the race
        recognizePromise.catch(() => {});
        const interruptPromise = new Promise((_, reject) => {
          activeReject = reject;
          onAbort = () => {
            terminated = true;
            Promise.resolve().then(() => worker.terminate()).catch(() => {});
            reject(createAbortError());
          };
          recognizeSignal?.addEventListener?.('abort', onAbort, { once: true });
        });
        const res = await Promise.race([recognizePromise, interruptPromise]);
        if (recognizeSignal?.aborted) {
          throw createAbortError();
        }
        if (fatalWorkerError) {
          throw fatalWorkerError;
        }
        return String(res?.data?.text || '');
      } finally {
        currentLogger = null;
        activeReject = null;
        if (onAbort) {
          recognizeSignal?.removeEventListener?.('abort', onAbort);
        }
      }
    },
    async terminate() {
      if (terminated) return;
      terminated = true;
      try {
        await worker.terminate();
      } catch {
        // Ignore terminate errors
      }
    },
  };
}

export async function extractPdfContent(rawBytes, options = {}) {
  const bytes = toUint8Array(rawBytes);
  if (!isPdfHeader(bytes)) {
    throw new Error('這不是有效的 PDF 檔案（缺少 %PDF- 檔頭）。');
  }
  const { loadingTask, pdf } = await openPdfDocumentWithFallback(bytes, options);
  const pageEntries = [];

  try {
    const pageCount = Math.min(Number(pdf?.numPages) || 0, MAX_PDF_PAGES);

    for (let p = 1; p <= pageCount; p += 1) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const lines = reconstructPdfPageLines(content?.items || []);
      const nativeText = lines.join('\n').trim();
      const needsOcr = nativeText.replace(/\s+/g, '').length < MIN_NATIVE_PAGE_CHARS;
      if (!needsOcr) {
        safeCleanupPdfPage(page);
      }
      pageEntries.push({
        pageNumber: p,
        page: needsOcr ? page : null,
        nativeText,
        ocrText: '',
        needsOcr,
      });
    }

    const enableOcr = options.enableOcr !== false;
    const ocrTargets = pageEntries.filter((e) => e.needsOcr);
    const canRunOcr = enableOcr && (
      typeof options.ocrRecognizer === 'function'
      || (typeof document !== 'undefined' && ocrTargets.some((e) => typeof e.page?.render === 'function'))
    );

    let ocrPagesCount = 0;
    let truncatedOcrPages = 0;
    let abortedEarly = false;

    if (ocrTargets.length > 0 && canRunOcr) {
      const maxOcrPages = Math.max(1, Number(options.maxOcrPages) || MAX_OCR_PDF_PAGES);
      const targetsToRun = ocrTargets.slice(0, maxOcrPages);
      truncatedOcrPages = Math.max(0, ocrTargets.length - targetsToRun.length);
      for (const skipped of ocrTargets.slice(maxOcrPages)) {
        safeCleanupPdfPage(skipped.page);
        skipped.page = null;
      }

      let ocrSession = null;
      try {
        for (let idx = 0; idx < targetsToRun.length; idx += 1) {
          if (options.signal?.aborted) {
            abortedEarly = true;
            break;
          }
          const entry = targetsToRun[idx];
          options.onProgress?.({
            phase: 'ocr',
            page: entry.pageNumber,
            ocrIndex: idx + 1,
            totalOcrPages: targetsToRun.length,
            percent: 0,
            message: `⏳ 偵測到圖形頁，正在裝置端免費辨識文字（第 ${idx + 1} / ${targetsToRun.length} 頁）…`,
          });

          let canvas = null;
          try {
            let source = entry.page;
            if (typeof options.ocrRecognizer !== 'function' || (typeof document !== 'undefined' && typeof entry.page?.render === 'function')) {
              canvas = await renderPdfPageToCanvas(entry.page, options.signal);
              source = canvas;
            }

            let rawOcr = '';
            if (typeof options.ocrRecognizer === 'function') {
              rawOcr = await options.ocrRecognizer(source, {
                pageNumber: entry.pageNumber,
                ocrIndex: idx + 1,
                totalOcrPages: targetsToRun.length,
                onProgress: options.onProgress,
                signal: options.signal,
              });
            } else {
              if (!ocrSession) {
                options.onProgress?.({
                  phase: 'ocr',
                  page: entry.pageNumber,
                  ocrIndex: idx + 1,
                  totalOcrPages: targetsToRun.length,
                  percent: 0,
                  message: '⏳ 首次載入繁中免費 OCR 辨識引擎（瀏覽器會自動快取）…',
                });
                ocrSession = await createBrowserOcrSession({
                  tesseractLoader: options.tesseractLoader,
                  signal: options.signal,
                });
              }
              rawOcr = await ocrSession.recognize(source, (m) => {
                const pct = typeof m?.progress === 'number' ? Math.round(m.progress * 100) : 0;
                const loadingLang = /loading|initializing/i.test(m?.status || '');
                options.onProgress?.({
                  phase: 'ocr',
                  page: entry.pageNumber,
                  ocrIndex: idx + 1,
                  totalOcrPages: targetsToRun.length,
                  percent: pct,
                  message: loadingLang
                    ? `⏳ 首次載入繁中免費 OCR 辨識引擎（${pct}%）…`
                    : `⏳ 正在辨識圖形 PDF 文字（第 ${idx + 1} / ${targetsToRun.length} 頁 · ${pct}%）…`,
                });
              }, options.signal);
            }

            entry.ocrText = cleanOcrExtractedText(rawOcr);
            ocrPagesCount += 1;
          } catch (err) {
            if (isAbortError(err, options.signal)) {
              abortedEarly = true;
              break;
            }
            throw err;
          } finally {
            if (canvas) {
              canvas.width = 0;
              canvas.height = 0;
            }
            safeCleanupPdfPage(entry.page);
            entry.page = null;
          }

          if (options.signal?.aborted) {
            abortedEarly = true;
            break;
          }
        }
      } finally {
        if (ocrSession) await ocrSession.terminate();
      }
    } else {
      for (const entry of ocrTargets) {
        safeCleanupPdfPage(entry.page);
        entry.page = null;
      }
    }

    const fullText = pageEntries
      .map((e) => e.ocrText || e.nativeText)
      .filter(Boolean)
      .join('\n\n')
      .trim();

    if (abortedEarly && fullText.length === 0) {
      throw new Error('已依您的指示停止辨識（尚未完成任何頁面）。');
    }
    if (!abortedEarly && pageCount > 0 && (fullText.length < 20 || (fullText.length < 40 && ocrPagesCount === 0))) {
      throw new Error(
        '這份 PDF 看起來是「掃描圖片型 PDF」，目前無法抽取出足夠文字。免費解法：上傳到 Google 雲端硬碟 ➔ 按右鍵「以 Google 文件開啟」會自動辨識文字，再把文字貼到下方「方式 C」即可一鍵解析！',
      );
    }
    return {
      text: fullText,
      wasOcr: ocrPagesCount > 0,
      ocrPagesCount,
      totalPages: pageCount,
      truncatedOcrPages,
      abortedEarly,
    };
  } finally {
    for (const entry of pageEntries) {
      safeCleanupPdfPage(entry.page);
      entry.page = null;
    }
    await safeDestroyPdf(loadingTask, pdf);
  }
}

export async function extractPdfText(rawBytes, options = {}) {
  const res = await extractPdfContent(rawBytes, options);
  return res.text;
}

export async function extractImageOcrContent(rawBytes, mimeType, options = {}) {
  if (options.signal?.aborted) {
    throw createAbortError();
  }
  const bytes = toUint8Array(rawBytes);
  let canvas = null;
  let ocrSession = null;
  try {
    let source = { bytes, mimeType };
    if (typeof options.ocrRecognizer !== 'function' || typeof document !== 'undefined') {
      if (typeof document !== 'undefined') {
        canvas = await renderImageBytesToCanvas(bytes, mimeType);
        source = canvas;
      }
    }
    options.onProgress?.({
      phase: 'ocr',
      page: 1,
      ocrIndex: 1,
      totalOcrPages: 1,
      percent: 0,
      message: '⏳ 正在裝置端免費辨識圖片文字…',
    });

    let rawOcr = '';
    if (typeof options.ocrRecognizer === 'function') {
      rawOcr = await options.ocrRecognizer(source, {
        pageNumber: 1,
        ocrIndex: 1,
        totalOcrPages: 1,
        onProgress: options.onProgress,
        signal: options.signal,
      });
    } else {
      ocrSession = await createBrowserOcrSession({
        tesseractLoader: options.tesseractLoader,
        signal: options.signal,
      });
      rawOcr = await ocrSession.recognize(source, (m) => {
        const pct = typeof m?.progress === 'number' ? Math.round(m.progress * 100) : 0;
        const loadingLang = /loading|initializing/i.test(m?.status || '');
        options.onProgress?.({
          phase: 'ocr',
          page: 1,
          ocrIndex: 1,
          totalOcrPages: 1,
          percent: pct,
          message: loadingLang
            ? `⏳ 首次載入繁中免費 OCR 辨識引擎（${pct}%）…`
            : `⏳ 正在裝置端免費辨識圖片文字（${pct}%）…`,
        });
      }, options.signal);
    }

    const cleaned = cleanOcrExtractedText(rawOcr);
    if (cleaned.length < 4) {
      throw new Error('這張圖片未能辨識出清晰的行程文字，請確認圖片字跡清楚或直接貼上文字。');
    }
    return {
      text: cleaned,
      wasOcr: true,
      ocrPagesCount: 1,
      totalPages: 1,
      truncatedOcrPages: 0,
      abortedEarly: Boolean(options.signal?.aborted),
    };
  } catch (err) {
    if (isAbortError(err, options.signal)) {
      throw new Error('已依您的指示取消圖片文字辨識。', { cause: err });
    }
    throw err;
  } finally {
    if (ocrSession) await ocrSession.terminate();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

const DAY_HEADER_RE = /^(?:天數|第幾天|天|日|day|days|日期)$/i;
const TITLE_HEADER_RE = /^(?:行程|景點|地點|景點名稱|名稱|活動|內容|項目|站點|標題|place|spot|title|activity|itinerary)$/i;
const TIME_HEADER_RE = /^(?:時間|時刻|時段|出發時間|time)$/i;
const ADDR_HEADER_RE = /^(?:地址|位置|地點地址|address|location)$/i;
const MEAL_HEADER_RE = /^(?:餐食|餐點|三餐|餐|meals?)$/i;
const HOTEL_HEADER_RE = /^(?:住宿|旅館|飯店|酒店|hotel|stay|accommodation)$/i;
const NOTE_HEADER_RE = /^(?:備註|說明|叮嚀|交通|交通備註|notes?|remark)$/i;

function parseDayCell(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  const m = s.match(/(?:第\s*0?(\d{1,2})\s*[天日]|(?:day|d)\s*0?(\d{1,2})|^0?(\d{1,2})$)/i);
  if (!m) return 0;
  const n = Number(m[1] || m[2] || m[3]);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 0;
}

function normalizeTimeCell(raw) {
  const str = String(raw || '').trim();
  const m = str.match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
  if (m) {
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
    return '';
  }
  if (/^0?\.\d+$/.test(str)) {
    const num = Number(str);
    if (Number.isFinite(num) && num > 0 && num < 1) {
      const totalMins = Math.round(num * 24 * 60);
      if (totalMins >= 0 && totalMins < 24 * 60) {
        return `${String(Math.floor(totalMins / 60)).padStart(2, '0')}:${String(totalMins % 60).padStart(2, '0')}`;
      }
    }
  }
  return '';
}

function parseExcelOrIsoDate(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/(20\d{2})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})\s*日?/);
  if (m) {
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return '';
}

function isPlaceholderHotelText(name) {
  return /^(?:機上|豪華客機|飛機上|夜宿機上|溫暖的家|可愛的家|甜蜜的家|自理|敬請自理|無|X|-|—|\/)$/i.test(name)
    || /豪華客機|夜宿機上|溫暖的家|甜蜜的家|機上休息/.test(name);
}

/**
 * Parses structured Excel/CSV itinerary tables (e.g. Day | 時間 | 景點 | 地址 | 餐食 | 住宿 | 備註).
 * Returns null if no recognizable tabular header row is present so caller falls back to text parser.
 */
export function parseTabularItineraryRows(rows, options = {}) {
  if (!Array.isArray(rows) || rows.length < 2) return null;

  let headerIdx = -1;
  let cols = null;
  const searchLimit = Math.min(rows.length, 6);

  for (let r = 0; r < searchLimit; r += 1) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const found = { day: -1, title: -1, time: -1, addr: -1, meal: -1, hotel: -1, note: -1 };
    row.forEach((cell, cIdx) => {
      const label = String(cell || '').replace(/\s+/g, '').trim();
      if (!label) return;
      if (found.day < 0 && DAY_HEADER_RE.test(label)) found.day = cIdx;
      else if (found.title < 0 && TITLE_HEADER_RE.test(label)) found.title = cIdx;
      else if (found.time < 0 && TIME_HEADER_RE.test(label)) found.time = cIdx;
      else if (found.addr < 0 && ADDR_HEADER_RE.test(label)) found.addr = cIdx;
      else if (found.meal < 0 && MEAL_HEADER_RE.test(label)) found.meal = cIdx;
      else if (found.hotel < 0 && HOTEL_HEADER_RE.test(label)) found.hotel = cIdx;
      else if (found.note < 0 && NOTE_HEADER_RE.test(label)) found.note = cIdx;
    });
    if (found.day >= 0 && found.title >= 0) {
      headerIdx = r;
      cols = found;
      break;
    }
  }

  if (headerIdx < 0 || !cols) return null;

  let startDate = '';
  for (let r = 0; r < headerIdx; r += 1) {
    const hit = parseExcelOrIsoDate((rows[r] || []).join(' '));
    if (hit) {
      startDate = hit;
      break;
    }
  }

  const dayMap = new Map();
  const hotelNights = [];
  let lastDayNum = 0;
  let validDataRows = 0;

  for (let r = headerIdx + 1; r < rows.length; r += 1) {
    const row = rows[r] || [];
    const rawDay = String(row[cols.day] || '').trim();
    const rawTitle = String(row[cols.title] || '').trim();
    const rawTime = cols.time >= 0 ? String(row[cols.time] || '').trim() : '';
    const rawAddr = cols.addr >= 0 ? String(row[cols.addr] || '').trim() : '';
    const rawMeal = cols.meal >= 0 ? String(row[cols.meal] || '').trim() : '';
    const rawHotel = cols.hotel >= 0 ? String(row[cols.hotel] || '').trim() : '';
    const rawNote = cols.note >= 0 ? String(row[cols.note] || '').trim() : '';

    if (!rawDay && !rawTitle && !rawHotel) continue;

    if (!startDate && rawDay) {
      const dateHit = parseExcelOrIsoDate(rawDay);
      if (dateHit) startDate = dateHit;
    }

    let dayNum = parseDayCell(rawDay);
    if (dayNum === 0) {
      dayNum = lastDayNum > 0 ? lastDayNum : 1;
    }
    lastDayNum = dayNum;

    if (!dayMap.has(dayNum)) {
      dayMap.set(dayNum, { dayNumber: dayNum, title: `Day ${dayNum}`, stops: [], hotelName: '' });
    }
    const dayObj = dayMap.get(dayNum);

    if (rawTitle) {
      validDataRows += 1;
      const timeSlot = normalizeTimeCell(rawTime) || `0${Math.min(9, 8 + dayObj.stops.length)}:30`;
      const mealNote = rawMeal ? `🍽️ ${rawMeal}` : '';
      const transportNote = [mealNote, rawNote].filter(Boolean).join(' · ').slice(0, 140);

      // Split arrow-separated summaries when a row has no explicit time/address
      const segments = (!rawTime && !rawAddr && /[➔→➡➜➤▶]/.test(rawTitle))
        ? rawTitle.split(/\s*[➔→➡➜➤▶]\s*/).map((s) => s.trim()).filter(Boolean)
        : [rawTitle];

      const defaultSlots = ['08:30', '10:30', '13:00', '15:30', '17:30', '18:30'];
      segments.slice(0, 8).forEach((seg, sIdx) => {
        const category = /朝聖|健行|步道|出發|返抵|搭機/.test(seg) ? 'experience' : classifyCategory(seg);
        dayObj.stops.push({
          id: `file-d${dayNum}-s${dayObj.stops.length + 1}`,
          spotId: '',
          title: seg.slice(0, 100),
          category,
          destination: '',
          timeSlot: normalizeTimeCell(rawTime) || defaultSlots[dayObj.stops.length] || timeSlot,
          durationMins: category === 'stay' ? 60 : 90,
          transportNote: sIdx === 0 ? transportNote : '',
          notes: sIdx === 0 ? rawNote.slice(0, 260) : '',
          address: rawAddr.slice(0, 200),
          placeId: '',
          sourceUrl: '',
          hasCoords: false,
          lat: 0,
          lng: 0,
          locked: false,
        });
      });
    }

    if (rawHotel && !isPlaceholderHotelText(rawHotel)) {
      dayObj.hotelName = rawHotel.slice(0, 100);
    }
  }

  if (validDataRows === 0) return null;

  const maxDay = Math.min(90, Math.max(...dayMap.keys()));
  const days = [];
  for (let d = 1; d <= maxDay; d += 1) {
    const entry = dayMap.get(d);
    if (!entry) {
      days.push({ dayNumber: d, title: `Day ${d}`, stops: [] });
      continue;
    }
    if (entry.hotelName && !entry.stops.some((s) => s.category === 'stay' && s.title === entry.hotelName)) {
      entry.stops.push({
        id: `file-d${d}-stay`,
        spotId: '',
        title: entry.hotelName,
        category: 'stay',
        destination: '',
        timeSlot: '19:30',
        durationMins: 60,
        transportNote: '表格安排住宿',
        notes: '',
        address: '',
        placeId: '',
        sourceUrl: '',
        hasCoords: false,
        lat: 0,
        lng: 0,
        locked: false,
      });
      hotelNights.push({ dayNum: d, name: entry.hotelName });
    }
    const summaryStops = entry.stops.filter((s) => s.category !== 'stay').slice(0, 3).map((s) => s.title).join(' → ');
    days.push({
      dayNumber: d,
      title: summaryStops ? `Day ${d} · ${summaryStops}` : `Day ${d}`,
      stops: entry.stops,
    });
  }

  // Merge consecutive identical hotel nights
  const mergedHotels = [];
  for (const h of hotelNights) {
    const prev = mergedHotels[mergedHotels.length - 1];
    if (prev && prev.name.toLowerCase() === h.name.toLowerCase() && h.dayNum === prev.endDay + 1) {
      prev.endDay = h.dayNum;
    } else {
      mergedHotels.push({ name: h.name, startDay: h.dayNum, endDay: h.dayNum });
    }
  }
  const logistics = mergedHotels.map((h, idx) => ({
    id: `file-hotel-${idx + 1}`,
    kind: 'hotel',
    title: h.name,
    dateTimeLabel: h.startDay === h.endDay ? `Day ${h.startDay} 入住` : `Day ${h.startDay}–${h.endDay} 入住`,
    confirmationCode: '',
    address: h.name,
    notes: '匯入檔案表格住宿',
  }));

  const fallbackTitle = String(options.fallbackTitle || '').trim();
  const sampleText = [fallbackTitle, ...days.slice(0, 5).map((d) => d.title)].join(' ');
  const detected = detectDestination(sampleText);
  const destination = detected !== '待分類地區' ? detected : '共同出遊';
  const title = fallbackTitle || `${destination} ${days.length}日行程表`;

  days.forEach((d) => {
    d.stops.forEach((s) => {
      s.destination = destination;
    });
  });

  return {
    ok: true,
    error: '',
    title,
    destination,
    startDate,
    daysCount: days.length,
    days,
    logistics,
    sourceUrl: '',
    summaryStats: {
      daysCount: days.length,
      stopsCount: days.reduce((sum, d) => sum + d.stops.length, 0),
      flightsCount: 0,
      hotelsCount: logistics.length,
    },
  };
}

function cleanFileBaseName(fileName) {
  return String(fileName || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

async function readSupportedFileContent(file, options = {}) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new Error('找不到有效的檔案內容。');
  }
  const fileName = String(file.name || '未命名檔案');
  const fileSize = Number(file.size) || 0;
  if (fileSize > MAX_FILE_BYTES) {
    throw new Error('檔案超過 20 MB 上限，請壓縮圖片或另存精簡版本後再匯入。');
  }

  const ext = (fileName.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
  const bytes = toUint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error('檔案內容是空的。');
  }

  if (ext === 'doc' || ext === 'ppt' || ext === 'xls' || isOle2Header(bytes)) {
    throw new Error(
      `目前不支援舊版二進位 Office 格式（.${ext || 'doc/ppt/xls'}）。請用 Office／Google 文件另存為新版 .docx／.pptx／.xlsx 或 PDF 後再丟進來即可！`,
    );
  }

  const fallbackTitle = cleanFileBaseName(fileName);
  let extractedText = '';
  let formatLabel = '檔案';
  let rows = null;
  let wasOcr = false;
  let ocrPagesCount = 0;
  let truncatedOcrPages = 0;
  let abortedEarly = false;

  const imgMime = detectImageMime(bytes, ext);

  if (ext === 'pdf' || isPdfHeader(bytes)) {
    const pdfRes = await extractPdfContent(bytes, options);
    extractedText = pdfRes.text;
    wasOcr = pdfRes.wasOcr;
    ocrPagesCount = pdfRes.ocrPagesCount;
    truncatedOcrPages = pdfRes.truncatedOcrPages;
    abortedEarly = pdfRes.abortedEarly;
    formatLabel = wasOcr ? 'PDF (圖形 OCR)' : 'PDF';
  } else if (imgMime) {
    const imgRes = await extractImageOcrContent(bytes, imgMime, options);
    extractedText = imgRes.text;
    wasOcr = true;
    ocrPagesCount = imgRes.ocrPagesCount;
    truncatedOcrPages = imgRes.truncatedOcrPages;
    abortedEarly = imgRes.abortedEarly;
    formatLabel = '圖片 OCR';
  } else if (ext === 'docx') {
    if (!isZipHeader(bytes)) throw new Error('這不是有效的 Word .docx 檔案。');
    formatLabel = 'Word';
    extractedText = await extractDocxText(bytes);
  } else if (ext === 'pptx') {
    if (!isZipHeader(bytes)) throw new Error('這不是有效的 PowerPoint .pptx 檔案。');
    formatLabel = 'PowerPoint';
    extractedText = await extractPptxText(bytes);
  } else if (ext === 'xlsx') {
    if (!isZipHeader(bytes)) throw new Error('這不是有效的 Excel .xlsx 檔案。');
    formatLabel = 'Excel';
    const res = await extractXlsxRows(bytes);
    rows = res.rows;
    extractedText = res.flatText;
  } else if (ext === 'csv' || ext === 'tsv') {
    formatLabel = ext.toUpperCase();
    const rawText = decodeTextBytes(bytes);
    const delimiter = ext === 'tsv' ? '\t' : ',';
    rows = parseCsvText(rawText, delimiter);
    extractedText = rows.map((r) => r.filter(Boolean).join('  ')).filter(Boolean).join('\n') || rawText;
  } else if (ext === 'txt' || ext === 'md') {
    formatLabel = '文字檔';
    extractedText = decodeTextBytes(bytes);
  } else {
    throw new Error('支援的格式：PDF（含掃描圖形檔）、圖片（JPG/PNG/WebP）、Word（.docx）、PPT（.pptx）、Excel（.xlsx）、CSV／TSV 與文字檔（.txt）。');
  }

  return {
    formatLabel,
    fileName,
    fallbackTitle,
    extractedText: String(extractedText || '').trim(),
    rows,
    wasOcr,
    ocrPagesCount,
    truncatedOcrPages,
    abortedEarly,
  };
}

/**
 * Extracts and parses a travel itinerary from PDF (including scanned/hybrid image PDFs via OCR),
 * JPG/PNG/WebP screenshots, Word (.docx), PowerPoint (.pptx), Excel (.xlsx), CSV/TSV, or plain text
 * entirely on the user's device.
 */
export async function extractItineraryFromFile(file, options = {}) {
  const {
    formatLabel,
    fileName,
    fallbackTitle,
    extractedText,
    rows,
    wasOcr,
    ocrPagesCount,
    truncatedOcrPages,
    abortedEarly,
  } = await readSupportedFileContent(file, options);
  const parsed = rows
    ? (parseTabularItineraryRows(rows, { fallbackTitle })
      || parseAgencyItineraryText(extractedText, { fallbackTitle }))
    : parseAgencyItineraryText(extractedText, { fallbackTitle });

  return {
    parsed,
    extractedText,
    formatLabel,
    fileName,
    wasOcr,
    ocrPagesCount,
    truncatedOcrPages,
    abortedEarly,
  };
}

const SPOT_TITLE_HEADER_RE = /^(?:景點|餐廳|美食|店家|地點|景點名稱|餐廳名稱|飯店名稱|住宿名稱|店家名稱|名稱|店名|飯店|住宿|項目|標題|place|spot|name|title)$/i;
const SPOT_DEST_HEADER_RE = /^(?:地區|區域|城市|縣市|國家|目的地|destination|city|region|area)$/i;
const SPOT_CAT_HEADER_RE = /^(?:分類|類別|類型|category|type)$/i;
const SPOT_ADDR_HEADER_RE = /^(?:地址|位置|address|location)$/i;
const SPOT_URL_HEADER_RE = /^(?:網址|連結|網站|url|link)$/i;
const SPOT_NOTE_HEADER_RE = /^(?:備註|說明|筆記|推薦|介紹|notes?|memo|remark|summary)$/i;

function normalizeSpotCategoryLabel(rawLabel, fallbackText) {
  const s = String(rawLabel || '').trim().toLowerCase();
  if (/美食|餐廳|小吃|咖啡|food|restaurant|cafe/.test(s)) return 'food';
  if (/住宿|飯店|酒店|民宿|旅館|stay|hotel|hostel/.test(s)) return 'stay';
  if (/體驗|活動|健行|行程|tour|experience/.test(s)) return 'experience';
  if (/購物|伴手禮|商場|shopping|shop|mall/.test(s)) return 'shopping';
  if (/景點|觀光|sight|attraction/.test(s)) return 'sight';
  return classifyCategory(`${rawLabel} ${fallbackText}`);
}

/**
 * Parses generic Excel/CSV spot lists (without a Day column) into ready-to-save Spot objects.
 */
export function parseSpotListRows(rows, options = {}) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const fallbackTitle = String(options.fallbackTitle || '').trim();
  const searchLimit = Math.min(rows.length, 6);
  let headerIdx = -1;
  let cols = null;

  for (let r = 0; r < searchLimit; r += 1) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const found = { title: -1, dest: -1, cat: -1, addr: -1, url: -1, note: -1 };
    row.forEach((cell, cIdx) => {
      const label = String(cell || '').replace(/\s+/g, '').trim();
      if (!label) return;
      if (found.title < 0 && SPOT_TITLE_HEADER_RE.test(label)) found.title = cIdx;
      else if (found.dest < 0 && SPOT_DEST_HEADER_RE.test(label)) found.dest = cIdx;
      else if (found.cat < 0 && SPOT_CAT_HEADER_RE.test(label)) found.cat = cIdx;
      else if (found.addr < 0 && SPOT_ADDR_HEADER_RE.test(label)) found.addr = cIdx;
      else if (found.url < 0 && SPOT_URL_HEADER_RE.test(label)) found.url = cIdx;
      else if (found.note < 0 && SPOT_NOTE_HEADER_RE.test(label)) found.note = cIdx;
    });
    const matchedCount = Object.values(found).filter((idx) => idx >= 0).length;
    const nonEmptyCount = row.filter((c) => String(c || '').trim().length > 0).length;
    if (found.title >= 0 && (matchedCount >= 2 || nonEmptyCount === 1)) {
      headerIdx = r;
      cols = found;
      break;
    }
  }

  if (headerIdx < 0 || !cols) return [];

  const spots = [];
  const seen = new Set();
  for (let r = headerIdx + 1; r < rows.length && spots.length < 30; r += 1) {
    const row = rows[r] || [];
    const title = String(row[cols.title] || '').trim().slice(0, 120);
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawDest = cols.dest >= 0 ? String(row[cols.dest] || '').trim() : '';
    const rawCat = cols.cat >= 0 ? String(row[cols.cat] || '').trim() : '';
    const address = cols.addr >= 0 ? String(row[cols.addr] || '').trim().slice(0, 200) : '';
    const sourceUrl = cols.url >= 0 ? sanitizeHttpUrl(String(row[cols.url] || '').trim()) : '';
    const notes = cols.note >= 0 ? String(row[cols.note] || '').trim().slice(0, 950) : '';

    const detectedDest = rawDest
      || (() => {
        const d = detectDestination(`${title} ${address} ${fallbackTitle}`, sourceUrl);
        return d !== '待分類地區' ? d : '待分類地區';
      })();
    const category = normalizeSpotCategoryLabel(rawCat, `${title} ${notes}`);

    spots.push({
      title,
      destination: detectedDest.slice(0, 60),
      category,
      sourceUrl,
      imageUrl: '',
      summary: (notes || address).slice(0, 350),
      notes: notes && notes !== (notes || address).slice(0, 350) ? notes : '',
      address,
      hasCoords: false,
      lat: 0,
      lng: 0,
    });
  }

  return spots;
}

function pickCleanDocHeading(text, fallbackTitle) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 4 && l.length <= 80 && !/^https?:\/\//i.test(l) && !/^20\d{2}[/.\-年]/.test(l));
  return lines[0] || fallbackTitle || '匯入的旅遊文件';
}

function buildSpotLibraryResultFromContent({
  formatLabel,
  fileName,
  fallbackTitle,
  extractedText,
  rows = null,
  wasOcr = false,
  ocrPagesCount = 0,
  truncatedOcrPages = 0,
  abortedEarly = false,
}) {
  const cleanText = String(extractedText || '').trim();
  const itinerary = rows
    ? (parseTabularItineraryRows(rows, { fallbackTitle })
      || parseAgencyItineraryText(cleanText, { fallbackTitle }))
    : parseAgencyItineraryText(cleanText, { fallbackTitle });

  let candidateSpots = [];
  if (itinerary?.ok) {
    const seen = new Set();
    for (const day of itinerary.days || []) {
      for (const st of day.stops || []) {
        if (!isGeocodableStop(st)) continue;
        const cleanTitle = String(st.title || '').trim().slice(0, 120);
        const key = cleanTitle.toLowerCase();
        if (!cleanTitle || seen.has(key)) continue;
        seen.add(key);
        candidateSpots.push({
          title: cleanTitle,
          destination: (st.destination || itinerary.destination || '待分類地區').slice(0, 60),
          category: st.category || classifyCategory(cleanTitle),
          sourceUrl: '',
          imageUrl: '',
          summary: [`Day ${day.dayNumber}`, st.transportNote || ''].filter(Boolean).join(' · ').slice(0, 350),
          notes: String(st.notes || '').slice(0, 950),
          address: String(st.address || '').slice(0, 200),
          hasCoords: false,
          lat: 0,
          lng: 0,
        });
        if (candidateSpots.length >= 30) break;
      }
      if (candidateSpots.length >= 30) break;
    }
  } else if (rows) {
    candidateSpots = parseSpotListRows(rows, { fallbackTitle });
  }

  const docTitle = (itinerary?.ok ? itinerary.title : pickCleanDocHeading(cleanText, fallbackTitle)).slice(0, 120);
  const detectedDest = itinerary?.ok
    ? itinerary.destination
    : detectDestination(`${docTitle}\n${cleanText.slice(0, 2000)}`);
  const docDest = (detectedDest || '待分類地區').slice(0, 60);
  const docCategory = itinerary?.ok
    ? 'experience'
    : classifyCategory(`${docTitle}\n${cleanText.slice(0, 1500)}`);

  let summary = '';
  let notes = '';
  if (itinerary?.ok) {
    const dayPreview = (itinerary.days || []).slice(0, 3).map((d) => d.title || `Day ${d.dayNumber}`).join('／');
    const st = itinerary.summaryStats;
    summary = `[${formatLabel}] 共 ${st.daysCount} 天行程（${dayPreview}${st.daysCount > 3 ? '…' : ''}），含 ${st.flightsCount} 筆航班、${st.hotelsCount} 間住宿。`.slice(0, 380);
    notes = (itinerary.days || [])
      .map((d) => `${d.title || `Day ${d.dayNumber}`}`)
      .join('\n')
      .slice(0, 950);
  } else if (candidateSpots.length > 0) {
    summary = `[${formatLabel}] 偵測到 ${candidateSpots.length} 筆地點清單：${candidateSpots.slice(0, 5).map((s) => s.title).join('、')}${candidateSpots.length > 5 ? '…' : ''}`.slice(0, 380);
    notes = candidateSpots.map((s) => `• ${s.title}${s.address ? `（${s.address}）` : ''}`).join('\n').slice(0, 950);
  } else {
    const flatPreview = cleanText.replace(/\s+/g, ' ').trim();
    summary = `[${formatLabel}] ${flatPreview.slice(0, 340)}${flatPreview.length > 340 ? '…' : ''}`.slice(0, 380);
    notes = cleanText.slice(0, 950);
  }

  const summarySpot = {
    title: docTitle,
    destination: docDest,
    category: docCategory,
    sourceUrl: '',
    imageUrl: '',
    summary,
    notes,
    address: '',
    hasCoords: false,
    lat: 0,
    lng: 0,
  };

  return {
    formatLabel,
    fileName,
    extractedText: cleanText,
    summarySpot,
    candidateSpots,
    itinerary,
    wasOcr,
    ocrPagesCount,
    truncatedOcrPages,
    abortedEarly,
  };
}

/**
 * Re-parses edited OCR text into Inspiration Library summarySpot & candidateSpots instantly
 * without re-running Tesseract OCR.
 */
export function reparseExtractedTextForSpotLibrary(
  rawText,
  { fileName = '', formatLabel = 'OCR 文字', wasOcr = true } = {},
) {
  return buildSpotLibraryResultFromContent({
    formatLabel,
    fileName,
    fallbackTitle: cleanFileBaseName(fileName),
    extractedText: String(rawText || ''),
    rows: null,
    wasOcr,
  });
}

/**
 * Extracts a file for the Inspiration Library:
 * - Always returns a `summarySpot` (works for ANY non-empty PDF/image/Word/PPT/Excel/CSV/TXT).
 * - Also extracts `candidateSpots` (up to 30) from multi-day itineraries OR Excel/CSV spot lists.
 * - Returns `itinerary` so users can jump straight into creating a trip plan when days are detected.
 */
export async function extractFileForSpotLibrary(file, options = {}) {
  const content = await readSupportedFileContent(file, options);
  if (!content.extractedText && (!content.rows || content.rows.length === 0)) {
    throw new Error('檔案裡面沒有讀到可用的文字內容。');
  }
  return buildSpotLibraryResultFromContent(content);
}

const IMPORT_TEMPLATES = {
  itinerary_csv: {
    kind: 'itinerary_csv',
    fileName: '旅伴圈_出遊行程匯入範本.csv',
    mimeType: 'text/csv;charset=utf-8;',
    label: 'Excel/CSV 行程範本',
    content: `\ufeff${[
      '出發日期：2027/04/05,,,,,,',
      '天,時間,景點,地址,餐食,住宿,備註',
      'Day 1,14:00,清水寺 (Kiyomizu-dera),京都市東山區清水1-294,午／親子丼,京都大倉飯店 (Hotel Okura Kyoto),建議從五條坂走上去',
      ',16:30,二年坂・三年坂,京都市東山區桝屋町,晚／祇園湯豆腐,,傍晚拍照最美',
      'Day 2,09:00,伏見稻荷大社,京都市伏見區深草藪之內町68,早／飯店內,京都大倉飯店 (Hotel Okura Kyoto),搭京阪本線直達',
      ',13:30,錦市場,京都市中京區西大文字町,午／市場小吃,,週三部分攤位公休',
      'Day 3,10:00,嵐山渡月橋,京都市右京區嵐山,早／飯店內 午／蕎麥麵,溫暖的家,下午搭 HARUKA 去關西機場',
    ].join('\r\n')}`,
  },
  itinerary_txt: {
    kind: 'itinerary_txt',
    fileName: '旅伴圈_文字行程匯入範本.txt',
    mimeType: 'text/plain;charset=utf-8;',
    label: 'Word/文字行程範本',
    content: `\ufeff${[
      '2027 西班牙巴塞隆納 5日參考行程',
      '出發日期：2027/05/09',
      '',
      '■ 參考航班',
      '第01天：長榮航空 BR75 23:40(桃園)-07:15+1(阿姆斯特丹)',
      '第02天：荷蘭皇家航空 KL1665 09:30(阿姆斯特丹)-11:45(巴塞隆納)',
      '第05天：長榮航空 BR76 21:20(阿姆斯特丹)-16:30+1(桃園)',
      '',
      '■ 每日行程',
      '',
      '第1~2天 台北 → 巴塞隆納 → 聖家堂 (Sagrada Família) → 奎爾公園 (Park Güell)',
      '抵達巴塞隆納後展開市區巡禮，欣賞高第建築奇蹟，傍晚漫步格拉西亞大道。',
      '餐食：早餐／機上 午餐／西班牙海鮮飯 晚餐／Tapas 小點',
      '旅館：Sercotel Hotel Rosellon',
      '',
      '第3天 蒙賽拉特山 (Montserrat) → 巴塞隆納哥德區 (Gothic Quarter) → 蘭布拉大道',
      '上午搭車前往聖山蒙賽拉特修道院，下午返回市區舊城巷弄散步與自由購物。',
      '餐食：早餐／飯店內 午餐／加泰隆尼亞風味餐 晚餐／敬請自理',
      '旅館：Sercotel Hotel Rosellon',
      '',
      '第4~5天 巴塞隆納 → 機場退稅 → 台北',
      '上午自由活動，整理行李前往機場辦理退稅並搭機返台。',
      '餐食：早餐／飯店內 午餐／敬請自理 晚餐／機上',
      '旅館：溫暖的家',
      '',
      '■ 注意事項',
      '1. 檔案請存成新版 .xlsx、.docx、.pptx、.csv 或文字可複製的 .pdf（單檔 ≤ 20 MB，勿設密碼）。',
      '2. 景點名稱請寫乾淨地名（國外景點可括號加英文原名），勿加「必去／半日遊／全日觀光」，讓地圖定位更精準。',
      '3. 同一天多個景點請用「→」分隔（例如：第1天 清水寺 → 二年坂），避免在地名中間夾雜減號 -。',
      '4. 餐食與住宿請分別以「餐食：」「旅館：」（或「住宿：」）開頭，系統會自動歸檔。',
      '5. 此「■ 注意事項」區塊以下內容匯入時會自動略過，可放心保留給填寫者參考。',
    ].join('\n')}`,
  },
  spots_csv: {
    kind: 'spots_csv',
    fileName: '旅伴圈_靈感口袋名單範本.csv',
    mimeType: 'text/csv;charset=utf-8;',
    label: '靈感口袋名單範本',
    content: `\ufeff${[
      '景點名稱,地區,分類,地址,網址,備註',
      '大溪老街,桃園,景點,桃園市大溪區和平路,,必吃老阿伯現滷豆干',
      '大溪笠復威斯汀度假酒店,桃園,住宿,桃園市大溪區日新路166號,https://www.westintashee.com/,有親子泳池適合長輩小孩',
      '阿美米干,桃園,美食,桃園市中壢區中山東路二段420號,,忠貞市場人氣排隊名店',
    ].join('\r\n')}`,
  },
};

/**
 * Returns a downloadable / copyable import template matching TripCircle's parsers.
 * Unknown kinds fall back to 'itinerary_csv'.
 */
export function buildImportTemplate(kind = 'itinerary_csv') {
  const key = Object.prototype.hasOwnProperty.call(IMPORT_TEMPLATES, kind) ? kind : 'itinerary_csv';
  return { ...IMPORT_TEMPLATES[key] };
}
