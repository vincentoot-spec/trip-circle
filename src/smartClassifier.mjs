import { sanitizeHttpUrl } from './securityUtils.mjs';

const TRAILING_PUNCT_RE = /[.,!?;:)\]}」』】》〉，。！？；：]+$/;

export function extractUrlAndNote(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) {
    return { url: '', textWithoutUrl: '', suggestedTitle: '' };
  }
  const match = raw.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i);
  let url = '';
  let textWithoutUrl = raw;

  if (match) {
    const cleaned = match[0].replace(TRAILING_PUNCT_RE, '');
    const safe = sanitizeHttpUrl(cleaned);
    if (safe) {
      url = safe;
      textWithoutUrl = raw
        .replace(match[0], ' ')
        .split(/\r?\n/)
        .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
        .filter(Boolean)
        .join('\n')
        .trim();
    }
  } else {
    textWithoutUrl = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  const firstLine = textWithoutUrl.split('\n')[0] || '';
  const suggestedTitle = firstLine.replace(/^[-•*・▶►➤★☆]\s*/, '').trim().slice(0, 120);
  return { url, textWithoutUrl, suggestedTitle };
}

const CATEGORY_KEYWORDS = {
  stay: [
    '飯店', '酒店', '民宿', '旅宿', '住宿', '旅館', '溫泉飯店', '溫泉旅館', '青旅', '渡假村', '度假村',
    '露營', '庇護所', 'hotel', 'hostel', 'ryokan', 'inn', 'resort', 'villa', 'airbnb', 'albergue', 'glamping',
  ],
  food: [
    '美食', '餐廳', '小吃', '必吃', '拉麵', '壽司', '燒肉', '火鍋', '咖啡', '甜點', '早午餐', '夜市',
    '牛肉麵', '合菜', '海鮮', '居酒屋', '麵包', '下午茶', '食堂', '料理', '老店', '米其林', 'café',
    'cafe', 'coffee', 'ramen', 'sushi', 'restaurant', 'bistro', 'bakery', 'bar', 'tapas', 'gelato',
  ],
  experience: [
    '朝聖之路', '朝聖', '體驗', '健行', '登山', '步道', '潛水', '浮潛', '泛舟', '滑雪', '溫泉', '泡湯',
    '和服', '茶道', '手作', '課程', '導覽', '門票', '一日遊', '自由行', '套票', '行程', '旅遊團', '團體',
    '跟團', '露營車', '郵輪', '單車', '腳踏車', 'tour', 'trek', 'camino', 'hike', 'hiking', 'walk',
    'workshop', 'ticket', 'pass', 'experience', 'diving', 'ski', 'onsen',
  ],
  shopping: [
    '購物', '必買', '伴手禮', '商場', '百貨', '藥妝', '超市', '市集', '市場', '免稅', 'outlet',
    'mall', 'shopping', 'souvenir', 'market', 'store', 'shop', 'select shop', '唐吉訶德', 'ドンキ',
  ],
  sight: [
    '景點', '必去', '秘境', '公園', '神社', '寺廟', '神宮', '寺院', '教堂', '大教堂', '城堡', '城',
    '博物館', '美術館', '展望台', '觀景台', '海灘', '瀑布', '湖', '山', '老街', '古蹟', '世界遺產',
    '打卡', '風景', '夕陽', '日出', '櫻花', '楓葉', '賞花', '動物園', '水族館', 'temple', 'shrine',
    'cathedral', 'church', 'castle', 'museum', 'park', 'lake', 'beach', 'mountain', 'viewpoint', 'landmark',
  ],
};

const DOMAIN_CATEGORY_HINTS = [
  { re: /(?:^|\.)(?:booking\.com|agoda\.com|airbnb\.|hotels\.com|trivago\.|expedia\.)/i, cat: 'stay', weight: 4 },
  { re: /(?:^|\.)(?:klook\.com|kkday\.com|getyourguide\.com|viator\.com|tripadvisor\.)/i, cat: 'experience', weight: 3 },
  { re: /(?:^|\.)(?:tabelog\.com|inline\.app|ubereats\.|foodpanda\.|michelin\.)/i, cat: 'food', weight: 4 },
];

export function classifyCategory(text, url = '') {
  const haystack = `${String(text || '')} ${String(url || '')}`.toLowerCase();
  const scores = { stay: 0, food: 0, experience: 0, shopping: 0, sight: 0 };

  if (url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      for (const hint of DOMAIN_CATEGORY_HINTS) {
        if (hint.re.test(host)) {
          scores[hint.cat] += hint.weight;
        }
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  for (const [cat, words] of Object.entries(CATEGORY_KEYWORDS)) {
    for (const w of words) {
      if (haystack.includes(w.toLowerCase())) {
        scores[cat] += 1;
      }
    }
  }

  // Tie-break order prioritizes concrete types (food/stay/experience/shopping) over generic sight
  const order = ['food', 'stay', 'experience', 'shopping', 'sight'];
  let bestCat = 'sight';
  let bestScore = 0;
  for (const cat of order) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      bestCat = cat;
    }
  }
  return bestCat;
}

const DESTINATION_RULES = [
  // Specific cities & iconic regions first
  [/聖地牙哥|santiago de compostela|朝聖之路|camino de santiago|巴塞隆納|barcelona|馬德里|madrid|塞維亞|sevilla|格拉納達|granada/i, '西班牙'],
  [/西班牙|spain|españa/i, '西班牙'],
  [/嵐山|宇治|京都|kyoto/i, '京都'],
  [/東京|tokyo|新宿|澀谷|淺草|上野|銀座|秋葉原/i, '東京'],
  [/大阪|osaka|難波|心齋橋|道頓堀|梅田/i, '大阪'],
  [/北海道|hokkaido|札幌|sapporo|函館|小樽|富良野|美瑛|旭川/i, '北海道'],
  [/沖繩|okinawa|那霸|naha|石垣島|宮古島/i, '沖繩'],
  [/福岡|fukuoka|博多|天神/i, '福岡'],
  [/熊本|kumamoto|阿蘇/i, '熊本'],
  [/九州|kyushu|由布院|湯布院|別府|長崎|鹿兒島/i, '九州'],
  [/名古屋|nagoya/i, '名古屋'],
  [/合掌村|白川鄉|高山|金澤|kanazawa/i, '北陸高山'],
  [/輕井澤|karuizawa/i, '輕井澤'],
  [/箱根|hakone/i, '箱根'],
  [/河口湖|富士山|fuji|kawaguchiko/i, '富士山'],
  [/鎌倉|江之島|kamakura/i, '鎌倉'],
  [/日光|nikko/i, '日光'],
  [/仙台|東北|青森|秋田|岩手|山形|sendai|aomori/i, '日本東北'],
  [/廣島|宮島|hiroshima/i, '廣島'],
  [/四國|高松|松山|德島|高知/i, '四國'],
  [/神戶|kobe/i, '神戶'],
  [/奈良|nara/i, '奈良'],
  [/日本|japan|nihon/i, '日本'],

  // Taiwan counties & iconic spots
  [/九份|十分|淡水|野柳|平溪|北投外|新北|板橋|烏來|三峽|new taipei/i, '新北'],
  [/台北|臺北|taipei|信義區|西門町|大稻埕|北投|陽明山|貓空/i, '台北'],
  [/基隆|keelung|廟口|正濱漁港/i, '基隆'],
  [/桃園|taoyuan|大溪|拉拉山/i, '桃園'],
  [/新竹|hsinchu|內灣|司馬庫斯|北埔/i, '新竹'],
  [/苗栗|miaoli|勝興|三義|南庄|大湖/i, '苗栗'],
  [/台中|臺中|taichung|逢甲|審計新村|高美濕地|武陵|谷關/i, '台中'],
  [/彰化|changhua|鹿港|八卦山/i, '彰化'],
  [/日月潭|清境|溪頭|合歡山|埔里|集集|南投|nantou/i, '南投'],
  [/雲林|yunlin|北港|古坑/i, '雲林'],
  [/阿里山|嘉義|chiayi|奮起湖|太平雲梯/i, '嘉義'],
  [/台南|臺南|tainan|安平|赤崁|奇美|井仔腳/i, '台南'],
  [/高雄|kaohsiung|駁二|旗津|西子灣|蓮池潭/i, '高雄'],
  [/墾丁|小琉球|恆春|屏東|pingtung|kenting/i, '屏東'],
  [/宜蘭|yilan|礁溪|羅東|太平山|蘇澳|頭城/i, '宜蘭'],
  [/花蓮|hualien|太魯閣|七星潭|瑞穗|玉里/i, '花蓮'],
  [/台東|臺東|taitung|綠島|蘭嶼|池上|鹿野|知本/i, '台東'],
  [/澎湖|penghu|馬公/i, '澎湖'],
  [/金門|kinmen/i, '金門'],
  [/馬祖|matsu|連江/i, '馬祖'],

  // Korea & Asia
  [/首爾|seoul|明洞|弘大|江南/i, '首爾'],
  [/釜山|busan|海雲台/i, '釜山'],
  [/濟州島|濟州|jeju/i, '濟州島'],
  [/韓國|korea/i, '韓國'],
  [/曼谷|bangkok/i, '曼谷'],
  [/清邁|chiang mai/i, '清邁'],
  [/普吉島|phuket/i, '普吉島'],
  [/泰國|thailand/i, '泰國'],
  [/河內|hanoi/i, '河內'],
  [/胡志明|ho chi minh/i, '胡志明市'],
  [/峴港|da nang|會安/i, '峴港'],
  [/富國島|phu quoc/i, '富國島'],
  [/越南|vietnam/i, '越南'],
  [/新加坡|singapore/i, '新加坡'],
  [/香港|hong kong/i, '香港'],
  [/澳門|macau|macao/i, '澳門'],
  [/峇里島|bali/i, '峇里島'],
  [/馬來西亞|吉隆坡|檳城|malaysia|penang/i, '馬來西亞'],
  [/菲律賓|長灘島|宿霧|philippines|cebu/i, '菲律賓'],

  // Europe
  [/巴黎|paris|法國|france/i, '法國'],
  [/少女峰|策馬特|蘇黎世|琉森|瑞士|switzerland|zurich/i, '瑞士'],
  [/羅馬|rome|威尼斯|venice|佛羅倫斯|florence|米蘭|milan|義大利|意大利|italy/i, '義大利'],
  [/倫敦|london|蘇格蘭|愛丁堡|英國|united kingdom|scotland/i, '英國'],
  [/慕尼黑|munich|柏林|berlin|新天鵝堡|德國|germany/i, '德國'],
  [/維也納|vienna|薩爾斯堡|奧地利|austria/i, '奧地利'],
  [/布拉格|prague|捷克|czech/i, '捷克'],
  [/阿姆斯特丹|amsterdam|荷蘭|netherlands/i, '荷蘭'],
  [/比利時|布魯塞爾|belgium/i, '比利時'],
  [/里斯本|lisbon|波多|porto|葡萄牙|portugal/i, '葡萄牙'],
  [/聖托里尼|santorini|雅典|athens|希臘|greece/i, '希臘'],
  [/克羅埃西亞|croatia|杜布羅夫尼克/i, '克羅埃西亞'],
  [/挪威|norway/i, '挪威'],
  [/瑞典|sweden/i, '瑞典'],
  [/芬蘭|finland|羅瓦涅米/i, '芬蘭'],
  [/冰島|iceland|雷克雅維克/i, '冰島'],
  [/土耳其|turkey|伊斯坦堡|卡帕多奇亞/i, '土耳其'],
  [/歐洲|europe/i, '歐洲'],

  // Americas & Oceania
  [/紐約|new york|nyc/i, '紐約'],
  [/洛杉磯|los angeles/i, '洛杉磯'],
  [/舊金山|san francisco/i, '舊金山'],
  [/西雅圖|seattle/i, '西雅圖'],
  [/拉斯維加斯|las vegas/i, '拉斯維加斯'],
  [/夏威夷|hawaii|歐胡島|檀香山/i, '夏威夷'],
  [/阿拉斯加|alaska/i, '阿拉斯加'],
  [/美國|usa|united states/i, '美國'],
  [/溫哥華|vancouver|多倫多|toronto|班夫|banff|加拿大|canada/i, '加拿大'],
  [/雪梨|sydney|墨爾本|melbourne|澳洲|australia/i, '澳洲'],
  [/奧克蘭|auckland|皇后鎮|queenstown|紐西蘭|new zealand/i, '紐西蘭'],
];

export function detectDestination(text, url = '') {
  const haystack = `${String(text || '')} ${String(url || '')}`;
  for (const [re, label] of DESTINATION_RULES) {
    if (re.test(haystack)) {
      return label;
    }
  }
  return '待分類地區';
}

export async function reverseGeocodeDestination(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  try {
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=zh-TW&zoom=10&lat=${encodeURIComponent(nLat)}&lon=${encodeURIComponent(nLng)}`,
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const addr = data?.address || {};
    const displayName = String(data?.display_name || '').slice(0, 200);
    const country = String(addr.country || '').trim();
    const rawCity = String(addr.city || addr.county || addr.town || addr.state || '').trim();

    let destination = '';
    const canonical = detectDestination(`${displayName} ${rawCity} ${country}`);
    if (canonical && canonical !== '待分類地區') {
      destination = canonical;
    } else if (/臺灣|台灣|taiwan/i.test(country) && rawCity) {
      destination = rawCity.replace(/[市縣]$/, '');
    } else if (country && rawCity) {
      destination = `${country} · ${rawCity}`.slice(0, 40);
    } else {
      destination = (rawCity || country || '待分類地區').slice(0, 40);
    }

    return { destination, address: displayName };
  } catch {
    return null;
  }
}

export function autoClassifySpot({ rawInput = '', meta = null, coords = null, reverseGeo = null } = {}) {
  const { url, textWithoutUrl, suggestedTitle } = extractUrlAndNote(rawInput);
  const resolvedUrl = sanitizeHttpUrl(meta?.finalUrl || url) || url;

  let hostLabel = '';
  if (url) {
    try {
      hostLabel = new URL(url).hostname.replace(/^www\./i, '');
    } catch {
      hostLabel = '';
    }
  }

  const title =
    String(meta?.title || '').trim().slice(0, 120) ||
    suggestedTitle ||
    (hostLabel ? `來自 ${hostLabel} 的分享靈感` : '未命名旅遊靈感');

  const summary = String(meta?.summary || '').trim().slice(0, 400);
  const combinedText = `${title}\n${summary}\n${textWithoutUrl}\n${reverseGeo?.address || ''}`;

  const destinationFromGeo = reverseGeo?.destination && reverseGeo.destination !== '待分類地區'
    ? reverseGeo.destination
    : '';
  const destination = destinationFromGeo || detectDestination(combinedText, resolvedUrl) || '待分類地區';
  const category = classifyCategory(combinedText, resolvedUrl);

  const notes = textWithoutUrl && textWithoutUrl !== title ? textWithoutUrl.slice(0, 1000) : '';
  const hasCoords = Boolean(
    coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng)),
  );
  const lat = hasCoords ? Number(coords.lat) : 0;
  const lng = hasCoords ? Number(coords.lng) : 0;
  const address = hasCoords
    ? String(reverseGeo?.address || `${lat.toFixed(5)}, ${lng.toFixed(5)}`).slice(0, 200)
    : '';

  return {
    title,
    destination,
    category,
    sourceUrl: sanitizeHttpUrl(url),
    imageUrl: sanitizeHttpUrl(meta?.imageUrl || ''),
    summary,
    notes,
    address,
    hasCoords,
    lat,
    lng,
  };
}
