import React from 'react';
import {
  ArrowUpRight,
  Circle,
  Focus,
  Grid2x2,
  Highlighter,
  ListOrdered,
  Minus,
  MousePointer2,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { ANNOTATION_COLORS } from '@shared/defaults';
import type { AnnotationTool, MosaicStyle } from '@shared/types';

export interface ToolStyleState {
  color: string;
  strokeWidth: number;
  fontSize: number;
  filled: boolean;
  textBg: boolean;
  mosaicStyle: MosaicStyle;
  mosaicIntensity: number;
}

const TOOL_STYLE_STORAGE_KEY = 'snapyra:tool-style-v1';
const LEGACY_TOOL_STYLE_STORAGE_KEY = 'snapaura:tool-style-v1';

export const DEFAULT_TOOL_STYLE: ToolStyleState = {
  color: '#EF4444',
  strokeWidth: 4,
  fontSize: 18,
  filled: false,
  textBg: false,
  mosaicStyle: 'pixelate',
  mosaicIntensity: 12,
};

export function loadSavedToolStyle(): ToolStyleState {
  try {
    const raw =
      window.localStorage.getItem(TOOL_STYLE_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_TOOL_STYLE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TOOL_STYLE };
    const parsed = JSON.parse(raw) as Partial<ToolStyleState>;
    return {
      color: typeof parsed.color === 'string' ? parsed.color : DEFAULT_TOOL_STYLE.color,
      strokeWidth:
        typeof parsed.strokeWidth === 'number' && parsed.strokeWidth >= 1 && parsed.strokeWidth <= 24
          ? parsed.strokeWidth
          : DEFAULT_TOOL_STYLE.strokeWidth,
      fontSize:
        typeof parsed.fontSize === 'number' && parsed.fontSize >= 10 && parsed.fontSize <= 72
          ? parsed.fontSize
          : DEFAULT_TOOL_STYLE.fontSize,
      filled: typeof parsed.filled === 'boolean' ? parsed.filled : DEFAULT_TOOL_STYLE.filled,
      textBg: typeof parsed.textBg === 'boolean' ? parsed.textBg : DEFAULT_TOOL_STYLE.textBg,
      mosaicStyle: parsed.mosaicStyle === 'blur' ? 'blur' : 'pixelate',
      mosaicIntensity:
        typeof parsed.mosaicIntensity === 'number' &&
        parsed.mosaicIntensity >= 4 &&
        parsed.mosaicIntensity <= 40
          ? parsed.mosaicIntensity
          : DEFAULT_TOOL_STYLE.mosaicIntensity,
    };
  } catch {
    return { ...DEFAULT_TOOL_STYLE };
  }
}

export function saveToolStyle(style: ToolStyleState): void {
  try {
    window.localStorage.setItem(TOOL_STYLE_STORAGE_KEY, JSON.stringify(style));
  } catch {
    // ignore storage quota errors
  }
}

interface AnnotationToolbarProps {
  activeTool: AnnotationTool;
  onSelectTool: (tool: AnnotationTool) => void;
  style: ToolStyleState;
  onChangeStyle: (patch: Partial<ToolStyleState>) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  hasSelection: boolean;
  onDeleteSelected: () => void;
  compact?: boolean;
  onlyStyleBar?: boolean;
}

const TOOLS: Array<{ id: AnnotationTool; label: string; shortcut: string; icon: React.ReactNode }> = [
  { id: 'select', label: '选择/编辑', shortcut: 'V', icon: <MousePointer2 className="w-4 h-4" /> },
  { id: 'rect', label: '矩形', shortcut: 'R', icon: <Square className="w-4 h-4" /> },
  { id: 'ellipse', label: '椭圆', shortcut: 'O', icon: <Circle className="w-4 h-4" /> },
  { id: 'arrow', label: '箭头', shortcut: 'A', icon: <ArrowUpRight className="w-4 h-4" /> },
  { id: 'line', label: '直线', shortcut: 'L', icon: <Minus className="w-4 h-4" /> },
  { id: 'pen', label: '画笔', shortcut: 'P', icon: <Pencil className="w-4 h-4" /> },
  { id: 'highlighter', label: '荧光笔', shortcut: 'H', icon: <Highlighter className="w-4 h-4" /> },
  { id: 'mosaic', label: '马赛克/模糊', shortcut: 'M', icon: <Grid2x2 className="w-4 h-4" /> },
  { id: 'spotlight', label: '聚光灯高亮', shortcut: 'G', icon: <Focus className="w-4 h-4" /> },
  { id: 'step', label: '序号标注', shortcut: 'N', icon: <ListOrdered className="w-4 h-4" /> },
  { id: 'text', label: '文字', shortcut: 'T', icon: <Type className="w-4 h-4" /> },
];

export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  activeTool,
  onSelectTool,
  style,
  onChangeStyle,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  hasSelection,
  onDeleteSelected,
  compact = false,
  onlyStyleBar = false,
}) => {
  const showSubBar = activeTool !== 'select' || hasSelection;

  return (
    <div className="flex flex-col items-center gap-1.5">
      {/* Main tool row */}
      {!onlyStyleBar && (
        <div className="glass-panel rounded-xl px-1.5 py-1 flex items-center gap-0.5 shrink-0 whitespace-nowrap">
        {TOOLS.map((t) => {
          const active = activeTool === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectTool(t.id)}
              title={`${t.label} (${t.shortcut})`}
              className={`relative p-1.5 rounded-lg transition-all cursor-pointer ${
                active
                  ? 'bg-sky-500 text-white shadow-sm shadow-sky-500/40'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/8 dark:hover:bg-white/10'
              }`}
            >
              {t.icon}
            </button>
          );
        })}

        <div className="w-px h-5 bg-slate-900/12 dark:bg-white/12 mx-1" />

        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title="撤销 (⌘Z)"
          className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/8 dark:hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          title="重做 (⌘⇧Z)"
          className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/8 dark:hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        {hasSelection && (
          <button
            type="button"
            onClick={onDeleteSelected}
            title="删除选中标注 (Delete)"
            className="p-1.5 rounded-lg text-rose-500 dark:text-rose-400 hover:text-rose-600 dark:hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
        </div>
      )}

      {/* Style options sub-bar */}
      {(onlyStyleBar || (showSubBar && !compact)) && (
        <div className="glass-panel rounded-xl px-2.5 py-1.5 flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-200">
          {activeTool === 'mosaic' ? (
            <>
              <div className="flex items-center bg-slate-900/8 dark:bg-white/8 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => onChangeStyle({ mosaicStyle: 'pixelate' })}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    style.mosaicStyle === 'pixelate'
                      ? 'bg-sky-500 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  像素马赛克
                </button>
                <button
                  type="button"
                  onClick={() => onChangeStyle({ mosaicStyle: 'blur' })}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    style.mosaicStyle === 'blur'
                      ? 'bg-sky-500 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  高斯模糊
                </button>
              </div>
              <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span>强度</span>
                <input
                  type="range"
                  min={6}
                  max={28}
                  value={style.mosaicIntensity}
                  onChange={(e) => onChangeStyle({ mosaicIntensity: Number(e.target.value) })}
                  className="w-20 accent-sky-500 cursor-pointer"
                />
              </label>
            </>
          ) : (
            <>
              {/* Stroke / Font sizes */}
              {activeTool === 'text' ? (
                <div className="flex items-center gap-1">
                  {[14, 18, 24, 32].map((fs) => (
                    <button
                      key={fs}
                      type="button"
                      onClick={() => onChangeStyle({ fontSize: fs })}
                      className={`px-1.5 py-0.5 rounded cursor-pointer ${
                        style.fontSize === fs
                          ? 'bg-sky-500 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-900/8 dark:hover:bg-white/10'
                      }`}
                    >
                      {fs}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => onChangeStyle({ textBg: !style.textBg })}
                    className={`ml-1 px-2 py-0.5 rounded cursor-pointer border ${
                      style.textBg
                        ? 'border-sky-500 bg-sky-500/20 text-sky-700 dark:text-sky-200'
                        : 'border-slate-900/15 dark:border-white/15 text-slate-600 dark:text-slate-300 hover:bg-slate-900/8 dark:hover:bg-white/10'
                    }`}
                  >
                    底色胶囊
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  {[2, 4, 7].map((sw) => (
                    <button
                      key={sw}
                      type="button"
                      onClick={() => onChangeStyle({ strokeWidth: sw })}
                      className={`w-6 h-6 rounded-md flex items-center justify-center cursor-pointer ${
                        style.strokeWidth === sw
                          ? 'bg-slate-900/12 dark:bg-white/20 ring-1 ring-sky-400'
                          : 'hover:bg-slate-900/8 dark:hover:bg-white/10'
                      }`}
                    >
                      <span
                        className="rounded-full bg-current block"
                        style={{ width: sw + 4, height: sw + 4 }}
                      />
                    </button>
                  ))}
                  {(activeTool === 'rect' || activeTool === 'ellipse') && (
                    <button
                      type="button"
                      onClick={() => onChangeStyle({ filled: !style.filled })}
                      className={`ml-1 px-2 py-0.5 rounded cursor-pointer border ${
                        style.filled
                          ? 'border-sky-500 bg-sky-500/20 text-sky-700 dark:text-sky-200'
                          : 'border-slate-900/15 dark:border-white/15 text-slate-600 dark:text-slate-300 hover:bg-slate-900/8 dark:hover:bg-white/10'
                      }`}
                    >
                      半透填充
                    </button>
                  )}
                </div>
              )}

              <div className="w-px h-4 bg-slate-900/12 dark:bg-white/12" />

              {/* Color swatches */}
              <div className="flex items-center gap-1">
                {ANNOTATION_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => onChangeStyle({ color: hex })}
                    className={`w-4 h-4 rounded-full cursor-pointer transition-transform ${
                      style.color === hex
                        ? 'scale-125 ring-2 ring-sky-500 dark:ring-white ring-offset-1 ring-offset-white dark:ring-offset-slate-900'
                        : 'hover:scale-110'
                    }`}
                    style={{
                      backgroundColor: hex,
                      border:
                        hex === '#FFFFFF'
                          ? '1px solid rgba(15,23,42,0.28)'
                          : hex === '#111827'
                            ? '1px solid rgba(255,255,255,0.35)'
                            : undefined,
                    }}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
