import React, { useState } from 'react';
import {
  CheckSquare,
  Plane,
  Wallet,
  Camera,
  Plus,
  Trash2,
  Copy,
  Check,
  ExternalLink,
  Sparkles,
} from 'lucide-react';
import type { ChecklistItem, LogisticsItem } from '../types';

export interface ExtensionPanelProps {
  checklist: ChecklistItem[];
  logistics: LogisticsItem[];
  onChangeChecklist: (next: ChecklistItem[]) => void;
  onChangeLogistics: (next: LogisticsItem[]) => void;
}

export interface TripExtensionModule {
  id: 'checklist' | 'logistics' | 'expenses' | 'memories';
  label: string;
  shortDesc: string;
  status: 'active' | 'coming_soon';
  icon: React.ComponentType<{ size?: number }>;
  Component: React.ComponentType<ExtensionPanelProps>;
}

const CHECKLIST_CATS: Record<ChecklistItem['category'], string> = {
  documents: '證件票券',
  clothing: '衣物用品',
  electronics: '3C 充電',
  health: '常備藥品',
  todo: '待辦事項',
};

const STARTER_CHECKLIST: Omit<ChecklistItem, 'id'>[] = [
  { title: '護照與電子機票影本', category: 'documents', assignee: '每人', done: false },
  { title: 'eSIM / 行動網卡開通', category: 'electronics', assignee: '每人', done: false },
  { title: '萬用轉接頭與行動電源', category: 'electronics', assignee: '共同分工', done: false },
  { title: '常備感冒藥、暈車藥與 OK 繃', category: 'health', assignee: '共同分工', done: false },
  { title: '旅遊平安險投保確認', category: 'todo', assignee: '主辦人', done: false },
];

const ChecklistPanel: React.FC<ExtensionPanelProps> = ({ checklist, onChangeChecklist }) => {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ChecklistItem['category']>('todo');
  const [assignee, setAssignee] = useState('');

  const doneCount = checklist.filter((item) => item.done).length;
  const pct = checklist.length > 0 ? Math.round((doneCount / checklist.length) * 100) : 0;

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    onChangeChecklist([
      ...checklist,
      {
        id: `chk-${Date.now()}`,
        title: trimmed.slice(0, 80),
        category,
        assignee: assignee.trim().slice(0, 24) || '每人',
        done: false,
      },
    ]);
    setTitle('');
    setAssignee('');
  };

  const applyStarter = () => {
    const existing = new Set(checklist.map((i) => i.title));
    const additions = STARTER_CHECKLIST.filter((s) => !existing.has(s.title)).map((s, idx) => ({
      ...s,
      id: `chk-tpl-${Date.now()}-${idx}`,
    }));
    if (additions.length > 0) onChangeChecklist([...checklist, ...additions]);
  };

  return (
    <div className="ext-panel">
      <div className="ext-header-row">
        <div>
          <h3 className="ext-title">行前準備與打包分工</h3>
          <p className="ext-subtitle">
            已完成 {doneCount} / {checklist.length} 項（{pct}%）
          </p>
        </div>
        <button id="btn-checklist-template" type="button" className="btn-ghost" onClick={applyStarter}>
          <Sparkles size={15} />
          套用常用範本
        </button>
      </div>

      <div className="progress-track" aria-label="行前清單完成進度">
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <form className="ext-inline-form" onSubmit={handleAdd}>
        <input
          id="input-checklist-title"
          type="text"
          className="field-input"
          placeholder="例如：帶折疊傘、預訂機場接送..."
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={80}
        />
        <select
          id="select-checklist-category"
          className="field-select"
          value={category}
          onChange={(e) => setCategory(e.target.value as ChecklistItem['category'])}
        >
          {Object.entries(CHECKLIST_CATS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input
          id="input-checklist-assignee"
          type="text"
          className="field-input field-compact"
          placeholder="負責親友"
          value={assignee}
          onChange={(e) => setAssignee(e.target.value)}
          maxLength={24}
        />
        <button id="btn-add-checklist" type="submit" className="btn-primary">
          <Plus size={16} />
          加入
        </button>
      </form>

      {checklist.length === 0 ? (
        <div className="empty-box">尚未新增行前項目，可直接點「套用常用範本」快速開始。</div>
      ) : (
        <ul className="checklist-list">
          {checklist.map((item) => (
            <li key={item.id} className={`checklist-row ${item.done ? 'is-done' : ''}`}>
              <label className="checklist-label">
                <input
                  type="checkbox"
                  checked={item.done}
                  onChange={() =>
                    onChangeChecklist(
                      checklist.map((c) => (c.id === item.id ? { ...c, done: !c.done } : c)),
                    )
                  }
                />
                <span className="checklist-title">{item.title}</span>
              </label>
              <div className="checklist-meta">
                <span className="meta-tag">{CHECKLIST_CATS[item.category]}</span>
                <span className="meta-tag meta-tag-person">{item.assignee}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="刪除項目"
                  onClick={() => onChangeChecklist(checklist.filter((c) => c.id !== item.id))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const LOGISTICS_KINDS: Record<LogisticsItem['kind'], { label: string; emoji: string }> = {
  flight: { label: '航班', emoji: '✈️' },
  hotel: { label: '住宿', emoji: '🏨' },
  transport: { label: '交通票券', emoji: '🚄' },
  reservation: { label: '餐廳／預約', emoji: '🍽️' },
};

const LogisticsPanel: React.FC<ExtensionPanelProps> = ({ logistics, onChangeLogistics }) => {
  const [kind, setKind] = useState<LogisticsItem['kind']>('flight');
  const [title, setTitle] = useState('');
  const [dateTimeLabel, setDateTimeLabel] = useState('');
  const [confirmationCode, setConfirmationCode] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    onChangeLogistics([
      ...logistics,
      {
        id: `log-${Date.now()}`,
        kind,
        title: trimmed.slice(0, 80),
        dateTimeLabel: dateTimeLabel.trim().slice(0, 60),
        confirmationCode: confirmationCode.trim().slice(0, 40),
        address: address.trim().slice(0, 180),
        notes: notes.trim().slice(0, 300),
      },
    ]);
    setTitle('');
    setDateTimeLabel('');
    setConfirmationCode('');
    setAddress('');
    setNotes('');
  };

  const copyCode = async (id: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failure on restricted contexts
    }
  };

  return (
    <div className="ext-panel">
      <div className="ext-header-row">
        <div>
          <h3 className="ext-title">航班、住宿與訂位備忘</h3>
          <p className="ext-subtitle">所有訂位代號集中收納，旅途報到時一鍵複製</p>
        </div>
      </div>

      <form className="logistics-form" onSubmit={handleAdd}>
        <div className="form-grid-2">
          <select
            id="select-logistics-kind"
            className="field-select"
            value={kind}
            onChange={(e) => setKind(e.target.value as LogisticsItem['kind'])}
          >
            {Object.entries(LOGISTICS_KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.emoji} {v.label}
              </option>
            ))}
          </select>
          <input
            id="input-logistics-title"
            type="text"
            className="field-input"
            placeholder="名稱（例如：長榮 BR198 / 飯店名稱）"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={80}
          />
          <input
            id="input-logistics-time"
            type="text"
            className="field-input"
            placeholder="日期時間（例如：10/12 08:50 起飛）"
            value={dateTimeLabel}
            onChange={(e) => setDateTimeLabel(e.target.value)}
            maxLength={60}
          />
          <input
            id="input-logistics-code"
            type="text"
            className="field-input"
            placeholder="訂位代號（選填）"
            value={confirmationCode}
            onChange={(e) => setConfirmationCode(e.target.value)}
            maxLength={40}
          />
          <input
            id="input-logistics-address"
            type="text"
            className="field-input"
            placeholder="地址或航廈資訊（選填）"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={180}
          />
          <input
            id="input-logistics-notes"
            type="text"
            className="field-input"
            placeholder="備註（例如：含早餐、最晚 21:00 入住）"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={300}
          />
        </div>
        <button id="btn-add-logistics" type="submit" className="btn-primary">
          <Plus size={16} />
          新增備忘
        </button>
      </form>

      {logistics.length === 0 ? (
        <div className="empty-box">尚未新增航班、住宿或餐廳訂位紀錄。</div>
      ) : (
        <div className="logistics-list">
          {logistics.map((item) => (
            <article key={item.id} className="logistics-card">
              <div className="logistics-card-head">
                <div className="logistics-title-group">
                  <span className="logistics-emoji">{LOGISTICS_KINDS[item.kind].emoji}</span>
                  <div>
                    <h4 className="logistics-title">{item.title}</h4>
                    {item.dateTimeLabel && <p className="logistics-time">{item.dateTimeLabel}</p>}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="刪除備忘"
                  onClick={() => onChangeLogistics(logistics.filter((l) => l.id !== item.id))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="logistics-actions">
                {item.confirmationCode && (
                  <button
                    type="button"
                    className="copy-code-btn"
                    onClick={() => copyCode(item.id, item.confirmationCode)}
                  >
                    {copiedId === item.id ? <Check size={14} /> : <Copy size={14} />}
                    代號：{item.confirmationCode}
                  </button>
                )}
                {item.address && (
                  <a
                    className="copy-code-btn"
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.address)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink size={14} />
                    開啟地圖
                  </a>
                )}
              </div>
              {item.notes && <p className="logistics-notes">{item.notes}</p>}
            </article>
          ))}
        </div>
      )}
    </div>
  );
};

const ExpensesPlaceholder: React.FC<ExtensionPanelProps> = () => (
  <div className="ext-slot-card">
    <div className="ext-slot-badge">預留擴充插槽 · 第二階段</div>
    <h3 className="ext-title">親友多幣別分帳結算</h3>
    <p className="ext-subtitle">
      參考開源專案 <strong>spliit-app/spliit</strong> 的最小轉帳次數演算法與免繁瑣流程設計，架構已預留
      <code>expenses</code> 擴充命名空間。未來可直接掛載：支援日幣／台幣／歐元匯率紀錄、共同分攤與一鍵結清。
    </p>
  </div>
);

const MemoriesPlaceholder: React.FC<ExtensionPanelProps> = () => (
  <div className="ext-slot-card">
    <div className="ext-slot-badge">預留擴充插槽 · 第二階段</div>
    <h3 className="ext-title">旅途回憶與足跡打卡</h3>
    <p className="ext-subtitle">
      參考開源專案 <strong>AdventureLog</strong> 的旅程回顧模式，架構已預留
      <code>memories</code> 擴充命名空間。未來可無縫掛載：回程照片日記、造訪狀態標記與年度旅行地圖。
    </p>
  </div>
);

export const TRIP_EXTENSIONS: TripExtensionModule[] = [
  {
    id: 'checklist',
    label: '行前清單',
    shortDesc: '打包用品與親友分工',
    status: 'active',
    icon: CheckSquare,
    Component: ChecklistPanel,
  },
  {
    id: 'logistics',
    label: '航班住宿',
    shortDesc: '機票、飯店與訂位代號',
    status: 'active',
    icon: Plane,
    Component: LogisticsPanel,
  },
  {
    id: 'expenses',
    label: '親友分帳',
    shortDesc: '多幣別記帳與最小結算',
    status: 'coming_soon',
    icon: Wallet,
    Component: ExpensesPlaceholder,
  },
  {
    id: 'memories',
    label: '旅途回憶',
    shortDesc: '照片遊記與足跡紀錄',
    status: 'coming_soon',
    icon: Camera,
    Component: MemoriesPlaceholder,
  },
];
