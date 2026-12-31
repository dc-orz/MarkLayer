import { buildAnnotationsPrompt, oneLine, openAnnotationCount } from '@marklayer/agent-tools/prompt';
import {
  type AnnotationOp,
  type DrawOp,
  type FreehandOp,
  isRootAnnotation,
  type SelectionRect,
} from '@marklayer/types/ops';

export type DrawingOp =
  | (FreehandOp & { tool: 'pen' | 'highlight' })
  | Extract<DrawOp, { tool: 'rectangle' | 'circle' | 'line' | 'text' }>;

export function isDrawing(op: DrawOp): op is DrawingOp {
  switch (op.tool) {
    case 'pen':
    case 'highlight':
      return op.points.length > 0;
    case 'text':
      return !!op.text.trim();
    case 'rectangle':
    case 'circle':
    case 'line':
      return true;
    default:
      return false;
  }
}

const DRAWING_LIMIT = 50;
const compact = (value: string, limit: number) => {
  const s = oneLine(value);
  return s.length <= limit ? s : `${s.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')}…`;
};

const px = (n: number) => Number(n.toFixed(2));
const point = (x: number, y: number) => `(${px(x)}, ${px(y)})`;
const bounds = (x1: number, y1: number, x2: number, y2: number) =>
  `${point(Math.min(x1, x2), Math.min(y1, y2))} to ${point(Math.max(x1, x2), Math.max(y1, y2))}`;
const box = ({ x, y, width, height }: SelectionRect) => bounds(x, y, x + width, y + height);

function geometry(op: DrawingOp): string {
  switch (op.tool) {
    case 'text':
      return `Text at ${point(op.x, op.y)}: ${JSON.stringify(compact(op.text, 140))}`;
    case 'circle':
      return `Circle centered at ${point(op.centerX, op.centerY)}, radius ${px(op.radius)}`;
    case 'rectangle':
      return `Rectangle ${bounds(op.startX, op.startY, op.endX, op.endY)}`;
    case 'line':
      return `${op.arrow ? 'Arrow' : 'Line'} ${point(op.startX, op.startY)} → ${point(op.endX, op.endY)}`;
    case 'pen':
    case 'highlight': {
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const { x, y } of op.points) {
        left = Math.min(x, left);
        top = Math.min(y, top);
        right = Math.max(x, right);
        bottom = Math.max(y, bottom);
      }
      const name = op.tool === 'pen' ? 'Pen' : 'Highlighter';
      const n = op.points.length;
      return `${name}, ${n} point${n === 1 ? '' : 's'}${n ? `, bounds ${bounds(left, top, right, bottom)}` : ''}`;
    }
  }
}

/** The mark's stored geometry, independent of the current viewport and canvas zoom. */
export function drawingSummary(op: DrawingOp): string {
  return [geometry(op), compact(op.color, 48), op.author && compact(op.author, 48)].filter(Boolean).join(' · ');
}

function annotationContext(op: AnnotationOp): string {
  const details = op.tool === 'inspect' ? op.details : op.target;
  const element = op.tool === 'inspect' ? op.rect : op.target?.rect;
  const parts: string[] = [];
  if (op.tool === 'comment') parts.push(`Pin ${point(op.x, op.y)}`);
  if (op.tool === 'area') parts.push(`Area ${bounds(op.startX, op.startY, op.endX, op.endY)}`);
  if (op.tool === 'selection' && op.rects[0]) parts.push(`Selection starts in ${box(op.rects[0])}`);
  if (element) parts.push(`Element bounds ${box(element)}`);
  const viewport = op.captureViewport ?? (op.tool === 'comment' ? op.meta?.viewport : undefined);
  if (viewport) parts.push(`Viewport ${px(viewport.width)} × ${px(viewport.height)}`);
  if (details?.visibleText) parts.push(`Visible text: ${JSON.stringify(compact(details.visibleText, 200))}`);
  if (details?.component) {
    const { framework, chain, source } = details.component;
    if (chain.length) parts.push(`${framework} (nearest first): ${compact(chain.slice(0, 8).join(' ← '), 240)}`);
    if (source) {
      const column = source.columnNumber != null ? `:${source.columnNumber}` : '';
      parts.push(`Source: ${compact(source.fileName, 300)}:${source.lineNumber}${column}`);
    }
  }
  return parts.join(' · ');
}

/** Extend the shared prompt without renumbering its tasks or mixing drawings into them. */
export function buildReviewPrompt(input: Parameters<typeof buildAnnotationsPrompt>[0]): string | null {
  const { ops, url } = input;
  const prompt = buildAnnotationsPrompt(input);
  const drawings = ops.filter(isDrawing);
  if (!prompt && !drawings.length) return null;

  const lines = [prompt?.trimEnd() ?? `# Review drawings${url ? ` on ${url}` : ''}`];
  if (prompt) {
    const context: string[] = [];
    let index = 0;
    for (const op of ops) {
      // Use the same actionable predicate as the numbered prompt, including media-only tasks.
      if (!isRootAnnotation(op) || !openAnnotationCount([op])) continue;
      index++;
      const detail = annotationContext(op);
      if (detail) context.push(`- Annotation ${index}: ${detail}`);
    }
    if (context.length) lines.push('', '## Annotation context (page coordinates in CSS px)', ...context);
  }
  if (drawings.length) {
    lines.push('', `## Drawings (${drawings.length}, original page coordinates in CSS px)`);
    if (ops.some((op) => op.tool === 'eraser')) {
      lines.push('Eraser strokes may have removed part or all of the original marks listed below.');
    }
    for (const op of drawings.slice(0, DRAWING_LIMIT)) lines.push(`- ${drawingSummary(op)}`);
    if (drawings.length > DRAWING_LIMIT) lines.push(`… ${drawings.length - DRAWING_LIMIT} more drawings omitted.`);
  }
  return `${lines.join('\n')}\n`;
}
