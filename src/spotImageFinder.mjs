import { escapeHtml, sanitizeHttpUrl } from './securityUtils.mjs';
import {
  getCountryHintForDestination,
  isCoordInCountryBounds,
  resolveGeoScopeSync,
} from './tripTools.mjs';

const GENERIC_DEST_LABELS = new Set(['', '待分類地區', '未分類地區', '共同出遊', 'all']);

const UNUSABLE_URL_HOST_RE =
  /maps\.gstatic\.com|gstatic\.com\/images\/icons|google\.com\/images\/branding|googlelogo|khms\d*\.googleapis\.com/i;
const UNUSABLE_URL_PATH_RE =
  /(?:^|[/._-])(?:favicon|spacer|blank|pixel|1x1|no[-_]?image|default[-_]?avatar|placeholder|commons-logo|wikimedia-button)(?:[/._-]|$)/i;
const NON_RASTER_EXT_RE = /\.(?:ico|svg)(?:\.png)?(?:[?#]|$)/i;
const BAD_FILE_EXT_RE = /\.(?:svg|pdf|djvu|tiff?|ogg|ogv|webm|gif)(?:\.png)?(?:[?#]|$)/i;
const BAD_PHOTO_TITLE_RE =
  /(?:^|[\s_./:-])(?:flag|emblem|seal|coat[_ -]?of[_ -]?arms|locator|location[_ -]?map|administrative|blank[_ -]?map|map[_ -]?of|route[_ -]?shield|highway[_ -]?sign|logo|icon|symbol|diagram|chart|graph|signature|qrcode|barcode|placeholder|stub|commons-logo|wikimedia|wikidata|portrait[_ -]?of)(?:$|[\s_./:-])/i;
const BAD_PHOTO_ZH_RE = /行政區|位置圖|地圖|國旗|市旗|縣旗|區旗|市徽|縣徽|區徽|標誌|圖示|路線圖|示意圖|統計圖/;

const DIRECT_IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|avif)(?:[?#].*)?$/i;
const MAP_SITE_RE = /google\.[a-z.]+\/maps|maps\.app\.goo\.gl|openstreetmap\.org/i;

export function isUsableSpotImageUrl(rawUrl) {
  const safe = sanitizeHttpUrl(rawUrl);
  if (!safe || safe.length > 1950) return false;
  if (UNUSABLE_URL_HOST_RE.test(safe)) return false;
  if (NON_RASTER_EXT_RE.test(safe)) return false;
  if (UNUSABLE_URL_PATH_RE.test(safe)) return false;
  return true;
}

export function extractDirectImageFromUrl(rawUrl) {
  const safe = sanitizeHttpUrl(rawUrl);
  if (!safe) return '';

  // YouTube watch / short / shorts / embed / live thumbnails
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    let ytId = '';
    if (host === 'youtu.be') {
      ytId = parsed.pathname.split('/').filter(Boolean)[0] || '';
    } else if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (parsed.pathname === '/watch') {
        ytId = parsed.searchParams.get('v') || '';
      } else {
        const segs = parsed.pathname.split('/').filter(Boolean);
        if (['shorts', 'embed', 'live'].includes(segs[0])) {
          ytId = segs[1] || '';
        }
      }
    }
    if (/^[A-Za-z0-9_-]{11}$/.test(ytId)) {
      return `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    }
  } catch {
    // Ignore malformed URLs
  }

  if (DIRECT_IMAGE_EXT_RE.test(safe) && isUsableSpotImageUrl(safe)) {
    return safe;
  }
  return '';
}

export function isGoodTravelPhotoCandidate({ url, title = '', mime = '', width = 0, height = 0 } = {}) {
  if (!isUsableSpotImageUrl(url)) return false;
  if (mime) {
    const m = String(mime).toLowerCase();
    if (!m.startsWith('image/') || /svg|gif|tiff|icon|bmp/i.test(m)) return false;
  }
  const urlStr = String(url || '');
  const titleStr = String(title || '');
  if (BAD_FILE_EXT_RE.test(urlStr) || BAD_FILE_EXT_RE.test(titleStr)) return false;
  let urlFilePart = urlStr;
  try {
    const parsed = new URL(urlStr);
    urlFilePart = decodeURIComponent(parsed.pathname.split('/').pop() || '');
  } catch {
    // Fallback to raw urlStr
  }
  if (BAD_PHOTO_TITLE_RE.test(titleStr) || BAD_PHOTO_TITLE_RE.test(urlFilePart)) return false;
  if (BAD_PHOTO_ZH_RE.test(titleStr) || BAD_PHOTO_ZH_RE.test(urlFilePart)) return false;

  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w > 0 && h > 0) {
    if (w < 220 || h < 130) return false;
    const ratio = w / h;
    if (ratio > 4.2 || ratio < 1 / 2.4) return false;
  }
  return true;
}

// 70+ bilingual visual topics mapped to concrete photography queries and SVG themes
const VISUAL_TOPIC_RULES = [
  // Food & Beverages
  [/牛肉湯/, { zh: '牛肉湯', en: 'Taiwan beef soup', theme: 'food' }],
  [/牛肉麵/, { zh: '台灣牛肉麵', en: 'Taiwanese beef noodle soup', theme: 'food' }],
  [/拉麵|ramen/i, { zh: '日式拉麵', en: 'Japanese ramen bowl', theme: 'food' }],
  [/壽司|生魚片|刺身|海鮮丼|握壽司|sushi/i, { zh: '日本壽司', en: 'Japanese sushi platter', theme: 'food' }],
  [/燒肉|烤肉|和牛|yakiniku|bbq/i, { zh: '日式燒肉', en: 'Yakiniku grilled meat', theme: 'food' }],
  [/壽喜燒|涮涮鍋|麻辣鍋|火鍋|hot\s*pot/i, { zh: '火鍋料理', en: 'Hot pot dining', theme: 'food' }],
  [/小卷米粉|米粉湯|擔仔麵|意麵/, { zh: '台南米粉麵食', en: 'Taiwanese noodle soup', theme: 'food' }],
  [/豆花|刨冰|芋圓|雪花冰|剉冰|冰品|愛玉|仙草|gelato/i, { zh: '台灣豆花刨冰', en: 'Taiwanese shaved ice tofu pudding', theme: 'food' }],
  [/豆干/, { zh: '大溪豆干', en: 'Taiwan dried tofu snack', theme: 'food' }],
  [/小籠包|湯包/, { zh: '小籠包', en: 'Xiaolongbao soup dumplings', theme: 'food' }],
  [/滷肉飯|魯肉飯|控肉飯|雞肉飯/, { zh: '台灣滷肉飯', en: 'Taiwanese braised pork rice', theme: 'food' }],
  [/刈包|割包|胡椒餅|蔥油餅|蚵仔煎|臭豆腐|鹽酥雞|鹹酥雞|水餃|煎包|潤餅/, { zh: '台灣小吃', en: 'Taiwanese street food', theme: 'food' }],
  [/夜市/, { zh: '台灣夜市', en: 'Taiwan night market', theme: 'food' }],
  [/珍珠奶茶|手搖飲|珍奶|bubble\s*tea/i, { zh: '珍珠奶茶', en: 'Bubble tea Taiwan', theme: 'cafe' }],
  [/抹茶|matcha/i, { zh: '抹茶甜點', en: 'Matcha dessert tea', theme: 'cafe' }],
  [/早午餐|brunch/i, { zh: '早午餐', en: 'Brunch cafe plate', theme: 'cafe' }],
  [/可頌|麵包|烘焙|bakery/i, { zh: '手作麵包烘焙', en: 'Artisan bakery croissant', theme: 'cafe' }],
  [/咖啡|下午茶|甜點|蛋糕|鬆餅|喫茶|老宅咖啡|cafe|café|coffee/i, { zh: '咖啡甜點', en: 'Cozy cafe coffee pastry', theme: 'cafe' }],
  [/居酒屋|串燒|燒鳥|izakaya/i, { zh: '日式居酒屋', en: 'Japanese izakaya food', theme: 'food' }],
  [/章魚燒|大阪燒|廣島燒/, { zh: '大阪燒章魚燒', en: 'Takoyaki okonomiyaki', theme: 'food' }],
  [/海鮮|漁港|生蠔|龍蝦|螃蟹|活魚|海產/, { zh: '海鮮料理', en: 'Fresh seafood dish', theme: 'food' }],
  [/韓式烤肉|部隊鍋|石鍋拌飯|炸雞|bibimbap/i, { zh: '韓國料理', en: 'Korean food table', theme: 'food' }],
  [/泰式|冬蔭功|打拋|河粉|越南菜|pho/i, { zh: '東南亞料理', en: 'Thai Vietnamese cuisine', theme: 'food' }],
  [/海鮮燉飯|西班牙菜|tapas|paella/i, { zh: '西班牙料理', en: 'Spanish tapas paella', theme: 'food' }],
  [/披薩|義大利麵|pasta|pizza/i, { zh: '義式料理', en: 'Italian pasta pizza', theme: 'food' }],
  [/牛排|排餐|法式|餐酒館|bistro|steak/i, { zh: '餐酒館料理', en: 'Bistro steak dinner', theme: 'food' }],
  [/豆腐|湯豆腐/, { zh: '日式湯豆腐', en: 'Japanese tofu cuisine', theme: 'food' }],
  [/烏龍麵|蕎麥麵|udon|soba/i, { zh: '日式烏龍麵', en: 'Japanese udon soba', theme: 'food' }],
  [/天婦羅|炸豬排|豬排|tempura|tonkatsu/i, { zh: '日式炸物定食', en: 'Japanese tempura tonkatsu', theme: 'food' }],
  [/合菜|家常菜|台菜|熱炒|餐廳|食堂|料理|老店|米其林|美食|小吃|restaurant|food/i, { zh: '在地美食料理', en: 'Asian restaurant cuisine', theme: 'food' }],

  // Stay & Lodging
  [/溫泉|泡湯|湯屋|露天風呂|onsen|ryokan/i, { zh: '溫泉旅館', en: 'Onsen hot spring ryokan', theme: 'stay_onsen' }],
  [/露營|帳篷|營地|露營車|glamping|camping/i, { zh: '山林露營', en: 'Camping tent nature', theme: 'camping' }],
  [/民宿|包棟|老宅|古厝|guesthouse|albergue|庇護所/i, { zh: '特色民宿', en: 'Traditional guesthouse courtyard', theme: 'stay_onsen' }],
  [/渡假村|度假村|villa|resort/i, { zh: '渡假村', en: 'Resort pool terrace', theme: 'stay_onsen' }],
  [/青旅|背包客棧|hostel/i, { zh: '青年旅館', en: 'Boutique hostel lounge', theme: 'stay_onsen' }],
  [/飯店|酒店|旅館|旅宿|住宿|hotel/i, { zh: '精品飯店', en: 'Boutique hotel bedroom', theme: 'stay_onsen' }],

  // Heritage, Architecture & Culture
  [/老街/, { zh: '台灣老街建築', en: 'Taiwan historic old street', theme: 'temple_heritage' }],
  [/神社|鳥居|神宮|shrine|torii/i, { zh: '日本神社鳥居', en: 'Japan Shinto shrine torii', theme: 'temple_heritage' }],
  [/清水寺|金閣寺|銀閣寺|淺草寺|寺廟|寺院|古剎|觀音|媽祖|廟|temple/i, { zh: '寺院建築', en: 'East Asian Buddhist temple', theme: 'temple_heritage' }],
  [/聖家堂|大教堂|教堂|聖堂|修道院|cathedral|church/i, { zh: '歐洲大教堂', en: 'Historic cathedral architecture', theme: 'temple_heritage' }],
  [/城堡|古堡|宮殿|天守閣|castle|palace/i, { zh: '歷史城堡', en: 'Historic castle architecture', theme: 'temple_heritage' }],
  [/美術館|藝廊|當代藝術|gallery/i, { zh: '美術館建築', en: 'Art museum architecture', theme: 'temple_heritage' }],
  [/博物館|紀念館|展覽|文化館|museum/i, { zh: '文化博物館', en: 'Museum historic building', theme: 'temple_heritage' }],
  [/古蹟|世界遺產|歷史建築|眷村|牌樓|城牆/, { zh: '歷史古蹟', en: 'Historic heritage architecture', theme: 'temple_heritage' }],
  [/和服|浴衣|茶道|陶藝|手作|體驗|workshop|kimono/i, { zh: '文化體驗', en: 'Traditional cultural experience', theme: 'temple_heritage' }],

  // Nature, Mountains & Seasons
  [/櫻花|賞櫻|cherry\s*blossom|sakura/i, { zh: '櫻花風景', en: 'Cherry blossoms spring', theme: 'nature_mountain' }],
  [/楓葉|賞楓|紅葉|銀杏|落羽松|autumn/i, { zh: '楓紅風景', en: 'Autumn red leaves scenery', theme: 'nature_mountain' }],
  [/繡球花|薰衣草|油菜花|花海|向日葵|賞花/, { zh: '花海景觀', en: 'Scenic flower field', theme: 'nature_mountain' }],
  [/朝聖之路|camino/i, { zh: '朝聖之路步道', en: 'Camino de Santiago trail', theme: 'nature_mountain' }],
  [/滑雪|雪場|粉雪|雪景|ski|snowboard/i, { zh: '滑雪場雪景', en: 'Skiing snow mountain', theme: 'nature_mountain' }],
  [/竹林|bamboo/i, { zh: '竹林步道', en: 'Bamboo forest path', theme: 'nature_mountain' }],
  [/森林|神木|步道|登山|健行|山林|國家公園|峽谷|太魯閣|trail|hiking|mountain/i, { zh: '森林登山步道', en: 'Forest mountain hiking trail', theme: 'nature_mountain' }],
  [/瀑布|waterfall/i, { zh: '山林瀑布', en: 'Scenic waterfall nature', theme: 'nature_mountain' }],
  [/湖|潭|水庫|溪|河岸|濕地|lake|river|wetland/i, { zh: '湖泊河岸風景', en: 'Scenic lake mountain reflection', theme: 'nature_mountain' }],
  [/單車|自行車|腳踏車|cycling/i, { zh: '單車旅遊路線', en: 'Scenic cycling road', theme: 'nature_mountain' }],
  [/農場|牧場|草原|梯田|茶園/, { zh: '山林茶園草原', en: 'Green tea plantation terrace', theme: 'nature_mountain' }],
  [/動物園|zoo/i, { zh: '動物園生態', en: 'Wildlife nature park', theme: 'nature_mountain' }],
  [/公園|庭園|植物園|park|garden/i, { zh: '景觀公園庭園', en: 'Botanical landscape garden', theme: 'nature_mountain' }],

  // Coast, Islands & Views
  [/水族館|海生館|aquarium/i, { zh: '水族館', en: 'Aquarium ocean exhibit', theme: 'coast_island' }],
  [/浮潛|潛水|獨木舟|SUP|衝浪|diving|snorkel|surf/i, { zh: '海岸水上活動', en: 'Snorkeling turquoise ocean', theme: 'coast_island' }],
  [/海灘|沙灘|海岸|海邊|看海|海景|離島|燈塔|beach|coast|island|ocean/i, { zh: '蔚藍海岸海灘', en: 'Turquoise coast beach ocean', theme: 'coast_island' }],
  [/夕陽|落日|日出|雲海|sunset|sunrise/i, { zh: '夕陽日出雲海', en: 'Scenic sunset horizon view', theme: 'coast_island' }],
  [/夜景|展望台|觀景台|纜車|摩天輪|skyline|viewpoint/i, { zh: '城市夜景展望', en: 'Scenic city night skyline', theme: 'coast_island' }],
  [/郵輪|渡輪|遊船|碼頭|港灣|harbor|ferry/i, { zh: '港灣碼頭風景', en: 'Harbor ferry scenic view', theme: 'coast_island' }],

  // Shopping & Markets
  [/市場|市集|朝市|文創市集|market/i, { zh: '傳統市集攤位', en: 'Vibrant street market stalls', theme: 'shopping_market' }],
  [/伴手禮|藥妝|百貨|商場|免稅|商店街|outlet|mall|shopping|必買|購物|唐吉訶德/i, { zh: '熱鬧商店街', en: 'Shopping arcade street', theme: 'shopping_market' }],
  [/書店|文具|選物|古著|雜貨/, { zh: '質感選物書店', en: 'Independent bookshop interior', theme: 'shopping_market' }],

  // Documents & Tours
  [/行程|旅遊團|自由行|幾日遊|手冊|行程表|機票|航班/, { zh: '旅行風景', en: 'Scenic travel landscape', theme: 'itinerary_doc' }],
];

function cleanSpotTextForTopic(spot = {}) {
  const combined = [spot.title, spot.summary, spot.notes, spot.address]
    .map((v) => String(v || ''))
    .join(' ');
  return combined
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/【踩點:[^】]*】/g, ' ')
    .replace(/\[(?:PDF|Word|PowerPoint|Excel|CSV|TXT)\]/gi, ' ')
    .replace(/\bDay\s*\d+\b/gi, ' ')
    .replace(/[•・|｜/／]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DEFAULT_CATEGORY_TOPIC = {
  food: { zh: '在地美食料理', en: 'Asian restaurant cuisine', theme: 'food' },
  stay: { zh: '精品飯店住宿', en: 'Boutique hotel bedroom', theme: 'stay_onsen' },
  experience: { zh: '旅行體驗風景', en: 'Scenic travel adventure', theme: 'nature_mountain' },
  shopping: { zh: '熱鬧商店街', en: 'Shopping arcade street', theme: 'shopping_market' },
  sight: { zh: '熱門旅遊景點', en: 'Scenic landmark travel', theme: 'temple_heritage' },
};

export function extractVisualTopics(spot = {}) {
  const haystack = cleanSpotTextForTopic(spot);
  const matched = [];
  const seenEn = new Set();
  for (const [re, topic] of VISUAL_TOPIC_RULES) {
    if (re.test(haystack) && !seenEn.has(topic.en)) {
      seenEn.add(topic.en);
      matched.push(topic);
      if (matched.length >= 3) break;
    }
  }
  if (matched.length === 0) {
    matched.push(DEFAULT_CATEGORY_TOPIC[spot?.category] || DEFAULT_CATEGORY_TOPIC.sight);
  }
  return matched;
}

function cleanSpotTitleForSearch(rawTitle) {
  return String(rawTitle || '')
    .replace(/【[^】]*】|\[[^\]]*\]|《[^》]*》/g, ' ')
    .replace(/^(?:20\d{2}\s*[/.\-年]\s*)?\d{1,2}\s*[/.\-月]\s*\d{1,2}\s*日?\s*/, '')
    .replace(/[（(][^）)]*(?:或同級|含早|含晚|必去|推薦|自由活動|自理|不含|分店|本店|總店)[^）)]*[）)]/gi, ' ')
    .replace(/[（(]([A-Za-z0-9\s.'&-]{3,})[）)]/g, ' $1 ')
    .replace(/來自\s*\S+\s*的分享靈感|未命名旅遊靈感|匯入的旅遊文件/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSpotImageQueries(spot = {}) {
  const rawDest = String(spot?.destination || '').trim();
  const dest = GENERIC_DEST_LABELS.has(rawDest) ? '' : rawDest;
  const cleanTitle = cleanSpotTitleForSearch(spot?.title || '');
  const topics = extractVisualTopics(spot);
  const scope = resolveGeoScopeSync({ destination: dest });
  const hint = getCountryHintForDestination(dest);
  const countryEn = hint.countryEn || '';

  const dedupePush = (arr, raw) => {
    const val = String(raw || '').replace(/\s+/g, ' ').trim();
    if (val.length < 2) return;
    if (!arr.some((x) => x.toLowerCase() === val.toLowerCase())) arr.push(val);
  };

  const wikiQueries = [];
  if (cleanTitle) {
    if (dest && !cleanTitle.toLowerCase().includes(dest.toLowerCase())) {
      dedupePush(wikiQueries, `${cleanTitle} ${dest}`);
    }
    dedupePush(wikiQueries, cleanTitle);
  }
  for (const t of topics) {
    dedupePush(wikiQueries, dest ? `${dest} ${t.zh}` : t.zh);
    dedupePush(wikiQueries, t.zh);
  }
  if (dest) dedupePush(wikiQueries, dest);

  const commonsQueries = [];
  if (cleanTitle && countryEn) {
    dedupePush(commonsQueries, `${cleanTitle} ${countryEn}`);
  }
  for (const t of topics) {
    if (countryEn) {
      dedupePush(commonsQueries, `${countryEn} ${t.en}`);
    } else if (dest) {
      dedupePush(commonsQueries, `${dest} ${t.en}`);
    }
    dedupePush(commonsQueries, t.en);
  }
  if (countryEn) {
    dedupePush(commonsQueries, `${countryEn} landmark scenery`);
  } else if (dest) {
    dedupePush(commonsQueries, `${dest} travel`);
  }

  const secondaryWikiHost = scope.countryCodes.includes('jp') ? 'ja.wikipedia.org' : 'en.wikipedia.org';

  return {
    cleanTitle,
    dest,
    countryEn,
    topics,
    scope,
    secondaryWikiHost,
    wikiQueries: wikiQueries.slice(0, 6),
    commonsQueries: commonsQueries.slice(0, 6),
  };
}

export async function fetchMicrolinkOgImage(url, { fetchImpl = fetch, timeoutMs = 2400 } = {}) {
  const safe = sanitizeHttpUrl(url);
  if (!safe || MAP_SITE_RE.test(safe)) return '';
  let timer = null;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) {
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    const resp = await fetchImpl(
      `https://api.microlink.io/?url=${encodeURIComponent(safe)}`,
      controller ? { signal: controller.signal } : undefined,
    );
    if (!resp || !resp.ok) return '';
    const data = await resp.json();
    const imgUrl = data?.data?.image?.url || data?.data?.logo?.url || '';
    if (!data?.data?.image?.url) return '';
    return isUsableSpotImageUrl(imgUrl) ? sanitizeHttpUrl(imgUrl) : '';
  } catch {
    return '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function searchWikipediaImages(
  query,
  {
    host = 'zh.wikipedia.org',
    countryCodes = [],
    customBbox = null,
    coords = null,
    limit = 5,
    fetchImpl = fetch,
  } = {},
) {
  const params = new URLSearchParams({
    action: 'query',
    prop: 'pageimages|coordinates',
    piprop: 'thumbnail|name',
    pithumbsize: '640',
    pilicense: 'any',
    format: 'json',
    origin: '*',
  });

  if (coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng))) {
    params.set('generator', 'geosearch');
    params.set('ggscoord', `${Number(coords.lat)}|${Number(coords.lng)}`);
    params.set('ggsradius', '1500');
    params.set('ggslimit', String(limit));
  } else {
    const q = String(query || '').trim();
    if (!q) return [];
    params.set('generator', 'search');
    params.set('gsrsearch', q);
    params.set('gsrlimit', String(limit));
  }

  try {
    const resp = await fetchImpl(`https://${host}/w/api.php?${params.toString()}`);
    if (!resp || !resp.ok) return [];
    const data = await resp.json();
    const pagesObj = data?.query?.pages;
    if (!pagesObj || typeof pagesObj !== 'object') return [];

    const pages = Object.values(pagesObj).sort((a, b) => (Number(a?.index) || 999) - (Number(b?.index) || 999));
    const ccList = Array.isArray(countryCodes) ? countryCodes.filter(Boolean) : [];
    const out = [];

    for (const page of pages) {
      const coord = Array.isArray(page?.coordinates) ? page.coordinates[0] : null;
      if (ccList.length > 0 && coord && Number.isFinite(Number(coord.lat)) && Number.isFinite(Number(coord.lon))) {
        if (!isCoordInCountryBounds(Number(coord.lat), Number(coord.lon), ccList, customBbox)) {
          continue;
        }
      }
      const thumbUrl = page?.thumbnail?.source || '';
      if (!thumbUrl) continue;
      if (!isGoodTravelPhotoCandidate({
        url: thumbUrl,
        title: `${page?.title || ''} ${page?.pageimage || ''}`,
        width: page?.thumbnail?.width || 0,
        height: page?.thumbnail?.height || 0,
      })) {
        continue;
      }
      const safe = sanitizeHttpUrl(thumbUrl);
      if (safe && !out.includes(safe)) out.push(safe);
    }
    return out;
  } catch {
    return [];
  }
}

export async function searchWikimediaCommonsImages(query, { limit = 6, fetchImpl = fetch } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `filetype:bitmap ${q}`,
    gsrlimit: String(limit),
    prop: 'imageinfo',
    iiprop: 'url|size|mime',
    iiurlwidth: '640',
    format: 'json',
    origin: '*',
  });

  try {
    const resp = await fetchImpl(`https://commons.wikimedia.org/w/api.php?${params.toString()}`);
    if (!resp || !resp.ok) return [];
    const data = await resp.json();
    const pagesObj = data?.query?.pages;
    if (!pagesObj || typeof pagesObj !== 'object') return [];

    const pages = Object.values(pagesObj).sort((a, b) => (Number(a?.index) || 999) - (Number(b?.index) || 999));
    const out = [];
    for (const page of pages) {
      const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
      if (!info) continue;
      const imgUrl = info.thumburl || info.url || '';
      if (!isGoodTravelPhotoCandidate({
        url: imgUrl,
        title: page?.title || '',
        mime: info.mime || '',
        width: info.thumbwidth || info.width || 0,
        height: info.thumbheight || info.height || 0,
      })) {
        continue;
      }
      const safe = sanitizeHttpUrl(imgUrl);
      if (safe && !out.includes(safe)) out.push(safe);
    }
    return out;
  } catch {
    return [];
  }
}

const spotImageCache = new Map();

export function clearSpotImageCacheForTests() {
  spotImageCache.clear();
}

export async function findSpotImageCandidates(
  spot = {},
  { fetchImpl = fetch, allowMicrolink = true, limit = 6 } = {},
) {
  const results = [];
  const seen = new Set();
  const pushUrl = (raw) => {
    const safe = sanitizeHttpUrl(raw);
    if (!safe || !isUsableSpotImageUrl(safe) || seen.has(safe)) return;
    seen.add(safe);
    results.push(safe);
  };

  // Stage 1: Direct URL / YouTube thumbnail / existing usable imageUrl
  if (spot?.sourceUrl) pushUrl(extractDirectImageFromUrl(spot.sourceUrl));
  if (spot?.imageUrl) pushUrl(spot.imageUrl);

  // Stage 1b: CORS OpenGraph fallback (skipped for map sites)
  if (allowMicrolink && spot?.sourceUrl && results.length === 0) {
    const og = await fetchMicrolinkOgImage(spot.sourceUrl, { fetchImpl });
    if (og) pushUrl(og);
  }

  const plan = buildSpotImageQueries(spot);
  const ccKey = plan.scope.countryCodes.join(',');

  // Stage 2: Coordinate nearby Wikipedia photos (country-locked)
  if (
    results.length < limit
    && spot?.hasCoords
    && Number.isFinite(Number(spot.lat))
    && Number.isFinite(Number(spot.lng))
  ) {
    const coordKey = `wikigeo:${ccKey}:${Number(spot.lat).toFixed(3)},${Number(spot.lng).toFixed(3)}`;
    let geoHits = spotImageCache.get(coordKey);
    if (!geoHits) {
      geoHits = await searchWikipediaImages('', {
        host: 'zh.wikipedia.org',
        coords: { lat: Number(spot.lat), lng: Number(spot.lng) },
        countryCodes: plan.scope.countryCodes,
        customBbox: plan.scope.customBbox,
        limit: 5,
        fetchImpl,
      });
      spotImageCache.set(coordKey, geoHits);
    }
    geoHits.forEach(pushUrl);
  }

  // Stage 2b: Title & destination Wikipedia pageimages (zh first, then ja/en)
  const wikiHosts = ['zh.wikipedia.org', plan.secondaryWikiHost];
  for (const q of plan.wikiQueries) {
    if (results.length >= limit) break;
    for (const host of wikiHosts) {
      if (results.length >= limit) break;
      if (host !== 'zh.wikipedia.org' && results.length >= 2) continue;
      if (host === 'en.wikipedia.org' && /[\u4e00-\u9fff]/.test(q)) continue;
      const cacheKey = `wiki:${host}:${ccKey}:${q.toLowerCase()}`;
      let hits = spotImageCache.get(cacheKey);
      if (!hits) {
        hits = await searchWikipediaImages(q, {
          host,
          countryCodes: plan.scope.countryCodes,
          customBbox: plan.scope.customBbox,
          limit: 5,
          fetchImpl,
        });
        spotImageCache.set(cacheKey, hits);
      }
      hits.forEach(pushUrl);
    }
  }

  // Stage 3: Wikimedia Commons real bitmap photography (handles obscure shops & pure topic notes)
  for (const q of plan.commonsQueries) {
    if (results.length >= limit) break;
    const cacheKey = `commons:${q.toLowerCase()}`;
    let hits = spotImageCache.get(cacheKey);
    if (!hits) {
      hits = await searchWikimediaCommonsImages(q, { limit: 6, fetchImpl });
      spotImageCache.set(cacheKey, hits);
    }
    hits.forEach(pushUrl);
  }

  return results.slice(0, limit);
}

export async function resolveSpotCoverImage(spot = {}, options = {}) {
  if (!options.forceRefresh && isUsableSpotImageUrl(spot?.imageUrl)) {
    return sanitizeHttpUrl(spot.imageUrl);
  }
  const candidates = await findSpotImageCandidates(
    { ...spot, imageUrl: options.forceRefresh ? '' : spot?.imageUrl },
    { ...options, limit: options.limit || 4 },
  );
  return candidates[0] || '';
}

export async function enrichSpotsWithImages(
  spots = [],
  { concurrency = 4, fetchImpl = fetch, allowMicrolink = false, onProgress = null } = {},
) {
  const list = Array.isArray(spots) ? spots : [];
  if (list.length === 0) return list;

  let nextIdx = 0;
  let done = 0;
  const workerCount = Math.min(Math.max(1, concurrency), list.length);

  const worker = async () => {
    while (nextIdx < list.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const sp = list[idx];
      if (sp && !isUsableSpotImageUrl(sp.imageUrl)) {
        const imgUrl = await resolveSpotCoverImage(sp, { fetchImpl, allowMicrolink, limit: 3 });
        if (imgUrl) sp.imageUrl = imgUrl;
      }
      done += 1;
      if (typeof onProgress === 'function') onProgress(done, list.length);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return list;
}

const COVER_THEME_SPECS = {
  food: {
    label: '美食佳餚',
    g1: '#c85a32',
    g2: '#e8954f',
    accent: '#fff3e2',
    svg: `
      <ellipse cx="470" cy="186" rx="92" ry="18" fill="rgba(255,255,255,0.28)"/>
      <path d="M396 142 h148 c-4 54 -36 86 -74 86 s-70 -32 -74 -86 z" fill="#fff7ec"/>
      <ellipse cx="470" cy="142" rx="74" ry="16" fill="#ffd8b1"/>
      <ellipse cx="470" cy="142" rx="60" ry="10" fill="#d96a2b"/>
      <path d="M438 118 c-8 -16 8 -26 0 -42" stroke="#fff7ec" stroke-width="6" stroke-linecap="round" fill="none" opacity="0.85"/>
      <path d="M472 114 c-8 -18 8 -28 0 -44" stroke="#fff7ec" stroke-width="6" stroke-linecap="round" fill="none" opacity="0.85"/>
      <path d="M506 118 c-8 -14 8 -24 0 -38" stroke="#fff7ec" stroke-width="6" stroke-linecap="round" fill="none" opacity="0.75"/>
      <line x1="518" y1="86" x2="578" y2="128" stroke="#ffe7cc" stroke-width="6" stroke-linecap="round"/>
      <line x1="504" y1="98" x2="566" y2="140" stroke="#ffe7cc" stroke-width="6" stroke-linecap="round"/>`,
  },
  cafe: {
    label: '咖啡甜點',
    g1: '#6e4736',
    g2: '#b6815c',
    accent: '#fdf1e4',
    svg: `
      <ellipse cx="472" cy="212" rx="88" ry="14" fill="rgba(255,255,255,0.25)"/>
      <rect x="414" y="132" width="112" height="72" rx="22" fill="#fff8ef"/>
      <path d="M526 146 h18 c18 0 18 36 0 36 h-18" stroke="#fff8ef" stroke-width="11" fill="none"/>
      <ellipse cx="470" cy="132" rx="56" ry="12" fill="#d6b496"/>
      <ellipse cx="470" cy="132" rx="44" ry="8" fill="#6f432c"/>
      <path d="M446 112 c-7 -14 8 -22 0 -36" stroke="#fdf1e4" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.8"/>
      <path d="M482 108 c-7 -16 8 -24 0 -40" stroke="#fdf1e4" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.8"/>`,
  },
  stay_onsen: {
    label: '溫泉旅宿',
    g1: '#2f5d62',
    g2: '#5e8b7e',
    accent: '#eef7f4',
    svg: `
      <path d="M388 124 l84 -52 l84 52 z" fill="#f0ebe1"/>
      <rect x="408" y="124" width="128" height="68" rx="6" fill="#fff9f0"/>
      <rect x="444" y="148" width="56" height="44" rx="4" fill="#d9b27a"/>
      <rect x="420" y="140" width="16" height="20" rx="2" fill="#5e8b7e" opacity="0.5"/>
      <rect x="508" y="140" width="16" height="20" rx="2" fill="#5e8b7e" opacity="0.5"/>
      <path d="M376 212 q24 -12 48 0 t48 0 t48 0 t48 0" stroke="#c8ebe4" stroke-width="7" stroke-linecap="round" fill="none"/>
      <path d="M396 230 q22 -10 44 0 t44 0 t44 0" stroke="#c8ebe4" stroke-width="6" stroke-linecap="round" fill="none" opacity="0.7"/>`,
  },
  camping: {
    label: '山林露營',
    g1: '#264e3e',
    g2: '#4e8a6b',
    accent: '#f0f7ea',
    svg: `
      <circle cx="534" cy="76" r="22" fill="#ffe6a8" opacity="0.9"/>
      <polygon points="392,196 422,126 452,196" fill="rgba(255,255,255,0.22)"/>
      <polygon points="528,196 554,138 580,196" fill="rgba(255,255,255,0.22)"/>
      <polygon points="416,208 486,108 556,208" fill="#fff5df"/>
      <polygon points="486,108 508,208 464,208" fill="#d67f45"/>
      <rect x="356" y="208" width="248" height="10" rx="5" fill="rgba(255,255,255,0.28)"/>`,
  },
  temple_heritage: {
    label: '古蹟寺社',
    g1: '#8f3a2e',
    g2: '#cf744c',
    accent: '#fff1e8',
    svg: `
      <path d="M376 106 q96 22 192 0 v14 q-96 20 -192 0 z" fill="#fff1e8"/>
      <rect x="398" y="138" width="148" height="14" rx="4" fill="#fff1e8" opacity="0.92"/>
      <rect x="422" y="120" width="18" height="104" rx="4" fill="#fff1e8"/>
      <rect x="504" y="120" width="18" height="104" rx="4" fill="#fff1e8"/>
      <rect x="464" y="124" width="16" height="24" rx="3" fill="#ffd9a0"/>
      <path d="M388 224 h168" stroke="rgba(255,255,255,0.38)" stroke-width="8" stroke-linecap="round"/>`,
  },
  nature_mountain: {
    label: '自然步道',
    g1: '#1d5b54',
    g2: '#4ea18c',
    accent: '#eefaf6',
    svg: `
      <circle cx="526" cy="84" r="24" fill="#ffe8a3" opacity="0.92"/>
      <polygon points="354,224 446,102 536,224" fill="rgba(255,255,255,0.26)"/>
      <polygon points="434,224 514,116 594,224" fill="#fff9ee" opacity="0.88"/>
      <polygon points="514,116 484,156 544,156" fill="#d7eee7" opacity="0.7"/>
      <path d="M380 226 q40 -26 92 -10 t106 -16" stroke="#c3ece0" stroke-width="6" fill="none" stroke-linecap="round"/>`,
  },
  coast_island: {
    label: '海岸海島',
    g1: '#115e83',
    g2: '#2fa4c7',
    accent: '#ebf9ff',
    svg: `
      <circle cx="512" cy="96" r="34" fill="#ffd97d" opacity="0.95"/>
      <path d="M352 176 q36 -18 72 0 t72 0 t72 0 t72 0" stroke="#e4f9ff" stroke-width="8" stroke-linecap="round" fill="none"/>
      <path d="M364 206 q32 -14 64 0 t64 0 t64 0 t64 0" stroke="#b9eeff" stroke-width="7" stroke-linecap="round" fill="none" opacity="0.8"/>
      <path d="M376 232 q28 -12 56 0 t56 0 t56 0" stroke="#b9eeff" stroke-width="6" stroke-linecap="round" fill="none" opacity="0.55"/>`,
  },
  shopping_market: {
    label: '市集購物',
    g1: '#6c4b8f',
    g2: '#b36b9e',
    accent: '#fcf1fa',
    svg: `
      <rect x="404" y="122" width="136" height="96" rx="14" fill="#fff7fc"/>
      <path d="M442 122 v-14 c0 -22 60 -22 60 0 v14" stroke="#fff7fc" stroke-width="11" fill="none"/>
      <rect x="424" y="148" width="96" height="16" rx="8" fill="#d99cc5" opacity="0.65"/>
      <circle cx="472" cy="186" r="14" fill="#6c4b8f" opacity="0.28"/>`,
  },
  itinerary_doc: {
    label: '行程手冊',
    g1: '#0e5a5a',
    g2: '#3f8f8b',
    accent: '#ecf8f7',
    svg: `
      <rect x="406" y="78" width="132" height="148" rx="14" fill="#fffaf0"/>
      <rect x="430" y="108" width="84" height="10" rx="5" fill="#0e5a5a" opacity="0.45"/>
      <rect x="430" y="132" width="66" height="8" rx="4" fill="#3f8f8b" opacity="0.4"/>
      <circle cx="440" cy="168" r="9" fill="#c85a32"/>
      <circle cx="502" cy="188" r="9" fill="#0e5a5a"/>
      <path d="M449 168 q26 -10 44 16" stroke="#c85a32" stroke-width="4" stroke-dasharray="6 5" fill="none"/>`,
  },
};

export function detectCoverVisualTheme(spot = {}) {
  const topics = extractVisualTopics(spot);
  const firstTheme = topics[0]?.theme;
  if (firstTheme && COVER_THEME_SPECS[firstTheme]) return firstTheme;
  if (spot?.category === 'food') return 'food';
  if (spot?.category === 'stay') return 'stay_onsen';
  if (spot?.category === 'shopping') return 'shopping_market';
  if (spot?.category === 'experience') return 'nature_mountain';
  return 'temple_heritage';
}

export function buildSpotFallbackCoverSvg(spot = {}) {
  const themeKey = detectCoverVisualTheme(spot);
  const theme = COVER_THEME_SPECS[themeKey] || COVER_THEME_SPECS.temple_heritage;
  const rawDest = String(spot?.destination || '').trim();
  const destLabel = GENERIC_DEST_LABELS.has(rawDest) ? '旅遊靈感' : rawDest.slice(0, 12);
  const badgeText = escapeHtml(`${destLabel} · ${theme.label}`);
  const rawTitle = String(spot?.title || theme.label).trim();
  const shortTitle = escapeHtml(rawTitle.length > 18 ? `${rawTitle.slice(0, 18)}…` : rawTitle);
  const gradId = `tg_${themeKey}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 288" width="640" height="288" role="img" aria-label="${shortTitle}">
  <defs>
    <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${theme.g1}"/>
      <stop offset="100%" stop-color="${theme.g2}"/>
    </linearGradient>
  </defs>
  <rect width="640" height="288" fill="url(#${gradId})"/>
  <circle cx="96" cy="54" r="120" fill="rgba(255,255,255,0.08)"/>
  <circle cx="560" cy="240" r="130" fill="rgba(0,0,0,0.09)"/>
  ${theme.svg}
  <rect x="28" y="28" width="214" height="36" rx="18" fill="rgba(255,255,255,0.22)"/>
  <text x="46" y="52" font-family="Noto Sans TC, PingFang TC, Microsoft JhengHei, sans-serif" font-size="16" font-weight="700" fill="${theme.accent}">${badgeText}</text>
  <text x="30" y="220" font-family="Noto Sans TC, PingFang TC, Microsoft JhengHei, sans-serif" font-size="30" font-weight="700" fill="#ffffff">${shortTitle}</text>
  <text x="30" y="252" font-family="Noto Sans TC, PingFang TC, Microsoft JhengHei, sans-serif" font-size="15" font-weight="500" fill="rgba(255,255,255,0.82)">旅伴圈 TripCircle · 主題封面</text>
</svg>`;
}

export function buildSpotFallbackCoverDataUri(spot = {}) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildSpotFallbackCoverSvg(spot))}`;
}
