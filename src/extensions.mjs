export const CATEGORY_META = {
  food: { label: '美食', emoji: '🍜', bg: '#FDECE8', text: '#A63A28' },
  sight: { label: '景點', emoji: '⛰️', bg: '#E7F3F2', text: '#0E5A5A' },
  stay: { label: '住宿', emoji: '🛏️', bg: '#F2EFE9', text: '#5A4A36' },
  experience: { label: '體驗', emoji: '🎟️', bg: '#FEF4E2', text: '#945F12' },
  shopping: { label: '購物', emoji: '🛍️', bg: '#EFEBF6', text: '#524075' },
};

export const CHECKLIST_CATS = {
  documents: '證件票券',
  clothing: '衣物用品',
  electronics: '3C 充電',
  health: '常備藥品',
  todo: '待辦事項',
};

export const STARTER_CHECKLIST = [
  { title: '護照／身分證與電子機票', category: 'documents', assignee: '每人', done: false },
  { title: 'eSIM / 行動上網確認', category: 'electronics', assignee: '每人', done: false },
  { title: '萬用轉接頭與行動電源', category: 'electronics', assignee: '共同分工', done: false },
  { title: '常備感冒藥、暈車藥與 OK 繃', category: 'health', assignee: '共同分工', done: false },
  { title: '旅平險與集合時間確認', category: 'todo', assignee: '主辦人', done: false },
];

export const LOGISTICS_KINDS = {
  flight: { label: '航班', emoji: '✈️' },
  hotel: { label: '住宿', emoji: '🏨' },
  transport: { label: '交通票券', emoji: '🚄' },
  reservation: { label: '餐廳／預約', emoji: '🍽️' },
};

export const TRIP_EXTENSIONS = [
  { id: 'checklist', label: '行前清單', desc: '打包用品與親友分工', status: 'active' },
  { id: 'logistics', label: '航班住宿', desc: '機票、飯店與訂位代號', status: 'active' },
  {
    id: 'expenses',
    label: '親友分帳',
    desc: '參考 spliit-app/spliit 最小轉帳演算法，預留獨立命名空間供後續外掛多幣別記帳與結清。',
    status: 'coming_soon',
  },
  {
    id: 'memories',
    label: '旅途回憶',
    desc: '參考 AdventureLog 設計，預留回程照片日記、打卡標記與年度旅行足跡擴充插槽。',
    status: 'coming_soon',
  },
];
